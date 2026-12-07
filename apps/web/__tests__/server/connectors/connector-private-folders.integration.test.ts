/**
 * Connector folders against a real Postgres: where Notion pages and Obsidian
 * notes land, and who can see them.
 *
 * - A claimed folder is restricted with a manage grant for its owner, so the
 *   owner sees it and other members do not.
 * - Two Notion connections whose workspace names clean to the same path get
 *   separate folders; neither sees the other's pages.
 * - A Notion connection's folder is followed by its remembered id, and
 *   following it grants nobody new: the folder stays its owner's.
 * - An Obsidian vault re-imported by its importer finds its folder again; a
 *   second person's vault of the same name gets "(2)".
 * - A root folder that already existed keeps the audience it had.
 *
 * Gated like the other integration suites: runs only when
 * LAUNCHSTACK_TEST_DATABASE_URL (or DATABASE_URL) points at a local server.
 */
import { and, eq, inArray } from "drizzle-orm";

import { category, company } from "@launchstack/store/schema";
import type { DbClient } from "@launchstack/store/client";

import { createFounderWeeklyReviewTestDatabase } from "../../founderWeeklyReview/testDb";

let mockActiveDb: DbClient | null = null;
jest.mock("~/server/db", () => ({
    get db() {
        if (!mockActiveDb) throw new Error("test database not ready");
        return mockActiveDb;
    },
}));
jest.mock("~/server/engine", () => ({ getEngine: () => undefined }));
jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));
jest.mock("~/server/services/connectors/gmail/connections", () => ({
    getGmailAccessToken: jest.fn(async () => "fixture-access-token"),
}));
jest.mock("~/server/services/microsoft/connections", () => ({
    getMicrosoftAccessToken: jest.fn(async () => "fixture-access-token"),
    markMicrosoftConnectionRevoked: jest.fn(),
}));
jest.mock("~/server/services/connectors/gmail/sink", () => ({
    createGmailSink: jest.fn(async () => ({
        store: jest.fn(() => {
            throw new Error("the empty mailbox has no items to store");
        }),
    })),
    listKnownSourceIds: jest.fn(async () => []),
    markMissingDocuments: jest.fn(),
}));
jest.mock("~/server/services/connectors/outlook/sink", () => ({
    createOutlookSink: jest.fn(async () => ({
        store: jest.fn(() => {
            throw new Error("the empty mailbox has no items to store");
        }),
    })),
    listKnownSourceIds: jest.fn(async () => []),
    markMissingDocuments: jest.fn(),
}));

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

describeDb("connector private folders (integration)", () => {
    jest.setTimeout(120_000);

    let test: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;
    let companyId: bigint;
    const pk: Record<string, bigint> = {};

    type Person = "ada" | "ben";

    function owner(name: Person) {
        return { companyId, userPk: pk[name]!, authUserId: `auth_${name}` };
    }

    async function visibleFolders(name: Person): Promise<string[]> {
        const { buildWorkspaceContext } = await import("~/lib/require-workspace-context");
        const { builtinRolePermissions } = await import("~/lib/authz/permissions");
        const { listVisibleFolders } = await import("~/server/folders");
        // Members, not admins: folder admins see every restricted folder by design.
        const ctx = buildWorkspaceContext({
            authUserId: `auth_${name}`,
            userPk: pk[name]!,
            companyId,
            role: "member",
            status: "active",
            permissions: builtinRolePermissions("member")!,
        });
        return (await listVisibleFolders(companyId, await ctx.documentScope()))
            .map(folder => folder.path)
            .sort();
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
        for (const name of ["ada", "ben"] as const) {
            const [u] = await test.db
                .insert(users)
                .values({ name, email: `${name}@acme.test`, userId: `auth_${name}`, companyId })
                .returning();
            pk[name] = BigInt(u!.id);
            await test.db.insert(userCompanyMemberships).values({
                userId: pk[name],
                companyId,
                role: "member",
                status: "active",
            });
        }
    });

    afterAll(async () => {
        mockActiveDb = null;
        await test?.close();
    });

    it("gives same-named Notion workspaces separate folders, each private to its connector", async () => {
        const { ensureNotionFolder } = await import("~/server/services/connectors/notion/folder");

        const adas = await ensureNotionFolder({
            owner: owner("ada"),
            workspaceName: "Acme",
            rememberedCategoryId: null,
        });
        const bens = await ensureNotionFolder({
            owner: owner("ben"),
            workspaceName: "Acme",
            rememberedCategoryId: null,
        });

        expect(adas.path).toBe("Notion/Acme");
        expect(bens.path).toBe("Notion/Acme (2)");
        expect(await visibleFolders("ada")).toContain("Notion/Acme");
        expect(await visibleFolders("ada")).not.toContain("Notion/Acme (2)");
        expect(await visibleFolders("ben")).toContain("Notion/Acme (2)");
        expect(await visibleFolders("ben")).not.toContain("Notion/Acme");
    });

    it("follows a connection's remembered folder without granting anyone new", async () => {
        const { ensureNotionFolder } = await import("~/server/services/connectors/notion/folder");
        const first = await ensureNotionFolder({
            owner: owner("ada"),
            workspaceName: "Globex",
            rememberedCategoryId: null,
        });
        expect(await visibleFolders("ben")).not.toContain(first.path);

        // Even a caller that is not the owner gets the folder back, never a
        // grant on it: per-user connections only ever sync as their owner.
        const after = await ensureNotionFolder({
            owner: owner("ben"),
            workspaceName: "Globex",
            rememberedCategoryId: first.categoryId,
        });

        expect(after).toEqual(first);
        expect(await visibleFolders("ben")).not.toContain(first.path);
        expect(await visibleFolders("ada")).toContain(first.path);
    });

    it("finds an importer's own vault again, and numbers someone else's of the same name", async () => {
        const { ensureVaultFolder } = await import("~/server/services/connectors/obsidian/folder");

        const adas = await ensureVaultFolder(owner("ada"), "Notes");
        const adasAgain = await ensureVaultFolder(owner("ada"), "Notes");
        const bens = await ensureVaultFolder(owner("ben"), "Notes");

        expect(adas).toBe("Obsidian/Notes");
        expect(adasAgain).toBe("Obsidian/Notes");
        expect(bens).toBe("Obsidian/Notes (2)");
        expect(await visibleFolders("ben")).not.toContain("Obsidian/Notes");
    });

    it("leaves a root folder that already existed with the audience it had", async () => {
        const { createFolder } = await import("~/server/folders");
        const { folderSettings } = await import("~/server/db/schema");
        const { claimPrivateFolder } = await import("~/server/services/connectors/private-folder");
        await createFolder(companyId, "Shared");

        const claimed = await claimPrivateFolder({
            owner: owner("ada"),
            root: "Shared",
            name: "Ada's",
            fallback: "Folder",
        });

        const [root] = await test.db
            .select({ id: category.id })
            .from(category)
            .where(and(eq(category.companyId, companyId), eq(category.name, "Shared")))
            .limit(1);
        const rootSettings = await test.db
            .select()
            .from(folderSettings)
            .where(eq(folderSettings.categoryId, BigInt(root!.id)));
        expect(rootSettings).toEqual([]);
        expect(await visibleFolders("ben")).toContain("Shared");
        expect(await visibleFolders("ben")).not.toContain(claimed.path);
    });

    it.each([
        { provider: "gmail", root: "Gmail" },
        { provider: "outlook", root: "Outlook" },
    ] as const)(
        "$provider sync creates exact mailbox rows beside legacy spellings and applies privacy settings",
        async ({ provider, root }) => {
            const {
                connectorConnections,
                folderGrants,
                folderSettings,
                gmailSyncScope,
                gmailSyncState,
                outlookSyncScope,
                outlookSyncState,
            } = await import("~/server/db/schema");
            const accountEmail = `ada-${provider}@acme.test`;
            const path = `${root}/${accountEmail}`;
            const legacy = await test.db
                .insert(category)
                .values([
                    { companyId, name: `${root} ` },
                    { companyId, name: `${root} /${accountEmail} ` },
                ])
                .returning();
            const [connection] = await test.db
                .insert(connectorConnections)
                .values({
                    companyId,
                    provider,
                    providerAccountId: accountEmail,
                    providerAccountEmail: accountEmail,
                    grantedByUserId: pk.ada!,
                    ownerUserId: pk.ada!,
                    scopes: provider === "gmail" ? "gmail.readonly" : "Mail.Read",
                    status: "active",
                })
                .returning();
            const scope = provider === "gmail" ? gmailSyncScope : outlookSyncScope;
            await test.db.insert(scope).values({
                connectionId: connection!.id,
                kind: provider === "gmail" ? "label" : "folder",
                value: "inbox",
                name: "Inbox",
            });

            const requestedPaths: string[] = [];
            const realFetch = global.fetch;
            global.fetch = jest.fn(async (input: RequestInfo | URL) => {
                const url = new URL(input instanceof Request ? input.url : String(input));
                requestedPaths.push(url.pathname);
                if (url.origin === "https://gmail.googleapis.com") {
                    if (url.pathname.endsWith("/profile"))
                        return Response.json({ emailAddress: accountEmail, historyId: "1" });
                    if (url.pathname.endsWith("/labels"))
                        return Response.json({ labels: [{ id: "inbox", name: "Inbox" }] });
                    if (url.pathname.endsWith("/threads")) return Response.json({ threads: [] });
                }
                if (url.origin === "https://graph.microsoft.com") {
                    if (url.pathname === "/v1.0/me")
                        return Response.json({ id: accountEmail, mail: accountEmail });
                    if (url.pathname === "/v1.0/me/mailFolders/inbox/messages/delta")
                        return Response.json({
                            value: [],
                            "@odata.deltaLink": `${url.origin}${url.pathname}?cursor=1`,
                        });
                }
                throw new Error(`Unexpected mailbox fixture request ${url.origin}${url.pathname}`);
            });
            try {
                const result =
                    provider === "gmail"
                        ? await (
                              await import("~/server/services/connectors/gmail/sync-service")
                          ).runGmailSync(connection!.id)
                        : await (
                              await import("~/server/services/connectors/outlook/sync-service")
                          ).runOutlookSync(connection!.id);
                expect(result.outcome).toBe("synced");
                expect(result).toMatchObject({ report: { discovered: 0, failed: [] } });
            } finally {
                global.fetch = realFetch;
            }
            expect(requestedPaths).toContain(
                provider === "gmail"
                    ? "/gmail/v1/users/me/threads"
                    : "/v1.0/me/mailFolders/inbox/messages/delta"
            );
            const state = provider === "gmail" ? gmailSyncState : outlookSyncState;
            const [completed] = await test.db
                .select()
                .from(state)
                .where(eq(state.connectionId, connection!.id));
            expect(completed).toMatchObject({ lastSyncStatus: "ok", syncLockedAt: null });

            const exact = await test.db
                .select()
                .from(category)
                .where(
                    and(eq(category.companyId, companyId), inArray(category.name, [root, path]))
                );
            expect(exact.map(row => row.name).sort()).toEqual([root, path].sort());
            const settings = await test.db
                .select()
                .from(folderSettings)
                .where(
                    inArray(
                        folderSettings.categoryId,
                        exact.map(row => BigInt(row.id))
                    )
                );
            expect(settings).toHaveLength(2);
            expect(settings.every(row => row.visibility === "restricted")).toBe(true);
            const mailbox = exact.find(row => row.name === path)!;
            const grants = await test.db
                .select()
                .from(folderGrants)
                .where(eq(folderGrants.categoryId, BigInt(mailbox.id)));
            expect(grants).toEqual([
                expect.objectContaining({
                    principalType: "user",
                    principalId: pk.ada!.toString(),
                    level: "manage",
                    grantedBy: "auth_ada",
                }),
            ]);
            expect(
                await test.db
                    .select()
                    .from(category)
                    .where(
                        inArray(
                            category.id,
                            legacy.map(row => row.id)
                        )
                    )
                    .orderBy(category.id)
            ).toEqual(legacy);
        }
    );
});
