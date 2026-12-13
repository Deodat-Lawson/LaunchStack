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
import { ValidationError } from "@launchstack/runtime";

import { assertCompanyId, assertRowId } from "./checks";
import { SchedulerNotFoundError, SchedulerStateError } from "./errors";
import type { SchedulerDeps, SchedulerExecutor, SchedulerTx } from "./ports";
import {
    toChildTask,
    toRun,
    withChildren,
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
import {
    isJsonObject,
    isLockTimeout,
    jsonWithin,
    misfitText,
    readableFailure,
    storableJson,
    storableText,
    storableTextOrNull,
} from "./text";
import {
    addUsage,
    type JsonObject,
    type JsonValue,
    type MissingChild,
    type TokenUsage,
} from "./types";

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

/** The earliest and latest instant a run may be for; the same bounds a one-time schedule has. */
const EARLIEST_INSTANT_MS = Date.UTC(2000, 0, 1);
const LATEST_INSTANT_MS = Date.UTC(2200, 0, 1);

/**
 * Start a run of a job now, outside its schedule. `at` names the slot: the
 * same `at` twice returns the first run, so a retried request cannot start
 * two. The job's own schedule is not touched.
 *
 * A one-time job that has completed can still be run this way — that is how
 * its work is done again after a run that failed, or a slot that was skipped
 * — and stays completed. An archived job cannot.
 */
export async function createManualRun(
    deps: SchedulerDeps,
    args: { companyId: bigint; jobId: number; at?: Date; input?: JsonObject }
): Promise<{ run: SchedulerRun; created: boolean; dispatchId: number | null }> {
    assertCompanyId(args.companyId);
    assertRowId(args.jobId, "jobId");
    const now = deps.clock.now();
    const at = args.at ?? now;
    if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
        throw new ValidationError("at must be a valid date", { field: "at" });
    }
    if (at.getTime() < EARLIEST_INSTANT_MS || at.getTime() > LATEST_INSTANT_MS) {
        throw new ValidationError("at must be between 2000 and 2200", { field: "at" });
    }
    let input: JsonObject | undefined;
    if (args.input !== undefined) {
        const given: unknown = args.input;
        if (!isJsonObject(given)) {
            throw new ValidationError("input must be a JSON object", { field: "input" });
        }
        const fitted = jsonWithin(given, deps.config.limits.maxInputBytes);
        if (!fitted.fits) {
            throw new ValidationError(
                misfitText("input", fitted.why, deps.config.limits.maxInputBytes),
                { field: "input" }
            );
        }
        // What is stored is the value as JSON. A Date, a URL or anything
        // else with a `toJSON` of its own is an object here and something
        // else there.
        if (!isJsonObject(fitted.value)) {
            throw new ValidationError("input must be a JSON object", { field: "input" });
        }
        input = fitted.value;
    }
    return deps.db.transaction(async tx => {
        const [job] = await tx
            .select()
            .from(schedulerJobs)
            .where(
                and(eq(schedulerJobs.id, args.jobId), eq(schedulerJobs.companyId, args.companyId))
            )
            .for("update");
        if (!job) throw new SchedulerNotFoundError("job", args.jobId);
        if (job.status === "archived") {
            throw new SchedulerStateError("An archived job cannot be run");
        }
        const created = await insertRunWithDispatch(
            tx,
            job,
            { scheduledInstant: at, trigger: "manual", missedSlots: 0, input },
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
    assertCompanyId(companyId);
    assertRowId(runId, "runId");
    const [row] = await deps.db
        .select()
        .from(schedulerRuns)
        .where(and(eq(schedulerRuns.id, runId), eq(schedulerRuns.companyId, companyId)))
        .limit(1);
    if (!row) return null;
    return withChildren(toRun(row), await listChildTasks(deps.db, row.id));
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
    assertCompanyId(input.companyId);
    if (input.status !== undefined && !RUN_STATUSES.includes(input.status)) {
        throw new ValidationError(`status must be one of ${RUN_STATUSES.join(", ")}`, {
            field: "status",
        });
    }
    const limit = input.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new ValidationError("limit must be a whole number between 1 and 200", {
            field: "limit",
        });
    }
    if (input.jobId !== undefined) assertRowId(input.jobId, "jobId");
    if (input.beforeId !== undefined) assertRowId(input.beforeId, "beforeId");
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
            definitionVersion: storableText(args.definitionVersion).slice(0, 64),
            definitionHash: storableText(args.definitionHash).slice(0, 64),
            modelId: storableTextOrNull(args.modelId === "" ? null : args.modelId, 200),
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
                    title: storableText(child.title),
                    instructions: storableText(child.instructions),
                    input: storableJson(child.input ?? {}),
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
                // The last phase counts its own attempts from nothing.
                phaseAttempts: 0,
                usage: args.usage ?? run.usage,
                updatedAt: now,
            })
            .where(eq(schedulerRuns.id, run.id))
            .returning();
        inserted.sort((a, b) => a.position - b.position);
        return { saved: true, children: inserted, run: updated!, replayed: false } as const;
    });
}

export type PhaseAttemptResult =
    | { begun: true; attempt: number; run: SchedulerRunRow }
    | { begun: false; reason: "not_found" | "lost_claim" | "terminal"; run?: SchedulerRunRow };

/**
 * Count one more attempt at the run's current phase, before its work starts.
 * Fenced on the claim. The count is what the executor holds a phase to: an
 * attempt Inngest could not deliver never gets here, so it is not counted.
 */
export async function beginPhaseAttempt(
    deps: SchedulerDeps,
    args: { runId: number; claimToken: string }
): Promise<PhaseAttemptResult> {
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const [run] = await tx
            .select()
            .from(schedulerRuns)
            .where(eq(schedulerRuns.id, args.runId))
            .for("update");
        if (!run) return { begun: false, reason: "not_found" } as const;
        if (isTerminalRunStatus(run.status)) {
            return { begun: false, reason: "terminal", run } as const;
        }
        if (run.claimToken !== args.claimToken) {
            return { begun: false, reason: "lost_claim", run } as const;
        }
        const [updated] = await tx
            .update(schedulerRuns)
            .set({ phaseAttempts: run.phaseAttempts + 1, updatedAt: now })
            .where(eq(schedulerRuns.id, run.id))
            .returning();
        return { begun: true, attempt: updated!.phaseAttempts, run: updated! } as const;
    });
}

/**
 * Add what an attempt that failed spent to the run's own usage, so that the
 * attempt after it (or whatever ends the run) does not lose it. Fenced on the
 * claim; an ended run is left as it is.
 */
export async function addRunUsage(
    deps: SchedulerDeps,
    args: { runId: number; claimToken: string; usage: TokenUsage }
): Promise<boolean> {
    if (args.usage.modelCalls <= 0 && args.usage.totalTokens <= 0) return false;
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const [run] = await tx
            .select()
            .from(schedulerRuns)
            .where(eq(schedulerRuns.id, args.runId))
            .for("update");
        if (!run || run.claimToken !== args.claimToken || isTerminalRunStatus(run.status)) {
            return false;
        }
        await tx
            .update(schedulerRuns)
            .set({ usage: addUsage(run.usage, args.usage), updatedAt: now })
            .where(eq(schedulerRuns.id, run.id));
        return true;
    });
}

/** `addRunUsage` for a child: while it still owes its outcome, fenced on its claim. */
export async function addChildUsage(
    deps: SchedulerDeps,
    args: { taskId: number; claimToken: string; usage: TokenUsage }
): Promise<boolean> {
    if (args.usage.modelCalls <= 0 && args.usage.totalTokens <= 0) return false;
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const [task] = await tx
            .select()
            .from(schedulerChildTasks)
            .where(eq(schedulerChildTasks.id, args.taskId))
            .for("update");
        if (!task || task.claimToken !== args.claimToken || !owesOutcome(task)) return false;
        await tx
            .update(schedulerChildTasks)
            .set({ usage: addUsage(task.usage, args.usage), updatedAt: now })
            .where(eq(schedulerChildTasks.id, task.id));
        return true;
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
                // A guard, not a path: whatever ends a run closes its
                // children that have not started (`endRunInTx`), so none is
                // left pending under an ended run. If one ever were, it must
                // not start.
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
            // The same Inngest run trying again: one more attempt at the work.
            const [resumed] = await tx
                .update(schedulerChildTasks)
                .set({ attempts: task.attempts + 1, updatedAt: now })
                .where(eq(schedulerChildTasks.id, task.id))
                .returning();
            return { claimed: true, task: resumed!, run, resumed: true } as const;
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
                result:
                    args.outcome.result === undefined || args.outcome.result === null
                        ? null
                        : storableJson(args.outcome.result),
                errorCode: storableTextOrNull(args.outcome.errorCode, 64),
                errorMessage: storableTextOrNull(args.outcome.errorMessage, 4000),
                usage: args.outcome.usage ?? task.usage,
                modelId: storableTextOrNull(args.outcome.modelId, 200) ?? task.modelId,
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

/** A child whose function ended without recording anything, as the parent learned of it. */
export interface GaveUpChild {
    childKey: string;
    /** What the function failed with, when Inngest passed that on. */
    error?: string | null;
}

/**
 * The parent stops waiting, and every child that has not finished is settled
 * one of three ways. Fenced on the parent's claim.
 *
 * - It never started. Nothing will ever come from it, so the row is closed:
 *   `timed_out`, with `finished_at` set.
 * - It started and may still be at work (the parent's wait ran out first).
 *   It is marked `timed_out` with `finished_at` left empty, and records its
 *   own outcome when it ends (`late`).
 * - Its function gave up. The parent was woken before its wait was over,
 *   which only happens once every child's function has ended; a child still
 *   unfinished then, and named in `gaveUp`, will not report. It is recorded
 *   `failed` with what the function failed with. "Before its wait was over"
 *   is read off a clock, and the wait ends at the run's deadline, so the
 *   last few seconds before the deadline (`gaveUpMarginMs`) count as after:
 *   there a child without an outcome is taken to be still at work.
 *
 * A child recorded as given up that is in fact still working is not left to
 * spend: its row no longer owes an outcome, and the phase under way sees
 * that and stops (the executor's watch).
 */
export async function settleChildren(
    deps: SchedulerDeps,
    args: { runId: number; claimToken: string; gaveUp?: readonly GaveUpChild[] }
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
        // The last phase starts now. The reconciler gives a run its finish
        // allowance from the later of its deadline and this moment, so a last
        // phase that started late, behind others of its workspace, is not
        // timed out under it.
        await tx.update(schedulerRuns).set({ updatedAt: now }).where(eq(schedulerRuns.id, run.id));
        const unfinished = and(
            eq(schedulerChildTasks.runId, run.id),
            inArray(schedulerChildTasks.status, ["pending", "running"])
        );
        let failed = 0;
        const wokenEarly =
            run.deadlineAt !== null &&
            now.getTime() < run.deadlineAt.getTime() - deps.config.gaveUpMarginMs;
        if (wokenEarly) {
            for (const child of args.gaveUp ?? []) {
                // What Inngest passed on is the text of whatever the child's
                // function failed with, which may be a failed statement's.
                const reason =
                    typeof child.error === "string" ? readableFailure(child.error).trim() : "";
                const rows = await tx
                    .update(schedulerChildTasks)
                    .set({
                        status: "failed",
                        errorCode: "child_failed",
                        errorMessage: storableText(
                            reason === ""
                                ? "The child's function gave up before it recorded an outcome"
                                : reason
                        ).slice(0, 4000),
                        finishedAt: now,
                        updatedAt: now,
                    })
                    .where(and(unfinished, eq(schedulerChildTasks.childKey, child.childKey)))
                    .returning({ id: schedulerChildTasks.id });
                failed += rows.length;
            }
        }
        const neverStarted = await tx
            .update(schedulerChildTasks)
            .set({
                status: "timed_out",
                timedOutAt: now,
                errorCode: "timeout",
                errorMessage: "The parent stopped waiting before the child had started",
                finishedAt: now,
                updatedAt: now,
            })
            .where(
                and(
                    eq(schedulerChildTasks.runId, run.id),
                    eq(schedulerChildTasks.status, "pending")
                )
            )
            .returning({ id: schedulerChildTasks.id });
        const stillWorking = await tx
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
                    eq(schedulerChildTasks.status, "running")
                )
            )
            .returning({ id: schedulerChildTasks.id });
        const children = await tx
            .select()
            .from(schedulerChildTasks)
            .where(eq(schedulerChildTasks.runId, run.id))
            .orderBy(asc(schedulerChildTasks.position));
        return {
            settled: true,
            run,
            children,
            timedOut: neverStarted.length + stillWorking.length,
            failed,
        } as const;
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
        for (let i = 0; i < outcome.failed; i++) {
            deps.emit({
                type: "child.finished",
                subapp: outcome.run.subapp,
                status: "failed",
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
    /**
     * The model that answered the run's own phases, when the row does not
     * name one yet: a first phase that ended on a ceiling, or a run whose
     * only agent phase is the last.
     */
    modelId?: string | null;
}

/**
 * Which row kept a run from being ended. `job`: its job's, which another
 * worker ending a run of the same job holds for a moment too. `run`: its own.
 * `other`: one of its children or its unsent dispatch.
 */
export type HeldRow = "job" | "run" | "other";

export type FinishRunResult =
    | { finished: true; run: SchedulerRunRow }
    | { finished: false; reason: "busy"; heldRow: HeldRow; jobId: number | null }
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
): Promise<{ run: SchedulerRunRow; childrenStopped: number }> {
    const [updated] = await tx
        .update(schedulerRuns)
        .set({
            status: outcome.status,
            result:
                outcome.result === undefined || outcome.result === null
                    ? null
                    : storableJson(outcome.result),
            missing:
                outcome.missing && outcome.missing.length > 0
                    ? (storableJson(
                          outcome.missing as unknown as JsonValue
                      ) as unknown as MissingChild[])
                    : null,
            errorCode: storableTextOrNull(outcome.errorCode, 64),
            errorMessage: storableTextOrNull(outcome.errorMessage, 4000),
            usage: outcome.usage ?? run.usage,
            modelId:
                run.modelId ??
                storableTextOrNull(outcome.modelId === "" ? null : outcome.modelId, 200),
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

    let childrenStopped = 0;
    if (outcome.status === "cancelled") {
        childrenStopped = await cancelUnfinishedChildren(tx, run.id, "The run was cancelled", now);
    } else {
        // Children the run never collected stop being waited for. One that
        // never started will not report and is closed here; one that is at
        // work may record its own outcome later.
        await tx
            .update(schedulerChildTasks)
            .set({
                status: "timed_out",
                timedOutAt: now,
                errorCode: "timeout",
                errorMessage: "The run ended before the child had started",
                finishedAt: now,
                updatedAt: now,
            })
            .where(
                and(
                    eq(schedulerChildTasks.runId, run.id),
                    eq(schedulerChildTasks.status, "pending")
                )
            );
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
                    eq(schedulerChildTasks.status, "running")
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
    return { run: updated!, childrenStopped };
}

/**
 * Cancel every child of a run that has not finished: ones waiting to start,
 * ones at work, and ones the parent had already stopped waiting for that are
 * still at work. A phase under way sees its row turn `cancelled` and stops.
 */
async function cancelUnfinishedChildren(
    tx: SchedulerTx,
    runId: number,
    message: string,
    now: Date
): Promise<number> {
    const rows = await tx
        .update(schedulerChildTasks)
        .set({
            status: "cancelled",
            errorCode: "run_cancelled",
            errorMessage: message,
            finishedAt: now,
            updatedAt: now,
        })
        .where(
            and(
                eq(schedulerChildTasks.runId, runId),
                sql`(${schedulerChildTasks.status} IN ('pending', 'running') OR (${schedulerChildTasks.status} = 'timed_out' AND ${schedulerChildTasks.finishedAt} IS NULL))`
            )
        )
        .returning({ id: schedulerChildTasks.id });
    return rows.length;
}

/**
 * Lock a run for ending it: the job's row first, then the run's.
 *
 * Whether a one-time job is finished depends on both rows (is the job
 * disarmed, has the run in its slot ended), and two transactions decide it:
 * the tick, which holds the job's row while it takes a slot, and whatever
 * ends the run. Both take the job's lock first, so one always sees the
 * other's finished work instead of a half of it, and they cannot deadlock.
 *
 * `companyId` narrows the very first read, before any lock: a caller naming
 * another workspace's run is told it does not exist without ever holding a
 * row of that workspace. `skipLocked` is for the reconciler, which must not
 * wait: a row something else holds is reported `busy` and left for later.
 * That covers these two rows; `finishRun` does the same for the others an
 * ending writes (the run's children and its unsent dispatch).
 */
async function lockRunAndJob(
    tx: SchedulerTx,
    runId: number,
    options: { companyId?: bigint; skipLocked?: boolean } = {}
): Promise<
    | { state: "locked"; run: SchedulerRunRow }
    | { state: "missing" }
    | { state: "busy"; heldRow: "job" | "run"; jobId: number }
> {
    const [ref] = await tx
        .select({ jobId: schedulerRuns.jobId })
        .from(schedulerRuns)
        .where(
            and(
                eq(schedulerRuns.id, runId),
                options.companyId === undefined
                    ? undefined
                    : eq(schedulerRuns.companyId, options.companyId)
            )
        )
        .limit(1);
    if (!ref) return { state: "missing" };
    const jobRow = tx
        .select({ id: schedulerJobs.id })
        .from(schedulerJobs)
        .where(eq(schedulerJobs.id, ref.jobId));
    const [job] = await (options.skipLocked
        ? jobRow.for("update", { skipLocked: true })
        : jobRow.for("update"));
    if (!job) {
        return options.skipLocked
            ? { state: "busy", heldRow: "job", jobId: ref.jobId }
            : { state: "missing" };
    }
    const runRow = tx.select().from(schedulerRuns).where(eq(schedulerRuns.id, runId));
    const [run] = await (options.skipLocked
        ? runRow.for("update", { skipLocked: true })
        : runRow.for("update"));
    if (!run) {
        return options.skipLocked
            ? { state: "busy", heldRow: "run", jobId: ref.jobId }
            : { state: "missing" };
    }
    return { state: "locked", run };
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
        /** Do not wait for a row something else holds: report `busy` instead. */
        skipLocked?: boolean;
    }
): Promise<FinishRunResult> {
    const now = deps.clock.now();
    /** The run's job, once known: for a run that turns out to be busy. */
    let jobOfRun: number | null = null;
    const end = () =>
        deps.db.transaction(async tx => {
            if (args.skipLocked) {
                // The job's row and the run's are stepped over when held,
                // and so are the run's children and its unsent dispatch,
                // which an ending also writes (below). This bounds whatever
                // else might be waited for: with the job's row and the run's
                // in hand, a wait without limit would hold up the slot, a
                // run-now and a cancel as well.
                await tx.execute(
                    sql`SELECT set_config('lock_timeout', ${`${Math.max(1, Math.trunc(deps.config.reconcileLockWaitMs))}ms`}, true)`
                );
            }
            const locked = await lockRunAndJob(tx, args.runId, { skipLocked: args.skipLocked });
            if (locked.state === "busy") {
                return {
                    finished: false,
                    reason: "busy",
                    heldRow: locked.heldRow,
                    jobId: locked.jobId,
                } as const;
            }
            if (locked.state === "missing") {
                return { finished: false, reason: "not_found" } as const;
            }
            const { run } = locked;
            jobOfRun = run.jobId;
            if (isTerminalRunStatus(run.status)) {
                return { finished: false, reason: "already_terminal", run } as const;
            }
            if (args.claimToken !== undefined && run.claimToken !== args.claimToken) {
                return { finished: false, reason: "lost_claim", run } as const;
            }
            if (args.onlyIfStatus && !args.onlyIfStatus.includes(run.status)) {
                return { finished: false, reason: "state_changed", run } as const;
            }
            if (args.skipLocked) {
                // The rows the ending is about to write, taken now or not at
                // all: a held one fails this at once, and the run is left.
                await tx
                    .select({ id: schedulerChildTasks.id })
                    .from(schedulerChildTasks)
                    .where(
                        and(
                            eq(schedulerChildTasks.runId, run.id),
                            inArray(schedulerChildTasks.status, ["pending", "running"])
                        )
                    )
                    .for("update", { noWait: true });
                await tx
                    .select({ id: schedulerDispatches.id })
                    .from(schedulerDispatches)
                    .where(
                        and(
                            eq(schedulerDispatches.runId, run.id),
                            eq(schedulerDispatches.status, "pending")
                        )
                    )
                    .for("update", { noWait: true });
            }
            const ended = await endRunInTx(tx, run, args.outcome, now);
            return { finished: true, run: ended.run } as const;
        });
    let result: Awaited<ReturnType<typeof end>>;
    try {
        result = await end();
    } catch (error) {
        // The transaction rolled back: nothing of the ending was written.
        if (args.skipLocked && isLockTimeout(error)) {
            return { finished: false, reason: "busy", heldRow: "other", jobId: jobOfRun };
        }
        throw error;
    }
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
 * Cancel a run and stop its work. Its unfinished children are cancelled with
 * it, including ones it had already stopped waiting for, and its undelivered
 * dispatch is dropped. Returns the run as it now stands.
 *
 * `cancelled` is false when the run had already ended. Children of such a
 * run that are still at work — it stopped waiting for them — are called off
 * all the same: this is the one call that stops them.
 */
export async function cancelRun(
    deps: SchedulerDeps,
    args: { companyId: bigint; runId: number; reason?: string | null }
): Promise<{ cancelled: boolean; run: SchedulerRun; childrenStopped: number }> {
    assertCompanyId(args.companyId);
    assertRowId(args.runId, "runId");
    // No reason, an empty one and a null one (an empty field of a request
    // body) are all "no reason given". Anything else has to be text.
    const stated: unknown = args.reason ?? "";
    if (typeof stated !== "string") {
        throw new ValidationError("reason must be text", { field: "reason" });
    }
    const now = deps.clock.now();
    const given = storableText(stated).trim();
    const reason = given === "" ? "Cancelled" : given;
    const result = await deps.db.transaction(async tx => {
        // Another workspace's run is, to this caller, a run that does not
        // exist — and none of its rows is locked on the way to saying so.
        const locked = await lockRunAndJob(tx, args.runId, { companyId: args.companyId });
        if (locked.state !== "locked") throw new SchedulerNotFoundError("run", args.runId);
        const { run } = locked;
        if (isTerminalRunStatus(run.status)) {
            const childrenStopped = await cancelUnfinishedChildren(
                tx,
                run.id,
                "Cancelled after the run had ended",
                now
            );
            return { cancelled: false, run, childrenStopped } as const;
        }
        const ended = await endRunInTx(
            tx,
            run,
            { status: "cancelled", errorCode: "cancelled", errorMessage: reason },
            now
        );
        return { cancelled: true, run: ended.run, childrenStopped: ended.childrenStopped } as const;
    });
    if (result.cancelled) emitRunFinished(deps, result.run);
    return {
        cancelled: result.cancelled,
        run: toRun(result.run),
        childrenStopped: result.childrenStopped,
    };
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
