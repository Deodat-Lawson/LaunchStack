/**
 * The scheduler's loops in the worker (ADR-017).
 *
 * Two loops, so that neither can hold up the other:
 *
 * - **Creating.** Every `tickMs`: due jobs become runs, each with a pending
 *   dispatch. Every `reconcileMs` the same loop runs one reconciler pass.
 *   This touches only Postgres.
 * - **Sending.** Pending dispatches go to Inngest. It is woken whenever the
 *   first loop has written some, and otherwise looks every `tickMs` for ones
 *   whose retry has come due. A slow or unreachable Inngest stalls this loop
 *   and nothing else: slots are still taken on time.
 *
 * A pass is followed by the next one at once only while it is getting
 * somewhere — a full batch, some of it dealt with. A full batch that could not
 * be dealt with (the writes are failing, the rows are locked) waits out the
 * interval like any other, so a fault can never become a spin. An idle
 * scheduler costs two small indexed queries per interval.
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
    /** Test seam for the wall clock. */
    now?: () => number;
}

export interface SchedulerLoopStatus {
    /** Milliseconds since a creating pass last completed; null before the first. */
    lastTickAgeMs: number | null;
    /** The last creating pass's error, cleared by the next pass that succeeds. */
    lastError: string | null;
    ticks: number;
    /** Milliseconds since a sending pass last completed; null before the first. */
    lastDrainAgeMs: number | null;
    /** The last sending pass's error, cleared by the next pass that succeeds. */
    lastDrainError: string | null;
}

export interface SchedulerLoop {
    status(): SchedulerLoopStatus;
    /** Stop after the passes in flight. Resolves once both loops have ended. */
    stop(): Promise<void>;
}

function errorText(error: unknown): string {
    return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

export interface BacklogGaugesOptions {
    /** Reads the backlog and sets the gauges. */
    refresh: () => Promise<void>;
    logger: LoggerPort;
    everyMs: number;
}

/**
 * Keep the backlog gauges current on a timer of their own.
 *
 * Deliberately not part of the loops: the gauges exist to show that due jobs
 * and unsent dispatches are piling up, which is what happens when a loop is
 * stuck, crashed or switched off. A refresh that fails is logged and the next
 * one still runs; one that is slow is never overlapped by the next.
 */
export function startBacklogGauges(options: BacklogGaugesOptions): { stop(): void } {
    let inFlight = false;
    const refresh = () => {
        if (inFlight) return;
        inFlight = true;
        options
            .refresh()
            .catch((error: unknown) => {
                options.logger.warn(
                    { error: errorText(error) },
                    "scheduler backlog metrics refresh failed"
                );
            })
            .finally(() => {
                inFlight = false;
            });
    };
    refresh();
    const timer = setInterval(refresh, options.everyMs);
    return { stop: () => clearInterval(timer) };
}

/** A wait between passes that can be cut short. */
function napper() {
    let wake: (() => void) | null = null;
    return {
        nap: (ms: number) =>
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
            }),
        wake: () => wake?.(),
    };
}

export function startSchedulerLoop(options: SchedulerLoopOptions): SchedulerLoop {
    const { scheduler, logger } = options;
    const now = options.now ?? Date.now;
    let stopping = false;
    let lastTickAt: number | null = null;
    let lastError: string | null = null;
    let ticks = 0;
    let lastReconcileAt = 0;
    let lastDrainAt: number | null = null;
    let lastDrainError: string | null = null;

    const creatingNap = napper();
    const sendingNap = napper();
    /** Set when dispatches were written; read and cleared by the sending loop. */
    let somethingToSend = false;
    const kickSending = () => {
        somethingToSend = true;
        sendingNap.wake();
    };

    const creating = (async () => {
        while (!stopping) {
            let gettingSomewhere = false;
            let wrote = false;
            try {
                const result = await scheduler.tick({ drain: false });
                ticks += 1;
                lastTickAt = now();
                lastError = null;
                gettingSomewhere =
                    result.due >= scheduler.config.tickBatchSize && result.advanced > 0;
                wrote = result.dispatchIds.length > 0;
                if (result.runsCreated > 0 || result.slotsSkipped > 0 || result.jobsPaused > 0) {
                    logger.info(
                        {
                            due: result.due,
                            runsCreated: result.runsCreated,
                            slotsSkipped: result.slotsSkipped,
                            jobsPaused: result.jobsPaused,
                            failed: result.failedJobIds.length,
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
                    const result = await scheduler.reconcile({ drain: false });
                    wrote = wrote || result.dispatchIds.length > 0;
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
            }

            if (wrote) kickSending();
            if (stopping) break;
            if (!gettingSomewhere) await creatingNap.nap(options.tickMs);
        }
    })();

    const sending = (async () => {
        while (!stopping) {
            somethingToSend = false;
            let gettingSomewhere = false;
            try {
                const result = await scheduler.drain();
                lastDrainAt = now();
                lastDrainError = null;
                const handled = result.sent + result.abandoned;
                gettingSomewhere =
                    handled > 0 && handled + result.failed >= scheduler.config.dispatchBatchSize;
                if (result.sent > 0 || result.failed > 0 || result.abandoned > 0) {
                    logger.info(
                        {
                            sent: result.sent,
                            failedSends: result.failed,
                            abandoned: result.abandoned,
                        },
                        "scheduler drain"
                    );
                }
            } catch (error) {
                lastDrainError = errorText(error);
                logger.error({ error: lastDrainError }, "scheduler drain crashed");
            }
            if (stopping) break;
            if (!gettingSomewhere && !somethingToSend) await sendingNap.nap(options.tickMs);
        }
    })();

    return {
        status: () => ({
            lastTickAgeMs: lastTickAt === null ? null : Math.max(0, now() - lastTickAt),
            lastError,
            ticks,
            lastDrainAgeMs: lastDrainAt === null ? null : Math.max(0, now() - lastDrainAt),
            lastDrainError,
        }),
        async stop() {
            stopping = true;
            creatingNap.wake();
            sendingNap.wake();
            await Promise.all([creating, sending]);
        },
    };
}
