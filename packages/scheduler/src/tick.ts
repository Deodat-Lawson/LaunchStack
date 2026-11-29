/**
 * The scheduler tick: turn due jobs into runs.
 *
 * Each tick looks for active jobs whose `next_run_at` is at or before now.
 * For each one, in its own transaction, it locks the job row, decides what
 * the due slot becomes (./schedule/misfire.ts), creates the run with its
 * pending dispatch, and moves the schedule on — a recurring job to its next
 * occurrence, a one-time job to disarmed. All of that commits together or
 * not at all, so a crash leaves either nothing or a complete, deliverable run.
 *
 * Safe with any number of workers: the row lock is `FOR UPDATE SKIP LOCKED`
 * (a second worker moves on rather than waits), and a slot that two ticks
 * both reach is still one run, because (job, scheduled instant) is unique.
 *
 * One job per transaction on purpose. A job the tick cannot evaluate (a
 * schedule edited by hand into nonsense) is paused with the reason and the
 * rest of the batch carries on; it can never wedge the scheduler.
 */
import { and, asc, eq, lte, notInArray } from "drizzle-orm";

import { InvalidScheduleError } from "./errors";
import type { SchedulerDeps, SchedulerTx } from "./ports";
import { scheduleOfRow } from "./records";
import { insertRunWithDispatch, insertSkippedRun, isTerminalRunStatus } from "./runs";
import { decideSlot } from "./schedule";
import { schedulerJobs, schedulerRuns, type SchedulerRunRow } from "./schema";

export interface TickResult {
    /** Due jobs this tick looked at. */
    due: number;
    runsCreated: number;
    slotsSkipped: number;
    jobsPaused: number;
    /**
     * Jobs this tick dealt with: their schedule moved on (a run, a slot found
     * taken, a skip) or they were paused. A tick that looked at a full batch
     * and dealt with none of it made no progress, and must not be repeated at
     * once.
     */
    advanced: number;
    /** Jobs whose transaction failed. They are still due. */
    failedJobIds: number[];
    /** Jobs another worker held, or that stopped being due between the scan and the lock. */
    deferredJobIds: number[];
    /** Dispatch rows written by this tick, to deliver after commit. */
    dispatchIds: number[];
}

type JobOutcome =
    | { kind: "none" }
    | { kind: "run"; run: SchedulerRunRow; dispatchId: number; lagMs: number }
    | { kind: "slot_taken" }
    | { kind: "skipped"; subapp: string; missedSlots: number };

/** Has the run already in this slot ended? False when the slot has no run. */
async function slotRunHasEnded(tx: SchedulerTx, jobId: number, slot: Date): Promise<boolean> {
    const [existing] = await tx
        .select({ status: schedulerRuns.status })
        .from(schedulerRuns)
        .where(and(eq(schedulerRuns.jobId, jobId), eq(schedulerRuns.scheduledInstant, slot)))
        .limit(1);
    return existing !== undefined && isTerminalRunStatus(existing.status);
}

function errorText(error: unknown): string {
    return error instanceof Error && error.message ? error.message : String(error);
}

async function processDueJob(deps: SchedulerDeps, jobId: number, now: Date): Promise<JobOutcome> {
    return deps.db.transaction(async tx => {
        const [job] = await tx
            .select()
            .from(schedulerJobs)
            .where(
                and(
                    eq(schedulerJobs.id, jobId),
                    eq(schedulerJobs.status, "active"),
                    lte(schedulerJobs.nextRunAt, now)
                )
            )
            .for("update", { skipLocked: true });
        // Another worker holds it, or it stopped being due since the scan.
        if (!job?.nextRunAt) return { kind: "none" } as const;

        const schedule = scheduleOfRow(job);
        const decision = decideSlot({
            schedule,
            slot: job.nextRunAt,
            now,
            policy: job.missedRunPolicy,
            // Never tighter than the loop can keep: a grace shorter than the
            // gap between two passes would call every slot missed.
            graceMs: Math.max(job.misfireGraceSeconds * 1000, deps.config.minMisfireGraceMs),
        });

        let outcome: JobOutcome;
        // Was the slot found already taken, by a run this tick did not create?
        let foundTaken = false;
        if (decision.action === "run") {
            const created = await insertRunWithDispatch(
                tx,
                job,
                {
                    scheduledInstant: decision.scheduledInstant,
                    trigger: decision.trigger,
                    missedSlots: decision.missedSlots,
                },
                now
            );
            if (created) {
                outcome = {
                    kind: "run",
                    run: created.run,
                    dispatchId: created.dispatchId,
                    lagMs: Math.max(0, now.getTime() - decision.scheduledInstant.getTime()),
                };
            } else {
                // The slot already has a run: a run-now for this very instant,
                // or the run from before the job was pointed back at it. It is
                // taken; the schedule still moves on.
                outcome = { kind: "slot_taken" };
                foundTaken = true;
            }
        } else {
            const skipped = await insertSkippedRun(
                tx,
                job,
                {
                    scheduledInstant: decision.scheduledInstant,
                    missedSlots: decision.missedSlots,
                },
                now
            );
            outcome = { kind: "skipped", subapp: job.subapp, missedSlots: decision.missedSlots };
            foundTaken = skipped === null;
        }

        // A one-time job is done once its slot is taken and the run in it has
        // ended. A slot this tick skipped is ended as it is recorded. A slot
        // found taken may hold a run that is already over, and then nothing
        // later would close the job: close it here. If that run is still
        // going, it closes the job when it ends (see endRunInTx).
        const completed =
            schedule.kind === "once" &&
            (foundTaken
                ? await slotRunHasEnded(tx, job.id, decision.scheduledInstant)
                : decision.action === "skip");

        await tx
            .update(schedulerJobs)
            .set({
                nextRunAt: decision.nextRunAt,
                ...(completed ? { status: "completed" as const, completedAt: now } : {}),
                updatedAt: now,
            })
            .where(eq(schedulerJobs.id, job.id));
        return outcome;
    });
}

/** Pause a job the tick cannot evaluate, keeping the reason on the row. */
async function quarantineJob(
    deps: SchedulerDeps,
    jobId: number,
    reason: string,
    now: Date
): Promise<string | null> {
    const [paused] = await deps.db
        .update(schedulerJobs)
        .set({ status: "paused", lastError: reason.slice(0, 2000), updatedAt: now })
        .where(and(eq(schedulerJobs.id, jobId), eq(schedulerJobs.status, "active")))
        .returning({ subapp: schedulerJobs.subapp });
    return paused?.subapp ?? null;
}

export async function runSchedulerTick(
    deps: SchedulerDeps,
    options: {
        batchSize?: number;
        /** Jobs to leave out of this pass (ones that just failed, and are backing off). */
        excludeJobIds?: readonly number[];
    } = {}
): Promise<TickResult> {
    const startedAt = Date.now();
    const now = deps.clock.now();
    const result: TickResult = {
        due: 0,
        runsCreated: 0,
        slotsSkipped: 0,
        jobsPaused: 0,
        advanced: 0,
        failedJobIds: [],
        deferredJobIds: [],
        dispatchIds: [],
    };

    const exclude = options.excludeJobIds ?? [];
    const candidates = await deps.db
        .select({ id: schedulerJobs.id })
        .from(schedulerJobs)
        .where(
            and(
                eq(schedulerJobs.status, "active"),
                lte(schedulerJobs.nextRunAt, now),
                exclude.length > 0 ? notInArray(schedulerJobs.id, [...exclude]) : undefined
            )
        )
        .orderBy(asc(schedulerJobs.nextRunAt), asc(schedulerJobs.id))
        .limit(options.batchSize ?? deps.config.tickBatchSize);
    result.due = candidates.length;

    for (const { id } of candidates) {
        try {
            const outcome = await processDueJob(deps, id, now);
            if (outcome.kind === "none") result.deferredJobIds.push(id);
            else result.advanced += 1;
            if (outcome.kind === "run") {
                result.runsCreated += 1;
                result.dispatchIds.push(outcome.dispatchId);
                deps.emit({
                    type: "run.created",
                    subapp: outcome.run.subapp,
                    trigger: outcome.run.trigger,
                    lagMs: outcome.lagMs,
                });
                deps.logger.info(
                    {
                        traceId: outcome.run.traceId,
                        jobId: outcome.run.jobId,
                        runId: outcome.run.id,
                        companyId: outcome.run.companyId.toString(),
                        scheduledInstant: outcome.run.scheduledInstant.toISOString(),
                        trigger: outcome.run.trigger,
                        missedSlots: outcome.run.missedSlots,
                    },
                    "scheduler created a run"
                );
            } else if (outcome.kind === "skipped") {
                result.slotsSkipped += 1;
                deps.emit({
                    type: "slot.skipped",
                    subapp: outcome.subapp,
                    missedSlots: outcome.missedSlots,
                });
            }
        } catch (error) {
            if (error instanceof InvalidScheduleError) {
                const reason = `The scheduler could not evaluate this job's schedule: ${error.message}`;
                const subapp = await quarantineJob(deps, id, reason, now).catch(() => null);
                if (subapp !== null) {
                    result.jobsPaused += 1;
                    result.advanced += 1;
                    deps.emit({ type: "job.paused", subapp, reason: "invalid_schedule" });
                } else {
                    // The pause itself did not take: the job is still due.
                    result.failedJobIds.push(id);
                }
                deps.logger.error({ jobId: id, error: error.message }, "scheduler paused a job");
                continue;
            }
            // A transient failure (a dropped connection, a lock timeout): the
            // transaction rolled back, the job is still due, the next tick retries.
            result.failedJobIds.push(id);
            deps.logger.error(
                { jobId: id, error: errorText(error) },
                "scheduler tick failed for a job; it stays due"
            );
        }
    }

    deps.emit({
        type: "tick",
        due: result.due,
        runsCreated: result.runsCreated,
        slotsSkipped: result.slotsSkipped,
        durationMs: Date.now() - startedAt,
    });
    return result;
}
