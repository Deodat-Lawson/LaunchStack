/**
 * Regression tests from the December 2026 agentic durability review (A2, A3,
 * X4): Accelerators scoring on the real scheduler and a throwaway database.
 * The test plays the worker's Inngest steps itself; the grading model is an
 * injected `ports.structured`, so nothing leaves the machine.
 */
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { configureDatabase, createDb, type Db, type DbClient } from "@launchstack/store/client";
import { company } from "@launchstack/store/schema";
import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    FIT_RUBRIC_VERSION,
    hashProfile,
    type CatalogueProgram,
} from "@launchstack/pipelines/accelerators";
import {
    importCatalogue,
    listCompanyMatches,
    saveCompanyMatches,
} from "@launchstack/pipelines/accelerators/db";
import {
    applyFactEdit,
    createEmptyMetadata,
    saveProfileLocked,
} from "@launchstack/pipelines/company-metadata";
import { loadOrgProfile } from "@launchstack/pipelines/proposals/db";
import {
    configureChatModels,
    createChatModelsConfig,
    resetChatModelsConfig,
} from "@launchstack/llm";
import {
    createScheduler,
    createWorkflowRegistry,
    schedulerClient,
    type Scheduler,
    type SchedulerClient,
} from "@launchstack/scheduler";
import { recordingPublisher } from "@launchstack/scheduler/testing";

import { env } from "~/env";
import { fitScoreWorkflow } from "~/server/accelerators/fit-workflow";
import { loadAcceleratorRun, loadAccelerators, matchPrograms } from "~/server/accelerators/service";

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
let mockScheduler: SchedulerClient | null = null;
jest.mock("~/server/scheduler", () => ({
    getScheduler: () => {
        if (!mockScheduler) throw new Error("scheduler not ready");
        return mockScheduler;
    },
}));
const mockResolveMember = jest.fn();
jest.mock("~/server/accelerators/access", () => ({
    ...jest.requireActual("~/server/accelerators/access"),
    resolveAcceleratorMember: (...args: unknown[]) => mockResolveMember(...args),
}));
const mockStructured = jest.fn();
jest.mock("~/server/proposals/ports", () => ({
    createProposalPorts: () => ({ structured: mockStructured }),
}));
jest.mock("@launchstack/llm/embeddings", () => ({
    ...jest.requireActual("@launchstack/llm/embeddings"),
    generateEmbeddings: async (texts: string[]) => ({
        embeddings: texts.map(text =>
            Array.from({ length: 1536 }, (_, i) => ((text.length + i) % 8) / 8)
        ),
    }),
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

/** fit-score's plan resolves a model on its batches' behalf (A4), so one must be configured. */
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

type Structured = (
    stage: unknown,
    schema: { parse(value: unknown): unknown },
    system: string,
    user: string
) => Promise<{ result: unknown; modelId: string }>;

type Payload = {
    programs: { id: string; sources: { id: string }[] }[];
    availableCompanyEvidenceIds: string[];
};

/**
 * A grading model that answers every Program it is sent with one cited grade;
 * `note` tells answers apart, and `sector` may put a grade off the anchors.
 */
function answer(note: string, sector: (id: string) => number = () => 75) {
    const respond: Structured = async (_stage, schema, _system, user) => {
        const { programs, availableCompanyEvidenceIds } = JSON.parse(user) as Payload;
        const assessments = Object.fromEntries(
            programs.map(({ id, sources }) => [
                id,
                {
                    eligibility: { status: "unknown", note, sourceIds: [], companyEvidenceIds: [] },
                    dimensions: Object.fromEntries(
                        FIT_DIMENSION_KEYS.filter(key => key !== "portfolio").map(key => [
                            key,
                            key === "sector"
                                ? {
                                      score: sector(id),
                                      note: "Graded from the cited evidence.",
                                      sourceIds: [sources[0]!.id],
                                      companyEvidenceIds: [availableCompanyEvidenceIds[0]!],
                                  }
                                : {
                                      score: null,
                                      note: "The profile does not say.",
                                      sourceIds: [],
                                      companyEvidenceIds: [],
                                  },
                        ])
                    ),
                },
            ])
        );
        return { result: schema.parse({ assessments }), modelId: "regression-fixture" };
    };
    return respond;
}
const programsIn = (args: unknown[]) => (JSON.parse(args[3] as string) as Payload).programs;

describeDb("Accelerators scoring durability (review A2, A3, X4)", () => {
    jest.setTimeout(120_000);
    const registry = createWorkflowRegistry([fitScoreWorkflow]);
    let fixture: FounderWeeklyReviewTestDatabase;
    let main: Db;
    let scheduler: Scheduler;
    let program: CatalogueProgram;
    let ten: CatalogueProgram[];
    let previousMode: typeof env.server.DEPLOYMENT_MODE;

    beforeAll(async () => {
        fixture = await createFounderWeeklyReviewTestDatabase();
        const url = new URL(process.env.LAUNCHSTACK_TEST_DATABASE_URL!);
        url.pathname = `/${fixture.databaseName}`;
        main = createDb({ url: url.toString(), maxConnections: 8 });
        configureDatabase(main.db);
        mockActiveDb = main.db;
        scheduler = createScheduler({ db: main.db, registry, publisher: recordingPublisher() });
        mockScheduler = schedulerClient(scheduler);
        previousMode = env.server.DEPLOYMENT_MODE;
        env.server.DEPLOYMENT_MODE = "cloud";
        configureFixtureChatModels();
        const dir = join(__dirname, "../../../../fixtures/accelerators/programs");
        const files = (await readdir(dir)).filter(name => name.endsWith(".json")).sort();
        ten = await Promise.all(
            files
                .slice(0, 10)
                .map(async name =>
                    CatalogueProgramSchema.parse(
                        JSON.parse(await readFile(join(dir, name), "utf8"))
                    )
                )
        );
        program = ten[0]!;
        await importCatalogue(ten);
    });

    beforeEach(() => {
        jest.clearAllMocks();
        mockResolveMember.mockImplementation(async (userId: string, companyId: bigint) =>
            makeWorkspaceContext({ companyId, authUserId: userId, role: "owner" })
        );
        mockStructured.mockImplementation(answer("Scored."));
    });

    afterAll(async () => {
        resetChatModelsConfig();
        env.server.DEPLOYMENT_MODE = previousMode;
        mockActiveDb = null;
        mockScheduler = null;
        await main?.close();
        await fixture?.close();
    });

    async function saveProfile(companyId: bigint, description: string) {
        const metadata = createEmptyMetadata(String(companyId));
        applyFactEdit(metadata, { path: "company.description", value: description });
        await saveProfileLocked(
            companyId,
            () => ({ metadata, diff: { added: [], updated: [], deprecated: [] } }),
            { changedBy: "regression-author" }
        );
    }

    async function newCompany(name: string) {
        const [row] = await main.db
            .insert(company)
            .values({ name: `${name} ${randomUUID().slice(0, 8)}`, numberOfEmployees: "1" })
            .returning({ id: company.id });
        const companyId = BigInt(row!.id);
        await saveProfile(companyId, "We build a software product for growing companies.");
        return companyId;
    }

    const memberOf = (companyId: bigint) =>
        makeWorkspaceContext({ companyId, authUserId: "regression-author", role: "owner" });

    /** Plays the worker: tick, claim, plan, each child, finish. */
    async function work(companyId: bigint, runId: number) {
        await scheduler.tick({ drain: false });
        const parent = `inngest-parent-${randomUUID()}`;
        await scheduler.executor.claim({ runId, claimToken: parent });
        const planned = await scheduler.executor.plan({ runId, claimToken: parent });
        if (planned.state === "delegated") {
            for (const child of planned.children) {
                const token = `inngest-child-${randomUUID()}`;
                await scheduler.executor.claimChild({ taskId: child.taskId, claimToken: token });
                await scheduler.executor.executeChild({ taskId: child.taskId, claimToken: token });
            }
            await scheduler.executor.finish({ runId, claimToken: parent });
        }
        return (await scheduler.runs.get(companyId, runId))!;
    }

    it("A2: a child its run stopped waiting for never saves over a newer run's grades", async () => {
        const companyId = await newCompany("Late child");
        const member = memberOf(companyId);

        // Run A's one batch reaches the model, which is slow to answer.
        let release!: () => void;
        const gate = new Promise<void>(resolve => {
            release = resolve;
        });
        let entered!: () => void;
        const inModel = new Promise<void>(resolve => {
            entered = resolve;
        });
        const slow = answer("Run A, from the old profile.");
        mockStructured.mockImplementationOnce(async (...args: Parameters<Structured>) => {
            entered();
            await gate;
            return slow(...args);
        });
        const viewA = await matchPrograms(member, [program.id]);
        const runA = Number(viewA.id);
        await scheduler.tick({ drain: false });
        const parentA = `inngest-parent-${randomUUID()}`;
        await scheduler.executor.claim({ runId: runA, claimToken: parentA });
        const planned = await scheduler.executor.plan({ runId: runA, claimToken: parentA });
        if (planned.state !== "delegated") throw new Error(`plan ended ${planned.state}`);
        const childToken = `inngest-child-${randomUUID()}`;
        const taskId = planned.children[0]!.taskId;
        await scheduler.executor.claimChild({ taskId, claimToken: childToken });
        const childA = scheduler.executor.executeChild({ taskId, claimToken: childToken });
        await inModel;

        // The parent's wait runs out; it finishes with what it has.
        await scheduler.executor.finish({ runId: runA, claimToken: parentA });
        expect(await loadAcceleratorRun(member, viewA.id)).toMatchObject({ status: "failed" });

        // The founder corrects the profile and scores again; run B completes.
        await saveProfile(companyId, "We build irrigation hardware for farms.");
        const newHash = hashProfile((await loadOrgProfile(companyId, { kind: "everything" }))!);
        mockStructured.mockImplementation(answer("Run B, from the new profile."));
        const viewB = await matchPrograms(member, [program.id]);
        expect((await work(companyId, Number(viewB.id))).status).toBe("succeeded");

        // Run A's model call answers now. Its run has ended: it saves nothing.
        release();
        await childA;
        const saved = (await listCompanyMatches(companyId))[program.id]!;
        expect(saved).toMatchObject({
            profileHash: newHash,
            assessment: { eligibility: { note: "Run B, from the new profile." } },
        });
        const shown = (await loadAccelerators(member)).programs.find(
            view => view.program.id === program.id
        )!;
        expect(shown.freshness.status).toBe("current");
        expect(await loadAcceleratorRun(member, viewB.id)).toMatchObject({ status: "completed" });
    });

    it("A2: the upsert keeps a row a newer run saved", async () => {
        const companyId = await newCompany("Conditional upsert");
        const assessment = (note: string) => ({
            rubricVersion: FIT_RUBRIC_VERSION,
            eligibility: { status: "unknown" as const, note },
            dimensions: Object.fromEntries(
                FIT_DIMENSION_KEYS.map(key => [
                    key,
                    {
                        score: null,
                        applicable: key !== "portfolio",
                        note: "Unknown.",
                        evidence: { sourceIds: [], companyEvidenceIds: [] },
                    },
                ])
            ),
        });
        const row = (note: string) => ({
            programId: program.id,
            programHash: "a".repeat(64),
            assessment: assessment(note) as never,
        });
        // Each run saves with its start as checkedAt; run A started before run B.
        const runAStarted = new Date(Date.now() - 60_000);
        await expect(
            saveCompanyMatches(companyId, "profile-b", [row("Run B.")], new Date())
        ).resolves.toEqual([program.id]);
        await expect(
            saveCompanyMatches(companyId, "profile-a", [row("Run A.")], runAStarted)
        ).resolves.toEqual([]);
        expect((await listCompanyMatches(companyId))[program.id]).toMatchObject({
            profileHash: "profile-b",
            assessment: { eligibility: { note: "Run B." } },
        });
    });

    it("A3: a failed attempt keeps what it saved; the step retry asks only what is missing", async () => {
        const companyId = await newCompany("Retry");
        const member = memberOf(companyId);
        const ids = ten.map(entry => entry.id).sort();
        const flaky = ids[3]!;
        // In the batch answer, one Program is graded off the anchors.
        const batch = answer("Batch.", id => (id === flaky ? 73 : 75));
        const single = answer("Single.");
        let failSingle = true;
        mockStructured.mockImplementation(async (...args: Parameters<Structured>) => {
            const programs = programsIn(args);
            if (programs.length > 1) return batch(...args);
            if (failSingle) throw new Error("unexpected fault in the retry");
            return single(...args);
        });
        const view = await matchPrograms(member, ids);
        const runId = Number(view.id);
        await scheduler.tick({ drain: false });
        const parent = `inngest-parent-${randomUUID()}`;
        await scheduler.executor.claim({ runId, claimToken: parent });
        const planned = await scheduler.executor.plan({ runId, claimToken: parent });
        if (planned.state !== "delegated") throw new Error(`plan ended ${planned.state}`);
        expect(planned.children).toHaveLength(1);
        const taskId = planned.children[0]!.taskId;
        // Inngest keeps the function's run id (the claim token) across step retries.
        const token = `inngest-child-${randomUUID()}`;
        await scheduler.executor.claimChild({ taskId, claimToken: token });
        await expect(
            scheduler.executor.executeChild({ taskId, claimToken: token, lastAttempt: false })
        ).rejects.toThrow(/unexpected fault/);
        expect(mockStructured).toHaveBeenCalledTimes(2);
        expect(Object.keys(await listCompanyMatches(companyId)).sort()).toEqual(
            ids.filter(id => id !== flaky)
        );

        failSingle = false;
        await scheduler.executor.claimChild({ taskId, claimToken: token });
        await scheduler.executor.executeChild({ taskId, claimToken: token });
        expect(mockStructured).toHaveBeenCalledTimes(3);
        expect(programsIn(mockStructured.mock.calls[2] as unknown[]).map(p => p.id)).toEqual([
            flaky,
        ]);
        await scheduler.executor.finish({ runId, claimToken: parent });
        expect(await loadAcceleratorRun(member, view.id)).toMatchObject({
            status: "completed",
            summary: { scored: 10, notAssessed: 0, unscored: 0 },
        });
    });

    it("A3: a provider error in one retry costs that Program only; the run still completes", async () => {
        const companyId = await newCompany("Rate limited");
        const member = memberOf(companyId);
        const ids = ten.map(entry => entry.id).sort();
        const limited = ids[6]!;
        const batch = answer("Batch.", id => (id === limited ? 73 : 75));
        mockStructured.mockImplementation(async (...args: Parameters<Structured>) => {
            if (programsIn(args).length > 1) return batch(...args);
            throw Object.assign(new Error("429 Rate limit reached for requests"), { status: 429 });
        });
        const view = await matchPrograms(member, ids);
        const run = await work(companyId, Number(view.id));
        expect(mockStructured).toHaveBeenCalledTimes(2);
        expect(run.status).toBe("succeeded");
        expect(await loadAcceleratorRun(member, view.id)).toMatchObject({
            status: "completed",
            summary: { scored: 9, notAssessed: 0, unscored: 1 },
        });
    });

    it("X4: a provider outage ends the run as provider_unavailable, after one call per batch", async () => {
        const companyId = await newCompany("Outage");
        const member = memberOf(companyId);
        mockStructured.mockRejectedValue(
            Object.assign(new Error("503 Service Unavailable"), { status: 503 })
        );
        const view = await matchPrograms(
            member,
            ten.map(entry => entry.id)
        );
        await work(companyId, Number(view.id));
        expect(mockStructured).toHaveBeenCalledTimes(1);
        expect(await loadAcceleratorRun(member, view.id)).toMatchObject({
            status: "failed",
            errorCode: "provider_unavailable",
        });
        expect(await listCompanyMatches(companyId)).toEqual({});
    });
});
