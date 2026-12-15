/**
 * The reconciler against a real Postgres: a run nothing picked up is sent
 * again and eventually expires; a run whose worker died is timed out.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drainDispatches } from "../src/dispatch";
import { createJob, getJob } from "../src/jobs";
import { queuedExpiriesOf, reconcileRuns } from "../src/reconcile";
import { claimChildTask, claimRun, getRun, recordChildOutcome, saveChildPlan } from "../src/runs";
import { recordingPublisher } from "../src/testing";
import { runSchedulerTick } from "../src/tick";

import {
    TEST_DATABASE_URL,
    dispatchesOfRun,
    ofCompany,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

const MINUTE = 60_000;

describe.skipIf(!TEST_DATABASE_URL)("reconciler (integration)", () => {
    let ctx: TestContext;
    let slot = Date.parse("2027-01-01T00:00:00.000Z");

    beforeAll(async () => {
        ctx = await openTestContext("reconcile", {
            config: {
                redispatchAfterMs: 10 * MINUTE,
                maxRedispatches: 2,
                queuedExpiryMs: 60 * MINUTE,
                finishAllowanceMs: 5 * MINUTE,
            },
        });
    });
    afterAll(async () => {
        await ctx?.close();
    });

    async function queuedRun(
        recurring = false,
        options: { sameInstant?: boolean } = {}
    ): Promise<{ jobId: number; runId: number }> {
        // Tests are a week apart, so one test's clock never reaches another's
        // thresholds; `sameInstant` adds a second run at the current time.
        if (!options.sameInstant) {
            slot += 7 * 86_400_000;
            ctx.clock.set(new Date(slot));
        }
        const job = await createJob(ctx.deps, {
            companyId: ctx.companyId,
            subapp: "scheduler",
            workflow: "smoke",
            name: "Reconcile test",
            runTimeoutSeconds: 600,
            schedule: recurring
                ? { kind: "interval", everySeconds: 30 * 86_400, startAt: new Date(slot) }
                : { kind: "once", at: new Date(slot) },
        });
        for (let i = 0; i < 20; i++) {
            const result = await runSchedulerTick(ctx.deps);
            if (result.due < ctx.deps.config.tickBatchSize) break;
        }
        const [run] = await runsOfJob(ctx, job.id);
        return { jobId: job.id, runId: run!.id };
    }

    it("expires a workflow's runs at its own shorter queued expiry, and only that workflow's", async () => {
        const { runId } = await queuedRun();
        const shorter = [{ subapp: "scheduler", workflow: "smoke", ms: 20 * MINUTE }];
        ctx.clock.advance(15 * MINUTE);
        await reconcileRuns(ctx.deps, undefined, shorter);
        expect((await getRun(ctx.deps, ctx.companyId, runId))!.status).toBe("queued");
        ctx.clock.advance(10 * MINUTE);
        // Another workflow's shorter expiry does not touch this run.
        await reconcileRuns(ctx.deps, undefined, [{ ...shorter[0]!, workflow: "other" }]);
        expect((await getRun(ctx.deps, ctx.companyId, runId))!.status).toBe("queued");
        await reconcileRuns(ctx.deps, undefined, shorter);
        expect(await getRun(ctx.deps, ctx.companyId, runId)).toMatchObject({
            status: "failed",
            errorCode: "never_started",
        });
    });

    it("takes the shorter expiries from the workflows that declare one", () => {
        expect(
            queuedExpiriesOf(
                [
                    { subapp: "a", name: "short", queuedExpiryMs: 10 * MINUTE },
                    { subapp: "a", name: "long", queuedExpiryMs: 120 * MINUTE },
                    { subapp: "a", name: "none" },
                ],
                60 * MINUTE
            )
        ).toEqual([{ subapp: "a", workflow: "short", ms: 10 * MINUTE }]);
    });

    it("sends a run again under a new event id when nothing picked it up", async () => {
        const { runId } = await queuedRun();
        const publisher = recordingPublisher();
        await drainDispatches(ctx.deps, publisher);
        const [first] = await dispatchesOfRun(ctx, runId);
        expect(first).toMatchObject({ generation: 0, status: "sent" });

        // Sent a moment ago: leave it.
        ctx.clock.advance(9 * MINUTE);
        await reconcileRuns(ctx.deps);
        expect(await dispatchesOfRun(ctx, runId)).toHaveLength(1);

        // Still queued ten minutes after the send: Inngest never ran it.
        ctx.clock.advance(2 * MINUTE);
        const result = await reconcileRuns(ctx.deps);
        expect(result.redispatched).toBeGreaterThanOrEqual(1);
        const rows = await dispatchesOfRun(ctx, runId);
        expect(rows.map(row => [row.generation, row.status])).toEqual([
            [0, "sent"],
            [1, "pending"],
        ]);
        // A new id: Inngest ignores an id it has already seen.
        expect(rows[1]!.event_id).not.toBe(rows[0]!.event_id);
        expect(rows[1]!.event_id).toContain(`scheduler.run.${runId}.1.`);

        // While that one is pending, no further one is added.
        ctx.clock.advance(30 * MINUTE);
        await reconcileRuns(ctx.deps);
        expect(await dispatchesOfRun(ctx, runId)).toHaveLength(2);

        await drainDispatches(ctx.deps, publisher);
        expect(ofCompany(ctx, publisher.published).map(message => message.generation)).toEqual([
            0, 1,
        ]);
    });

    it("stops re-dispatching at the cap, then fails the run as never started", async () => {
        const { jobId, runId } = await queuedRun();
        const publisher = recordingPublisher();
        for (let round = 0; round < 6; round++) {
            await drainDispatches(ctx.deps, publisher);
            ctx.clock.advance(11 * MINUTE);
            await reconcileRuns(ctx.deps);
        }
        // Three dispatches in all: the first and two re-dispatches (the cap).
        const run = await getRun(ctx.deps, ctx.companyId, runId);
        expect((await dispatchesOfRun(ctx, runId)).map(row => row.generation)).toEqual([0, 1, 2]);
        // 66 minutes have passed and the expiry is 60: it failed, and says why.
        expect(run).toMatchObject({ status: "failed", errorCode: "never_started" });
        // A terminal outcome completes the one-time job.
        expect((await getJob(ctx.deps, ctx.companyId, jobId))!.status).toBe("completed");
        expect(ctx.events.some(event => event.type === "reconcile" && event.expired > 0)).toBe(
            true
        );
    });

    it("a late first delivery cannot run a re-dispatched run twice", async () => {
        const { runId } = await queuedRun();
        await drainDispatches(ctx.deps, recordingPublisher());
        ctx.clock.advance(11 * MINUTE);
        await reconcileRuns(ctx.deps);
        await drainDispatches(ctx.deps, recordingPublisher());

        // Both events arrive after all: two Inngest runs, one claim.
        const first = await claimRun(ctx.deps, { runId, claimToken: "inngest-run-test-gen0" });
        const second = await claimRun(ctx.deps, { runId, claimToken: "inngest-run-test-gen1" });
        expect(first.claimed).toBe(true);
        expect(second).toMatchObject({ claimed: false, reason: "already_claimed" });
    });

    it("times out a claimed run whose worker died, and its children with it", async () => {
        const { runId } = await queuedRun(true);
        const owner = "inngest-run-test-dead-worker";
        await claimRun(ctx.deps, { runId, claimToken: owner });
        const saved = await saveChildPlan(ctx.deps, {
            runId,
            claimToken: owner,
            children: [
                { childKey: "a", title: "A", instructions: "a", timeoutSeconds: 600 },
                { childKey: "b", title: "B", instructions: "b", timeoutSeconds: 600 },
            ],
        });
        if (!saved.saved) throw new Error("plan not saved");
        const childWorker = "inngest-run-test-child-a";
        await claimChildTask(ctx.deps, { taskId: saved.children[0]!.id, claimToken: childWorker });

        // Past the 10-minute deadline but inside the finish allowance: left alone.
        ctx.clock.advance(12 * MINUTE);
        await reconcileRuns(ctx.deps);
        expect((await getRun(ctx.deps, ctx.companyId, runId))!.status).toBe("waiting_for_children");

        // Past deadline + allowance: nobody is going to finish it.
        ctx.clock.advance(4 * MINUTE);
        const result = await reconcileRuns(ctx.deps);
        expect(result.timedOut).toBeGreaterThanOrEqual(1);
        const run = await getRun(ctx.deps, ctx.companyId, runId);
        expect(run).toMatchObject({ status: "timed_out", errorCode: "deadline_exceeded" });
        expect(run!.children.map(child => child.status)).toEqual(["timed_out", "timed_out"]);

        // The child that was still working can record what it did, late.
        const late = await recordChildOutcome(ctx.deps, {
            taskId: saved.children[0]!.id,
            claimToken: childWorker,
            outcome: { status: "succeeded", result: "finished anyway" },
        });
        expect(late).toMatchObject({ recorded: true, late: true });
        // The run stays as the reconciler left it.
        expect((await getRun(ctx.deps, ctx.companyId, runId))!.status).toBe("timed_out");
    });

    it("leaves healthy runs alone", async () => {
        const queued = await queuedRun();
        const running = await queuedRun(false, { sameInstant: true });
        await claimRun(ctx.deps, { runId: running.runId, claimToken: "inngest-run-test-healthy" });
        ctx.clock.advance(2 * MINUTE);
        await reconcileRuns(ctx.deps);
        expect((await getRun(ctx.deps, ctx.companyId, queued.runId))!.status).toBe("queued");
        expect((await getRun(ctx.deps, ctx.companyId, running.runId))!.status).toBe("running");
        // The undelivered first dispatch is still the only one.
        expect(await dispatchesOfRun(ctx, queued.runId)).toHaveLength(1);
    });

    it("is safe to run from several workers at once", async () => {
        const { runId } = await queuedRun();
        await drainDispatches(ctx.deps, recordingPublisher());
        ctx.clock.advance(11 * MINUTE);
        const other = await ctx.otherWorker();
        try {
            await Promise.all([
                reconcileRuns(ctx.deps),
                reconcileRuns(other.deps),
                reconcileRuns(ctx.deps),
                reconcileRuns(other.deps),
            ]);
        } finally {
            await other.close();
        }
        // One re-dispatch, not four.
        expect((await dispatchesOfRun(ctx, runId)).map(row => row.generation)).toEqual([0, 1]);
    });
});
