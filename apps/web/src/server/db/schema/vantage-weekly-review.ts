import { sql } from "drizzle-orm";
import {
    bigint,
    boolean,
    check,
    date,
    foreignKey,
    index,
    integer,
    jsonb,
    numeric,
    primaryKey,
    text,
    timestamp,
    unique,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";
import { pgTable } from "@launchstack/store/schema/helpers";

export const vantageWeeklyReviewRuns = pgTable(
    "vantage_weekly_review_runs",
    {
        id: uuid("id").primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" }).notNull(),
        ownerId: text("owner_id").notNull(),
        weekStart: date("week_start").notNull(),
        idempotencyKey: text("idempotency_key").notNull(),
        inputHash: text("input_hash").notNull(),
        status: text("status").notNull(),
        schemaVersion: text("schema_version").notNull().default("vantage-weekly-review/v2.1"),
        dependencies: jsonb("dependencies").notNull(),
        ciphertext: text("ciphertext"),
        keyVersion: integer("key_version"),
        retrievalMode: text("retrieval_mode").notNull().default("topic_first"),
        pinnedCutoff: timestamp("pinned_cutoff", { withTimezone: true }),
        pinnedAsOf: timestamp("pinned_as_of", { withTimezone: true }),
        authorityEpoch: text("authority_epoch"),
        explorationDispatched: boolean("exploration_dispatched").notNull().default(false),
        explorationDeadlineAt: timestamp("exploration_deadline_at", { withTimezone: true }),
        snapshotHash: text("snapshot_hash"),
        lastDispatchAt: timestamp("last_dispatch_at", { withTimezone: true }),
        generationDispatched: boolean("generation_dispatched").notNull().default(false),
        judgeDispatched: boolean("judge_dispatched").notNull().default(false),
        failureCode: text("failure_code"),
        reviewVersion: integer("review_version").notNull().default(1),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
        acceptedAt: timestamp("accepted_at", { withTimezone: true }),
        failureRecord: jsonb("failure_record"),
        /** The active pointer's version this run reserved against; activation compares it. */
        expectedActiveVersion: bigint("expected_active_version", { mode: "bigint" }),
    },
    t => ({
        operation: unique("pdr_ai_v2_vantage_weekly_revi_company_id_owner_id_idempoten_key").on(
            t.companyId,
            t.ownerId,
            t.idempotencyKey
        ),
        retrievalValid: check(
            "vantage_weekly_review_runs_retrieval_mode_check",
            sql`${t.retrievalMode} IN ('topic_first')`
        ),
        statusValid: check(
            "pdr_ai_v2_vantage_weekly_review_runs_status_check",
            sql`${t.status} IN ('reserved','accepted','failed')`
        ),
        ciphertextValid: check(
            "pdr_ai_v2_vantage_weekly_review_runs_check",
            sql`(${t.status}='accepted') = (${t.ciphertext} IS NOT NULL)`
        ),
        history: index("vantage_weekly_review_owner_history").on(
            t.companyId,
            t.ownerId,
            t.weekStart
        ),
    })
);
/** Content-free physical provider attempts, separate from ephemeral trace data.
 * An unsettled row is intentionally unknown accounting, never a zero-cost result. */
export const vantageWeeklyReviewProviderAttempts = pgTable(
    "vantage_weekly_review_provider_attempts",
    {
        id: uuid("id").primaryKey(),
        runId: uuid("run_id")
            .notNull()
            .references(() => vantageWeeklyReviewRuns.id, { onDelete: "cascade" }),
        companyId: bigint("company_id", { mode: "bigint" }).notNull(),
        ownerId: text("owner_id").notNull(),
        stage: text("stage").notNull(),
        attemptOrdinal: integer("attempt_ordinal").notNull(),
        messageBytes: integer("message_bytes"),
        outcome: jsonb("outcome"),
        startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
        settledAt: timestamp("settled_at", { withTimezone: true }),
        /** When an expired run's unsettled attempt was metered at an estimate; a late
         * settlement still journals its outcome but does not meter a second time. */
        estimateMeteredAt: timestamp("estimate_metered_at", { withTimezone: true }),
        recoverySlot: integer("recovery_slot"),
        recoveryStep: jsonb("recovery_step"),
        reservedMaximumUsd: numeric("reserved_maximum_usd", { precision: 18, scale: 8 }),
        taskId: uuid("task_id"),
        taskClaimToken: uuid("task_claim_token"),
        taskAttemptId: uuid("task_attempt_id"),
        taskTurn: integer("task_turn"),
    },
    t => ({
        history: index("vantage_review_provider_attempt_run").on(
            t.companyId,
            t.ownerId,
            t.runId,
            t.startedAt
        ),
        citationRepairOnce: uniqueIndex("vantage_review_citation_repair_once")
            .on(t.runId)
            .where(sql`${t.stage}='citation_repair'`),
        formatRepairOnce: uniqueIndex("vantage_review_format_repair_once")
            .on(t.runId)
            .where(sql`${t.stage}='format_repair' AND ${t.recoverySlot} IS NULL`),
        recoveryAttemptOnce: uniqueIndex("vantage_review_recovery_attempt_once")
            .on(t.runId, t.stage, t.recoverySlot, t.attemptOrdinal)
            .where(sql`${t.recoverySlot} IS NOT NULL`),
        scalarRewriteOnce: uniqueIndex("vantage_review_scalar_rewrite_once")
            .on(t.runId, t.attemptOrdinal)
            .where(sql`${t.stage}='format_repair' AND ${t.recoveryStep} ? 'scalarAttempt'`),
        recoveryValid: check(
            "vantage_review_recovery_slot",
            sql`(${t.recoverySlot} IS NULL AND ${t.recoveryStep} IS NULL) OR
                (${t.recoverySlot} IS NOT NULL AND ${t.recoverySlot} BETWEEN 1 AND 4 AND ${t.recoveryStep} IS NOT NULL AND
                 ${t.stage} IN ('generation','format_repair','judge') AND
                 coalesce(jsonb_typeof(${t.recoveryStep})='object' AND
                    ${t.recoveryStep}->>'stage'=${t.stage} AND
                    ${t.recoveryStep}->'generation' IN ('1'::jsonb,'2'::jsonb) AND
                    ${t.recoveryStep}->'revision' IN ('0'::jsonb,'1'::jsonb) AND
                    ${t.recoverySlot}=(((${t.recoveryStep}->>'generation')::int-1)*2+(${t.recoveryStep}->>'revision')::int+1) AND
                    CASE WHEN ${t.stage}='judge' THEN ${t.attemptOrdinal} BETWEEN 1 AND 2 AND
                            ${t.recoveryStep}->'judgeAttempt'=to_jsonb(${t.attemptOrdinal}) AND NOT (${t.recoveryStep} ? 'scalarAttempt')
                         WHEN ${t.stage}='format_repair' AND ${t.recoveryStep} ? 'scalarAttempt' THEN ${t.attemptOrdinal} BETWEEN 1 AND 3 AND
                            ${t.recoveryStep}->'scalarAttempt'=to_jsonb(${t.attemptOrdinal}) AND NOT (${t.recoveryStep} ? 'judgeAttempt')
                         ELSE ${t.attemptOrdinal}=1 AND NOT (${t.recoveryStep} ?| ARRAY['judgeAttempt','scalarAttempt']) END, false))`
        ),
        stageValid: check(
            "vantage_review_provider_attempt_stage",
            sql`${t.stage} IN ('digest','exploration','generation','citation_repair','format_repair','judge','decomposition','task_execution')`
        ),
        ordinalValid: check("vantage_review_provider_attempt_ordinal", sql`${t.attemptOrdinal}>0`),
        bytesValid: check(
            "vantage_review_provider_attempt_bytes",
            sql`${t.messageBytes} IS NULL OR ${t.messageBytes}>=0`
        ),
        reservedMaximumValid: check(
            "vantage_review_provider_attempt_reserved_maximum",
            sql`${t.reservedMaximumUsd} IS NULL OR (${t.reservedMaximumUsd}>=0 AND ${t.reservedMaximumUsd}<>'NaN'::numeric)`
        ),
        taskExecutionValid: check(
            "vantage_review_task_attempt_context",
            sql`(${t.taskId} IS NULL AND ${t.taskClaimToken} IS NULL AND ${t.taskAttemptId} IS NULL AND ${t.taskTurn} IS NULL) OR
                (${t.stage}='task_execution' AND ${t.taskId} IS NOT NULL AND ${t.taskClaimToken} IS NOT NULL AND ${t.taskAttemptId} IS NOT NULL AND ${t.taskTurn} IS NOT NULL AND ${t.taskTurn} BETWEEN 1 AND 6)`
        ),
        taskExecutionOnce: uniqueIndex("vantage_review_task_execution_attempt_once")
            .on(t.taskId, t.taskAttemptId, t.taskTurn, t.attemptOrdinal)
            .where(sql`${t.taskId} IS NOT NULL`),
        outcomeValid: check(
            "vantage_review_provider_attempt_settlement",
            sql`(${t.settledAt} IS NULL) = (${t.outcome} IS NULL)`
        ),
    })
);
export const vantageWeeklyReviewRunManifests = pgTable("vantage_weekly_review_run_manifests", {
    runId: uuid("run_id")
        .primaryKey()
        .references(() => vantageWeeklyReviewRuns.id, { onDelete: "cascade" }),
    companyId: bigint("company_id", { mode: "bigint" }).notNull(),
    ownerId: text("owner_id").notNull(),
    manifestHash: text("manifest_hash").notNull(),
    manifest: jsonb("manifest").notNull(),
    trace: jsonb("trace"),
    digestIds: jsonb("digest_ids"),
    snapshotCommitment: jsonb("snapshot_commitment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const vantageWeeklyReviewActive = pgTable(
    "vantage_weekly_review_active",
    {
        companyId: bigint("company_id", { mode: "bigint" }).notNull(),
        ownerId: text("owner_id").notNull(),
        weekStart: date("week_start").notNull(),
        runId: uuid("run_id").notNull(),
        /** Bumped on every pointer write, so a restore-and-back cannot pass for "unchanged". */
        version: bigint("version", { mode: "bigint" })
            .notNull()
            .default(sql`1`),
    },
    t => ({
        pk: primaryKey({
            name: "pdr_ai_v2_vantage_weekly_review_active_pkey",
            columns: [t.companyId, t.ownerId, t.weekStart],
        }),
        run: foreignKey({
            name: "pdr_ai_v2_vantage_weekly_review_active_run_id_fkey",
            columns: [t.runId],
            foreignColumns: [vantageWeeklyReviewRuns.id],
        }),
    })
);
export const vantageWeeklyReviewDecisions = pgTable(
    "vantage_weekly_review_decisions",
    {
        id: uuid("id").primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" }).notNull(),
        runId: uuid("run_id").notNull(),
        actorId: text("actor_id").notNull(),
        idempotencyKey: text("idempotency_key").notNull(),
        payloadHash: text("payload_hash").notNull(),
        ciphertext: text("ciphertext").notNull(),
        version: integer("version").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    t => ({
        operation: unique("pdr_ai_v2_vantage_weekly_revi_company_id_run_id_actor_id_id_key").on(
            t.companyId,
            t.runId,
            t.actorId,
            t.idempotencyKey
        ),
        revision: unique("pdr_ai_v2_vantage_weekly_review_decisions_run_id_version_key").on(
            t.runId,
            t.version
        ),
        run: foreignKey({
            name: "pdr_ai_v2_vantage_weekly_review_decisions_run_id_fkey",
            columns: [t.runId],
            foreignColumns: [vantageWeeklyReviewRuns.id],
        }),
    })
);
/** Retained across document deletion so old MVCC snapshots conflict on source edits. */
export const vantageSourceFences = pgTable("vantage_source_fences", {
    documentId: bigint("document_id", { mode: "bigint" }).primaryKey(),
    version: bigint("version", { mode: "bigint" })
        .notNull()
        .default(sql`1`),
});
export const vantageWeeklyReviewEpochs = pgTable("vantage_weekly_review_epochs", {
    companyId: bigint("company_id", { mode: "bigint" }).primaryKey(),
    version: bigint("version", { mode: "bigint" })
        .notNull()
        .default(sql`1`),
});
export const vantageWeeklyReviewPolicy = pgTable("vantage_weekly_review_policy", {
    companyId: bigint("company_id", { mode: "bigint" }).primaryKey(),
    architectureDocumentId: bigint("architecture_document_id", { mode: "bigint" }).notNull(),
    requiredDocumentIds: jsonb("required_document_ids")
        .notNull()
        .default(sql`'[]'::jsonb`),
    requiredSourceScopes: jsonb("required_source_scopes")
        .notNull()
        .default(sql`'{}'::jsonb`),
    version: integer("version").notNull().default(1),
});
export const vantageWeeklyReviewPreferences = pgTable(
    "vantage_weekly_review_preferences",
    {
        companyId: bigint("company_id", { mode: "bigint" }).notNull(),
        actorId: text("actor_id").notNull(),
        starDocumentIds: jsonb("star_document_ids")
            .notNull()
            .default(sql`'[]'::jsonb`),
        starSourceScopes: jsonb("star_source_scopes")
            .notNull()
            .default(sql`'{}'::jsonb`),
        businessRoleContext: jsonb("business_role_context"),
        version: integer("version").notNull().default(1),
    },
    t => ({
        pk: primaryKey({
            name: "pdr_ai_v2_vantage_weekly_review_preferences_pkey",
            columns: [t.companyId, t.actorId],
        }),
    })
);

export const vantageWeeklyReviewActivationEvents = pgTable(
    "vantage_weekly_review_activation_events",
    {
        id: uuid("id").primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" }).notNull(),
        ownerId: text("owner_id").notNull(),
        weekStart: date("week_start").notNull(),
        actorId: text("actor_id").notNull(),
        idempotencyKey: text("idempotency_key").notNull(),
        payloadHash: text("payload_hash").notNull(),
        kind: text("kind").notNull(),
        previousRunId: uuid("previous_run_id"),
        runId: uuid("run_id").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    t => ({
        operation: unique("pdr_ai_v2_vantage_weekly_revi_company_id_owner_id_idempote_key1").on(
            t.companyId,
            t.ownerId,
            t.idempotencyKey
        ),
        run: foreignKey({
            name: "pdr_ai_v2_vantage_weekly_review_activation_events_run_id_fkey",
            columns: [t.runId],
            foreignColumns: [vantageWeeklyReviewRuns.id],
        }),
        previous: foreignKey({
            name: "pdr_ai_v2_vantage_weekly_review_activation_previous_run_id_fkey",
            columns: [t.previousRunId],
            foreignColumns: [vantageWeeklyReviewRuns.id],
        }),
        kindValid: check(
            "pdr_ai_v2_vantage_weekly_review_activation_events_kind_check",
            sql`${t.kind} IN ('accepted','restored')`
        ),
    })
);

export const vantageDigestScanCursors = pgTable("vantage_digest_scan_cursors", {
    scope: text("scope").primaryKey(),
    lastVersionId: bigint("last_version_id", { mode: "bigint" })
        .notNull()
        .default(sql`0`),
});
