/**
 * The worker's scheduler loop: it keeps ticking whatever a pass does, runs
 * the reconciler on its own interval, and stops cleanly.
 */
import type { Scheduler } from "@launchstack/scheduler";
import { describe, expect, it, vi } from "vitest";

import { startSchedulerLoop } from "../src/scheduler-loop";

const tickResult = (due = 0) => ({
    due,
    runsCreated: 0,
    slotsSkipped: 0,
    jobsPaused: 0,
    dispatchIds: [],
    delivered: { sent: 0, failed: 0, abandoned: 0 },
});
const reconcileResult = {
    expired: 0,
    redispatched: 0,
    timedOut: 0,
    dispatchIds: [],
    delivered: { sent: 0, failed: 0, abandoned: 0 },
};

function fakeScheduler(
    overrides: Partial<Record<"tick" | "reconcile", () => Promise<unknown>>> = {}
) {
    const tick = vi.fn(overrides.tick ?? (async () => tickResult()));
    const reconcile = vi.fn(overrides.reconcile ?? (async () => reconcileResult));
    const scheduler = { tick, reconcile, config: { tickBatchSize: 25 } } as unknown as Scheduler;
    return { scheduler, tick, reconcile };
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

describe("startSchedulerLoop", () => {
    it("ticks on its interval, reconciles on a slower one, and reports its status", async () => {
        const { scheduler, tick, reconcile } = fakeScheduler();
        const refreshBacklog = vi.fn(async () => undefined);
        const { logger } = recordingLogger();
        const loop = startSchedulerLoop({
            scheduler,
            logger,
            tickMs: 5,
            reconcileMs: 40,
            refreshBacklog,
        });
        expect(loop.status()).toEqual({ lastTickAgeMs: null, lastError: null, ticks: 0 });

        await until(() => tick.mock.calls.length >= 12);
        await loop.stop();

        const status = loop.status();
        expect(status.ticks).toBe(tick.mock.calls.length);
        expect(status.lastError).toBeNull();
        expect(status.lastTickAgeMs).not.toBeNull();
        // The reconciler ran, but far less often than the tick.
        expect(reconcile.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(reconcile.mock.calls.length).toBeLessThan(tick.mock.calls.length);
        expect(refreshBacklog).toHaveBeenCalledTimes(reconcile.mock.calls.length);
        expect(refreshBacklog).toHaveBeenCalledWith(scheduler);

        // Stopped means stopped.
        const ticksAtStop = tick.mock.calls.length;
        await new Promise(resolve => setTimeout(resolve, 30));
        expect(tick.mock.calls.length).toBe(ticksAtStop);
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

    it("survives a reconciler or a metrics refresh that throws", async () => {
        const { scheduler, tick, reconcile } = fakeScheduler({
            reconcile: async () => {
                throw new Error("reconcile blew up");
            },
        });
        const refreshBacklog = vi.fn(async () => {
            throw new Error("metrics blew up");
        });
        const { logger, lines } = recordingLogger();
        const loop = startSchedulerLoop({
            scheduler,
            logger,
            tickMs: 5,
            reconcileMs: 10,
            refreshBacklog,
        });
        await until(() => reconcile.mock.calls.length >= 2 && tick.mock.calls.length >= 6);
        await loop.stop();
        expect(lines.some(line => line.msg === "scheduler reconcile crashed")).toBe(true);
        expect(lines.some(line => line.msg === "scheduler backlog metrics refresh failed")).toBe(
            true
        );
        // The tick is unaffected.
        expect(loop.status().lastError).toBeNull();
    });

    it("drains a backlog without pausing: a full batch is followed by the next pass at once", async () => {
        let calls = 0;
        const { scheduler } = fakeScheduler({
            // Three full batches, then an idle scheduler.
            tick: async () => tickResult(++calls <= 3 ? 25 : 0),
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

    it("stop waits for the pass in flight and interrupts the idle wait", async () => {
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
        await new Promise(resolve => setTimeout(resolve, 20));
        // The pass is still running, so stop has not returned.
        expect(resolved).toBe(false);
        release();
        await stopped;
        expect(finished).toBe(true);

        // And a loop asleep between passes stops at once rather than after tickMs.
        const idle = fakeScheduler();
        const idleLoop = startSchedulerLoop({
            scheduler: idle.scheduler,
            logger,
            tickMs: 60_000,
            reconcileMs: 600_000,
        });
        await until(() => idle.tick.mock.calls.length >= 1);
        const before = Date.now();
        await idleLoop.stop();
        expect(Date.now() - before).toBeLessThan(500);
    });

    it("logs a pass only when it did something", async () => {
        let calls = 0;
        const { scheduler } = fakeScheduler({
            tick: async () => ({
                ...tickResult(),
                runsCreated: ++calls === 2 ? 3 : 0,
                due: calls === 2 ? 3 : 0,
                delivered: { sent: calls === 2 ? 3 : 0, failed: 0, abandoned: 0 },
            }),
        });
        const { logger, lines } = recordingLogger();
        const loop = startSchedulerLoop({ scheduler, logger, tickMs: 2, reconcileMs: 600_000 });
        await until(() => calls >= 6);
        await loop.stop();
        const logged = lines.filter(line => line.msg === "scheduler tick");
        expect(logged).toHaveLength(1);
        expect(logged[0]!.fields).toMatchObject({ runsCreated: 3, sent: 3 });
    });
});
