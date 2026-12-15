/**
 * The scheduler's loops in the worker (ADR-017).
 *
 * Three loops, so that none can hold up another:
 *
 * - **Creating.** Every `tickMs`: due jobs become runs, each with a pending
 *   dispatch. This touches only Postgres, and waits on no lock.
 * - **Sending.** Pending dispatches go to Inngest. It is woken whenever
 *   another loop has written some, and otherwise looks every `tickMs` for
 *   ones whose retry has come due. A slow or unreachable Inngest stalls this
 *   loop and nothing else: slots are still taken on time.
 * - **Reconciling.** Every `reconcileMs`: runs nothing is driving are rescued
 *   or ended. Whatever that pass meets, slots are still taken on time.
 *
 * A pass is followed by the next one at once only while there is more it can
 * do: it stopped at its budget, or a job it dealt with is due again. A pass
 * that could not get anywhere (the writes are failing, the rows are locked)
 * waits out the interval like any other, so a fault can never become a spin.
 * An idle scheduler costs two small indexed queries per interval (one from
 * the creating loop, one from the sending loop), a handful per reconciler
 * pass, and a reading of the database's clock every half minute.
 *
 * What a pass could not do is not lost and not silent: `status` says when
 * the database refused every job a pass tried, and how many due jobs and
 * overdue runs this process keeps finding held by another session.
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
    /** A timer that only moves forward, for the ages in `status`. Default: `performance.now`. */
    now?: () => number;
}

export interface SchedulerLoopStatus {
    /** Milliseconds since a creating pass last completed; null before the first. */
    lastTickAgeMs: number | null;
    /** The last creating pass's error, cleared by the next pass that succeeds. */
    lastError: string | null;
    ticks: number;
    /**
     * Due jobs this process has been unable to take for a minute or more
     * because another session holds their row or their workspace's.
     */
    heldJobs: number;
    /** Milliseconds since a sending pass last completed; null before the first. */
    lastDrainAgeMs: number | null;
    /** The last sending pass's error, cleared by the next pass that succeeds. */
    lastDrainError: string | null;
    /** Milliseconds since a reconciler pass last completed; null before the first. */
    lastReconcileAgeMs: number | null;
    /** What the last reconciler pass could not do, cleared by the next pass that does all of it. */
    lastReconcileError: string | null;
    reconciles: number;
    /** Runs the reconciler has been unable to end or re-send for a minute or more: a row of theirs is held. */
    heldRuns: number;
}

export interface SchedulerLoop {
    status(): SchedulerLoopStatus;
    /** Stop after the passes in flight. Resolves once all three loops have ended. */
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
    // Ages are measured on a timer that a change to the host's clock cannot
    // move: a clock put back must not make a healthy loop look dead, or a
    // dead one healthy.
    const now = options.now ?? (() => performance.now());
    let stopping = false;
    let lastTickAt: number | null = null;
    let lastError: string | null = null;
    let ticks = 0;
    let heldJobs = 0;
    let heldRuns = 0;
    let lastDrainAt: number | null = null;
    let lastDrainError: string | null = null;
    let lastReconcileAt: number | null = null;
    let lastReconcileError: string | null = null;
    let reconciles = 0;

    const creatingNap = napper();
    const sendingNap = napper();
    const reconcilingNap = napper();
    /** Set when dispatches were written; read and cleared by the sending loop. */
    let somethingToSend = false;
    const kickSending = () => {
        somethingToSend = true;
        sendingNap.wake();
    };

    /**
     * Run `pass` for ever, `rest` apart. Whatever a pass throws is the
     * pass's own to catch; this is the last line, so that a fault in the
     * catching itself (a logger that throws) cannot end a loop for good.
     */
    const loop = async (name: string, rest: () => Promise<void>, pass: () => Promise<boolean>) => {
        while (!stopping) {
            let again = false;
            try {
                again = await pass();
            } catch (error) {
                try {
                    logger.error({ loop: name, error: errorText(error) }, "scheduler loop fault");
                } catch {
                    // Nothing left to report it with.
                }
            }
            if (stopping) break;
            if (!again) await rest();
        }
    };

    const creating = loop(
        "creating",
        () => creatingNap.nap(options.tickMs),
        async () => {
            try {
                const result = await scheduler.tick({ drain: false });
                ticks += 1;
                lastTickAt = now();
                // A pass the database refused came back, but did not do its
                // work; the pass itself logged the reason with the jobs.
                lastError = result.databaseFault
                    ? `the database refused every job this pass tried: ${result.databaseFault}`
                    : null;
                heldJobs = result.heldJobIds.length;
                if (result.dispatchIds.length > 0) kickSending();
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
                return result.more;
            } catch (error) {
                lastError = errorText(error);
                logger.error({ error: lastError }, "scheduler tick crashed");
                return false;
            }
        }
    );

    const sending = loop(
        "sending",
        async () => {
            if (!somethingToSend) await sendingNap.nap(options.tickMs);
        },
        async () => {
            somethingToSend = false;
            try {
                const result = await scheduler.drain();
                lastDrainAt = now();
                lastDrainError = null;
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
                const handled = result.sent + result.abandoned;
                return handled > 0 && handled + result.failed >= scheduler.config.dispatchBatchSize;
            } catch (error) {
                lastDrainError = errorText(error);
                logger.error({ error: lastDrainError }, "scheduler drain crashed");
                return false;
            }
        }
    );

    const reconciling = loop(
        "reconciling",
        () => reconcilingNap.nap(options.reconcileMs),
        async () => {
            try {
                const result = await scheduler.reconcile({ drain: false });
                reconciles += 1;
                lastReconcileAt = now();
                lastReconcileError = result.errors.length > 0 ? result.errors.join("; ") : null;
                heldRuns = result.heldRunIds.length;
                if (result.dispatchIds.length > 0) kickSending();
                if (
                    result.expired > 0 ||
                    result.redispatched > 0 ||
                    result.timedOut > 0 ||
                    result.childrenClosed > 0
                ) {
                    logger.warn(
                        {
                            expired: result.expired,
                            redispatched: result.redispatched,
                            timedOut: result.timedOut,
                            childrenClosed: result.childrenClosed,
                        },
                        "scheduler reconciler rescued runs"
                    );
                }
                if (result.errors.length > 0) {
                    logger.error(
                        { errors: result.errors.slice(0, 5), count: result.errors.length },
                        "scheduler reconciler could not do everything; it will try again"
                    );
                }
            } catch (error) {
                lastReconcileError = errorText(error);
                logger.error({ error: lastReconcileError }, "scheduler reconcile crashed");
            }
            return false;
        }
    );

    const age = (at: number | null) => (at === null ? null : Math.max(0, Math.round(now() - at)));
    return {
        status: () => ({
            lastTickAgeMs: age(lastTickAt),
            lastError,
            ticks,
            heldJobs,
            lastDrainAgeMs: age(lastDrainAt),
            lastDrainError,
            lastReconcileAgeMs: age(lastReconcileAt),
            lastReconcileError,
            reconciles,
            heldRuns,
        }),
        async stop() {
            stopping = true;
            creatingNap.wake();
            sendingNap.wake();
            reconcilingNap.wake();
            await Promise.all([creating, sending, reconciling]);
        },
    };
}
