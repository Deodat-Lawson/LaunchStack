/**
 * "Share from the row" against a real Postgres: adding people to one file or
 * one folder without resending everyone, what the answer carries, and that
 * it is exactly what the lists would load afterwards.
 *
 * Gated like the other integration suites: runs only when
 * LAUNCHSTACK_TEST_DATABASE_URL (or DATABASE_URL) points at a local server.
 */
import { and, eq } from "drizzle-orm";

import { company, document } from "@launchstack/store/schema";
import type { DbClient } from "@launchstack/store/client";

import { createFounderWeeklyReviewTestDatabase } from "../../founderWeeklyReview/testDb";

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

type Who = "owner" | "admin" | "member" | "cy";
const ROLES: Record<Who, string> = {
    owner: "owner",
    admin: "admin",
    member: "member",
    cy: "member",
};
const NAMES: Record<Who, string> = {
    owner: "Dev Owner",
    admin: "Dev Admin",
    member: "Dev Member",
    cy: "Cy",
};

describeDb("share from the row (integration)", () => {
    jest.setTimeout(120_000);

    let test: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;
    let companyId: bigint;
    const pk = {} as Record<Who, bigint>;
    let launchDocId: number;

    async function ctxFor(who: Who) {
        const { buildWorkspaceContext } = await import("~/lib/require-workspace-context");
        const { builtinRolePermissions } = await import("~/lib/authz/permissions");
        return buildWorkspaceContext({
            authUserId: `auth_${who}`,
            userPk: pk[who],
            companyId,
            role: ROLES[who],
            status: "active",
            permissions: builtinRolePermissions(ROLES[who])!,
        });
    }

    const person = (who: Who, level: "view" | "edit" | "manage" = "view") => ({
        principalType: "user" as const,
        principalId: pk[who].toString(),
        level,
    });

    /** What `/api/fetchDocument` would answer for these rows, as `who`. */
    async function listedDocuments(who: Who) {
        const { scopedDocumentWhere } = await import("~/lib/authz/scope");
        const { accessSubject } = await import("~/server/workspace/item-access");
        const { describeDocumentAccess } = await import("~/server/workspace/source-access");
        const ctx = await ctxFor(who);
        const rows = await test.db
            .select({ id: document.id, category: document.category })
            .from(document)
            .where(scopedDocumentWhere(companyId, await ctx.documentScope()));
        const described = await describeDocumentAccess(
            companyId,
            await accessSubject(ctx),
            rows.map(r => ({ id: Number(r.id), category: r.category })),
            ctx.authUserId
        );
        return described.access;
    }

    /** What `/api/folders` would answer, as `who`. */
    async function listedFolders(who: Who) {
        const { listVisibleFolders } = await import("~/server/folders");
        const { accessSubject } = await import("~/server/workspace/item-access");
        const ctx = await ctxFor(who);
        const folders = await listVisibleFolders(
            companyId,
            await ctx.documentScope(),
            await accessSubject(ctx)
        );
        return new Map(folders.map(f => [f.path, f.access]));
    }

    async function activityCount() {
        const { workspaceActivity } = await import("~/server/db/schema");
        const rows = await test.db
            .select({ id: workspaceActivity.id })
            .from(workspaceActivity)
            .where(eq(workspaceActivity.companyId, companyId));
        return rows.length;
    }

    async function auditActions(targetType: string) {
        const { workspaceAuditEvents } = await import("~/server/db/schema");
        const rows = await test.db
            .select({ action: workspaceAuditEvents.action })
            .from(workspaceAuditEvents)
            .where(
                and(
                    eq(workspaceAuditEvents.companyId, companyId),
                    eq(workspaceAuditEvents.targetType, targetType)
                )
            );
        return rows.map(r => r.action);
    }

    async function addDoc(title: string, cat: string, owner: Who = "owner") {
        const { applyDocumentCreationDefaults } = await import("~/server/workspace/ownership");
        const [d] = await test.db
            .insert(document)
            .values({ companyId, url: `local://${title}`, category: cat, title })
            .returning();
        await applyDocumentCreationDefaults(
            test.db,
            { companyId, userPk: pk[owner], authUserId: `auth_${owner}` },
            [{ id: d!.id, category: cat }]
        );
        return Number(d!.id);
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
        for (const who of Object.keys(ROLES) as Who[]) {
            const [u] = await test.db
                .insert(users)
                .values({
                    name: NAMES[who],
                    email: `${who}@acme.test`,
                    userId: `auth_${who}`,
                    companyId,
                })
                .returning();
            pk[who] = BigInt(u!.id);
            await test.db
                .insert(userCompanyMemberships)
                .values({ userId: pk[who], companyId, role: ROLES[who], status: "active" });
        }

        // Dev Owner's private folder "Launch", a subfolder, and two files.
        const { createFolderAs } = await import("~/server/workspace/folder-actions");
        const owner = await ctxFor("owner");
        await createFolderAs(owner, "Launch");
        await createFolderAs(owner, "Launch/Specs");
        launchDocId = await addDoc("Launch Architecture.png", "Launch");
        await addDoc("Launch spec", "Launch/Specs");
    });

    afterAll(async () => {
        mockActiveDb = null;
        await test?.close();
    });

    it("adds two people to one file in a private folder, and the row says Shared with their faces", async () => {
        const { changeDocumentPeople } = await import("~/server/workspace/document-access");
        const before = await activityCount();

        const change = await changeDocumentPeople(await ctxFor("owner"), launchDocId, {
            add: [person("admin"), person("member")],
        });

        expect(change.folders).toEqual([]);
        expect(change.documents).toHaveLength(1);
        expect(change.documents[0]!.id).toBe(launchDocId);
        expect(change.documents[0]!.access).toMatchObject({
            audience: "shared",
            principalCount: 3,
            peopleCount: 2,
            canManage: true,
            canDelete: true,
            reachIn: false,
            sharedBy: null,
        });
        expect(change.documents[0]!.access.people?.map(p => p.name)).toEqual([
            "Dev Admin",
            "Dev Member",
        ]);
        expect(change.added.map(p => [p.name, p.authUserId, p.level])).toEqual([
            ["Dev Admin", "auth_admin", "view"],
            ["Dev Member", "auth_member", "view"],
        ]);
        expect(change.raised).toEqual([]);
        expect(change.removed).toEqual([]);

        // Exactly the row the documents list now loads.
        const listed = await listedDocuments("owner");
        expect(change.documents[0]!.access).toEqual(listed.get(launchDocId));

        // One line in the team feed, an audit line per person, a notice each.
        expect(await activityCount()).toBe(before + 1);
        expect(
            (await auditActions("document")).filter(a => a === "document.grant_added")
        ).toHaveLength(2);
        const { workspaceNotifications } = await import("~/server/db/schema");
        const notices = await test.db
            .select({ recipient: workspaceNotifications.recipientUserId })
            .from(workspaceNotifications)
            .where(eq(workspaceNotifications.companyId, companyId));
        expect(notices.map(n => n.recipient).sort()).toEqual(["auth_admin", "auth_member"]);
    });

    it("shows a recipient the file on its own, from the person who shared it", async () => {
        const listed = await listedDocuments("admin");
        expect(listed.get(launchDocId)).toMatchObject({
            audience: "shared",
            principalCount: 3,
            reachIn: true,
            sharedBy: { authUserId: "auth_owner", name: "Dev Owner" },
            canManage: false,
        });
        // The other recipient; the owner is the "from", not a face (their uploader grant).
        expect(listed.get(launchDocId)?.people?.map(p => p.name)).toEqual(["Dev Member"]);
        // The folder stays closed to them.
        expect((await listedFolders("admin")).has("Launch")).toBe(false);
    });

    it("raises someone added again at a higher level, says from what, and Undo puts it back", async () => {
        const { changeDocumentPeople } = await import("~/server/workspace/document-access");
        const owner = await ctxFor("owner");
        const before = await activityCount();

        const raised = await changeDocumentPeople(owner, launchDocId, {
            add: [person("admin", "edit"), person("member", "view")],
        });
        expect(raised.added).toEqual([]);
        expect(raised.raised.map(p => [p.name, p.from, p.level])).toEqual([
            ["Dev Admin", "view", "edit"],
        ]);
        // A raise is not a new share: no feed line.
        expect(await activityCount()).toBe(before);

        const undone = await changeDocumentPeople(owner, launchDocId, {
            set: [person("admin", "view")],
        });
        expect(undone.raised).toEqual([]);
        expect(undone.documents[0]!.access.people?.find(p => p.name === "Dev Admin")?.level).toBe(
            "view"
        );
        expect(
            (await auditActions("document")).filter(a => a === "document.grant_changed")
        ).toHaveLength(2);
    });

    it("refuses someone who can't manage the file", async () => {
        const { changeDocumentPeople } = await import("~/server/workspace/document-access");
        await expect(
            changeDocumentPeople(await ctxFor("admin"), launchDocId, { add: [person("cy")] })
        ).rejects.toMatchObject({ status: 403 });
    });

    it("refuses to take away the last grant that lets you manage a restricted file", async () => {
        const { changeDocumentPeople } = await import("~/server/workspace/document-access");
        const owner = await ctxFor("owner");
        const loose = await addDoc("Loose note", "Unfiled");
        await expect(
            changeDocumentPeople(owner, loose, {
                add: [person("cy")],
                remove: [{ principalType: "user", principalId: pk.owner.toString() }],
            })
        ).rejects.toMatchObject({ status: 403 });
        // Nothing was written.
        const listed = await listedDocuments("owner");
        expect(listed.get(loose)).toMatchObject({ audience: "private" });
        expect(listed.get(loose)).not.toHaveProperty("people");
    });

    it("rejects a principal who is not an active member when adding, but removes one freely", async () => {
        const { changeDocumentPeople } = await import("~/server/workspace/document-access");
        const owner = await ctxFor("owner");
        await expect(
            changeDocumentPeople(owner, launchDocId, {
                add: [{ principalType: "user", principalId: "999999", level: "view" }],
            })
        ).rejects.toMatchObject({ status: 400 });

        const removed = await changeDocumentPeople(owner, launchDocId, {
            remove: [{ principalType: "user", principalId: pk.member.toString() }],
        });
        expect(removed.removed.map(p => p.name)).toEqual(["Dev Member"]);
        expect(removed.documents[0]!.access).toMatchObject({ principalCount: 2, peopleCount: 1 });
        expect((await listedDocuments("member")).has(launchDocId)).toBe(false);
    });

    it("adds someone to a folder and answers with every row beneath it, as the lists load them", async () => {
        const { changeFolderPeopleByPath } = await import("~/server/workspace/folder-access");
        const before = await activityCount();

        const change = await changeFolderPeopleByPath(await ctxFor("owner"), "Launch", {
            add: [person("cy")],
        });

        expect(change.added.map(p => p.name)).toEqual(["Cy"]);
        expect(change.folders.map(f => f.path)).toEqual(["Launch", "Launch/Specs"]);
        const [launch, specs] = change.folders;
        expect(launch!.access).toMatchObject({
            audience: "shared",
            ownAudience: true,
            principalCount: 2,
            peopleCount: 1,
        });
        expect(launch!.access.people?.map(p => p.name)).toEqual(["Cy"]);
        // The subfolder inherits: shared now too, but no faces of its own.
        expect(specs!.access).toMatchObject({ audience: "shared", ownAudience: false });
        expect(specs!.access).not.toHaveProperty("people");

        // Every file in or beneath it, each exactly as the documents list loads it.
        const listedDocs = await listedDocuments("owner");
        expect(change.documents.map(d => d.id).sort()).toEqual(
            [...listedDocs.keys()].filter(id => change.documents.some(d => d.id === id)).sort()
        );
        expect(change.documents).toHaveLength(2);
        for (const row of change.documents) expect(row.access).toEqual(listedDocs.get(row.id));
        // The architecture file: the owner, Cy through the folder, Admin on the file.
        expect(change.documents.find(d => d.id === launchDocId)?.access).toMatchObject({
            audience: "shared",
            principalCount: 3,
        });

        // And each folder exactly as /api/folders loads it.
        const listedFolderAccess = await listedFolders("owner");
        for (const row of change.folders) {
            expect(row.access).toEqual(listedFolderAccess.get(row.path));
        }

        expect(await activityCount()).toBe(before + 1);
        expect(await auditActions("folder")).toContain("folder.grant_added");
        // Cy sees the folder now.
        expect((await listedFolders("cy")).has("Launch")).toBe(true);
    });

    it("refuses a folder change from someone who can only view it, and keeps the owner's manage grant", async () => {
        const { changeFolderPeopleByPath } = await import("~/server/workspace/folder-access");
        await expect(
            changeFolderPeopleByPath(await ctxFor("cy"), "Launch", { add: [person("admin")] })
        ).rejects.toMatchObject({ status: 403 });
        await expect(
            changeFolderPeopleByPath(await ctxFor("owner"), "Launch", {
                remove: [{ principalType: "user", principalId: pk.owner.toString() }],
            })
        ).rejects.toMatchObject({ status: 403 });
    });

    it("stores a folder that only exists through its files before sharing it", async () => {
        const { changeFolderPeopleByPath } = await import("~/server/workspace/folder-access");
        const { category } = await import("@launchstack/store/schema");
        // A workspace-wide folder implied by a file, with no row of its own.
        const [d] = await test.db
            .insert(document)
            .values({ companyId, url: "local://imported", category: "Imported/2026", title: "Imp" })
            .returning();
        expect(
            await test.db.select().from(category).where(eq(category.name, "Imported"))
        ).toHaveLength(0);

        const change = await changeFolderPeopleByPath(await ctxFor("owner"), "Imported", {
            add: [person("cy", "edit")],
        });

        expect(
            await test.db.select().from(category).where(eq(category.name, "Imported"))
        ).toHaveLength(1);
        // Workspace-wide: a grant only raises Cy's level, so no faces.
        expect(change.folders.map(f => [f.path, f.access.audience])).toEqual([
            ["Imported", "workspace"],
            ["Imported/2026", "workspace"],
        ]);
        expect(change.folders[0]!.access).not.toHaveProperty("people");
        expect(change.documents.map(d => d.id)).toEqual([Number(d!.id)]);
    });

    it("answers the dialog's PUT with the rows too", async () => {
        const { setFolderAccessByPath } = await import("~/server/workspace/folder-access");
        const { setDocumentAccess } = await import("~/server/workspace/document-access");
        const owner = await ctxFor("owner");

        const folder = await setFolderAccessByPath(owner, "Launch", {
            visibility: "restricted",
            grants: [person("owner", "manage")],
        });
        expect(folder.visibility).toBe("restricted");
        expect(folder.rows.folders.map(f => [f.path, f.access.audience])).toEqual([
            ["Launch", "private"],
            ["Launch/Specs", "private"],
        ]);
        // The file Admin was added to stays shared.
        expect(folder.rows.documents.find(d => d.id === launchDocId)?.access.audience).toBe(
            "shared"
        );

        const doc = await setDocumentAccess(owner, launchDocId, {
            restricted: false,
            grants: [person("owner", "manage")],
        });
        expect(doc.grants).toHaveLength(1);
        expect(doc.rows).toEqual({
            folders: [],
            documents: [
                {
                    id: launchDocId,
                    access: (await listedDocuments("owner")).get(launchDocId),
                },
            ],
        });
        expect(doc.rows.documents[0]!.access.audience).toBe("private");
    });
});
