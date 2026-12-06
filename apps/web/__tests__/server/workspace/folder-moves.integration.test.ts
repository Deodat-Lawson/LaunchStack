/**
 * ADR-014 against a real Postgres: moving, deleting and creating folders and
 * files never widens who can see something by accident, and the team feed
 * never names a private folder to someone who can't see it.
 *
 * Gated like the other integration suites: runs only when
 * LAUNCHSTACK_TEST_DATABASE_URL (or DATABASE_URL) points at a local server.
 */
import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import { category, company, document } from "@launchstack/store/schema";
import type { DbClient } from "@launchstack/store/client";

import { createFounderWeeklyReviewTestDatabase } from "../../founderWeeklyReview/testDb";
import type { Tx } from "~/server/workspace/db-types";

let mockActiveDb: DbClient | null = null;
jest.mock("~/server/db", () => ({
    get db() {
        if (!mockActiveDb) throw new Error("test database not ready");
        return mockActiveDb;
    },
}));

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

describeDb("folder moves, deletes and creates (integration)", () => {
    jest.setTimeout(120_000);

    let test: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;
    let companyId: bigint;
    const pk: Record<string, bigint> = {};

    async function ctxFor(name: "ada" | "ben" | "cy", role = "member") {
        const { buildWorkspaceContext } = await import("~/lib/require-workspace-context");
        const { builtinRolePermissions } = await import("~/lib/authz/permissions");
        return buildWorkspaceContext({
            authUserId: `auth_${name}`,
            userPk: pk[name]!,
            companyId,
            role,
            status: "active",
            permissions: builtinRolePermissions(role)!,
        });
    }

    async function titlesFor(name: "ada" | "ben" | "cy", role = "member") {
        const { scopedDocumentWhere } = await import("~/lib/authz/scope");
        const ctx = await ctxFor(name, role);
        const rows = await test.db
            .select({ title: document.title })
            .from(document)
            .where(scopedDocumentWhere(companyId, await ctx.documentScope()));
        return rows.map(r => r.title).sort();
    }

    /** Set a folder's audience directly (restricted with these grants, or open). */
    async function setAudience(
        path: string,
        restricted: boolean,
        grants: { who: "ada" | "ben" | "cy"; level: string }[]
    ) {
        const { folderSettings, folderGrants } = await import("~/server/db/schema");
        const [row] = await test.db
            .select({ id: category.id })
            .from(category)
            .where(eq(category.name, path));
        const categoryId = BigInt(row!.id);
        await test.db.delete(folderSettings).where(eq(folderSettings.categoryId, categoryId));
        await test.db.delete(folderGrants).where(eq(folderGrants.categoryId, categoryId));
        if (restricted) {
            await test.db
                .insert(folderSettings)
                .values({ categoryId, companyId, visibility: "restricted", updatedBy: "auth_ada" });
        }
        for (const g of grants) {
            await test.db.insert(folderGrants).values({
                companyId,
                categoryId,
                principalType: "user",
                principalId: pk[g.who]!.toString(),
                level: g.level,
                grantedBy: "auth_ada",
            });
        }
    }

    async function addDoc(title: string, cat: string) {
        const [d] = await test.db
            .insert(document)
            .values({ companyId, url: `local://${title}`, category: cat, title })
            .returning();
        return d!.id;
    }

    beforeAll(async () => {
        test = await createFounderWeeklyReviewTestDatabase();
        mockActiveDb = test.db;
        const { users, userCompanyMemberships } = await import("~/server/db/schema");
        const [co] = await test.db
            .insert(company)
            .values({ name: "Acme", numberOfEmployees: "5" })
            .returning();
        companyId = BigInt(co!.id);
        for (const name of ["ada", "ben", "cy"] as const) {
            const [u] = await test.db
                .insert(users)
                .values({ name, email: `${name}@acme.test`, userId: `auth_${name}`, companyId })
                .returning();
            pk[name] = BigInt(u!.id);
            await test.db
                .insert(userCompanyMemberships)
                .values({ userId: pk[name], companyId, role: "member", status: "active" });
        }
    });

    afterAll(async () => {
        mockActiveDb = null;
        await test?.close();
    });

    it("renames with an ACL callback while an independent fenced reader completes", async () => {
        const { createFolderAs } = await import("~/server/workspace/folder-actions");
        const { renameFolder } = await import("~/server/folders");
        const { carryFolderRestrictionOnMove } = await import("~/server/workspace/ownership");
        const { withDocumentRead } = await import("~/server/workspace/document-read");
        const ada = await ctxFor("ada");
        await createFolderAs(ada, "Concurrent private");
        await createFolderAs(ada, "Concurrent private/Docs");
        await setAudience("Concurrent private", true, [
            { who: "ada", level: "manage" },
            { who: "ben", level: "view" },
        ]);
        const ids = [
            await addDoc("Concurrent first", "Concurrent private/Docs"),
            await addDoc("Concurrent second", "Concurrent private/Docs"),
        ];
        const reader = await test.createSession();
        const writer = await test.createSession();
        const dialect = new PgDialect();
        let sourceLocked!: () => void;
        const sourceReady = new Promise<void>(resolve => {
            sourceLocked = resolve;
        });
        let continueRead!: () => void;
        const readReleased = new Promise<void>(resolve => {
            continueRead = resolve;
        });
        let continueMove!: () => void;
        const moveReleased = new Promise<void>(resolve => {
            continueMove = resolve;
        });
        let callbackHasEpoch = false;
        const readerDb = new Proxy(reader.db, {
            get(target, property) {
                if (property === "transaction")
                    return (work: (tx: Tx) => Promise<unknown>) =>
                        target.transaction(tx =>
                            work(
                                new Proxy(tx, {
                                    get(transaction, method) {
                                        if (method === "execute")
                                            return async (statement: SQL) => {
                                                const result = await transaction.execute(statement);
                                                const text = dialect.sqlToQuery(statement).sql;
                                                if (
                                                    text.includes("vantage_source_fences") &&
                                                    text.includes("FOR SHARE")
                                                ) {
                                                    sourceLocked();
                                                    await readReleased;
                                                }
                                                return result;
                                            };
                                        const value = Reflect.get(transaction, method);
                                        return typeof value === "function"
                                            ? value.bind(transaction)
                                            : value;
                                    },
                                })
                            )
                        );
                const value = Reflect.get(target, property);
                return typeof value === "function" ? value.bind(target) : value;
            },
        });
        let read: Promise<string | null> | undefined;
        let move: ReturnType<typeof renameFolder> | undefined;
        const deadlineAt = Date.now() + 10_000;
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        try {
            const [readerBackend] = await reader.db.execute<{ pid: number }>(
                sql`SELECT pg_backend_pid() AS pid`
            );
            const [writerBackend] = await writer.db.execute<{ pid: number }>(
                sql`SELECT pg_backend_pid() AS pid`
            );
            if (!readerBackend || !writerBackend)
                throw Error("Expected independent PostgreSQL sessions");
            const readerPid = readerBackend.pid;
            const writerPid = writerBackend.pid;
            const concurrent = async () => {
                mockActiveDb = readerDb;
                read = withDocumentRead(
                    { authUserId: "auth_ben", companyId },
                    ids[0]!,
                    async (_tx, doc) => doc.category
                );
                void read.catch(() => {});
                await sourceReady;
                mockActiveDb = writer.db;
                move = renameFolder(
                    companyId,
                    "Concurrent private/Docs",
                    "Concurrent Docs",
                    async (tx, from, to) => {
                        await carryFolderRestrictionOnMove(
                            tx,
                            { companyId, userPk: pk.ada!, authUserId: "auth_ada" },
                            from,
                            to
                        );
                        callbackHasEpoch = true;
                        await moveReleased;
                    }
                );
                void move.catch(() => {});
                let writerBlockedByReader = false;
                while (!writerBlockedByReader && !callbackHasEpoch) {
                    if (Date.now() >= deadlineAt) throw Error("folder writer never reached a lock");
                    const [state] = await test.db.execute<{ blocked: boolean }>(
                        sql`SELECT ${readerPid}=ANY(pg_blocking_pids(${writerPid})) AS blocked`
                    );
                    writerBlockedByReader = state!.blocked;
                }
                expect(writerBlockedByReader).toBe(true);
                expect(callbackHasEpoch).toBe(false);
                continueRead();
                continueMove();
                const [categoryBefore, moved] = await Promise.all([read, move]);
                expect(categoryBefore).toBe("Concurrent private/Docs");
                expect(moved.movedDocuments).toBe(2);
            };
            await Promise.race([
                concurrent(),
                new Promise<never>((_, reject) => {
                    watchdog = setTimeout(() => reject(Error("folder/read lock watchdog")), 12_000);
                }),
            ]);
        } finally {
            if (watchdog) clearTimeout(watchdog);
            continueRead();
            continueMove();
            await Promise.allSettled([read, move]);
            mockActiveDb = test.db;
            await Promise.all([reader.close(), writer.close()]);
        }
        const moved = await test.db
            .select({ id: document.id, category: document.category })
            .from(document)
            .where(inArray(document.id, ids))
            .orderBy(document.id);
        expect(moved.map(row => row.category)).toEqual(["Concurrent Docs", "Concurrent Docs"]);
        expect(await titlesFor("ben")).toEqual(
            expect.arrayContaining(["Concurrent first", "Concurrent second"])
        );
        expect(await titlesFor("cy")).not.toContain("Concurrent first");
    });

    it.each(["rename", "delete"] as const)(
        "refuses a %s when its callback changes the captured document membership",
        async operation => {
            const { createFolder, renameFolder, deleteFolder } = await import("~/server/folders");
            const path = "Membership " + operation;
            await createFolder(companyId, path);
            await addDoc("Captured " + operation, path);
            const changeMembership = async (tx: Tx) => {
                await tx.insert(document).values({
                    companyId,
                    url: "local://late-" + operation,
                    title: "Late " + operation,
                    category: path,
                });
            };
            const pending =
                operation === "rename"
                    ? renameFolder(companyId, path, path + " moved", changeMembership)
                    : deleteFolder(companyId, path, changeMembership);
            await expect(pending).rejects.toMatchObject({ code: "folder_changed", status: 409 });
            const current = await test.db
                .select({ title: document.title, category: document.category })
                .from(document)
                .where(eq(document.category, path));
            expect(current).toEqual([{ title: "Captured " + operation, category: path }]);
        }
    );

    it("keeps a private subfolder private when it is moved to the top level", async () => {
        const { createFolderAs, renameFolderAs } = await import(
            "~/server/workspace/folder-actions"
        );
        const ada = await ctxFor("ada");
        await createFolderAs(ada, "Plans");
        await createFolderAs(ada, "Plans/Comp");
        await addDoc("Salaries", "Plans/Comp");
        expect(await titlesFor("ben")).not.toContain("Salaries");

        const moved = await renameFolderAs(ada, "Plans/Comp", "Comp");

        expect(moved.access).toBe("kept_audience");
        expect(await titlesFor("ben")).not.toContain("Salaries");
        expect(await titlesFor("ada")).toContain("Salaries");
    });

    it("stops an editor publishing the owner's files by moving a subfolder out", async () => {
        const { createFolderAs, renameFolderAs } = await import(
            "~/server/workspace/folder-actions"
        );
        const ada = await ctxFor("ada");
        const ben = await ctxFor("ben");
        await createFolderAs(ada, "Board");
        await setAudience("Board", true, [
            { who: "ada", level: "manage" },
            { who: "ben", level: "edit" },
        ]);
        await createFolderAs(ben, "Board/Drop");
        await addDoc("Board minutes", "Board/Drop");

        await renameFolderAs(ben, "Board/Drop", "Drop");

        expect(await titlesFor("cy")).not.toContain("Board minutes");
        expect(await titlesFor("ada")).toContain("Board minutes");
        expect(await titlesFor("ben")).toContain("Board minutes");
    });

    it("lets you file your own private folder into a team folder, where the team sees it", async () => {
        const { createFolderAs, renameFolderAs } = await import(
            "~/server/workspace/folder-actions"
        );
        const ada = await ctxFor("ada");
        await createFolderAs(ada, "Team");
        // Publish Team to everyone; keep Ada's manage grant.
        await setAudience("Team", false, [{ who: "ada", level: "manage" }]);
        await createFolderAs(ada, "Drafts");
        await createFolderAs(ada, "Drafts/Launch");
        await addDoc("Launch draft", "Drafts/Launch");
        expect(await titlesFor("cy")).not.toContain("Launch draft");

        const moved = await renameFolderAs(ada, "Drafts/Launch", "Team/Launch");

        expect(moved.access).toBe("inherits_folder");
        expect(await titlesFor("cy")).toContain("Launch draft");
    });

    it("lets you file your own private top-level folder into a team folder, as a file would", async () => {
        const { createFolderAs, renameFolderAs } = await import(
            "~/server/workspace/folder-actions"
        );
        const ada = await ctxFor("ada");
        await createFolderAs(ada, "Pitch");
        await addDoc("Pitch deck", "Pitch");
        expect(await titlesFor("cy")).not.toContain("Pitch deck");

        const moved = await renameFolderAs(ada, "Pitch", "Team/Pitch");

        expect(moved.access).toBe("inherits_folder");
        expect(await titlesFor("cy")).toContain("Pitch deck");
    });

    it("keeps a folder private to you when you only rename it, or share it first", async () => {
        const { createFolderAs, renameFolderAs } = await import(
            "~/server/workspace/folder-actions"
        );
        const ada = await ctxFor("ada");
        await createFolderAs(ada, "Team/Mine");
        await setAudience("Team/Mine", true, [{ who: "ada", level: "manage" }]);
        await addDoc("Mine note", "Team/Mine");
        expect((await renameFolderAs(ada, "Team/Mine", "Team/Mine still")).access).toBe(
            "unchanged"
        );
        expect(await titlesFor("cy")).not.toContain("Mine note");

        await createFolderAs(ada, "Duo");
        await setAudience("Duo", true, [
            { who: "ada", level: "manage" },
            { who: "ben", level: "view" },
        ]);
        await addDoc("Duo note", "Duo");
        expect((await renameFolderAs(ada, "Duo", "Team/Duo")).access).toBe("unchanged");
        expect(await titlesFor("cy")).not.toContain("Duo note");
        expect(await titlesFor("ben")).toContain("Duo note");
    });

    it("keeps a file's audience when someone moves it out of a private folder", async () => {
        const { applyDocumentMoveDefaults } = await import("~/server/workspace/ownership");
        // Board is Ada (manage) + Ben (edit); Team is workspace-wide.
        const id = await addDoc("Board budget", "Board");
        await test.db.update(document).set({ category: "Team" }).where(eq(document.id, id));
        const result = await applyDocumentMoveDefaults(
            test.db,
            { companyId, userPk: pk.ben!, authUserId: "auth_ben" },
            { id, fromCategory: "Board", toCategory: "Team" }
        );
        expect(result).toBe("kept_audience");
        expect(await titlesFor("cy")).not.toContain("Board budget");
        expect(await titlesFor("ben")).toContain("Board budget");
    });

    it("makes a folder that springs into being with an upload private to the uploader", async () => {
        const { applyDocumentCreationDefaults } = await import("~/server/workspace/ownership");
        const id = await addDoc("Offer letter", "Hiring/Offers");
        await applyDocumentCreationDefaults(
            test.db,
            { companyId, userPk: pk.ada!, authUserId: "auth_ada" },
            [{ id, category: "Hiring/Offers" }]
        );
        expect(await titlesFor("cy")).not.toContain("Offer letter");
        expect(await titlesFor("ada")).toContain("Offer letter");
    });

    it("never publishes a restricted folder's files when the folder is deleted", async () => {
        const { createFolderAs, deleteFolderAs } = await import(
            "~/server/workspace/folder-actions"
        );
        const ada = await ctxFor("ada");
        await createFolderAs(ada, "Secret");
        await addDoc("Secret plan", "Secret");
        await deleteFolderAs(ada, "Secret");
        expect(await titlesFor("cy")).not.toContain("Secret plan");
        expect(await titlesFor("ada")).toContain("Secret plan");
    });

    it("gives a second person's folder its own name instead of silently doing nothing", async () => {
        const { createFolderAs } = await import("~/server/workspace/folder-actions");
        const ada = await ctxFor("ada");
        const cy = await ctxFor("cy");
        await createFolderAs(ada, "Notes");
        const made = await createFolderAs(cy, "Notes");
        expect(made.renamedTo).toBe("Notes (2)");
        const rows = await test.db.select({ name: category.name }).from(category);
        expect(rows.map(r => r.name)).toEqual(expect.arrayContaining(["Notes", "Notes (2)"]));
    });

    it("never names a renamed or deleted private folder in someone else's feed", async () => {
        const { createFolderAs, renameFolderAs, deleteFolderAs } = await import(
            "~/server/workspace/folder-actions"
        );
        const { listActivity } = await import("~/server/workspace/activity");
        const { workspaceActivity } = await import("~/server/db/schema");
        const ada = await ctxFor("ada");
        await createFolderAs(ada, "Layoffs");
        await renameFolderAs(ada, "Layoffs", "Reorg");
        await createFolderAs(ada, "Acquisition");
        await deleteFolderAs(ada, "Acquisition");
        // An older row written before folder ids were recorded: path only.
        await test.db.insert(workspaceActivity).values({
            companyId,
            actorUserId: "auth_ada",
            verb: "created_folder",
            targetType: "folder",
            targetLabel: "Old secret",
            targetPath: "Old secret",
        });

        const cyFeed = JSON.stringify((await listActivity(await ctxFor("cy"))).entries);
        for (const name of ["Layoffs", "Reorg", "Acquisition", "Old secret"]) {
            expect(cyFeed).not.toContain(name);
        }
        const adaFeed = JSON.stringify((await listActivity(ada)).entries);
        expect(adaFeed).toContain("Reorg");
    });

    it("never names a private folder something left, or a name a folder had while private", async () => {
        const { createFolderAs, renameFolderAs } = await import(
            "~/server/workspace/folder-actions"
        );
        const { listActivity, recordActivity } = await import("~/server/workspace/activity");
        const { documentGrants } = await import("~/server/db/schema");
        const ada = await ctxFor("ada");
        await createFolderAs(ada, "Vault");
        // A subfolder made in private, then filed into Team where Cy sees it.
        await createFolderAs(ada, "Vault/Roadmap");
        await renameFolderAs(ada, "Vault/Roadmap", "Team/Roadmap");
        // A file Ada filed from Vault into Team.
        const pitch = await addDoc("Vault pitch", "Team");
        await recordActivity(test.db, {
            companyId,
            actorUserId: "auth_ada",
            verb: "moved",
            targetType: "document",
            targetId: pitch,
            targetLabel: "Vault pitch",
            targetPath: "Team",
            detail: { from: "Vault", to: "Team", access: "inherits_folder" },
        });
        // A file still in Vault that Ada shared with Cy alone.
        const memo = await addDoc("Vault memo", "Vault");
        await test.db.insert(documentGrants).values({
            companyId,
            documentId: BigInt(memo),
            principalType: "user",
            principalId: pk.cy!.toString(),
            level: "view",
            grantedBy: "auth_ada",
        });
        await recordActivity(test.db, {
            companyId,
            actorUserId: "auth_ada",
            verb: "added",
            targetType: "document",
            targetId: memo,
            targetLabel: "Vault memo",
            targetPath: "Vault",
        });
        // A team folder renamed in the open: its old name was never private.
        await createFolderAs(ada, "Team/Q3");
        await renameFolderAs(ada, "Team/Q3", "Team/Q3 final");

        const entries = (await listActivity(await ctxFor("cy"))).entries;
        const cyFeed = JSON.stringify(entries);
        expect(cyFeed).toContain("Vault pitch");
        expect(cyFeed).toContain("Vault memo");
        expect(cyFeed.replace(/Vault (pitch|memo)/g, "")).not.toContain("Vault");

        const roadmap = entries.filter(
            e => e.targetType === "folder" && e.targetLabel === "Roadmap"
        );
        expect(roadmap.map(e => e.verb).sort()).toEqual(["created_folder", "moved"]);
        expect(roadmap.every(e => e.targetPath === "Team/Roadmap")).toBe(true);
        const memoRow = entries.find(e => e.targetLabel === "Vault memo");
        expect(memoRow?.targetPath).toBeNull();
        const q3 = entries.find(e => e.verb === "renamed" && e.targetPath === "Team/Q3 final");
        expect(q3?.detail?.from).toBe("Team/Q3");

        // Ada, who did all of it, still sees her own history as it happened.
        const adaFeed = JSON.stringify((await listActivity(ada)).entries);
        expect(adaFeed).toContain('"from":"Vault"');
    });
});
