import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, sql } from "drizzle-orm";
import { category, company, document } from "@launchstack/store/schema";
import type { DbClient } from "@launchstack/store/client";
import { folderGrants, users } from "~/server/db/schema";
import { createFolder, deleteFolder, FolderError } from "~/server/folders";
import {
    closePersonalConnections,
    sweepMailboxOfClosedConnection,
} from "~/server/services/connectors/personal-connections";
import { createFounderWeeklyReviewTestDatabase } from "../../founderWeeklyReview/testDb";

const mockRequestDb = new AsyncLocalStorage<DbClient>();
let mockDefaultDb: DbClient;
jest.mock("~/server/db", () => ({
    get db() {
        return mockRequestDb.getStore() ?? mockDefaultDb;
    },
}));

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

describeDb("mailbox cleanup and folder deletion lock order", () => {
    jest.setTimeout(120_000);
    let fixture: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        mockDefaultDb = fixture.db;
    });
    afterAll(async () => {
        await fixture?.close();
    });

    async function seedMailbox(label: string, path: string) {
        const [workspace] = await fixture.db
            .insert(company)
            .values({ name: label, numberOfEmployees: "1" })
            .returning();
        const companyId = BigInt(workspace!.id);
        await createFolder(companyId, path);
        const [folder] = await fixture.db
            .select()
            .from(category)
            .where(and(eq(category.companyId, companyId), eq(category.name, path)));
        const [owner] = await fixture.db
            .insert(users)
            .values({
                companyId,
                name: label,
                email: label + "@example.test",
                userId: label,
            })
            .returning();
        await fixture.db.insert(folderGrants).values({
            companyId,
            categoryId: BigInt(folder!.id),
            principalType: "user",
            principalId: owner!.id.toString(),
            level: "manage",
            grantedBy: label,
        });
        const [doc] = await fixture.db
            .insert(document)
            .values({
                companyId,
                category: path,
                title: label,
                url: "https://example.test/mail",
            })
            .returning();
        return { companyId, path, folder: folder!, owner: owner!, doc: doc! };
    }

    async function waitForBlocker(waitingPid: number, blockingPid: number) {
        const deadline = Date.now() + 8_000;
        while (Date.now() < deadline) {
            const [row] = await fixture.db.execute<{ blocked: boolean }>(
                sql`SELECT ${blockingPid}::int = ANY(pg_blocking_pids(${waitingPid}::int)) AS blocked`
            );
            if (row!.blocked) return true;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        return false;
    }

    it.each(["offboarding", "late sweep"] as const)(
        "%s locks categories before waiting for a document and serializes a folder delete",
        async operation => {
            const { companyId, path, folder, owner, doc } = await seedMailbox(
                operation,
                "Gmail/owner@example.test"
            );
            const holder = await fixture.createSession();
            const cleaner = await fixture.createSession();
            const deleter = await fixture.createSession();
            let cleanup: Promise<unknown> | undefined;
            let deletion: Promise<unknown> | undefined;
            try {
                const [holding] = await holder.db.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`
                );
                const [cleaning] = await cleaner.db.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`
                );
                const [deleting] = await deleter.db.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`
                );
                expect(holding!.pid).not.toBe(cleaning!.pid);
                await holder.db.transaction(async tx => {
                    await tx.select().from(document).where(eq(document.id, doc.id)).for("update");
                    cleanup = mockRequestDb.run(cleaner.db, () =>
                        operation === "offboarding"
                            ? cleaner.db.transaction(inner =>
                                  closePersonalConnections(inner, companyId, BigInt(owner.id))
                              )
                            : sweepMailboxOfClosedConnection(companyId, 999999, path)
                    );
                    expect(await waitForBlocker(cleaning!.pid, holding!.pid)).toBe(true);
                    const probe = await tx
                        .transaction(inner =>
                            inner
                                .select()
                                .from(category)
                                .where(eq(category.id, folder.id))
                                .for("key share", { noWait: true })
                        )
                        .then(
                            () => "available",
                            (error: { code?: string; cause?: { code?: string } }) =>
                                error.cause?.code ?? error.code
                        );
                    expect(probe).toBe("55P03");
                    deletion = mockRequestDb
                        .run(deleter.db, () => deleteFolder(companyId, path))
                        .catch((error: unknown) => error);
                    expect(await waitForBlocker(deleting!.pid, cleaning!.pid)).toBe(true);
                });
                expect(await cleanup).toMatchObject({ documents: 1, folders: 1 });
                expect(await deletion).toBeInstanceOf(FolderError);
                expect(await deletion).toMatchObject({ code: "folder_not_found" });
            } finally {
                await Promise.allSettled([cleanup, deletion]);
                await Promise.all([holder.close(), cleaner.close(), deleter.close()]);
            }
        }
    );
    it.each(["offboarding", "late sweep"] as const)(
        "folder delete commits before %s enters mailbox cleanup",
        async operation => {
            const { companyId, path, folder, owner, doc } = await seedMailbox(
                "delete-first-" + operation,
                "Gmail/delete-first@example.test"
            );
            const deleter = await fixture.createSession();
            const cleaner = await fixture.createSession();
            let entered!: () => void;
            let release!: () => void;
            const locked = new Promise<void>(resolve => {
                entered = resolve;
            });
            const resume = new Promise<void>(resolve => {
                release = resolve;
            });
            let deletion: Promise<unknown> | undefined;
            let cleanup: Promise<unknown> | undefined;
            try {
                const [deleting] = await deleter.db.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`
                );
                const [cleaning] = await cleaner.db.execute<{ pid: number }>(
                    sql`SELECT pg_backend_pid() AS pid`
                );
                expect(deleting!.pid).not.toBe(cleaning!.pid);
                deletion = mockRequestDb.run(deleter.db, () =>
                    deleteFolder(companyId, path, async () => {
                        // The real operation holds namespace, category and document locks here.
                        entered();
                        await resume;
                    })
                );
                await Promise.race([
                    locked,
                    deletion.then(() => {
                        throw new Error("Delete did not reach its lock barrier");
                    }),
                ]);
                cleanup = mockRequestDb.run(cleaner.db, () =>
                    operation === "offboarding"
                        ? cleaner.db.transaction(tx =>
                              closePersonalConnections(tx, companyId, BigInt(owner.id))
                          )
                        : sweepMailboxOfClosedConnection(companyId, 999999, path)
                );
                expect(await waitForBlocker(cleaning!.pid, deleting!.pid)).toBe(true);
                release();
                expect(await deletion).toMatchObject({ movedDocuments: 1, deletedFolders: 1 });
                expect(await cleanup).toMatchObject({ documents: 0, folders: 0 });
                const [remaining] = await fixture.db
                    .select()
                    .from(document)
                    .where(eq(document.id, doc.id));
                expect(remaining?.category).toBe("Gmail");
                expect(
                    await fixture.db.select().from(category).where(eq(category.id, folder.id))
                ).toEqual([]);
            } finally {
                release();
                await Promise.allSettled([deletion, cleanup]);
                await Promise.all([deleter.close(), cleaner.close()]);
            }
        }
    );
});
