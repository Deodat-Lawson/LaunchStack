/**
 * The scheduler tick: turn due jobs into runs.
 *
 * A pass walks the active jobs whose `next_run_at` is at or before now, in
 * slot order, each one once. For each, in its own transaction, it locks the
 * job row, decides what the due slot becomes (./schedule/misfire.ts), creates
 * the run with its pending dispatch, and moves the schedule on — a recurring
 * job to its next occurrence, a one-time job to disarmed. All of that commits
 * together or not at all, so a crash leaves either nothing or a complete,
 * deliverable run.
 *
 * Safe with any number of workers: the row lock is `FOR UPDATE SKIP LOCKED`
 * (a second worker moves on rather than waits), and a slot that two ticks
 * both reach is still one run, because (job, scheduled instant) is unique.
 *
 * Nothing a pass meets can hold it up or keep it from the jobs behind:
 *
 * - A row it cannot lock is stepped over, the job's and its workspace's
 *   alike. The workspace row is locked first, in the order a delete of the
 *   workspace takes its locks, so the two cannot deadlock.
 * - A job whose transaction fails stays due and the pass carries on.
 * - A job it cannot evaluate (a schedule edited by hand into nonsense) is
 *   paused with the reason.
 * - A pass walks forward from where the last page ended, so however many
 *   jobs it could not deal with, each due job is looked at once per round.
 * - A round takes one slot from each job. A job that is several slots behind
 *   is due again the moment it is moved on, and lies ahead in the walk; it is
 *   stepped over until the next round, so one workspace's backlog is never
 *   taken whole in front of a slot of another's that has only just come due.
 * - A job whose transaction fails for a reason of the database's (it is
 *   read-only, it is going away) is left alone for the shortest wait and
 *   tried again after it (see `createDueRuns` in ./service.ts), and the pass
 *   carries on past it like past any other: a pass never stops for what some
 *   jobs meet, which might be theirs alone. Only the first few failures of a
 *   pass are logged one by one; one line says how many more.
 */
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { company } from "@launchstack/store/schema";

import { InvalidScheduleError } from "./errors";
import type { SchedulerDeps, SchedulerTx } from "./ports";
import { scheduleOfRow } from "./records";
import { insertRunWithDispatch, insertSkippedRun, isTerminalRunStatus } from "./runs";
import { decideSlot } from "./schedule";
import { schedulerJobs, schedulerRuns, type SchedulerRunRow } from "./schema";
import { describeError, isDatabaseWideFault, storableText } from "./text";

/** Where a pass stopped in the walk over due jobs: the last job it looked at. */
export interface TickCursor {
    /** That job's `next_run_at` exactly as the database gave it, microseconds included. */
    nextRunAt: string;
    jobId: number;
    /**
     * Jobs this round has taken a slot from that were due again at once. They
     * lie ahead in the walk and are stepped over until the round ends.
     */
    taken?: ReadonlySet<number>;
}

export interface TickResult {
    /**
     * Due jobs this pass looked at, each counted once, including ones it left
     * alone because they are backing off.
     */
    due: number;
    runsCreated: number;
    slotsSkipped: number;
    jobsPaused: number;
    /**
     * Jobs this tick dealt with: their schedule moved on (a run, a slot found
     * taken, a skip) or they were paused.
     */
    advanced: number;
    /** Jobs whose transaction failed. They are still due. */
    failedJobIds: number[];
    /** Those of `failedJobIds` that failed because of the database as a whole, not the job. */
    databaseFaultJobIds: number[];
    /** Jobs another session held, or that stopped being due between the scan and the lock. */
    deferredJobIds: number[];
    /** For each of `deferredJobIds`, in the same order, the slot it was due for (`next_run_at` as text). */
    deferredSlots: string[];
    /**
     * Set when every job this pass tried failed for a reason of the
     * database's (it is read-only, unreachable, its schema is not this
     * build's): that reason, in words. The jobs are all still due.
     */
    databaseFault: string | null;
    /** Dispatch rows written by this tick, to deliver after commit. */
    dispatchIds: number[];
    /**
     * There is more this process could do at once: the pass stopped at its
     * budget before the end of the due jobs, or a job it advanced is due
     * again already (several of its slots have passed). Without this the
     * next pass waits out the interval.
     */
    more: boolean;
    /** Set when the pass stopped at its budget: where the next one should carry on. */
    cursor: TickCursor | null;
}

type JobOutcome =
    | { kind: "none" }
    | {
          kind: "advanced";
          runs: { run: SchedulerRunRow; dispatchId: number; lagMs: number }[];
          skipped: { subapp: string; missedSlots: number }[];
          /** The job's next slot has already passed as well. */
          stillDue: boolean;
      };

/** Has the run already in this slot ended? False when the slot has no run. */
async function slotRunHasEnded(tx: SchedulerTx, jobId: number, slot: Date): Promise<boolean> {
    const [existing] = await tx
        .select({ status: schedulerRuns.status })
        .from(schedulerRuns)
        .where(and(eq(schedulerRuns.jobId, jobId), eq(schedulerRuns.scheduledInstant, slot)))
        .limit(1);
    return existing !== undefined && isTerminalRunStatus(existing.status);
}

/** Failed jobs a pass logs one by one; the rest are one line. */
const FAILURES_LOGGED_PER_PASS = 3;
/** Jobs one round remembers having taken a slot from; past this they are simply met again. */
const MAX_TAKEN_PER_ROUND = 200_000;

/**
 * How many slots one visit may deal with. Only a skip is followed by another
 * decision in the same transaction: the slot the schedule resumes at is, by
 * construction, not missed, and leaving it for a later pass could find it
 * late and skip it too.
 */
const MAX_DECISIONS_PER_VISIT = 3;

async function processDueJob(
    deps: SchedulerDeps,
    candidate: { id: number; companyId: bigint },
    lateAsOf: Date | undefined
): Promise<JobOutcome> {
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        // The workspace's row first, then the job's: the order a delete of
        // the workspace takes them in. A workspace row that something holds
        // (or that is being deleted) is stepped over like a held job row; the
        // run's foreign key would otherwise wait on it with the job locked.
        const [workspace] = await tx
            .select({ id: company.id })
            .from(company)
            .where(eq(company.id, Number(candidate.companyId)))
            .for("key share", { skipLocked: true });
        if (!workspace) return { kind: "none" } as const;

        const [job] = await tx
            .select()
            .from(schedulerJobs)
            .where(
                and(
                    eq(schedulerJobs.id, candidate.id),
                    eq(schedulerJobs.status, "active"),
                    lte(schedulerJobs.nextRunAt, now)
                )
            )
            .for("update", { skipLocked: true });
        // Another worker holds it, or it stopped being due since the scan.
        if (!job?.nextRunAt) return { kind: "none" } as const;

        const schedule = scheduleOfRow(job);
        // Never tighter than the loop can keep: a grace shorter than the gap
        // between two passes would call every slot missed.
        const graceMs = Math.max(job.misfireGraceSeconds * 1000, deps.config.minMisfireGraceMs);
        const outcome: Extract<JobOutcome, { kind: "advanced" }> = {
            kind: "advanced",
            runs: [],
            skipped: [],
            stillDue: false,
        };

        let slot: Date | null = job.nextRunAt;
        let completed = false;
        for (let decisions = 0; slot !== null && decisions < MAX_DECISIONS_PER_VISIT; decisions++) {
            const decision = decideSlot({
                schedule,
                slot,
                now,
                lateAsOf,
                policy: job.missedRunPolicy,
                graceMs,
            });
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
                    outcome.runs.push({
                        run: created.run,
                        dispatchId: created.dispatchId,
                        lagMs: Math.max(0, now.getTime() - decision.scheduledInstant.getTime()),
                    });
                } else {
                    // The slot already has a run: a run-now for this very
                    // instant, or the run from before the job was pointed
                    // back at it. It is taken; the schedule still moves on.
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
                outcome.skipped.push({ subapp: job.subapp, missedSlots: decision.missedSlots });
                foundTaken = skipped === null;
            }

            // A one-time job is done once its slot is taken and the run in it
            // has ended. A slot this tick skipped is ended as it is recorded.
            // A slot found taken may hold a run that is already over, and
            // then nothing later would close the job: close it here. If that
            // run is still going, it closes the job when it ends (see
            // endRunInTx).
            if (schedule.kind === "once") {
                completed = foundTaken
                    ? await slotRunHasEnded(tx, job.id, decision.scheduledInstant)
                    : decision.action === "skip";
            }
            slot = decision.nextRunAt;
            if (decision.action !== "skip" || slot === null || slot.getTime() > now.getTime()) {
                break;
            }
        }

        outcome.stillDue = slot !== null && slot.getTime() <= now.getTime();
        await tx
            .update(schedulerJobs)
            .set({
                nextRunAt: slot,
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
        .set({
            status: "paused",
            lastError: storableText(reason).slice(0, 2000),
            updatedAt: now,
        })
        .where(and(eq(schedulerJobs.id, jobId), eq(schedulerJobs.status, "active")))
        .returning({ subapp: schedulerJobs.subapp });
    return paused?.subapp ?? null;
}

export interface TickOptions {
    /** Rows read per page of the walk. Default: the configured batch size. */
    batchSize?: number;
    /** Jobs to leave alone in this pass (ones that failed, and are backing off). */
    leaveAlone?: (jobId: number) => boolean;
    /** Carry on from where an earlier pass stopped at its budget. */
    after?: TickCursor | null;
    /** The moment lateness is judged at; see `decideSlot`. Default: now. */
    lateAsOf?: Date;
    /** Jobs one pass may try before it stops and reports `more`. */
    maxJobs?: number;
    /** How long one pass may work, on the wall clock, before it stops and reports `more`. */
    maxMs?: number;
}

export async function runSchedulerTick(
    deps: SchedulerDeps,
    options: TickOptions = {}
): Promise<TickResult> {
    const startedAt = performance.now();
    const now = deps.clock.now();
    const result: TickResult = {
        due: 0,
        runsCreated: 0,
        slotsSkipped: 0,
        jobsPaused: 0,
        advanced: 0,
        failedJobIds: [],
        databaseFaultJobIds: [],
        deferredJobIds: [],
        deferredSlots: [],
        databaseFault: null,
        dispatchIds: [],
        more: false,
        cursor: null,
    };
    const pageSize = options.batchSize ?? deps.config.tickBatchSize;
    const maxJobs = options.maxJobs ?? deps.config.tickPassMaxJobs;
    const maxMs = options.maxMs ?? deps.config.tickPassMaxMs;
    let cursor: { nextRunAt: string; jobId: number } | null = options.after
        ? { nextRunAt: options.after.nextRunAt, jobId: options.after.jobId }
        : null;
    /** Jobs this round took a slot from that are due again: for the next round. */
    const taken = new Set<number>(options.after?.taken ?? []);
    let tried = 0;
    let stillDue = false;
    let failuresLogged = 0;
    let lastFailure: string | null = null;
    let lastDatabaseFault: string | null = null;

    for (;;) {
        const page: {
            id: number;
            companyId: bigint;
            /** As text: a JavaScript date would drop the microseconds, and the walk would not move past the row. */
            nextRunAt: string;
        }[] = await deps.db
            .select({
                id: schedulerJobs.id,
                companyId: schedulerJobs.companyId,
                nextRunAt: sql<string>`${schedulerJobs.nextRunAt}::text`,
            })
            .from(schedulerJobs)
            .where(
                and(
                    eq(schedulerJobs.status, "active"),
                    lte(schedulerJobs.nextRunAt, now),
                    cursor === null
                        ? undefined
                        : sql`(${schedulerJobs.nextRunAt}, ${schedulerJobs.id}) > (${cursor.nextRunAt}::timestamptz, ${cursor.jobId})`
                )
            )
            .orderBy(asc(schedulerJobs.nextRunAt), asc(schedulerJobs.id))
            .limit(pageSize);

        for (const candidate of page) {
            cursor = { nextRunAt: candidate.nextRunAt, jobId: candidate.id };
            // It has given this round its slot; its next one waits for the next round.
            if (taken.has(candidate.id)) continue;
            result.due += 1;
            if (options.leaveAlone?.(candidate.id)) continue;
            tried += 1;
            try {
                const outcome = await processDueJob(deps, candidate, options.lateAsOf);
                if (outcome.kind === "none") {
                    result.deferredJobIds.push(candidate.id);
                    result.deferredSlots.push(candidate.nextRunAt);
                    continue;
                }
                result.advanced += 1;
                if (outcome.stillDue) {
                    stillDue = true;
                    if (taken.size < MAX_TAKEN_PER_ROUND) taken.add(candidate.id);
                }
                for (const created of outcome.runs) {
                    result.runsCreated += 1;
                    result.dispatchIds.push(created.dispatchId);
                    deps.emit({
                        type: "run.created",
                        subapp: created.run.subapp,
                        trigger: created.run.trigger,
                        lagMs: created.lagMs,
                    });
                    deps.logger.info(
                        {
                            traceId: created.run.traceId,
                            jobId: created.run.jobId,
                            runId: created.run.id,
                            companyId: created.run.companyId.toString(),
                            scheduledInstant: created.run.scheduledInstant.toISOString(),
                            trigger: created.run.trigger,
                            missedSlots: created.run.missedSlots,
                        },
                        "scheduler created a run"
                    );
                }
                for (const skipped of outcome.skipped) {
                    result.slotsSkipped += 1;
                    deps.emit({
                        type: "slot.skipped",
                        subapp: skipped.subapp,
                        missedSlots: skipped.missedSlots,
                    });
                }
            } catch (error) {
                if (error instanceof InvalidScheduleError) {
                    const reason = `The scheduler could not evaluate this job's schedule: ${error.message}`;
                    const subapp = await quarantineJob(deps, candidate.id, reason, now).catch(
                        () => null
                    );
                    if (subapp !== null) {
                        result.jobsPaused += 1;
                        result.advanced += 1;
                        deps.emit({ type: "job.paused", subapp, reason: "invalid_schedule" });
                        deps.logger.error(
                            { jobId: candidate.id, error: error.message },
                            "scheduler paused a job"
                        );
                    } else {
                        // The pause itself did not take: the job is still due.
                        result.failedJobIds.push(candidate.id);
                        deps.logger.error(
                            { jobId: candidate.id, error: error.message },
                            "scheduler could not pause a job whose schedule it cannot evaluate; it stays due"
                        );
                    }
                    continue;
                }
                // The transaction rolled back, the job is still due, and a
                // later pass tries it again.
                result.failedJobIds.push(candidate.id);
                const reason = describeError(error);
                lastFailure = reason;
                if (isDatabaseWideFault(error)) {
                    result.databaseFaultJobIds.push(candidate.id);
                    lastDatabaseFault = reason;
                }
                if (failuresLogged < FAILURES_LOGGED_PER_PASS) {
                    failuresLogged += 1;
                    deps.logger.error(
                        { jobId: candidate.id, error: reason },
                        "scheduler tick failed for a job; it stays due"
                    );
                }
            }
        }

        // The end of what is due: the next round starts from the top.
        if (page.length < pageSize) {
            cursor = null;
            break;
        }
        // The budget: stop here, and say where.
        if (tried >= maxJobs || performance.now() - startedAt >= maxMs) break;
    }

    const unlogged = result.failedJobIds.slice(failuresLogged);
    if (unlogged.length > 0) {
        deps.logger.error(
            { jobs: unlogged.length, jobIds: unlogged.slice(0, 20), error: lastFailure },
            "scheduler tick failed for more jobs; they stay due"
        );
    }
    if (tried > 0 && result.databaseFaultJobIds.length === tried) {
        result.databaseFault = lastDatabaseFault;
    }

    // A round that is not over carries what it has taken with it; one that is
    // over starts the next with nothing, and every job is met afresh. A round
    // that took a slot from jobs that are due again is followed at once by
    // the next, whether or not the pass that ended it moved any job on: it
    // may have met nothing but jobs the round had already taken from.
    result.cursor = cursor === null ? null : { ...cursor, taken };
    result.more = cursor !== null || stillDue || taken.size > 0;
    deps.emit({
        type: "tick",
        due: result.due,
        runsCreated: result.runsCreated,
        slotsSkipped: result.slotsSkipped,
        durationMs: Math.round(performance.now() - startedAt),
    });
    return result;
}
