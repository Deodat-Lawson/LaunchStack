/**
 * Drizzle schema for the grants vertical.
 *
 * Six product tables, all company-scoped with cascade delete, prefixed
 * `pdr_ai_v2_` by the shared helper. Columns added by later migrations must
 * be declared LAST (the pg_dump parity gate compares column order).
 */
import { sql } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import {
    bigint,
    boolean,
    check,
    date,
    index,
    integer,
    jsonb,
    primaryKey,
    text,
    timestamp,
    uniqueIndex,
    varchar,
} from "drizzle-orm/pg-core";

import { company } from "@launchstack/store/schema";
import { pgTable } from "@launchstack/store/schema/helpers";

import type {
    DraftMeta,
    StoredLibraryEvidence,
    ExtractedRequest,
    Fit,
    Requirement,
    Review,
    RunInput,
    RunStep,
    RunSummary,
} from "./types";
import {
    APPLICATION_STATUSES,
    OPPORTUNITY_STATUSES,
    RUN_KINDS,
    RUN_STATUSES,
    SECTION_STATUSES,
} from "./types";

// ─── Opportunities ───────────────────────────────────────────────────────────

export const proposalOpportunities = pgTable(
    "proposal_opportunities",
    {
        id: varchar("id", { length: 64 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        source: varchar("source", { length: 16, enum: ["grants_gov", "web", "manual"] }).notNull(),
        externalId: varchar("external_id", { length: 1024 }).notNull(),
        title: varchar("title", { length: 512 }).notNull(),
        funder: varchar("funder", { length: 256 }).notNull(),
        url: text("url"),
        summary: text("summary"),
        opensOn: date("opens_on", { mode: "string" }),
        closesOn: date("closes_on", { mode: "string" }),
        status: varchar("status", { length: 16, enum: OPPORTUNITY_STATUSES })
            .notNull()
            .default("candidate"),
        amountMin: bigint("amount_min", { mode: "number" }),
        amountMax: bigint("amount_max", { mode: "number" }),
        eligibility: text("eligibility"),
        categories: jsonb("categories").$type<string[]>().notNull().default([]),
        fit: jsonb("fit").$type<Fit>(),
        runId: varchar("run_id", { length: 64 }),
        createdByUserId: varchar("created_by_user_id", { length: 256 }).notNull(),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
    },
    table => [
        uniqueIndex("proposal_opportunities_company_source_external_unique").on(
            table.companyId,
            table.source,
            table.externalId
        ),
        index("proposal_opportunities_company_status_idx").on(table.companyId, table.status),
        index("proposal_opportunities_company_closes_idx").on(table.companyId, table.closesOn),
    ]
);
export type ProposalOpportunityRow = InferSelectModel<typeof proposalOpportunities>;

// ─── Applications ────────────────────────────────────────────────────────────

export const proposalApplications = pgTable(
    "proposal_applications",
    {
        id: varchar("id", { length: 64 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        opportunityId: varchar("opportunity_id", { length: 64 }).references(
            () => proposalOpportunities.id,
            { onDelete: "set null" }
        ),
        title: varchar("title", { length: 512 }).notNull(),
        funder: varchar("funder", { length: 256 }),
        status: varchar("status", { length: 20, enum: APPLICATION_STATUSES })
            .notNull()
            .default("draft"),
        deadline: date("deadline", { mode: "string" }),
        ownerUserId: varchar("owner_user_id", { length: 256 }),
        /** The funder's request as given: pasted, fetched from a URL, or read from a Source. */
        requestText: text("request_text"),
        requestUrl: text("request_url"),
        requestDocumentId: bigint("request_document_id", { mode: "number" }),
        extracted: jsonb("extracted").$type<ExtractedRequest>(),
        requirements: jsonb("requirements").$type<Requirement[]>().notNull().default([]),
        review: jsonb("review").$type<Review>(),
        readiness: integer("readiness").notNull().default(0),
        notes: text("notes"),
        /** The Source the finished application was exported to, when it was. */
        exportedDocumentId: bigint("exported_document_id", { mode: "number" }),
        submittedAt: timestamp("submitted_at", { withTimezone: true }),
        createdByUserId: varchar("created_by_user_id", { length: 256 }).notNull(),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
    },
    table => [
        index("proposal_applications_company_status_idx").on(table.companyId, table.status),
        index("proposal_applications_company_deadline_idx").on(table.companyId, table.deadline),
    ]
);
export type ProposalApplicationRow = InferSelectModel<typeof proposalApplications>;

// ─── Sections ────────────────────────────────────────────────────────────────

export const proposalSections = pgTable(
    "proposal_sections",
    {
        id: varchar("id", { length: 64 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        applicationId: varchar("application_id", { length: 64 })
            .notNull()
            .references(() => proposalApplications.id, { onDelete: "cascade" }),
        position: integer("position").notNull(),
        key: varchar("key", { length: 64 }).notNull(),
        question: text("question").notNull(),
        guidance: text("guidance"),
        wordLimit: integer("word_limit"),
        required: boolean("required").notNull().default(true),
        status: varchar("status", { length: 16, enum: SECTION_STATUSES })
            .notNull()
            .default("empty"),
        draft: text("draft"),
        draftMeta: jsonb("draft_meta").$type<DraftMeta>(),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
    },
    table => [
        index("proposal_sections_application_position_idx").on(table.applicationId, table.position),
        index("proposal_sections_company_idx").on(table.companyId),
    ]
);
export type ProposalSectionRow = InferSelectModel<typeof proposalSections>;

// ─── Library ─────────────────────────────────────────────────────────────────

export const proposalLibraryItems = pgTable(
    "proposal_library_items",
    {
        id: varchar("id", { length: 64 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        question: text("question").notNull(),
        answer: text("answer").notNull(),
        tags: jsonb("tags").$type<string[]>().notNull().default([]),
        evidence: jsonb("evidence").$type<StoredLibraryEvidence>().notNull().default([]),
        sourceApplicationId: varchar("source_application_id", { length: 64 }).references(
            () => proposalApplications.id,
            { onDelete: "set null" }
        ),
        sourceSectionKey: varchar("source_section_key", { length: 64 }),
        uses: integer("uses").notNull().default(0),
        createdByUserId: varchar("created_by_user_id", { length: 256 }).notNull(),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
    },
    table => [index("proposal_library_items_company_idx").on(table.companyId)]
);
export type ProposalLibraryItemRow = InferSelectModel<typeof proposalLibraryItems>;

// ─── Runs ────────────────────────────────────────────────────────────────────

export const proposalRuns = pgTable(
    "proposal_runs",
    {
        id: varchar("id", { length: 64 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        kind: varchar("kind", { length: 16, enum: RUN_KINDS }).notNull(),
        executor: varchar("executor", { length: 16 }).notNull().default("poller"),
        workflowRevision: varchar("workflow_revision", { length: 64 })
            .notNull()
            .default("grants-poller-v1"),
        status: varchar("status", { length: 16, enum: RUN_STATUSES }).notNull().default("queued"),
        applicationId: varchar("application_id", { length: 64 }).references(
            () => proposalApplications.id,
            { onDelete: "cascade" }
        ),
        userId: varchar("user_id", { length: 256 }).notNull(),
        input: jsonb("input").$type<RunInput>().notNull().default({}),
        steps: jsonb("steps").$type<RunStep[]>().notNull().default([]),
        summary: jsonb("summary").$type<RunSummary>(),
        error: text("error"),
        creditsUsed: integer("credits_used").notNull().default(0),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        startedAt: timestamp("started_at", { withTimezone: true }),
        completedAt: timestamp("completed_at", { withTimezone: true }),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
    },
    table => [
        index("proposal_runs_company_created_idx").on(table.companyId, table.createdAt),
        index("proposal_runs_company_status_idx").on(table.companyId, table.status),
        index("proposal_runs_application_idx").on(table.applicationId),
        check(
            "proposal_runs_executor_revision",
            sql`(${table.executor} = 'poller' AND ${table.workflowRevision} = 'grants-poller-v1') OR (${table.executor} = 'inngest' AND ${table.workflowRevision} = 'grants-inngest-v1')`
        ),
    ]
);
export type ProposalRunRow = InferSelectModel<typeof proposalRuns>;

// Python workers claim the same durable dispatch row until the run is terminal.
export const proposalDispatch = pgTable(
    "proposal_dispatch",
    {
        runId: varchar("run_id", { length: 64 })
            .primaryKey()
            .references(() => proposalRuns.id, { onDelete: "cascade" }),
        availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
        leaseToken: varchar("lease_token", { length: 64 }),
        leaseUntil: timestamp("lease_until", { withTimezone: true }),
        attempts: integer("attempts").notNull().default(0),
    },
    table => [index("proposal_dispatch_ready_idx").on(table.availableAt)]
);

export const proposalCheckpoints = pgTable(
    "proposal_checkpoints",
    {
        runId: varchar("run_id", { length: 64 })
            .notNull()
            .references(() => proposalRuns.id, { onDelete: "cascade" }),
        stepKey: text("step_key").notNull(),
        result: jsonb("result").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    table => [primaryKey({ columns: [table.runId, table.stepKey] })]
);

export const proposalReviewRequests = pgTable(
    "proposal_review_requests",
    {
        id: varchar("id", { length: 64 }).primaryKey(),
        runId: varchar("run_id", { length: 64 })
            .notNull()
            .references(() => proposalRuns.id, { onDelete: "cascade" }),
        revision: integer("revision").notNull(),
        assessment: jsonb("assessment").notNull(),
        deadline: timestamp("deadline", { withTimezone: true }).notNull(),
        decision: varchar("decision", { length: 16 }),
        feedback: text("feedback"),
        reviewer: varchar("reviewer", { length: 256 }),
        decidedAt: timestamp("decided_at", { withTimezone: true }),
    },
    table => [uniqueIndex("proposal_review_revision_unique").on(table.runId, table.revision)]
);

// A submission receipt survives deletion of its targets, so a late retry cannot recreate them.
export const proposalSubmissions = pgTable(
    "proposal_submissions",
    {
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        userId: varchar("user_id", { length: 256 }).notNull(),
        key: varchar("key", { length: 200 }).notNull(),
        digest: varchar("digest", { length: 64 }).notNull(),
        runId: varchar("run_id", { length: 64 }).references(() => proposalRuns.id, {
            onDelete: "set null",
        }),
        applicationId: varchar("application_id", { length: 64 }).references(
            () => proposalApplications.id,
            { onDelete: "set null" }
        ),
    },
    table => [primaryKey({ columns: [table.companyId, table.userId, table.key] })]
);

// Commit the dispatch intent alongside admission or the review decision. Event
// contents are reconstructed from the scoped run and request rows at delivery.
export const proposalOutbox = pgTable(
    "proposal_outbox",
    {
        id: varchar("id", { length: 96 }).primaryKey(),
        runId: varchar("run_id", { length: 64 })
            .notNull()
            .references(() => proposalRuns.id, { onDelete: "cascade" }),
        requestId: varchar("request_id", { length: 64 }).references(
            () => proposalReviewRequests.id,
            { onDelete: "cascade" }
        ),
        generation: integer("generation").notNull().default(0),
        attempts: integer("attempts").notNull().default(0),
        availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
        sentAt: timestamp("sent_at", { withTimezone: true }),
        consumedAt: timestamp("consumed_at", { withTimezone: true }),
    },
    table => [
        index("proposal_outbox_ready_idx")
            .on(table.availableAt)
            .where(sql`${table.consumedAt} IS NULL`),
    ]
);

export const proposalPlatformCalls = pgTable(
    "proposal_platform_calls",
    {
        runId: varchar("run_id", { length: 64 })
            .notNull()
            .references(() => proposalRuns.id, { onDelete: "cascade" }),
        stepKey: text("step_key").notNull(),
        callKey: text("call_key").notNull(),
        fingerprint: text("fingerprint").notNull(),
        response: jsonb("response"),
        createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    },
    table => [primaryKey({ columns: [table.runId, table.stepKey, table.callKey] })]
);

export const grantsServiceCredential = pgTable(
    "grants_service_credential",
    {
        id: boolean("id").primaryKey().default(true),
        token: text("token").notNull(),
    },
    table => [check("grants_service_singleton", sql`${table.id}`)]
);
