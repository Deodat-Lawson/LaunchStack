/**
 * Runs and their child tasks: the state machine.
 *
 *   queued ─claim─▶ running ─save plan─▶ waiting_for_children ─▶ (finish)
 *                      └──────────────── finish ────────────────▶ terminal
 *
 * Every transition is one statement or one short transaction guarded on the
 * state it expects, so a step Inngest runs twice, a duplicate delivery, or a
 * worker that lost its claim changes nothing:
 *
 * - `claimRun` moves queued → running and records the claimant's token. The
 *   same token claiming again gets the run back (a replayed step); any other
 *   token is refused.
 * - Later writes require that token and a non-terminal status.
 * - A child task has the same shape: pending → running under a token, then
 *   its own outcome. A child whose parent stopped waiting is marked timed out
 *   and may still record what it really did afterwards (`late`).
 *
 * No model call or network call happens inside any transaction here.
 */
import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";

import { SchedulerNotFoundError, SchedulerStateError } from "./errors";
import type { SchedulerDeps, SchedulerExecutor, SchedulerTx } from "./ports";
import {
    toChildTask,
    toRun,
    type SchedulerChildTask,
    type SchedulerRun,
    type SchedulerRunWithChildren,
} from "./records";
import {
    ACTIVE_RUN_STATUSES,
    RUN_STATUSES,
    schedulerChildTasks,
    schedulerDispatches,
    schedulerJobs,
    schedulerRuns,
    type RunStatus,
    type RunTrigger,
    type SchedulerChildTaskRow,
    type SchedulerJobRow,
    type SchedulerRunRow,
} from "./schema";
import type { JsonObject, JsonValue, MissingChild, TokenUsage } from "./types";

const ACTIVE: readonly RunStatus[] = ACTIVE_RUN_STATUSES;

export function isTerminalRunStatus(status: RunStatus): boolean {
    return !ACTIVE.includes(status);
}

/** The Inngest event id of a dispatch. Fixed once written; unique for all time. */
export function newDispatchEventId(runId: number, generation: number): string {
    return `scheduler.run.${runId}.${generation}.${randomUUID()}`;
}

// ─── Creating runs ───────────────────────────────────────────────────────────

export interface NewRun {
    scheduledInstant: Date;
    trigger: RunTrigger;
    missedSlots: number;
    input?: JsonObject;
}

export interface CreatedRun {
    run: SchedulerRunRow;
    dispatchId: number;
}

/**
 * Insert a run for a slot together with its pending dispatch. Returns null
 * when the slot already has a run: the unique key on (job, scheduled instant)
 * is what makes a slot run once, however many ticks see it.
 */
export async function insertRunWithDispatch(
    tx: SchedulerTx,
    job: SchedulerJobRow,
    run: NewRun,
    now: Date
): Promise<CreatedRun | null> {
    const [inserted] = await tx
        .insert(schedulerRuns)
        .values({
            companyId: job.companyId,
            jobId: job.id,
            scheduledInstant: run.scheduledInstant,
            trigger: run.trigger,
            status: "queued",
            missedSlots: run.missedSlots,
            subapp: job.subapp,
            workflow: job.workflow,
            input: run.input ?? job.input,
            allowPartialResults: job.allowPartialResults,
            runTimeoutSeconds: job.runTimeoutSeconds,
            childTimeoutSeconds: job.childTimeoutSeconds,
            createdBy: job.createdBy,
            traceId: randomUUID(),
            createdAt: now,
            updatedAt: now,
        })
        .onConflictDoNothing({ target: [schedulerRuns.jobId, schedulerRuns.scheduledInstant] })
        .returning();
    if (!inserted) return null;
    const [dispatch] = await tx
        .insert(schedulerDispatches)
        .values({
            companyId: job.companyId,
            runId: inserted.id,
            generation: 0,
            eventId: newDispatchEventId(inserted.id, 0),
            status: "pending",
            nextAttemptAt: now,
            createdAt: now,
            updatedAt: now,
        })
        .returning({ id: schedulerDispatches.id });
    return { run: inserted, dispatchId: dispatch!.id };
}

/** Record a slot the missed-run policy skipped. Null when the slot already has a row. */
export async function insertSkippedRun(
    tx: SchedulerTx,
    job: SchedulerJobRow,
    slot: { scheduledInstant: Date; missedSlots: number },
    now: Date
): Promise<SchedulerRunRow | null> {
    const [inserted] = await tx
        .insert(schedulerRuns)
        .values({
            companyId: job.companyId,
            jobId: job.id,
            scheduledInstant: slot.scheduledInstant,
            trigger: "schedule",
            status: "skipped",
            missedSlots: slot.missedSlots,
            subapp: job.subapp,
            workflow: job.workflow,
            input: job.input,
            allowPartialResults: job.allowPartialResults,
            runTimeoutSeconds: job.runTimeoutSeconds,
            childTimeoutSeconds: job.childTimeoutSeconds,
            createdBy: job.createdBy,
            traceId: randomUUID(),
            errorCode: "missed",
            errorMessage: "The slot was found overdue and the job's policy is to skip it",
            finishedAt: now,
            createdAt: now,
            updatedAt: now,
        })
        .onConflictDoNothing({ target: [schedulerRuns.jobId, schedulerRuns.scheduledInstant] })
        .returning();
    return inserted ?? null;
}

/**
 * Start a run of a job now, outside its schedule. `at` names the slot: the
 * same `at` twice returns the first run, so a retried request cannot start
 * two. The job's own schedule is not touched.
 */
export async function createManualRun(
    deps: SchedulerDeps,
    args: { companyId: bigint; jobId: number; at?: Date; input?: JsonObject }
): Promise<{ run: SchedulerRun; created: boolean; dispatchId: number | null }> {
    const now = deps.clock.now();
    const at = args.at ?? now;
    if (Number.isNaN(at.getTime())) throw new SchedulerStateError("at must be a valid date");
    return deps.db.transaction(async tx => {
        const [job] = await tx
            .select()
            .from(schedulerJobs)
            .where(
                and(eq(schedulerJobs.id, args.jobId), eq(schedulerJobs.companyId, args.companyId))
            )
            .for("update");
        if (!job) throw new SchedulerNotFoundError("job", args.jobId);
        if (job.status !== "active" && job.status !== "paused") {
            throw new SchedulerStateError(`A ${job.status} job cannot be run`);
        }
        const created = await insertRunWithDispatch(
            tx,
            job,
            { scheduledInstant: at, trigger: "manual", missedSlots: 0, input: args.input },
            now
        );
        if (created) {
            return { run: toRun(created.run), created: true, dispatchId: created.dispatchId };
        }
        const [existing] = await tx
            .select()
            .from(schedulerRuns)
            .where(and(eq(schedulerRuns.jobId, job.id), eq(schedulerRuns.scheduledInstant, at)))
            .limit(1);
        return { run: toRun(existing!), created: false, dispatchId: null };
    });
}

// ─── Reading ─────────────────────────────────────────────────────────────────

export async function getRun(
    deps: SchedulerDeps,
    companyId: bigint,
    runId: number
): Promise<SchedulerRunWithChildren | null> {
    const [row] = await deps.db
        .select()
        .from(schedulerRuns)
        .where(and(eq(schedulerRuns.id, runId), eq(schedulerRuns.companyId, companyId)))
        .limit(1);
    if (!row) return null;
    return { ...toRun(row), children: await listChildTasks(deps.db, row.id) };
}

export async function listChildTasks(
    db: SchedulerExecutor,
    runId: number
): Promise<SchedulerChildTask[]> {
    const rows = await db
        .select()
        .from(schedulerChildTasks)
        .where(eq(schedulerChildTasks.runId, runId))
        .orderBy(asc(schedulerChildTasks.position), asc(schedulerChildTasks.id));
    return rows.map(toChildTask);
}

export interface ListRunsInput {
    companyId: bigint;
    jobId?: number;
    status?: RunStatus;
    /** Return runs with an id lower than this (newest first pages). */
    beforeId?: number;
    limit?: number;
}

export async function listRuns(deps: SchedulerDeps, input: ListRunsInput): Promise<SchedulerRun[]> {
    if (input.status !== undefined && !RUN_STATUSES.includes(input.status)) {
        throw new SchedulerStateError(`status must be one of ${RUN_STATUSES.join(", ")}`);
    }
    const limit = Math.min(Math.max(1, Math.trunc(input.limit ?? 50)), 200);
    const rows = await deps.db
        .select()
        .from(schedulerRuns)
        .where(
            and(
                eq(schedulerRuns.companyId, input.companyId),
                input.jobId === undefined ? undefined : eq(schedulerRuns.jobId, input.jobId),
                input.status === undefined ? undefined : eq(schedulerRuns.status, input.status),
                input.beforeId === undefined ? undefined : lt(schedulerRuns.id, input.beforeId)
            )
        )
        .orderBy(desc(schedulerRuns.id))
        .limit(limit);
    return rows.map(toRun);
}

/** A run by id with no workspace filter. For the worker, which is handed ids it created. */
export async function loadRunRow(
    db: SchedulerExecutor,
    runId: number
): Promise<SchedulerRunRow | null> {
    const [row] = await db.select().from(schedulerRuns).where(eq(schedulerRuns.id, runId)).limit(1);
    return row ?? null;
}

export async function loadChildTaskRow(
    db: SchedulerExecutor,
    taskId: number
): Promise<SchedulerChildTaskRow | null> {
    const [row] = await db
        .select()
        .from(schedulerChildTasks)
        .where(eq(schedulerChildTasks.id, taskId))
        .limit(1);
    return row ?? null;
}

// ─── Claiming a run ──────────────────────────────────────────────────────────

export type ClaimRunResult =
    | { claimed: true; run: SchedulerRunRow; resumed: boolean }
    | {
          claimed: false;
          reason: "not_found" | "already_claimed" | "terminal";
          status?: RunStatus;
      };

/**
 * queued → running, owned by `claimToken`. The deadline starts here.
 * A second delivery of the same run finds it claimed and is refused; the
 * owner claiming again (a replayed step) gets the run back unchanged.
 */
export async function claimRun(
    deps: SchedulerDeps,
    args: { runId: number; claimToken: string }
): Promise<ClaimRunResult> {
    const now = deps.clock.now();
    const [claimed] = await deps.db
        .update(schedulerRuns)
        .set({
            status: "running",
            claimToken: args.claimToken,
            startedAt: now,
            deadlineAt: sql`${now.toISOString()}::timestamptz + make_interval(secs => ${schedulerRuns.runTimeoutSeconds})`,
            updatedAt: now,
        })
        .where(and(eq(schedulerRuns.id, args.runId), eq(schedulerRuns.status, "queued")))
        .returning();
    if (claimed) {
        deps.emit({
            type: "run.claimed",
            subapp: claimed.subapp,
            queuedMs: Math.max(0, now.getTime() - claimed.createdAt.getTime()),
        });
        return { claimed: true, run: claimed, resumed: false };
    }
    const existing = await loadRunRow(deps.db, args.runId);
    if (!existing) return { claimed: false, reason: "not_found" };
    if (isTerminalRunStatus(existing.status)) {
        return { claimed: false, reason: "terminal", status: existing.status };
    }
    if (existing.claimToken === args.claimToken) {
        return { claimed: true, run: existing, resumed: true };
    }
    return { claimed: false, reason: "already_claimed", status: existing.status };
}

/** Record what was loaded for the run (definition and model). Fenced on the claim. */
export async function recordRunDefinition(
    deps: SchedulerDeps,
    args: {
        runId: number;
        claimToken: string;
        definitionVersion: string;
        definitionHash: string;
        modelId: string | null;
    }
): Promise<void> {
    await deps.db
        .update(schedulerRuns)
        .set({
            definitionVersion: args.definitionVersion.slice(0, 64),
            definitionHash: args.definitionHash.slice(0, 64),
            modelId: args.modelId ? args.modelId.slice(0, 200) : null,
            updatedAt: deps.clock.now(),
        })
        .where(
            and(
                eq(schedulerRuns.id, args.runId),
                eq(schedulerRuns.claimToken, args.claimToken),
                inArray(schedulerRuns.status, [...ACTIVE])
            )
        );
}

// ─── Saving a child-task plan ────────────────────────────────────────────────

export interface PlannedChild {
    /** Stable within the run. */
    childKey: string;
    title: string;
    instructions: string;
    input?: JsonObject;
    skills?: string[] | null;
    timeoutSeconds: number;
}

export type SavePlanResult =
    | { saved: true; children: SchedulerChildTaskRow[]; run: SchedulerRunRow; replayed: boolean }
    | { saved: false; reason: "not_found" | "lost_claim" | "terminal"; status?: RunStatus };

/**
 * Save the plan and its stable child ids, and mark the parent
 * `waiting_for_children`, in one transaction. Replaying it returns the plan
 * that was saved the first time — never a second, different one.
 */
export async function saveChildPlan(
    deps: SchedulerDeps,
    args: {
        runId: number;
        claimToken: string;
        children: PlannedChild[];
        usage?: TokenUsage | null;
    }
): Promise<SavePlanResult> {
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const [run] = await tx
            .select()
            .from(schedulerRuns)
            .where(eq(schedulerRuns.id, args.runId))
            .for("update");
        if (!run) return { saved: false, reason: "not_found" } as const;
        if (isTerminalRunStatus(run.status)) {
            return { saved: false, reason: "terminal", status: run.status } as const;
        }
        if (run.claimToken !== args.claimToken) {
            return { saved: false, reason: "lost_claim", status: run.status } as const;
        }
        if (run.status === "waiting_for_children") {
            const existing = await tx
                .select()
                .from(schedulerChildTasks)
                .where(eq(schedulerChildTasks.runId, run.id))
                .orderBy(asc(schedulerChildTasks.position));
            return { saved: true, children: existing, run, replayed: true } as const;
        }
        const inserted = await tx
            .insert(schedulerChildTasks)
            .values(
                args.children.map((child, position) => ({
                    companyId: run.companyId,
                    runId: run.id,
                    childKey: child.childKey,
                    position,
                    title: child.title,
                    instructions: child.instructions,
                    input: child.input ?? {},
                    skills: child.skills ?? null,
                    status: "pending" as const,
                    timeoutSeconds: child.timeoutSeconds,
                    createdAt: now,
                    updatedAt: now,
                }))
            )
            .returning();
        const [updated] = await tx
            .update(schedulerRuns)
            .set({
                status: "waiting_for_children",
                waitingSince: now,
                usage: args.usage ?? run.usage,
                updatedAt: now,
            })
            .where(eq(schedulerRuns.id, run.id))
            .returning();
        inserted.sort((a, b) => a.position - b.position);
        return { saved: true, children: inserted, run: updated!, replayed: false } as const;
    });
}

// ─── Child tasks ─────────────────────────────────────────────────────────────

export type ClaimChildResult =
    | { claimed: true; task: SchedulerChildTaskRow; run: SchedulerRunRow; resumed: boolean }
    | {
          claimed: false;
          reason: "not_found" | "already_claimed" | "finished" | "abandoned" | "run_ended";
          task?: SchedulerChildTaskRow;
      };

/**
 * pending → running, owned by `claimToken`. A child is not started when its
 * parent has already ended or has stopped waiting before it began: its result
 * could no longer be used.
 */
export async function claimChildTask(
    deps: SchedulerDeps,
    args: { taskId: number; claimToken: string }
): Promise<ClaimChildResult> {
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const [task] = await tx
            .select()
            .from(schedulerChildTasks)
            .where(eq(schedulerChildTasks.id, args.taskId))
            .for("update");
        if (!task) return { claimed: false, reason: "not_found" } as const;
        const run = await loadRunRow(tx, task.runId);
        if (!run) return { claimed: false, reason: "not_found" } as const;

        if (task.status === "pending") {
            if (isTerminalRunStatus(run.status)) {
                const [cancelled] = await tx
                    .update(schedulerChildTasks)
                    .set({
                        status: "cancelled",
                        errorCode: "run_ended",
                        errorMessage: `The run was already ${run.status} when the child was due to start`,
                        finishedAt: now,
                        updatedAt: now,
                    })
                    .where(eq(schedulerChildTasks.id, task.id))
                    .returning();
                return { claimed: false, reason: "run_ended", task: cancelled } as const;
            }
            const [claimed] = await tx
                .update(schedulerChildTasks)
                .set({
                    status: "running",
                    claimToken: args.claimToken,
                    attempts: task.attempts + 1,
                    startedAt: now,
                    updatedAt: now,
                })
                .where(eq(schedulerChildTasks.id, task.id))
                .returning();
            return { claimed: true, task: claimed!, run, resumed: false } as const;
        }
        if (task.claimToken === args.claimToken && owesOutcome(task)) {
            return { claimed: true, task, run, resumed: true } as const;
        }
        if (task.status === "running") {
            return { claimed: false, reason: "already_claimed", task } as const;
        }
        if (task.status === "timed_out" && task.claimToken === null) {
            return { claimed: false, reason: "abandoned", task } as const;
        }
        return { claimed: false, reason: "finished", task } as const;
    });
}

/**
 * Has this child started and not yet recorded what it did? True while it is
 * running, and also after its parent stopped waiting for it: that marks the
 * row `timed_out` but leaves `finished_at` empty until the child itself ends.
 */
export function owesOutcome(task: Pick<SchedulerChildTaskRow, "status" | "finishedAt">): boolean {
    return task.status === "running" || (task.status === "timed_out" && task.finishedAt === null);
}

export interface ChildOutcome {
    /** `timed_out`: the child ran out of its own time. */
    status: "succeeded" | "failed" | "timed_out";
    result?: JsonValue | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    usage?: TokenUsage | null;
    modelId?: string | null;
}

export type RecordChildResult =
    | { recorded: true; task: SchedulerChildTaskRow; late: boolean }
    | {
          recorded: false;
          reason: "not_found" | "lost_claim" | "finished";
          task?: SchedulerChildTaskRow;
      };

/**
 * Write a child's own outcome. Allowed while the child is running — and also
 * after its parent stopped waiting for it (`timed_out`, not yet finished):
 * the child then records what it really did and is flagged `late`. A
 * cancelled child, or one that already has its own outcome, is left as it is.
 */
export async function recordChildOutcome(
    deps: SchedulerDeps,
    args: { taskId: number; claimToken: string; outcome: ChildOutcome }
): Promise<RecordChildResult> {
    const now = deps.clock.now();
    const result = await deps.db.transaction(async tx => {
        const [task] = await tx
            .select()
            .from(schedulerChildTasks)
            .where(eq(schedulerChildTasks.id, args.taskId))
            .for("update");
        if (!task) return { recorded: false, reason: "not_found" } as const;
        if (task.claimToken !== args.claimToken) {
            return { recorded: false, reason: "lost_claim", task } as const;
        }
        if (!owesOutcome(task)) {
            return { recorded: false, reason: "finished", task } as const;
        }
        const run = await loadRunRow(tx, task.runId);
        const late = task.status === "timed_out" || (run ? isTerminalRunStatus(run.status) : true);
        const [updated] = await tx
            .update(schedulerChildTasks)
            .set({
                status: args.outcome.status,
                result: args.outcome.result ?? null,
                errorCode: args.outcome.errorCode?.slice(0, 64) ?? null,
                errorMessage: args.outcome.errorMessage?.slice(0, 4000) ?? null,
                usage: args.outcome.usage ?? task.usage,
                modelId: args.outcome.modelId?.slice(0, 200) ?? task.modelId,
                late,
                finishedAt: now,
                updatedAt: now,
            })
            .where(eq(schedulerChildTasks.id, task.id))
            .returning();
        return { recorded: true, task: updated!, late, subapp: run?.subapp ?? "" } as const;
    });
    if (result.recorded) {
        deps.emit({
            type: "child.finished",
            subapp: result.subapp,
            status: result.task.status,
            late: result.late,
        });
        return { recorded: true, task: result.task, late: result.late };
    }
    return result;
}

/**
 * The parent stops waiting. Children that are still pending or running are
 * marked timed out (they may yet record their own outcome); every child is
 * returned as it now stands. Fenced on the parent's claim.
 */
export async function settleChildren(
    deps: SchedulerDeps,
    args: { runId: number; claimToken: string }
): Promise<
    | { settled: true; run: SchedulerRunRow; children: SchedulerChildTaskRow[] }
    | { settled: false; reason: "not_found" | "lost_claim" | "terminal"; run?: SchedulerRunRow }
> {
    const now = deps.clock.now();
    const outcome = await deps.db.transaction(async tx => {
        const [run] = await tx
            .select()
            .from(schedulerRuns)
            .where(eq(schedulerRuns.id, args.runId))
            .for("update");
        if (!run) return { settled: false, reason: "not_found" } as const;
        if (isTerminalRunStatus(run.status)) {
            return { settled: false, reason: "terminal", run } as const;
        }
        if (run.claimToken !== args.claimToken) {
            return { settled: false, reason: "lost_claim", run } as const;
        }
        const timedOut = await tx
            .update(schedulerChildTasks)
            .set({
                status: "timed_out",
                timedOutAt: now,
                errorCode: "timeout",
                errorMessage: "The parent stopped waiting before the child finished",
                updatedAt: now,
            })
            .where(
                and(
                    eq(schedulerChildTasks.runId, run.id),
                    inArray(schedulerChildTasks.status, ["pending", "running"])
                )
            )
            .returning({ id: schedulerChildTasks.id });
        const children = await tx
            .select()
            .from(schedulerChildTasks)
            .where(eq(schedulerChildTasks.runId, run.id))
            .orderBy(asc(schedulerChildTasks.position));
        return { settled: true, run, children, timedOut: timedOut.length } as const;
    });
    if (outcome.settled) {
        for (let i = 0; i < outcome.timedOut; i++) {
            deps.emit({
                type: "child.finished",
                subapp: outcome.run.subapp,
                status: "timed_out",
                late: false,
            });
        }
        return { settled: true, run: outcome.run, children: outcome.children };
    }
    return outcome;
}

/** The children a result has to do without, in plan order. */
export function missingChildren(children: readonly SchedulerChildTaskRow[]): MissingChild[] {
    const missing: MissingChild[] = [];
    for (const child of children) {
        if (child.status === "succeeded") continue;
        missing.push({
            childKey: child.childKey,
            title: child.title,
            status: child.status,
            reason:
                child.errorMessage ??
                (child.status === "timed_out"
                    ? "It did not finish in time"
                    : `It ended ${child.status}`),
        });
    }
    return missing;
}

// ─── Ending a run ────────────────────────────────────────────────────────────

export interface RunOutcome {
    status: Exclude<RunStatus, "queued" | "running" | "waiting_for_children" | "skipped">;
    result?: JsonValue | null;
    missing?: MissingChild[] | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    usage?: TokenUsage | null;
}

export type FinishRunResult =
    | { finished: true; run: SchedulerRunRow }
    | {
          finished: false;
          reason: "not_found" | "lost_claim" | "already_terminal" | "state_changed";
          run?: SchedulerRunRow;
      };

/**
 * Inside a transaction that holds the run row: write the terminal outcome,
 * end what the run no longer needs, and complete a one-time job.
 *
 * "A one-time job is marked complete after a terminal outcome": the job row
 * is updated here, in the same transaction as the run, so the two can never
 * disagree. Which run completes it is the run in the job's own slot, whoever
 * started it (see below). A recurring job is not touched at all: its next
 * run was computed when this slot was taken and stays what it was.
 *
 * The caller holds the job's row lock as well as the run's (`lockRunAndJob`).
 */
export async function endRunInTx(
    tx: SchedulerTx,
    run: SchedulerRunRow,
    outcome: RunOutcome,
    now: Date
): Promise<SchedulerRunRow> {
    const [updated] = await tx
        .update(schedulerRuns)
        .set({
            status: outcome.status,
            result: outcome.result ?? null,
            missing: outcome.missing && outcome.missing.length > 0 ? outcome.missing : null,
            errorCode: outcome.errorCode?.slice(0, 64) ?? null,
            errorMessage: outcome.errorMessage?.slice(0, 4000) ?? null,
            usage: outcome.usage ?? run.usage,
            finishedAt: now,
            updatedAt: now,
        })
        .where(eq(schedulerRuns.id, run.id))
        .returning();

    // A dispatch still waiting to be sent has nothing left to deliver.
    await tx
        .update(schedulerDispatches)
        .set({ status: "abandoned", updatedAt: now })
        .where(
            and(eq(schedulerDispatches.runId, run.id), eq(schedulerDispatches.status, "pending"))
        );

    if (outcome.status === "cancelled") {
        await tx
            .update(schedulerChildTasks)
            .set({
                status: "cancelled",
                errorCode: "run_cancelled",
                errorMessage: "The run was cancelled",
                finishedAt: now,
                updatedAt: now,
            })
            .where(
                and(
                    eq(schedulerChildTasks.runId, run.id),
                    inArray(schedulerChildTasks.status, ["pending", "running"])
                )
            );
    } else if (outcome.status === "timed_out" || outcome.status === "failed") {
        // Children the run never collected: they stop being waited for, and
        // one that is still working may record its own outcome later.
        await tx
            .update(schedulerChildTasks)
            .set({
                status: "timed_out",
                timedOutAt: now,
                errorCode: "timeout",
                errorMessage: "The run ended before the child finished",
                updatedAt: now,
            })
            .where(
                and(
                    eq(schedulerChildTasks.runId, run.id),
                    inArray(schedulerChildTasks.status, ["pending", "running"])
                )
            );
    }

    // A one-time job is done once two things have happened, in either order:
    // its slot was taken (the job is disarmed), and the run in that slot has
    // ended. This is the second of the two when the slot was taken first; the
    // tick handles the other order. "Its slot" is the job's instant as it
    // stands now, so a manual run for some other moment does not close the
    // job, and neither does the run of an instant the job has since been
    // moved away from. A paused job counts: pausing stops a job from firing,
    // it does not undo a run already under way.
    await tx
        .update(schedulerJobs)
        .set({ status: "completed", completedAt: now, updatedAt: now })
        .where(
            and(
                eq(schedulerJobs.id, run.jobId),
                eq(schedulerJobs.scheduleKind, "once"),
                inArray(schedulerJobs.status, ["active", "paused"]),
                isNull(schedulerJobs.nextRunAt),
                eq(schedulerJobs.runAt, run.scheduledInstant)
            )
        );
    return updated!;
}

/**
 * Lock a run for ending it: the job's row first, then the run's.
 *
 * Whether a one-time job is finished depends on both rows (is the job
 * disarmed, has the run in its slot ended), and two transactions decide it:
 * the tick, which holds the job's row while it takes a slot, and whatever
 * ends the run. Both take the job's lock first, so one always sees the
 * other's finished work instead of a half of it, and they cannot deadlock.
 */
async function lockRunAndJob(tx: SchedulerTx, runId: number): Promise<SchedulerRunRow | null> {
    const [ref] = await tx
        .select({ jobId: schedulerRuns.jobId })
        .from(schedulerRuns)
        .where(eq(schedulerRuns.id, runId))
        .limit(1);
    if (!ref) return null;
    await tx
        .select({ id: schedulerJobs.id })
        .from(schedulerJobs)
        .where(eq(schedulerJobs.id, ref.jobId))
        .for("update");
    const [run] = await tx
        .select()
        .from(schedulerRuns)
        .where(eq(schedulerRuns.id, runId))
        .for("update");
    return run ?? null;
}

/**
 * End a run. With a `claimToken`, only the claimant may end it (the worker's
 * path); without one, anyone holding the id may (the reconciler and
 * operators). A run that is already terminal is returned as it is.
 */
export async function finishRun(
    deps: SchedulerDeps,
    args: {
        runId: number;
        claimToken?: string;
        outcome: RunOutcome;
        /** End the run only if it is still in one of these states (the reconciler's guard). */
        onlyIfStatus?: readonly RunStatus[];
    }
): Promise<FinishRunResult> {
    const now = deps.clock.now();
    const result = await deps.db.transaction(async tx => {
        const run = await lockRunAndJob(tx, args.runId);
        if (!run) return { finished: false, reason: "not_found" } as const;
        if (isTerminalRunStatus(run.status)) {
            return { finished: false, reason: "already_terminal", run } as const;
        }
        if (args.claimToken !== undefined && run.claimToken !== args.claimToken) {
            return { finished: false, reason: "lost_claim", run } as const;
        }
        if (args.onlyIfStatus && !args.onlyIfStatus.includes(run.status)) {
            return { finished: false, reason: "state_changed", run } as const;
        }
        return { finished: true, run: await endRunInTx(tx, run, args.outcome, now) } as const;
    });
    if (result.finished) emitRunFinished(deps, result.run);
    return result;
}

export function emitRunFinished(deps: SchedulerDeps, run: SchedulerRunRow): void {
    deps.emit({
        type: "run.finished",
        subapp: run.subapp,
        status: run.status,
        durationMs:
            run.startedAt && run.finishedAt
                ? Math.max(0, run.finishedAt.getTime() - run.startedAt.getTime())
                : null,
    });
    deps.logger.info(
        {
            traceId: run.traceId,
            runId: run.id,
            jobId: run.jobId,
            companyId: run.companyId.toString(),
            subapp: run.subapp,
            workflow: run.workflow,
            status: run.status,
            errorCode: run.errorCode,
        },
        "scheduler run finished"
    );
}

/**
 * Cancel a run that has not finished. Its children are cancelled with it and
 * its undelivered dispatch is dropped. Returns the run as it now stands;
 * `cancelled` is false when it had already finished.
 */
export async function cancelRun(
    deps: SchedulerDeps,
    args: { companyId: bigint; runId: number; reason?: string }
): Promise<{ cancelled: boolean; run: SchedulerRun }> {
    const now = deps.clock.now();
    const result = await deps.db.transaction(async tx => {
        const run = await lockRunAndJob(tx, args.runId);
        // Another workspace's run is, to this caller, a run that does not exist.
        if (!run || run.companyId !== args.companyId) {
            throw new SchedulerNotFoundError("run", args.runId);
        }
        if (isTerminalRunStatus(run.status)) return { cancelled: false, run } as const;
        const reason = args.reason?.trim();
        const ended = await endRunInTx(
            tx,
            run,
            {
                status: "cancelled",
                errorCode: "cancelled",
                errorMessage: reason === undefined || reason === "" ? "Cancelled" : reason,
            },
            now
        );
        return { cancelled: true, run: ended } as const;
    });
    if (result.cancelled) emitRunFinished(deps, result.run);
    return { cancelled: result.cancelled, run: toRun(result.run) };
}

/** Counts of runs by status, for operators and the backlog gauges. */
export async function countRunsByStatus(deps: SchedulerDeps): Promise<Record<RunStatus, number>> {
    const rows = await deps.db
        .select({ status: schedulerRuns.status, runs: sql<number>`count(*)::int` })
        .from(schedulerRuns)
        .groupBy(schedulerRuns.status);
    const counts = Object.fromEntries(RUN_STATUSES.map(status => [status, 0])) as Record<
        RunStatus,
        number
    >;
    for (const row of rows) counts[row.status] = row.runs;
    return counts;
}
