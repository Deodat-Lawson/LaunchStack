import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { loadPublishedCatalogue } from "@launchstack/pipelines/accelerators/catalogue";
import { programDetails } from "~/server/accelerators/details";

import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    FIT_RUBRIC_VERSION,
    fitInputHash,
    hashProfile,
    hashValue,
    type CatalogueProgram,
    type FitAssessmentV1,
    type StoredFit,
} from "@launchstack/pipelines/accelerators";
import type { OrgProfile } from "@launchstack/pipelines/proposals";
import { type SchedulerChildTask, type SchedulerRunWithChildren } from "@launchstack/scheduler";

import type * as MockRequireWorkspaceContext from "../../../../__tests__/helpers/mock-require-workspace-context";
import { makeWorkspaceContext } from "../../../../__tests__/helpers/workspace-context";

import type { WorkspaceContextResult } from "~/lib/require-workspace-context";
import {
    AcceleratorAccessError,
    companySharedScope,
    resolveAcceleratorMember,
} from "~/server/accelerators/access";

const mockRequireWorkspaceContext = jest.fn<Promise<WorkspaceContextResult>, []>();
jest.mock("~/lib/require-workspace-context", () =>
    jest
        .requireActual<
            typeof MockRequireWorkspaceContext
        >("../../../../__tests__/helpers/mock-require-workspace-context")
        .workspaceContextModuleMock(() => mockRequireWorkspaceContext())
);
/** What every member may read; a marker, so a test can tell it apart from a member's own view. */
const SHARED_SCOPE = {
    kind: "except" as const,
    deniedCategories: ["Board"],
    allowedCategories: [],
    deniedDocumentIds: [41],
    allowedDocumentIds: [],
};
jest.mock("~/server/accelerators/access", () => ({
    ...jest.requireActual("~/server/accelerators/access"),
    resolveAcceleratorMember: jest.fn(async () => undefined),
    companySharedScope: jest.fn(),
}));

const mockCatalogue = jest.fn();
const mockMatches = jest.fn();
const mockIntelligence = jest.fn();
const mockVersion = jest.fn();
const mockGetProgram = jest.fn();
const mockGetMatch = jest.fn();
/** Program id → its dossier and portfolio versions; none unless a test sets them. */
const mockFitInputVersions = jest.fn();
const mockCatalogueNames = jest.fn();
/** What a result scored from this Program, with no dossier or portfolio, is saved under. */
const fitHash = (entry: CatalogueProgram) => fitInputHash(hashValue(entry), undefined);
jest.mock("@launchstack/pipelines/accelerators/db", () => ({
    listCatalogue: (...args: unknown[]) => mockCatalogue(...args),
    listCatalogueNamesByIds: (...args: unknown[]) => mockCatalogueNames(...args),
    listCompanyMatches: (...args: unknown[]) => mockMatches(...args),
    listProgramIntelligence: (...args: unknown[]) => mockIntelligence(...args),
    catalogueVersion: (...args: unknown[]) => mockVersion(...args),
    getCatalogueProgram: (...args: unknown[]) => mockGetProgram(...args),
    getCompanyMatch: (...args: unknown[]) => mockGetMatch(...args),
    listFitInputVersions: (...args: unknown[]) => mockFitInputVersions(...args),
}));
const VERSION_A = {
    programs: { count: 1, changedAt: "2026-12-01T00:00:00.000Z", fingerprint: "a" },
    intelligence: { count: 0, changedAt: null, fingerprint: null },
};
const VERSION_B = {
    programs: { count: 2, changedAt: "2026-12-02T00:00:00.000Z", fingerprint: "b" },
    intelligence: { count: 0, changedAt: null, fingerprint: null },
};
const mockProfile = jest.fn();
jest.mock("@launchstack/pipelines/proposals/db", () => ({
    loadOrgProfile: (...args: unknown[]) => mockProfile(...args),
}));
/** The scheduler as a subapp sees it: jobs and runs of the workspace it names. */
const mockJobs = { list: jest.fn(), create: jest.fn(), runNow: jest.fn(), archive: jest.fn() };
const mockRuns = { get: jest.fn(), list: jest.fn(), cancel: jest.fn() };
jest.mock("~/server/scheduler", () => ({
    getScheduler: () => ({ jobs: mockJobs, runs: mockRuns }),
}));
const mockLock = jest.fn();
const mockDatabaseClock = jest.fn();
const DATABASE_NOW = new Date("2026-12-08T10:00:00Z");
const mockDialect = new PgDialect();
jest.mock("~/server/db", () => ({
    db: {
        transaction: (work: (tx: unknown) => Promise<unknown>) =>
            work({
                execute(query: SQL) {
                    const { sql } = mockDialect.sqlToQuery(query);
                    if (sql.includes("pg_advisory_xact_lock")) return mockLock();
                    if (sql.includes("clock_timestamp()")) return mockDatabaseClock();
                    throw new Error(`Unexpected query: ${sql}`);
                },
            }),
    },
}));
const mockAllowance = jest.fn();
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: (_companyId: bigint, _feature: string, work: () => Promise<unknown>) =>
        work(),
    loadAiAllowance: (...args: unknown[]) => mockAllowance(...args),
}));

import { NextRequest, NextResponse } from "next/server";

import { GET as home } from "~/app/api/accelerators/route";
import { POST as match } from "~/app/api/accelerators/match/route";
import { GET as preview } from "~/app/api/accelerators/programs/[id]/route";
import { GET as similar } from "~/app/api/accelerators/programs/[id]/similar/route";
import { GET as progress } from "~/app/api/accelerators/runs/[id]/route";
import { POST as cancel } from "~/app/api/accelerators/runs/[id]/cancel/route";
import { POST as saveToTracker } from "~/app/api/accelerators/tracker/route";
import { resetCatalogueCache } from "~/server/accelerators/catalogue-cache";

const mockRecheck = jest.mocked(resolveAcceleratorMember);
const mockSharedScope = jest.mocked(companySharedScope);
const profile: OrgProfile = {
    summary: "We build software for growing companies.",
    applicantType: "any",
    focusAreas: [],
    geography: [],
    facts: [
        {
            key: "description",
            label: "What it does",
            value: "Software for growing companies",
            cites: [1],
            source: "manual",
        },
    ],
    evidence: [
        {
            n: 1,
            documentId: null,
            title: "What it does",
            page: null,
            quote: "Software for growing companies",
            url: null,
            origin: "profile",
        },
    ],
    builtFrom: { documents: 0, snippets: 0 },
    builtAt: "2026-10-25T00:00:00Z",
    promptVersion: "fixture",
};
let program: CatalogueProgram;

function schedulerRun(overrides: Partial<SchedulerRunWithChildren> = {}): SchedulerRunWithChildren {
    return {
        id: 41,
        companyId: 9n,
        jobId: 7,
        scheduledInstant: new Date("2026-12-08T10:00:00Z"),
        trigger: "manual",
        status: "queued",
        missedSlots: 0,
        subapp: "accelerators",
        workflow: "fit-score",
        input: { programIds: ["abovea-startup-accelerator"] },
        allowPartialResults: true,
        runTimeoutSeconds: 1800,
        childTimeoutSeconds: 600,
        createdBy: "u1",
        traceId: "trace",
        definitionVersion: "1",
        definitionHash: null,
        modelId: null,
        result: null,
        missing: null,
        errorCode: null,
        errorMessage: null,
        usage: null,
        phaseAttempts: 0,
        startedAt: null,
        deadlineAt: null,
        waitingSince: null,
        finishedAt: null,
        createdAt: new Date("2026-12-08T10:00:00Z"),
        updatedAt: new Date("2026-12-08T10:00:00Z"),
        children: [],
        totalUsage: null,
        ...overrides,
    };
}
const child = (
    childKey: string,
    status: SchedulerChildTask["status"],
    programIds: string[] = [],
    result: SchedulerChildTask["result"] = null
): SchedulerChildTask => {
    const task: Pick<SchedulerChildTask, "childKey" | "status" | "input" | "result"> = {
        childKey,
        status,
        input: { programIds },
        result,
    };
    return task as SchedulerChildTask;
};

beforeAll(async () => {
    program = CatalogueProgramSchema.parse(
        JSON.parse(
            await readFile(
                join(
                    __dirname,
                    "../../../../../../fixtures/accelerators/programs/abovea-startup-accelerator.json"
                ),
                "utf8"
            )
        )
    );
});

beforeEach(() => {
    jest.clearAllMocks();
    resetCatalogueCache();
    mockRequireWorkspaceContext.mockResolvedValue({
        success: true,
        data: makeWorkspaceContext({ companyId: 9n, authUserId: "u1" }),
    });
    mockCatalogue.mockResolvedValue([{ program, contentHash: hashValue(program) }]);
    mockIntelligence.mockResolvedValue([]);
    mockMatches.mockResolvedValue({});
    mockFitInputVersions.mockResolvedValue(new Map());
    mockCatalogueNames.mockImplementation(async (ids: string[]) =>
        ids.map(id => ({ id, name: `Program ${id}` }))
    );
    mockVersion.mockResolvedValue(VERSION_A);
    mockGetProgram.mockImplementation(async (id: string) =>
        id === program.id ? { program, contentHash: hashValue(program) } : null
    );
    // Like the database: only a row saved for that Program, never an inherited key.
    mockGetMatch.mockImplementation(async (companyId: bigint, id: string) => {
        const matches = await mockMatches(companyId);
        return Object.hasOwn(matches, id) ? matches[id] : null;
    });
    mockProfile.mockResolvedValue(profile);
    mockSharedScope.mockResolvedValue(SHARED_SCOPE);
    mockLock.mockResolvedValue(undefined);
    mockDatabaseClock.mockResolvedValue([{ ms: DATABASE_NOW.getTime() }]);
    mockJobs.list.mockResolvedValue([]);
    mockJobs.create.mockResolvedValue({ id: 7 });
    mockJobs.runNow.mockResolvedValue({ run: schedulerRun(), created: true });
    mockJobs.archive.mockResolvedValue(undefined);
    mockRuns.list.mockResolvedValue([]);
    mockRuns.get.mockResolvedValue(schedulerRun());
    mockRuns.list.mockResolvedValue([]);
    mockAllowance.mockResolvedValue({ blocked: false });
    mockRecheck.mockResolvedValue(makeWorkspaceContext({ companyId: 9n, authUserId: "u1" }));
});

/** Sector 50, the other applicable dimensions 100, portfolio not applicable: (50·20 + 100·65) / 85 ≈ 88. */
const ratedAssessment: FitAssessmentV1 = {
    rubricVersion: FIT_RUBRIC_VERSION,
    eligibility: { status: "eligible", note: "No published requirement is failed." },
    dimensions: Object.fromEntries(
        FIT_DIMENSION_KEYS.map(key => [
            key,
            key === "portfolio"
                ? {
                      score: null,
                      applicable: false,
                      note: "Past-company data is not collected for this accelerator.",
                      evidence: { sourceIds: [], companyEvidenceIds: [] },
                  }
                : {
                      score: key === "sector" ? 50 : 100,
                      applicable: true,
                      note: "Relevant target applicants",
                      evidence: { sourceIds: ["official"], companyEvidenceIds: [1] },
                  },
        ])
    ) as FitAssessmentV1["dimensions"],
};

describe("discovery reads", () => {
    it("serves the existing catalogue and sourced Program preview without starting paid work", async () => {
        const response = await home(new NextRequest("http://x/api/accelerators"));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            programs: [
                {
                    program,
                    contentHash: hashValue(program),
                    fit: null,
                    freshness: { status: "not_assessed", reasons: [], assessedAt: null },
                },
            ],
            profileReady: true,
            activeRun: null,
            canEdit: true,
            details: {},
        });
        const detail = await preview(
            new NextRequest(`http://x/api/accelerators/programs/${program.id}`),
            { params: Promise.resolve({ id: program.id }) }
        );
        expect(detail.status).toBe(200);
        expect(await detail.json()).toMatchObject({ program: { program } });
        expect(mockGetMatch).toHaveBeenCalledWith(9n, program.id);
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    it("returns sourced details for every stored dossier, including unpublished fields", async () => {
        const { dossiers } = loadPublishedCatalogue(
            join(__dirname, "../../../../../../fixtures/accelerators")
        );
        mockIntelligence.mockResolvedValue(
            dossiers.map(dossier => ({ dossier, contentHash: hashValue(dossier) }))
        );
        const response = await home(new NextRequest("http://x/api/accelerators"));
        const body = await response.json();
        expect(response.status).toBe(200);
        expect(Object.keys(body.details)).toHaveLength(dossiers.length);
        const dossier = dossiers.find(item => item.deal.summary.value === null)!;
        expect(body.details[dossier.programId]).toEqual(programDetails(dossier));
        expect(body.details[dossier.programId].deal.summary.value).toBeNull();
        expect(body.details[dossier.programId].sources.length).toBeGreaterThan(0);
    });

    it("marks stale fit without hiding the score or claiming it is current, where nothing is private", async () => {
        mockSharedScope.mockResolvedValue({ kind: "everything" });
        const fit: StoredFit = {
            assessment: ratedAssessment,
            profileHash: "previous-profile",
            programHash: fitHash(program),
            rubricVersion: FIT_RUBRIC_VERSION,
            checkedAt: "2026-10-24T00:00:00Z",
        };
        mockMatches.mockResolvedValue({ [program.id]: fit });
        const response = await home(new NextRequest("http://x/api/accelerators"));
        expect(await response.json()).toMatchObject({
            programs: [
                {
                    fit: { ...ratedAssessment, overall: { score: 88, missing: 0, deduction: 0 } },
                    freshness: {
                        status: "out_of_date",
                        reasons: ["profile_changed"],
                        assessedAt: fit.checkedAt,
                    },
                },
            ],
        });
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    it("withholds the grades and notes of a result not scored from the company-shared profile", async () => {
        // The workspace has private sources (SHARED_SCOPE denies some), and this result was
        // scored from another profile, possibly one that included them: its notes could quote it.
        mockMatches.mockResolvedValue({
            [program.id]: {
                assessment: ratedAssessment,
                profileHash: "profile-with-private-sources",
                programHash: fitHash(program),
                rubricVersion: FIT_RUBRIC_VERSION,
                checkedAt: "2026-10-24T00:00:00Z",
            } satisfies StoredFit,
        });
        const response = await home(new NextRequest("http://x/api/accelerators"));
        const [view] = (await response.json()).programs;
        expect(view.fit).toBeNull();
        expect(view.freshness).toMatchObject({
            status: "out_of_date",
            reasons: ["profile_changed"],
        });
        expect(JSON.stringify(view)).not.toContain(ratedAssessment.dimensions.sector.note);
    });

    it("reports a result saved under an earlier rubric as out of date without grades", async () => {
        mockMatches.mockResolvedValue({
            [program.id]: {
                assessment: null,
                profileHash: "previous-profile",
                programHash: fitHash(program),
                rubricVersion: null,
                checkedAt: "2026-10-24T00:00:00Z",
            } satisfies StoredFit,
        });
        const response = await home(new NextRequest("http://x/api/accelerators"));
        const [view] = (await response.json()).programs;
        expect(view.fit).toBeNull();
        expect(view.freshness).toEqual({
            status: "out_of_date",
            reasons: ["profile_changed", "rubric_changed"],
            assessedAt: "2026-10-24T00:00:00Z",
        });
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    it("keeps a result current and shown when the profile was only rebuilt, not changed", async () => {
        mockMatches.mockResolvedValue({
            [program.id]: {
                assessment: ratedAssessment,
                profileHash: hashProfile({ ...profile, builtAt: "2026-10-01T00:00:00.000Z" }),
                programHash: fitHash(program),
                rubricVersion: FIT_RUBRIC_VERSION,
                checkedAt: "2026-10-24T00:00:00Z",
            } satisfies StoredFit,
        });
        const response = await home(new NextRequest("http://x/api/accelerators"));
        const [view] = (await response.json()).programs;
        expect(view.freshness.status).toBe("current");
        expect(view.fit).not.toBeNull();
    });

    async function servedFit(assessment: FitAssessmentV1) {
        mockMatches.mockResolvedValue({
            [program.id]: {
                assessment,
                profileHash: hashProfile(profile),
                programHash: fitHash(program),
                rubricVersion: FIT_RUBRIC_VERSION,
                checkedAt: "2026-11-09T00:00:00Z",
            } satisfies StoredFit,
        });
        const response = await home(new NextRequest("http://x/api/accelerators"));
        expect(mockJobs.create).not.toHaveBeenCalled();
        return (await response.json()).programs[0];
    }

    // AE7: a confirmed failed hard requirement stays explicit beside a strong score.
    it("serves an ineligible Program with its score rather than hiding either", async () => {
        const eligibility = {
            status: "ineligible" as const,
            note: "Requires US incorporation.",
            evidence: { sourceIds: ["official"], companyEvidenceIds: [1] },
        };
        const view = await servedFit({
            ...ratedAssessment,
            eligibility,
            dimensions: {
                ...ratedAssessment.dimensions,
                operations: { ...ratedAssessment.dimensions.operations, score: 0 },
            },
        });
        // sector 50·20 + operations 0·10 + the rest 100·(15+15+15+10) = 6500 / 85 → 76.
        expect(view.fit).toMatchObject({
            eligibility,
            overall: { score: 76, missing: 0, deduction: 0 },
        });
        expect(view.freshness.status).toBe("current");
    });

    // Review finding A5: the model's word alone never makes a Program ineligible.
    it("serves an unconfirmed 'ineligible' as unknown, keeping the score", async () => {
        const view = await servedFit({
            ...ratedAssessment,
            eligibility: { status: "ineligible", note: "Requires US incorporation." },
        });
        expect(view.fit).toMatchObject({
            eligibility: {
                status: "unknown",
                note: "Requires US incorporation.",
                demotedFrom: "ineligible",
            },
            overall: { score: 88, missing: 0, deduction: 0 },
        });
    });

    // AE8: thin evidence leaves unknowns; they carry no weight and each take 5% off the score.
    it("scores thin evidence with a deduction instead of withholding it, keeping the grades", async () => {
        const unknown = {
            score: null,
            applicable: true,
            note: "The profile does not say.",
            evidence: { sourceIds: [], companyEvidenceIds: [] },
        };
        const view = await servedFit({
            ...ratedAssessment,
            dimensions: {
                ...ratedAssessment.dimensions,
                stage: unknown,
                businessModel: unknown,
                deal: unknown,
            },
        });
        // Graded sector 50·20 + operations 100·10 + value 100·10 = 3000 / 40 = 75;
        // three areas missing take 15% off: 75 × 0.85 = 63.75 → 64.
        expect(view.fit.overall).toEqual({ score: 64, missing: 3, deduction: 15 });
        expect(view.fit.dimensions.sector.score).toBe(50);
        expect(view.fit.dimensions.deal.score).toBeNull();
        expect(view.freshness.status).toBe("current");
    });

    // AE9: a refreshed Program makes the saved result out of date without starting a match.
    it("marks fit out of date when the Program changes", async () => {
        mockMatches.mockResolvedValue({
            [program.id]: {
                assessment: ratedAssessment,
                profileHash: hashProfile(profile),
                programHash: "an-earlier-program-version",
                rubricVersion: FIT_RUBRIC_VERSION,
                checkedAt: "2026-11-09T00:00:00Z",
            } satisfies StoredFit,
        });
        const response = await home(new NextRequest("http://x/api/accelerators"));
        expect((await response.json()).programs[0].freshness).toMatchObject({
            status: "out_of_date",
            reasons: ["program_changed"],
        });
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    it.each([
        ["a changed dossier", { dossierHash: "new-dossier", portfolioHash: null }],
        ["newly collected past companies", { dossierHash: null, portfolioHash: "new-portfolio" }],
    ])(
        "marks fit out of date on the list and the Program page after %s",
        async (_name, versions) => {
            mockMatches.mockResolvedValue({
                [program.id]: {
                    assessment: ratedAssessment,
                    profileHash: hashProfile(profile),
                    programHash: fitHash(program),
                    rubricVersion: FIT_RUBRIC_VERSION,
                    checkedAt: "2026-11-09T00:00:00Z",
                } satisfies StoredFit,
            });
            mockFitInputVersions.mockResolvedValue(new Map([[program.id, versions]]));
            const stale = { status: "out_of_date", reasons: ["program_changed"] };
            const listed = await home(new NextRequest("http://x/api/accelerators"));
            expect((await listed.json()).programs[0].freshness).toMatchObject(stale);
            const detail = await preview(
                new NextRequest(`http://x/api/accelerators/programs/${program.id}`),
                { params: Promise.resolve({ id: program.id }) }
            );
            expect((await detail.json()).program.freshness).toMatchObject(stale);
            expect(mockFitInputVersions).toHaveBeenCalledWith([program.id]);
        }
    );

    it("returns 404 for a Program that is not in the catalogue", async () => {
        const response = await preview(
            new NextRequest("http://x/api/accelerators/programs/missing"),
            { params: Promise.resolve({ id: "missing" }) }
        );
        expect(response.status).toBe(404);
    });

    it.each([
        ["a NUL character", "abovea\u0000"],
        ["more than 64 characters", "a".repeat(65)],
    ])("returns 404 for an id with %s without querying the database", async (_name, id) => {
        const response = await preview(
            new NextRequest(`http://x/api/accelerators/programs/${encodeURIComponent(id)}`),
            { params: Promise.resolve({ id }) }
        );
        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ code: "program_not_found" });
        expect(mockGetProgram).not.toHaveBeenCalled();
        expect(mockGetMatch).not.toHaveBeenCalled();
        expect(mockProfile).not.toHaveBeenCalled();
    });

    it("shows a Program whose id is an Object.prototype key as not assessed in the list and on its page", async () => {
        const inherited = { ...program, id: "constructor" };
        mockCatalogue.mockResolvedValue([
            { program: inherited, contentHash: hashValue(inherited) },
        ]);
        mockGetProgram.mockImplementation(async (id: string) =>
            id === inherited.id ? { program: inherited, contentHash: hashValue(inherited) } : null
        );
        const listed = (await (await home(new NextRequest("http://x/api/accelerators"))).json())
            .programs[0];
        const detail = await preview(
            new NextRequest("http://x/api/accelerators/programs/constructor"),
            { params: Promise.resolve({ id: inherited.id }) }
        );
        expect(detail.status).toBe(200);
        const { program: served } = await detail.json();
        expect(listed.freshness).toEqual({ status: "not_assessed", reasons: [], assessedAt: null });
        expect(listed.fit).toBeNull();
        expect(served).toEqual(listed);
        expect(mockGetMatch).toHaveBeenCalledWith(9n, "constructor");
    });

    it.each([
        ["no saved result", null],
        ["a current result", "current"],
        ["a result withheld under the private-source scope", "withheld"],
    ])(
        "serves one Program exactly as the home list does, without reading the catalogue or dossiers (%s)",
        async (_name, kind) => {
            if (kind) {
                mockMatches.mockResolvedValue({
                    [program.id]: {
                        assessment: ratedAssessment,
                        profileHash:
                            kind === "current"
                                ? hashProfile(profile)
                                : "profile-with-private-sources",
                        programHash: fitHash(program),
                        rubricVersion: FIT_RUBRIC_VERSION,
                        checkedAt: "2026-11-09T00:00:00Z",
                    } satisfies StoredFit,
                });
            }
            const detail = await preview(
                new NextRequest(`http://x/api/accelerators/programs/${program.id}`),
                { params: Promise.resolve({ id: program.id }) }
            );
            expect(detail.status).toBe(200);
            expect(mockGetMatch).toHaveBeenCalledWith(9n, program.id);
            expect(mockIntelligence).not.toHaveBeenCalled();
            expect(mockCatalogue).not.toHaveBeenCalled();
            const { program: served } = await detail.json();

            const listed = await home(new NextRequest("http://x/api/accelerators"));
            const { programs } = await listed.json();
            expect(served).toEqual(programs.find((p: any) => p.program.id === program.id));
        }
    );

    it("withholds read results when access is revoked during the read", async () => {
        mockRecheck.mockRejectedValue(new AcceleratorAccessError());
        const response = await home(new NextRequest("http://x/api/accelerators"));
        expect(response.status).toBe(403);
        expect(await response.json()).not.toHaveProperty("programs");
    });

    it("reports each Program by its scheduler batch, never the run's stored payload", async () => {
        const ids = Array.from({ length: 23 }, (_, i) => `p-${String(i).padStart(2, "0")}`);
        mockRuns.get.mockResolvedValue(
            schedulerRun({
                status: "waiting_for_children",
                input: { programIds: ids },
                startedAt: new Date("2026-12-08T10:00:01Z"),
                children: [
                    child("batch-1", "succeeded", ids.slice(0, 10), {
                        scored: ["p-00", "p-01"],
                        scores: { "p-00": 81, "p-01": null },
                        notAssessed: ["p-02"],
                    }),
                    child("batch-2", "running", ids.slice(10, 20)),
                    child("batch-3", "pending", ids.slice(20)),
                ],
                result: { note: "Private historical text" },
            })
        );
        const response = await progress(new NextRequest("http://x/api/accelerators/runs/41"), {
            params: Promise.resolve({ id: "41" }),
        });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(mockRuns.get).toHaveBeenCalledWith(9n, 41);
        expect(mockCatalogueNames).toHaveBeenCalledTimes(1);
        expect(mockCatalogueNames).toHaveBeenCalledWith(ids);
        const states = Object.fromEntries(
            body.run.programProgress.map(
                (entry: { programId: string; state: string; score: number | null }) => [
                    entry.programId,
                    [entry.state, entry.score],
                ]
            )
        );
        expect(body.run).toMatchObject({
            id: "41",
            status: "running",
            programs: 23,
            progress: { done: 10, total: 23 },
            summary: null,
            errorCode: null,
            createdAt: "2026-12-08T10:00:00.000Z",
            startedAt: "2026-12-08T10:00:01.000Z",
            completedAt: null,
        });
        expect(body.run.programProgress[0]).toEqual({
            programId: "p-00",
            name: "Program p-00",
            state: "scored",
            score: 81,
        });
        expect(states).toMatchObject({
            "p-01": ["scored", null],
            "p-02": ["not_assessed", null],
            // In neither list: a newer run kept its result, so this run did not score it.
            "p-03": ["failed", null],
            "p-10": ["scoring", null],
            "p-19": ["scoring", null],
            "p-20": ["queued", null],
        });
        expect(JSON.stringify(body)).not.toContain("Private historical text");
    });

    it("marks Programs from a failed batch, and older ID-only results as scored", async () => {
        mockRuns.get.mockResolvedValue(
            schedulerRun({
                status: "partial",
                input: { programIds: ["a", "b"] },
                children: [
                    child("batch-1", "succeeded", ["a"], { scored: ["a"], notAssessed: [] }),
                    child("batch-2", "failed", ["b"]),
                ],
            })
        );
        const response = await progress(new NextRequest("http://x/api/accelerators/runs/41"), {
            params: Promise.resolve({ id: "41" }),
        });
        expect((await response.json()).run).toMatchObject({
            progress: { done: 2, total: 2 },
            programProgress: [
                { programId: "a", state: "scored", score: null },
                { programId: "b", state: "failed", score: null },
            ],
        });
    });

    it("lists every chosen Program as queued before the run has planned its batches", async () => {
        mockRuns.get.mockResolvedValue(
            schedulerRun({ input: { programIds: Array.from({ length: 23 }, (_, i) => `p-${i}`) } })
        );
        const response = await progress(new NextRequest("http://x/api/accelerators/runs/41"), {
            params: Promise.resolve({ id: "41" }),
        });
        const { run } = await response.json();
        expect(run).toMatchObject({ status: "queued", progress: { done: 0, total: 23 } });
        expect(new Set(run.programProgress.map((entry: { state: string }) => entry.state))).toEqual(
            new Set(["queued"])
        );
    });

    it.each([
        ["succeeded", "completed"],
        ["partial", "partial"],
        ["timed_out", "failed"],
        ["cancelled", "cancelled"],
    ] as const)("reads a %s run as %s, with its counts and error code", async (status, view) => {
        mockRuns.get.mockResolvedValue(
            schedulerRun({
                status,
                result: { scored: 9, notAssessed: 1, unscored: 0 },
                errorCode: status === "timed_out" ? "deadline_exceeded" : null,
                finishedAt: new Date("2026-12-08T10:05:00Z"),
            })
        );
        const response = await progress(new NextRequest("http://x/api/accelerators/runs/41"), {
            params: Promise.resolve({ id: "41" }),
        });
        expect((await response.json()).run).toMatchObject({
            status: view,
            summary: { scored: 9, notAssessed: 1, unscored: 0 },
            errorCode: status === "timed_out" ? "deadline_exceeded" : null,
            completedAt: "2026-12-08T10:05:00.000Z",
        });
    });

    it("does not expose another subapp's run through the Accelerator progress API", async () => {
        mockRuns.get.mockResolvedValue(schedulerRun({ subapp: "vantage", workflow: "weekly" }));
        const response = await progress(new NextRequest("http://x/api/accelerators/runs/41"), {
            params: Promise.resolve({ id: "41" }),
        });
        expect(response.status).toBe(404);
    });

    it("answers 404 for an id that names no scheduler run, without asking for one", async () => {
        const response = await progress(new NextRequest("http://x/api/accelerators/runs/x"), {
            params: Promise.resolve({ id: "run-1" }),
        });
        expect(response.status).toBe(404);
        expect(mockRuns.get).not.toHaveBeenCalled();
    });

    it.each(["%00", "x".repeat(65)])(
        "returns Program not found for a malformed similar-companies id (%s)",
        async encodedId => {
            const response = await similar(
                new NextRequest(`http://x/api/accelerators/programs/${encodedId}/similar`),
                { params: Promise.resolve({ id: decodeURIComponent(encodedId) }) }
            );
            expect(response.status).toBe(404);
            expect(await response.json()).toMatchObject({ code: "program_not_found" });
            expect(mockGetProgram).not.toHaveBeenCalled();
        }
    );

    it.each([
        ["\u0000", 404, "program_not_found"],
        ["x".repeat(65), 400, "invalid_input"],
    ] as const)(
        "rejects a malformed Program id in tracker saves (%p)",
        async (programId, status, code) => {
            const response = await saveToTracker(
                new NextRequest("http://x/api/accelerators/tracker", {
                    method: "POST",
                    body: JSON.stringify({ programId }),
                })
            );
            expect(response.status).toBe(status);
            expect(await response.json()).toMatchObject({ code });
            expect(mockGetProgram).not.toHaveBeenCalled();
        }
    );
});

describe("catalogue cache", () => {
    const get = () => home(new NextRequest("http://x/api/accelerators"));
    /** Lets every promise that can already settle settle. */
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    let newCatalogue: { program: CatalogueProgram; contentHash: string }[];
    beforeAll(() => {
        // Built here, not at collection time: `program` is read from its fixture in a beforeAll.
        const renamed = { ...program, name: "A renamed program" };
        const second = { ...program, id: "second-program", name: "Second program" };
        newCatalogue = [
            { program: renamed, contentHash: hashValue(renamed) },
            { program: second, contentHash: hashValue(second) },
        ];
    });
    const asCompany = (companyId: bigint) => {
        mockRequireWorkspaceContext.mockResolvedValue({
            success: true,
            data: makeWorkspaceContext({ companyId, authUserId: "u1" }),
        });
        mockRecheck.mockResolvedValue(makeWorkspaceContext({ companyId, authUserId: "u1" }));
    };

    it("reads the dossiers once for two requests at the same version and returns identical bodies", async () => {
        const body1 = await (await get()).json();
        const body2 = await (await get()).json();
        expect(mockIntelligence).toHaveBeenCalledTimes(1);
        expect(mockCatalogue).toHaveBeenCalledTimes(1);
        expect(body1).toEqual(body2);
    });

    it("serves new data on the next request after the version changes", async () => {
        await get();
        mockCatalogue.mockResolvedValue(newCatalogue);
        mockVersion.mockResolvedValue(VERSION_B);
        const body = await (await get()).json();
        expect(
            body.programs.map((view: { program: { name: string } }) => view.program.name)
        ).toEqual(["A renamed program", "Second program"]);
        expect(mockIntelligence).toHaveBeenCalledTimes(2);
    });

    it("shares one rebuild between two concurrent first requests", async () => {
        let release!: (rows: unknown[]) => void;
        mockIntelligence.mockReturnValue(new Promise(resolve => (release = resolve)));
        const first = get();
        const secondRequest = get();
        await settle();
        release([]);
        const [a, b] = await Promise.all([first, secondRequest]);
        expect(mockIntelligence).toHaveBeenCalledTimes(1);
        expect(a.status).toBe(200);
        expect(b.status).toBe(200);
        expect(await a.json()).toEqual(await b.json());
    });

    it("gives each company only its own fit rows from the shared catalogue", async () => {
        const saved: StoredFit = {
            assessment: ratedAssessment,
            profileHash: hashProfile(profile),
            programHash: fitHash(program),
            rubricVersion: FIT_RUBRIC_VERSION,
            checkedAt: "2026-11-09T00:00:00Z",
        };
        mockMatches.mockImplementation(async (companyId: bigint) =>
            companyId === 9n ? { [program.id]: saved } : {}
        );
        asCompany(9n);
        const nine = (await (await get()).json()).programs[0];
        asCompany(10n);
        const ten = (await (await get()).json()).programs[0];
        expect(nine.fit).not.toBeNull();
        expect(ten.fit).toBeNull();
        expect(ten.freshness.status).toBe("not_assessed");
        expect(JSON.stringify(ten)).not.toContain(ratedAssessment.dimensions.sector.note);
        expect(mockIntelligence).toHaveBeenCalledTimes(1);
    });

    it("rebuilds fit hashes when the portfolio changes, so a result graded before reads out of date", async () => {
        mockMatches.mockResolvedValue({
            [program.id]: {
                assessment: ratedAssessment,
                profileHash: hashProfile(profile),
                programHash: fitHash(program),
                rubricVersion: FIT_RUBRIC_VERSION,
                checkedAt: "2026-11-09T00:00:00Z",
            } satisfies StoredFit,
        });
        expect((await (await get()).json()).programs[0].freshness.status).toBe("current");
        mockVersion.mockResolvedValue({
            ...VERSION_A,
            portfolio: { count: 3, changedAt: "2026-12-03T00:00:00.000Z", fingerprint: "p" },
        });
        mockFitInputVersions.mockResolvedValue(
            new Map([[program.id, { dossierHash: null, portfolioHash: "collected" }]])
        );
        expect((await (await get()).json()).programs[0].freshness).toMatchObject({
            status: "out_of_date",
            reasons: ["program_changed"],
        });
        expect(mockFitInputVersions).toHaveBeenCalledTimes(2);
    });

    it("retries after a failed rebuild", async () => {
        mockIntelligence.mockRejectedValueOnce(new Error("database unavailable"));
        const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const failed = await get();
        logged.mockRestore();
        expect(failed.status).toBe(500);
        const retried = await get();
        expect(retried.status).toBe(200);
        expect(await retried.json()).toMatchObject({ details: {} });
        expect(mockIntelligence).toHaveBeenCalledTimes(2);
    });

    it("keeps the newer catalogue when an older rebuild finishes last", async () => {
        let releaseOlder!: (rows: unknown[]) => void;
        mockIntelligence.mockReturnValueOnce(new Promise(resolve => (releaseOlder = resolve)));
        const older = get();
        await settle();
        mockCatalogue.mockResolvedValue(newCatalogue);
        mockVersion.mockResolvedValue(VERSION_B);
        const newerBody = await (await get()).json();
        releaseOlder([]);
        await older;
        const third = await (await get()).json();
        expect(third).toEqual(newerBody);
        expect(third.programs).toHaveLength(2);
        expect(mockIntelligence).toHaveBeenCalledTimes(2);
    });

    it("returns but does not save a rebuild when an import lands while it reads", async () => {
        let release!: (rows: unknown[]) => void;
        mockIntelligence.mockReturnValueOnce(new Promise(resolve => (release = resolve)));
        const first = get();
        await settle();
        // The import commits after the rebuild read VERSION_A and before its reads finish.
        mockCatalogue.mockResolvedValue(newCatalogue);
        mockVersion.mockResolvedValue(VERSION_B);
        release([]);
        const firstResponse = await first;
        expect(firstResponse.status).toBe(200);
        expect((await firstResponse.json()).programs).toHaveLength(1);

        const next = await (await get()).json();
        expect(next.programs).toHaveLength(2);
        expect(mockIntelligence).toHaveBeenCalledTimes(2);
        expect(await (await get()).json()).toEqual(next);
        expect(mockIntelligence).toHaveBeenCalledTimes(2);
    });

    it("does not rebuild the newer version twice when an older version read resolves late", async () => {
        let releaseVersion!: (version: unknown) => void;
        mockVersion.mockReturnValueOnce(new Promise(resolve => (releaseVersion = resolve)));
        const stale = get();
        await settle();
        mockCatalogue.mockResolvedValue(newCatalogue);
        mockVersion.mockResolvedValue(VERSION_B);
        let releaseNewer!: (rows: unknown[]) => void;
        mockIntelligence.mockReturnValueOnce(new Promise(resolve => (releaseNewer = resolve)));
        const newer = get();
        await settle();
        // The slow read reports the version from before the import; it builds its own data.
        releaseVersion(VERSION_A);
        await settle();
        const joining = get();
        await settle();
        releaseNewer([]);
        const [a, b, c] = await Promise.all([stale, newer, joining]);
        expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
        const newerBody = await b.json();
        expect(newerBody.programs).toHaveLength(2);
        expect(await c.json()).toEqual(newerBody);
        // One rebuild per version read: VERSION_B once, shared, and VERSION_A once.
        expect(mockIntelligence).toHaveBeenCalledTimes(2);
        expect(await (await get()).json()).toEqual(newerBody);
        expect(mockIntelligence).toHaveBeenCalledTimes(2);
    });
});

describe("matching access and admission", () => {
    const post = (body?: unknown) =>
        match(
            new NextRequest("http://x/api/accelerators/match", {
                method: "POST",
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            })
        );

    it("preserves the authentication failure", async () => {
        mockRequireWorkspaceContext.mockResolvedValue({
            success: false,
            response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        });
        const response = await post();
        expect(response.status).toBe(401);
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    it.each([
        { permissions: ["documents.read" as const] },
        { role: "guest" },
        { status: "suspended" as const },
    ])(
        "refuses scoring before reading company data when access is insufficient (%o)",
        async overrides => {
            mockRequireWorkspaceContext.mockResolvedValue({
                success: true,
                data: makeWorkspaceContext({ companyId: 9n, ...overrides }),
            });
            const response = await post();
            expect(response.status).toBe(403);
            expect(await response.json()).toMatchObject({ code: "accelerators_access_denied" });
            expect(mockProfile).not.toHaveBeenCalled();
            expect(mockJobs.create).not.toHaveBeenCalled();
        }
    );

    it("queues one one-time scheduler job per click for the worker to deliver", async () => {
        const response = await post({ programIds: [program.id] });
        expect(response.status).toBe(200);
        expect(mockJobs.create).toHaveBeenCalledTimes(1);
        const [created] = mockJobs.create.mock.calls[0]!;
        expect(created).toMatchObject({
            companyId: 9n,
            subapp: "accelerators",
            workflow: "fit-score",
            input: { programIds: [program.id] },
            allowPartialResults: true,
            createdBy: "u1",
            jobKey: expect.stringMatching(/^fit-score:/),
        });
        expect(created).not.toHaveProperty("missedRunPolicy");
        expect(created.schedule).toEqual({ kind: "once", at: DATABASE_NOW });
        expect(mockJobs.runNow).toHaveBeenCalledWith(9n, 7, {
            at: DATABASE_NOW,
            deliver: false,
        });
        expect((await response.json()).run).toMatchObject({ id: "41", status: "queued" });

        await post({ programIds: [program.id] });
        expect(mockJobs.create.mock.calls[1]![0].jobKey).not.toBe(created.jobKey);
    });

    it("checks for a live run under a per-company lock, before creating the job", async () => {
        const order: string[] = [];
        mockLock.mockImplementation(async () => order.push("lock"));
        mockRuns.list.mockImplementation(async ({ status }: { status: string }) => {
            order.push(status);
            return [];
        });
        mockDatabaseClock.mockImplementation(async () => {
            order.push("clock");
            return [{ ms: DATABASE_NOW.getTime() }];
        });
        mockJobs.create.mockImplementation(async () => {
            order.push("create");
            return { id: 7 };
        });
        await post({ programIds: [program.id] });
        expect(order).toEqual([
            "lock",
            "queued",
            "running",
            "waiting_for_children",
            "clock",
            "create",
        ]);
        expect(mockRuns.list.mock.calls).toEqual([
            [{ companyId: 9n, status: "queued", limit: 200 }],
            [{ companyId: 9n, status: "running", limit: 200 }],
            [{ companyId: 9n, status: "waiting_for_children", limit: 200 }],
        ]);
    });

    it.each(["queued", "running", "waiting_for_children"] as const)(
        "does not start another scoring run while one is %s",
        async status => {
            mockRuns.list.mockImplementation(async (input: { status: string }) =>
                input.status === status ? [schedulerRun({ status })] : []
            );
            const response = await post({ programIds: [program.id] });
            expect(response.status).toBe(409);
            expect(await response.json()).toMatchObject({ code: "run_in_progress" });
            expect(mockJobs.create).not.toHaveBeenCalled();
        }
    );

    it("scores again after a run ends even if its one-time job is still active", async () => {
        mockJobs.list.mockResolvedValue([{ id: 6, subapp: "accelerators", status: "active" }]);
        mockRuns.list.mockImplementation(async (input: { status: string }) =>
            input.status === "succeeded" ? [schedulerRun({ jobId: 6, status: "succeeded" })] : []
        );
        const response = await post({ programIds: [program.id] });
        expect(response.status).toBe(200);
        expect(mockJobs.create).toHaveBeenCalledTimes(1);
    });

    it("does not block scoring on live runs from other subapps or workflows", async () => {
        mockRuns.list.mockResolvedValueOnce([
            schedulerRun({ id: 40, subapp: "other" }),
            schedulerRun({ id: 39, workflow: "other" }),
        ]);
        const response = await post({ programIds: [program.id] });
        expect(response.status).toBe(200);
    });

    it("finds a live scoring run behind a page of other workflows", async () => {
        mockRuns.list
            .mockResolvedValueOnce(
                Array.from({ length: 200 }, (_, i) =>
                    schedulerRun({ id: 201 - i, subapp: "other" })
                )
            )
            .mockResolvedValueOnce([schedulerRun({ id: 1 })]);
        const response = await post({ programIds: [program.id] });
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "run_in_progress" });
        expect(mockRuns.list).toHaveBeenNthCalledWith(2, {
            companyId: 9n,
            status: "queued",
            limit: 200,
            beforeId: 2,
        });
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    it("serializes scoring transactions in this process even for different companies", async () => {
        // This project targets ES2022, before Promise.withResolvers.
        let finishFirst!: () => void;
        const firstRunning = new Promise<void>(resolve => {
            mockJobs.runNow.mockImplementationOnce(
                () =>
                    new Promise(resolveRun => {
                        finishFirst = () => resolveRun({ run: schedulerRun(), created: true });
                        resolve();
                    })
            );
        });
        const first = post({ programIds: [program.id] });
        await firstRunning;
        mockRequireWorkspaceContext.mockResolvedValueOnce({
            success: true,
            data: makeWorkspaceContext({ companyId: 10n, authUserId: "u1" }),
        });
        const secondValidated = new Promise<void>(resolve => {
            mockMatches.mockImplementationOnce(async () => {
                resolve();
                return {};
            });
        });
        const second = post({ programIds: [program.id] });
        await secondValidated;
        // Let the second request continue from its last read before admission.
        await Promise.resolve();
        const locksWhileFirstIsRunning = mockLock.mock.calls.length;
        finishFirst();

        const responses = await Promise.all([first, second]);
        expect(locksWhileFirstIsRunning).toBe(1);
        expect(mockLock).toHaveBeenCalledTimes(2);
        expect(responses.map(response => response.status)).toEqual([200, 200]);
    });

    it("tries to archive a job after failing to queue its run and preserves the original failure", async () => {
        mockJobs.runNow.mockRejectedValueOnce(
            Object.assign(new Error("Could not queue run"), { status: 409, code: "queue_failed" })
        );
        mockJobs.archive.mockRejectedValueOnce(new Error("Could not archive job"));
        const response = await post({ programIds: [program.id] });
        expect(mockJobs.archive).toHaveBeenCalledWith(9n, 7);
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "queue_failed" });

        const next = await post({ programIds: [program.id] });
        expect(next.status).toBe(200);
    });

    it("lets a member who cannot see a private file score, from what the whole company can read", async () => {
        mockRequireWorkspaceContext.mockResolvedValue({
            success: true,
            data: makeWorkspaceContext({
                companyId: 9n,
                role: "member",
                scope: {
                    kind: "except",
                    deniedCategories: ["Finance"],
                    deniedDocumentIds: [],
                    allowedDocumentIds: [],
                },
            }),
        });
        const response = await post({ programIds: [program.id] });
        expect(response.status).toBe(200);
        // The profile is read through the company-shared view, never the requester's own.
        expect(mockSharedScope).toHaveBeenCalledWith(9n);
        expect(mockProfile).toHaveBeenCalledWith(9n, SHARED_SCOPE);
    });

    it.each([null, { ...profile, evidence: [] }])(
        "requires a profile with something to cite",
        async missingProfile => {
            mockProfile.mockResolvedValue(missingProfile);
            const response = await post();
            expect(response.status).toBe(409);
            expect(await response.json()).toMatchObject({ code: "profile_required" });
            expect(mockJobs.create).not.toHaveBeenCalled();
        }
    );

    it("requires an imported catalogue", async () => {
        mockCatalogue.mockResolvedValue([]);
        const response = await post();
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ code: "catalogue_empty" });
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    it.each([
        ["no selection", undefined],
        ["a duplicate", ["abovea-startup-accelerator", "abovea-startup-accelerator"]],
        ["an unknown Program", ["not-in-catalogue"]],
        ["more than 100 Programs", Array.from({ length: 101 }, (_, i) => `p-${i}`)],
    ])("refuses %s with 400", async (_label, programIds) => {
        const response = await post(programIds === undefined ? {} : { programIds });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ code: "invalid_programs" });
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    describe("reuse of current results", () => {
        const current = (): StoredFit => ({
            assessment: ratedAssessment,
            profileHash: hashProfile(profile),
            programHash: fitHash(program),
            rubricVersion: FIT_RUBRIC_VERSION,
            checkedAt: "2026-11-14T00:00:00.000Z",
        });
        const scheduled = () => mockJobs.create.mock.calls[0]![0].input;

        it("sends only the chosen Programs whose result is not current", async () => {
            const other = { ...program, id: "other-program" };
            mockCatalogue.mockResolvedValue([
                { program, contentHash: hashValue(program) },
                { program: other, contentHash: hashValue(other) },
            ]);
            mockMatches.mockResolvedValue({ [program.id]: current() });
            const response = await post({ programIds: [program.id, other.id] });
            expect(response.status).toBe(200);
            expect(scheduled()).toEqual({ programIds: [other.id] });
        });

        it("refuses a run when every chosen result is current", async () => {
            mockMatches.mockResolvedValue({ [program.id]: current() });
            const response = await post({ programIds: [program.id] });
            expect(response.status).toBe(409);
            expect(await response.json()).toMatchObject({ code: "all_current" });
            expect(mockJobs.create).not.toHaveBeenCalled();
        });

        it("re-scores current results only when asked", async () => {
            mockMatches.mockResolvedValue({ [program.id]: current() });
            const response = await post({ programIds: [program.id], rescore: true });
            expect(response.status).toBe(200);
            expect(scheduled()).toEqual({ programIds: [program.id] });
        });

        it("re-scores an out-of-date result without being asked", async () => {
            mockMatches.mockResolvedValue({
                [program.id]: { ...current(), profileHash: "an-older-profile" },
            });
            const response = await post({ programIds: [program.id] });
            expect(response.status).toBe(200);
            expect(scheduled()).toEqual({ programIds: [program.id] });
        });

        it.each([
            ["an imported dossier", { dossierHash: "new-dossier", portfolioHash: null }],
            ["a collected portfolio", { dossierHash: null, portfolioHash: "new-portfolio" }],
        ])("re-scores a result graded before %s without being asked", async (_name, versions) => {
            mockMatches.mockResolvedValue({ [program.id]: current() });
            mockFitInputVersions.mockResolvedValue(new Map([[program.id, versions]]));
            const response = await post({ programIds: [program.id] });
            expect(response.status).toBe(200);
            expect(mockFitInputVersions).toHaveBeenCalledWith([program.id]);
            expect(scheduled()).toEqual({ programIds: [program.id] });
        });
    });
});

describe("the AI allowance at the Score click (A4)", () => {
    const post = () =>
        match(
            new NextRequest("http://x/api/accelerators/match", {
                method: "POST",
                body: JSON.stringify({ programIds: [program.id] }),
            })
        );
    const reached = {
        blocked: true,
        binding: "workspace",
        resetsAt: "2027-01-01T00:00:00.000Z",
        percent: 100,
        used: 500,
        workspace: { limit: 500, source: "default" },
        server: null,
    };

    it("answers 429 before reading anything or queuing a run", async () => {
        mockAllowance.mockResolvedValue(reached);
        const response = await post();
        expect(response.status).toBe(429);
        expect(await response.json()).toMatchObject({ code: "ai_allowance_reached" });
        expect(mockAllowance).toHaveBeenCalledWith(9n, "u1");
        expect(mockProfile).not.toHaveBeenCalled();
        expect(mockJobs.create).not.toHaveBeenCalled();
    });

    it("lets the click through when the allowance cannot be read", async () => {
        jest.spyOn(console, "warn").mockImplementation(() => undefined);
        mockAllowance.mockRejectedValue(new Error("database away"));
        const response = await post();
        expect(response.status).toBe(200);
        expect(mockJobs.create).toHaveBeenCalledTimes(1);
    });
});

describe("the live run and cancelling it (A6)", () => {
    const cancelRequest = (id: string) =>
        cancel(new NextRequest(`http://x/api/accelerators/runs/${id}/cancel`, { method: "POST" }), {
            params: Promise.resolve({ id }),
        });

    it("comes with the page, for every tab and teammate", async () => {
        mockJobs.list.mockResolvedValue([{ id: 7 }]);
        mockRuns.list.mockResolvedValue([schedulerRun()]);
        const response = await home(new NextRequest("http://x/api/accelerators"));
        expect((await response.json()).activeRun).toMatchObject({ id: "41", status: "queued" });
        expect(mockRuns.list).toHaveBeenCalledWith({ companyId: 9n, jobId: 7, limit: 1 });
    });

    it("is not reported once the job's run has ended", async () => {
        mockJobs.list.mockResolvedValue([{ id: 7 }]);
        mockRuns.list.mockResolvedValue([schedulerRun({ status: "failed" })]);
        mockRuns.get.mockResolvedValue(schedulerRun({ status: "failed" }));
        const response = await home(new NextRequest("http://x/api/accelerators"));
        expect((await response.json()).activeRun).toBeNull();
    });

    it("cancels the company's scoring run and returns it as it now stands", async () => {
        mockRuns.get
            .mockResolvedValueOnce(schedulerRun())
            .mockResolvedValueOnce(schedulerRun({ status: "cancelled", errorCode: "cancelled" }));
        mockRuns.cancel.mockResolvedValue({ cancelled: true });
        const response = await cancelRequest("41");
        expect(response.status).toBe(200);
        expect(mockRuns.cancel).toHaveBeenCalledWith(9n, 41, expect.any(String));
        expect((await response.json()).run).toMatchObject({ id: "41", status: "cancelled" });
    });

    it("never cancels another subapp's run, and needs edit permission", async () => {
        mockRuns.get.mockResolvedValue(schedulerRun({ subapp: "proposals" }));
        expect((await cancelRequest("41")).status).toBe(404);
        mockRequireWorkspaceContext.mockResolvedValue({
            success: true,
            data: makeWorkspaceContext({ companyId: 9n, permissions: ["documents.read"] }),
        });
        expect((await cancelRequest("41")).status).toBe(403);
        expect(mockRuns.cancel).not.toHaveBeenCalled();
    });
});

describe("refusal wording (A6)", () => {
    it.each([
        ["all_current", "already has a current result"],
        ["catalogue_empty", "no Programs to score"],
        ["invalid_programs", "no longer in the catalogue"],
    ])("words %s in its own sentence", async (code, words) => {
        if (code === "catalogue_empty") mockCatalogue.mockResolvedValue([]);
        if (code === "all_current") {
            mockMatches.mockResolvedValue({
                [program.id]: {
                    assessment: ratedAssessment,
                    profileHash: hashProfile(profile),
                    programHash: fitHash(program),
                    rubricVersion: FIT_RUBRIC_VERSION,
                    checkedAt: "2026-11-14T00:00:00.000Z",
                },
            });
        }
        const response = await match(
            new NextRequest("http://x/api/accelerators/match", {
                method: "POST",
                body: JSON.stringify({
                    programIds: code === "invalid_programs" ? ["gone"] : [program.id],
                }),
            })
        );
        const body = await response.json();
        expect(body.code).toBe(code);
        expect(body.error).toContain(words);
    });
});
