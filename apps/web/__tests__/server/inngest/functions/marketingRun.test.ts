/**
 * The worker path for the post writer (MARKETING_EXECUTOR=worker): one
 * attempt per Inngest attempt, a failed attempt with attempts left is thrown
 * so Inngest retries it (from the run's checkpoints), and a run that fails
 * for good is marked failed so the screen never spins forever.
 */
type Handler = (ctx: {
    event: { data: { runId: string; companyId: string } };
    step: {
        run: (name: string, op: () => Promise<unknown>) => Promise<unknown>;
        sleepUntil: (name: string, until: Date) => Promise<void>;
    };
    attempt: number;
}) => Promise<unknown>;
type Options = {
    id: string;
    retries: number;
    onFailure: (ctx: {
        error: Error;
        event: { data: { event: { data: { runId: string } } } };
    }) => Promise<void>;
};

jest.mock("~/server/inngest/client", () => ({
    inngest: {
        createFunction: jest.fn((options: Options, _trigger: unknown, handler: Handler) => ({
            options,
            handler,
        })),
    },
}));
const mockAttempt = jest.fn();
const mockRetryAt = jest.fn();
const mockReconcile = jest.fn();
jest.mock("~/server/marketing/executor", () => ({
    MAX_ATTEMPTS: 3,
    attemptMarketingRun: (...a: unknown[]) => mockAttempt(...a),
    marketingRunRetryAt: (...a: unknown[]) => mockRetryAt(...a),
    reconcileMarketingRuns: (...a: unknown[]) => mockReconcile(...a),
    failureMessage: () => "Failed to run marketing pipeline",
}));
const mockFinish = jest.fn();
jest.mock("@launchstack/pipelines/marketing/runs", () => ({
    finishMarketingRun: (...a: unknown[]) => mockFinish(...a),
}));

import {
    MAX_HOLD_WAITS,
    marketingRunJob,
    marketingRunReconciler,
    MarketingRunRetry,
} from "~/server/inngest/functions/marketingRun";

const job = marketingRunJob as unknown as { options: Options; handler: Handler };
const event = { data: { runId: "run-1", companyId: "42" } };
const names: string[] = [];
const step = {
    run: async (name: string, op: () => Promise<unknown>) => (names.push(name), op()),
    sleepUntil: async (name: string, _until: Date) => void names.push(name),
};

beforeEach(() => {
    jest.clearAllMocks();
    names.length = 0;
});

it("runs one attempt inside a step, for the run's own workspace", async () => {
    mockAttempt.mockResolvedValue("completed");
    await expect(job.handler({ event, step, attempt: 0 })).resolves.toEqual({
        runId: "run-1",
        outcome: "completed",
    });
    expect(names).toEqual(["attempt-0"]);
    expect(mockAttempt).toHaveBeenCalledWith("run-1", 42n);
});

it("throws on a retryable failure so Inngest tries again", async () => {
    mockAttempt.mockResolvedValue("retry");
    await expect(job.handler({ event, step, attempt: 1 })).rejects.toBeInstanceOf(
        MarketingRunRetry
    );
    expect(names).toEqual(["attempt-1"]);
});

it("allows as many executions as the run allows attempts", () => {
    expect(job.options.retries).toBe(2);
});

it("marks the run failed once Inngest gives up (payload under event.data.event.data)", async () => {
    await job.options.onFailure({
        error: new Error("boom"),
        event: { data: { event: { data: { runId: "run-1" } } } },
    });
    expect(mockFinish).toHaveBeenCalledWith("run-1", {
        status: "failed",
        errorMessage: "Failed to run marketing pipeline",
    });
});

it("waits out a dead attempt's claim and tries again instead of ending skipped", async () => {
    mockAttempt.mockResolvedValueOnce("skipped").mockResolvedValueOnce("completed");
    mockRetryAt.mockResolvedValue("2026-12-11T10:01:35.000Z");
    const sleep = jest.spyOn(step, "sleepUntil");
    await expect(job.handler({ event, step, attempt: 1 })).resolves.toEqual({
        runId: "run-1",
        outcome: "completed",
    });
    expect(names).toEqual(["attempt-1", "held-1-1", "wait-1-1", "attempt-1-1"]);
    expect(sleep).toHaveBeenCalledWith("wait-1-1", new Date("2026-12-11T10:01:35.000Z"));
    expect(mockRetryAt).toHaveBeenCalledWith("run-1", 42n);
});

it("throws for a retry that follows a wait, so Inngest keeps counting attempts", async () => {
    mockAttempt.mockResolvedValueOnce("skipped").mockResolvedValueOnce("retry");
    mockRetryAt.mockResolvedValue("2026-12-11T10:01:35.000Z");
    await expect(job.handler({ event, step, attempt: 0 })).rejects.toBeInstanceOf(
        MarketingRunRetry
    );
});

it("ends skipped without waiting when the run already finished", async () => {
    mockAttempt.mockResolvedValue("skipped");
    mockRetryAt.mockResolvedValue(null);
    await expect(job.handler({ event, step, attempt: 0 })).resolves.toEqual({
        runId: "run-1",
        outcome: "skipped",
    });
    expect(names).toEqual(["attempt-0", "held-0-1"]);
});

it("stops waiting on a holder that stays live, leaving the rest to the reconciler", async () => {
    mockAttempt.mockResolvedValue("skipped");
    mockRetryAt.mockResolvedValue("2026-12-11T10:01:35.000Z");
    await expect(job.handler({ event, step, attempt: 0 })).resolves.toEqual({
        runId: "run-1",
        outcome: "skipped",
    });
    expect(mockAttempt).toHaveBeenCalledTimes(1 + MAX_HOLD_WAITS);
});

it("reconciles abandoned runs on a cron, one tick at a time", async () => {
    const reconciler = marketingRunReconciler as unknown as {
        options: { id: string; concurrency: unknown };
        handler: (ctx: { step: typeof step }) => Promise<unknown>;
    };
    expect(reconciler.options.id).toBe("marketing-run-reconciler");
    expect(reconciler.options.concurrency).toEqual([{ limit: 1 }]);
    mockReconcile.mockResolvedValue({ resent: 1, failed: 0 });
    await expect(reconciler.handler({ step })).resolves.toEqual({ resent: 1, failed: 0 });
    expect(names).toEqual(["reconcile"]);
});
