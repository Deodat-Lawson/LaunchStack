/**
 * Prometheus metrics for the scheduler (ADR-017), on the shared registry the
 * web app's /api/metrics and the worker's /metrics both serve.
 *
 * Counters and histograms are fed by the events the service emits as it
 * works; the gauges are a snapshot of what is waiting, refreshed by the
 * worker on a timer of its own, so that they keep reporting when a loop is
 * the thing that stopped. Labels are small fixed sets (a subapp id, a status)
 * — never a job, a run or a workspace.
 */
import { Counter, Gauge, Histogram } from "prom-client";
import type { Scheduler, SchedulerEvent } from "@launchstack/scheduler";

import { metricsRegistry } from "./registry";

export const schedulerTicks = new Counter({
    name: "pdr_scheduler_ticks_total",
    help: "Scheduler ticks run by this process",
    registers: [metricsRegistry],
});

export const schedulerTickDuration = new Histogram({
    name: "pdr_scheduler_tick_duration_seconds",
    help: "Time one scheduler tick took",
    buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 15],
    registers: [metricsRegistry],
});

export const schedulerRunsCreated = new Counter({
    name: "pdr_scheduler_runs_created_total",
    help: "Runs created by the tick, by subapp and trigger",
    labelNames: ["subapp", "trigger"],
    registers: [metricsRegistry],
});

export const schedulerScheduleLag = new Histogram({
    name: "pdr_scheduler_schedule_lag_seconds",
    help: "How long after its slot a run was created",
    buckets: [1, 5, 15, 60, 300, 900, 3600, 21600, 86400],
    registers: [metricsRegistry],
});

export const schedulerSlotsSkipped = new Counter({
    name: "pdr_scheduler_slots_skipped_total",
    help: "Overdue slots recorded as skipped under a job's missed-run policy",
    labelNames: ["subapp"],
    registers: [metricsRegistry],
});

export const schedulerJobsPaused = new Counter({
    name: "pdr_scheduler_jobs_paused_total",
    help: "Jobs the scheduler paused because it could not evaluate them",
    labelNames: ["reason"],
    registers: [metricsRegistry],
});

export const schedulerDispatches = new Counter({
    name: "pdr_scheduler_dispatches_total",
    help: "Attempts to hand a run to Inngest, by result",
    labelNames: ["result"],
    registers: [metricsRegistry],
});

export const schedulerRunsFinished = new Counter({
    name: "pdr_scheduler_runs_finished_total",
    help: "Runs that reached a terminal status, by subapp and status",
    labelNames: ["subapp", "status"],
    registers: [metricsRegistry],
});

export const schedulerRunDuration = new Histogram({
    name: "pdr_scheduler_run_duration_seconds",
    help: "Time from claim to terminal status",
    labelNames: ["status"],
    buckets: [1, 5, 15, 60, 180, 600, 1800, 3600, 7200],
    registers: [metricsRegistry],
});

export const schedulerQueueWait = new Histogram({
    name: "pdr_scheduler_queue_wait_seconds",
    help: "Time a run waited between being created and being claimed by a worker",
    buckets: [0.5, 1, 5, 15, 60, 300, 900, 3600],
    registers: [metricsRegistry],
});

export const schedulerChildTasksFinished = new Counter({
    name: "pdr_scheduler_child_tasks_finished_total",
    help: "Child tasks that ended, by status; late=true when the parent had stopped waiting",
    labelNames: ["status", "late"],
    registers: [metricsRegistry],
});

export const schedulerReconciled = new Counter({
    name: "pdr_scheduler_reconciled_total",
    help: "What the reconciler did, by action: runs expired, redispatched or timed_out, children closed (child_closed), and failed for a run or step of a pass that failed",
    labelNames: ["action"],
    registers: [metricsRegistry],
});

export const schedulerHeldRows = new Gauge({
    name: "pdr_scheduler_held_rows",
    help: "Due jobs (kind=job) and overdue runs (kind=run) this process keeps finding held by another database session, as of its last pass",
    labelNames: ["kind"],
    registers: [metricsRegistry],
});

export const schedulerDueJobs = new Gauge({
    name: "pdr_scheduler_due_jobs",
    help: "Active jobs whose slot has passed, at the last refresh",
    registers: [metricsRegistry],
});

export const schedulerOldestDueLag = new Gauge({
    name: "pdr_scheduler_oldest_due_lag_seconds",
    help: "How overdue the most overdue active job is, at the last refresh",
    registers: [metricsRegistry],
});

export const schedulerPendingDispatches = new Gauge({
    name: "pdr_scheduler_pending_dispatches",
    help: "Runs still waiting to be handed to Inngest, at the last refresh",
    registers: [metricsRegistry],
});

export const schedulerOldestPendingDispatchAge = new Gauge({
    name: "pdr_scheduler_oldest_pending_dispatch_age_seconds",
    help: "Age of the oldest undelivered dispatch, at the last refresh",
    registers: [metricsRegistry],
});

export const schedulerActiveRuns = new Gauge({
    name: "pdr_scheduler_active_runs",
    help: "Runs that have not finished, by status, at the last refresh",
    labelNames: ["status"],
    registers: [metricsRegistry],
});

/** Feed the counters from one scheduler event. Called through a sink that swallows errors. */
export function recordSchedulerEvent(event: SchedulerEvent): void {
    switch (event.type) {
        case "tick":
            schedulerTicks.inc();
            schedulerTickDuration.observe(event.durationMs / 1000);
            break;
        case "run.created":
            schedulerRunsCreated.inc({ subapp: event.subapp, trigger: event.trigger });
            schedulerScheduleLag.observe(event.lagMs / 1000);
            break;
        case "slot.skipped":
            schedulerSlotsSkipped.inc({ subapp: event.subapp });
            break;
        case "job.paused":
            schedulerJobsPaused.inc({ reason: event.reason });
            break;
        case "dispatch":
            schedulerDispatches.inc({ result: event.result });
            break;
        case "run.claimed":
            schedulerQueueWait.observe(event.queuedMs / 1000);
            break;
        case "run.finished":
            schedulerRunsFinished.inc({ subapp: event.subapp, status: event.status });
            if (event.durationMs !== null) {
                schedulerRunDuration.observe({ status: event.status }, event.durationMs / 1000);
            }
            break;
        case "child.finished":
            schedulerChildTasksFinished.inc({ status: event.status, late: String(event.late) });
            break;
        case "reconcile":
            if (event.expired > 0) schedulerReconciled.inc({ action: "expired" }, event.expired);
            if (event.redispatched > 0) {
                schedulerReconciled.inc({ action: "redispatched" }, event.redispatched);
            }
            if (event.timedOut > 0)
                schedulerReconciled.inc({ action: "timed_out" }, event.timedOut);
            if (event.childrenClosed > 0) {
                schedulerReconciled.inc({ action: "child_closed" }, event.childrenClosed);
            }
            if (event.failed > 0) schedulerReconciled.inc({ action: "failed" }, event.failed);
            schedulerHeldRows.set({ kind: "run" }, event.held);
            break;
        case "jobs.held":
            schedulerHeldRows.set({ kind: "job" }, event.count);
            break;
    }
}

/** Refresh the backlog gauges. A failure is logged by the caller and never affects a run. */
export async function refreshSchedulerBacklog(scheduler: Scheduler): Promise<void> {
    const backlog = await scheduler.backlog();
    schedulerDueJobs.set(backlog.dueJobs);
    schedulerOldestDueLag.set(backlog.oldestDueLagMs / 1000);
    schedulerPendingDispatches.set(backlog.pendingDispatches);
    schedulerOldestPendingDispatchAge.set(backlog.oldestPendingDispatchAgeMs / 1000);
    schedulerActiveRuns.set({ status: "queued" }, backlog.queuedRuns);
    schedulerActiveRuns.set({ status: "running" }, backlog.runningRuns);
    schedulerActiveRuns.set({ status: "waiting_for_children" }, backlog.waitingRuns);
}
