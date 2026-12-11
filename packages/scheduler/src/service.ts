/**
 * The scheduler as one object: what subapps call, what the worker loops
 * drive, and what the Inngest functions step through.
 *
 *     const scheduler = createScheduler({ db, registry, publisher });
 *     await scheduler.jobs.create({ companyId, subapp, workflow, name, schedule });
 *
 * The host builds one per process (apps/web: `~/server/scheduler`). Subapps
 * use `jobs` and `runs`; only the worker calls `tick`, `drain` and
 * `reconcile`; only the Inngest functions call `executor`.
 */
import type { ClockPort, LoggerPort } from "@launchstack/runtime";
import type { DbClient } from "@launchstack/store/client";
import { toRows } from "@launchstack/store/client";
import { sql } from "drizzle-orm";

import {
    findJob,
    findRun,
    listAllJobs,
    listAllRuns,
    listDispatches,
    redispatchRun,
    retryDispatchNow,
    summarize,
    type DispatchView,
} from "./admin";
import type { ModelPortFactory } from "./agent";
import { createDatabaseClock } from "./clock";
import {
    resolveSchedulerConfig,
    type SchedulerConfig,
    type SchedulerConfigOverrides,
} from "./config";
import { deliverDispatch, drainDispatches, type DrainResult } from "./dispatch";
import { createRunExecutor, type RunExecutor } from "./executor";
import {
    archiveJob,
    createJob,
    ensureJob,
    getJob,
    getJobByKey,
    listJobs,
    pauseJob,
    resumeJob,
    updateJob,
    type CreateJobInput,
    type ListJobsInput,
    type UpdateJobInput,
} from "./jobs";
import {
    safeSink,
    silentLogger,
    type RunPublisher,
    type SchedulerDeps,
    type SchedulerEventSink,
} from "./ports";
import type { SchedulerJob, SchedulerRun, SchedulerRunWithChildren } from "./records";
import {
    newReconcileState,
    queuedExpiriesOf,
    reconcileRuns,
    type ReconcileResult,
} from "./reconcile";
import { cancelRun, createManualRun, getRun, listRuns, type ListRunsInput } from "./runs";
import {
    schedulerDispatches,
    schedulerJobs,
    schedulerRuns,
    type DispatchStatus,
    type JobStatus,
    type RunStatus,
} from "./schema";
import { describeError, withoutStatements } from "./text";
import { runSchedulerTick, type TickCursor, type TickResult } from "./tick";
import type { JsonObject } from "./types";
import type { WorkflowRegistry } from "./workflow";

export interface SchedulerOptions {
    db: DbClient;
    /** The workflows this process can run and accept jobs for. */
    registry: WorkflowRegistry;
    /** How a run reaches Inngest. */
    publisher: RunPublisher;
    /**
     * The clock every decision about time is made on. Left out, it is the
     * database's own (see ./clock.ts), which is what a deployment wants: all
     * its processes then agree on the time whatever their hosts' clocks say.
     * Tests pass one they can set.
     */
    clock?: ClockPort;
    logger?: LoggerPort;
    config?: SchedulerConfigOverrides;
    /** Hears what the service does, for metrics. A throwing sink is ignored. */
    onEvent?: SchedulerEventSink;
    /** How a workflow's model spec becomes a callable model. Default: the deployment's chat models. */
    models?: ModelPortFactory;
}

/** What is waiting, for gauges and operators. */
export interface SchedulerBacklog {
    /** Active jobs whose slot has passed. */
    dueJobs: number;
    /** How overdue the most overdue of them is. */
    oldestDueLagMs: number;
    pendingDispatches: number;
    oldestPendingDispatchAgeMs: number;
    queuedRuns: number;
    runningRuns: number;
    waitingRuns: number;
}

export interface Scheduler {
    readonly registry: WorkflowRegistry;
    readonly config: SchedulerConfig;
    readonly jobs: {
        /** Create a job. Its workflow must be registered. */
        create(input: CreateJobInput): Promise<SchedulerJob>;
        /** Create the job named by `jobKey` unless it exists; return it either way. */
        ensure(
            input: CreateJobInput & { jobKey: string }
        ): Promise<{ job: SchedulerJob; created: boolean }>;
        get(companyId: bigint, jobId: number): Promise<SchedulerJob | null>;
        getByKey(companyId: bigint, subapp: string, jobKey: string): Promise<SchedulerJob | null>;
        list(input: ListJobsInput): Promise<SchedulerJob[]>;
        update(companyId: bigint, jobId: number, patch: UpdateJobInput): Promise<SchedulerJob>;
        pause(companyId: bigint, jobId: number): Promise<SchedulerJob>;
        resume(companyId: bigint, jobId: number): Promise<SchedulerJob>;
        archive(companyId: bigint, jobId: number): Promise<SchedulerJob>;
        /**
         * Start a run now, outside the schedule. `at` names the slot, so a
         * retried call with the same `at` returns the first run.
         */
        runNow(
            companyId: bigint,
            jobId: number,
            options?: {
                at?: Date;
                input?: JsonObject;
                /**
                 * Send the run to Inngest right away (the default). With
                 * false it is left for the worker's next pass — for a caller
                 * that cannot reach Inngest itself.
                 */
                deliver?: boolean;
            }
        ): Promise<{ run: SchedulerRun; created: boolean }>;
    };
    readonly runs: {
        /** A run with its child tasks. */
        get(companyId: bigint, runId: number): Promise<SchedulerRunWithChildren | null>;
        list(input: ListRunsInput): Promise<SchedulerRun[]>;
        /**
         * Cancel a run and stop its work. `cancelled` is false when the run
         * had already ended; children it had stopped waiting for and that
         * are still at work are called off all the same (`childrenStopped`).
         * A reason left out, empty or null is recorded as "Cancelled".
         */
        cancel(
            companyId: bigint,
            runId: number,
            reason?: string | null
        ): Promise<{ cancelled: boolean; run: SchedulerRun; childrenStopped: number }>;
    };
    /**
     * One scheduler pass: create runs for due jobs, then deliver what is due.
     * With `drain: false` it only creates the runs, for a host that delivers
     * on a cadence of its own so that a slow Inngest cannot hold up the
     * creation of slots (the worker does this).
     *
     * `heldJobIds` names due jobs this process has been unable to take for
     * `heldRowReportMs` or longer because another session holds their row or
     * their workspace's: found so far in the current round over the due jobs.
     */
    tick(options?: {
        drain?: boolean;
    }): Promise<TickResult & { heldJobIds: number[]; delivered: DrainResult }>;
    /** Deliver due dispatches without looking for due jobs. */
    drain(): Promise<DrainResult>;
    /** Rescue runs nothing is driving, then (unless `drain: false`) deliver their dispatches. */
    reconcile(options?: { drain?: boolean }): Promise<ReconcileResult & { delivered: DrainResult }>;
    backlog(): Promise<SchedulerBacklog>;
    /** The time the service goes by: the database's, unless the host supplied a clock. */
    now(): Promise<Date>;
    /** The steps the Inngest functions call. */
    readonly executor: RunExecutor;
    /**
     * For operators only: reads across every workspace, and the repairs in
     * the runbook. Never expose these to a subapp or a request handler.
     */
    readonly admin: {
        summary(): Promise<{ jobs: Record<JobStatus, number>; runs: Record<RunStatus, number> }>;
        findJob(jobId: number): Promise<SchedulerJob | null>;
        findRun(runId: number): Promise<SchedulerRunWithChildren | null>;
        listJobs(filter?: {
            companyId?: bigint;
            subapp?: string;
            status?: JobStatus;
            limit?: number;
        }): Promise<SchedulerJob[]>;
        listRuns(filter?: {
            companyId?: bigint;
            jobId?: number;
            status?: RunStatus;
            limit?: number;
        }): Promise<SchedulerRun[]>;
        listDispatches(filter?: {
            status?: DispatchStatus;
            runId?: number;
            limit?: number;
        }): Promise<DispatchView[]>;
        /** Hand a queued run to Inngest again under a new event id. */
        redispatchRun(
            runId: number
        ): Promise<{ dispatchId: number; generation: number; eventId: string }>;
        /** Make a pending dispatch due now instead of at the end of its backoff. */
        retryDispatchNow(dispatchId: number): Promise<boolean>;
    };
}

/**
 * What a subapp is handed: the jobs and runs of the workspace it names, and
 * nothing else. The passes, the executor and the operator's cross-workspace
 * reads stay with the host that built the scheduler.
 */
export type SchedulerClient = Pick<Scheduler, "jobs" | "runs">;

/**
 * The subapp's face of a scheduler. A separate object, not a narrower type on
 * the same one, so that nothing reached through it leads to `admin`,
 * `executor` or the passes.
 */
export function schedulerClient(scheduler: Scheduler): SchedulerClient {
    return Object.freeze({ jobs: scheduler.jobs, runs: scheduler.runs });
}

/**
 * Wrap every method of `target` so that it first waits for `ready`. A
 * process that cannot get a reading of the database's clock it can trust is
 * told so in words, not with the driver's text of the statement. With
 * `logger`, the failure is also logged, under the run or child the call was
 * for: what a step of a run fails with is looked for there.
 */
function afterReady<T extends object>(
    target: T,
    ready: () => Promise<void>,
    logger?: LoggerPort
): T {
    const wrapped: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(target)) {
        wrapped[key] =
            typeof value === "function"
                ? async (...args: unknown[]) => {
                      try {
                          await ready();
                      } catch (error) {
                          const message = `The scheduler could not read the database's clock: ${describeError(error)}`;
                          if (logger) {
                              const first = args[0] as
                                  | { runId?: unknown; taskId?: unknown }
                                  | undefined;
                              logger.error(
                                  {
                                      call: key,
                                      ...(typeof first?.runId === "number"
                                          ? { runId: first.runId }
                                          : {}),
                                      ...(typeof first?.taskId === "number"
                                          ? { taskId: first.taskId }
                                          : {}),
                                      error: message,
                                  },
                                  "scheduler phase failed; the step will be tried again if it has attempts left"
                              );
                          }
                          throw new Error(message, { cause: withoutStatements(error) });
                      }
                      return (value as (...inner: unknown[]) => unknown).apply(target, args);
                  }
                : value;
    }
    return wrapped as T;
}

/** Jobs kept in the back-off map at most. Past this a failing job is simply tried on every pass. */
const BACKING_OFF_LIMIT = 20_000;
/** Jobs remembered as found held at most; past this the oldest sightings are forgotten. */
const DEFERRED_LIMIT = 20_000;
/** A job that stays held is logged again this often. */
const HELD_LOG_AGAIN_MS = 10 * 60_000;
/** A pass that follows the one before within this long continues it; a longer gap starts afresh. */
const PASS_CONTINUITY_MS = 2_000;

export function createScheduler(options: SchedulerOptions): Scheduler {
    const logger = options.logger ?? silentLogger;
    const { db } = options;
    const databaseClock = options.clock
        ? null
        : createDatabaseClock({
              logger,
              readDatabaseTime: async () => {
                  const [row] = toRows<{ ms: number | string }>(
                      await db.execute(
                          sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::double precision AS ms`
                      )
                  );
                  return Number(row?.ms);
              },
          });
    const clock: ClockPort = options.clock ?? databaseClock!;
    /** Awaited at the start of everything the service does: see ./clock.ts. */
    const ready = (): Promise<void> => databaseClock?.ready() ?? Promise.resolve();
    const deps: SchedulerDeps = {
        db,
        clock,
        logger,
        config: resolveSchedulerConfig(options.config),
        emit: safeSink(options.onEvent, logger),
    };
    const { registry, publisher } = options;
    const nothingDelivered: DrainResult = { sent: 0, failed: 0, abandoned: 0 };
    /** What the reconciler carries from one pass of this process to the next. */
    const reconcileState = newReconcileState();

    /**
     * Jobs whose own transaction failed in a recent pass of this process, and
     * when each may be tried again. Without it a job that fails every time
     * would be tried, and its failure logged, on every pass. It is not what
     * keeps a failing job from blocking others — a pass walks past whatever
     * it cannot deal with — only what keeps one from being hammered.
     *
     * Held in memory on purpose: it is a courtesy between the passes of one
     * process, not a record. `setAt` is there for a clock that was put back:
     * an entry made "in the future" is released rather than left to wait out
     * the difference.
     */
    const backingOff = new Map<number, { failures: number; until: number; setAt: number }>();
    /** Where the walk over due jobs stopped when a pass ran out of its budget. */
    let resumeAfter: TickCursor | null = null;
    /** Since when this process has been working through due jobs without a pause; null when idle. */
    let busySince: number | null = null;
    let lastPassEndedAt = 0;

    /**
     * Due slots this process could not take because another session held
     * the job's row or its workspace's, and since when. Two workers get in
     * each other's way for a moment all the time, and that is not this: the
     * same slot of the same job, found held pass after pass for a minute, is
     * a row something is sitting on. Nothing is done about it but to say so
     * — it is taken when it is let go — because otherwise nothing would.
     */
    const deferred = new Map<
        number,
        { slot: string; since: number; lastSeen: number; loggedAt: number | null }
    >();
    /** Jobs found held for long enough, in the round over the due jobs now under way. */
    const heldThisRound = new Set<number>();
    /** The same, for the last round that ended: what is reported until this one ends. */
    let heldLastRound = new Set<number>();
    let roundStartedAt = 0;

    function noteDeferred(result: TickResult, at: number): number[] {
        result.deferredJobIds.forEach((jobId, index) => {
            const slot = result.deferredSlots[index] ?? "";
            const known = deferred.get(jobId);
            // The same slot as before, and not a sighting from a clock since put back.
            const entry =
                known?.slot === slot && known.since <= at
                    ? known
                    : { slot, since: at, lastSeen: at, loggedAt: null };
            entry.lastSeen = at;
            deferred.set(jobId, entry);
            if (at - entry.since < deps.config.heldRowReportMs) return;
            heldThisRound.add(jobId);
            if (entry.loggedAt === null || at - entry.loggedAt >= HELD_LOG_AGAIN_MS) {
                entry.loggedAt = at;
                logger.warn(
                    { jobId, slot, heldForMs: at - entry.since },
                    "scheduler cannot take a due job: another session has held its row, or its workspace's, for some time; it will be taken when the row is let go"
                );
            }
        });
        if (deferred.size > DEFERRED_LIMIT) {
            for (const [jobId, entry] of deferred) {
                if (entry.lastSeen < at) deferred.delete(jobId);
            }
        }
        if (result.cursor === null) {
            // The round is over: every due job has been met. Whatever was
            // not found held in it has been taken, or is no longer due.
            for (const [jobId, entry] of deferred) {
                if (entry.lastSeen < roundStartedAt) deferred.delete(jobId);
            }
            if (heldThisRound.size !== heldLastRound.size) {
                deps.emit({ type: "jobs.held", count: heldThisRound.size });
            }
            heldLastRound = new Set(heldThisRound);
            heldThisRound.clear();
            return [...heldLastRound];
        }
        // A round may take several passes, and meets a given job in only
        // one of them: what the last round found stands until this one ends.
        return [...new Set([...heldLastRound, ...heldThisRound])];
    }

    async function createDueRuns(): Promise<TickResult & { heldJobIds: number[] }> {
        const before = clock.now().getTime();
        // A pass that does not follow straight on from the last one starts
        // afresh: from the top, and with lateness judged from now.
        if (Math.abs(before - lastPassEndedAt) > PASS_CONTINUITY_MS) {
            resumeAfter = null;
            busySince = null;
        }
        if (resumeAfter === null) {
            roundStartedAt = before;
            heldThisRound.clear();
        }
        const since = busySince ?? before;
        const lateAsOf = new Date(Math.max(since, before - deps.config.tickBusyAllowanceMs));

        const triedAgain: number[] = [];
        const result = await runSchedulerTick(deps, {
            after: resumeAfter,
            lateAsOf,
            leaveAlone: jobId => {
                const entry = backingOff.get(jobId);
                if (!entry) return false;
                if (entry.until > before && entry.setAt <= before) return true;
                triedAgain.push(jobId);
                return false;
            },
        });

        const after = clock.now().getTime();
        const { tickRetryBaseMs: base, tickRetryMaxMs: longest } = deps.config;
        const failed = new Set(result.failedJobIds);
        const databaseFaults = new Set(result.databaseFaultJobIds);
        // A job that was tried again and did not fail is no longer a concern.
        for (const jobId of triedAgain) if (!failed.has(jobId)) backingOff.delete(jobId);
        if (backingOff.size + failed.size > BACKING_OFF_LIMIT) {
            // Entries nothing has come back for: the job was paused, archived
            // or taken by another worker.
            for (const [jobId, entry] of backingOff) {
                if (entry.until + longest < after) backingOff.delete(jobId);
            }
        }
        for (const jobId of failed) {
            const known = backingOff.get(jobId);
            if (databaseFaults.has(jobId)) {
                // The database's fault, not the job's: keep whatever count
                // the job had, and leave it until the shortest wait is over,
                // never longer. Not at once: a pass that comes straight back
                // (a job elsewhere has more slots due) would otherwise try it
                // again, and again, for as long as the fault lasts.
                backingOff.set(jobId, {
                    failures: known?.failures ?? 0,
                    until: after + base,
                    setAt: after,
                });
                continue;
            }
            if (!known && backingOff.size >= BACKING_OFF_LIMIT) continue;
            const failures = (known?.failures ?? 0) + 1;
            backingOff.set(jobId, {
                failures,
                until: after + Math.min(base * 2 ** Math.min(failures - 1, 30), longest),
                setAt: after,
            });
        }

        resumeAfter = result.cursor;
        // Still at work while there is more to do at once. A pass that ends
        // with nothing more is followed by a wait, and lateness is judged
        // afresh after it.
        busySince = result.more ? since : null;
        lastPassEndedAt = after;
        return { ...result, heldJobIds: noteDeferred(result, after) };
    }

    /**
     * Tell Inngest a run was cancelled, without letting a silent Inngest
     * hold the caller. Best effort in every way: whatever the publisher does
     * (rejects, never answers, throws on the spot), the cancel itself has
     * already happened and the caller is told so.
     */
    async function notifyCancelled(runId: number, companyId: bigint): Promise<void> {
        if (!publisher.cancel) return;
        const timeoutMs = deps.config.cancelNotifyTimeoutMs;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const notice = Promise.resolve(publisher.cancel({ runId, companyId }));
            // If the timeout wins, the send may still settle later; keep that handled.
            notice.catch(() => undefined);
            await Promise.race([
                notice,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () => reject(new Error(`no answer after ${timeoutMs} ms`)),
                        timeoutMs
                    );
                }),
            ]);
        } catch (error) {
            logger.warn(
                { runId, error: error instanceof Error ? error.message : String(error) },
                "scheduler could not notify Inngest of a cancelled run"
            );
        } finally {
            clearTimeout(timer);
        }
    }

    const scheduler: Scheduler = {
        registry,
        config: deps.config,
        jobs: {
            create: input => createJob(deps, input, registry),
            ensure: input => ensureJob(deps, input, registry),
            get: (companyId, jobId) => getJob(deps, companyId, jobId),
            getByKey: (companyId, subapp, jobKey) => getJobByKey(deps, companyId, subapp, jobKey),
            list: input => listJobs(deps, input),
            update: (companyId, jobId, patch) => updateJob(deps, companyId, jobId, patch, registry),
            pause: (companyId, jobId) => pauseJob(deps, companyId, jobId),
            resume: (companyId, jobId) => resumeJob(deps, companyId, jobId),
            archive: (companyId, jobId) => archiveJob(deps, companyId, jobId),
            async runNow(companyId, jobId, runOptions = {}) {
                const { deliver = true, ...run } = runOptions;
                const created = await createManualRun(deps, { companyId, jobId, ...run });
                // Send it straight away; if that fails the worker's drain does it.
                if (deliver && created.dispatchId !== null) {
                    await deliverDispatch(deps, publisher, created.dispatchId);
                }
                return { run: created.run, created: created.created };
            },
        },
        runs: {
            get: (companyId, runId) => getRun(deps, companyId, runId),
            list: input => listRuns(deps, input),
            async cancel(companyId, runId, reason) {
                const result = await cancelRun(deps, { companyId, runId, reason });
                // The rows are already cancelled, which is what stops the
                // work: every step and every phase under way checks them. The
                // notice only wakes a function that is asleep waiting for
                // children. It is sent whenever the run is cancelled, by this
                // call or an earlier one whose notice may not have arrived.
                if (
                    result.cancelled ||
                    result.childrenStopped > 0 ||
                    result.run.status === "cancelled"
                ) {
                    await notifyCancelled(runId, companyId);
                }
                return result;
            },
        },
        async tick(tickOptions = {}) {
            const result = await createDueRuns();
            const delivered =
                tickOptions.drain === false
                    ? nothingDelivered
                    : await drainDispatches(deps, publisher);
            return { ...result, delivered };
        },
        drain: () => drainDispatches(deps, publisher),
        async reconcile(reconcileOptions = {}) {
            const result = await reconcileRuns(
                deps,
                reconcileState,
                queuedExpiriesOf(registry.list(), deps.config.queuedExpiryMs)
            );
            const delivered =
                reconcileOptions.drain !== false && result.dispatchIds.length > 0
                    ? await drainDispatches(deps, publisher)
                    : nothingDelivered;
            return { ...result, delivered };
        },
        now: async () => clock.now(),
        async backlog() {
            const now = clock.now();
            // Ages come back as epoch milliseconds: the driver returns
            // timestamps as Postgres-formatted text, which is not ours to parse.
            const [row] = toRows<{
                due_jobs: number;
                oldest_due_ms: number | string | null;
                pending_dispatches: number;
                oldest_dispatch_ms: number | string | null;
                queued: number;
                running: number;
                waiting: number;
            }>(
                await deps.db.execute(sql`
                    SELECT
                        (SELECT count(*)::int FROM ${schedulerJobs}
                          WHERE status = 'active' AND next_run_at <= ${now.toISOString()}::timestamptz) AS due_jobs,
                        (SELECT (extract(epoch FROM min(next_run_at)) * 1000)::double precision FROM ${schedulerJobs}
                          WHERE status = 'active' AND next_run_at <= ${now.toISOString()}::timestamptz) AS oldest_due_ms,
                        (SELECT count(*)::int FROM ${schedulerDispatches} WHERE status = 'pending') AS pending_dispatches,
                        (SELECT (extract(epoch FROM min(created_at)) * 1000)::double precision
                           FROM ${schedulerDispatches} WHERE status = 'pending') AS oldest_dispatch_ms,
                        (SELECT count(*)::int FROM ${schedulerRuns} WHERE status = 'queued') AS queued,
                        (SELECT count(*)::int FROM ${schedulerRuns} WHERE status = 'running') AS running,
                        (SELECT count(*)::int FROM ${schedulerRuns} WHERE status = 'waiting_for_children') AS waiting
                `)
            );
            const age = (epochMs: number | string | null | undefined) =>
                epochMs === null || epochMs === undefined
                    ? 0
                    : Math.max(0, now.getTime() - Number(epochMs));
            return {
                dueJobs: Number(row?.due_jobs ?? 0),
                oldestDueLagMs: age(row?.oldest_due_ms),
                pendingDispatches: Number(row?.pending_dispatches ?? 0),
                oldestPendingDispatchAgeMs: age(row?.oldest_dispatch_ms),
                queuedRuns: Number(row?.queued ?? 0),
                runningRuns: Number(row?.running ?? 0),
                waitingRuns: Number(row?.waiting ?? 0),
            };
        },
        executor: createRunExecutor(deps, { registry, models: options.models }),
        admin: {
            summary: () => summarize(deps),
            findJob: jobId => findJob(deps, jobId),
            findRun: runId => findRun(deps, runId),
            listJobs: filter => listAllJobs(deps, filter),
            listRuns: filter => listAllRuns(deps, filter),
            listDispatches: filter => listDispatches(deps, filter),
            redispatchRun: runId => redispatchRun(deps, runId),
            retryDispatchNow: dispatchId => retryDispatchNow(deps, dispatchId),
        },
    };
    if (!databaseClock) return scheduler;
    // On the database's clock, nothing looks at the time before a reading of
    // it is in hand.
    return {
        ...afterReady(scheduler, ready),
        jobs: afterReady(scheduler.jobs, ready),
        runs: afterReady(scheduler.runs, ready),
        executor: afterReady(scheduler.executor, ready, logger),
        admin: afterReady(scheduler.admin, ready),
    };
}
