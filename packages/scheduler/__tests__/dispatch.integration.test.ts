/**
 * The dispatch outbox against a real Postgres (ADR-017: "After commit, the
 * dispatcher sends the run ID to Inngest. If sending fails, it retries with
 * the same event ID.").
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
    claimDispatch,
    claimDueDispatches,
    deliverDispatch,
    drainDispatches,
} from "../src/dispatch";
import { builtinWorkflows } from "../src/builtin";
import { createJob } from "../src/jobs";
import type { DispatchMessage, RunPublisher } from "../src/ports";
import { cancelRun, claimRun } from "../src/runs";
import { createScheduler } from "../src/service";
import { recordingPublisher } from "../src/testing";
import { runSchedulerTick } from "../src/tick";
import { createWorkflowRegistry } from "../src/workflow";

import {
    TEST_DATABASE_URL,
    dispatchesOfRun,
    ofCompany,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

describe.skipIf(!TEST_DATABASE_URL)("dispatch outbox (integration)", () => {
    let ctx: TestContext;
    let slot = Date.parse("2026-08-01T00:00:00.000Z");

    beforeAll(async () => {
        ctx = await openTestContext("dispatch", {
            config: { dispatchPublishTimeoutMs: 150 },
        });
    });
    afterAll(async () => {
        await ctx?.close();
    });
    beforeEach(async () => {
        // Every test starts from an empty outbox for this company.
        await ctx.handle.client`
            UPDATE pdr_ai_v2_scheduler_dispatches SET status = 'abandoned'
            WHERE company_id = ${ctx.companyId.toString()} AND status = 'pending'
        `;
    });

    /** A fresh one-time job whose slot is now, ticked into a queued run with a pending dispatch. */
    async function queuedRun(): Promise<{ runId: number; dispatchId: number; eventId: string }> {
        // An hour apart: runs a day apart would be past the expiry (24 hours)
        // by the time a later one is drained, and those are not sent.
        slot += 3_600_000;
        ctx.clock.set(new Date(slot));
        const job = await createJob(ctx.deps, {
            companyId: ctx.companyId,
            subapp: "scheduler",
            workflow: "smoke",
            name: "Dispatch test",
            schedule: { kind: "once", at: new Date(slot) },
        });
        for (let i = 0; i < 20; i++) {
            const result = await runSchedulerTick(ctx.deps);
            if (result.due < ctx.deps.config.tickBatchSize) break;
        }
        const [run] = await runsOfJob(ctx, job.id);
        const [dispatch] = await dispatchesOfRun(ctx, run!.id);
        return { runId: run!.id, dispatchId: dispatch!.id, eventId: dispatch!.event_id };
    }

    it("delivers a run's id to the publisher after commit and marks the row sent", async () => {
        const { runId, eventId } = await queuedRun();
        const publisher = recordingPublisher();
        const result = await drainDispatches(ctx.deps, publisher);
        expect(result.sent).toBeGreaterThanOrEqual(1);

        const mine = ofCompany(ctx, publisher.published);
        expect(mine).toEqual([
            { eventId, runId, companyId: ctx.companyId, generation: 0 } satisfies DispatchMessage,
        ]);
        const [row] = await dispatchesOfRun(ctx, runId);
        expect(row).toMatchObject({ status: "sent", attempts: 1, last_error: null });

        // Nothing is left to deliver, however often the drain runs.
        const again = recordingPublisher();
        await drainDispatches(ctx.deps, again);
        expect(ofCompany(ctx, again.published)).toEqual([]);
    });

    it("retries a failed send with the same event id, after a growing backoff", async () => {
        const { runId, eventId } = await queuedRun();
        const publisher = recordingPublisher();
        const attempts: string[] = [];
        const flaky: RunPublisher = {
            async publish(message) {
                if (message.companyId === ctx.companyId) attempts.push(message.eventId);
                return publisher.publish(message);
            },
        };

        publisher.failing = "inngest is down";
        expect((await drainDispatches(ctx.deps, flaky)).failed).toBeGreaterThanOrEqual(1);
        let [row] = await dispatchesOfRun(ctx, runId);
        expect(row).toMatchObject({
            status: "pending",
            attempts: 1,
            last_error: "inngest is down",
        });
        // First backoff: 5 seconds.
        expect(row!.next_attempt_at.getTime() - ctx.clock.now().getTime()).toBe(5000);

        // Not due yet: the drain leaves it alone.
        ctx.clock.advance(4000);
        await drainDispatches(ctx.deps, flaky);
        expect(attempts).toHaveLength(1);

        // Due again: still failing, and the wait doubles.
        ctx.clock.advance(1000);
        await drainDispatches(ctx.deps, flaky);
        [row] = await dispatchesOfRun(ctx, runId);
        expect(row).toMatchObject({ status: "pending", attempts: 2 });
        expect(row!.next_attempt_at.getTime() - ctx.clock.now().getTime()).toBe(10_000);

        // Inngest is back.
        publisher.failing = null;
        ctx.clock.advance(10_000);
        await drainDispatches(ctx.deps, flaky);
        [row] = await dispatchesOfRun(ctx, runId);
        expect(row).toMatchObject({ status: "sent", attempts: 3, last_error: null });

        // Three attempts, one event id.
        expect(attempts).toEqual([eventId, eventId, eventId]);
        expect(ofCompany(ctx, publisher.published)).toHaveLength(1);
    });

    it("loses nothing when the process dies between commit and send", async () => {
        // The tick committed the run and its dispatch; nothing was sent.
        const { runId, eventId } = await queuedRun();
        expect((await dispatchesOfRun(ctx, runId))[0]).toMatchObject({
            status: "pending",
            attempts: 0,
        });

        // A different process comes up later and drains.
        const other = await ctx.otherWorker();
        try {
            const publisher = recordingPublisher();
            await drainDispatches(other.deps, publisher);
            expect(ofCompany(ctx, publisher.published).map(message => message.eventId)).toEqual([
                eventId,
            ]);
        } finally {
            await other.close();
        }
        expect((await dispatchesOfRun(ctx, runId))[0]!.status).toBe("sent");
    });

    it("makes a dispatcher that died mid-send give the row back, unchanged", async () => {
        const { runId, dispatchId, eventId } = await queuedRun();
        // Claimed, then the dispatcher dies before sending or recording anything.
        const claimed = await claimDispatch(ctx.deps, dispatchId);
        expect(claimed).toMatchObject({ id: dispatchId, eventId, attempts: 1 });

        // While the claim holds, nobody else gets the row.
        expect(await claimDispatch(ctx.deps, dispatchId)).toBeNull();
        expect((await claimDueDispatches(ctx.deps)).filter(row => row.id === dispatchId)).toEqual(
            []
        );

        // After the claim lapses it is due again, under the same event id.
        ctx.clock.advance(ctx.deps.config.dispatchClaimMs + 1);
        const publisher = recordingPublisher();
        await drainDispatches(ctx.deps, publisher);
        expect(ofCompany(ctx, publisher.published).map(message => message.eventId)).toEqual([
            eventId,
        ]);
        expect((await dispatchesOfRun(ctx, runId))[0]).toMatchObject({
            status: "sent",
            attempts: 2,
        });
    });

    it("gives two dispatchers different rows, so each run is published once", async () => {
        const runs = [await queuedRun(), await queuedRun(), await queuedRun(), await queuedRun()];
        const publisher = recordingPublisher();
        const other = await ctx.otherWorker();
        try {
            await Promise.all([
                drainDispatches(ctx.deps, publisher),
                drainDispatches(other.deps, publisher),
                drainDispatches(ctx.deps, publisher),
                drainDispatches(other.deps, publisher),
            ]);
        } finally {
            await other.close();
        }
        const published = ofCompany(ctx, publisher.published).map(message => message.runId);
        expect([...published].sort((a, b) => a - b)).toEqual(runs.map(run => run.runId));
    });

    it("treats a send that hangs as failed and retries it", async () => {
        const { runId, eventId } = await queuedRun();
        let calls = 0;
        const hanging: RunPublisher = {
            publish: message => {
                if (message.companyId !== ctx.companyId) return Promise.resolve();
                calls += 1;
                return new Promise<void>(() => undefined);
            },
        };
        const started = Date.now();
        const result = await drainDispatches(ctx.deps, hanging);
        expect(result.failed).toBeGreaterThanOrEqual(1);
        expect(Date.now() - started).toBeLessThan(5000);
        const [row] = await dispatchesOfRun(ctx, runId);
        expect(row).toMatchObject({ status: "pending", attempts: 1 });
        expect(row!.last_error).toContain("timed out");
        expect(row!.event_id).toBe(eventId);
        expect(calls).toBe(1);
    });

    it("does not deliver a run that was cancelled or already claimed", async () => {
        const cancelled = await queuedRun();
        await cancelRun(ctx.deps, { companyId: ctx.companyId, runId: cancelled.runId });
        // Cancelling drops the undelivered dispatch in the same transaction.
        expect((await dispatchesOfRun(ctx, cancelled.runId))[0]!.status).toBe("abandoned");

        // A run that is no longer queued when its dispatch comes up is not sent either.
        const claimedElsewhere = await queuedRun();
        await claimRun(ctx.deps, {
            runId: claimedElsewhere.runId,
            claimToken: "inngest-run-test-dispatch",
        });
        const publisher = recordingPublisher();
        const result = await drainDispatches(ctx.deps, publisher);
        expect(ofCompany(ctx, publisher.published)).toEqual([]);
        expect(result.abandoned).toBeGreaterThanOrEqual(1);
        expect((await dispatchesOfRun(ctx, claimedElsewhere.runId))[0]!.status).toBe("abandoned");
    });

    it("delivers right after commit, and reports false when it could not", async () => {
        const first = await queuedRun();
        const publisher = recordingPublisher();
        expect(await deliverDispatch(ctx.deps, publisher, first.dispatchId)).toBe(true);
        // Already sent: nothing to claim.
        expect(await deliverDispatch(ctx.deps, publisher, first.dispatchId)).toBe(false);

        const second = await queuedRun();
        publisher.failing = "connection refused";
        expect(await deliverDispatch(ctx.deps, publisher, second.dispatchId)).toBe(false);
        // The failure is recorded, and the drain will deliver it later.
        expect((await dispatchesOfRun(ctx, second.runId))[0]).toMatchObject({
            status: "pending",
            attempts: 1,
            last_error: "connection refused",
        });
    });

    it("the service's backlog reports the outbox depth and the age of its oldest row", async () => {
        const { dispatchId } = await queuedRun();
        ctx.clock.advance(90_000);
        const scheduler = createScheduler({
            db: ctx.handle.db,
            clock: ctx.clock,
            registry: createWorkflowRegistry([...builtinWorkflows]),
            publisher: recordingPublisher(),
        });
        const backlog = await scheduler.backlog();
        expect(backlog.pendingDispatches).toBeGreaterThanOrEqual(1);
        expect(backlog.oldestPendingDispatchAgeMs).toBeGreaterThanOrEqual(90_000);
        expect(dispatchId).toBeGreaterThan(0);
    });

    it("emits a dispatch event for every attempt", async () => {
        ctx.events.length = 0;
        await queuedRun();
        const publisher = recordingPublisher();
        publisher.failing = "nope";
        await drainDispatches(ctx.deps, publisher);
        publisher.failing = null;
        ctx.clock.advance(5000);
        await drainDispatches(ctx.deps, publisher);
        const results = ctx.events
            .filter(event => event.type === "dispatch")
            .map(event => (event.type === "dispatch" ? event.result : null));
        expect(results).toContain("failed");
        expect(results).toContain("sent");
    });
});
