/**
 * Distribution pipeline — shared types (zod + inferred).
 *
 * The vocabulary of the design doc (§4.3): a *program* is the partner
 * profile to recruit against; a *run* is one discovery job; an *org* is a
 * resolved organisation; *evidence* is a fact with a source; a
 * *relationship* is the tenant's pipeline row for an org in a program.
 */
import { z } from "zod";

// ─── Vocabulary ──────────────────────────────────────────────────────────────

export const PARTNER_KINDS = [
    "importer",
    "distributor",
    "wholesaler",
    "retailer",
    "agent",
    "reseller",
    "supplier",
] as const;
export const PartnerKindSchema = z.enum(PARTNER_KINDS);
export type PartnerKind = z.infer<typeof PartnerKindSchema>;

/**
 * A deal's stage, stored in the words the screens use. Until 2026-10 the
 * table held an older partner vocabulary (candidate, researched,
 * in_conversation, contracted, active, declined, dormant) and the Prospects
 * adapter translated on every read; Proposal had no stored stage at all.
 * Migration 20261024..._sales_stage_vocabulary rewrote existing rows; see
 * LEGACY_STAGE_MAP for how each old value landed.
 */
export const RELATIONSHIP_STAGES = [
    "lead",
    "qualified",
    "contacted",
    "meeting",
    "proposal",
    "negotiating",
    "won",
    "lost",
    "nurture",
] as const;
export const RelationshipStageSchema = z.enum(RELATIONSHIP_STAGES);
export type RelationshipStage = z.infer<typeof RelationshipStageSchema>;

export const TERMINAL_STAGES: ReadonlySet<RelationshipStage> = new Set(["lost", "nurture"]);

/**
 * How the retired vocabulary maps onto the stored one — the same mapping the
 * screens applied before, now applied once to the data by the migration.
 * Kept for the migration's tests and for anyone reading old event payloads.
 */
export const LEGACY_STAGE_MAP: Readonly<Record<string, RelationshipStage>> = {
    candidate: "lead",
    researched: "lead",
    contacted: "contacted",
    in_conversation: "meeting",
    qualified: "qualified",
    negotiating: "negotiating",
    contracted: "won",
    active: "won",
    declined: "lost",
    dormant: "nurture",
};

/** Stages Prospects shows as a won deal: the program's customers. */
export const WON_STAGES: readonly RelationshipStage[] = ["won"];

export const RELATIONSHIP_EVENT_TYPES = [
    "stage_changed",
    "outreach_sent",
    "reply_logged",
    "meeting",
    "note",
    "document_shared",
    "agreement_signed",
    "imported",
    "researched",
    "owner_changed",
    "next_action_set",
] as const;
export const RelationshipEventTypeSchema = z.enum(RELATIONSHIP_EVENT_TYPES);
export type RelationshipEventType = z.infer<typeof RelationshipEventTypeSchema>;

export const EVIDENCE_KINDS = [
    "brands_carried",
    "ships_from",
    "retail_coverage",
    "certification",
    "contact",
    "firmographic",
    "news",
    "place",
    "territory",
    "role",
] as const;
export const EvidenceKindSchema = z.enum(EVIDENCE_KINDS);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

export const RUN_STATUSES = [
    "queued",
    "profiling",
    "planning",
    "gathering",
    "resolving",
    "enriching",
    "screening",
    "scoring",
    "reporting",
    "completed",
    "failed",
    /** Stopped by a person; nothing after the stop changes its status. */
    "stopped",
] as const;

/** Statuses a run never leaves. */
export const FINISHED_RUN_STATUSES = ["completed", "failed", "stopped"] as const;

/**
 * Why a run ended before its shortlist was done. "out_of_credits": metering
 * is enforced and the workspace's balance could not pay for the next company.
 */
export const RUN_END_REASONS = ["out_of_credits"] as const;
export type RunEndReason = (typeof RUN_END_REASONS)[number];

/**
 * What the host writes on a run that ended without the pipeline saying why.
 * Kept in English on the row (API readers); the run sheet shows each in the
 * reader's language by matching these (`toRunDto`).
 */
export const RUN_ERRORS = {
    neverStarted: "Never started: no worker picked this run up.",
    stoppedResponding: "Stopped responding before it finished.",
    notQueued: "Could not be started: the background worker did not accept it.",
    tooLong: "Took too long and was ended.",
    couldNotStart: "Could not be started.",
} as const;
export const RunStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const TerritorySchema = z.object({
    /** ISO-3166 alpha-2. */
    country: z
        .string()
        .length(2)
        .transform(s => s.toUpperCase()),
    /** Optional sub-national scope (state, region, or a city for place search). */
    region: z.string().min(1).max(128).optional(),
    /** Optional radius in metres when `region` names a city (place search). */
    radiusMeters: z.number().int().min(100).max(50_000).optional(),
});
export type Territory = z.infer<typeof TerritorySchema>;

// ─── Program ─────────────────────────────────────────────────────────────────

/** Customers a program can name as lookalike seeds. */
export const MAX_CUSTOMER_DOMAINS = 25;
/** Seeds one run searches lookalikes for (each is a description plus a company search). */
export const MAX_LOOKALIKE_SEEDS = 5;
/** Research younger than this is reused by a run that does not ask for fresh research. */
export const REUSE_RESEARCH_DAYS = 7;
/** One company's research gives up after this; the run goes on without it. */
export const RESEARCH_TIMEOUT_MS = 3 * 60 * 1000;
/** How often a run executing in the web process beats its row (`touchRun`). */
export const INLINE_HEARTBEAT_MS = 30 * 1000;
/**
 * An inline run whose row has been silent this long died with its process (a
 * deploy, a restart): six missed heartbeats. `failStaleRuns` ends it.
 */
export const STALE_INLINE_MS = 3 * 60 * 1000;

/**
 * What a segment is for. `partners`: businesses that would buy, stock or
 * resell what the seller offers (the original Prospects question).
 * `companies`: companies that match a description, Apollo-style — each is
 * judged on how well it matches, not on whether it would buy.
 */
export const PROGRAM_INTENTS = ["partners", "companies"] as const;
export type ProgramIntent = (typeof PROGRAM_INTENTS)[number];

export const ProgramInputSchema = z.object({
    name: z.string().min(1).max(256),
    /** What is being distributed, in the tenant's words. */
    offering: z.string().min(1).max(4000),
    categories: z.array(z.string().min(1).max(128)).max(20).default([]),
    hsCodes: z
        .array(z.string().regex(/^\d{2,10}$/))
        .max(20)
        .default([]),
    targetTerritories: z.array(TerritorySchema).min(1).max(20),
    partnerKinds: z.array(PartnerKindSchema).min(1),
    /** Minimums, exclusivity policy, certifications required, price band… */
    constraints: z.string().max(4000).optional().nullable(),
    /** Domains of partners the tenant already works with — excluded from discovery. */
    knownPartnerDomains: z.array(z.string().min(3).max(256)).max(500).default([]),
    /**
     * Domains of customers the tenant names ("customers like these"): they
     * seed lookalike searches and are never prospected themselves.
     */
    customerDomains: z.array(z.string().min(3).max(256)).max(MAX_CUSTOMER_DOMAINS).default([]),
    /** See PROGRAM_INTENTS. For `companies`, `offering` holds the description of the companies wanted. */
    intent: z.enum(PROGRAM_INTENTS).default("partners"),
});
export type ProgramInput = z.infer<typeof ProgramInputSchema>;

export const ProgramPatchSchema = ProgramInputSchema.partial().extend({
    status: z.enum(["active", "archived"]).optional(),
});
export type ProgramPatch = z.infer<typeof ProgramPatchSchema>;

/** Questions asked before a run, at most; and the longest question or answer. */
export const MAX_CLARIFICATIONS = 2;
export const CLARIFICATION_TEXT_MAX = 300;

/** A question asked before a run, and the answer it was run with. */
export const ClarificationSchema = z.object({
    question: z.string().trim().min(1).max(CLARIFICATION_TEXT_MAX),
    answer: z.string().trim().min(1).max(CLARIFICATION_TEXT_MAX),
});
export type Clarification = z.infer<typeof ClarificationSchema>;

export interface ProgramRecord {
    id: string;
    companyId: bigint;
    createdByUserId: string;
    name: string;
    offering: string;
    categories: string[];
    hsCodes: string[];
    targetTerritories: Territory[];
    partnerKinds: PartnerKind[];
    constraints: string | null;
    knownPartnerDomains: string[];
    customerDomains: string[];
    intent: ProgramIntent;
    status: "active" | "archived";
    createdAt: Date;
    updatedAt: Date | null;
}

/**
 * The program a run works from (`programForRun`): the segment as frozen for
 * the run, with the answers given before it. Absent answers: none were asked.
 */
export type RunProgram = ProgramRecord & { clarifications?: Clarification[] };

/** What a segment said when a run started: the run works from this copy. */
export const PROGRAM_SNAPSHOT_FIELDS = [
    "name",
    "offering",
    "categories",
    "hsCodes",
    "targetTerritories",
    "partnerKinds",
    "constraints",
    "knownPartnerDomains",
    "customerDomains",
    "intent",
] as const;
export type ProgramSnapshot = Pick<ProgramRecord, (typeof PROGRAM_SNAPSHOT_FIELDS)[number]>;

/**
 * A run's input, frozen when it is created: the segment as it was and the
 * answers to any questions asked first. Editing the segment afterwards does
 * not change a run that has started, and a rerun can repeat it exactly.
 */
export interface RunInput {
    program: ProgramSnapshot;
    clarifications: Clarification[];
}

export function snapshotProgram(program: ProgramRecord): ProgramSnapshot {
    return structuredClone({
        name: program.name,
        offering: program.offering,
        categories: program.categories,
        hsCodes: program.hsCodes,
        targetTerritories: program.targetTerritories,
        partnerKinds: program.partnerKinds,
        constraints: program.constraints,
        knownPartnerDomains: program.knownPartnerDomains,
        customerDomains: program.customerDomains,
        intent: program.intent,
    });
}

/**
 * What research depends on in a run's program, as a short key: who is
 * wanted, where, and the answers given. Research done for another key (the
 * segment was edited, or answered differently) is not reused.
 */
export function researchInputKey(program: RunProgram): string {
    const meaning = JSON.stringify([
        program.intent,
        program.offering.trim().toLowerCase(),
        [...program.categories].map(c => c.trim().toLowerCase()).sort(),
        program.targetTerritories.map(t => `${t.country}|${t.region ?? ""}`).sort(),
        program.constraints?.trim().toLowerCase() ?? "",
        [...program.hsCodes].sort(),
        (program.clarifications ?? []).map(
            c => `${c.question.trim().toLowerCase()}=${c.answer.trim().toLowerCase()}`
        ),
    ]);
    // FNV-1a, 64-bit: stable and dependency-free; for the handful of inputs
    // one segment sees, a collision is vanishingly unlikely.
    let hash = 0xcbf29ce484222325n;
    for (const byte of new TextEncoder().encode(meaning)) {
        hash ^= BigInt(byte);
        hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    return hash.toString(16).padStart(16, "0");
}

// ─── Run ─────────────────────────────────────────────────────────────────────

export const RunOptionsSchema = z.object({
    /** Candidates to enrich with the dossier agent (credits are per candidate). */
    maxCandidates: z.number().int().min(1).max(100).default(25),
    /** Restrict this run to a subset of the program's territories. */
    territories: z.array(TerritorySchema).optional(),
    /** Restrict this run to a subset of the program's partner kinds. */
    partnerKinds: z.array(PartnerKindSchema).optional(),
    /**
     * `live` uses the configured providers and the model. `fixture` runs the
     * same eight stages over canned organisations, pages and a scripted
     * research agent: no keys, no credits, deterministic — for testing the
     * pipeline end to end and for exploring the UI with realistic data.
     */
    /**
     * `keyless` runs the same stages over public, free places (OpenStreetMap)
     * and reads each candidate's website with a page
     * profiler instead of a model: no API key of any kind.
     */
    mode: z.enum(["live", "fixture", "keyless"]).default("live"),
    /**
     * Research every company again. Off: a company researched for this
     * segment in the last `REUSE_RESEARCH_DAYS` days reuses that research
     * (no site reads, no model, no credits) and is only checked and scored
     * again against this run's input.
     */
    freshResearch: z.boolean().optional(),
    /**
     * "inline": the run executes in the web process after the response (keyless
     * runs by default) and beats its row every `INLINE_HEARTBEAT_MS`, so one
     * that dies with its process is ended within minutes, not the hour a
     * worker run is given. Absent: the worker runs it.
     */
    executor: z.enum(["inline", "worker"]).optional(),
});
export type RunOptions = z.infer<typeof RunOptionsSchema>;

/** One planned query for the gather stage. */
export const PlannedSourceQuerySchema = z.object({
    kind: z.enum(["web", "place", "trade"]),
    territory: TerritorySchema,
    partnerKind: PartnerKindSchema,
    /** For web: a search query. For place: the place search query. For trade: a keyword. */
    query: z.string().min(1).max(300),
    /** Label the planner gives the query ("distributor-directory", "brand-locator", …). */
    label: z.string().min(1).max(64),
    rationale: z.string().max(400),
    /** For place queries: Foursquare category ids. */
    categoryIds: z.array(z.string()).optional(),
});
export type PlannedSourceQuery = z.infer<typeof PlannedSourceQuerySchema>;

export const DiscoveryPlanSchema = z.object({
    /** Brands whose channels are worth mapping ("brands like mine"). */
    adjacentBrands: z.array(z.string().min(1).max(128)).max(12),
    queries: z.array(PlannedSourceQuerySchema).min(1).max(60),
    /** The planner's one-paragraph reading of the program. */
    strategy: z.string().max(2000),
});
export type DiscoveryPlan = z.infer<typeof DiscoveryPlanSchema>;

/**
 * The gather stage's sources. `lookalike` is companies like the program's
 * customers (its won deals and the customers it names), from Exa.
 */
export const SOURCE_IDS = ["web", "place", "trade", "lookalike"] as const;

export interface SourceCount {
    source: (typeof SOURCE_IDS)[number];
    queries: number;
    results: number;
    status: "ok" | "degraded" | "skipped" | "failed";
    detail?: string;
}

/** What the fit check of a run's candidates came to. */
export interface FitCheckSummary {
    /** Companies the fit check was asked about. */
    checked: number;
    /**
     * Companies whose turn came and who were not asked about: an earlier run's
     * kept verdict still answered for them (./shortlist's standingVerdict).
     * Absent when there were none, and on runs from before kept verdicts were
     * taken as answers.
     */
    known?: number;
    /** Rounds of asking. The fit check makes one model call per twenty companies of a round. */
    rounds: number;
    /**
     * Companies judged not to buy this, or to be elsewhere: by this run's
     * checks, or by a kept verdict that answered for them.
     */
    rejected: number;
    /** The ranking re-ranked who was left after every round (./learn). */
    learning: boolean;
    /** Verdicts known before the first round: earlier runs' and people's decisions. */
    startedFrom: number;
    /**
     * The check broke off before the shortlist was full, on an error or on an
     * answer that left companies without a verdict: the places it left open
     * went to the next companies down the ranking, unchecked.
     */
    incomplete?: boolean;
}

export interface RunSummary {
    sources: SourceCount[];
    mentions: number;
    resolved: number;
    excluded: number;
    shortlisted: number;
    enriched: number;
    gateRejections: number;
    budgetExhausted: number;
    screened: number;
    flagged: number;
    published: number;
    /**
     * Profiled companies the fit check after research gave no verdict on (or
     * failed for): they stay on the list unconfirmed, flagged on their cards.
     * Absent when there were none.
     */
    fitUncheckedAfterResearch?: number;
    degraded: boolean;
    warnings: string[];
    tokens: { input: number; output: number; total: number };
    wallMs?: number;
    /** Absent on runs without a fit check, and on runs from before it was counted. */
    fitCheck?: FitCheckSummary;
    /**
     * Shortlisted companies whose research failed (a provider error, a timeout,
     * a step that kept failing): recorded as that company's result, so the
     * run still finishes. Absent on runs from before it was counted.
     */
    unresearched?: number;
}

export interface RunRecord {
    id: string;
    companyId: bigint;
    programId: string;
    userId: string;
    status: RunStatus;
    options: RunOptions;
    plan: DiscoveryPlan | null;
    summary: RunSummary | null;
    candidateOrgIds: string[] | null;
    creditsUsed: number;
    errorMessage: string | null;
    createdAt: Date;
    startedAt: Date | null;
    completedAt: Date | null;
    /** Null for runs created before inputs were frozen: those read the live segment. */
    input: RunInput | null;
    /** Why the run ended before its shortlist was done; null when it did not. */
    endReason: RunEndReason | null;
}

/** One company a run researched, as that run scored it. */
export interface RunResultRecord {
    runId: string;
    relationshipId: string;
    orgId: string;
    orgName: string;
    domain: string | null;
    fitScore: number | null;
    ruledOut: string | null;
    rationale: string | null;
    createdAt: Date;
}

/** Inngest payload — bigint serialised as string. */
export const DistributionRunEventDataSchema = z.object({
    /** `keyless` runs on public sources and the page profiler; absent means live. */
    mode: z.enum(["live", "keyless"]).optional(),
    runId: z.string(),
    programId: z.string(),
    companyId: z.string(),
    userId: z.string(),
    /** Base URL for storage resolution when publishing dossiers. */
    requestUrl: z.string().url(),
});
export type DistributionRunEventData = z.infer<typeof DistributionRunEventDataSchema>;

// ─── Organisations and evidence ──────────────────────────────────────────────

export interface PartnerOrgRecord {
    id: string;
    companyId: bigint;
    resolveKey: string;
    name: string;
    domain: string | null;
    country: string | null;
    region: string | null;
    city: string | null;
    lat: number | null;
    lng: number | null;
    roles: string[];
    categories: string[];
    sizeBand: string | null;
    description: string | null;
    /** The homepage's own share image and icon; absent before research reads it. */
    imageUrl?: string | null;
    iconUrl?: string | null;
    kgEntityId: number | null;
    firstSeenRunId: string | null;
    lastEnrichedAt: Date | null;
    createdAt: Date;
    updatedAt: Date | null;
}

export interface EvidenceRecord {
    id: number;
    companyId: bigint;
    orgId: string;
    runId: string | null;
    kind: EvidenceKind;
    claim: string;
    sourceUrl: string;
    quote: string | null;
    confidence: number;
    capturedAt: Date;
    provenance: Record<string, unknown> | null;
}

// ─── Dossier (the agent's forced-final result) ──────────────────────────────

/** Every field is a list of evidence ids; the grounding gate checks them. */
export const DossierSchema = z.object({
    summary: z
        .string()
        .min(40)
        .max(1500)
        .describe("Three to six sentences on who this organisation is and why it matters"),
    roles: z.array(PartnerKindSchema).describe("Partner roles this organisation plays"),
    brandsCarried: z
        .array(
            z.object({ brand: z.string().min(1), evidenceIds: z.array(z.number().int()).min(1) })
        )
        .describe("Brands or product lines it distributes, imports or stocks"),
    territories: z
        .array(
            z.object({
                territory: z.string().min(1),
                evidenceIds: z.array(z.number().int()).min(1),
            })
        )
        .describe("Countries or regions it serves"),
    retailCoverage: z
        .array(
            z.object({ account: z.string().min(1), evidenceIds: z.array(z.number().int()).min(1) })
        )
        .describe("Retailers or channels it sells into"),
    certifications: z
        .array(
            z.object({
                certification: z.string().min(1),
                evidenceIds: z.array(z.number().int()).min(1),
            })
        )
        .describe("Certifications and compliance credentials found"),
    decisionMakers: z
        .array(
            z.object({
                title: z.string().min(1),
                name: z.string().optional(),
                evidenceIds: z.array(z.number().int()).min(1),
            })
        )
        .describe("Titles (and names, when public) of people who would decide"),
    contactChannels: z
        .array(
            z.object({
                channel: z.string().min(1),
                value: z.string().min(1),
                evidenceIds: z.array(z.number().int()).min(1),
            })
        )
        .describe("Public contact routes: form URL, generic email, phone"),
    risks: z
        .array(z.object({ risk: z.string().min(1), evidenceIds: z.array(z.number().int()).min(1) }))
        .describe("Anything a founder should know before reaching out"),
    sizeBand: z.enum(["micro", "small", "medium", "large", "unknown"]),
    openQuestions: z.array(z.string()).max(6).describe("What could not be established"),
});
export type Dossier = z.infer<typeof DossierSchema>;

export interface ScreeningState {
    status: "not_run" | "clear" | "flagged";
    provider?: string;
    checkedAt?: string;
    flags?: Array<{
        entityId: string;
        matchedName: string;
        score: number;
        topics: string[];
        datasets: string[];
        url?: string;
    }>;
}

export interface FitBreakdown {
    categoryOverlap: number;
    territoryMatch: number;
    roleMatch: number;
    evidenceDepth: number;
    freshness: number;
    sizeFit: number;
    knownSignal: number;
    total: number;
    /** Set when a rule zeroed the score. */
    excludedBecause?: string;
}

export interface RelationshipRecord {
    /** When research last actually ran for this company in this segment; null if never. */
    researchedAt?: Date | null;
    /** The `researchInputKey` that research was done for. */
    researchedFor?: string | null;
    id: string;
    companyId: bigint;
    programId: string;
    orgId: string;
    kind: PartnerKind;
    territory: Territory | null;
    stage: RelationshipStage;
    fitScore: number | null;
    fitRationale: string | null;
    fitBreakdown: FitBreakdown | null;
    riskFlags: string[];
    screening: ScreeningState | null;
    dossier: Dossier | null;
    ownerUserId: string | null;
    nextAction: string | null;
    nextActionAt: Date | null;
    lastActivityAt: Date | null;
    dossierDocumentId: number | null;
    source: "discovery" | "manual" | "import";
    stageChangedAt: Date;
    createdAt: Date;
    updatedAt: Date | null;
}

export interface RelationshipEventRecord {
    id: number;
    companyId: bigint;
    relationshipId: string;
    type: RelationshipEventType;
    payload: Record<string, unknown>;
    actorUserId: string | null;
    ref: string | null;
    occurredAt: Date;
}

export interface AgreementRecord {
    id: string;
    companyId: bigint;
    relationshipId: string;
    territory: Territory[] | null;
    exclusivity: "none" | "exclusive" | "semi";
    startsOn: string | null;
    endsOn: string | null;
    terms: Record<string, unknown>;
    documentId: number | null;
    renewalReminderAt: Date | null;
    createdAt: Date;
    updatedAt: Date | null;
}

export const AgreementInputSchema = z.object({
    territory: z.array(TerritorySchema).optional().nullable(),
    exclusivity: z.enum(["none", "exclusive", "semi"]).default("none"),
    startsOn: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .nullable(),
    endsOn: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .nullable(),
    terms: z.record(z.unknown()).default({}),
    documentId: z.number().int().positive().optional().nullable(),
    renewalReminderAt: z.string().datetime().optional().nullable(),
});
export type AgreementInput = z.infer<typeof AgreementInputSchema>;

// ─── Public API payloads ─────────────────────────────────────────────────────

export const RelationshipPatchSchema = z
    .object({
        stage: RelationshipStageSchema.optional(),
        ownerUserId: z.string().min(1).max(256).nullable().optional(),
        nextAction: z.string().max(1000).nullable().optional(),
        nextActionAt: z.string().datetime().nullable().optional(),
        note: z.string().max(4000).optional(),
    })
    .refine(v => Object.keys(v).length > 0, { message: "Nothing to update" });
export type RelationshipPatch = z.infer<typeof RelationshipPatchSchema>;

export const RelationshipEventInputSchema = z.object({
    type: z.enum(["reply_logged", "meeting", "note", "document_shared"]),
    payload: z.record(z.unknown()).default({}),
    occurredAt: z.string().datetime().optional(),
    ref: z.string().max(256).optional(),
});
export type RelationshipEventInput = z.infer<typeof RelationshipEventInputSchema>;

export const ImportPartnerRowSchema = z.object({
    name: z.string().min(1).max(512),
    domain: z.string().max(256).optional().nullable(),
    country: z.string().max(64).optional().nullable(),
    kind: PartnerKindSchema,
    territoryCountry: z.string().length(2).optional().nullable(),
    stage: RelationshipStageSchema.default("won"),
    ownerUserId: z.string().max(256).optional().nullable(),
});
export type ImportPartnerRow = z.infer<typeof ImportPartnerRowSchema>;

export const ImportPartnersSchema = z.object({
    programId: z.string().min(1),
    rows: z.array(ImportPartnerRowSchema).min(1).max(2000),
});
