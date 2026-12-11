/**
 * The discovery run on the worker researches its shortlist four candidates
 * at a time (parallel steps), so a run of 100 takes about a quarter as long
 * as one by one. Each candidate keeps its own step id (`enrich-<index>`), so
 * a retried run replays what it finished, and the summary gets the results
 * in shortlist order whichever finished first. The pipeline is a seam here.
 */
type Step = { run: (name: string, op: () => Promise<unknown>) => Promise<unknown> };
type Handler = (ctx: { event: { data: Record<string, unknown> }; step: Step }) => Promise<unknown>;
type Options = { id: string; concurrency: Array<{ key?: string; limit: number }> };

jest.mock("~/server/inngest/client", () => ({
    inngest: {
        createFunction: jest.fn((options: Options, trigger: unknown, handler: Handler) => ({
            options,
            trigger,
            handler,
        })),
    },
}));

const mockEnrich = jest.fn();
const mockFinalize = jest.fn();
jest.mock("@launchstack/pipelines/distribution", () => ({
    DistributionRunEventDataSchema: {
        parse: (data: unknown) => data,
        safeParse: (data: unknown) => ({ success: true, data }),
    },
    createDbPlacePoolStore: jest.fn(() => ({})),
    createDefaultPorts: jest.fn(() => ({})),
    createKeylessPorts: jest.fn(() => ({})),
    enrichCandidate: (...args: unknown[]) => mockEnrich(...args),
    failRun: jest.fn(),
    fillPicturesAfterRun: jest.fn(async () => undefined),
    finalizeRun: (...args: unknown[]) => mockFinalize(...args),
    prepareRun: jest.fn(async () => ({
        candidateRelationshipIds: Array.from({ length: 10 }, (_, i) => `rel-${i}`),
        profile: { offering: "x" },
    })),
}));
jest.mock("~/lib/storage", () => ({ uploadFile: jest.fn() }));
jest.mock("~/lib/credits", () => ({ debitTokens: jest.fn() }));
jest.mock("~/server/prospects/keyless-run", () => ({ canPublishToSources: () => false }));
jest.mock("~/server/prospects/matching", () => ({
    prospectEmbedder: jest.fn(async () => null),
    prospectFitJudge: jest.fn(async () => null),
}));
jest.mock("~/server/services/document-upload", () => ({ processDocumentUpload: jest.fn() }));
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: jest.fn((_companyId: unknown, _use: unknown, work: () => unknown) =>
        work()
    ),
}));

import { distributionRunJob } from "~/server/inngest/functions/distributionRun";

const job = distributionRunJob as unknown as { options: Options; handler: Handler };

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** Inngest's step tool as far as the job uses it: each step runs once, and is watched. */
function watchedStep() {
    const started: string[] = [];
    let running = 0;
    let most = 0;
    const step: Step = {
        run: async (name, op) => {
            started.push(name);
            running += 1;
            most = Math.max(most, running);
            try {
                return await op();
            } finally {
                running -= 1;
            }
        },
    };
    return { step, started, most: () => most };
}

beforeEach(() => {
    jest.clearAllMocks();
    // Later candidates finish first, so order comes from the job, not the clock.
    mockEnrich.mockImplementation(
        async (_ctx: unknown, _ports: unknown, input: { relationshipId: string }) => {
            const index = Number(input.relationshipId.split("-")[1]);
            for (let i = 0; i < 10 - index; i++) await tick();
            return { relationshipId: input.relationshipId, enriched: true };
        }
    );
    mockFinalize.mockResolvedValue({ enriched: 10, shortlisted: 10 });
});

it("researches five candidates at a time, keeping each step's id and the shortlist's order", async () => {
    const { step, started, most } = watchedStep();
    const result = await job.handler({
        event: {
            data: {
                runId: "run-1",
                programId: "prog-1",
                companyId: "1",
                userId: "u1",
                requestUrl: "http://localhost/api/prospects/runs",
                mode: "live",
            },
        },
        step,
    });

    expect(started).toEqual([
        "start",
        "prepare",
        ...Array.from({ length: 10 }, (_, i) => `enrich-${i}`),
        "pictures",
        "finalize",
    ]);
    // Steps ran five at a time (the prepare step is alone).
    expect(most()).toBe(5);
    const results = mockFinalize.mock.calls[0]![2] as Array<{ relationshipId: string }>;
    expect(results.map(r => r.relationshipId)).toEqual(
        Array.from({ length: 10 }, (_, i) => `rel-${i}`)
    );
    expect(result).toEqual({ status: "completed", enriched: 10, shortlisted: 10 });
});

it("lets a workspace's batch run at once under Inngest's step concurrency", () => {
    const perWorkspace = job.options.concurrency.find(c => c.key === "event.data.companyId");
    expect(perWorkspace?.limit).toBeGreaterThanOrEqual(5);
});
