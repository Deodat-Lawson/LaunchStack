import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, inArray, sql } from "drizzle-orm";

import { configureDatabase, type DbClient } from "@launchstack/store/client";
import { category, company, document } from "@launchstack/store/schema";
import { POST } from "~/app/api/uploadDocument/route";
import * as workspaceContext from "~/lib/require-workspace-context";
import * as audioTranscription from "@launchstack/conversion/audio-transcription";
import { uploadFile } from "~/lib/storage";
import {
    documentGrants,
    documentSettings,
    folderGrants,
    folderSettings,
    mindmaps,
    userCompanyMemberships,
    users,
} from "~/server/db/schema";
import { createFolder, deleteFolder, renameFolder, listFolders } from "~/server/folders";
import { canonicalFolderRows } from "~/lib/folders/canonical";
import { normalizeFolderPath } from "~/lib/folders/path";
import * as creation from "~/server/services/document-creation";
import type { Executor } from "~/server/workspace/db-types";
import { createFolderAs } from "~/server/workspace/folder-actions";
import type { UploadFolderSelection } from "~/server/workspace/upload-placement";
import { applyDocumentCreationDefaults } from "~/server/workspace/ownership";
import { resolveDocumentScope } from "~/lib/authz/scope";
import { scopeAllowsDocument } from "~/lib/authz/scope-types";

import { createFounderWeeklyReviewTestDatabase } from "../../founderWeeklyReview/testDb";

const mockRequestDb = new AsyncLocalStorage<DbClient>();
let mockDefaultDb: DbClient;
let mockActor: workspaceContext.WorkspaceContext;
jest.mock("~/server/db", () => ({
    get db() {
        return mockRequestDb.getStore() ?? mockDefaultDb;
    },
}));
jest.mock("~/lib/require-workspace-context", () => ({
    ...jest.requireActual<typeof workspaceContext>("~/lib/require-workspace-context"),
    requireWorkspacePermission: () => Promise.resolve({ success: true, data: mockActor }),
}));
jest.mock("~/lib/rate-limit-middleware", () => ({
    withRateLimit: (_request: Request, _config: unknown, work: () => Promise<Response>) => work(),
}));
jest.mock("~/server/engine", () => ({ getEngine: () => ({}) }));
jest.mock("@launchstack/conversion/audio-transcription", () => ({
    ...jest.requireActual<typeof audioTranscription>("@launchstack/conversion/audio-transcription"),
    transcribeAudioFromUrl: jest.fn(),
}));
jest.mock("~/lib/storage", () => ({ uploadFile: jest.fn() }));
jest.mock("~/server/services/document-creation", () => {
    const actual = jest.requireActual<typeof creation>("~/server/services/document-creation");
    return { ...actual, createDocumentLifecycle: jest.fn(actual.createDocumentLifecycle) };
});

const createLifecycle = jest.mocked(creation.createDocumentLifecycle);
const realLifecycle = jest.requireActual<typeof creation>(
    "~/server/services/document-creation"
).createDocumentLifecycle;
const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

function upload(
    name: string,
    path?: string,
    mimeType = "text/plain",
    selection?: UploadFolderSelection
) {
    return POST(
        new Request("http://localhost/api/uploadDocument", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                documentName: name,
                documentUrl: "https://example.test/" + encodeURIComponent(name),
                category: path,
                mimeType,
                embeddingIndexKey: "fixture",
                ...selection,
            }),
        })
    );
}

function barrier() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => {
        resolve = done;
    });
    return { promise, resolve };
}

describeDb("document upload placement and folder mutations", () => {
    jest.setTimeout(120_000);

    let fixture: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;
    let mover: Awaited<ReturnType<typeof fixture.createSession>>;
    let companyId: bigint;
    let userPk: bigint;
    let uploadPid: number;
    let moverPid: number;

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        mover = await fixture.createSession();
        mockDefaultDb = fixture.db;
        configureDatabase(fixture.db);
        const [backend] = await fixture.db.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`
        );
        const [other] = await mover.db.execute<{ pid: number }>(
            sql`SELECT pg_backend_pid() AS pid`
        );
        uploadPid = backend!.pid;
        moverPid = other!.pid;
        expect(moverPid).not.toBe(uploadPid);
        const [workspace] = await fixture.db
            .insert(company)
            .values({ name: "Folder fixture", numberOfEmployees: "1" })
            .returning();
        companyId = BigInt(workspace!.id);
        const [user] = await fixture.db
            .insert(users)
            .values({
                name: "Uploader",
                email: "uploader@example.test",
                userId: "uploader",
                companyId,
            })
            .returning();
        userPk = BigInt(user!.id);
        await fixture.db.insert(userCompanyMemberships).values({
            companyId,
            userId: userPk,
            role: "member",
            status: "active",
        });
        mockActor = (await workspaceContext.resolveMemberContext("uploader", companyId))!;
    });

    afterAll(async () => {
        await mover?.close();
        await fixture?.close();
    });

    async function restrictedNestedFolder(parent: string) {
        const path = parent + "/Evidence";
        await createFolder(companyId, path);
        const [folder] = await fixture.db
            .select({ id: category.id })
            .from(category)
            .where(eq(category.name, path));
        const categoryId = BigInt(folder!.id);
        await fixture.db.insert(folderSettings).values({
            categoryId,
            companyId,
            visibility: "restricted",
            updatedBy: "uploader",
        });
        await fixture.db.insert(folderGrants).values({
            companyId,
            categoryId,
            principalType: "user",
            principalId: userPk.toString(),
            level: "manage",
            grantedBy: "uploader",
        });
        return path;
    }

    async function waitForFolderWriter(observer: Executor) {
        const deadline = Date.now() + 8_000;
        do {
            const [row] = await observer.execute<{ blocked: boolean }>(
                sql`SELECT ${uploadPid}::int = ANY(pg_blocking_pids(${moverPid}::int)) AS blocked`
            );
            if (row!.blocked) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        } while (Date.now() < deadline);
        throw Error("Folder writer did not wait for the intake session");
    }

    it.each(["rename", "delete", "replace"] as const)(
        "rejects intake authorized before a committed %s of its restricted target",
        async operation => {
            const path = await restrictedNestedFolder("Before-" + operation);
            const destination =
                operation === "rename"
                    ? (await restrictedNestedFolder("Destination")) + "/Moved"
                    : null;
            const title = "sample-" + operation;
            createLifecycle.mockImplementationOnce(async (params, tx) => {
                // The actual route has authorized this path. Let a second connection finish
                // its entire mutation before the lifecycle starts its insert transaction.
                await mockRequestDb.run(mover.db, async () => {
                    if (destination) {
                        await renameFolder(companyId, path, destination);
                    } else {
                        await deleteFolder(companyId, path);
                        if (operation === "replace") await createFolder(companyId, path);
                    }
                });
                if (!params.intake)
                    throw Error("Upload did not supply a transactional placement check");
                return realLifecycle(params, tx);
            });
            const response = await upload(title, path);
            expect(response.status).toBe(409);
            expect(await response.json()).toMatchObject({ code: "folder_changed" });
            expect(
                await mover.db
                    .select({ id: document.id })
                    .from(document)
                    .where(eq(document.title, title))
            ).toEqual([]);
        }
    );

    it("rechecks the uploader's current edit grant inside the lifecycle transaction", async () => {
        const path = await restrictedNestedFolder("Revoked-edit");
        createLifecycle.mockImplementationOnce(async (params, tx) => {
            const [folder] = await mover.db.select().from(category).where(eq(category.name, path));
            await mover.db
                .update(folderGrants)
                .set({ level: "view" })
                .where(eq(folderGrants.categoryId, BigInt(folder!.id)));
            if (!params.intake)
                throw Error("Upload did not supply a transactional placement check");
            return realLifecycle(params, tx);
        });
        const response = await upload("edit-recheck", path);
        expect(response.status).toBe(403);
        expect(
            await mover.db
                .select({ id: document.id })
                .from(document)
                .where(eq(document.title, "edit-recheck"))
        ).toEqual([]);
    });

    it.each(["rename", "delete", "replace"] as const)(
        "keeps a persisted browser selection stale across requests and retries after %s",
        async operation => {
            const path = await restrictedNestedFolder("Browser-" + operation);
            const [selected] = await fixture.db
                .select({ id: category.id })
                .from(category)
                .where(eq(category.name, path));
            await mockRequestDb.run(mover.db, async () => {
                if (operation === "rename") await renameFolder(companyId, path, path + "-moved");
                else {
                    await deleteFolder(companyId, path);
                    if (operation === "replace") await createFolder(companyId, path);
                }
            });

            for (const title of ["browser-" + operation, "browser-retry-" + operation]) {
                const response = await upload(title, path, "text/plain", {
                    expectedFolderId: selected!.id,
                });
                expect(response.status).toBe(409);
                expect(await response.json()).toMatchObject({ code: "folder_changed" });
                expect(
                    await mover.db.select().from(document).where(eq(document.title, title))
                ).toEqual([]);
            }
            const oldPath = await mover.db.select().from(category).where(eq(category.name, path));
            expect(oldPath).toHaveLength(operation === "replace" ? 1 : 0);
        }
    );

    it("allows generated descendants only under the folder selected by ID", async () => {
        const path = await restrictedNestedFolder("Browser-parent");
        const [selected] = await fixture.db
            .select({ id: category.id })
            .from(category)
            .where(eq(category.name, path));
        const selection = { expectedFolderId: selected!.id, expectedFolderPath: path };
        expect((await upload("generated", path + "/Local", "text/plain", selection)).status).toBe(
            202
        );
        const wrong = await upload("other-root", "Elsewhere/Local", "text/plain", selection);
        expect(wrong.status).toBe(409);
        expect(
            await mover.db.select().from(category).where(eq(category.name, "Elsewhere"))
        ).toEqual([]);
    });

    it("returns the new folder identity for immediate selection after creation", async () => {
        const made = await createFolderAs(mockActor, "Browser-new");
        expect(made.categoryId).toEqual(expect.any(Number));
        const [folder] = await mover.db
            .select({ id: category.id })
            .from(category)
            .where(eq(category.name, made.path));
        expect(made.categoryId).toBe(folder!.id);
        const response = await upload("new-selection", made.path, "text/plain", {
            expectedFolderId: made.categoryId!,
        });
        expect(response.status).toBe(202);
    });

    it("offers one canonical legacy duplicate and accepts it until a real folder change", async () => {
        await fixture.db.insert(category).values({
            companyId,
            name: " Browser-duplicates/Evidence ",
        });
        await fixture.db
            .insert(category)
            .values({ companyId, name: "Browser-duplicates/Evidence" });
        const path = await restrictedNestedFolder("Browser-duplicates");
        await fixture.db.insert(category).values({ companyId, name: path });
        const rows = await fixture.db
            .select({ id: category.id, name: category.name })
            .from(category)
            .where(eq(category.companyId, companyId))
            .orderBy(sql`${category.id} DESC`);
        const offered = canonicalFolderRows(rows).filter(row => row.name === path);
        expect(offered).toHaveLength(1);
        const expectedId = Math.min(...rows.filter(row => row.name === path).map(row => row.id));
        expect(offered[0]!.id).toBe(expectedId);
        const workspaceOffers = (await listFolders(companyId)).filter(row => row.path === path);
        expect(workspaceOffers).toHaveLength(1);
        expect(workspaceOffers[0]!.uploadCategoryId).toBe(expectedId);
        const selection = { expectedFolderId: offered[0]!.id };
        expect((await upload("duplicate-selected", path, "text/plain", selection)).status).toBe(
            202
        );
        await mockRequestDb.run(mover.db, () => renameFolder(companyId, path, path + "-moved"));
        const stale = await upload("duplicate-stale", path, "text/plain", selection);
        expect(stale.status).toBe(409);
        expect(await stale.json()).toMatchObject({ code: "folder_changed" });
        expect(await mover.db.select().from(category).where(eq(category.name, path))).toEqual([]);
        expect(
            await mover.db.select().from(document).where(eq(document.title, "duplicate-stale"))
        ).toEqual([]);
    });

    it.each(
        ["spaces", "separators"].flatMap(spelling =>
            (["rename", "delete", "replace"] as const).map(operation => ({ spelling, operation }))
        )
    )(
        "accepts an unchanged legacy-only $spelling selection and rejects a later $operation",
        async ({ spelling, operation }) => {
            const parent = "Legacy-id-" + spelling + "-" + operation;
            await createFolder(companyId, parent);
            const storedName =
                spelling === "spaces" ? ` ${parent} / Evidence  files ` : `${parent}//Evidence/`;
            const path = normalizeFolderPath(storedName);
            const [selected] = await fixture.db
                .insert(category)
                .values({ companyId, name: storedName })
                .returning();
            await fixture.db.insert(folderSettings).values({
                companyId,
                categoryId: BigInt(selected!.id),
                visibility: "restricted",
                updatedBy: "uploader",
            });
            await fixture.db.insert(folderGrants).values({
                companyId,
                categoryId: BigInt(selected!.id),
                principalType: "user",
                principalId: userPk.toString(),
                level: "manage",
                grantedBy: "uploader",
            });
            const choices = (await listFolders(companyId)).filter(row => row.path === path);
            expect(choices).toHaveLength(1);
            expect(choices[0]!.uploadCategoryId).toBe(selected!.id);
            const selection = {
                expectedFolderId: choices[0]!.uploadCategoryId!,
                expectedFolderPath: path,
                expectExistingFolder: true,
            };
            const acceptedTitle = parent + "-accepted";
            expect((await upload(acceptedTitle, path, "text/plain", selection)).status).toBe(202);
            const [saved] = await mover.db
                .select({ id: document.id, category: document.category })
                .from(document)
                .where(eq(document.title, acceptedTitle));
            expect(saved!.category).toBe(path);
            expect(await mover.db.select().from(category).where(eq(category.name, path))).toEqual(
                []
            );
            createLifecycle.mockImplementationOnce(async (params, tx) => {
                // Commit the selected row's real change after preflight, through
                // a separate backend, before registration takes its row locks.
                await mover.db.transaction(async writer => {
                    if (operation === "rename") {
                        await writer
                            .update(category)
                            .set({ name: path + "-moved" })
                            .where(eq(category.id, selected!.id));
                    } else {
                        await writer.delete(category).where(eq(category.id, selected!.id));
                        if (operation === "replace")
                            await writer.insert(category).values({ companyId, name: storedName });
                    }
                });
                return realLifecycle(params, tx);
            });
            const rejectedTitle = parent + "-rejected";
            const rejected = await upload(rejectedTitle, path, "text/plain", selection);
            expect(rejected.status).toBe(409);
            expect(await rejected.json()).toMatchObject({ code: "folder_changed" });
            expect(await mover.db.select().from(category).where(eq(category.name, path))).toEqual(
                []
            );
            expect(
                await mover.db.select().from(document).where(eq(document.title, rejectedTitle))
            ).toEqual([]);
        }
    );

    it("stores a generated descendant as a normalized path without materializing an existing tree", async () => {
        const root = "Legacy generated destination";
        const storedParent = root + "/ Team ";
        const normalizedParent = normalizeFolderPath(storedParent);
        const path = normalizedParent + "/Notes";
        await createFolder(companyId, root);
        const [parent] = await fixture.db
            .insert(category)
            .values({ companyId, name: storedParent })
            .returning();
        await fixture.db.insert(folderSettings).values({
            companyId,
            categoryId: BigInt(parent!.id),
            visibility: "restricted",
            updatedBy: "uploader",
        });
        await fixture.db.insert(folderGrants).values([
            {
                companyId,
                categoryId: BigInt(parent!.id),
                principalType: "user",
                principalId: userPk.toString(),
                level: "manage",
                grantedBy: "uploader",
            },
            {
                companyId,
                categoryId: BigInt(parent!.id),
                principalType: "role",
                principalId: "viewer",
                level: "view",
                grantedBy: "uploader",
            },
        ]);
        const result = await upload("generated-legacy-prefix", path, "text/plain", {
            expectedFolderId: parent!.id,
            expectedFolderPath: normalizedParent,
            expectExistingFolder: true,
        });
        expect(result.status).toBe(202);
        const [saved] = await fixture.db
            .select({ id: document.id, category: document.category })
            .from(document)
            .where(eq(document.title, "generated-legacy-prefix"));
        expect(saved!.category).toBe(path);
        expect(await fixture.db.select().from(category).where(eq(category.name, path))).toEqual([]);
    });

    it("keeps the canonical legacy ID when only its stored spelling changes", async () => {
        const root = "Legacy spelling";
        await createFolder(companyId, root);
        const path = root + "/Legacy alias";
        const [first] = await fixture.db
            .insert(category)
            .values([
                { companyId, name: root + "/ Legacy  alias " },
                { companyId, name: root + "//Legacy alias/" },
            ])
            .returning();
        const choices = (await listFolders(companyId)).filter(row => row.path === path);
        expect(choices).toHaveLength(1);
        expect(choices[0]!.uploadCategoryId).toBe(first!.id);

        createLifecycle.mockImplementationOnce(async (params, tx) => {
            await mover.db
                .update(category)
                .set({ name: root + "/Legacy   alias" })
                .where(eq(category.id, first!.id));
            return realLifecycle(params, tx);
        });
        const accepted = await upload("canonical-legacy-alias", path, "text/plain", {
            expectedFolderId: first!.id,
        });
        expect(accepted.status).toBe(202);
        const [saved] = await fixture.db
            .select({ category: document.category })
            .from(document)
            .where(eq(document.title, "canonical-legacy-alias"));
        expect(saved!.category).toBe(path);
        expect(await mover.db.select().from(category).where(eq(category.name, path))).toEqual([]);
    });

    it("creates main's exact private root beside an existing legacy spelling", async () => {
        const path = "Legacy Root";
        const storedName = " Legacy  Root ";
        const [folder] = await fixture.db
            .insert(category)
            .values({ companyId, name: storedName })
            .returning();
        const response = await upload("legacy-root-file", path, "text/plain", {
            expectedFolderId: folder!.id,
        });
        expect(response.status).toBe(202);
        const [exact] = await fixture.db.select().from(category).where(eq(category.name, path));
        expect(exact).toBeDefined();
        expect(exact!.id).not.toBe(folder!.id);
        expect(
            await fixture.db
                .select({ visibility: folderSettings.visibility })
                .from(folderSettings)
                .where(eq(folderSettings.categoryId, BigInt(exact!.id)))
        ).toEqual([{ visibility: "restricted" }]);
        const created = await createFolderAs(mockActor, path);
        expect(created.created).toEqual([]);
        expect(created.categoryId).toBe(exact!.id);

        // The first upload can make this exact row the new picker choice.
        // A queued upload still has the original row's ID and normalized path.
        const queued = await upload("legacy-root-file-queued", path, "text/plain", {
            expectedFolderId: folder!.id,
        });
        expect(queued.status).toBe(202);
        const [saved] = await fixture.db
            .select({ category: document.category })
            .from(document)
            .where(eq(document.title, "legacy-root-file-queued"));
        expect(saved?.category).toBe(path);
    });

    it("creates main's normalized private tree beside a legacy-only selected descendant", async () => {
        const root = "Legacy ancestor";
        const path = root + "/Evidence";
        const [folder] = await fixture.db
            .insert(category)
            .values({ companyId, name: " Legacy ancestor // Evidence " })
            .returning();
        const response = await upload("legacy-implied-parent-file", path, "text/plain", {
            expectedFolderId: folder!.id,
        });
        expect(response.status).toBe(202);
        const [materialized] = await fixture.db
            .select()
            .from(category)
            .where(eq(category.name, root));
        expect(materialized).toBeDefined();
        expect(
            await fixture.db
                .select({ visibility: folderSettings.visibility })
                .from(folderSettings)
                .where(eq(folderSettings.categoryId, BigInt(materialized!.id)))
        ).toEqual([{ visibility: "restricted" }]);
        expect(
            await fixture.db.select().from(category).where(eq(category.name, path))
        ).toHaveLength(1);
    });

    it("registers under an unchanged implied parent of a legacy-only row", async () => {
        const root = "Legacy implied picker parent";
        await fixture.db.insert(category).values({ companyId, name: ` ${root} / Child` });
        const picked = (await listFolders(companyId)).find(folder => folder.path === root);
        expect(picked?.uploadCategoryId).toBeNull();

        const result = await upload("legacy-implied-picker-file", root, "text/plain", {
            expectedFolderPath: root,
            expectExistingFolder: true,
        });
        expect(result.status).toBe(202);
    });

    it("moves legacy descendants that match the stored prefix and keeps implied destinations occupied", async () => {
        const from = "Legacy prefix source";
        const to = "Legacy prefix destination";
        await createFolder(companyId, from);
        await fixture.db.insert(category).values([
            { companyId, name: `${from}/Child ` },
            { companyId, name: ` ${to} / Already here` },
        ]);
        await expect(renameFolder(companyId, from, to)).rejects.toMatchObject({
            code: "folder_exists",
        });
        const renamed = await renameFolder(companyId, from, to + " free");
        expect(renamed.renamedFolders).toBe(2);
        expect(await deleteFolder(companyId, renamed.to)).toMatchObject({ deletedFolders: 2 });
    });

    it("requires a selected legacy path without a category ID to still exist", async () => {
        await createFolder(companyId, "Browser-legacy");
        const path = "Browser-legacy/Absent";
        const response = await upload("stale-legacy", path, "text/plain", {
            expectExistingFolder: true,
        });
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "folder_changed" });
        expect(await mover.db.select().from(category).where(eq(category.name, path))).toEqual([]);
    });

    it("rolls back newly implied folders and document rows when creation defaults fail", async () => {
        const name = "rollback-implicit";
        const path = "Rollback/Child";
        createLifecycle.mockImplementationOnce(async (params, tx) => {
            const intake = params.intake;
            if (!intake) return realLifecycle(params, tx);
            return realLifecycle(
                {
                    ...params,
                    intake: {
                        ...intake,
                        async afterInsert(transaction, doc) {
                            await intake.afterInsert(transaction, doc);
                            throw Error("fixture failure before commit");
                        },
                    },
                },
                tx
            );
        });
        const response = await upload(name, path);
        expect(response.status).toBe(500);
        expect(
            await mover.db
                .select({ id: document.id })
                .from(document)
                .where(eq(document.title, name))
        ).toEqual([]);
        expect(
            await mover.db.execute(sql`SELECT id FROM pdr_ai_v2_category
            WHERE company_id=${companyId} AND name IN ('Rollback', 'Rollback/Child')`)
        ).toHaveLength(0);
    });

    it.each([undefined, " Legacy Audio "])(
        "commits a recording and its transcript with shared placement and atomic defaults (%s)",
        async storedName => {
            const name = storedName ? "filed-intake-audio.wav" : "loose-intake-audio.wav";
            const [folder] = storedName
                ? await fixture.db
                      .insert(category)
                      .values({ companyId, name: storedName })
                      .returning()
                : [];
            jest.mocked(audioTranscription.transcribeAudioFromUrl).mockResolvedValueOnce({
                text: "Fixture transcript.",
                language: "en",
                confidence: 1,
                filename: name,
            });
            jest.mocked(uploadFile).mockResolvedValueOnce({
                url: "https://example.test/fixture-transcript.txt",
                pathname: "fixture-transcript.txt",
                provider: "s3",
                ref: { adapter: "s3", storageLocationId: "fixture", key: "fixture-transcript.txt" },
            });
            const response = await upload(
                name,
                storedName ? normalizeFolderPath(storedName) : undefined,
                "audio/wav",
                { expectedFolderId: folder?.id }
            );
            expect(response.status).toBe(202);
            const rows = await mover.db.execute<{
                id: string;
                title: string;
                category: string;
                doc_xid: string;
                grant_xid: string;
                settings_xid: string | null;
                restricted: boolean | null;
            }>(
                sql`SELECT d.id::text AS id, d.title, d.category, d.xmin::text AS doc_xid,
                        g.xmin::text AS grant_xid,
                       s.xmin::text AS settings_xid, s.restricted
                FROM pdr_ai_v2_document d
                JOIN pdr_ai_v2_document_grants g ON g.document_id=d.id
                    AND g.principal_type='user' AND g.principal_id=${userPk.toString()} AND g.level='manage'
                LEFT JOIN pdr_ai_v2_document_settings s ON s.document_id=d.id
                WHERE d.company_id=${companyId} AND d.title IN (${name}, ${name + " (Transcription)"})
                ORDER BY d.title`
            );
            expect(rows.map(row => row.title)).toEqual([name, name + " (Transcription)"]);
            const transaction = rows[0]!.doc_xid;
            const activity = await mover.db.execute<{ target_id: string; activity_xid: string }>(
                sql`SELECT target_id, xmin::text AS activity_xid FROM pdr_ai_v2_workspace_activity
                WHERE company_id=${companyId} AND target_type='document' AND verb='added'
                  AND target_id IN (${rows[0]!.id}, ${rows[1]!.id})`
            );
            expect(Array.from(activity)).toEqual([
                { target_id: rows[0]!.id, activity_xid: transaction },
            ]);
            for (const row of rows)
                expect(row).toMatchObject({
                    category: storedName ? normalizeFolderPath(storedName) : "Unfiled",
                    doc_xid: transaction,
                    grant_xid: transaction,
                    settings_xid: storedName ? null : transaction,
                    restricted: storedName ? null : true,
                });
            if (storedName) {
                const root = await mover.db.execute<{
                    root_xid: string;
                    settings_xid: string;
                    visibility: string;
                }>(sql`SELECT c.xmin::text AS root_xid, s.xmin::text AS settings_xid,
                              s.visibility
                       FROM pdr_ai_v2_category c
                       JOIN pdr_ai_v2_folder_settings s ON s.category_id=c.id
                       WHERE c.company_id=${companyId}
                         AND c.name=${normalizeFolderPath(storedName)}`);
                expect(Array.from(root)).toEqual([
                    {
                        root_xid: transaction,
                        settings_xid: transaction,
                        visibility: "restricted",
                    },
                ]);
            }
        }
    );

    it.each(
        (
            [
                { kind: "new", source: "document" },
                { kind: "replay", source: "document" },
                { kind: "new", source: "draft" },
            ] as const
        ).flatMap(scenario =>
            (["before-check", "while-locked"] as const).map(timing => ({
                ...scenario,
                timing,
            }))
        )
    )(
        "keeps main's private-root defaults when an older $source is deleted $timing for $kind intake",
        async ({ kind, source, timing }) => {
            const root = "Delete-defaults-" + kind + "-" + source + "-" + timing;
            const title = root + "-upload";
            const [selected] = await fixture.db
                .insert(category)
                .values({ companyId, name: " " + root + " " })
                .returning();
            async function seedOlder(path: string) {
                if (source === "draft") {
                    const [row] = await fixture.db
                        .insert(mindmaps)
                        .values({
                            companyId,
                            title: path + "-older",
                            folder: path + "/Existing",
                            createdByUserId: "uploader",
                            doc: {},
                        })
                        .returning({ id: mindmaps.id });
                    return row!.id;
                }
                const [row] = await fixture.db
                    .insert(document)
                    .values({
                        companyId,
                        title: path + "-older",
                        url: "local://" + path + "-older",
                        category: path + "/Existing",
                    })
                    .returning({ id: document.id });
                return row!.id;
            }
            async function deleteOlder(executor: Executor, id: number) {
                if (source === "draft") return executor.delete(mindmaps).where(eq(mindmaps.id, id));
                return executor.delete(document).where(eq(document.id, id));
            }
            const olderId = await seedOlder(root);
            if (kind === "replay") {
                await realLifecycle({
                    companyId,
                    userId: "uploader",
                    title,
                    category: root,
                    url: "https://example.test/" + encodeURIComponent(title),
                    creationKey: "upload:https://example.test/" + encodeURIComponent(title),
                    mimeType: "text/plain",
                });
            }

            // Use the ordinary shared defaults main calls after registration
            // on equivalent data, with the older row present exactly when seen.
            const controlRoot = root + "-control";
            await fixture.db.insert(category).values({ companyId, name: " " + controlRoot + " " });
            const controlOlderId = await seedOlder(controlRoot);
            const [control] = await fixture.db
                .insert(document)
                .values({
                    companyId,
                    title: controlRoot + "-upload",
                    url: "local://" + controlRoot + "-upload",
                    category: controlRoot,
                })
                .returning();
            if (timing === "before-check") await deleteOlder(fixture.db, controlOlderId);
            await fixture.db.transaction(tx =>
                applyDocumentCreationDefaults(tx, mockActor, [control!])
            );
            if (timing === "while-locked") await deleteOlder(fixture.db, controlOlderId);

            const checked = barrier();
            const release = barrier();
            createLifecycle.mockImplementationOnce(async (params, tx) => {
                const intake = params.intake;
                if (!intake) throw Error("Upload did not supply a transactional placement check");
                const pause = async () => {
                    checked.resolve();
                    await release.promise;
                };
                return realLifecycle(
                    {
                        ...params,
                        intake: {
                            ...intake,
                            async afterInsert(...args) {
                                if (timing === "before-check") await pause();
                                await intake.afterInsert(...args);
                                if (timing === "while-locked") await pause();
                            },
                            async onReuse(...args) {
                                if (timing === "before-check") await pause();
                                await intake.onReuse?.(...args);
                                if (timing === "while-locked") await pause();
                            },
                        },
                    },
                    tx
                );
            });
            const request = upload(title, root, "text/plain", {
                expectedFolderId: selected!.id,
            });
            let deletion: Promise<unknown> | undefined;
            try {
                await Promise.race([
                    checked.promise,
                    request.then(() => {
                        throw Error("Intake completed before the defaults barrier");
                    }),
                ]);
                deletion = deleteOlder(mover.db, olderId);
                if (timing === "before-check") {
                    await deletion;
                } else {
                    const observer = await fixture.createSession();
                    try {
                        await Promise.race([
                            waitForFolderWriter(observer.db),
                            deletion.then(() => {
                                throw Error("Deletion skipped the older-row lock");
                            }),
                        ]);
                    } finally {
                        await observer.close();
                    }
                }
            } finally {
                release.resolve();
                await Promise.all([request, deletion]);
            }
            expect((await request).status).toBe(202);
            const remaining =
                source === "draft"
                    ? await mover.db.select().from(mindmaps).where(eq(mindmaps.id, olderId))
                    : await mover.db.select().from(document).where(eq(document.id, olderId));
            expect(remaining).toEqual([]);
            const [saved] = await fixture.db
                .select({ id: document.id, category: document.category })
                .from(document)
                .where(and(eq(document.companyId, companyId), eq(document.title, title)));
            expect(saved!.category).toBe(root);

            const [reader] = await fixture.db
                .insert(users)
                .values({
                    companyId,
                    name: "Default reader",
                    email: root + "@example.test",
                    userId: root + "-reader",
                })
                .returning();
            const scope = await resolveDocumentScope({
                companyId,
                userPk: BigInt(reader!.id),
                role: "member",
                permissions: new Set(["documents.read"]),
            });
            async function observedDefaults(row: { id: number; category: string | null }) {
                const [folder] = await fixture.db
                    .select({ id: category.id })
                    .from(category)
                    .where(
                        and(eq(category.companyId, companyId), eq(category.name, row.category!))
                    );
                const [grants, settings, folderAccess, folderAudience] = await Promise.all([
                    fixture.db
                        .select({
                            principalType: documentGrants.principalType,
                            principalId: documentGrants.principalId,
                            level: documentGrants.level,
                        })
                        .from(documentGrants)
                        .where(eq(documentGrants.documentId, BigInt(row.id))),
                    fixture.db
                        .select({ restricted: documentSettings.restricted })
                        .from(documentSettings)
                        .where(eq(documentSettings.documentId, BigInt(row.id))),
                    folder
                        ? fixture.db
                              .select({
                                  principalType: folderGrants.principalType,
                                  principalId: folderGrants.principalId,
                                  level: folderGrants.level,
                              })
                              .from(folderGrants)
                              .where(eq(folderGrants.categoryId, BigInt(folder.id)))
                        : [],
                    folder
                        ? fixture.db
                              .select({ visibility: folderSettings.visibility })
                              .from(folderSettings)
                              .where(eq(folderSettings.categoryId, BigInt(folder.id)))
                        : [],
                ]);
                return {
                    hasExactFolder: Boolean(folder),
                    grants,
                    settings,
                    folderAccess,
                    folderAudience,
                    readable: scopeAllowsDocument(scope, row),
                };
            }
            const observed = await observedDefaults(saved!);
            expect(observed).toEqual(await observedDefaults(control!));
            expect(observed.hasExactFolder).toBe(timing === "before-check");
            expect(observed.readable).toBe(timing === "while-locked");
        }
    );

    it("holds the category lock until intake commits, then rename moves the new document", async () => {
        const path = await restrictedNestedFolder("Commit-first");
        const destination = path + "-moved";
        const locked = barrier();
        const release = barrier();
        createLifecycle.mockImplementationOnce(async (params, tx) => {
            const intake = params.intake;
            if (!intake) throw Error("Upload did not supply a transactional placement check");
            return realLifecycle(
                {
                    ...params,
                    intake: {
                        ...intake,
                        async afterInsert(transaction, doc) {
                            await intake.afterInsert(transaction, doc);
                            locked.resolve();
                            await release.promise;
                        },
                    },
                },
                tx
            );
        });
        const request = upload("commit-first", path);
        let move: ReturnType<typeof renameFolder> | undefined;
        try {
            await Promise.race([
                locked.promise,
                request.then(() => {
                    throw Error("Intake completed without pausing inside its transaction");
                }),
            ]);
            move = mockRequestDb.run(mover.db, () => renameFolder(companyId, path, destination));
            // Inspect pg_blocking_pids using a third session: neither participant's
            // connection can run an observation while its own statement is waiting.
            const observer = await fixture.createSession();
            try {
                await waitForFolderWriter(observer.db);
            } finally {
                await observer.close();
            }
        } finally {
            release.resolve();
            await Promise.all([request, move]);
        }
        expect((await request).status).toBe(202);
        expect(await move).toMatchObject({ movedDocuments: 1 });
        const [file] = await mover.db
            .select({ path: document.category })
            .from(document)
            .where(eq(document.title, "commit-first"));
        expect(file?.path).toBe(destination);
    });

    it.each(["rename", "delete"] as const)(
        "%s locks every category in its subtree before waiting for a document",
        async operation => {
            const parent = await restrictedNestedFolder("Order-" + operation);
            const child = parent + "/Child";
            await createFolder(companyId, child);
            const categories = await fixture.db
                .select({ id: category.id })
                .from(category)
                .where(inArray(category.name, [parent, child]))
                .orderBy(category.id);
            expect(categories).toHaveLength(2);
            const [file] = await fixture.db
                .insert(document)
                .values({
                    companyId,
                    title: "Order " + operation,
                    url: "local://order-" + operation,
                    category: child,
                })
                .returning({ id: document.id });

            let mutation: Promise<{ movedDocuments: number }> | undefined;
            try {
                await fixture.db.transaction(async holder => {
                    await holder
                        .select({ id: document.id })
                        .from(document)
                        .where(eq(document.id, file!.id))
                        .for("update");
                    mutation = mockRequestDb.run(mover.db, async () =>
                        operation === "rename"
                            ? renameFolder(companyId, parent, parent + "-moved")
                            : deleteFolder(companyId, parent)
                    );
                    await Promise.race([
                        waitForFolderWriter(holder),
                        mutation.then(() => {
                            throw Error("Folder mutation skipped the held document lock");
                        }),
                    ]);
                    // Only FOR UPDATE conflicts with KEY SHARE. A savepoint for
                    // each NOWAIT probe lets the holder keep its document lock.
                    for (const row of categories) {
                        const result = await holder
                            .transaction(probe =>
                                probe
                                    .select({ id: category.id })
                                    .from(category)
                                    .where(eq(category.id, row.id))
                                    .for("key share", { noWait: true })
                            )
                            .then(
                                () => "available",
                                (error: { cause?: { code?: string }; code?: string }) =>
                                    error.cause?.code ?? error.code
                            );
                        expect(result).toBe("55P03");
                    }
                });
            } finally {
                await mutation;
            }
            expect(await mutation).toMatchObject({ movedDocuments: 1 });
        }
    );

    it.each(["filed", "Unfiled", "implicit"] as const)(
        "commits the %s document and its defaults in the same transaction",
        async kind => {
            const path =
                kind === "filed"
                    ? await restrictedNestedFolder("Filed-defaults")
                    : kind === "implicit"
                      ? "Implicit/Child"
                      : undefined;
            const title = "defaults-" + kind;
            expect((await upload(title, path)).status).toBe(202);
            // PostgreSQL xmin is the creating transaction of the current row version.
            // Read only the uploader's own fixture after the request has finished.
            const [saved] = await mover.db.execute<{
                document_xid: string;
                grant_xid: string | null;
                settings_xid: string | null;
                restricted: boolean | null;
            }>(sql`
                SELECT d.xmin::text AS document_xid, g.xmin::text AS grant_xid,
                       s.xmin::text AS settings_xid, s.restricted
                FROM pdr_ai_v2_document d
                LEFT JOIN pdr_ai_v2_document_grants g
                  ON g.document_id=d.id AND g.principal_type='user' AND g.principal_id=${userPk.toString()} AND g.level='manage'
                LEFT JOIN pdr_ai_v2_document_settings s ON s.document_id=d.id
                WHERE d.company_id=${companyId} AND d.title=${title}
            `);
            expect(saved).toBeDefined();
            expect(saved!.grant_xid).toBe(saved!.document_xid);
            if (kind === "Unfiled") {
                expect(saved!.settings_xid).toBe(saved!.document_xid);
                expect(saved!.restricted).toBe(true);
            } else {
                expect(saved!.settings_xid).toBeNull();
            }
            if (kind === "implicit") {
                const folders = await mover.db.execute<{
                    name: string;
                    xid: string;
                    visibility: string | null;
                    grant_xid: string | null;
                }>(sql`
                    SELECT c.name, c.xmin::text AS xid, s.visibility, g.xmin::text AS grant_xid
                    FROM pdr_ai_v2_category c
                    LEFT JOIN pdr_ai_v2_folder_settings s ON s.category_id=c.id
                    LEFT JOIN pdr_ai_v2_folder_grants g ON g.category_id=c.id
                        AND g.principal_type='user' AND g.principal_id=${userPk.toString()} AND g.level='manage'
                    WHERE c.company_id=${companyId} AND c.name IN ('Implicit','Implicit/Child')
                    ORDER BY c.name
                `);
                expect([...folders]).toEqual([
                    {
                        name: "Implicit",
                        xid: saved!.document_xid,
                        visibility: "restricted",
                        grant_xid: saved!.document_xid,
                    },
                    {
                        name: "Implicit/Child",
                        xid: saved!.document_xid,
                        visibility: null,
                        grant_xid: saved!.document_xid,
                    },
                ]);
            }
        }
    );
});
