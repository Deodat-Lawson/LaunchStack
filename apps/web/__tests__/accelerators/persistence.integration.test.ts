import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { eq, inArray, sql } from "drizzle-orm";

import {
    configureChatModels,
    createChatModelsConfig,
    resetChatModelsConfig,
} from "@launchstack/llm";
import { configureDatabase, createDb, type Db, type DbClient } from "@launchstack/store/client";
import { company } from "@launchstack/store/schema";
import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    FIT_RUBRIC_VERSION,
    fitInputHash,
    hashProfile,
    hashValue,
    sanitizeCatalogueProgram,
    type CatalogueProgram,
    type FitAssessmentV1,
    type PastCompany,
} from "@launchstack/pipelines/accelerators";
import { loadPublishedCatalogue } from "@launchstack/pipelines/accelerators/catalogue";
import {
    getCatalogueProgram,
    importCatalogue,
    importPortfolioCompanies,
    importProgramIntelligence,
    listCatalogue,
    listCompanyMatches,
    savePortfolioEmbeddings,
    saveCompanyMatches,
} from "@launchstack/pipelines/accelerators/db";
import {
    acceleratorPortfolioCompanies,
    acceleratorProfileEmbeddings,
    acceleratorProgramIntelligence,
    acceleratorPrograms,
    acceleratorTrackerOpportunities,
} from "@launchstack/pipelines/accelerators/schema";
import {
    applyFactEdit,
    createEmptyMetadata,
    saveProfileLocked,
} from "@launchstack/pipelines/company-metadata";
import {
    createDefaultPorts,
    executeProposalRun,
    queueProposalRun,
} from "@launchstack/pipelines/proposals";
import {
    claimRun,
    createApplication,
    findLiveRun,
    getApplication,
    getRun,
    getSection,
    listApplications,
    listRuns,
    listSections,
    loadOrgProfile,
    replaceSections,
    updateSection,
} from "@launchstack/pipelines/proposals/db";
import {
    proposalApplications,
    proposalRuns,
    proposalSections,
} from "@launchstack/pipelines/proposals/schema";
import {
    createScheduler,
    createWorkflowRegistry,
    schedulerClient,
    type Scheduler,
    type SchedulerClient,
} from "@launchstack/scheduler";
import { recordingPublisher } from "@launchstack/scheduler/testing";

import { env } from "~/env";
import { AcceleratorAccessError } from "~/server/accelerators/access";
import { profileVector } from "~/server/accelerators/embeddings";
import { fitScoreWorkflow } from "~/server/accelerators/fit-workflow";
import {
    loadAcceleratorProgram,
    loadAcceleratorRun,
    loadAccelerators,
    matchPrograms,
} from "~/server/accelerators/service";
import { tokenAccounts, tokenTransactions } from "~/server/db/schema/credits";
import { loadApplication, loadApplications, loadRun, loadRuns } from "~/server/proposals/service";

import {
    createFounderWeeklyReviewTestDatabase,
    type FounderWeeklyReviewTestDatabase,
} from "../founderWeeklyReview/testDb";
import { makeWorkspaceContext } from "../helpers/workspace-context";

let mockActiveDb: DbClient | null = null;
jest.mock("~/server/db", () => ({
    get db() {
        if (!mockActiveDb) throw new Error("test database not ready");
        return mockActiveDb;
    },
}));
jest.mock("~/lib/storage", () => ({ uploadFile: jest.fn() }));
jest.mock("~/server/services/document-upload", () => ({ processDocumentUpload: jest.fn() }));
jest.mock("~/server/inngest/client", () => ({ inngest: { send: jest.fn() } }));
/** The scheduler on the test database; the test plays the worker's steps itself. */
let mockScheduler: SchedulerClient | null = null;
jest.mock("~/server/scheduler", () => ({
    getScheduler: () => {
        if (!mockScheduler) throw new Error("scheduler not ready");
        return mockScheduler;
    },
}));
/** The job creator's membership, as each phase re-resolves it. */
const mockResolveMember = jest.fn();
jest.mock("~/server/accelerators/access", () => ({
    ...jest.requireActual("~/server/accelerators/access"),
    resolveAcceleratorMember: (...args: unknown[]) => mockResolveMember(...args),
}));
/** The grading model. */
const mockStructured = jest.fn();
jest.mock("~/server/proposals/ports", () => ({
    createProposalPorts: () => ({ structured: mockStructured }),
}));
/** The embedding endpoint: a 1536-wide vector per text (eighths, exact in float32), counted. */
const mockEmbed = jest.fn(async (texts: string[]) => ({
    embeddings: texts.map(text =>
        Array.from({ length: 1536 }, (_, i) => ((text.length + i) % 8) / 8)
    ),
}));
jest.mock("@launchstack/llm/embeddings", () => ({
    ...jest.requireActual("@launchstack/llm/embeddings"),
    generateEmbeddings: (texts: string[]) => mockEmbed(texts),
}));
jest.mock("~/server/notes/embedding-config", () => ({
    ...jest.requireActual("~/server/notes/embedding-config"),
    resolveEmbeddingConfig: () => ({
        apiKey: "test",
        baseURL: "https://embeddings.test/v1",
        model: "embedding-fixture",
    }),
}));

const describeDb = process.env.LAUNCHSTACK_TEST_DATABASE_URL ? describe : describe.skip;

const FIXTURES = join(__dirname, "../../../../fixtures/accelerators");

const NO_EVIDENCE = { sourceIds: [], companyEvidenceIds: [] };

/** The plan step resolves a model on its batches' behalf, so one must be configured. */
function configureFixtureChatModels() {
    configureChatModels(
        createChatModelsConfig({
            yaml: `
version: 1
models:
  primary:
    id: fixture-model
    preset: generic/openai-compatible-text
routes:
  default: primary
`,
            endpoint: { baseUrl: "https://models.test/v1", apiKey: "fixture" },
        })
    );
}

/** A saved fit-v1 result, distinguishable from a new run by its rated sector. */
function storedAssessment(): FitAssessmentV1 {
    return {
        rubricVersion: FIT_RUBRIC_VERSION,
        eligibility: { status: "unknown", note: "Admission is not verified." },
        dimensions: Object.fromEntries(
            FIT_DIMENSION_KEYS.map(key => [
                key,
                key === "sector"
                    ? {
                          score: 25,
                          applicable: true,
                          note: "The company builds a product for the target applicants.",
                          evidence: { sourceIds: ["official"], companyEvidenceIds: [1] },
                      }
                    : { score: null, applicable: true, note: "Unknown.", evidence: NO_EVIDENCE },
            ])
        ) as FitAssessmentV1["dimensions"],
    };
}

/**
 * Answers every Program with one cited grade (sector) and the rest unknown: an
 * answer with no grade at all is not an assessment and is never saved.
 */
function answerEveryProgram(note: string) {
    mockStructured.mockImplementation(
        async (
            _stage: unknown,
            schema: { parse(v: unknown): unknown },
            _s: string,
            user: string
        ) => {
            const { programs, availableCompanyEvidenceIds } = JSON.parse(user) as {
                programs: { id: string; sources: { id: string }[] }[];
                availableCompanyEvidenceIds: string[];
            };
            const assessment = (sources: { id: string }[]) => ({
                eligibility: { status: "unknown", note, ...NO_EVIDENCE },
                dimensions: Object.fromEntries(
                    FIT_DIMENSION_KEYS.filter(key => key !== "portfolio").map(key => [
                        key,
                        key === "sector"
                            ? {
                                  score: 75,
                                  note: "Graded from the cited evidence.",
                                  sourceIds: [sources[0]!.id],
                                  companyEvidenceIds: [availableCompanyEvidenceIds[0]!],
                              }
                            : { score: null, note: "The profile does not say.", ...NO_EVIDENCE },
                    ])
                ),
            });
            return {
                result: schema.parse({
                    assessments: Object.fromEntries(
                        programs.map(({ id, sources }) => [id, assessment(sources)])
                    ),
                }),
                modelId: "matching-fixture",
            };
        }
    );
}

describeDb("Accelerator discovery persistence and Grants isolation", () => {
    jest.setTimeout(120_000);
    let fixture: FounderWeeklyReviewTestDatabase;
    let connection: Db;
    let program: CatalogueProgram;
    let companyId: bigint;
    let otherCompanyId: bigint;
    let previousMode: typeof env.server.DEPLOYMENT_MODE;
    let scheduler: Scheduler;

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        const url = new URL(process.env.LAUNCHSTACK_TEST_DATABASE_URL!);
        url.pathname = `/${fixture.databaseName}`;
        connection = createDb({ url: url.toString(), maxConnections: 8 });
        configureDatabase(connection.db);
        mockActiveDb = connection.db;
        previousMode = env.server.DEPLOYMENT_MODE;
        env.server.DEPLOYMENT_MODE = "cloud";
        configureFixtureChatModels();
        // As the import stores it: this fixture's form-page quotes hold raw HTML, which the
        // import strips (review finding A8).
        program = sanitizeCatalogueProgram(
            CatalogueProgramSchema.parse(
                JSON.parse(
                    await readFile(
                        join(FIXTURES, "programs/abovea-startup-accelerator.json"),
                        "utf8"
                    )
                )
            )
        );
        scheduler = createScheduler({
            db: connection.db,
            registry: createWorkflowRegistry([fitScoreWorkflow]),
            publisher: recordingPublisher(),
        });
        mockScheduler = schedulerClient(scheduler);
    });

    beforeEach(async () => {
        jest.clearAllMocks();
        mockResolveMember.mockImplementation(async () => member());
        answerEveryProgram("Admission is not verified.");
        await importCatalogue([program]);
        const rows = await fixture.db
            .insert(company)
            .values([
                { name: "Accelerator regression", numberOfEmployees: "1" },
                { name: "Other company", numberOfEmployees: "1" },
            ])
            .returning({ id: company.id });
        companyId = BigInt(rows[0]!.id);
        otherCompanyId = BigInt(rows[1]!.id);
        const metadata = createEmptyMetadata(String(companyId));
        applyFactEdit(metadata, {
            path: "company.description",
            value: "We build a software product for growing companies.",
        });
        await saveProfileLocked(
            companyId,
            () => ({ metadata, diff: { added: [], updated: [], deprecated: [] } }),
            { changedBy: "regression-author" }
        );
    });

    afterAll(async () => {
        env.server.DEPLOYMENT_MODE = previousMode;
        resetChatModelsConfig();
        mockActiveDb = null;
        mockScheduler = null;
        await connection?.close();
        await fixture?.close();
    });

    const member = () =>
        makeWorkspaceContext({ companyId, authUserId: "regression-author", role: "owner" });

    async function historicalApplication(source = program) {
        const applicationId = randomUUID();
        const sectionId = randomUUID();
        await fixture.db.insert(proposalApplications).values({
            id: applicationId,
            companyId,
            title: "Private historical Accelerator Form",
            kind: "accelerator",
            programId: source.id,
            cycleId: source.cycles[0]!.id,
            formHash: "historical-form-hash",
            createdByUserId: "historical-author",
        });
        await fixture.db.insert(proposalSections).values({
            id: sectionId,
            companyId,
            applicationId,
            position: 0,
            key: "private-answer",
            question: "Private historical question",
            draft: "Private historical answer",
            revision: 4,
            status: "edited",
            formField: { key: "private-answer", question: "Private historical question" },
        });
        return { applicationId, sectionId };
    }

    async function meteringState() {
        const [accounts, transactions] = await Promise.all([
            fixture.db
                .select({
                    balance: tokenAccounts.balanceTokens,
                    used: tokenAccounts.lifetimeTokensUsed,
                })
                .from(tokenAccounts)
                .where(eq(tokenAccounts.companyId, companyId)),
            fixture.db
                .select({
                    amount: tokenTransactions.amount,
                    referenceId: tokenTransactions.referenceId,
                })
                .from(tokenTransactions)
                .where(eq(tokenTransactions.companyId, companyId)),
        ]);
        return { accounts, transactions };
    }

    it("re-imports an unchanged Program idempotently and previews it as stored", async () => {
        expect(await importCatalogue([program])).toEqual({
            inserted: 0,
            updated: 0,
            unchanged: 1,
        });
        expect(await getCatalogueProgram(program.id)).toEqual({
            program,
            contentHash: hashValue(program),
        });
        const preview = await loadAcceleratorProgram(member(), program.id);
        expect(preview.program).toEqual(program);
        expect(preview.program.cycles[0]).not.toHaveProperty("form");
        expect(preview).toMatchObject({ fit: null, freshness: { status: "not_assessed" } });
    });

    describe("catalogue pruning", () => {
        const absentId = "prune-absent";
        const proposalId = "prune-proposal";
        const incomingId = "prune-incoming";

        afterEach(async () => {
            await fixture.db.delete(company).where(eq(company.id, Number(companyId)));
            await fixture.db
                .delete(acceleratorPrograms)
                .where(inArray(acceleratorPrograms.id, [absentId, proposalId, incomingId]));
        });

        it("prunes an absent, unreferenced Program and cascades its saved matches", async () => {
            const absent = { ...program, id: absentId };
            await importCatalogue([absent]);
            await saveCompanyMatches(companyId, "prune-profile", [
                {
                    programId: absentId,
                    programHash: hashValue(absent),
                    assessment: storedAssessment(),
                },
            ]);
            expect(await listCompanyMatches(companyId)).toHaveProperty(absentId);

            expect(await importCatalogue([program], { prune: true })).toEqual({
                inserted: 0,
                updated: 0,
                unchanged: 1,
                pruned: [absentId],
                keptReferenced: [],
            });
            expect(await getCatalogueProgram(absentId)).toBeNull();
            expect(await listCompanyMatches(companyId)).toEqual({});
        });

        it("keeps absent Programs referenced by the Tracker or a proposal", async () => {
            const proposalProgram = { ...program, id: proposalId };
            await importCatalogue([{ ...program, id: absentId }, proposalProgram]);
            await fixture.db
                .insert(acceleratorTrackerOpportunities)
                .values({ companyId, programId: absentId });
            await historicalApplication(proposalProgram);

            expect(await importCatalogue([program], { prune: true })).toMatchObject({
                pruned: [],
                keptReferenced: [absentId, proposalId],
            });
            expect(await getCatalogueProgram(absentId)).not.toBeNull();
            expect(await getCatalogueProgram(proposalId)).not.toBeNull();
        });

        it("rolls back the import if more Programs would be pruned than supplied", async () => {
            await importCatalogue([{ ...program, id: absentId }]);
            const before = await listCatalogue();

            await expect(
                importCatalogue([{ ...program, id: incomingId }], { prune: true })
            ).rejects.toMatchObject({ code: "partial_catalogue" });

            expect(await listCatalogue()).toEqual(before);
        });

        it("does not delete absent Programs by default", async () => {
            await importCatalogue([{ ...program, id: absentId }]);

            expect(await importCatalogue([program])).toEqual({
                inserted: 0,
                updated: 0,
                unchanged: 1,
            });
            expect(await getCatalogueProgram(absentId)).not.toBeNull();
        });
    });

    it("keeps historical private Forms outside discovery and Grants without deleting their answers", async () => {
        const { applicationId, sectionId } = await historicalApplication();
        const home = await loadAccelerators(member());
        expect(Object.keys(home).sort()).toEqual([
            "activeRun",
            "canEdit",
            "details",
            "profileReady",
            "programs",
        ]);
        expect(home).toMatchObject({ profileReady: true, canEdit: true });
        expect(JSON.stringify(home)).not.toContain("Private historical");
        expect(await getApplication(applicationId, companyId)).toBeNull();
        expect(await listApplications(companyId)).toEqual([]);
        const grantsContext = { companyId, userId: "grant-author" };
        expect(await loadApplications(grantsContext)).toEqual([]);
        await expect(loadApplication(grantsContext, applicationId)).rejects.toMatchObject({
            status: 404,
        });
        expect(await getSection(companyId, sectionId)).toBeNull();
        expect(await listSections(companyId, applicationId)).toEqual([]);
        expect(await updateSection(companyId, sectionId, { draft: "Overwrite" })).toBeNull();
        const [saved] = await fixture.db
            .select()
            .from(proposalSections)
            .where(eq(proposalSections.id, sectionId));
        expect(saved).toMatchObject({ draft: "Private historical answer", revision: 4 });
    });

    it("keeps Grant creation and answer saves working alongside historical Accelerator rows", async () => {
        const { applicationId } = await historicalApplication();
        const grant = await createApplication({
            companyId,
            createdByUserId: "grant-author",
            title: "Grant regression",
            funder: null,
            opportunityId: null,
            deadline: null,
            requestText: null,
            requestUrl: null,
            requestDocumentId: null,
        });
        const [section] = await replaceSections(companyId, grant.id, [
            {
                key: "overview",
                question: "Describe the project",
                guidance: null,
                wordLimit: 200,
                required: true,
            },
        ]);
        await updateSection(companyId, section!.id, { draft: "Grant answer", status: "edited" });
        expect((await listApplications(companyId)).map(item => item.id)).toEqual([grant.id]);
        expect(await getSection(companyId, section!.id)).toMatchObject({
            draft: "Grant answer",
            status: "edited",
        });
        expect(await getApplication(grant.id, otherCompanyId)).toBeNull();
        await expect(
            queueProposalRun({
                companyId,
                userId: "grant-author",
                kind: "draft",
                input: { applicationId },
            })
        ).rejects.toMatchObject({ status: 404 });
    });

    /**
     * Plays the worker for a run: its tick (which takes the one-time job's slot, so the
     * job completes when the run ends) and the Inngest steps `schedulerRun` goes through.
     */
    async function work(runId: number, beforeChildren?: () => void) {
        await scheduler.tick({ drain: false });
        const parent = `inngest-parent-${randomUUID()}`;
        await scheduler.executor.claim({ runId, claimToken: parent });
        const planned = await scheduler.executor.plan({ runId, claimToken: parent });
        if (planned.state === "delegated") {
            beforeChildren?.();
            for (const child of planned.children) {
                const token = `inngest-child-${randomUUID()}`;
                await scheduler.executor.claimChild({ taskId: child.taskId, claimToken: token });
                await scheduler.executor.executeChild({ taskId: child.taskId, claimToken: token });
            }
            await scheduler.executor.finish({ runId, claimToken: parent });
        }
        return (await scheduler.runs.get(companyId, runId))!;
    }

    it.each([
        ["accel_draft", "queued"],
        ["accel_draft", "running"],
        ["accel_edit", "queued"],
        ["accel_edit", "running"],
        ["programs", "queued"],
        ["programs", "running"],
        ["draft", "queued"],
    ] as const)(
        "never exposes, claims, charges, or lets a historical %s %s run block scoring",
        async (kind, status) => {
            const { applicationId } = await historicalApplication();
            const runApplicationId = kind === "draft" ? applicationId : null;
            const id = randomUUID();
            const historicalResult = {
                kind: "accel_edit",
                suggestion: { replacement: "Private historical suggestion" },
            };
            await fixture.db.insert(proposalRuns).values({
                id,
                companyId,
                kind: sql`${kind}`,
                status,
                applicationId: runApplicationId,
                userId: "historical-author",
                input: runApplicationId ? { applicationId: runApplicationId } : {},
                result: historicalResult,
                createdAt: new Date("2025-01-01T00:00:00Z"),
                startedAt: status === "running" ? new Date("2025-01-01T00:00:00Z") : null,
            });
            expect(await getRun(id, companyId)).toBeNull();
            expect(await listRuns(companyId)).toEqual([]);
            const grantsContext = { companyId, userId: "grant-author" };
            expect(await loadRuns(grantsContext)).toEqual([]);
            await expect(loadRun(grantsContext, id)).rejects.toMatchObject({ status: 404 });
            expect(await findLiveRun(companyId)).toBeNull();
            expect(await claimRun(companyId, id)).toBeNull();
            await expect(loadAcceleratorRun(member(), id)).rejects.toMatchObject({ status: 404 });
            const ports = createDefaultPorts({
                debitCredits: async () => {
                    throw new Error("Retired run attempted a debit");
                },
            });
            await expect(
                executeProposalRun(
                    {
                        runId: id,
                        companyId,
                        userId: "historical-author",
                        scope: { kind: "everything" },
                    },
                    ports
                )
            ).rejects.toThrow("Run not found");
            await expect(matchPrograms(member(), [program.id])).resolves.toMatchObject({
                status: "queued",
            });
            expect(await meteringState()).toEqual({ accounts: [], transactions: [] });
            const [stored] = await fixture.db
                .select()
                .from(proposalRuns)
                .where(eq(proposalRuns.id, id));
            expect(stored).toMatchObject({ status, creditsUsed: 0, result: historicalResult });
        }
    );

    it("starts one scoring run per company at a time and keeps it from Grants and other companies", async () => {
        const attempts = await Promise.allSettled([
            matchPrograms(member(), [program.id]),
            matchPrograms(member(), [program.id]),
        ]);
        const started = attempts.filter(attempt => attempt.status === "fulfilled");
        expect(started).toHaveLength(1);
        const refused = attempts.find(attempt => attempt.status === "rejected")!;
        expect(refused.reason).toMatchObject({ status: 409, code: "run_in_progress" });

        const view = started[0]!.value;
        expect(view).toEqual({
            id: expect.stringMatching(/^\d+$/),
            status: "queued",
            programs: 1,
            programProgress: [
                { programId: program.id, name: program.name, state: "queued", score: null },
            ],
            progress: { done: 0, total: 1 },
            summary: null,
            errorCode: null,
            createdAt: expect.any(String),
            startedAt: null,
            completedAt: null,
        });
        const jobs = await scheduler.jobs.list({ companyId, subapp: "accelerators" });
        expect(jobs).toHaveLength(1);
        expect(jobs[0]).toMatchObject({
            workflow: "fit-score",
            status: "active",
            schedule: { kind: "once" },
            missedRunPolicy: "catch_up_once",
            allowPartialResults: true,
            createdBy: "regression-author",
            input: { programIds: [program.id] },
        });
        expect(await listRuns(companyId)).toEqual([]);
        expect(await findLiveRun(companyId)).toBeNull();
        expect(await scheduler.runs.get(otherCompanyId, Number(view.id))).toBeNull();
        await expect(
            loadAcceleratorRun(
                makeWorkspaceContext({ companyId: otherCompanyId, authUserId: "other" }),
                view.id
            )
        ).rejects.toMatchObject({ status: 404 });
    });

    it("grades on the scheduler, saving each batch's results without credits; a rerun overwrites", async () => {
        const view = await matchPrograms(member(), [program.id]);
        const run = await work(Number(view.id));
        expect(run).toMatchObject({
            status: "succeeded",
            result: { scored: 1, notAssessed: 0, unscored: 0 },
        });
        expect(run.children.map(child => [child.childKey, child.status])).toEqual([
            ["batch-1", "succeeded"],
        ]);
        expect(await loadAcceleratorRun(member(), view.id)).toMatchObject({
            status: "completed",
            programProgress: [{ programId: program.id, state: "scored" }],
            progress: { done: 1, total: 1 },
            summary: { scored: 1, notAssessed: 0, unscored: 0 },
        });
        const profile = await loadOrgProfile(companyId, { kind: "everything" });
        expect(await listCompanyMatches(companyId)).toMatchObject({
            [program.id]: {
                assessment: {
                    rubricVersion: FIT_RUBRIC_VERSION,
                    eligibility: { note: "Admission is not verified." },
                    dimensions: { portfolio: { score: null, applicable: false } },
                },
                profileHash: hashProfile(profile!),
                programHash: fitInputHash(hashValue(program), undefined),
            },
        });
        expect(await listCompanyMatches(otherCompanyId)).toEqual({});
        expect((await loadAccelerators(member())).programs[0]).toMatchObject({
            freshness: { status: "current" },
        });
        expect(await meteringState()).toEqual({ accounts: [], transactions: [] });
        // The one-time job is done once its run has ended, so the company may score again.
        expect((await scheduler.jobs.list({ companyId, subapp: "accelerators" }))[0]).toMatchObject(
            { status: "completed" }
        );
        await expect(matchPrograms(member(), [program.id])).rejects.toMatchObject({
            code: "all_current",
        });

        answerEveryProgram("Scored again.");
        const again = await matchPrograms(member(), [program.id], true);
        expect((await work(Number(again.id))).status).toBe("succeeded");
        const matches = await listCompanyMatches(companyId);
        expect(Object.keys(matches)).toEqual([program.id]);
        expect(matches[program.id]!.assessment!.eligibility.note).toBe("Scored again.");
    });

    it("stops the run when its creator loses access mid-run, keeping earlier results", async () => {
        await saveCompanyMatches(companyId, "previous-profile", [
            {
                programId: program.id,
                programHash: hashValue(program),
                assessment: storedAssessment(),
            },
        ]);
        const previous = await listCompanyMatches(companyId);
        const view = await matchPrograms(member(), [program.id]);
        const run = await work(Number(view.id), () =>
            mockResolveMember.mockRejectedValue(new AcceleratorAccessError())
        );
        expect(run).toMatchObject({ status: "failed", errorCode: "access_revoked" });
        expect(run.children.map(child => [child.status, child.errorCode])).toEqual([
            ["failed", "access_revoked"],
        ]);
        expect(mockStructured).not.toHaveBeenCalled();
        expect(await listCompanyMatches(companyId)).toEqual(previous);
        expect(await loadAcceleratorRun(member(), view.id)).toMatchObject({
            status: "failed",
            errorCode: "access_revoked",
            summary: null,
        });
    });

    it("keeps a newer run's result when a batch from an older run saves late", async () => {
        const result = {
            programId: program.id,
            programHash: hashValue(program),
            assessment: storedAssessment(),
        };
        const newer = new Date("2026-12-11T10:30:00.000Z");
        expect(await saveCompanyMatches(companyId, "newer-profile", [result], newer)).toEqual([
            program.id,
        ]);
        // Fenced out: nothing is written, and the save says so.
        expect(
            await saveCompanyMatches(
                companyId,
                "older-profile",
                [result],
                new Date(newer.getTime() - 60_000)
            )
        ).toEqual([]);
        expect((await listCompanyMatches(companyId))[program.id]).toMatchObject({
            profileHash: "newer-profile",
            checkedAt: newer.toISOString(),
        });

        // The same run retrying its batch still overwrites.
        expect(await saveCompanyMatches(companyId, "retried-profile", [result], newer)).toEqual([
            program.id,
        ]);
        expect((await listCompanyMatches(companyId))[program.id]!.profileHash).toBe(
            "retried-profile"
        );
    });

    describe("fit freshness after the Program's imported data changes", () => {
        afterEach(async () => {
            // Other tests grade this Program without a dossier or past companies.
            await fixture.db
                .delete(acceleratorProgramIntelligence)
                .where(eq(acceleratorProgramIntelligence.programId, program.id));
            await fixture.db
                .delete(acceleratorPortfolioCompanies)
                .where(eq(acceleratorPortfolioCompanies.programId, program.id));
        });

        /** Grades the Program through the scheduler: the real write path. */
        async function score() {
            const view = await matchPrograms(member(), [program.id]);
            expect((await work(Number(view.id))).status).toBe("succeeded");
        }

        /** The saved result's freshness on the list and on the Program page. */
        async function freshness() {
            const [home, page] = await Promise.all([
                loadAccelerators(member()),
                loadAcceleratorProgram(member(), program.id),
            ]);
            const listed = home.programs.find(view => view.program.id === program.id)!;
            expect(page.freshness).toEqual(listed.freshness);
            return listed.freshness;
        }

        it("reads a current fit as out of date once the Program's dossier changes", async () => {
            const dossier = loadPublishedCatalogue(FIXTURES).dossiers.find(
                item => item.programId === program.id
            );
            if (!dossier) throw new Error(`No dossier for ${program.id}`);
            await importProgramIntelligence([dossier]);
            await score();
            expect(await freshness()).toMatchObject({ status: "current" });
            await expect(matchPrograms(member(), [program.id])).rejects.toMatchObject({
                code: "all_current",
            });

            await importProgramIntelligence([
                {
                    ...dossier,
                    checkedAt: new Date(Date.parse(dossier.checkedAt) + 60_000).toISOString(),
                },
            ]);
            expect(await freshness()).toMatchObject({
                status: "out_of_date",
                reasons: ["program_changed"],
            });
            // Score no longer skips it, and the new grade is current again.
            await score();
            expect(await freshness()).toMatchObject({ status: "current" });
        });

        it("reads a current fit as out of date once the Program's past companies are embedded", async () => {
            await score();
            expect(await freshness()).toMatchObject({ status: "current" });

            const past: PastCompany = {
                id: `${program.id}:fixture-co`,
                programId: program.id,
                slug: "fixture-co",
                externalId: "fixture-co",
                name: "Fixture Co",
                formerNames: [],
                batch: "Winter 2020",
                batchStartsOn: "2020-01-01",
                oneLiner: "Software for growing companies.",
                description: null,
                industries: [],
                tags: [],
                location: null,
                regions: [],
                status: "Active",
                teamSize: null,
                website: null,
                profileUrl: null,
                sourceUrl: "https://example.com/fixture-co",
            };
            await importPortfolioCompanies(program.id, [past]);
            // Grading compares embedded past companies only, so collecting alone changes nothing.
            expect(await freshness()).toMatchObject({ status: "current" });

            await savePortfolioEmbeddings([
                {
                    id: past.id,
                    embedding: Array.from({ length: 1536 }, (_, i) => (i % 8) / 8),
                    embeddingHash: "e".repeat(64),
                },
            ]);
            expect(await freshness()).toMatchObject({
                status: "out_of_date",
                reasons: ["program_changed"],
            });
            await score();
            expect(await freshness()).toMatchObject({ status: "current" });
            expect(
                (await listCompanyMatches(companyId))[program.id]!.assessment!.dimensions.portfolio
            ).toMatchObject({ applicable: true });
        });
    });

    it("embeds a profile once, stores it for every reader, and replaces it when the profile changes", async () => {
        const storedRows = () =>
            fixture.db
                .select({
                    companyId: acceleratorProfileEmbeddings.companyId,
                    model: acceleratorProfileEmbeddings.model,
                })
                .from(acceleratorProfileEmbeddings);
        const first = await profileVector(companyId, "Builds software for growing companies.");
        expect(first).toHaveLength(1536);
        expect(await profileVector(companyId, "Builds software for growing companies.")).toEqual(
            first
        );
        expect(mockEmbed).toHaveBeenCalledTimes(1);
        expect((await storedRows()).filter(row => row.companyId === companyId)).toEqual([
            { companyId, model: "embedding-fixture" },
        ]);

        // Another company with the same text has its own row and its own call.
        await profileVector(otherCompanyId, "Builds software for growing companies.");
        expect(mockEmbed).toHaveBeenCalledTimes(2);

        // A changed profile is embedded again and replaces the company's earlier vector.
        const changed = await profileVector(companyId, "Builds hardware for farms.");
        expect(changed).not.toEqual(first);
        expect(mockEmbed).toHaveBeenCalledTimes(3);
        expect((await storedRows()).filter(row => row.companyId === companyId)).toHaveLength(1);
        expect(await profileVector(companyId, "Builds hardware for farms.")).toEqual(changed);
        expect(mockEmbed).toHaveBeenCalledTimes(3);
    });
});
