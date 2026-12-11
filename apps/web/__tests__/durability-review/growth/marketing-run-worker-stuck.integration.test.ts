/**
 * Growth review — the post writer on the worker (MARKETING_EXECUTOR=worker)
 * (G3, and G2 for the post writer). Regression tests: each case asserted the
 * bug when the review found it and now asserts the fix.
 *
 * The real `marketingRunJob` handler, `attemptMarketingRun`, the reconciler,
 * the run store and the POST route against the reviewer's database. Inngest
 * is faked at the client: `createFunction` hands back the handler, `send` is
 * a jest.fn. The pipeline itself is a stub that succeeds.
 */
jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));
let mockDb: unknown = null;
jest.mock("~/server/db", () => ({
    get db() {
        return mockDb;
    },
}));
const mockAfter: Array<() => Promise<void>> = [];
jest.mock("next/server", () => {
    const actual = jest.requireActual<typeof NextServer>("next/server");
    return { ...actual, after: (fn: () => Promise<void>) => void mockAfter.push(fn) };
});
const mockSend = jest.fn();
jest.mock("~/server/inngest/client", () => ({
    inngest: {
        createFunction: (options: unknown, _trigger: unknown, handler: unknown) => ({
            options,
            handler,
        }),
        send: (...args: unknown[]) => mockSend(...args),
    },
}));
jest.mock("@launchstack/pipelines/marketing", () => ({
    ...jest.requireActual<object>("@launchstack/pipelines/marketing"),
    runMarketingPipeline: async () => ({ platform: "linkedin", message: "Light roast." }),
}));
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: (_c: unknown, _u: unknown, fn: () => unknown) => fn(),
}));
const mockCtx = { companyId: 0n };
jest.mock("~/server/beta-apps", () => ({
    requireBetaAppContext: async () => ({
        success: true,
        data: { companyId: mockCtx.companyId, authUserId: "writer-1" },
    }),
}));
jest.mock("~/server/ai-usage/refusal", () => ({
    ...jest.requireActual<object>("~/server/ai-usage/refusal"),
    refuseAtAiAllowance: async () => null,
}));

import type * as NextServer from "next/server";
import { eq, sql } from "drizzle-orm";
import { marketingRuns } from "@launchstack/pipelines/schema";
import {
    claimMarketingRun,
    createMarketingRun,
    getMarketingRun,
    listActiveMarketingRuns,
} from "@launchstack/pipelines/marketing/runs";

import { POST as POST_RUN } from "~/app/api/marketing-pipeline/runs/route";
import { marketingRunJob } from "~/server/inngest/functions/marketingRun";
import {
    MAX_ATTEMPTS,
    RECONCILE_AFTER_MS,
    STALE_MS,
    reconcileMarketingRuns,
} from "~/server/marketing/executor";

import { describeReviewDb, newCompany, openReviewDb, type ReviewDb } from "./reviewDb";

type Handler = (ctx: {
    event: { data: { runId: string; companyId: string } };
    step: {
        run: (id: string, fn: () => Promise<unknown>) => Promise<unknown>;
        sleepUntil: (id: string, until: Date) => Promise<void>;
    };
    attempt: number;
}) => Promise<{ runId: string; outcome: string }>;
const job = marketingRunJob as unknown as { options: { retries: number }; handler: Handler };

const input = { platform: "linkedin" as const, prompt: "Announce the new roast" };

describeReviewDb("Growth review: post writer on the worker", () => {
    jest.setTimeout(60_000);
    let h: ReviewDb;
    let companyId: bigint;
    const prevExecutor = process.env.MARKETING_EXECUTOR;

    beforeAll(async () => {
        h = openReviewDb();
        mockDb = h.db;
        companyId = await newCompany(h.db, "Post writer worker");
        mockCtx.companyId = companyId;
        process.env.MARKETING_EXECUTOR = "worker";
    });
    afterAll(async () => {
        if (prevExecutor === undefined) delete process.env.MARKETING_EXECUTOR;
        else process.env.MARKETING_EXECUTOR = prevExecutor;
        await h?.close();
    });
    beforeEach(() => {
        mockAfter.length = 0;
        mockSend.mockReset();
    });

    /** Move a run's heartbeat back, as if `ms` had passed since it was last seen. */
    const age = (runId: string, ms: number) => {
        const back = sql`make_interval(secs => ${ms / 1000})`;
        return h.db
            .update(marketingRuns)
            .set({
                heartbeatAt: sql`${marketingRuns.heartbeatAt} - ${back}`,
                createdAt: sql`${marketingRuns.createdAt} - ${back}`,
            })
            .where(eq(marketingRuns.id, runId));
    };

    it("G3a: the retry of an attempt whose worker died waits out the stale claim and finishes the run", async () => {
        const run = await createMarketingRun({ companyId, userId: "writer-1", input });
        const event = { data: { runId: run.id, companyId: companyId.toString() } };

        // Attempt 0: the step claims the run (attemptMarketingRun's first
        // statement) and the worker is then replaced mid-pipeline.
        const t0 = new Date();
        expect(
            await claimMarketingRun(run.id, companyId, t0, new Date(t0.getTime() - STALE_MS))
        ).not.toBeNull();

        // Inngest retries the step a few seconds later (well inside STALE_MS).
        // Its sleep is simulated by ageing the dead claim to the wake-up time.
        const ran: string[] = [];
        const step = {
            run: async (id: string, fn: () => Promise<unknown>) => {
                ran.push(id);
                return fn();
            },
            sleepUntil: async (id: string, until: Date) => {
                ran.push(id);
                expect(until.getTime()).toBeGreaterThanOrEqual(t0.getTime() + STALE_MS);
                await age(run.id, until.getTime() - Date.now());
            },
        };
        const out = await job.handler({ event, step, attempt: 1 });
        expect(ran).toEqual(["attempt-1", "held-1-1", "wait-1-1", "attempt-1-1"]);
        expect(out).toEqual({ runId: run.id, outcome: "completed" });

        const stored = (await getMarketingRun(run.id, companyId))!;
        expect(stored.status).toBe("completed");
        expect(stored.attempts).toBe(2);
        const active = await listActiveMarketingRuns(companyId, "writer-1");
        expect(active.map(r => r.id)).not.toContain(run.id);
    });

    it("G3c: the reconciler re-sends an abandoned run with attempts left and fails one without", async () => {
        const resumable = await createMarketingRun({ companyId, userId: "writer-1", input });
        const spent = await createMarketingRun({ companyId, userId: "writer-1", input });
        const live = await createMarketingRun({ companyId, userId: "writer-1", input });
        const now = new Date();
        const stale = new Date(now.getTime() - STALE_MS);
        await claimMarketingRun(resumable.id, companyId, now, stale);
        for (let i = 0; i < MAX_ATTEMPTS; i++) {
            await claimMarketingRun(spent.id, companyId, now, new Date(now.getTime() + 1));
        }
        await claimMarketingRun(live.id, companyId, now, stale);
        // Both dead executors went quiet an hour ago; the live one beat just now.
        await age(resumable.id, 3_600_000);
        await age(spent.id, 3_600_000);

        const send = jest.fn(async () => undefined);
        const worker = { MARKETING_EXECUTOR: "worker" };
        await reconcileMarketingRuns({ now: () => new Date(), send }, worker);

        const sentFor = (
            send.mock.calls as unknown as Array<[{ id: string; data: { runId: string } }]>
        ).map(([e]) => e);
        expect(sentFor.filter(e => e.data.runId === resumable.id)).toEqual([
            expect.objectContaining({
                id: `marketing-run-reconcile-${resumable.id}-1`,
                name: "marketing/run.requested",
                data: { runId: resumable.id, companyId: companyId.toString() },
            }),
        ]);
        expect(sentFor.some(e => e.data.runId === spent.id || e.data.runId === live.id)).toBe(
            false
        );
        const spentRow = (await getMarketingRun(spent.id, companyId))!;
        expect(spentRow.status).toBe("failed");
        expect(spentRow.errorMessage).toBeTruthy();
        expect((await getMarketingRun(live.id, companyId))!.status).toBe("running");
        expect(RECONCILE_AFTER_MS).toBeGreaterThan(STALE_MS);

        // The re-sent event runs the abandoned run to the end, from its checkpoints.
        const step = {
            run: async (_id: string, fn: () => Promise<unknown>) => fn(),
            sleepUntil: async () => undefined,
        };
        const out = await job.handler({
            event: { data: { runId: resumable.id, companyId: companyId.toString() } },
            step,
            attempt: 0,
        });
        expect(out.outcome).toBe("completed");

        // Inline deployments leave it to the poll.
        send.mockClear();
        await reconcileMarketingRuns({ now: () => new Date(), send }, {});
        expect(send).not.toHaveBeenCalled();
    });

    it("G3b/G2: POST answers 500 when the worker event cannot be sent, and fails the run it queued", async () => {
        mockSend.mockRejectedValueOnce(new Error("connect ECONNREFUSED inngest:8288"));
        const before = (await listActiveMarketingRuns(companyId, "writer-1")).length;
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const res = await POST_RUN(
            new Request("http://localhost/api/marketing-pipeline/runs", {
                method: "POST",
                body: JSON.stringify(input),
                headers: { "content-type": "application/json" },
            })
        );
        errors.mockRestore();
        expect(res.status).toBe(500);
        expect(mockSend).toHaveBeenCalledTimes(1);
        const sent = mockSend.mock.calls[0]![0] as { data: { runId: string } };

        // No orphan: nothing new is listed as active, and the row says it failed.
        const active = await listActiveMarketingRuns(companyId, "writer-1");
        expect(active).toHaveLength(before);
        const row = (await getMarketingRun(sent.data.runId, companyId))!;
        expect(row.status).toBe("failed");
        expect(row.completedAt).not.toBeNull();
    });
});
