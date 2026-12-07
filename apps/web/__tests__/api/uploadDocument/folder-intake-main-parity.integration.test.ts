import { readFileSync, writeFileSync } from "node:fs";
import { and, eq, inArray } from "drizzle-orm";

import { configureDatabase, type DbClient } from "@launchstack/store/client";
import { category, company, document } from "@launchstack/store/schema";
import { POST } from "~/app/api/uploadDocument/route";
import * as workspaceContext from "~/lib/require-workspace-context";
import { resolveDocumentScope, scopedDocumentWhere } from "~/lib/authz/scope";
import { scopeAllowsDocument } from "~/lib/authz/scope-types";
import {
    documentGrants,
    documentSettings,
    folderGrants,
    folderSettings,
    userCompanyMemberships,
    users,
} from "~/server/db/schema";

import { createFounderWeeklyReviewTestDatabase } from "../../founderWeeklyReview/testDb";

let mockDb: DbClient;
let mockActor: workspaceContext.WorkspaceContext;
jest.mock("~/server/db", () => ({
    get db() {
        return mockDb;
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

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

type FixtureCase = {
    name: string;
    requestPath?: string;
    normalizedPath: string;
    retryWithoutDefaults?: boolean;
    folders: { name: string; restricted?: boolean; viewer?: boolean }[];
    selectedName?: string;
    expectedReaders: string[];
    revokeName?: string;
    readersAfterRevoke?: string[];
};

const uploaderOnly = ["uploader"];
const workspaceReaders = ["member", "owner", "uploader", "viewer"];
// These fixtures run unchanged on pinned main and the fix. The POST handler,
// document creation, access defaults and read resolver all come from that checkout.
const cases: FixtureCase[] = [
    {
        name: "legacy-child-under-restricted-parent",
        requestPath: " Legal / Contracts ",
        normalizedPath: "Legal/Contracts",
        folders: [{ name: "Legal", restricted: true }, { name: " Legal / Contracts " }],
        selectedName: " Legal / Contracts ",
        expectedReaders: uploaderOnly,
        revokeName: "Legal",
        readersAfterRevoke: uploaderOnly,
    },
    {
        name: "legacy-only-restricted-leaf",
        requestPath: "Archive/ Evidence ",
        normalizedPath: "Archive/Evidence",
        folders: [
            { name: "Archive" },
            { name: "Archive/ Evidence ", restricted: true, viewer: true },
        ],
        selectedName: "Archive/ Evidence ",
        expectedReaders: workspaceReaders,
        revokeName: "Archive/ Evidence ",
        readersAfterRevoke: workspaceReaders,
    },
    {
        name: "legacy-only-restricted-root",
        requestPath: " Legacy Root ",
        normalizedPath: "Legacy Root",
        folders: [{ name: " Legacy Root ", restricted: true, viewer: true }],
        selectedName: " Legacy Root ",
        expectedReaders: uploaderOnly,
        revokeName: " Legacy Root ",
        readersAfterRevoke: uploaderOnly,
    },
    {
        name: "conflicting-legacy-duplicates",
        requestPath: "Finance/ Evidence ",
        normalizedPath: "Finance/Evidence",
        folders: [
            { name: "Finance", restricted: true },
            { name: "Finance/ Evidence ", restricted: true, viewer: true },
            { name: "Finance/ Evidence ", restricted: true },
        ],
        selectedName: "Finance/ Evidence ",
        expectedReaders: uploaderOnly,
        revokeName: "Finance/ Evidence ",
        readersAfterRevoke: uploaderOnly,
    },
    {
        name: "exact-restricted-leaf-revocation",
        requestPath: "Shared/Notes",
        normalizedPath: "Shared/Notes",
        folders: [{ name: "Shared" }, { name: "Shared/Notes", restricted: true, viewer: true }],
        selectedName: "Shared/Notes",
        expectedReaders: ["uploader", "viewer"],
        revokeName: "Shared/Notes",
        readersAfterRevoke: uploaderOnly,
    },
    {
        name: "interrupted-filed-upload-retry",
        requestPath: "Recovery",
        normalizedPath: "Recovery",
        retryWithoutDefaults: true,
        folders: [],
        expectedReaders: uploaderOnly,
    },
    {
        name: "loose-omitted-with-legacy-row",
        normalizedPath: "Unfiled",
        folders: [{ name: " Unfiled ", restricted: true, viewer: true }],
        expectedReaders: uploaderOnly,
    },
    {
        name: "loose-explicit-with-legacy-row",
        requestPath: " Unfiled ",
        normalizedPath: "Unfiled",
        folders: [{ name: " Unfiled ", restricted: true, viewer: true }],
        selectedName: " Unfiled ",
        expectedReaders: uploaderOnly,
    },
];

type GrantObservation = {
    principalType: string;
    principal: string;
    level: string;
};

type Observation = {
    status: number;
    category: string | null;
    readers: string[];
    readersAfterRevoke?: string[];
    documentGrants: GrantObservation[];
    documentRestricted: boolean;
    folders: {
        name: string;
        restricted: boolean;
        grants: GrantObservation[];
    }[];
};

type ParityResult = {
    revision: string | null;
    observations: Record<string, Observation>;
};

const expectedFile = process.env.LAUNCHSTACK_UPLOAD_PARITY_EXPECTED;
const baseline: ParityResult | undefined = expectedFile
    ? JSON.parse(readFileSync(expectedFile, "utf8").replace(/^\uFEFF/, ""))
    : undefined;

function sortGrants(grants: GrantObservation[]): GrantObservation[] {
    return grants.sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

describeDb("HTTP upload registration against pinned main fixtures", () => {
    jest.setTimeout(120_000);
    let fixture: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;
    const observations: Record<string, Observation> = {};

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        mockDb = fixture.db;
        configureDatabase(fixture.db);
    });

    afterAll(async () => {
        try {
            const output = process.env.LAUNCHSTACK_UPLOAD_PARITY_OUTPUT;
            if (output) {
                const result: ParityResult = {
                    revision: process.env.LAUNCHSTACK_UPLOAD_PARITY_REVISION ?? null,
                    observations,
                };
                writeFileSync(output, JSON.stringify(result, null, 2) + "\n", "utf8");
            }
        } finally {
            await fixture?.close();
        }
    });

    it.each(cases)("$name matches the main HTTP result", async scenario => {
        const [workspace] = await fixture.db
            .insert(company)
            .values({ name: scenario.name, numberOfEmployees: "5" })
            .returning();
        const companyId = BigInt(workspace!.id);
        const readers = new Map<string, { userPk: bigint; role: string }>();
        for (const [label, role] of [
            ["uploader", "member"],
            ["member", "member"],
            ["viewer", "viewer"],
            ["guest", "guest"],
            ["owner", "owner"],
        ] as const) {
            const authUserId = scenario.name + "-" + label;
            const [user] = await fixture.db
                .insert(users)
                .values({
                    companyId,
                    name: label,
                    email: authUserId + "@example.test",
                    userId: authUserId,
                })
                .returning();
            const userPk = BigInt(user!.id);
            readers.set(label, { userPk, role });
            await fixture.db.insert(userCompanyMemberships).values({
                companyId,
                userId: userPk,
                role,
                status: "active",
            });
        }
        const uploaderId = readers.get("uploader")!.userPk;
        mockActor = (await workspaceContext.resolveMemberContext(
            scenario.name + "-uploader",
            companyId
        ))!;
        const seededFolders = [];
        for (const folder of scenario.folders) {
            const [row] = await fixture.db
                .insert(category)
                .values({ companyId, name: folder.name })
                .returning();
            seededFolders.push(row!);
            if (folder.restricted) {
                await fixture.db.insert(folderSettings).values({
                    companyId,
                    categoryId: BigInt(row!.id),
                    visibility: "restricted",
                    updatedBy: mockActor.authUserId,
                });
                await fixture.db.insert(folderGrants).values({
                    companyId,
                    categoryId: BigInt(row!.id),
                    principalType: "user",
                    principalId: uploaderId.toString(),
                    level: "manage",
                    grantedBy: mockActor.authUserId,
                });
            }
            if (folder.viewer) {
                await fixture.db.insert(folderGrants).values({
                    companyId,
                    categoryId: BigInt(row!.id),
                    principalType: "role",
                    principalId: "viewer",
                    level: "view",
                    grantedBy: mockActor.authUserId,
                });
            }
        }
        const selected = seededFolders.find(row => row.name === scenario.selectedName);
        const register = () =>
            POST(
                new Request("http://localhost/api/uploadDocument", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        documentName: scenario.name,
                        documentUrl: "https://example.test/" + scenario.name,
                        category: scenario.requestPath,
                        mimeType: "text/plain",
                        embeddingIndexKey: "fixture",
                        ...(selected ? { expectedFolderId: selected.id } : {}),
                    }),
                })
            );
        if (scenario.retryWithoutDefaults) {
            const first = await register();
            expect(first.status).toBe(202);
            const [row] = await fixture.db
                .select({ id: document.id })
                .from(document)
                .where(and(eq(document.companyId, companyId), eq(document.title, scenario.name)));
            // Keep the actual upload row and lifecycle, with the defaults
            // removed to model main stopping between its two transactions.
            await fixture.db
                .delete(documentGrants)
                .where(eq(documentGrants.documentId, BigInt(row!.id)));
            await fixture.db.delete(category).where(eq(category.companyId, companyId));
        }
        const response = await register();
        expect(response.status).toBe(202);
        const [saved] = await fixture.db
            .select({ id: document.id, category: document.category })
            .from(document)
            .where(and(eq(document.companyId, companyId), eq(document.title, scenario.name)));
        expect(saved).toBeDefined();
        expect(saved!.category).toBe(scenario.normalizedPath);

        async function readAudience(): Promise<string[]> {
            const visibleReaders = [];
            for (const [label, reader] of readers) {
                const scope = await resolveDocumentScope({
                    companyId,
                    ...reader,
                    permissions: new Set(["documents.read"]),
                });
                const inMemory = scopeAllowsDocument(scope, saved!);
                const sqlRows = await fixture.db
                    .select({ id: document.id })
                    .from(document)
                    .where(and(eq(document.id, saved!.id), scopedDocumentWhere(companyId, scope)));
                expect(sqlRows.length > 0).toBe(inMemory);
                if (inMemory) visibleReaders.push(label);
            }
            return visibleReaders.sort();
        }

        const audience = await readAudience();
        expect(audience).toEqual(scenario.expectedReaders);
        let readersAfterRevoke: string[] | undefined;
        if (scenario.revokeName) {
            const ids = seededFolders
                .filter(row => row.name === scenario.revokeName)
                .map(row => BigInt(row.id));
            await fixture.db
                .delete(folderGrants)
                .where(
                    and(
                        inArray(folderGrants.categoryId, ids),
                        eq(folderGrants.principalType, "role"),
                        eq(folderGrants.principalId, "viewer")
                    )
                );
            readersAfterRevoke = await readAudience();
            expect(readersAfterRevoke).toEqual(scenario.readersAfterRevoke);
        }

        const principal = (type: string, id: string) => {
            if (type !== "user") return id;
            return (
                [...readers].find(([, reader]) => reader.userPk.toString() === id)?.[0] ??
                "unknown-user"
            );
        };
        const grants = await fixture.db
            .select()
            .from(documentGrants)
            .where(eq(documentGrants.documentId, BigInt(saved!.id)));
        const settings = await fixture.db
            .select()
            .from(documentSettings)
            .where(eq(documentSettings.documentId, BigInt(saved!.id)));
        const folderRows = await fixture.db
            .select()
            .from(category)
            .where(eq(category.companyId, companyId));
        const settingsRows = await fixture.db
            .select()
            .from(folderSettings)
            .where(eq(folderSettings.companyId, companyId));
        const grantRows = await fixture.db
            .select()
            .from(folderGrants)
            .where(eq(folderGrants.companyId, companyId));
        const folderObservations = folderRows.map(row => ({
            name: row.name,
            restricted: settingsRows.some(
                setting =>
                    setting.categoryId === BigInt(row.id) && setting.visibility === "restricted"
            ),
            grants: sortGrants(
                grantRows
                    .filter(grant => grant.categoryId === BigInt(row.id))
                    .map(grant => ({
                        principalType: grant.principalType,
                        principal: principal(grant.principalType, grant.principalId),
                        level: grant.level,
                    }))
            ),
        }));
        const observation: Observation = {
            status: response.status,
            category: saved!.category,
            readers: audience,
            ...(readersAfterRevoke ? { readersAfterRevoke } : {}),
            documentGrants: sortGrants(
                grants.map(grant => ({
                    principalType: grant.principalType,
                    principal: principal(grant.principalType, grant.principalId),
                    level: grant.level,
                }))
            ),
            documentRestricted: settings.some(row => row.restricted),
            folders: folderObservations.sort((left, right) =>
                JSON.stringify(left).localeCompare(JSON.stringify(right))
            ),
        };
        expect(observation.documentGrants).toEqual([
            { principalType: "user", principal: "uploader", level: "manage" },
        ]);
        expect(observation.documentRestricted).toBe(scenario.normalizedPath === "Unfiled");
        observations[scenario.name] = observation;
        if (baseline) {
            expect(baseline.observations[scenario.name]).toBeDefined();
            expect(observation).toEqual(baseline.observations[scenario.name]);
        }
    });
});
