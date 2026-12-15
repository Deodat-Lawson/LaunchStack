/**
 * Tables of the scheduler and job-execution service (ADR-017).
 *
 * Four tables, one per fact the design keeps in Postgres:
 * - `scheduler_jobs`        a schedule and what to run when it is due
 * - `scheduler_runs`        one row per scheduled slot (unique on job + instant)
 * - `scheduler_child_tasks` the work a run delegated, one row per stable child id
 * - `scheduler_dispatches`  the outbox: a run that still has to reach Inngest
 *
 * They belong to the product migration set (`apps/web/drizzle`): the service
 * runs agent workflows for the product's subapps, and nothing in the engine
 * needs it. `apps/web/src/server/db/schema/scheduler.ts` re-exports this file
 * so the product drizzle config picks the tables up.
 *
 * Statuses are varchar + CHECK rather than a Postgres enum, like every other
 * table here: adding a value is then an ordinary forward migration.
 */
import { sql, type InferSelectModel } from "drizzle-orm";
import {
    bigint,
    bigserial,
    boolean,
    check,
    index,
    integer,
    jsonb,
    text,
    timestamp,
    uniqueIndex,
    varchar,
} from "drizzle-orm/pg-core";

import { company } from "@launchstack/store/schema";
import { pgTable } from "@launchstack/store/schema/helpers";

import type { JsonObject, JsonValue, MissingChild, TokenUsage } from "./types";

export const SCHEDULE_KINDS = ["once", "interval", "cron"] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

/**
 * `active`    — enabled; armed while `next_run_at` is set.
 * `paused`    — kept, never due. Set by a person, or by the tick when the
 *               stored schedule cannot be evaluated (see `last_error`).
 * `completed` — a one-time job whose slot reached a terminal outcome.
 * `archived`  — removed from use; the row and its run history are kept.
 */
export const JOB_STATUSES = ["active", "paused", "completed", "archived"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/**
 * What happens to a slot found overdue (more than `misfire_grace_seconds`
 * late), typically after the worker was down:
 * `run_late`      — every overdue slot still gets its own run, in order.
 * `catch_up_once` — one run for the most recent overdue slot stands for all.
 * `skip`          — the gap is recorded as one skipped run; nothing executes.
 */
export const MISSED_RUN_POLICIES = ["run_late", "catch_up_once", "skip"] as const;
export type MissedRunPolicy = (typeof MISSED_RUN_POLICIES)[number];

/**
 * `queued` → `running` → terminal, or, when the first phase delegates,
 * `queued` → `running` → `waiting_for_children` → terminal. A run stays
 * `waiting_for_children` through its last phase as well: it never goes back
 * to `running`.
 * Terminal: `succeeded`, `partial` (finished without some children, which
 * `missing` names), `failed`, `timed_out`, `cancelled`, `skipped` (a slot the
 * missed-run policy recorded without running).
 */
export const RUN_STATUSES = [
    "queued",
    "running",
    "waiting_for_children",
    "succeeded",
    "partial",
    "failed",
    "timed_out",
    "cancelled",
    "skipped",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const ACTIVE_RUN_STATUSES = ["queued", "running", "waiting_for_children"] as const;
export const TERMINAL_RUN_STATUSES = [
    "succeeded",
    "partial",
    "failed",
    "timed_out",
    "cancelled",
    "skipped",
] as const;

/** `schedule` — on time. `catch_up` — started late after a gap. `manual` — run-now. */
export const RUN_TRIGGERS = ["schedule", "catch_up", "manual"] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

export const CHILD_TASK_STATUSES = [
    "pending",
    "running",
    "succeeded",
    "failed",
    "timed_out",
    "cancelled",
] as const;
export type ChildTaskStatus = (typeof CHILD_TASK_STATUSES)[number];

/** `pending` → `sent`; `abandoned` when the run no longer needs delivering. */
export const DISPATCH_STATUSES = ["pending", "sent", "abandoned"] as const;
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map(v => `'${v}'`).join(", "));

const companyRef = () =>
    bigint("company_id", { mode: "bigint" })
        .notNull()
        .references(() => company.id, { onDelete: "cascade" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();

export const schedulerJobs = pgTable(
    "scheduler_jobs",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: companyRef(),
        /** The subapp that owns the job, and which of its workflows runs. */
        subapp: varchar("subapp", { length: 64 }).notNull(),
        workflow: varchar("workflow", { length: 64 }).notNull(),
        /**
         * The subapp's own stable name for this job ("weekly-agenda"). Unique
         * per workspace and subapp, so creating "the" job twice converges on
         * one row. Null for jobs nobody needs to find again by name.
         */
        jobKey: varchar("job_key", { length: 160 }),
        name: varchar("name", { length: 200 }).notNull(),
        status: varchar("status", { length: 16, enum: JOB_STATUSES }).notNull().default("active"),
        scheduleKind: varchar("schedule_kind", { length: 16, enum: SCHEDULE_KINDS }).notNull(),
        /** `once`: the instant to run at. */
        runAt: timestamp("run_at", { withTimezone: true }),
        /** `interval`: seconds between slots. The phase is carried by `next_run_at`. */
        intervalSeconds: integer("interval_seconds"),
        /** `cron`: a five-field expression, read in `timezone`. */
        cronExpression: varchar("cron_expression", { length: 200 }),
        /** IANA zone the cron expression is read in. */
        timezone: varchar("timezone", { length: 64 }).notNull().default("UTC"),
        /**
         * The next slot. The tick looks for active jobs where this is at or
         * before now; null means disarmed (a one-time job whose slot was
         * taken, or a schedule with no further occurrence).
         */
        nextRunAt: timestamp("next_run_at", { withTimezone: true }),
        missedRunPolicy: varchar("missed_run_policy", { length: 16, enum: MISSED_RUN_POLICIES })
            .notNull()
            .default("catch_up_once"),
        /** How late a slot may be found before it counts as missed. */
        misfireGraceSeconds: integer("misfire_grace_seconds").notNull().default(60),
        /** May a run finish without some of its children, naming what is missing? */
        allowPartialResults: boolean("allow_partial_results").notNull().default(false),
        /** From claim until the parent stops waiting for children. */
        runTimeoutSeconds: integer("run_timeout_seconds").notNull().default(1800),
        /** Longest a child may run, counted from when it starts. The parent waits until the run's deadline. */
        childTimeoutSeconds: integer("child_timeout_seconds").notNull().default(600),
        /** Handed to the workflow as its input on every run. */
        input: jsonb("input").$type<JsonObject>().notNull().default({}),
        /** Auth id of whoever created the job; model calls count against them. */
        createdBy: varchar("created_by", { length: 256 }),
        /** Why the tick paused the job (a schedule it could not evaluate). */
        lastError: text("last_error"),
        completedAt: timestamp("completed_at", { withTimezone: true }),
        createdAt: createdAt(),
        updatedAt: updatedAt(),
    },
    table => [
        uniqueIndex("scheduler_jobs_company_subapp_key_unique").on(
            table.companyId,
            table.subapp,
            table.jobKey
        ),
        /**
         * The tick's walk: active jobs in slot order, the id breaking ties so
         * that each page starts exactly where the last one ended.
         */
        index("scheduler_jobs_due_idx").on(table.status, table.nextRunAt, table.id),
        index("scheduler_jobs_company_subapp_idx").on(table.companyId, table.subapp, table.id),
        check("scheduler_jobs_status_check", sql`${table.status} IN (${inList(JOB_STATUSES)})`),
        check(
            "scheduler_jobs_schedule_kind_check",
            sql`${table.scheduleKind} IN (${inList(SCHEDULE_KINDS)})`
        ),
        check(
            "scheduler_jobs_missed_run_policy_check",
            sql`${table.missedRunPolicy} IN (${inList(MISSED_RUN_POLICIES)})`
        ),
        check(
            "scheduler_jobs_schedule_shape_check",
            sql`(${table.scheduleKind} = 'once' AND ${table.runAt} IS NOT NULL AND ${table.intervalSeconds} IS NULL AND ${table.cronExpression} IS NULL) OR (${table.scheduleKind} = 'interval' AND ${table.intervalSeconds} IS NOT NULL AND ${table.intervalSeconds} > 0 AND ${table.runAt} IS NULL AND ${table.cronExpression} IS NULL) OR (${table.scheduleKind} = 'cron' AND ${table.cronExpression} IS NOT NULL AND ${table.runAt} IS NULL AND ${table.intervalSeconds} IS NULL)`
        ),
        check(
            "scheduler_jobs_limits_check",
            sql`${table.misfireGraceSeconds} >= 0 AND ${table.runTimeoutSeconds} > 0 AND ${table.childTimeoutSeconds} > 0`
        ),
    ]
);
export type SchedulerJobRow = InferSelectModel<typeof schedulerJobs>;

export const schedulerRuns = pgTable(
    "scheduler_runs",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: companyRef(),
        jobId: bigint("job_id", { mode: "number" })
            .notNull()
            .references(() => schedulerJobs.id, { onDelete: "cascade" }),
        /** The slot this run is for. With `job_id`, the key that makes a slot run once. */
        scheduledInstant: timestamp("scheduled_instant", { withTimezone: true }).notNull(),
        trigger: varchar("trigger", { length: 16, enum: RUN_TRIGGERS })
            .notNull()
            .default("schedule"),
        status: varchar("status", { length: 24, enum: RUN_STATUSES }).notNull().default("queued"),
        /**
         * Other overdue slots this row stands for (`catch_up_once`, `skip`).
         * Counted up to a cap; a longer gap is recorded as the cap.
         */
        missedSlots: integer("missed_slots").notNull().default(0),
        // What to run, frozen when the run was created: editing the job later
        // never changes a run that already exists.
        subapp: varchar("subapp", { length: 64 }).notNull(),
        workflow: varchar("workflow", { length: 64 }).notNull(),
        input: jsonb("input").$type<JsonObject>().notNull().default({}),
        allowPartialResults: boolean("allow_partial_results").notNull().default(false),
        runTimeoutSeconds: integer("run_timeout_seconds").notNull(),
        childTimeoutSeconds: integer("child_timeout_seconds").notNull(),
        createdBy: varchar("created_by", { length: 256 }),
        traceId: varchar("trace_id", { length: 128 }).notNull(),
        /**
         * The Inngest run that claimed this row. Every later write is fenced
         * on it, so a duplicate delivery can neither run the job a second
         * time nor overwrite its outcome.
         */
        claimToken: varchar("claim_token", { length: 128 }),
        // What was loaded for the run (model, prompts, skills), for audit.
        definitionVersion: varchar("definition_version", { length: 64 }),
        definitionHash: varchar("definition_hash", { length: 64 }),
        modelId: varchar("model_id", { length: 200 }),
        result: jsonb("result").$type<JsonValue>(),
        /** Children the result was produced without, and why. */
        missing: jsonb("missing").$type<MissingChild[]>(),
        errorCode: varchar("error_code", { length: 64 }),
        errorMessage: text("error_message"),
        usage: jsonb("usage").$type<TokenUsage>(),
        startedAt: timestamp("started_at", { withTimezone: true }),
        /** When the parent stops waiting for children. Set at claim. */
        deadlineAt: timestamp("deadline_at", { withTimezone: true }),
        waitingSince: timestamp("waiting_since", { withTimezone: true }),
        finishedAt: timestamp("finished_at", { withTimezone: true }),
        createdAt: createdAt(),
        updatedAt: updatedAt(),
        /**
         * How many times the current phase's step has started work: the
         * first phase until the plan is saved, then the last phase. Inngest
         * counts an attempt it could not deliver (the worker was down) as a
         * try too; this counts only the ones that reached a worker, so an
         * outage uses Inngest's retries and never the run's own.
         *
         * Last of the columns: it was added to the table, which puts it
         * after `updated_at`, and the declaration has to match.
         */
        phaseAttempts: integer("phase_attempts").notNull().default(0),
    },
    table => [
        uniqueIndex("scheduler_runs_job_slot_unique").on(table.jobId, table.scheduledInstant),
        /** A workspace's runs, newest first: what `runs.list` reads. */
        index("scheduler_runs_company_id_idx").on(table.companyId, table.id),
        /** The reconciler's scans: queued too long, or past the deadline. */
        index("scheduler_runs_status_created_idx").on(table.status, table.createdAt),
        index("scheduler_runs_status_deadline_idx").on(table.status, table.deadlineAt),
        check("scheduler_runs_status_check", sql`${table.status} IN (${inList(RUN_STATUSES)})`),
        check("scheduler_runs_trigger_check", sql`${table.trigger} IN (${inList(RUN_TRIGGERS)})`),
    ]
);
export type SchedulerRunRow = InferSelectModel<typeof schedulerRuns>;

export const schedulerChildTasks = pgTable(
    "scheduler_child_tasks",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: companyRef(),
        /** A child belongs to exactly this run. */
        runId: bigint("run_id", { mode: "number" })
            .notNull()
            .references(() => schedulerRuns.id, { onDelete: "cascade" }),
        /** The stable id the plan gave it; the `step.invoke` step id derives from it. */
        childKey: varchar("child_key", { length: 80 }).notNull(),
        position: integer("position").notNull(),
        title: varchar("title", { length: 300 }).notNull(),
        instructions: text("instructions").notNull(),
        input: jsonb("input").$type<JsonObject>().notNull().default({}),
        /** Skill ids the child may use; null means every skill of the workflow. */
        skills: jsonb("skills").$type<string[]>(),
        status: varchar("status", { length: 16, enum: CHILD_TASK_STATUSES })
            .notNull()
            .default("pending"),
        /** The Inngest run executing the child; fences its writes like a run's. */
        claimToken: varchar("claim_token", { length: 128 }),
        /** How many times the child's step has started work: each one that reached a worker. */
        attempts: integer("attempts").notNull().default(0),
        timeoutSeconds: integer("timeout_seconds").notNull(),
        result: jsonb("result").$type<JsonValue>(),
        errorCode: varchar("error_code", { length: 64 }),
        errorMessage: text("error_message"),
        /** When the parent stopped waiting for this child. */
        timedOutAt: timestamp("timed_out_at", { withTimezone: true }),
        /**
         * The child's own outcome arrived after its parent had stopped
         * waiting. The row then carries what the child really did, and the
         * parent's `missing` still says it was missing when the result was written.
         */
        late: boolean("late").notNull().default(false),
        usage: jsonb("usage").$type<TokenUsage>(),
        modelId: varchar("model_id", { length: 200 }),
        startedAt: timestamp("started_at", { withTimezone: true }),
        finishedAt: timestamp("finished_at", { withTimezone: true }),
        createdAt: createdAt(),
        updatedAt: updatedAt(),
    },
    table => [
        uniqueIndex("scheduler_child_tasks_run_key_unique").on(table.runId, table.childKey),
        index("scheduler_child_tasks_company_idx").on(table.companyId),
        /**
         * Children their parent stopped waiting for that have not reported:
         * the reconciler's look for ones that never will. Few rows at any time.
         */
        index("scheduler_child_tasks_unreported_idx")
            .on(table.timedOutAt)
            .where(sql`${table.status} = 'timed_out' AND ${table.finishedAt} IS NULL`),
        check(
            "scheduler_child_tasks_status_check",
            sql`${table.status} IN (${inList(CHILD_TASK_STATUSES)})`
        ),
    ]
);
export type SchedulerChildTaskRow = InferSelectModel<typeof schedulerChildTasks>;

/**
 * The dispatch outbox. A row is written in the transaction that creates its
 * run and delivered to Inngest after commit; a send that fails is retried
 * with the same `event_id`, so Inngest sees one event however often it is sent.
 */
export const schedulerDispatches = pgTable(
    "scheduler_dispatches",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: companyRef(),
        runId: bigint("run_id", { mode: "number" })
            .notNull()
            .references(() => schedulerRuns.id, { onDelete: "cascade" }),
        /** 0 for a run's first dispatch; n for its n-th re-dispatch after nothing picked it up. */
        generation: integer("generation").notNull().default(0),
        /** The Inngest event id, fixed when the row is written. */
        eventId: varchar("event_id", { length: 160 }).notNull(),
        status: varchar("status", { length: 16, enum: DISPATCH_STATUSES })
            .notNull()
            .default("pending"),
        attempts: integer("attempts").notNull().default(0),
        /** Not-before time: a claim pushes it out, a failed send backs it off. */
        nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
        lastError: text("last_error"),
        sentAt: timestamp("sent_at", { withTimezone: true }),
        createdAt: createdAt(),
        updatedAt: updatedAt(),
    },
    table => [
        uniqueIndex("scheduler_dispatches_event_unique").on(table.eventId),
        uniqueIndex("scheduler_dispatches_run_generation_unique").on(table.runId, table.generation),
        index("scheduler_dispatches_due_idx").on(table.status, table.nextAttemptAt),
        index("scheduler_dispatches_company_idx").on(table.companyId),
        check(
            "scheduler_dispatches_status_check",
            sql`${table.status} IN (${inList(DISPATCH_STATUSES)})`
        ),
    ]
);
export type SchedulerDispatchRow = InferSelectModel<typeof schedulerDispatches>;
