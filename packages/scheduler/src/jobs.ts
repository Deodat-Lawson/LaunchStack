/**
 * Jobs: creating, changing, pausing and reading schedules.
 *
 * Every function takes the workspace (`companyId`) and filters on it, so a
 * job id from another workspace is simply not found. Writes that depend on
 * the job's current state lock its row first — the same lock the tick takes —
 * so an edit and a tick never interleave on one job.
 */
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";

import { assertCompanyId, assertRowId, invalid } from "./checks";
import {
    InvalidScheduleError,
    SchedulerJobBusyError,
    SchedulerNotFoundError,
    SchedulerStateError,
} from "./errors";
import type { SchedulerDeps, SchedulerExecutor } from "./ports";
import { scheduleOfRow, toJob, type SchedulerJob } from "./records";
import {
    firstSlot,
    firstSlotAtOrAfter,
    parseSchedule,
    type Schedule,
    type ScheduleSpec,
} from "./schedule";
import {
    JOB_STATUSES,
    MISSED_RUN_POLICIES,
    schedulerJobs,
    type JobStatus,
    type MissedRunPolicy,
    type SchedulerJobRow,
} from "./schema";
import { isJsonObject, jsonWithin, misfitText, storableText } from "./text";
import type { JsonObject } from "./types";

const IDENTIFIER = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const JOB_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;

export interface CreateJobInput {
    companyId: bigint;
    /** The subapp that owns the job, e.g. "vantage". */
    subapp: string;
    /** Which of the subapp's registered workflows runs. */
    workflow: string;
    name: string;
    schedule: ScheduleSpec;
    /** The subapp's stable name for this job; see `ensureJob`. */
    jobKey?: string | null;
    /** Passed to the workflow on every run. */
    input?: JsonObject;
    missedRunPolicy?: MissedRunPolicy;
    misfireGraceSeconds?: number;
    allowPartialResults?: boolean;
    runTimeoutSeconds?: number;
    childTimeoutSeconds?: number;
    /** Auth id of the person the job belongs to; model calls count against them. */
    createdBy?: string | null;
    /** Create the job paused. */
    paused?: boolean;
    /**
     * Refuse with `SchedulerJobBusyError` when the workspace already has an
     * active job of this subapp and workflow. Checked in the transaction that
     * inserts the job, under the workspace's creation lock, so of any number
     * of overlapping calls exactly one creates a job. For "one run at a time"
     * work started by a person: a one-time job stays active until its run
     * has ended.
     */
    exclusive?: boolean;
}

export interface UpdateJobInput {
    name?: string;
    workflow?: string;
    schedule?: ScheduleSpec;
    input?: JsonObject;
    missedRunPolicy?: MissedRunPolicy;
    misfireGraceSeconds?: number;
    allowPartialResults?: boolean;
    runTimeoutSeconds?: number;
    childTimeoutSeconds?: number;
}

export interface ListJobsInput {
    companyId: bigint;
    subapp?: string;
    status?: JobStatus;
    /** Return jobs with an id greater than this (ascending pages). */
    afterId?: number;
    limit?: number;
}

/** Tells job creation whether a workflow exists. The registry implements it. */
export interface WorkflowLookup {
    has(subapp: string, workflow: string): boolean;
}

function assertIdentifier(value: unknown, field: string): string {
    if (typeof value !== "string" || !IDENTIFIER.test(value)) {
        invalid(`${field} must be 1-64 characters: lowercase letters, digits, "-" or "_"`, field);
    }
    return value;
}

function assertName(value: unknown): string {
    if (typeof value !== "string") invalid("name must be text", "name");
    const name = storableText(value).trim();
    if (name.length === 0 || name.length > 200) {
        invalid("name must be 1-200 characters", "name");
    }
    return name;
}

function assertWholeNumber(value: unknown, field: string, min: number, max: number): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        invalid(`${field} must be a whole number between ${min} and ${max}`, field);
    }
    return value;
}

/**
 * A JSON object no larger than `maxBytes` once serialized; returns a detached
 * copy, with any character Postgres cannot store taken out (see ./text.ts).
 *
 * "A JSON object" is judged on the value as JSON, which is what gets stored:
 * a Date, a URL, or anything else with a `toJSON` of its own is an object in
 * JavaScript and a string, an array or nothing at all once written out.
 */
export function assertJsonObject(value: unknown, field: string, maxBytes: number): JsonObject {
    if (!isJsonObject(value)) invalid(`${field} must be a JSON object`, field);
    const fitted = jsonWithin(value, maxBytes);
    if (!fitted.fits) invalid(misfitText(field, fitted.why, maxBytes), field);
    if (!isJsonObject(fitted.value)) invalid(`${field} must be a JSON object`, field);
    return fitted.value;
}

function scheduleColumns(schedule: Schedule) {
    return {
        scheduleKind: schedule.kind,
        runAt: schedule.kind === "once" ? schedule.at : null,
        intervalSeconds: schedule.kind === "interval" ? schedule.everySeconds : null,
        cronExpression: schedule.kind === "cron" ? schedule.expression : null,
        timezone: schedule.kind === "cron" ? schedule.timezone : "UTC",
    };
}

/**
 * Is `schedule` the one the job already has?
 *
 * An interval's start is not stored: where its slots fall is carried by the
 * job's next slot. A `startAt` is therefore compared by what it means — the
 * same interval, slots on the same grid, and not later than the slot the job
 * is waiting for — so "hourly since January", saved again, is the schedule
 * the job has. A `startAt` that moves the grid, or puts the start off, is a
 * new schedule.
 */
function sameSchedule(row: SchedulerJobRow, schedule: Schedule, spec: ScheduleSpec): boolean {
    if (row.scheduleKind !== schedule.kind) return false;
    switch (schedule.kind) {
        case "once":
            return row.runAt?.getTime() === schedule.at.getTime();
        case "interval": {
            if (row.intervalSeconds !== schedule.everySeconds) return false;
            const startAt = spec.kind === "interval" ? spec.startAt : undefined;
            if (startAt === undefined) return true;
            if (row.nextRunAt === null) return false;
            const start = new Date(startAt).getTime();
            const next = row.nextRunAt.getTime();
            const step = schedule.everySeconds * 1000;
            return start <= next && (next - start) % step === 0;
        }
        case "cron":
            return row.cronExpression === schedule.expression && row.timezone === schedule.timezone;
    }
}

function firstSlotOrThrow(schedule: Schedule, spec: ScheduleSpec, now: Date): Date {
    const slot = firstSlot(schedule, spec, now);
    if (!slot) {
        throw new InvalidScheduleError("This schedule never fires", { field: "cron" });
    }
    return slot;
}

async function lockJob(
    tx: SchedulerExecutor,
    companyId: bigint,
    jobId: number
): Promise<SchedulerJobRow> {
    assertRowId(jobId, "jobId");
    const [row] = await tx
        .select()
        .from(schedulerJobs)
        .where(and(eq(schedulerJobs.id, jobId), eq(schedulerJobs.companyId, companyId)))
        .for("update");
    if (!row) throw new SchedulerNotFoundError("job", jobId);
    return row;
}

interface ValidatedJob {
    companyId: bigint;
    subapp: string;
    workflow: string;
    name: string;
    jobKey: string | null;
    exclusive: boolean;
    schedule: Schedule;
    spec: ScheduleSpec;
    values: {
        input: JsonObject;
        missedRunPolicy: MissedRunPolicy;
        misfireGraceSeconds: number;
        allowPartialResults: boolean;
        runTimeoutSeconds: number;
        childTimeoutSeconds: number;
        createdBy: string | null;
    };
}

function validateCreate(
    deps: SchedulerDeps,
    input: CreateJobInput,
    workflows: WorkflowLookup | undefined
): ValidatedJob {
    const { limits } = deps.config;
    const companyId = assertCompanyId(input.companyId);
    const subapp = assertIdentifier(input.subapp, "subapp");
    const workflow = assertIdentifier(input.workflow, "workflow");
    if (workflows && !workflows.has(subapp, workflow)) {
        invalid(`No workflow "${workflow}" is registered for subapp "${subapp}"`, "workflow");
    }
    let jobKey: string | null = null;
    if (input.jobKey !== undefined && input.jobKey !== null) {
        if (typeof input.jobKey !== "string" || !JOB_KEY.test(input.jobKey)) {
            invalid(
                'jobKey must be 1-160 characters: letters, digits, ".", "_", ":", "/" or "-"',
                "jobKey"
            );
        }
        jobKey = input.jobKey;
    }
    if (
        input.missedRunPolicy !== undefined &&
        !MISSED_RUN_POLICIES.includes(input.missedRunPolicy)
    ) {
        invalid(
            `missedRunPolicy must be one of ${MISSED_RUN_POLICIES.join(", ")}`,
            "missedRunPolicy"
        );
    }
    let createdBy: string | null = null;
    if (input.createdBy !== undefined && input.createdBy !== null) {
        if (typeof input.createdBy !== "string") invalid("createdBy must be text", "createdBy");
        createdBy = storableText(input.createdBy);
        if (createdBy.length > 256) {
            invalid("createdBy must be at most 256 characters", "createdBy");
        }
    }
    return {
        companyId,
        subapp,
        workflow,
        name: assertName(input.name),
        jobKey,
        exclusive: input.exclusive === true,
        schedule: parseSchedule(input.schedule, limits),
        spec: input.schedule,
        values: {
            input: assertJsonObject(input.input ?? {}, "input", limits.maxInputBytes),
            missedRunPolicy: input.missedRunPolicy ?? "catch_up_once",
            misfireGraceSeconds: assertWholeNumber(
                input.misfireGraceSeconds ?? 60,
                "misfireGraceSeconds",
                0,
                limits.maxMisfireGraceSeconds
            ),
            allowPartialResults: input.allowPartialResults === true,
            runTimeoutSeconds: assertWholeNumber(
                input.runTimeoutSeconds ?? 1800,
                "runTimeoutSeconds",
                10,
                limits.maxRunTimeoutSeconds
            ),
            childTimeoutSeconds: assertWholeNumber(
                input.childTimeoutSeconds ?? 600,
                "childTimeoutSeconds",
                5,
                limits.maxChildTimeoutSeconds
            ),
            createdBy,
        },
    };
}

/**
 * Insert a job. With `reuseKey`, a job that already has the key is returned
 * instead (`created: false`), whatever else is true of the workspace.
 */
async function insertJob(
    deps: SchedulerDeps,
    job: ValidatedJob,
    paused: boolean,
    options: { reuseKey: boolean }
): Promise<{ row: SchedulerJobRow; created: boolean } | null> {
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        // One creation per workspace at a time, so that the count below is
        // still true when the row goes in: without it, creations racing at
        // the cap would all get past it. Held until this transaction ends.
        await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`scheduler.jobs:${job.companyId.toString()}`}, 0))`
        );
        if (options.reuseKey && job.jobKey !== null) {
            // Looked up under the lock: whoever else was creating this key
            // has finished, so if the job exists it is seen here, before the
            // limit below can refuse a job that is already there.
            const [existing] = await tx
                .select()
                .from(schedulerJobs)
                .where(
                    and(
                        eq(schedulerJobs.companyId, job.companyId),
                        eq(schedulerJobs.subapp, job.subapp),
                        eq(schedulerJobs.jobKey, job.jobKey)
                    )
                )
                .limit(1);
            if (existing) return { row: existing, created: false };
        }
        if (job.exclusive) {
            // Under the lock above, so two creations cannot both find none.
            const [live] = await tx
                .select({ id: schedulerJobs.id })
                .from(schedulerJobs)
                .where(
                    and(
                        eq(schedulerJobs.companyId, job.companyId),
                        eq(schedulerJobs.subapp, job.subapp),
                        eq(schedulerJobs.workflow, job.workflow),
                        eq(schedulerJobs.status, "active")
                    )
                )
                .limit(1);
            if (live) throw new SchedulerJobBusyError(job.subapp, job.workflow, live.id);
        }
        // Only jobs that can still fire count; a finished one-time job is history.
        const [count] = await tx
            .select({ jobs: sql<number>`count(*)::int` })
            .from(schedulerJobs)
            .where(
                and(
                    eq(schedulerJobs.companyId, job.companyId),
                    inArray(schedulerJobs.status, ["active", "paused"])
                )
            );
        if ((count?.jobs ?? 0) >= deps.config.limits.maxJobsPerCompany) {
            throw new SchedulerStateError(
                `This workspace already has ${deps.config.limits.maxJobsPerCompany} active or paused scheduled jobs`
            );
        }
        const values = {
            companyId: job.companyId,
            subapp: job.subapp,
            workflow: job.workflow,
            jobKey: job.jobKey,
            name: job.name,
            status: paused ? ("paused" as const) : ("active" as const),
            ...scheduleColumns(job.schedule),
            nextRunAt: firstSlotOrThrow(job.schedule, job.spec, now),
            ...job.values,
            createdAt: now,
            updatedAt: now,
        };
        const insert = tx.insert(schedulerJobs).values(values);
        const rows = options.reuseKey
            ? await insert
                  .onConflictDoNothing({
                      target: [schedulerJobs.companyId, schedulerJobs.subapp, schedulerJobs.jobKey],
                  })
                  .returning()
            : await insert.returning();
        return rows[0] ? { row: rows[0], created: true } : null;
    });
}

function isUniqueViolation(error: unknown): boolean {
    let current: unknown = error;
    for (let depth = 0; depth < 4 && current !== null && typeof current === "object"; depth++) {
        if ((current as { code?: unknown }).code === "23505") return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

/** Create a job. With a `jobKey` already in use, this fails; see `ensureJob`. */
export async function createJob(
    deps: SchedulerDeps,
    input: CreateJobInput,
    workflows?: WorkflowLookup
): Promise<SchedulerJob> {
    const job = validateCreate(deps, input, workflows);
    try {
        const inserted = await insertJob(deps, job, input.paused === true, { reuseKey: false });
        return toJob(inserted!.row);
    } catch (error) {
        if (job.jobKey !== null && isUniqueViolation(error)) {
            throw new SchedulerStateError(
                `A ${job.subapp} job with key "${job.jobKey}" already exists in this workspace`
            );
        }
        throw error;
    }
}

/**
 * Create the job named by `jobKey` unless the workspace already has it, and
 * return it either way. An existing job is returned unchanged — call
 * `updateJob` to change it — so calling this on every boot or request is safe.
 */
export async function ensureJob(
    deps: SchedulerDeps,
    input: CreateJobInput & { jobKey: string },
    workflows?: WorkflowLookup
): Promise<{ job: SchedulerJob; created: boolean }> {
    const job = validateCreate(deps, input, workflows);
    if (job.jobKey === null) invalid("ensureJob needs a jobKey", "jobKey");
    // Look first: a job that exists is returned whatever else is true of the
    // workspace, its job limit included. This look takes no lock, so the
    // usual call (the job is there) costs one read. Two calls that both find
    // nothing are sorted out inside `insertJob`, which looks again under the
    // workspace's creation lock.
    const known = await getJobByKey(deps, job.companyId, job.subapp, job.jobKey);
    if (known) return { job: known, created: false };
    const inserted = await insertJob(deps, job, input.paused === true, { reuseKey: true });
    if (inserted) return { job: toJob(inserted.row), created: inserted.created };
    // A guard: under the creation lock the insert cannot meet the key.
    const existing = await getJobByKey(deps, job.companyId, job.subapp, job.jobKey);
    if (!existing) {
        // The row that won the race was deleted in between; nothing sensible to return.
        throw new SchedulerStateError("The job could not be created; try again");
    }
    return { job: existing, created: false };
}

export async function getJob(
    deps: SchedulerDeps,
    companyId: bigint,
    jobId: number
): Promise<SchedulerJob | null> {
    assertCompanyId(companyId);
    assertRowId(jobId, "jobId");
    const [row] = await deps.db
        .select()
        .from(schedulerJobs)
        .where(and(eq(schedulerJobs.id, jobId), eq(schedulerJobs.companyId, companyId)))
        .limit(1);
    return row ? toJob(row) : null;
}

export async function getJobByKey(
    deps: SchedulerDeps,
    companyId: bigint,
    subapp: string,
    jobKey: string
): Promise<SchedulerJob | null> {
    assertCompanyId(companyId);
    // A subapp or a key that no job could have names no job.
    if (typeof subapp !== "string" || !IDENTIFIER.test(subapp)) return null;
    if (typeof jobKey !== "string" || !JOB_KEY.test(jobKey)) return null;
    const [row] = await deps.db
        .select()
        .from(schedulerJobs)
        .where(
            and(
                eq(schedulerJobs.companyId, companyId),
                eq(schedulerJobs.subapp, subapp),
                eq(schedulerJobs.jobKey, jobKey)
            )
        )
        .limit(1);
    return row ? toJob(row) : null;
}

export async function listJobs(deps: SchedulerDeps, input: ListJobsInput): Promise<SchedulerJob[]> {
    assertCompanyId(input.companyId);
    if (input.status !== undefined && !JOB_STATUSES.includes(input.status)) {
        invalid(`status must be one of ${JOB_STATUSES.join(", ")}`, "status");
    }
    const limit = assertWholeNumber(input.limit ?? 50, "limit", 1, 200);
    if (input.subapp !== undefined) assertIdentifier(input.subapp, "subapp");
    if (input.afterId !== undefined) assertRowId(input.afterId, "afterId");
    const rows = await deps.db
        .select()
        .from(schedulerJobs)
        .where(
            and(
                eq(schedulerJobs.companyId, input.companyId),
                input.subapp === undefined ? undefined : eq(schedulerJobs.subapp, input.subapp),
                input.status === undefined ? undefined : eq(schedulerJobs.status, input.status),
                input.afterId === undefined ? undefined : gt(schedulerJobs.id, input.afterId)
            )
        )
        .orderBy(asc(schedulerJobs.id))
        .limit(limit);
    return rows.map(toJob);
}

/**
 * Change a job. A new schedule takes effect from now: the next slot is the
 * schedule's first slot after this moment, and a slot of the old schedule
 * that was due and not yet taken is dropped. Saving the schedule the job
 * already has is not a change, and drops nothing.
 */
export async function updateJob(
    deps: SchedulerDeps,
    companyId: bigint,
    jobId: number,
    patch: UpdateJobInput,
    workflows?: WorkflowLookup
): Promise<SchedulerJob> {
    const { limits } = deps.config;
    assertCompanyId(companyId);
    assertRowId(jobId, "jobId");
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const row = await lockJob(tx, companyId, jobId);
        if (row.status !== "active" && row.status !== "paused") {
            throw new SchedulerStateError(`A ${row.status} job cannot be changed`);
        }
        const set: Partial<typeof schedulerJobs.$inferInsert> = { updatedAt: now };
        if (patch.name !== undefined) set.name = assertName(patch.name);
        if (patch.workflow !== undefined) {
            const workflow = assertIdentifier(patch.workflow, "workflow");
            if (workflows && !workflows.has(row.subapp, workflow)) {
                invalid(
                    `No workflow "${workflow}" is registered for subapp "${row.subapp}"`,
                    "workflow"
                );
            }
            set.workflow = workflow;
        }
        if (patch.input !== undefined) {
            set.input = assertJsonObject(patch.input, "input", limits.maxInputBytes);
        }
        if (patch.missedRunPolicy !== undefined) {
            if (!MISSED_RUN_POLICIES.includes(patch.missedRunPolicy)) {
                invalid(
                    `missedRunPolicy must be one of ${MISSED_RUN_POLICIES.join(", ")}`,
                    "missedRunPolicy"
                );
            }
            set.missedRunPolicy = patch.missedRunPolicy;
        }
        if (patch.misfireGraceSeconds !== undefined) {
            set.misfireGraceSeconds = assertWholeNumber(
                patch.misfireGraceSeconds,
                "misfireGraceSeconds",
                0,
                limits.maxMisfireGraceSeconds
            );
        }
        if (patch.allowPartialResults !== undefined) {
            set.allowPartialResults = patch.allowPartialResults === true;
        }
        if (patch.runTimeoutSeconds !== undefined) {
            set.runTimeoutSeconds = assertWholeNumber(
                patch.runTimeoutSeconds,
                "runTimeoutSeconds",
                10,
                limits.maxRunTimeoutSeconds
            );
        }
        if (patch.childTimeoutSeconds !== undefined) {
            set.childTimeoutSeconds = assertWholeNumber(
                patch.childTimeoutSeconds,
                "childTimeoutSeconds",
                5,
                limits.maxChildTimeoutSeconds
            );
        }
        if (patch.schedule !== undefined) {
            const schedule = parseSchedule(patch.schedule, limits);
            // Saving the schedule a job already has changes nothing: not its
            // next slot (one that is due and not yet taken stays due), and not
            // whether a one-time job whose slot was taken is armed.
            if (!sameSchedule(row, schedule, patch.schedule)) {
                Object.assign(set, scheduleColumns(schedule), {
                    nextRunAt: firstSlotOrThrow(schedule, patch.schedule, now),
                    lastError: null,
                });
            }
        }
        const [updated] = await tx
            .update(schedulerJobs)
            .set(set)
            .where(eq(schedulerJobs.id, row.id))
            .returning();
        return toJob(updated!);
    });
}

/** Stop a job from firing. Runs already created carry on. Idempotent. */
export async function pauseJob(
    deps: SchedulerDeps,
    companyId: bigint,
    jobId: number
): Promise<SchedulerJob> {
    assertCompanyId(companyId);
    assertRowId(jobId, "jobId");
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const row = await lockJob(tx, companyId, jobId);
        if (row.status === "paused") return toJob(row);
        if (row.status !== "active") {
            throw new SchedulerStateError(`A ${row.status} job cannot be paused`);
        }
        const [updated] = await tx
            .update(schedulerJobs)
            .set({ status: "paused", updatedAt: now })
            .where(eq(schedulerJobs.id, row.id))
            .returning();
        return toJob(updated!);
    });
}

/**
 * Let a paused job fire again. A recurring job resumes at its first slot from
 * now on: slots that passed while it was paused were held back on purpose,
 * so they neither run nor count as missed. A one-time job that has not fired
 * keeps its instant, and the missed-run policy decides if that is now late.
 */
export async function resumeJob(
    deps: SchedulerDeps,
    companyId: bigint,
    jobId: number
): Promise<SchedulerJob> {
    assertCompanyId(companyId);
    assertRowId(jobId, "jobId");
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const row = await lockJob(tx, companyId, jobId);
        if (row.status === "active") return toJob(row);
        if (row.status !== "paused") {
            throw new SchedulerStateError(`A ${row.status} job cannot be resumed`);
        }
        const schedule = scheduleOfRow(row);
        let nextRunAt = row.nextRunAt;
        if (schedule.kind !== "once") {
            nextRunAt = row.nextRunAt
                ? firstSlotAtOrAfter(schedule, row.nextRunAt, now)
                : firstSlot(schedule, schedule, now);
        }
        const [updated] = await tx
            .update(schedulerJobs)
            .set({ status: "active", nextRunAt, lastError: null, updatedAt: now })
            .where(eq(schedulerJobs.id, row.id))
            .returning();
        return toJob(updated!);
    });
}

/**
 * Take a job out of use. The row and its run history stay; it never fires
 * again and cannot be resumed. Runs already created carry on. Idempotent.
 * The job gives up its key, so `ensure` with that key creates a new job.
 */
export async function archiveJob(
    deps: SchedulerDeps,
    companyId: bigint,
    jobId: number
): Promise<SchedulerJob> {
    assertCompanyId(companyId);
    assertRowId(jobId, "jobId");
    const now = deps.clock.now();
    return deps.db.transaction(async tx => {
        const row = await lockJob(tx, companyId, jobId);
        if (row.status === "archived") return toJob(row);
        const [updated] = await tx
            .update(schedulerJobs)
            .set({ status: "archived", nextRunAt: null, jobKey: null, updatedAt: now })
            .where(eq(schedulerJobs.id, row.id))
            .returning();
        return toJob(updated!);
    });
}

/** Counts by status, for operators. Not scoped to a workspace. */
export async function countJobsByStatus(deps: SchedulerDeps): Promise<Record<JobStatus, number>> {
    const rows = await deps.db
        .select({ status: schedulerJobs.status, jobs: sql<number>`count(*)::int` })
        .from(schedulerJobs)
        .groupBy(schedulerJobs.status);
    const counts = Object.fromEntries(JOB_STATUSES.map(status => [status, 0])) as Record<
        JobStatus,
        number
    >;
    for (const row of rows) counts[row.status] = row.jobs;
    return counts;
}
