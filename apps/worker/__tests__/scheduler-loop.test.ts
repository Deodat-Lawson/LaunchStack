/**
 * The worker's scheduler loops: creating runs, sending them and reconciling
 * are three loops and none holds up another, a pass that has nothing more to
 * do waits instead of repeating, and all three stop cleanly.
 */
import type { Scheduler } from "@launchstack/scheduler";
import { describe, expect, it, vi } from "vitest";

import { startBacklogGauges, startSchedulerLoop } from "../src/scheduler-loop";

const tickResult = (due = 0, advanced = due, more = false) => ({
    due,
    runsCreated: 0,
    slotsSkipped: 0,
    jobsPaused: 0,
    advanced,
    failedJobIds: [] as number[],
    databaseFaultJobIds: [] as number[],
    deferredJobIds: [] as number[],
    deferredSlots: [] as string[],
    gaveUpOnDatabase: null as string | null,
    heldJobIds: [] as number[],
    dispatchIds: [] as number[],
    more,
    cursor: null,
    delivered: { sent: 0, failed: 0, abandoned: 0 },
});
const reconcileResult = {
    expired: 0,
    redispatched: 0,
    timedOut: 0,
    childrenClosed: 0,
    dispatchIds: [] as number[],
    errors: [] as string[],
    busy: 0,
    heldRunIds: [] as number[],
    delivered: { sent: 0, failed: 0, abandoned: 0 },
};
const drainResult = (sent = 0, failed = 0, abandoned = 0) => ({ sent, failed, abandoned });

function fakeScheduler(
    overrides: Partial<Record<"tick" | "reconcile" | "drain", () => Promise<unknown>>> = {}
) {
    const tick = vi.fn(overrides.tick ?? (async () => tickResult()));
    const reconcile = vi.fn(overrides.reconcile ?? (async () => reconcileResult));
    const drain = vi.fn(overrides.drain ?? (async () => drainResult()));
    const scheduler = {
        tick,
        reconcile,
        drain,
        config: { tickBatchSize: 25, dispatchBatchSize: 50 },
    } as unknown as Scheduler;
    return { scheduler, tick, reconcile, drain };
}

function recordingLogger() {
    const lines: Array<{ level: string; msg: string; fields: Record<string, unknown> }> = [];
    const at = (level: string) => (obj: Record<string, unknown> | string, msg?: string) => {
        lines.push(
            typeof obj === "string"
                ? { level, msg: obj, fields: {} }
                : { level, msg: msg ?? "", fields: obj }
        );
    };
    return {
        lines,
        logger: { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") },
    };
}

const until = async (condition: () => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error("condition not met in time");
        await new Promise(resolve => setTimeout(resolve, 2));
    }
};
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe("startSchedulerLoop", () => {
    it("creates on its interval, reconciles on a slower one, sends on its own loop, and reports all three", async () => {
        const { scheduler, tick, reconcile, drain } = fakeScheduler();
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 5, reconcileMs: 40 });
        expect(loop.status()).toEqual({
            lastTickAgeMs: null,
            lastError: null,
            ticks: 0,
            heldJobs: 0,
            lastDrainAgeMs: null,
            lastDrainError: null,
            lastReconcileAgeMs: null,
            lastReconcileError: null,
            reconciles: 0,
            heldRuns: 0,
        });

        await until(
            () =>
                tick.mock.calls.length >= 12 &&
                drain.mock.calls.length >= 3 &&
                reconcile.mock.calls.length >= 1
        );
        await loop.stop();

        const status = loop.status();
        expect(status.ticks).toBe(tick.mock.calls.length);
        expect(status.lastError).toBeNull();
        expect(status.lastTickAgeMs).not.toBeNull();
        expect(status.lastDrainAgeMs).not.toBeNull();
        expect(status.lastDrainError).toBeNull();
        expect(status.reconciles).toBe(reconcile.mock.calls.length);
        expect(status.lastReconcileAgeMs).not.toBeNull();
        expect(status.lastReconcileError).toBeNull();
        // The creating loop never sends: that is the other loop's work.
        for (const call of tick.mock.calls) expect(call).toEqual([{ drain: false }]);
        for (const call of reconcile.mock.calls) expect(call).toEqual([{ drain: false }]);
        // The reconciler ran, but far less often than the tick.
        expect(reconcile.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(reconcile.mock.calls.length).toBeLessThan(tick.mock.calls.length);

        // Stopped means stopped, all three loops.
        const calls = () => [
            tick.mock.calls.length,
            drain.mock.calls.length,
            reconcile.mock.calls.length,
        ];
        const atStop = calls();
        await pause(60);
        expect(calls()).toEqual(atStop);
    });

    it("carries on after a pass throws, and says what went wrong until a pass succeeds", async () => {
        let calls = 0;
        const { scheduler, tick } = fakeScheduler({
            tick: async () => {
                calls += 1;
                if (calls <= 2) throw new Error("connection terminated unexpectedly");
                return tickResult();
            },
        });
        const { logger, lines } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 5, reconcileMs: 60_000 });

        await until(() => calls >= 2);
        // While the passes are failing, readyz can show why.
        await until(() => loop.status().lastError !== null || calls > 2);
        await until(() => calls >= 5);
        await loop.stop();

        expect(tick.mock.calls.length).toBeGreaterThanOrEqual(5);
        expect(loop.status().lastError).toBeNull();
        const crashes = lines.filter(line => line.msg === "scheduler tick crashed");
        expect(crashes).toHaveLength(2);
        expect(String(crashes[0]!.fields.error)).toContain("connection terminated unexpectedly");
    });

    it("survives a reconciler that throws, and a sending pass that throws", async () => {
        let drains = 0;
        const { scheduler, tick, reconcile } = fakeScheduler({
            reconcile: async () => {
                throw new Error("reconcile blew up");
            },
            drain: async () => {
                drains += 1;
                if (drains === 1) throw new Error("drain blew up");
                return drainResult();
            },
        });
        const { logger, lines } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 5, reconcileMs: 10 });
        await until(
            () => reconcile.mock.calls.length >= 2 && tick.mock.calls.length >= 6 && drains >= 3
        );
        await loop.stop();
        expect(lines.some(line => line.msg === "scheduler reconcile crashed")).toBe(true);
        expect(lines.filter(line => line.msg === "scheduler drain crashed")).toHaveLength(1);
        // Creating is unaffected by either, and the sending loop recovered.
        expect(loop.status().lastError).toBeNull();
        expect(loop.status().lastDrainError).toBeNull();
        // The reconciler's own health says what is wrong with it.
        expect(loop.status().lastReconcileError).toContain("reconcile blew up");
        expect(loop.status().reconciles).toBe(0);
    });

    it("keeps creating and sending while a reconciler pass hangs", async () => {
        let release!: () => void;
        const hanging = new Promise<void>(resolve => (release = resolve));
        const { scheduler, tick, drain, reconcile } = fakeScheduler({
            reconcile: async () => {
                await hanging;
                return reconcileResult;
            },
        });
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 5, reconcileMs: 5 });
        // The reconciler has been stuck from its first pass, on a lock say.
        await until(() => tick.mock.calls.length >= 15 && drain.mock.calls.length >= 5);
        expect(reconcile.mock.calls.length).toBe(1);
        expect(loop.status().lastReconcileAgeMs).toBeNull();
        expect(loop.status().lastTickAgeMs).not.toBeNull();
        release();
        await loop.stop();
    });

    it("says so when a reconciler pass could not do everything, until one does", async () => {
        let passes = 0;
        const { scheduler, drain } = fakeScheduler({
            reconcile: async () => {
                passes += 1;
                return passes === 1
                    ? {
                          ...reconcileResult,
                          timedOut: 1,
                          dispatchIds: [7],
                          errors: ["run 12: the database refused a statement"],
                      }
                    : reconcileResult;
            },
        });
        const { logger, lines } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 60_000, reconcileMs: 40 });
        await until(() => passes >= 1 && loop.status().reconciles >= 1);
        expect(loop.status().lastReconcileError).toBe("run 12: the database refused a statement");
        // What it did do is reported, and what it wrote is sent at once.
        expect(lines.some(line => line.msg === "scheduler reconciler rescued runs")).toBe(true);
        await until(() => drain.mock.calls.length >= 2);
        await until(() => passes >= 2 && loop.status().lastReconcileError === null);
        await loop.stop();
        const complaints = lines.filter(
            line => line.msg === "scheduler reconciler could not do everything; it will try again"
        );
        expect(complaints).toHaveLength(1);
        expect(complaints[0]!.level).toBe("error");
    });

    it("says how many due jobs and overdue runs it keeps finding held by another session", async () => {
        let passes = 0;
        const { scheduler } = fakeScheduler({
            // Held on the second pass and after; free again from the fifth.
            tick: async () => {
                passes += 1;
                return {
                    ...tickResult(2, 0),
                    deferredJobIds: [7, 9],
                    heldJobIds: passes >= 2 && passes < 5 ? [7, 9] : [],
                };
            },
            reconcile: async () => ({
                ...reconcileResult,
                busy: 3,
                heldRunIds: passes < 5 ? [41, 42, 43] : [],
            }),
        });
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 5, reconcileMs: 5 });
        await until(() => loop.status().heldJobs === 2 && loop.status().heldRuns === 3);
        // Nothing went wrong in the loops themselves: a held row is not an error.
        expect(loop.status()).toMatchObject({ lastError: null, lastReconcileError: null });
        await until(() => loop.status().heldJobs === 0 && loop.status().heldRuns === 0);
        await loop.stop();
    });

    it("says so when a pass stopped because the database was refusing every job, until one does not", async () => {
        let refusing = true;
        const { scheduler } = fakeScheduler({
            tick: async () => ({
                ...tickResult(3, 0),
                failedJobIds: refusing ? [1, 2, 3] : [],
                databaseFaultJobIds: refusing ? [1, 2, 3] : [],
                gaveUpOnDatabase: refusing
                    ? "The database refused a statement: cannot execute INSERT in a read-only transaction"
                    : null,
            }),
        });
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 5, reconcileMs: 1000 });
        await until(() => loop.status().lastError !== null);
        expect(loop.status().lastError).toBe(
            "the database is refusing every job: The database refused a statement: cannot execute INSERT in a read-only transaction"
        );
        // The pass came back, so the loop is alive: its age stays small.
        expect(loop.status().lastTickAgeMs).not.toBeNull();
        refusing = false;
        await until(() => loop.status().lastError === null);
        await loop.stop();
    });

    it("is not ended by a logger that throws", async () => {
        let calls = 0;
        const { scheduler, tick } = fakeScheduler({
            tick: async () => {
                calls += 1;
                if (calls === 1) throw new Error("first pass fails");
                return tickResult();
            },
        });
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({
            scheduler,
            logger: {
                ...logger,
                error: () => {
                    throw new Error("the log sink is gone");
                },
            },
            tickMs: 5,
            reconcileMs: 600_000,
        });
        await until(() => tick.mock.calls.length >= 4);
        await loop.stop();
    });

    it("measures its ages on a timer the host's clock cannot move", async () => {
        const { scheduler } = fakeScheduler();
        const { logger } = recordingLogger();
        let monotonic = 1000;
        const loop = startSchedulerLoop({
            scheduler,
            logger,
            tickMs: 60_000,
            reconcileMs: 600_000,
            now: () => monotonic,
        });
        await until(() => loop.status().ticks >= 1 && loop.status().reconciles >= 1);
        monotonic += 4200;
        expect(loop.status()).toMatchObject({
            lastTickAgeMs: 4200,
            lastDrainAgeMs: 4200,
            lastReconcileAgeMs: 4200,
        });
        await loop.stop();
    });

    it("works through a backlog without pausing: a pass that says there is more is followed at once", async () => {
        let calls = 0;
        const { scheduler } = fakeScheduler({
            // Three passes with more to do, then an idle scheduler.
            tick: async () => (++calls <= 3 ? tickResult(25, 25, true) : tickResult()),
        });
        const { logger } = recordingLogger();
        const started = Date.now();
        // A long idle wait: only the "no pause while busy" path can reach four passes quickly.
        const loop = startSchedulerLoop({
            scheduler,
            logger,
            tickMs: 60_000,
            reconcileMs: 600_000,
        });
        await until(() => calls >= 4);
        expect(Date.now() - started).toBeLessThan(1500);
        await loop.stop();
        expect(calls).toBe(4);
    });

    it("does not spin when what is due cannot be dealt with", async () => {
        // Twenty-five due jobs, every one of them failing: the writes are down.
        const everyJobFails = {
            ...tickResult(25, 0),
            failedJobIds: Array.from({ length: 25 }, (_, index) => index + 1),
        };
        const { scheduler, tick } = fakeScheduler({ tick: async () => everyJobFails });
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 100, reconcileMs: 600_000 });
        await pause(450);
        await loop.stop();
        // One pass per interval, as when idle: 5 in 450 ms at most, not thousands.
        expect(tick.mock.calls.length).toBeGreaterThanOrEqual(3);
        expect(tick.mock.calls.length).toBeLessThanOrEqual(6);
    });

    it("does not spin when the rows that are due are held by something else", async () => {
        const allDeferred = {
            ...tickResult(25, 0),
            deferredJobIds: Array.from({ length: 25 }, (_, index) => index + 1),
        };
        const { scheduler, tick } = fakeScheduler({ tick: async () => allDeferred });
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 100, reconcileMs: 600_000 });
        await pause(350);
        await loop.stop();
        expect(tick.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it("keeps creating runs while a send hangs", async () => {
        let release!: () => void;
        const hanging = new Promise<void>(resolve => (release = resolve));
        const { scheduler, tick, drain } = fakeScheduler({
            drain: async () => {
                await hanging;
                return drainResult();
            },
        });
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 5, reconcileMs: 600_000 });
        // Inngest is not answering: the sending pass has been stuck from the start.
        await until(() => tick.mock.calls.length >= 15);
        expect(drain.mock.calls.length).toBe(1);
        expect(loop.status().lastDrainAgeMs).toBeNull();
        expect(loop.status().lastTickAgeMs).not.toBeNull();
        release();
        await loop.stop();
    });

    it("sends as soon as a pass has written something, without waiting out the interval", async () => {
        let ticks = 0;
        const { scheduler, drain } = fakeScheduler({
            // The first pass creates two runs; after that the scheduler is idle.
            tick: async () => ({
                ...tickResult(++ticks === 1 ? 2 : 0),
                runsCreated: ticks === 1 ? 2 : 0,
                dispatchIds: ticks === 1 ? [11, 12] : [],
            }),
        });
        const { logger } = recordingLogger();
        const started = Date.now();
        const loop = startSchedulerLoop({
            scheduler,
            logger,
            tickMs: 60_000,
            reconcileMs: 600_000,
        });
        // The sending loop's first look and the creating loop's first pass
        // start together; the second look can only be the wake-up.
        await until(() => drain.mock.calls.length >= 2);
        expect(Date.now() - started).toBeLessThan(1500);
        await loop.stop();
    });

    it("sends on without pausing while full batches go out, and waits when every send fails", async () => {
        let drains = 0;
        const busy = fakeScheduler({
            // Two full batches delivered, then nothing left.
            drain: async () => drainResult(++drains <= 2 ? 50 : 0),
        });
        const { logger } = recordingLogger();
        const started = Date.now();
        const loop = startSchedulerLoop({
            scheduler: busy.scheduler,
            logger,
            tickMs: 60_000,
            reconcileMs: 600_000,
        });
        await until(() => drains >= 3);
        expect(Date.now() - started).toBeLessThan(1500);
        await loop.stop();

        // Inngest is down: a full batch, all of it failing. One look per interval.
        const down = fakeScheduler({ drain: async () => drainResult(0, 50) });
        const downLoop = startSchedulerLoop({
            scheduler: down.scheduler,
            logger,
            tickMs: 100,
            reconcileMs: 600_000,
        });
        await pause(350);
        await downLoop.stop();
        expect(down.drain.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it("stop waits for the passes in flight and interrupts the idle waits", async () => {
        let release!: () => void;
        const inFlight = new Promise<void>(resolve => (release = resolve));
        let finished = false;
        const { scheduler } = fakeScheduler({
            tick: async () => {
                await inFlight;
                finished = true;
                return tickResult();
            },
        });
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({
            scheduler,
            logger,
            tickMs: 60_000,
            reconcileMs: 600_000,
        });
        const stopped = loop.stop();
        let resolved = false;
        void stopped.then(() => (resolved = true));
        await pause(20);
        // The pass is still running, so stop has not returned.
        expect(resolved).toBe(false);
        release();
        await stopped;
        expect(finished).toBe(true);

        // And loops asleep between passes stop at once rather than after tickMs.
        const idle = fakeScheduler();
        const idleLoop = startSchedulerLoop({
            scheduler: idle.scheduler,
            logger,
            tickMs: 60_000,
            reconcileMs: 600_000,
        });
        await until(() => idle.tick.mock.calls.length >= 1 && idle.drain.mock.calls.length >= 1);
        const before = Date.now();
        await idleLoop.stop();
        expect(Date.now() - before).toBeLessThan(500);
    });

    it("logs a pass only when it did something", async () => {
        let calls = 0;
        let drains = 0;
        const { scheduler } = fakeScheduler({
            tick: async () => ({
                ...tickResult(),
                runsCreated: ++calls === 2 ? 3 : 0,
                due: calls === 2 ? 3 : 0,
                advanced: calls === 2 ? 3 : 0,
                dispatchIds: calls === 2 ? [1, 2, 3] : [],
            }),
            drain: async () => drainResult(++drains === 2 ? 3 : 0),
        });
        const { logger, lines } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 2, reconcileMs: 600_000 });
        await until(() => calls >= 6 && drains >= 4);
        await loop.stop();
        const created = lines.filter(line => line.msg === "scheduler tick");
        expect(created).toHaveLength(1);
        expect(created[0]!.fields).toMatchObject({ runsCreated: 3, failed: 0 });
        const sent = lines.filter(line => line.msg === "scheduler drain");
        expect(sent).toHaveLength(1);
        expect(sent[0]!.fields).toMatchObject({ sent: 3, failedSends: 0 });
    });
});

describe("startBacklogGauges", () => {
    it("refreshes at once and then on its own interval, with no loop running", async () => {
        const refresh = vi.fn(async () => undefined);
        const { logger } = recordingLogger();
        const gauges = startBacklogGauges({ refresh, logger, everyMs: 10 });
        // Before any interval has passed.
        expect(refresh).toHaveBeenCalledTimes(1);
        await until(() => refresh.mock.calls.length >= 4);
        gauges.stop();
        const atStop = refresh.mock.calls.length;
        await pause(40);
        expect(refresh.mock.calls.length).toBe(atStop);
    });

    it("carries on after a refresh fails, and logs the failure", async () => {
        let calls = 0;
        const refresh = vi.fn(async () => {
            calls += 1;
            if (calls === 1) throw new Error("the database is not answering");
        });
        const { logger, lines } = recordingLogger();
        const gauges = startBacklogGauges({ refresh, logger, everyMs: 5 });
        await until(() => calls >= 3);
        gauges.stop();
        const failures = lines.filter(
            line => line.msg === "scheduler backlog metrics refresh failed"
        );
        expect(failures).toHaveLength(1);
        expect(failures[0]!.level).toBe("warn");
        expect(String(failures[0]!.fields.error)).toContain("the database is not answering");
    });

    it("never starts a refresh while the last one is still running", async () => {
        let release!: () => void;
        const slow = new Promise<void>(resolve => (release = resolve));
        let running = 0;
        let most = 0;
        const refresh = vi.fn(async () => {
            running += 1;
            most = Math.max(most, running);
            await slow;
            running -= 1;
        });
        const { logger } = recordingLogger();
        const gauges = startBacklogGauges({ refresh, logger, everyMs: 5 });
        await pause(60);
        // A dozen intervals went by; the one slow read is still the only one.
        expect(refresh).toHaveBeenCalledTimes(1);
        release();
        await until(() => refresh.mock.calls.length >= 2);
        gauges.stop();
        expect(most).toBe(1);
    });
});
