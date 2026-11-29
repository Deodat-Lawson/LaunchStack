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
import { reconcileRuns, type ReconcileResult } from "./reconcile";
import { cancelRun, createManualRun, getRun, listRuns, type ListRunsInput } from "./runs";
import {
    schedulerDispatches,
    schedulerJobs,
    schedulerRuns,
    type DispatchStatus,
    type JobStatus,
    type RunStatus,
} from "./schema";
import { runSchedulerTick, type TickResult } from "./tick";
import type { JsonObject } from "./types";
import type { WorkflowRegistry } from "./workflow";

export interface SchedulerOptions {
    db: DbClient;
    /** The workflows this process can run and accept jobs for. */
    registry: WorkflowRegistry;
    /** How a run reaches Inngest. */
    publisher: RunPublisher;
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
        cancel(
            companyId: bigint,
            runId: number,
            reason?: string
        ): Promise<{ cancelled: boolean; run: SchedulerRun }>;
    };
    /**
     * One scheduler pass: create runs for due jobs, then deliver what is due.
     * With `drain: false` it only creates the runs, for a host that delivers
     * on a cadence of its own so that a slow Inngest cannot hold up the
     * creation of slots (the worker does this).
     */
    tick(options?: { drain?: boolean }): Promise<TickResult & { delivered: DrainResult }>;
    /** Deliver due dispatches without looking for due jobs. */
    drain(): Promise<DrainResult>;
    /** Rescue runs nothing is driving, then (unless `drain: false`) deliver their dispatches. */
    reconcile(options?: { drain?: boolean }): Promise<ReconcileResult & { delivered: DrainResult }>;
    backlog(): Promise<SchedulerBacklog>;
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

export function createScheduler(options: SchedulerOptions): Scheduler {
    const logger = options.logger ?? silentLogger;
    const deps: SchedulerDeps = {
        db: options.db,
        clock: options.clock ?? { now: () => new Date() },
        logger,
        config: resolveSchedulerConfig(options.config),
        emit: safeSink(options.onEvent, logger),
    };
    const { registry, publisher } = options;
    const nothingDelivered: DrainResult = { sent: 0, failed: 0, abandoned: 0 };

    /**
     * Jobs this process could not take in a recent pass, and when it may try
     * each again. A job whose transaction keeps failing would otherwise be
     * retried on every pass and, in a full batch of such jobs, keep the jobs
     * behind them from ever being looked at. Held in memory on purpose: it is
     * a courtesy between the passes of one process, not a record, and a job
     * that another worker takes simply drops out of it.
     */
    const backingOff = new Map<number, { until: number; failures: number }>();
    const BACKING_OFF_LIMIT = 500;

    async function createDueRuns(): Promise<TickResult> {
        const before = deps.clock.now().getTime();
        const exclude: number[] = [];
        // Whatever has waited long enough may be tried in this pass. If it
        // fails again it is entered again below, with a longer wait; if not,
        // it is forgotten.
        const tried = new Map<number, number>();
        for (const [jobId, entry] of backingOff) {
            if (entry.until > before) {
                exclude.push(jobId);
            } else {
                tried.set(jobId, entry.failures);
                backingOff.delete(jobId);
            }
        }
        const result = await runSchedulerTick(deps, { excludeJobIds: exclude });
        const after = deps.clock.now().getTime();
        const { tickRetryBaseMs: base, tickRetryMaxMs: longest } = deps.config;
        for (const jobId of result.failedJobIds) {
            if (backingOff.size >= BACKING_OFF_LIMIT) break;
            const failures = (tried.get(jobId) ?? 0) + 1;
            backingOff.set(jobId, {
                failures,
                until: after + Math.min(base * 2 ** (failures - 1), longest),
            });
        }
        // A job another worker holds is that worker's to finish; one whose row
        // is locked by something stuck must not block the rest. Either way it
        // sits out one short wait.
        for (const jobId of result.deferredJobIds) {
            if (backingOff.size >= BACKING_OFF_LIMIT) break;
            backingOff.set(jobId, { failures: tried.get(jobId) ?? 0, until: after + base });
        }
        return result;
    }

    return {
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
                if (result.cancelled && publisher.cancel) {
                    // The row is already cancelled, which is what stops the run:
                    // every later step checks it. This only wakes a function
                    // that is asleep waiting for children.
                    await publisher.cancel({ runId, companyId }).catch(error => {
                        logger.warn(
                            {
                                runId,
                                error: error instanceof Error ? error.message : String(error),
                            },
                            "scheduler could not notify Inngest of a cancelled run"
                        );
                    });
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
            const result = await reconcileRuns(deps);
            const delivered =
                reconcileOptions.drain !== false && result.dispatchIds.length > 0
                    ? await drainDispatches(deps, publisher)
                    : nothingDelivered;
            return { ...result, delivered };
        },
        async backlog() {
            const now = deps.clock.now();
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
}
