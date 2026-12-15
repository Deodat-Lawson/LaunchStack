/**
 * The shapes callers get back, and the mapping from table rows to them.
 * Rows stay private to the service so a column can change without changing
 * what a subapp sees.
 */
import { InvalidScheduleError } from "./errors";
import { parseSchedule, type Schedule, type ScheduleSpec } from "./schedule";
import type {
    ChildTaskStatus,
    JobStatus,
    MissedRunPolicy,
    RunStatus,
    RunTrigger,
    SchedulerChildTaskRow,
    SchedulerJobRow,
    SchedulerRunRow,
} from "./schema";
import {
    addUsage,
    type JsonObject,
    type JsonValue,
    type MissingChild,
    type TokenUsage,
} from "./types";

/** A job's schedule as stored: the caller's spec with defaults filled in. */
export type StoredSchedule =
    | { kind: "once"; at: Date }
    | { kind: "interval"; everySeconds: number }
    | { kind: "cron"; expression: string; timezone: string };

/**
 * What a job reports as its schedule. `unreadable` is a row this build cannot
 * make a schedule of — edited by hand, or written by a newer build — shown
 * as it is so that the job can still be listed, paused, archived or given a
 * new schedule. Such a job never fires: the tick pauses it (see `lastError`).
 */
export type JobSchedule = StoredSchedule | { kind: "unreadable"; reason: string };

export interface SchedulerJob {
    id: number;
    companyId: bigint;
    subapp: string;
    workflow: string;
    jobKey: string | null;
    name: string;
    status: JobStatus;
    schedule: JobSchedule;
    /** The next slot; null when the job is disarmed. */
    nextRunAt: Date | null;
    missedRunPolicy: MissedRunPolicy;
    misfireGraceSeconds: number;
    allowPartialResults: boolean;
    runTimeoutSeconds: number;
    childTimeoutSeconds: number;
    input: JsonObject;
    createdBy: string | null;
    /** Why the scheduler paused the job, when it did. */
    lastError: string | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface SchedulerRun {
    id: number;
    companyId: bigint;
    jobId: number;
    scheduledInstant: Date;
    trigger: RunTrigger;
    status: RunStatus;
    missedSlots: number;
    subapp: string;
    workflow: string;
    input: JsonObject;
    allowPartialResults: boolean;
    runTimeoutSeconds: number;
    childTimeoutSeconds: number;
    createdBy: string | null;
    traceId: string;
    definitionVersion: string | null;
    definitionHash: string | null;
    modelId: string | null;
    result: JsonValue | null;
    /** Children the result was produced without. Null unless the run finished partial or failed for that reason. */
    missing: MissingChild[] | null;
    errorCode: string | null;
    errorMessage: string | null;
    /**
     * The model calls of the run's own phases (the first and the last),
     * every attempt of them, whether the phase is an agent or code. Each
     * child's are on the child; `totalUsage` adds them up.
     */
    usage: TokenUsage | null;
    /** How many times the current phase's step has started work (see the schema). */
    phaseAttempts: number;
    startedAt: Date | null;
    deadlineAt: Date | null;
    waitingSince: Date | null;
    finishedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface SchedulerChildTask {
    id: number;
    runId: number;
    childKey: string;
    position: number;
    title: string;
    instructions: string;
    input: JsonObject;
    skills: string[] | null;
    status: ChildTaskStatus;
    /** How many times the child's step has started work: once per attempt that reached a worker. */
    attempts: number;
    timeoutSeconds: number;
    result: JsonValue | null;
    errorCode: string | null;
    errorMessage: string | null;
    timedOutAt: Date | null;
    late: boolean;
    usage: TokenUsage | null;
    modelId: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

export interface SchedulerRunWithChildren extends SchedulerRun {
    children: SchedulerChildTask[];
    /**
     * Everything the run has spent: its own phases and every child's,
     * attempts that failed included. Null when nothing was counted.
     */
    totalUsage: TokenUsage | null;
}

/** A run with its children, and what they spent between them. */
export function withChildren(
    run: SchedulerRun,
    children: SchedulerChildTask[]
): SchedulerRunWithChildren {
    let total: TokenUsage | null = run.usage;
    for (const child of children) {
        if (child.usage) total = addUsage(total, child.usage);
    }
    return { ...run, children, totalUsage: total };
}

/** The stored schedule of a job row; throws when the row does not describe one. */
export function storedScheduleOf(row: SchedulerJobRow): StoredSchedule {
    switch (row.scheduleKind) {
        case "once":
            if (!row.runAt) break;
            return { kind: "once", at: row.runAt };
        case "interval":
            if (!row.intervalSeconds) break;
            return { kind: "interval", everySeconds: row.intervalSeconds };
        case "cron":
            if (!row.cronExpression) break;
            return { kind: "cron", expression: row.cronExpression, timezone: row.timezone };
    }
    throw new InvalidScheduleError(`Job ${row.id} has an incomplete ${row.scheduleKind} schedule`);
}

/**
 * A job row's schedule, parsed for slot arithmetic. The stored value was
 * validated when it was written, so a failure here means the row was edited
 * by hand; interval bounds are not re-applied (an operator may have lowered them).
 */
export function scheduleOfRow(row: SchedulerJobRow): Schedule {
    const stored = storedScheduleOf(row);
    const spec: ScheduleSpec = stored;
    return parseSchedule(spec, {
        minIntervalSeconds: 1,
        maxIntervalSeconds: Number.MAX_SAFE_INTEGER,
    });
}

/** The schedule of a job row for showing: never throws. */
function shownSchedule(row: SchedulerJobRow): JobSchedule {
    try {
        return storedScheduleOf(row);
    } catch (error) {
        return {
            kind: "unreadable",
            reason: error instanceof Error ? error.message : String(error),
        };
    }
}

export function toJob(row: SchedulerJobRow): SchedulerJob {
    return {
        id: row.id,
        companyId: row.companyId,
        subapp: row.subapp,
        workflow: row.workflow,
        jobKey: row.jobKey,
        name: row.name,
        status: row.status,
        schedule: shownSchedule(row),
        nextRunAt: row.nextRunAt,
        missedRunPolicy: row.missedRunPolicy,
        misfireGraceSeconds: row.misfireGraceSeconds,
        allowPartialResults: row.allowPartialResults,
        runTimeoutSeconds: row.runTimeoutSeconds,
        childTimeoutSeconds: row.childTimeoutSeconds,
        input: row.input,
        createdBy: row.createdBy,
        lastError: row.lastError,
        completedAt: row.completedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

export function toRun(row: SchedulerRunRow): SchedulerRun {
    return {
        id: row.id,
        companyId: row.companyId,
        jobId: row.jobId,
        scheduledInstant: row.scheduledInstant,
        trigger: row.trigger,
        status: row.status,
        missedSlots: row.missedSlots,
        subapp: row.subapp,
        workflow: row.workflow,
        input: row.input,
        allowPartialResults: row.allowPartialResults,
        runTimeoutSeconds: row.runTimeoutSeconds,
        childTimeoutSeconds: row.childTimeoutSeconds,
        createdBy: row.createdBy,
        traceId: row.traceId,
        definitionVersion: row.definitionVersion,
        definitionHash: row.definitionHash,
        modelId: row.modelId,
        result: row.result ?? null,
        missing: row.missing ?? null,
        errorCode: row.errorCode,
        errorMessage: row.errorMessage,
        usage: row.usage ?? null,
        phaseAttempts: row.phaseAttempts,
        startedAt: row.startedAt,
        deadlineAt: row.deadlineAt,
        waitingSince: row.waitingSince,
        finishedAt: row.finishedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

export function toChildTask(row: SchedulerChildTaskRow): SchedulerChildTask {
    return {
        id: row.id,
        runId: row.runId,
        childKey: row.childKey,
        position: row.position,
        title: row.title,
        instructions: row.instructions,
        input: row.input,
        skills: row.skills ?? null,
        status: row.status,
        attempts: row.attempts,
        timeoutSeconds: row.timeoutSeconds,
        result: row.result ?? null,
        errorCode: row.errorCode,
        errorMessage: row.errorMessage,
        timedOutAt: row.timedOutAt,
        late: row.late,
        usage: row.usage ?? null,
        modelId: row.modelId,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}
