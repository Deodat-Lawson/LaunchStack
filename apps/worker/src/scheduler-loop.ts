/**
 * The scheduler's loop in the worker (ADR-017).
 *
 * Every `tickMs` it runs one scheduler pass — due jobs become runs, pending
 * dispatches go to Inngest — and every `reconcileMs` one reconciler pass and
 * a refresh of the backlog gauges. A pass that found a full batch of due jobs
 * is followed by the next one at once, so a backlog drains at full speed and
 * an idle scheduler costs one indexed query per tick.
 *
 * Nothing here decides anything about a job: the passes are safe to run from
 * any number of workers at once, and a pass that throws is logged and the
 * loop carries on — the work it did not do is still due.
 */
import type { LoggerPort } from "@launchstack/runtime";
import type { Scheduler } from "@launchstack/scheduler";

export interface SchedulerLoopOptions {
    scheduler: Scheduler;
    logger: LoggerPort;
    tickMs: number;
    reconcileMs: number;
    /** Refreshes the backlog gauges. Its failures are logged, never thrown. */
    refreshBacklog?: (scheduler: Scheduler) => Promise<void>;
    /** Test seam for the wall clock. */
    now?: () => number;
}

export interface SchedulerLoopStatus {
    /** Milliseconds since a pass last completed; null before the first. */
    lastTickAgeMs: number | null;
    /** The last pass's error, cleared by the next pass that succeeds. */
    lastError: string | null;
    ticks: number;
}

export interface SchedulerLoop {
    status(): SchedulerLoopStatus;
    /** Stop after the pass in flight. Resolves once the loop has ended. */
    stop(): Promise<void>;
}

function errorText(error: unknown): string {
    return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

export function startSchedulerLoop(options: SchedulerLoopOptions): SchedulerLoop {
    const { scheduler, logger } = options;
    const now = options.now ?? Date.now;
    let stopping = false;
    let wake: (() => void) | null = null;
    let lastTickAt: number | null = null;
    let lastError: string | null = null;
    let ticks = 0;
    let lastReconcileAt = 0;

    const sleep = (ms: number) =>
        new Promise<void>(resolve => {
            const timer = setTimeout(() => {
                wake = null;
                resolve();
            }, ms);
            wake = () => {
                clearTimeout(timer);
                wake = null;
                resolve();
            };
        });

    const loop = (async () => {
        while (!stopping) {
            let busy = false;
            try {
                const result = await scheduler.tick();
                ticks += 1;
                lastTickAt = now();
                lastError = null;
                busy = result.due >= scheduler.config.tickBatchSize;
                if (result.runsCreated > 0 || result.slotsSkipped > 0 || result.jobsPaused > 0) {
                    logger.info(
                        {
                            due: result.due,
                            runsCreated: result.runsCreated,
                            slotsSkipped: result.slotsSkipped,
                            jobsPaused: result.jobsPaused,
                            sent: result.delivered.sent,
                            failedSends: result.delivered.failed,
                        },
                        "scheduler tick"
                    );
                }
            } catch (error) {
                lastError = errorText(error);
                logger.error({ error: lastError }, "scheduler tick crashed");
            }

            if (!stopping && now() - lastReconcileAt >= options.reconcileMs) {
                lastReconcileAt = now();
                try {
                    const result = await scheduler.reconcile();
                    if (result.expired > 0 || result.redispatched > 0 || result.timedOut > 0) {
                        logger.warn(
                            {
                                expired: result.expired,
                                redispatched: result.redispatched,
                                timedOut: result.timedOut,
                            },
                            "scheduler reconciler rescued runs"
                        );
                    }
                } catch (error) {
                    logger.error({ error: errorText(error) }, "scheduler reconcile crashed");
                }
                if (options.refreshBacklog) {
                    await options.refreshBacklog(scheduler).catch((error: unknown) => {
                        logger.warn(
                            { error: errorText(error) },
                            "scheduler backlog metrics refresh failed"
                        );
                    });
                }
            }

            if (stopping) break;
            if (!busy) await sleep(options.tickMs);
        }
    })();

    return {
        status: () => ({
            lastTickAgeMs: lastTickAt === null ? null : Math.max(0, now() - lastTickAt),
            lastError,
            ticks,
        }),
        async stop() {
            stopping = true;
            wake?.();
            await loop;
        },
    };
}
