/**
 * The scheduler's two Inngest functions (ADR-017): the parent claims, plans,
 * invokes every child in parallel, then finishes from the stored outcomes;
 * the child claims and executes. Each step that can call a model runs in the
 * workspace's model scope, counted against the job's creator.
 */
type Outcome = Record<string, unknown>;
type Step = {
    run: (name: string, op: () => Promise<unknown>) => Promise<unknown>;
    invoke: (
        name: string,
        options: { function: unknown; data: Outcome; timeout: number }
    ) => Promise<Outcome>;
};
type Handler = (ctx: {
    event: { data: Record<string, unknown> };
    step: Step;
    runId: string;
}) => Promise<Outcome>;
type FailureHandler = (ctx: {
    error: Error;
    event: { data: { run_id: string; event: { data: Record<string, unknown> } } };
}) => Promise<void>;

jest.mock("~/server/inngest/client", () => ({
    inngest: {
        createFunction: jest.fn((options: unknown, trigger: unknown, handler: Handler) => ({
            options,
            trigger,
            handler,
        })),
    },
}));
// Named mock*: jest hoists jest.mock above this declaration and only lets its
// factory reach variables with that prefix.
const mockExecutor = {
    claim: jest.fn(),
    plan: jest.fn(),
    finish: jest.fn(),
    claimChild: jest.fn(),
    executeChild: jest.fn(),
    failRun: jest.fn(),
    failChild: jest.fn(),
};
jest.mock("~/server/scheduler/runtime", () => ({
    getSchedulerRuntime: jest.fn(() => ({ executor: mockExecutor })),
}));
const executor = mockExecutor;
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: jest.fn((_companyId: unknown, _use: unknown, fn: () => unknown) =>
        fn()
    ),
}));

import { schedulerChildTaskJob, schedulerRunJob } from "~/server/inngest/functions/schedulerRun";

interface Registered {
    options: {
        id: string;
        retries: number;
        concurrency: unknown;
        cancelOn: unknown;
        onFailure: FailureHandler;
    };
    trigger: { event: string };
    handler: Handler;
}
const parent = schedulerRunJob as unknown as Registered;
const child = schedulerChildTaskJob as unknown as Registered;
const { withWorkspaceChatModels } = jest.requireMock<{ withWorkspaceChatModels: jest.Mock }>(
    "~/server/workspace-models/scope"
);

const CLAIMED = {
    state: "claimed",
    runId: 41,
    companyId: "7",
    subapp: "vantage",
    workflow: "weekly-agenda",
    usageFeature: "vantage",
    createdBy: "user_test_founder",
    traceId: "trace-test-0041",
};

function recordingStep(
    invoke: Step["invoke"] = async () => ({ status: "succeeded" })
): Step & { names: string[]; invokes: Array<{ name: string; data: Outcome; timeout: number }> } {
    const names: string[] = [];
    const invokes: Array<{ name: string; data: Outcome; timeout: number }> = [];
    return {
        names,
        invokes,
        run: async (name, op) => (names.push(name), op()),
        invoke: async (name, options) => {
            names.push(name);
            invokes.push({ name, data: options.data, timeout: options.timeout });
            return invoke(name, options);
        },
    };
}

const runEvent = { data: { runId: 41, companyId: "7", generation: 0 } };

beforeEach(() => {
    jest.clearAllMocks();
});

describe("scheduler-run", () => {
    it("listens for run events, per-workspace limited, and stops on a cancel for its run", () => {
        expect(parent.options.id).toBe("scheduler-run");
        // Two retries a step: enough to ride out a deploy, few enough that a
        // fault which keeps happening does not keep paying for model calls.
        expect(parent.options.retries).toBe(2);
        expect(parent.trigger.event).toBe("scheduler/run.requested");
        expect(parent.options.concurrency).toEqual([
            { key: "event.data.companyId", limit: 4 },
            { limit: 16 },
        ]);
        expect(parent.options.cancelOn).toEqual([
            { event: "scheduler/run.cancelled", match: "data.runId" },
        ]);
    });

    it("stops at the claim when another delivery already has the run", async () => {
        executor.claim.mockResolvedValue({
            state: "skipped",
            runId: 41,
            reason: "already_claimed",
        });
        const step = recordingStep();
        const result = await parent.handler({ event: runEvent, step, runId: "inngest-run-test-b" });
        expect(result).toEqual({ runId: 41, state: "skipped", reason: "already_claimed" });
        expect(step.names).toEqual(["claim"]);
        expect(executor.claim).toHaveBeenCalledWith({
            runId: 41,
            claimToken: "inngest-run-test-b",
        });
        expect(executor.plan).not.toHaveBeenCalled();
    });

    it("finishes after the plan step when the agent produced the result itself", async () => {
        executor.claim.mockResolvedValue(CLAIMED);
        executor.plan.mockResolvedValue({ state: "finished", runId: 41, status: "succeeded" });
        const step = recordingStep();
        const result = await parent.handler({ event: runEvent, step, runId: "inngest-run-test-a" });
        expect(step.names).toEqual(["claim", "plan"]);
        expect(result).toEqual({ state: "finished", runId: 41, status: "succeeded" });
        expect(executor.finish).not.toHaveBeenCalled();
        // The first phase refuses to start for a creator at their AI allowance.
        expect(withWorkspaceChatModels).toHaveBeenCalledTimes(1);
        expect(withWorkspaceChatModels).toHaveBeenCalledWith(
            7n,
            { feature: "vantage", userId: "user_test_founder", enforce: true },
            expect.any(Function)
        );
    });

    it("invokes every child at once with the child's wait as the timeout, then finishes", async () => {
        executor.claim.mockResolvedValue(CLAIMED);
        executor.plan.mockResolvedValue({
            state: "delegated",
            runId: 41,
            children: [
                { taskId: 501, childKey: "pricing", waitMs: 600_000 },
                { taskId: 502, childKey: "pipeline", waitMs: 90_000 },
                { taskId: 503, childKey: "risks", waitMs: 600_000 },
            ],
        });
        executor.finish.mockResolvedValue({ state: "finished", runId: 41, status: "succeeded" });

        // All three invokes must be outstanding before any of them resolves.
        let started = 0;
        let release!: () => void;
        const allStarted = new Promise<void>(resolve => (release = resolve));
        const step = recordingStep(async () => {
            started += 1;
            if (started === 3) release();
            await allStarted;
            return { status: "succeeded" };
        });

        const result = await parent.handler({ event: runEvent, step, runId: "inngest-run-test-a" });
        expect(step.names).toEqual([
            "claim",
            "plan",
            "child-pricing",
            "child-pipeline",
            "child-risks",
            "finish",
        ]);
        expect(step.invokes).toEqual([
            {
                name: "child-pricing",
                data: { taskId: 501, runId: 41, companyId: "7" },
                timeout: 600_000,
            },
            {
                name: "child-pipeline",
                data: { taskId: 502, runId: 41, companyId: "7" },
                timeout: 90_000,
            },
            {
                name: "child-risks",
                data: { taskId: 503, runId: 41, companyId: "7" },
                timeout: 600_000,
            },
        ]);
        expect(result).toEqual({
            state: "finished",
            runId: 41,
            status: "succeeded",
            children: [
                { childKey: "pricing", status: "succeeded" },
                { childKey: "pipeline", status: "succeeded" },
                { childKey: "risks", status: "succeeded" },
            ],
        });
        expect(executor.finish).toHaveBeenCalledWith({
            runId: 41,
            claimToken: "inngest-run-test-a",
        });
        // The last phase is counted but never refused midway.
        expect(withWorkspaceChatModels).toHaveBeenLastCalledWith(
            7n,
            { feature: "vantage", userId: "user_test_founder", enforce: false },
            expect.any(Function)
        );
    });

    it("still finishes when a child's invoke fails or times out", async () => {
        executor.claim.mockResolvedValue(CLAIMED);
        executor.plan.mockResolvedValue({
            state: "delegated",
            runId: 41,
            children: [
                { taskId: 501, childKey: "ok", waitMs: 1000 },
                { taskId: 502, childKey: "slow", waitMs: 1000 },
                { taskId: 503, childKey: "broken", waitMs: 1000 },
            ],
        });
        executor.finish.mockResolvedValue({ state: "finished", runId: 41, status: "partial" });
        const step = recordingStep(async name => {
            if (name === "child-slow") throw new Error("Timed out waiting for invoked function");
            if (name === "child-broken") throw new Error("Invoked function failed");
            return { status: "succeeded" };
        });
        const result = await parent.handler({ event: runEvent, step, runId: "inngest-run-test-a" });
        expect(result).toEqual({
            state: "finished",
            runId: 41,
            status: "partial",
            children: [
                { childKey: "ok", status: "succeeded" },
                { childKey: "slow", status: "unavailable" },
                { childKey: "broken", status: "unavailable" },
            ],
        });
        expect(executor.finish).toHaveBeenCalledTimes(1);
    });

    it("counts a workflow with no usage feature of its own as scheduled jobs", async () => {
        executor.claim.mockResolvedValue({ ...CLAIMED, usageFeature: null, createdBy: null });
        executor.plan.mockResolvedValue({ state: "finished", runId: 41, status: "succeeded" });
        await parent.handler({
            event: runEvent,
            step: recordingStep(),
            runId: "inngest-run-test-a",
        });
        expect(withWorkspaceChatModels).toHaveBeenCalledWith(
            7n,
            { feature: "scheduledJobs", userId: null, enforce: true },
            expect.any(Function)
        );
    });

    it("records the failure for the run that failed, when Inngest gives up", async () => {
        await parent.options.onFailure({
            error: new Error("the model endpoint kept returning 503"),
            event: { data: { run_id: "inngest-run-test-a", event: runEvent } },
        });
        expect(executor.failRun).toHaveBeenCalledWith({
            runId: 41,
            claimToken: "inngest-run-test-a",
            error: "the model endpoint kept returning 503",
        });
    });

    it("never throws from the failure handler", async () => {
        executor.failRun.mockRejectedValueOnce(new Error("database is down"));
        const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
        await expect(
            parent.options.onFailure({
                error: new Error("boom"),
                event: { data: { run_id: "inngest-run-test-a", event: runEvent } },
            })
        ).resolves.toBeUndefined();
        spy.mockRestore();
    });
});

describe("scheduler-child-task", () => {
    const childEvent = { data: { taskId: 501, runId: 41, companyId: "7" } };

    it("is its own function with its own limits, cancelled with its run", () => {
        expect(child.options.id).toBe("scheduler-child-task");
        expect(child.options.retries).toBe(2);
        expect(child.trigger.event).toBe("scheduler/child-task.requested");
        expect(child.options.concurrency).toEqual([
            { key: "event.data.companyId", limit: 6 },
            { limit: 24 },
        ]);
        expect(child.options.cancelOn).toEqual([
            { event: "scheduler/run.cancelled", match: "data.runId" },
        ]);
    });

    it("claims, then executes in the workspace's model scope, and returns the child's outcome", async () => {
        executor.claimChild.mockResolvedValue({
            state: "claimed",
            taskId: 501,
            runId: 41,
            companyId: "7",
            childKey: "pricing",
            usageFeature: "vantage",
            createdBy: "user_test_founder",
        });
        executor.executeChild.mockResolvedValue({
            taskId: 501,
            childKey: "pricing",
            status: "succeeded",
            late: false,
        });
        const step = recordingStep();
        const result = await child.handler({
            event: childEvent,
            step,
            runId: "inngest-run-test-c",
        });
        expect(step.names).toEqual(["claim", "execute"]);
        expect(executor.claimChild).toHaveBeenCalledWith({
            taskId: 501,
            claimToken: "inngest-run-test-c",
        });
        expect(executor.executeChild).toHaveBeenCalledWith({
            taskId: 501,
            claimToken: "inngest-run-test-c",
        });
        expect(withWorkspaceChatModels).toHaveBeenCalledWith(
            7n,
            { feature: "vantage", userId: "user_test_founder", enforce: false },
            expect.any(Function)
        );
        expect(result).toEqual({
            taskId: 501,
            childKey: "pricing",
            status: "succeeded",
            late: false,
        });
    });

    it("does not execute a child it could not claim, and reports how the child stands", async () => {
        executor.claimChild.mockResolvedValue({
            state: "skipped",
            taskId: 501,
            reason: "abandoned",
            status: "timed_out",
        });
        const step = recordingStep();
        const result = await child.handler({
            event: childEvent,
            step,
            runId: "inngest-run-test-c",
        });
        expect(step.names).toEqual(["claim"]);
        expect(executor.executeChild).not.toHaveBeenCalled();
        expect(result).toEqual({ taskId: 501, childKey: null, status: "timed_out", late: false });
    });

    it("records the child's failure when Inngest gives up on it", async () => {
        await child.options.onFailure({
            error: new Error("out of retries"),
            event: { data: { run_id: "inngest-run-test-c", event: childEvent } },
        });
        expect(executor.failChild).toHaveBeenCalledWith({
            taskId: 501,
            claimToken: "inngest-run-test-c",
            error: "out of retries",
        });
    });
});
