/**
 * Regression tests for the December 2026 durability review, findings A4 and A6:
 * a scoring run must not spend past its person's AI allowance, and a run no
 * worker picks up must not hold the company's Score for a day. The real
 * scheduler and a throwaway database; the grading model is an injected
 * `ports.structured`, so nothing leaves the machine.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { configureDatabase, createDb, type Db, type DbClient } from "@launchstack/store/client";
import { company } from "@launchstack/store/schema";
import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    type CatalogueProgram,
} from "@launchstack/pipelines/accelerators";
import { importCatalogue } from "@launchstack/pipelines/accelerators/db";
import {
    applyFactEdit,
    createEmptyMetadata,
    saveProfileLocked,
} from "@launchstack/pipelines/company-metadata";
import {
    configureChatModels,
    createChatModelsConfig,
    getChatModelsConfig,
    resetChatModelsConfig,
    runWithChatModelsScope,
} from "@launchstack/llm";
import {
    createScheduler,
    createWorkflowRegistry,
    schedulerClient,
    type Scheduler,
    type SchedulerClient,
} from "@launchstack/scheduler";
import { manualClock, recordingPublisher } from "@launchstack/scheduler/testing";

import { env } from "~/env";
import { AiAllowanceExceededError } from "~/server/ai-usage/errors";
import type { AiAllowance } from "~/server/ai-usage/quota";
import { FIT_SCORE_QUEUED_EXPIRY_MS, fitScoreWorkflow } from "~/server/accelerators/fit-workflow";
import {
    cancelAcceleratorRun,
    loadAcceleratorRun,
    loadAccelerators,
    matchPrograms,
} from "~/server/accelerators/service";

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

const describeDb = process.env.LAUNCHSTACK_TEST_DATABASE_URL ? describe : describe.skip;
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

/**
 * A grading model that answers every Program it is sent with one cited grade
 * (sector); an answer with no grade at all is not an assessment (finding A9).
 */
async function answerEveryProgram(
    _stage: unknown,
    schema: { parse(value: unknown): unknown },
    _system: string,
    user: string
) {
    const { programs, availableCompanyEvidenceIds } = JSON.parse(user) as {
        programs: { id: string; sources: { id: string }[] }[];
        availableCompanyEvidenceIds: string[];
    };
    const assessment = (sources: { id: string }[]) => ({
        eligibility: { status: "unknown", note: "Admission is not verified.", ...NO_EVIDENCE },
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

describeDb("Accelerator scoring: AI allowance and unclaimed runs", () => {
    jest.setTimeout(120_000);
    const registry = createWorkflowRegistry([fitScoreWorkflow]);
    let fixture: FounderWeeklyReviewTestDatabase;
    let connection: Db;
    let scheduler: Scheduler;
    let program: CatalogueProgram;
    let previousMode: typeof env.server.DEPLOYMENT_MODE;

    function serveWith(service: Scheduler) {
        mockScheduler = schedulerClient(service);
    }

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
        program = CatalogueProgramSchema.parse(
            JSON.parse(
                await readFile(
                    join(
                        __dirname,
                        "../../../../fixtures/accelerators/programs/abovea-startup-accelerator.json"
                    ),
                    "utf8"
                )
            )
        );
        await importCatalogue([program]);
        scheduler = createScheduler({
            db: connection.db,
            registry,
            publisher: recordingPublisher(),
        });
    });

    beforeEach(() => {
        jest.clearAllMocks();
        mockResolveMember.mockImplementation(async (userId: string, companyId: bigint) =>
            makeWorkspaceContext({ companyId, authUserId: userId, role: "owner" })
        );
        mockStructured.mockImplementation(answerEveryProgram);
        serveWith(scheduler);
    });

    afterAll(async () => {
        env.server.DEPLOYMENT_MODE = previousMode;
        resetChatModelsConfig();
        mockActiveDb = null;
        mockScheduler = null;
        await connection?.close();
        await fixture?.close();
    });

    async function newCompany(name: string) {
        const [row] = await fixture.db
            .insert(company)
            .values({ name: `${name} ${randomUUID().slice(0, 8)}`, numberOfEmployees: "1" })
            .returning({ id: company.id });
        const companyId = BigInt(row!.id);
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
        return companyId;
    }

    const memberOf = (companyId: bigint) =>
        makeWorkspaceContext({ companyId, authUserId: "regression-author", role: "owner" });

    describe("A4: the AI allowance", () => {
        it("refuses a person at their allowance at the plan step, before any batch grades", async () => {
            const companyId = await newCompany("Allowance");
            const member = memberOf(companyId);
            const refusal = new AiAllowanceExceededError({
                binding: "workspace",
                resetsAt: "2027-01-01T00:00:00.000Z",
            } as unknown as AiAllowance);
            const view = await matchPrograms(member, [program.id]);
            const runId = Number(view.id);
            await scheduler.tick({ drain: false });
            const parent = `inngest-parent-${randomUUID()}`;
            await scheduler.executor.claim({ runId, claimToken: parent });
            // schedulerRun.ts plans under schedulerAiUse(claim, true): a blocked
            // person's scope carries the refusal, which resolving a model throws.
            const planned = await runWithChatModelsScope(
                { source: "deployment", error: refusal },
                () => {
                    expect(() => getChatModelsConfig()).toThrow(refusal.message);
                    return scheduler.executor.plan({ runId, claimToken: parent });
                }
            );
            expect(planned).toMatchObject({ state: "finished", status: "failed" });
            expect(mockStructured).not.toHaveBeenCalled();
            const ended = await loadAcceleratorRun(member, view.id);
            expect(ended).toMatchObject({
                status: "failed",
                errorCode: "model_unavailable",
                progress: { done: 0 },
            });
            // The refused run frees Score at once.
            expect((await loadAccelerators(member)).activeRun).toBeNull();
        });

        it("still scores for a person within their allowance", async () => {
            const companyId = await newCompany("Within allowance");
            const member = memberOf(companyId);
            const view = await matchPrograms(member, [program.id]);
            const runId = Number(view.id);
            await scheduler.tick({ drain: false });
            const parent = `inngest-parent-${randomUUID()}`;
            await scheduler.executor.claim({ runId, claimToken: parent });
            const planned = await scheduler.executor.plan({ runId, claimToken: parent });
            expect(planned.state).toBe("delegated");
            if (planned.state === "delegated") {
                for (const child of planned.children) {
                    const token = `inngest-child-${randomUUID()}`;
                    await scheduler.executor.claimChild({
                        taskId: child.taskId,
                        claimToken: token,
                    });
                    await scheduler.executor.executeChild({
                        taskId: child.taskId,
                        claimToken: token,
                    });
                }
            }
            await scheduler.executor.finish({ runId, claimToken: parent });
            expect(mockStructured).toHaveBeenCalledTimes(1);
            expect(await loadAcceleratorRun(member, view.id)).toMatchObject({
                status: "completed",
            });
        });
    });

    describe("A6: a run no worker picks up", () => {
        function clocked() {
            const start = Date.now();
            const clock = manualClock(new Date(start));
            const service = createScheduler({
                db: connection.db,
                registry,
                publisher: recordingPublisher(),
                clock,
            });
            serveWith(service);
            const at = (ms: number) => clock.set(new Date(start + ms));
            // The worker's loops: the tick every 5 s, the reconciler every 60 s.
            const loops = async () => {
                await service.tick({ drain: false });
                await service.reconcile({ drain: false });
            };
            return { service, at, loops };
        }

        it("shows on the page for every tab, and ends as never started after the short expiry", async () => {
            const companyId = await newCompany("Never claimed");
            const member = memberOf(companyId);
            const { service, at, loops } = clocked();
            const view = await matchPrograms(member, [program.id]);
            await service.tick({ drain: false });

            at(15 * 60_000);
            await loops();
            // Another tab, device or teammate reads the live run with the page.
            const home = await loadAccelerators(member);
            expect(home.activeRun).toMatchObject({ id: view.id, status: "queued" });
            await expect(matchPrograms(member, [program.id])).rejects.toMatchObject({
                status: 409,
                code: "run_in_progress",
            });

            at(FIT_SCORE_QUEUED_EXPIRY_MS + 120_000);
            await loops();
            expect(await loadAcceleratorRun(member, view.id)).toMatchObject({
                status: "failed",
                errorCode: "never_started",
            });
            expect((await loadAccelerators(member)).activeRun).toBeNull();
            // Score works again, well inside the scheduler's day-long expiry.
            const next = await matchPrograms(member, [program.id]);
            expect(next).toMatchObject({ status: "queued" });
            expect(next.id).not.toBe(view.id);
        });

        it("a late delivery after the expiry does not start the stale run", async () => {
            const companyId = await newCompany("Late delivery");
            const member = memberOf(companyId);
            const { service, at } = clocked();
            const view = await matchPrograms(member, [program.id]);
            const runId = Number(view.id);
            await service.tick({ drain: false });
            // The reconciler has not got to it yet when the delivery finally arrives.
            at(FIT_SCORE_QUEUED_EXPIRY_MS + 60_000);
            const parent = `inngest-parent-${randomUUID()}`;
            await service.executor.claim({ runId, claimToken: parent });
            const planned = await service.executor.plan({ runId, claimToken: parent });
            expect(planned).toMatchObject({ state: "finished", status: "failed" });
            expect(mockStructured).not.toHaveBeenCalled();
            expect(await loadAcceleratorRun(member, view.id)).toMatchObject({
                status: "failed",
                errorCode: "never_started",
            });
        });

        it("can be cancelled, which frees Score at once", async () => {
            const companyId = await newCompany("Cancelled");
            const member = memberOf(companyId);
            const view = await matchPrograms(member, [program.id]);
            await scheduler.tick({ drain: false });
            const cancelled = await cancelAcceleratorRun(member, view.id);
            expect(cancelled).toMatchObject({ status: "cancelled", errorCode: "cancelled" });
            expect((await loadAccelerators(member)).activeRun).toBeNull();
            await expect(matchPrograms(member, [program.id])).resolves.toMatchObject({
                status: "queued",
            });
            // A run of another company is not found, not cancelled.
            const other = memberOf(await newCompany("Other"));
            await expect(cancelAcceleratorRun(other, view.id)).rejects.toMatchObject({
                status: 404,
            });
        });
    });
});
