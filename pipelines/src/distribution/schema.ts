/**
 * Drizzle schema for the distribution pipeline (design §4.3).
 *
 * Ten product tables, all company-scoped with cascade delete, prefixed
 * `pdr_ai_v2_` by the shared helper. Columns added by later migrations must
 * be declared LAST (the pg_dump parity gate compares column order).
 */
import { sql } from "drizzle-orm";
import type { InferSelectModel } from "drizzle-orm";
import {
    bigint,
    bigserial,
    boolean,
    date,
    doublePrecision,
    index,
    integer,
    jsonb,
    real,
    text,
    timestamp,
    uniqueIndex,
    varchar,
} from "drizzle-orm/pg-core";

import { company } from "@launchstack/store/schema";
import { pgTable } from "@launchstack/store/schema/helpers";

import type {
    DiscoveryPlan,
    Dossier,
    FitBreakdown,
    RunEndReason,
    RunInput,
    RunOptions,
    RunSummary,
    ScreeningState,
    Territory,
} from "./types";
import { PARTNER_KINDS, RELATIONSHIP_STAGES, RUN_STATUSES } from "./types";

// ─── Programs ────────────────────────────────────────────────────────────────

export const distributionPrograms = pgTable(
    "distribution_programs",
    {
        id: varchar("id", { length: 256 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        createdByUserId: varchar("created_by_user_id", { length: 256 }).notNull(),
        name: varchar("name", { length: 256 }).notNull(),
        offering: text("offering").notNull(),
        categories: jsonb("categories").$type<string[]>().notNull().default([]),
        hsCodes: jsonb("hs_codes").$type<string[]>().notNull().default([]),
        targetTerritories: jsonb("target_territories").$type<Territory[]>().notNull().default([]),
        partnerKinds: jsonb("partner_kinds").$type<string[]>().notNull().default([]),
        constraints: text("constraints"),
        knownPartnerDomains: jsonb("known_partner_domains").$type<string[]>().notNull().default([]),
        status: varchar("status", { length: 32, enum: ["active", "archived"] })
            .notNull()
            .default("active"),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
        // Added by a later migration, so it is last: ADD COLUMN appends, and
        // CI compares the migrated table with one built from this file.
        /** Domains of customers the tenant names: lookalike seeds, never prospected themselves. */
        customerDomains: jsonb("customer_domains").$type<string[]>().notNull().default([]),
        /** "partners" (would buy what the seller offers) or "companies" (match a description). */
        intent: varchar("intent", { length: 16, enum: ["partners", "companies"] })
            .notNull()
            .default("partners"),
    },
    table => ({
        companyIdx: index("distribution_programs_company_idx").on(table.companyId),
    })
);
export type DistributionProgramRow = InferSelectModel<typeof distributionPrograms>;

// ─── Runs ────────────────────────────────────────────────────────────────────

export const distributionRuns = pgTable(
    "distribution_runs",
    {
        id: varchar("id", { length: 256 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        programId: varchar("program_id", { length: 256 })
            .notNull()
            .references(() => distributionPrograms.id, { onDelete: "cascade" }),
        userId: varchar("user_id", { length: 256 }).notNull(),
        status: varchar("status", { length: 32, enum: RUN_STATUSES }).notNull().default("queued"),
        options: jsonb("options").$type<RunOptions>().notNull(),
        plan: jsonb("plan").$type<DiscoveryPlan>(),
        summary: jsonb("summary").$type<RunSummary>(),
        /** The shortlist the enrich stage works through, in order. */
        candidateOrgIds: jsonb("candidate_org_ids").$type<string[]>(),
        creditsUsed: integer("credits_used").notNull().default(0),
        errorMessage: text("error_message"),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        startedAt: timestamp("started_at", { withTimezone: true }),
        completedAt: timestamp("completed_at", { withTimezone: true }),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
        // Added by a later migration, so it is last: ADD COLUMN appends, and
        // CI compares the migrated table with one built from this file.
        /** The segment and answers the run works from, frozen at creation. */
        input: jsonb("input").$type<RunInput>(),
        /** Why a run ended before its shortlist was done ("out_of_credits"); null otherwise. */
        endReason: varchar("end_reason", { length: 32 }).$type<RunEndReason>(),
    },
    table => ({
        companyIdx: index("distribution_runs_company_idx").on(table.companyId),
        programIdx: index("distribution_runs_program_idx").on(table.programId),
        companyStatusIdx: index("distribution_runs_company_status_idx").on(
            table.companyId,
            table.status
        ),
    })
);
export type DistributionRunRow = InferSelectModel<typeof distributionRuns>;

// ─── Organisations ───────────────────────────────────────────────────────────

export const partnerOrgs = pgTable(
    "partner_orgs",
    {
        id: varchar("id", { length: 256 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        /** From @launchstack/tools/org-resolver — "d:<domain>" or "n:<name>|<cc>". */
        resolveKey: varchar("resolve_key", { length: 512 }).notNull(),
        name: varchar("name", { length: 512 }).notNull(),
        domain: varchar("domain", { length: 256 }),
        country: varchar("country", { length: 2 }),
        region: varchar("region", { length: 128 }),
        city: varchar("city", { length: 128 }),
        lat: doublePrecision("lat"),
        lng: doublePrecision("lng"),
        roles: jsonb("roles").$type<string[]>().notNull().default([]),
        categories: jsonb("categories").$type<string[]>().notNull().default([]),
        sizeBand: varchar("size_band", { length: 32 }),
        description: text("description"),
        /** Link to a knowledge-graph organisation entity when one matches. */
        kgEntityId: bigint("kg_entity_id", { mode: "number" }),
        firstSeenRunId: varchar("first_seen_run_id", { length: 256 }),
        lastEnrichedAt: timestamp("last_enriched_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
        // Added by a later migration, so they are last: ADD COLUMN appends, and
        // CI compares the migrated table with one built from this file.
        /** The homepage's own share image and icon, as it declares them (https). */
        imageUrl: varchar("image_url", { length: 2048 }),
        iconUrl: varchar("icon_url", { length: 2048 }),
        /** When the site was last checked for pictures, found or not. */
        picturesCheckedAt: timestamp("pictures_checked_at", { withTimezone: true }),
    },
    table => ({
        resolveKeyUnique: uniqueIndex("partner_orgs_company_resolve_key_unique").on(
            table.companyId,
            table.resolveKey
        ),
        companyIdx: index("partner_orgs_company_idx").on(table.companyId),
        domainIdx: index("partner_orgs_domain_idx").on(table.domain),
    })
);
export type PartnerOrgRow = InferSelectModel<typeof partnerOrgs>;

// ─── Evidence ────────────────────────────────────────────────────────────────

export const partnerEvidence = pgTable(
    "partner_evidence",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        orgId: varchar("org_id", { length: 256 })
            .notNull()
            .references(() => partnerOrgs.id, { onDelete: "cascade" }),
        runId: varchar("run_id", { length: 256 }).references(() => distributionRuns.id, {
            onDelete: "set null",
        }),
        kind: varchar("kind", { length: 32 }).notNull(),
        claim: text("claim").notNull(),
        sourceUrl: text("source_url").notNull(),
        quote: text("quote"),
        confidence: real("confidence").notNull().default(0.5),
        capturedAt: timestamp("captured_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        provenance: jsonb("provenance").$type<Record<string, unknown>>(),
    },
    table => ({
        orgIdx: index("partner_evidence_org_idx").on(table.orgId),
        companyIdx: index("partner_evidence_company_idx").on(table.companyId),
        runIdx: index("partner_evidence_run_idx").on(table.runId),
    })
);
export type PartnerEvidenceRow = InferSelectModel<typeof partnerEvidence>;

// ─── Relationships ───────────────────────────────────────────────────────────

export const partnerRelationships = pgTable(
    "partner_relationships",
    {
        id: varchar("id", { length: 256 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        programId: varchar("program_id", { length: 256 })
            .notNull()
            .references(() => distributionPrograms.id, { onDelete: "cascade" }),
        orgId: varchar("org_id", { length: 256 })
            .notNull()
            .references(() => partnerOrgs.id, { onDelete: "cascade" }),
        kind: varchar("kind", { length: 32, enum: PARTNER_KINDS }).notNull(),
        territory: jsonb("territory").$type<Territory>(),
        stage: varchar("stage", { length: 32, enum: RELATIONSHIP_STAGES })
            .notNull()
            .default("lead"),
        fitScore: integer("fit_score"),
        fitRationale: text("fit_rationale"),
        fitBreakdown: jsonb("fit_breakdown").$type<FitBreakdown>(),
        riskFlags: jsonb("risk_flags").$type<string[]>().notNull().default([]),
        screening: jsonb("screening").$type<ScreeningState>(),
        dossier: jsonb("dossier").$type<Dossier>(),
        ownerUserId: varchar("owner_user_id", { length: 256 }),
        nextAction: text("next_action"),
        nextActionAt: timestamp("next_action_at", { withTimezone: true }),
        lastActivityAt: timestamp("last_activity_at", { withTimezone: true }),
        dossierDocumentId: bigint("dossier_document_id", { mode: "number" }),
        source: varchar("source", { length: 16, enum: ["discovery", "manual", "import"] })
            .notNull()
            .default("discovery"),
        stageChangedAt: timestamp("stage_changed_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
        // Added by a later migration, so they are last: ADD COLUMN appends, and
        // CI compares the migrated table with one built from this file.
        /** When research last actually ran for this company in this segment (not reused). */
        researchedAt: timestamp("researched_at", { withTimezone: true }),
        /** `researchInputKey` of the run input that research was done for. */
        researchedFor: varchar("researched_for", { length: 64 }),
    },
    table => ({
        programOrgKindUnique: uniqueIndex("partner_relationships_program_org_kind_unique").on(
            table.companyId,
            table.programId,
            table.orgId,
            table.kind
        ),
        companyIdx: index("partner_relationships_company_idx").on(table.companyId),
        programIdx: index("partner_relationships_program_idx").on(table.programId),
        stageIdx: index("partner_relationships_stage_idx").on(table.companyId, table.stage),
    })
);
export type PartnerRelationshipRow = InferSelectModel<typeof partnerRelationships>;

// ─── Run results ─────────────────────────────────────────────────────────────

/**
 * What each run found, as that run scored it. A relationship is the company's
 * one row in the segment (its stage, notes and people) and a later run
 * rescores it in place; this keeps every run's own result beside it, so runs
 * can be compared and a past run read back as it was.
 */
export const distributionRunResults = pgTable(
    "distribution_run_results",
    {
        runId: varchar("run_id", { length: 256 })
            .notNull()
            .references(() => distributionRuns.id, { onDelete: "cascade" }),
        relationshipId: varchar("relationship_id", { length: 256 })
            .notNull()
            .references(() => partnerRelationships.id, { onDelete: "cascade" }),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        orgId: varchar("org_id", { length: 256 })
            .notNull()
            .references(() => partnerOrgs.id, { onDelete: "cascade" }),
        fitScore: integer("fit_score"),
        fitBreakdown: jsonb("fit_breakdown").$type<FitBreakdown>(),
        rationale: text("rationale"),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
    },
    table => ({
        runRelationshipUnique: uniqueIndex("distribution_run_results_run_relationship_unique").on(
            table.runId,
            table.relationshipId
        ),
        companyIdx: index("distribution_run_results_company_idx").on(table.companyId),
        // A relationship or organisation deleted cascades here without a scan.
        relationshipIdx: index("distribution_run_results_relationship_idx").on(
            table.relationshipId
        ),
        orgIdx: index("distribution_run_results_org_idx").on(table.orgId),
    })
);
export type DistributionRunResultRow = InferSelectModel<typeof distributionRunResults>;

// ─── Events ──────────────────────────────────────────────────────────────────

export const relationshipEvents = pgTable(
    "relationship_events",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        relationshipId: varchar("relationship_id", { length: 256 })
            .notNull()
            .references(() => partnerRelationships.id, { onDelete: "cascade" }),
        type: varchar("type", { length: 32 }).notNull(),
        payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
        actorUserId: varchar("actor_user_id", { length: 256 }),
        /** Cross-reference: a campaign id, a note id, a document id. */
        ref: varchar("ref", { length: 256 }),
        occurredAt: timestamp("occurred_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
    },
    table => ({
        relationshipIdx: index("relationship_events_relationship_idx").on(table.relationshipId),
        companyIdx: index("relationship_events_company_idx").on(table.companyId),
    })
);
export type RelationshipEventRow = InferSelectModel<typeof relationshipEvents>;

// ─── Stage history ───────────────────────────────────────────────────────────

/**
 * One row per stint a deal spent in a stage: entered, and left (null while
 * it is still there). Written in the same transaction as every stage change,
 * so "how long do deals sit in Proposal?" is one query over this table —
 * including the deals sitting there right now, which pairing stage_changed
 * events could never count. At most one open stint per deal.
 */
export const dealStageHistory = pgTable(
    "deal_stage_history",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        relationshipId: varchar("relationship_id", { length: 256 })
            .notNull()
            .references(() => partnerRelationships.id, { onDelete: "cascade" }),
        stage: varchar("stage", { length: 32, enum: RELATIONSHIP_STAGES }).notNull(),
        enteredAt: timestamp("entered_at", { withTimezone: true }).notNull(),
        exitedAt: timestamp("exited_at", { withTimezone: true }),
        actorUserId: varchar("actor_user_id", { length: 256 }),
    },
    table => ({
        relationshipIdx: index("deal_stage_history_relationship_idx").on(
            table.relationshipId,
            table.enteredAt
        ),
        companyStageIdx: index("deal_stage_history_company_stage_idx").on(
            table.companyId,
            table.stage
        ),
        oneOpenStint: uniqueIndex("deal_stage_history_one_open_unique")
            .on(table.relationshipId)
            .where(sql`${table.exitedAt} is null`),
    })
);
export type DealStageHistoryRow = InferSelectModel<typeof dealStageHistory>;

// ─── Agreements ──────────────────────────────────────────────────────────────

export const distributionAgreements = pgTable(
    "distribution_agreements",
    {
        id: varchar("id", { length: 256 }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        relationshipId: varchar("relationship_id", { length: 256 })
            .notNull()
            .references(() => partnerRelationships.id, { onDelete: "cascade" }),
        territory: jsonb("territory").$type<Territory[]>(),
        exclusivity: varchar("exclusivity", { length: 16, enum: ["none", "exclusive", "semi"] })
            .notNull()
            .default("none"),
        startsOn: date("starts_on"),
        endsOn: date("ends_on"),
        terms: jsonb("terms").$type<Record<string, unknown>>().notNull().default({}),
        documentId: bigint("document_id", { mode: "number" }),
        renewalReminderAt: timestamp("renewal_reminder_at", { withTimezone: true }),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
        updatedAt: timestamp("updated_at", { withTimezone: true }).$onUpdate(() => new Date()),
    },
    table => ({
        relationshipIdx: index("distribution_agreements_relationship_idx").on(table.relationshipId),
        companyIdx: index("distribution_agreements_company_idx").on(table.companyId),
    })
);
export type DistributionAgreementRow = InferSelectModel<typeof distributionAgreements>;

// ─── Market edges ────────────────────────────────────────────────────────────

export const marketEdges = pgTable(
    "market_edges",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        fromOrgId: varchar("from_org_id", { length: 256 })
            .notNull()
            .references(() => partnerOrgs.id, { onDelete: "cascade" }),
        toOrgId: varchar("to_org_id", { length: 256 }).references(() => partnerOrgs.id, {
            onDelete: "set null",
        }),
        /** When the target is a brand rather than a resolved organisation. */
        toBrand: varchar("to_brand", { length: 256 }),
        kind: varchar("kind", {
            length: 32,
            enum: ["distributes_for", "stocks", "imports_from", "competes_with"],
        }).notNull(),
        evidenceId: bigint("evidence_id", { mode: "number" }).references(() => partnerEvidence.id, {
            onDelete: "set null",
        }),
        runId: varchar("run_id", { length: 256 }),
        createdAt: timestamp("created_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
    },
    table => ({
        companyIdx: index("market_edges_company_idx").on(table.companyId),
        fromIdx: index("market_edges_from_idx").on(table.fromOrgId),
        brandIdx: index("market_edges_brand_idx").on(table.companyId, table.toBrand),
    })
);
export type MarketEdgeRow = InferSelectModel<typeof marketEdges>;

// ─── Fit verdicts ────────────────────────────────────────────────────────────

/**
 * What the fit check said about a company for a segment: one row per
 * organisation and program, holding the latest verdict. Kept so the next
 * run's ranking starts from what earlier runs learned (./learn) instead of
 * from nothing. People's own decisions need no row here: they are the stage
 * of the deal (won, lost).
 *
 * A company the fit check turned away never gets a partner_orgs row, so the
 * verdict carries the company's own words as the ranking read them.
 */
export const distributionFitVerdicts = pgTable(
    "distribution_fit_verdicts",
    {
        id: bigserial("id", { mode: "number" }).primaryKey(),
        companyId: bigint("company_id", { mode: "bigint" })
            .notNull()
            .references(() => company.id, { onDelete: "cascade" }),
        programId: varchar("program_id", { length: 256 })
            .notNull()
            .references(() => distributionPrograms.id, { onDelete: "cascade" }),
        /** From @launchstack/tools/org-resolver, as partner_orgs.resolve_key. */
        resolveKey: varchar("resolve_key", { length: 512 }).notNull(),
        name: varchar("name", { length: 512 }).notNull(),
        /** The company's listing in its own words (./semantic's companyText): what a ranking reads. */
        text: text("text").notNull(),
        fit: boolean("fit").notNull(),
        reason: text("reason"),
        /** `listing`: judged on its listing, before research. `research`: judged on what research found. */
        basis: varchar("basis", { length: 16, enum: ["listing", "research"] }).notNull(),
        /**
         * Hash of the question the fit check was asked (./shortlist's
         * segmentKey): a rewritten or moved segment starts afresh.
         */
        segmentKey: varchar("segment_key", { length: 64 }).notNull(),
        runId: varchar("run_id", { length: 256 }).references(() => distributionRuns.id, {
            onDelete: "set null",
        }),
        judgedAt: timestamp("judged_at", { withTimezone: true })
            .default(sql`CURRENT_TIMESTAMP`)
            .notNull(),
    },
    table => ({
        programOrgUnique: uniqueIndex("distribution_fit_verdicts_program_org_unique").on(
            table.companyId,
            table.programId,
            table.resolveKey
        ),
        companyIdx: index("distribution_fit_verdicts_company_idx").on(table.companyId),
        programIdx: index("distribution_fit_verdicts_program_idx").on(
            table.programId,
            table.judgedAt
        ),
    })
);
export type DistributionFitVerdictRow = InferSelectModel<typeof distributionFitVerdicts>;
