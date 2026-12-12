/**
 * What an operator needs that a subapp must never have: reads across every
 * workspace, and the two repairs the runbook describes.
 *
 * Nothing here is reachable from the subapp-facing API (`jobs`, `runs`), all
 * of which filter on the caller's workspace. The operator CLI
 * (apps/web/scripts/scheduler.ts) is the only caller.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";

import { SchedulerNotFoundError, SchedulerStateError } from "./errors";
import { countJobsByStatus } from "./jobs";
import type { SchedulerDeps } from "./ports";
import {
    toJob,
    toRun,
    withChildren,
    type SchedulerJob,
    type SchedulerRun,
    type SchedulerRunWithChildren,
} from "./records";
import { countRunsByStatus, listChildTasks, loadRunRow, newDispatchEventId } from "./runs";
import {
    schedulerDispatches,
    schedulerJobs,
    schedulerRuns,
    type DispatchStatus,
    type JobStatus,
    type RunStatus,
} from "./schema";

export interface DispatchView {
    id: number;
    companyId: bigint;
    runId: number;
    generation: number;
    eventId: string;
    status: DispatchStatus;
    attempts: number;
    nextAttemptAt: Date;
    lastError: string | null;
    sentAt: Date | null;
    createdAt: Date;
}

const limitOf = (limit: number | undefined) =>
    typeof limit === "number" && Number.isFinite(limit)
        ? Math.min(Math.max(1, Math.trunc(limit)), 500)
        : 50;

export async function summarize(
    deps: SchedulerDeps
): Promise<{ jobs: Record<JobStatus, number>; runs: Record<RunStatus, number> }> {
    return { jobs: await countJobsByStatus(deps), runs: await countRunsByStatus(deps) };
}

export async function findJob(deps: SchedulerDeps, jobId: number): Promise<SchedulerJob | null> {
    const [row] = await deps.db
        .select()
        .from(schedulerJobs)
        .where(eq(schedulerJobs.id, jobId))
        .limit(1);
    return row ? toJob(row) : null;
}

export async function findRun(
    deps: SchedulerDeps,
    runId: number
): Promise<SchedulerRunWithChildren | null> {
    const row = await loadRunRow(deps.db, runId);
    if (!row) return null;
    return withChildren(toRun(row), await listChildTasks(deps.db, row.id));
}

export async function listAllJobs(
    deps: SchedulerDeps,
    filter: { companyId?: bigint; subapp?: string; status?: JobStatus; limit?: number } = {}
): Promise<SchedulerJob[]> {
    const rows = await deps.db
        .select()
        .from(schedulerJobs)
        .where(
            and(
                filter.companyId === undefined
                    ? undefined
                    : eq(schedulerJobs.companyId, filter.companyId),
                filter.subapp === undefined ? undefined : eq(schedulerJobs.subapp, filter.subapp),
                filter.status === undefined ? undefined : eq(schedulerJobs.status, filter.status)
            )
        )
        .orderBy(asc(schedulerJobs.nextRunAt), asc(schedulerJobs.id))
        .limit(limitOf(filter.limit));
    return rows.map(toJob);
}

export async function listAllRuns(
    deps: SchedulerDeps,
    filter: { companyId?: bigint; jobId?: number; status?: RunStatus; limit?: number } = {}
): Promise<SchedulerRun[]> {
    const rows = await deps.db
        .select()
        .from(schedulerRuns)
        .where(
            and(
                filter.companyId === undefined
                    ? undefined
                    : eq(schedulerRuns.companyId, filter.companyId),
                filter.jobId === undefined ? undefined : eq(schedulerRuns.jobId, filter.jobId),
                filter.status === undefined ? undefined : eq(schedulerRuns.status, filter.status)
            )
        )
        .orderBy(desc(schedulerRuns.id))
        .limit(limitOf(filter.limit));
    return rows.map(toRun);
}

export async function listDispatches(
    deps: SchedulerDeps,
    filter: { status?: DispatchStatus; runId?: number; limit?: number } = {}
): Promise<DispatchView[]> {
    const rows = await deps.db
        .select()
        .from(schedulerDispatches)
        .where(
            and(
                filter.status === undefined
                    ? undefined
                    : eq(schedulerDispatches.status, filter.status),
                filter.runId === undefined ? undefined : eq(schedulerDispatches.runId, filter.runId)
            )
        )
        .orderBy(asc(schedulerDispatches.nextAttemptAt), asc(schedulerDispatches.id))
        .limit(limitOf(filter.limit));
    return rows.map(row => ({
        id: row.id,
        companyId: row.companyId,
        runId: row.runId,
        generation: row.generation,
        eventId: row.eventId,
        status: row.status,
        attempts: row.attempts,
        nextAttemptAt: row.nextAttemptAt,
        lastError: row.lastError,
        sentAt: row.sentAt,
        createdAt: row.createdAt,
    }));
}

/**
 * Hand a queued run to Inngest again, now, under a new event id — for a run
 * whose event was lost and whose automatic re-dispatches are used up or too
 * far off. Safe to repeat: whichever event arrives first claims the run, and
 * the others find it claimed.
 */
export async function redispatchRun(
    deps: SchedulerDeps,
    runId: number
): Promise<{ dispatchId: number; generation: number; eventId: string }> {
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const [run] = await tx
            .select()
            .from(schedulerRuns)
            .where(eq(schedulerRuns.id, runId))
            .for("update");
        if (!run) throw new SchedulerNotFoundError("run", runId);
        if (run.status !== "queued") {
            throw new SchedulerStateError(
                `Run ${runId} is ${run.status}; only a queued run can be dispatched again`
            );
        }
        const [latest] = await tx
            .select({ generation: sql<number>`max(${schedulerDispatches.generation})::int` })
            .from(schedulerDispatches)
            .where(eq(schedulerDispatches.runId, runId));
        const generation = (latest?.generation ?? -1) + 1;
        // An undelivered dispatch from before would otherwise be sent as well.
        await tx
            .update(schedulerDispatches)
            .set({ status: "abandoned", updatedAt: now })
            .where(
                and(eq(schedulerDispatches.runId, runId), eq(schedulerDispatches.status, "pending"))
            );
        const eventId = newDispatchEventId(runId, generation);
        const [inserted] = await tx
            .insert(schedulerDispatches)
            .values({
                companyId: run.companyId,
                runId,
                generation,
                eventId,
                status: "pending",
                nextAttemptAt: now,
                createdAt: now,
                updatedAt: now,
            })
            .returning({ id: schedulerDispatches.id });
        return { dispatchId: inserted!.id, generation, eventId };
    });
}

/** Make a pending dispatch due now instead of at the end of its backoff. */
export async function retryDispatchNow(deps: SchedulerDeps, dispatchId: number): Promise<boolean> {
    const now = deps.clock.now();
    const rows = await deps.db
        .update(schedulerDispatches)
        .set({ nextAttemptAt: now, updatedAt: now })
        .where(
            and(eq(schedulerDispatches.id, dispatchId), eq(schedulerDispatches.status, "pending"))
        )
        .returning({ id: schedulerDispatches.id });
    return rows.length > 0;
}
