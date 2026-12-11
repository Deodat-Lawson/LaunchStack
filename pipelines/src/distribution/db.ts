/**
 * Persistence for the distribution pipeline. Every read and write is scoped
 * by company_id; nothing here accepts a tenant from a model or a URL — the
 * route resolves the workspace and the job carries what the route resolved.
 */
import { randomUUID } from "node:crypto";

import {
    and,
    asc,
    desc,
    eq,
    gte,
    inArray,
    isNotNull,
    isNull,
    lt,
    notInArray,
    or,
    sql,
} from "drizzle-orm";
import type { AnyColumn, InferInsertModel } from "drizzle-orm";

import { getDb } from "@launchstack/store/client";
import { kgEntities } from "@launchstack/store/schema";
import type { ResolvedOrg } from "@launchstack/tools/org-resolver";
import { normalizeDomain, normalizeOrgName } from "@launchstack/tools/org-resolver";

import {
    dealStageHistory,
    distributionAgreements,
    distributionFitVerdicts,
    distributionPrograms,
    distributionRunResults,
    distributionRuns,
    partnerEvidence,
    partnerOrgs,
    partnerRelationships,
    relationshipEvents,
    type DistributionAgreementRow,
    type DistributionProgramRow,
    type DistributionRunRow,
    type PartnerEvidenceRow,
    type PartnerOrgRow,
    type PartnerRelationshipRow,
    type RelationshipEventRow,
} from "./schema";
import { companyText } from "./semantic";
import { KEPT_VERDICT_DAYS } from "./shortlist";
import {
    assertTransition,
    fitDecision,
    IN_MOTION_STAGES,
    isPastCandidate,
    STALE_AFTER_DAYS,
    STAGE_ORDER,
    StageTransitionError,
} from "./stages";
import {
    FINISHED_RUN_STATUSES,
    MAX_LOOKALIKE_SEEDS,
    RUN_ERRORS,
    STALE_INLINE_MS,
    WON_STAGES,
} from "./types";
import type {
    AgreementInput,
    AgreementRecord,
    DiscoveryPlan,
    Dossier,
    EvidenceKind,
    EvidenceRecord,
    FitBreakdown,
    ImportPartnerRow,
    PartnerKind,
    PartnerOrgRecord,
    ProgramInput,
    ProgramPatch,
    ProgramRecord,
    RelationshipEventRecord,
    RelationshipEventType,
    RelationshipRecord,
    RelationshipStage,
    RunInput,
    RunOptions,
    RunRecord,
    RunResultRecord,
    RunStatus,
    RunSummary,
    ScreeningState,
    Territory,
} from "./types";

// ─── Mappers ─────────────────────────────────────────────────────────────────

function toProgram(row: DistributionProgramRow): ProgramRecord {
    return {
        id: row.id,
        companyId: row.companyId,
        createdByUserId: row.createdByUserId,
        name: row.name,
        offering: row.offering,
        categories: row.categories ?? [],
        hsCodes: row.hsCodes ?? [],
        targetTerritories: row.targetTerritories ?? [],
        partnerKinds: (row.partnerKinds ?? []) as PartnerKind[],
        constraints: row.constraints ?? null,
        knownPartnerDomains: row.knownPartnerDomains ?? [],
        customerDomains: row.customerDomains ?? [],
        intent: row.intent ?? "partners",
        status: row.status,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt ?? null,
    };
}

function toRun(row: DistributionRunRow): RunRecord {
    return {
        id: row.id,
        companyId: row.companyId,
        programId: row.programId,
        userId: row.userId,
        status: row.status,
        options: row.options,
        plan: row.plan ?? null,
        summary: row.summary ?? null,
        candidateOrgIds: row.candidateOrgIds ?? null,
        creditsUsed: row.creditsUsed,
        errorMessage: row.errorMessage ?? null,
        createdAt: row.createdAt,
        startedAt: row.startedAt ?? null,
        completedAt: row.completedAt ?? null,
        input: row.input ?? null,
        endReason: row.endReason ?? null,
    };
}

function toOrg(row: PartnerOrgRow): PartnerOrgRecord {
    return {
        id: row.id,
        companyId: row.companyId,
        resolveKey: row.resolveKey,
        name: row.name,
        domain: row.domain ?? null,
        country: row.country ?? null,
        region: row.region ?? null,
        city: row.city ?? null,
        lat: row.lat ?? null,
        lng: row.lng ?? null,
        roles: row.roles ?? [],
        categories: row.categories ?? [],
        sizeBand: row.sizeBand ?? null,
        description: row.description ?? null,
        imageUrl: row.imageUrl ?? null,
        iconUrl: row.iconUrl ?? null,
        kgEntityId: row.kgEntityId ?? null,
        firstSeenRunId: row.firstSeenRunId ?? null,
        lastEnrichedAt: row.lastEnrichedAt ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt ?? null,
    };
}

function toEvidence(row: PartnerEvidenceRow): EvidenceRecord {
    return {
        id: row.id,
        companyId: row.companyId,
        orgId: row.orgId,
        runId: row.runId ?? null,
        kind: row.kind as EvidenceKind,
        claim: row.claim,
        sourceUrl: row.sourceUrl,
        quote: row.quote ?? null,
        confidence: row.confidence,
        capturedAt: row.capturedAt,
        provenance: row.provenance ?? null,
    };
}

function toRelationship(row: PartnerRelationshipRow): RelationshipRecord {
    return {
        id: row.id,
        companyId: row.companyId,
        programId: row.programId,
        orgId: row.orgId,
        kind: row.kind,
        territory: row.territory ?? null,
        stage: row.stage,
        fitScore: row.fitScore ?? null,
        fitRationale: row.fitRationale ?? null,
        fitBreakdown: row.fitBreakdown ?? null,
        riskFlags: row.riskFlags ?? [],
        screening: row.screening ?? null,
        dossier: row.dossier ?? null,
        ownerUserId: row.ownerUserId ?? null,
        nextAction: row.nextAction ?? null,
        nextActionAt: row.nextActionAt ?? null,
        lastActivityAt: row.lastActivityAt ?? null,
        dossierDocumentId: row.dossierDocumentId ?? null,
        researchedAt: row.researchedAt ?? null,
        researchedFor: row.researchedFor ?? null,
        source: row.source,
        stageChangedAt: row.stageChangedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt ?? null,
    };
}

function toEvent(row: RelationshipEventRow): RelationshipEventRecord {
    return {
        id: row.id,
        companyId: row.companyId,
        relationshipId: row.relationshipId,
        type: row.type as RelationshipEventType,
        payload: row.payload ?? {},
        actorUserId: row.actorUserId ?? null,
        ref: row.ref ?? null,
        occurredAt: row.occurredAt,
    };
}

function toAgreement(row: DistributionAgreementRow): AgreementRecord {
    return {
        id: row.id,
        companyId: row.companyId,
        relationshipId: row.relationshipId,
        territory: row.territory ?? null,
        exclusivity: row.exclusivity,
        startsOn: row.startsOn ?? null,
        endsOn: row.endsOn ?? null,
        terms: row.terms ?? {},
        documentId: row.documentId ?? null,
        renewalReminderAt: row.renewalReminderAt ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt ?? null,
    };
}

// ─── Programs ────────────────────────────────────────────────────────────────

/** Normalised, de-duplicated domains; entries that are not a domain are dropped. */
function normalizeDomains(values: readonly string[]): string[] {
    return [...new Set(values.map(d => normalizeDomain(d)).filter((d): d is string => Boolean(d)))];
}

export async function createProgram(args: {
    companyId: bigint;
    userId: string;
    input: ProgramInput;
}): Promise<ProgramRecord> {
    const db = getDb();
    const [row] = await db
        .insert(distributionPrograms)
        .values({
            id: randomUUID(),
            companyId: args.companyId,
            createdByUserId: args.userId,
            name: args.input.name,
            offering: args.input.offering,
            categories: args.input.categories,
            hsCodes: args.input.hsCodes,
            targetTerritories: args.input.targetTerritories,
            partnerKinds: args.input.partnerKinds,
            constraints: args.input.constraints ?? null,
            knownPartnerDomains: normalizeDomains(args.input.knownPartnerDomains),
            customerDomains: normalizeDomains(args.input.customerDomains ?? []),
            intent: args.input.intent ?? "partners",
        })
        .returning();
    if (!row) throw new Error("Failed to create distribution program");
    return toProgram(row);
}

export async function listPrograms(companyId: bigint): Promise<ProgramRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(distributionPrograms)
        .where(eq(distributionPrograms.companyId, companyId))
        .orderBy(desc(distributionPrograms.createdAt));
    return rows.map(toProgram);
}

export async function getProgram(id: string, companyId: bigint): Promise<ProgramRecord | null> {
    const db = getDb();
    const [row] = await db
        .select()
        .from(distributionPrograms)
        .where(and(eq(distributionPrograms.id, id), eq(distributionPrograms.companyId, companyId)))
        .limit(1);
    return row ? toProgram(row) : null;
}

export async function updateProgram(
    id: string,
    companyId: bigint,
    patch: ProgramPatch
): Promise<ProgramRecord | null> {
    const db = getDb();
    const values: Partial<InferInsertModel<typeof distributionPrograms>> = {};
    if (patch.name !== undefined) values.name = patch.name;
    if (patch.offering !== undefined) values.offering = patch.offering;
    if (patch.categories !== undefined) values.categories = patch.categories;
    if (patch.hsCodes !== undefined) values.hsCodes = patch.hsCodes;
    if (patch.targetTerritories !== undefined) values.targetTerritories = patch.targetTerritories;
    if (patch.partnerKinds !== undefined) values.partnerKinds = patch.partnerKinds;
    if (patch.constraints !== undefined) values.constraints = patch.constraints ?? null;
    if (patch.knownPartnerDomains !== undefined)
        values.knownPartnerDomains = normalizeDomains(patch.knownPartnerDomains);
    if (patch.customerDomains !== undefined)
        values.customerDomains = normalizeDomains(patch.customerDomains);
    if (patch.intent !== undefined) values.intent = patch.intent;
    if (patch.status !== undefined) values.status = patch.status;
    if (Object.keys(values).length === 0) return getProgram(id, companyId);
    const [row] = await db
        .update(distributionPrograms)
        .set(values)
        .where(and(eq(distributionPrograms.id, id), eq(distributionPrograms.companyId, companyId)))
        .returning();
    return row ? toProgram(row) : null;
}

// ─── Runs ────────────────────────────────────────────────────────────────────

export async function createRun(args: {
    id?: string;
    companyId: bigint;
    programId: string;
    userId: string;
    options: RunOptions;
    /** The frozen segment and answers (see `RunInput`). */
    input?: RunInput | null;
    /** A plan to reuse instead of planning again (a rerun). */
    plan?: DiscoveryPlan | null;
}): Promise<RunRecord> {
    const db = getDb();
    const [row] = await db.insert(distributionRuns).values(runValues(args)).returning();
    if (!row) throw new Error("Failed to create distribution run");
    return toRun(row);
}

function runValues(args: Parameters<typeof createRun>[0]) {
    return {
        id: args.id ?? randomUUID(),
        companyId: args.companyId,
        programId: args.programId,
        userId: args.userId,
        options: args.options,
        input: args.input ?? null,
        plan: args.plan ?? null,
    };
}

/**
 * Creates a run unless the segment already has one going: one at a time per
 * segment. Throws `RunInProgressError` (with that run) when it has. Two starts
 * at once are serialised on the segment, so exactly one of them gets in.
 */
export async function createRunIfIdle(args: Parameters<typeof createRun>[0]): Promise<RunRecord> {
    const db = getDb();
    return db.transaction(async tx => {
        await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`distribution-run:${args.programId}`}, 0))`
        );
        const [live] = await tx
            .select({ id: distributionRuns.id })
            .from(distributionRuns)
            .where(
                and(
                    eq(distributionRuns.programId, args.programId),
                    eq(distributionRuns.companyId, args.companyId),
                    notInArray(distributionRuns.status, [...FINISHED_RUN_STATUSES])
                )
            )
            .limit(1);
        if (live) throw new RunInProgressError(live.id);
        const [row] = await tx.insert(distributionRuns).values(runValues(args)).returning();
        if (!row) throw new Error("Failed to create distribution run");
        return toRun(row);
    });
}

/** A segment already has a run going: only one at a time (G14). */
export class RunInProgressError extends Error {
    constructor(readonly runId: string | null) {
        super("A run is already going for this segment");
        this.name = "RunInProgressError";
    }
}

export async function getRun(id: string, companyId: bigint): Promise<RunRecord | null> {
    const db = getDb();
    const [row] = await db
        .select()
        .from(distributionRuns)
        .where(and(eq(distributionRuns.id, id), eq(distributionRuns.companyId, companyId)))
        .limit(1);
    return row ? toRun(row) : null;
}

export async function listRuns(
    companyId: bigint,
    options: { programId?: string; limit?: number } = {}
): Promise<RunRecord[]> {
    const db = getDb();
    const conditions = [eq(distributionRuns.companyId, companyId)];
    if (options.programId) conditions.push(eq(distributionRuns.programId, options.programId));
    const rows = await db
        .select()
        .from(distributionRuns)
        .where(and(...conditions))
        .orderBy(desc(distributionRuns.createdAt))
        .limit(options.limit ?? 50);
    return rows.map(toRun);
}

export async function updateRun(
    id: string,
    companyId: bigint,
    patch: {
        status?: RunStatus;
        plan?: DiscoveryPlan;
        summary?: RunSummary;
        candidateOrgIds?: string[];
        errorMessage?: string | null;
        startedAt?: Date;
        completedAt?: Date;
    }
): Promise<RunRecord | null> {
    const db = getDb();
    const { status, completedAt, ...rest } = patch;
    // A finished run stays as it finished: a step that was still running when
    // it was stopped (or ended as stale) records what it did, never its status.
    // `sql.param` encodes `next` as the column does (a Date as a timestamp).
    const unlessFinished = <T>(column: AnyColumn, next: T) =>
        sql<T>`CASE WHEN ${distributionRuns.status} IN ${FINISHED_RUN_STATUSES} THEN ${column} ELSE ${sql.param(next, column)} END`;
    const finishedAt =
        completedAt ?? (status === "completed" || status === "failed" ? new Date() : undefined);
    const [row] = await db
        .update(distributionRuns)
        .set({
            ...rest,
            // A stopped run says nothing failed, whatever a late step reports.
            ...(rest.errorMessage !== undefined
                ? {
                      errorMessage: unlessFinished(
                          distributionRuns.errorMessage,
                          rest.errorMessage
                      ),
                  }
                : {}),
            ...(status !== undefined
                ? { status: unlessFinished(distributionRuns.status, status) }
                : {}),
            ...(finishedAt !== undefined
                ? { completedAt: unlessFinished(distributionRuns.completedAt, finishedAt) }
                : {}),
        })
        .where(and(eq(distributionRuns.id, id), eq(distributionRuns.companyId, companyId)))
        .returning();
    return row ? toRun(row) : null;
}

/**
 * The run is alive: bumps its row so `failStaleRuns` does not mistake a long
 * enrichment, which writes elsewhere, for a run that died.
 */
export async function touchRun(id: string, companyId: bigint): Promise<void> {
    const db = getDb();
    await db
        .update(distributionRuns)
        .set({ updatedAt: new Date() })
        .where(and(eq(distributionRuns.id, id), eq(distributionRuns.companyId, companyId)));
}

/**
 * Stops a run that has not finished. Null when there is no such run in the
 * workspace or it had already finished, so a second stop is a no-op.
 */
export async function stopRun(id: string, companyId: bigint): Promise<RunRecord | null> {
    const db = getDb();
    const [row] = await db
        .update(distributionRuns)
        .set({ status: "stopped", completedAt: new Date(), errorMessage: null })
        .where(
            and(
                eq(distributionRuns.id, id),
                eq(distributionRuns.companyId, companyId),
                notInArray(distributionRuns.status, [...FINISHED_RUN_STATUSES])
            )
        )
        .returning();
    return row ? toRun(row) : null;
}

/**
 * A run still "queued" after this never started. Kept above the Inngest job's
 * `timeouts.start` (15m, distributionRun.ts), so the platform ends it first.
 */
export const STALE_QUEUED_MS = 20 * 60 * 1000;
/**
 * A run whose row has not changed for this long has died. Every company a run
 * researches bumps the row (`touchRun`), and one company's research is capped
 * at RESEARCH_TIMEOUT_MS (3m), so a live run is never this quiet.
 */
export const STALE_RUNNING_MS = 50 * 60 * 1000;

/**
 * Ends the workspace's runs that died without saying so (a worker that
 * crashed, a job the platform timed out): "failed", with why. Cheap enough to
 * call whenever runs are listed. Returns how many were ended.
 */
export async function failStaleRuns(companyId: bigint, now = new Date()): Promise<number> {
    const db = getDb();
    const queuedBefore = new Date(now.getTime() - STALE_QUEUED_MS);
    const silentBefore = new Date(now.getTime() - STALE_RUNNING_MS);
    // An inline run beats its row every INLINE_HEARTBEAT_MS, from before it
    // leaves "queued": silence means its process is gone.
    const inlineSilentBefore = new Date(now.getTime() - STALE_INLINE_MS);
    const lastSign = sql`coalesce(${distributionRuns.updatedAt}, ${distributionRuns.startedAt}, ${distributionRuns.createdAt})`;
    const isInline = sql`coalesce(${distributionRuns.options}->>'executor', '') = 'inline'`;
    const rows = await db
        .update(distributionRuns)
        .set({
            status: "failed",
            completedAt: now,
            // An inline run that never got going died with its process, too.
            errorMessage: sql`CASE WHEN ${distributionRuns.status} = 'queued' AND NOT (${isInline})
                THEN ${RUN_ERRORS.neverStarted}
                ELSE ${RUN_ERRORS.stoppedResponding} END`,
        })
        .where(
            and(
                eq(distributionRuns.companyId, companyId),
                notInArray(distributionRuns.status, [...FINISHED_RUN_STATUSES]),
                or(
                    and(
                        eq(distributionRuns.status, "queued"),
                        lt(distributionRuns.createdAt, queuedBefore)
                    ),
                    and(
                        sql`${distributionRuns.status} <> 'queued'`,
                        sql`${lastSign} < ${silentBefore.toISOString()}::timestamptz`
                    ),
                    and(
                        isInline,
                        sql`${lastSign} < ${inlineSilentBefore.toISOString()}::timestamptz`
                    )
                )
            )
        )
        .returning({ id: distributionRuns.id });
    return rows.length;
}

/** Records (or, on a retried step, replaces) what a run found for one company. */
export async function recordRunResult(args: {
    runId: string;
    relationshipId: string;
    companyId: bigint;
    orgId: string;
    fitScore: number | null;
    fitBreakdown: FitBreakdown | null;
    rationale: string | null;
}): Promise<void> {
    const db = getDb();
    await db
        .insert(distributionRunResults)
        .values(args)
        .onConflictDoUpdate({
            target: [distributionRunResults.runId, distributionRunResults.relationshipId],
            set: {
                fitScore: args.fitScore,
                fitBreakdown: args.fitBreakdown,
                rationale: args.rationale,
            },
        });
}

/** A run's own results, best first. Scoped to the workspace. */
export async function listRunResults(runId: string, companyId: bigint): Promise<RunResultRecord[]> {
    const db = getDb();
    const rows = await db
        .select({
            runId: distributionRunResults.runId,
            relationshipId: distributionRunResults.relationshipId,
            orgId: distributionRunResults.orgId,
            orgName: partnerOrgs.name,
            domain: partnerOrgs.domain,
            fitScore: distributionRunResults.fitScore,
            fitBreakdown: distributionRunResults.fitBreakdown,
            rationale: distributionRunResults.rationale,
            createdAt: distributionRunResults.createdAt,
        })
        .from(distributionRunResults)
        .innerJoin(partnerOrgs, eq(partnerOrgs.id, distributionRunResults.orgId))
        .where(
            and(
                eq(distributionRunResults.runId, runId),
                eq(distributionRunResults.companyId, companyId)
            )
        )
        .orderBy(sql`${distributionRunResults.fitScore} DESC NULLS LAST`, asc(partnerOrgs.name));
    return rows.map(({ fitBreakdown, ...r }) => ({
        ...r,
        domain: r.domain ?? null,
        ruledOut: fitBreakdown?.excludedBecause ?? null,
    }));
}

/**
 * Sets what the run was charged, from the ledger (`creditsForRun`), so a step
 * repeated after a lost result, or a debit that was refused, cannot make the
 * run's figure disagree with what was taken.
 */
export async function setRunCredits(id: string, companyId: bigint, amount: number): Promise<void> {
    const db = getDb();
    await db
        .update(distributionRuns)
        .set({ creditsUsed: Math.max(0, Math.round(amount)) })
        .where(and(eq(distributionRuns.id, id), eq(distributionRuns.companyId, companyId)));
}

/**
 * Ends a run the workspace can no longer pay for: "completed" with what it
 * did, and why it stopped there. The companies still waiting are skipped
 * (each step reads the row first). Null when it had already finished.
 */
export async function endRunOutOfCredits(id: string, companyId: bigint): Promise<RunRecord | null> {
    const db = getDb();
    const [row] = await db
        .update(distributionRuns)
        .set({
            status: "completed",
            endReason: "out_of_credits",
            completedAt: new Date(),
            errorMessage: null,
        })
        .where(
            and(
                eq(distributionRuns.id, id),
                eq(distributionRuns.companyId, companyId),
                notInArray(distributionRuns.status, [...FINISHED_RUN_STATUSES])
            )
        )
        .returning();
    return row ? toRun(row) : null;
}

export async function addRunCredits(id: string, companyId: bigint, amount: number): Promise<void> {
    if (amount <= 0) return;
    const db = getDb();
    await db
        .update(distributionRuns)
        .set({ creditsUsed: sql`${distributionRuns.creditsUsed} + ${amount}` })
        .where(and(eq(distributionRuns.id, id), eq(distributionRuns.companyId, companyId)));
}

// ─── Organisations ───────────────────────────────────────────────────────────

function mergeUnique(a: readonly string[] | null | undefined, b: readonly string[]): string[] {
    const out = [...(a ?? [])];
    for (const value of b) if (value && !out.includes(value)) out.push(value);
    return out;
}

/** Insert new organisations, merge into existing ones by resolve key. Returns rows in input order. */
export async function upsertOrgs(args: {
    companyId: bigint;
    runId: string | null;
    orgs: readonly ResolvedOrg[];
}): Promise<PartnerOrgRecord[]> {
    if (args.orgs.length === 0) return [];
    const db = getDb();
    const keys = args.orgs.map(o => o.resolveKey);
    const existing = await db
        .select()
        .from(partnerOrgs)
        .where(
            and(eq(partnerOrgs.companyId, args.companyId), inArray(partnerOrgs.resolveKey, keys))
        );
    const byKey = new Map(existing.map(row => [row.resolveKey, row]));

    const out: PartnerOrgRecord[] = [];
    for (const org of args.orgs) {
        const current = byKey.get(org.resolveKey);
        if (current) {
            const [row] = await db
                .update(partnerOrgs)
                .set({
                    domain: current.domain ?? org.domain,
                    country: current.country ?? org.country,
                    region: current.region ?? org.region,
                    city: current.city ?? org.city,
                    description: current.description ?? org.description,
                    roles: mergeUnique(current.roles, org.roles),
                    categories: mergeUnique(current.categories, org.categories),
                    name: current.name === current.domain && org.name ? org.name : current.name,
                })
                .where(eq(partnerOrgs.id, current.id))
                .returning();
            out.push(toOrg(row ?? current));
            continue;
        }
        const [row] = await db
            .insert(partnerOrgs)
            .values({
                id: randomUUID(),
                companyId: args.companyId,
                resolveKey: org.resolveKey,
                name: org.name,
                domain: org.domain,
                country: org.country,
                region: org.region,
                city: org.city,
                roles: org.roles,
                categories: org.categories,
                description: org.description,
                firstSeenRunId: args.runId,
            })
            .onConflictDoNothing({ target: [partnerOrgs.companyId, partnerOrgs.resolveKey] })
            .returning();
        if (row) {
            byKey.set(org.resolveKey, row);
            out.push(toOrg(row));
        } else {
            // Lost a race with a concurrent run: read the winner.
            const [winner] = await db
                .select()
                .from(partnerOrgs)
                .where(
                    and(
                        eq(partnerOrgs.companyId, args.companyId),
                        eq(partnerOrgs.resolveKey, org.resolveKey)
                    )
                )
                .limit(1);
            if (winner) out.push(toOrg(winner));
        }
    }
    return out;
}

export async function getOrg(id: string, companyId: bigint): Promise<PartnerOrgRecord | null> {
    const db = getDb();
    const [row] = await db
        .select()
        .from(partnerOrgs)
        .where(and(eq(partnerOrgs.id, id), eq(partnerOrgs.companyId, companyId)))
        .limit(1);
    return row ? toOrg(row) : null;
}

export async function listOrgsByIds(
    ids: readonly string[],
    companyId: bigint
): Promise<PartnerOrgRecord[]> {
    if (ids.length === 0) return [];
    const db = getDb();
    const rows = await db
        .select()
        .from(partnerOrgs)
        .where(and(eq(partnerOrgs.companyId, companyId), inArray(partnerOrgs.id, [...ids])));
    return rows.map(toOrg);
}

/** Companies with a website and no pictures, not checked since `checkedBefore`; newest first. */
export async function listOrgsMissingPictures(
    companyId: bigint,
    options: { limit: number; checkedBefore: Date }
): Promise<PartnerOrgRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(partnerOrgs)
        .where(
            and(
                eq(partnerOrgs.companyId, companyId),
                isNotNull(partnerOrgs.domain),
                isNull(partnerOrgs.imageUrl),
                isNull(partnerOrgs.iconUrl),
                or(
                    isNull(partnerOrgs.picturesCheckedAt),
                    lt(partnerOrgs.picturesCheckedAt, options.checkedBefore)
                )
            )
        )
        .orderBy(desc(partnerOrgs.createdAt))
        .limit(options.limit);
    return rows.map(toOrg);
}

export async function updateOrg(
    id: string,
    companyId: bigint,
    patch: Partial<
        Pick<
            InferInsertModel<typeof partnerOrgs>,
            | "sizeBand"
            | "description"
            | "imageUrl"
            | "iconUrl"
            | "picturesCheckedAt"
            | "roles"
            | "categories"
            | "kgEntityId"
            | "lastEnrichedAt"
            | "lat"
            | "lng"
            | "city"
            | "region"
            | "country"
        >
    >
): Promise<PartnerOrgRecord | null> {
    const db = getDb();
    const [row] = await db
        .update(partnerOrgs)
        .set(patch)
        .where(and(eq(partnerOrgs.id, id), eq(partnerOrgs.companyId, companyId)))
        .returning();
    return row ? toOrg(row) : null;
}

/**
 * "Do we already know them": a knowledge-graph organisation entity whose
 * normalised name matches. Entities are company-scoped, so this is
 * tenant-private by construction.
 */
export async function findKnownOrgEntity(
    companyId: bigint,
    name: string
): Promise<{ id: number; displayName: string; mentionCount: number } | null> {
    const normalized = normalizeOrgName(name);
    if (!normalized) return null;
    const db = getDb();
    const [row] = await db
        .select({
            id: kgEntities.id,
            displayName: kgEntities.displayName,
            mentionCount: kgEntities.mentionCount,
        })
        .from(kgEntities)
        .where(
            and(
                eq(kgEntities.companyId, companyId),
                eq(kgEntities.label, "ORG"),
                eq(kgEntities.name, normalized)
            )
        )
        .limit(1);
    return row ?? null;
}

// ─── Evidence ────────────────────────────────────────────────────────────────

export async function insertEvidence(args: {
    companyId: bigint;
    orgId: string;
    runId: string | null;
    kind: EvidenceKind;
    claim: string;
    sourceUrl: string;
    quote?: string | null;
    confidence?: number;
    provenance?: Record<string, unknown> | null;
}): Promise<EvidenceRecord> {
    const db = getDb();
    // Re-researching an organisation must not pile up the same fact: the same
    // claim from the same page is one piece of evidence, whichever run found it.
    const [existing] = await db
        .select()
        .from(partnerEvidence)
        .where(
            and(
                eq(partnerEvidence.companyId, args.companyId),
                eq(partnerEvidence.orgId, args.orgId),
                eq(partnerEvidence.kind, args.kind),
                eq(partnerEvidence.claim, args.claim),
                eq(partnerEvidence.sourceUrl, args.sourceUrl)
            )
        )
        .limit(1);
    if (existing) return toEvidence(existing);
    const [row] = await db
        .insert(partnerEvidence)
        .values({
            companyId: args.companyId,
            orgId: args.orgId,
            runId: args.runId,
            kind: args.kind,
            claim: args.claim,
            sourceUrl: args.sourceUrl,
            quote: args.quote ?? null,
            confidence: args.confidence ?? 0.5,
            provenance: args.provenance ?? null,
        })
        .returning();
    if (!row) throw new Error("Failed to insert evidence");
    return toEvidence(row);
}

export async function listEvidenceForOrg(
    companyId: bigint,
    orgId: string
): Promise<EvidenceRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(partnerEvidence)
        .where(and(eq(partnerEvidence.companyId, companyId), eq(partnerEvidence.orgId, orgId)))
        .orderBy(asc(partnerEvidence.id));
    return rows.map(toEvidence);
}

export async function listEvidenceByIds(
    companyId: bigint,
    ids: readonly number[]
): Promise<EvidenceRecord[]> {
    if (ids.length === 0) return [];
    const db = getDb();
    const rows = await db
        .select()
        .from(partnerEvidence)
        .where(
            and(eq(partnerEvidence.companyId, companyId), inArray(partnerEvidence.id, [...ids]))
        );
    return rows.map(toEvidence);
}

// ─── Relationships ───────────────────────────────────────────────────────────

/** Create candidate rows; existing (program, org, kind) rows are left untouched. */
export async function upsertCandidateRelationships(args: {
    companyId: bigint;
    programId: string;
    items: ReadonlyArray<{ orgId: string; kind: PartnerKind; territory: Territory | null }>;
}): Promise<RelationshipRecord[]> {
    if (args.items.length === 0) return [];
    const db = getDb();
    const orgIds = [...new Set(args.items.map(i => i.orgId))];
    const scope = and(
        eq(partnerRelationships.companyId, args.companyId),
        eq(partnerRelationships.programId, args.programId),
        inArray(partnerRelationships.orgId, orgIds)
    );
    // Discovery keeps one relationship per organisation per program. An existing
    // one is reused rather than joined by a second kind; while it is still
    // unengaged its kind follows the newest pick, since a directory tag or a
    // read page beats last run's guess.
    const existing = await db.select().from(partnerRelationships).where(scope);
    const existingByOrg = new Map<string, typeof existing>();
    for (const row of existing) {
        const list = existingByOrg.get(row.orgId) ?? [];
        list.push(row);
        existingByOrg.set(row.orgId, list);
    }
    const inserts: Array<InferInsertModel<typeof partnerRelationships>> = [];
    for (const item of args.items) {
        const rows = existingByOrg.get(item.orgId);
        if (!rows?.length) {
            inserts.push({
                id: randomUUID(),
                companyId: args.companyId,
                programId: args.programId,
                orgId: item.orgId,
                kind: item.kind,
                territory: item.territory,
                source: "discovery" as const,
            });
            continue;
        }
        const unengaged = rows.find(r => r.stage === "lead");
        if (unengaged && unengaged.kind !== item.kind && !rows.some(r => r.kind === item.kind)) {
            await db
                .update(partnerRelationships)
                .set({ kind: item.kind, territory: unengaged.territory ?? item.territory })
                .where(eq(partnerRelationships.id, unengaged.id));
        }
    }
    if (inserts.length > 0) {
        const created = await db
            .insert(partnerRelationships)
            .values(inserts)
            .onConflictDoNothing()
            .returning();
        await openFirstStints(created);
    }
    const rows = await db
        .select()
        .from(partnerRelationships)
        .where(
            and(
                eq(partnerRelationships.companyId, args.companyId),
                eq(partnerRelationships.programId, args.programId),
                inArray(partnerRelationships.orgId, orgIds)
            )
        );
    return rows.map(toRelationship);
}

export async function getRelationship(
    id: string,
    companyId: bigint
): Promise<RelationshipRecord | null> {
    const db = getDb();
    const [row] = await db
        .select()
        .from(partnerRelationships)
        .where(and(eq(partnerRelationships.id, id), eq(partnerRelationships.companyId, companyId)))
        .limit(1);
    return row ? toRelationship(row) : null;
}

export interface PartnerListFilters {
    programId?: string;
    stage?: RelationshipStage | RelationshipStage[];
    kind?: PartnerKind;
    country?: string;
    minFit?: number;
    /** Only relationships whose last activity is older than this many days (and are in a stale-able stage). */
    staleOnly?: boolean;
    /** Only relationships with a next action due on or before this date. */
    dueBefore?: Date;
    search?: string;
    limit?: number;
    offset?: number;
    orderBy?: "fit" | "activity" | "stage" | "created";
}

export interface PartnerListItem {
    relationship: RelationshipRecord;
    org: PartnerOrgRecord;
    evidenceCount: number;
    stale: boolean;
}

function staleCutoff(stage: RelationshipStage, now: Date): Date | null {
    const days = STALE_AFTER_DAYS[stage];
    if (days === null) return null;
    return new Date(now.getTime() - days * 86_400_000);
}

export function isStale(
    relationship: Pick<RelationshipRecord, "stage" | "lastActivityAt" | "stageChangedAt">,
    now = new Date()
): boolean {
    const cutoff = staleCutoff(relationship.stage, now);
    if (!cutoff) return false;
    const last = relationship.lastActivityAt ?? relationship.stageChangedAt;
    return last.getTime() < cutoff.getTime();
}

export async function listPartners(
    companyId: bigint,
    filters: PartnerListFilters = {}
): Promise<PartnerListItem[]> {
    const db = getDb();
    const conditions = [eq(partnerRelationships.companyId, companyId)];
    if (filters.programId) conditions.push(eq(partnerRelationships.programId, filters.programId));
    if (filters.stage) {
        const stages = Array.isArray(filters.stage) ? filters.stage : [filters.stage];
        if (stages.length > 0) conditions.push(inArray(partnerRelationships.stage, stages));
    }
    if (filters.kind) conditions.push(eq(partnerRelationships.kind, filters.kind));
    if (filters.country) conditions.push(eq(partnerOrgs.country, filters.country.toUpperCase()));
    if (filters.minFit !== undefined)
        conditions.push(gte(partnerRelationships.fitScore, filters.minFit));
    if (filters.dueBefore) {
        conditions.push(isNotNull(partnerRelationships.nextActionAt));
        conditions.push(lt(partnerRelationships.nextActionAt, filters.dueBefore));
    }
    if (filters.search) {
        const needle = `%${filters.search.toLowerCase()}%`;
        conditions.push(sql`lower(${partnerOrgs.name}) like ${needle}`);
    }

    const evidenceCount = sql<number>`(
        select count(*)::int from ${partnerEvidence}
        where ${partnerEvidence.orgId} = ${partnerRelationships.orgId}
          and ${partnerEvidence.companyId} = ${partnerRelationships.companyId}
    )`;

    const order =
        filters.orderBy === "activity"
            ? [
                  desc(
                      sql`coalesce(${partnerRelationships.lastActivityAt}, ${partnerRelationships.stageChangedAt})`
                  ),
              ]
            : filters.orderBy === "created"
              ? [desc(partnerRelationships.createdAt)]
              : filters.orderBy === "stage"
                ? [asc(partnerRelationships.stage), desc(partnerRelationships.fitScore)]
                : [
                      desc(sql`coalesce(${partnerRelationships.fitScore}, -1)`),
                      desc(partnerRelationships.createdAt),
                  ];

    const rows = await db
        .select({ relationship: partnerRelationships, org: partnerOrgs, evidenceCount })
        .from(partnerRelationships)
        .innerJoin(partnerOrgs, eq(partnerOrgs.id, partnerRelationships.orgId))
        .where(and(...conditions))
        .orderBy(...order)
        .limit(Math.min(filters.limit ?? 100, 500))
        .offset(filters.offset ?? 0);

    const now = new Date();
    const items = rows.map(row => {
        const relationship = toRelationship(row.relationship);
        return {
            relationship,
            org: toOrg(row.org),
            evidenceCount: Number(row.evidenceCount ?? 0),
            stale: isStale(relationship, now),
        };
    });
    return filters.staleOnly ? items.filter(i => i.stale) : items;
}

export async function updateRelationship(
    id: string,
    companyId: bigint,
    patch: Partial<
        Pick<
            InferInsertModel<typeof partnerRelationships>,
            | "ownerUserId"
            | "nextAction"
            | "nextActionAt"
            | "lastActivityAt"
            | "dossierDocumentId"
            | "riskFlags"
            | "screening"
            | "territory"
        >
    >
): Promise<RelationshipRecord | null> {
    const db = getDb();
    const [row] = await db
        .update(partnerRelationships)
        .set(patch)
        .where(and(eq(partnerRelationships.id, id), eq(partnerRelationships.companyId, companyId)))
        .returning();
    return row ? toRelationship(row) : null;
}

/** Record the enrich/score outcome for a relationship. */
export async function setResearchResult(
    id: string,
    companyId: bigint,
    result: {
        dossier: Dossier | null;
        fitScore: number;
        fitRationale: string;
        fitBreakdown: FitBreakdown;
        riskFlags: string[];
        screening: ScreeningState;
        /** Set when research actually ran: what it was done for, and when. */
        researched?: { at: Date; for: string } | null;
    }
): Promise<RelationshipRecord | null> {
    const db = getDb();
    const [row] = await db
        .update(partnerRelationships)
        .set({
            ...(result.researched
                ? { researchedAt: result.researched.at, researchedFor: result.researched.for }
                : {}),
            dossier: result.dossier,
            fitScore: result.fitScore,
            fitRationale: result.fitRationale,
            fitBreakdown: result.fitBreakdown,
            riskFlags: result.riskFlags,
            screening: result.screening,
            // Research does not move the deal: it is still a lead, and its time
            // in Lead keeps counting from when it was found.
            lastActivityAt: new Date(),
        })
        .where(and(eq(partnerRelationships.id, id), eq(partnerRelationships.companyId, companyId)))
        .returning();
    return row ? toRelationship(row) : null;
}

/** Domains and resolve keys this program must never re-discover (design §4.4 exclusion gate). */
export async function listExclusions(
    companyId: bigint,
    programId: string,
    /** The run's frozen segment: its partners and customers, not the live segment's. */
    frozen?: Pick<ProgramRecord, "knownPartnerDomains" | "customerDomains">
): Promise<{ domains: string[]; keys: string[] }> {
    const db = getDb();
    const program = frozen ?? (await getProgram(programId, companyId));
    // Customers the program names are lookalike seeds, never prospects.
    const domains = new Set<string>([
        ...(program?.knownPartnerDomains ?? []),
        ...(program?.customerDomains ?? []),
    ]);
    const keys = new Set<string>();
    const rows = await db
        .select({
            stage: partnerRelationships.stage,
            source: partnerRelationships.source,
            domain: partnerOrgs.domain,
            resolveKey: partnerOrgs.resolveKey,
        })
        .from(partnerRelationships)
        .innerJoin(partnerOrgs, eq(partnerOrgs.id, partnerRelationships.orgId))
        .where(
            and(
                eq(partnerRelationships.companyId, companyId),
                eq(partnerRelationships.programId, programId)
            )
        );
    for (const row of rows) {
        const engaged =
            isPastCandidate(row.stage) || row.source === "import" || row.stage === "lost";
        if (!engaged) continue;
        if (row.domain) domains.add(row.domain);
        keys.add(row.resolveKey);
    }
    return { domains: [...domains], keys: [...keys] };
}

/**
 * Domains of the program's won deals, most recently won first: with the
 * customers the program names, the companies lookalike search starts from.
 */
export async function listWonDomains(
    companyId: bigint,
    programId: string,
    limit = MAX_LOOKALIKE_SEEDS
): Promise<string[]> {
    const db = getDb();
    const rows = await db
        .select({ domain: partnerOrgs.domain })
        .from(partnerRelationships)
        .innerJoin(partnerOrgs, eq(partnerOrgs.id, partnerRelationships.orgId))
        .where(
            and(
                eq(partnerRelationships.companyId, companyId),
                eq(partnerRelationships.programId, programId),
                inArray(partnerRelationships.stage, [...WON_STAGES]),
                isNotNull(partnerOrgs.domain)
            )
        )
        .orderBy(desc(partnerRelationships.stageChangedAt))
        // One organisation can hold a won deal in two kinds; read enough to fill the cap.
        .limit(limit * 2);
    return [...new Set(rows.map(r => r.domain).filter((d): d is string => Boolean(d)))].slice(
        0,
        limit
    );
}

// ─── Fit verdicts ────────────────────────────────────────────────────────────

export interface FitVerdictInput {
    resolveKey: string;
    name: string;
    /** The company's listing in its own words (./semantic's companyText), as a ranking reads it. */
    text: string;
    fit: boolean;
    reason?: string | null;
}

/**
 * Keep what the fit check said, one row per company and segment; the newest
 * verdict replaces the one before it. What research found outranks a look at
 * the listing: a later listing verdict for the same segment leaves a research
 * verdict in place, for as long as that verdict still answers for the company
 * (./shortlist's standingVerdict: a no always, a yes for KEPT_VERDICT_DAYS).
 * A yes from research past that age is one a run asks about again, so what it
 * then hears about the listing is kept in its place.
 */
export async function saveFitVerdicts(args: {
    companyId: bigint;
    programId: string;
    runId: string | null;
    basis: "listing" | "research";
    /** ./shortlist's segmentKey of what the run asked the fit check. */
    segmentKey: string;
    verdicts: readonly FitVerdictInput[];
}): Promise<void> {
    // One statement may not touch a row twice: the last verdict on a company wins.
    const byKey = new Map(args.verdicts.map(v => [v.resolveKey, v]));
    if (byKey.size === 0) return;
    const db = getDb();
    const judgedAt = new Date();
    /** A yes from research judged before this no longer answers for its company. */
    const yesStandsFrom = new Date(judgedAt.getTime() - KEPT_VERDICT_DAYS * 24 * 60 * 60 * 1000);
    const rows = [...byKey.values()].map(v => ({
        companyId: args.companyId,
        programId: args.programId,
        resolveKey: v.resolveKey,
        name: v.name.slice(0, 512),
        text: v.text.slice(0, 2_000),
        fit: v.fit,
        reason: v.reason ? v.reason.slice(0, 600) : null,
        basis: args.basis,
        segmentKey: args.segmentKey,
        runId: args.runId,
        judgedAt,
    }));
    const CHUNK = 200;
    for (let i = 0; i < rows.length; i += CHUNK) {
        await db
            .insert(distributionFitVerdicts)
            .values(rows.slice(i, i + CHUNK))
            .onConflictDoUpdate({
                target: [
                    distributionFitVerdicts.companyId,
                    distributionFitVerdicts.programId,
                    distributionFitVerdicts.resolveKey,
                ],
                set: {
                    name: sql`excluded.name`,
                    text: sql`excluded.text`,
                    fit: sql`excluded.fit`,
                    reason: sql`excluded.reason`,
                    basis: sql`excluded.basis`,
                    segmentKey: sql`excluded.segment_key`,
                    runId: sql`excluded.run_id`,
                    judgedAt: sql`excluded.judged_at`,
                },
                setWhere: sql`not (${distributionFitVerdicts.basis} = 'research' and excluded.basis = 'listing' and ${distributionFitVerdicts.segmentKey} = excluded.segment_key and (not ${distributionFitVerdicts.fit} or ${distributionFitVerdicts.judgedAt} >= ${yesStandsFrom.toISOString()}::timestamptz))`,
            });
    }
}

/** A verdict as it was kept, for a later run to weigh before it asks again. */
export interface KeptFitVerdict {
    resolveKey: string;
    /** The listing the verdict was kept with, in the company's own words. */
    text: string;
    fit: boolean;
    reason: string | null;
    /** `listing`: given on the listing. `research`: given on what research found. */
    basis: "listing" | "research";
    judgedAt: Date;
}

/** Resolve keys per query: far below the driver's limit on a statement's values. */
const KEPT_VERDICT_KEYS = 500;

/**
 * The fit check's kept verdicts on these companies for the question a run
 * asks, at most one per company. Whether a verdict still answers for its
 * company is not decided here (./shortlist's standingVerdict).
 *
 * A company a person has already decided on in this program (qualified,
 * pursued, won or not a fit: ./stages' fitDecision) gets none. Their decision
 * outranks the fit check's, as in listFitExamples, so the fit check's old
 * verdict must not answer for it; such a company is asked about as it always
 * was. A run meets few of them: one a person has pursued or turned down is
 * not gathered again (listExclusions).
 */
export async function listKeptVerdicts(args: {
    companyId: bigint;
    programId: string;
    /** ./shortlist's segmentKey of what the run asks: verdicts on another question are left out. */
    segmentKey: string;
    resolveKeys: readonly string[];
}): Promise<KeptFitVerdict[]> {
    const keys = [...new Set(args.resolveKeys)];
    const db = getDb();
    const out: KeptFitVerdict[] = [];
    for (let i = 0; i < keys.length; i += KEPT_VERDICT_KEYS) {
        const chunk = keys.slice(i, i + KEPT_VERDICT_KEYS);
        const deals = await db
            .select({ resolveKey: partnerOrgs.resolveKey, stage: partnerRelationships.stage })
            .from(partnerRelationships)
            .innerJoin(partnerOrgs, eq(partnerOrgs.id, partnerRelationships.orgId))
            .where(
                and(
                    eq(partnerRelationships.companyId, args.companyId),
                    eq(partnerRelationships.programId, args.programId),
                    inArray(partnerOrgs.resolveKey, chunk)
                )
            );
        const decided = new Set(
            deals.filter(deal => fitDecision(deal.stage) !== null).map(deal => deal.resolveKey)
        );
        const rows = await db
            .select({
                resolveKey: distributionFitVerdicts.resolveKey,
                text: distributionFitVerdicts.text,
                fit: distributionFitVerdicts.fit,
                reason: distributionFitVerdicts.reason,
                basis: distributionFitVerdicts.basis,
                judgedAt: distributionFitVerdicts.judgedAt,
            })
            .from(distributionFitVerdicts)
            .where(
                and(
                    eq(distributionFitVerdicts.companyId, args.companyId),
                    eq(distributionFitVerdicts.programId, args.programId),
                    eq(distributionFitVerdicts.segmentKey, args.segmentKey),
                    inArray(distributionFitVerdicts.resolveKey, chunk)
                )
            );
        out.push(...rows.filter(row => !decided.has(row.resolveKey)));
    }
    return out;
}

/** A verdict a run starts from. */
export interface FitExample {
    resolveKey: string;
    /** The company's listing in its own words. */
    text: string;
    good: boolean;
    /** Whose verdict: a person's handling of the deal, or the fit check's. */
    source: "person" | "research" | "listing";
}

/**
 * Verdicts one run reads: enough to learn from, bounded so a run's start stays
 * a handful of embedding calls (./semantic embeds 64 texts a call, so seven).
 */
const FIT_EXAMPLES = 400;

/**
 * What is already known about who fits a segment, for the next run's ranking
 * to start from: people's own decisions on its deals (qualified, pursued or
 * won is a yes; not a fit is a no), then the fit check's stored verdicts for
 * the question this run asks, newest first. A person's decision replaces the
 * fit check's on the same company, and counts whatever the segment said when
 * it was made: a person judged the company, not a wording.
 */
export async function listFitExamples(args: {
    companyId: bigint;
    programId: string;
    /**
     * ./shortlist's segmentKey of what the run asks: the fit check's verdicts
     * on another wording, area or kind of buyer are left out.
     */
    segmentKey: string;
    limit?: number;
}): Promise<FitExample[]> {
    const limit = args.limit ?? FIT_EXAMPLES;
    const db = getDb();
    const deals = await db
        .select({
            stage: partnerRelationships.stage,
            resolveKey: partnerOrgs.resolveKey,
            name: partnerOrgs.name,
            categories: partnerOrgs.categories,
            description: partnerOrgs.description,
        })
        .from(partnerRelationships)
        .innerJoin(partnerOrgs, eq(partnerOrgs.id, partnerRelationships.orgId))
        .where(
            and(
                eq(partnerRelationships.companyId, args.companyId),
                eq(partnerRelationships.programId, args.programId)
            )
        )
        .orderBy(desc(partnerRelationships.stageChangedAt));
    const out = new Map<string, FitExample>();
    for (const row of deals) {
        const good = fitDecision(row.stage);
        // An organisation with deals in two kinds: its most recently moved one speaks.
        if (good === null || out.has(row.resolveKey)) continue;
        if (out.size >= limit) break;
        out.set(row.resolveKey, {
            resolveKey: row.resolveKey,
            text: companyText({
                name: row.name,
                categories: row.categories ?? [],
                description: row.description,
            }),
            good,
            source: "person",
        });
    }
    if (out.size < limit) {
        const stored = await db
            .select({
                resolveKey: distributionFitVerdicts.resolveKey,
                text: distributionFitVerdicts.text,
                fit: distributionFitVerdicts.fit,
                basis: distributionFitVerdicts.basis,
            })
            .from(distributionFitVerdicts)
            .where(
                and(
                    eq(distributionFitVerdicts.companyId, args.companyId),
                    eq(distributionFitVerdicts.programId, args.programId),
                    eq(distributionFitVerdicts.segmentKey, args.segmentKey)
                )
            )
            .orderBy(desc(distributionFitVerdicts.judgedAt), desc(distributionFitVerdicts.id))
            .limit(limit);
        for (const row of stored) {
            if (out.size >= limit) break;
            if (out.has(row.resolveKey)) continue;
            out.set(row.resolveKey, {
                resolveKey: row.resolveKey,
                text: row.text,
                good: row.fit,
                source: row.basis,
            });
        }
    }
    return [...out.values()];
}

// ─── Events and transitions ──────────────────────────────────────────────────

export async function addEvent(args: {
    companyId: bigint;
    relationshipId: string;
    type: RelationshipEventType;
    payload?: Record<string, unknown>;
    actorUserId?: string | null;
    ref?: string | null;
    occurredAt?: Date;
    /** Update last_activity_at (default true). */
    touch?: boolean;
}): Promise<RelationshipEventRecord> {
    const db = getDb();
    const occurredAt = args.occurredAt ?? new Date();
    const [row] = await db
        .insert(relationshipEvents)
        .values({
            companyId: args.companyId,
            relationshipId: args.relationshipId,
            type: args.type,
            payload: args.payload ?? {},
            actorUserId: args.actorUserId ?? null,
            ref: args.ref ?? null,
            occurredAt,
        })
        .returning();
    if (!row) throw new Error("Failed to record relationship event");
    if (args.touch !== false) {
        await db
            .update(partnerRelationships)
            .set({ lastActivityAt: occurredAt })
            .where(
                and(
                    eq(partnerRelationships.id, args.relationshipId),
                    eq(partnerRelationships.companyId, args.companyId)
                )
            );
    }
    return toEvent(row);
}

export async function listEvents(
    companyId: bigint,
    relationshipId: string
): Promise<RelationshipEventRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(relationshipEvents)
        .where(
            and(
                eq(relationshipEvents.companyId, companyId),
                eq(relationshipEvents.relationshipId, relationshipId)
            )
        )
        .orderBy(desc(relationshipEvents.occurredAt), desc(relationshipEvents.id));
    return rows.map(toEvent);
}

/**
 * Apply a stage transition through the table in stages.ts and record the
 * event. Throws StageTransitionError (status 409) on an illegal move.
 */
export async function transitionStage(args: {
    companyId: bigint;
    relationshipId: string;
    to: RelationshipStage;
    actorUserId: string | null;
    /** Field updates applied in the same write, evaluated for the target's requirements. */
    ownerUserId?: string | null;
    nextAction?: string | null;
    nextActionAt?: Date | null;
}): Promise<RelationshipRecord> {
    const current = await getRelationship(args.relationshipId, args.companyId);
    if (!current) throw new Error("Relationship not found");
    const agreements = await listAgreements(args.companyId, args.relationshipId);
    const ownerUserId = args.ownerUserId !== undefined ? args.ownerUserId : current.ownerUserId;
    const nextAction = args.nextAction !== undefined ? args.nextAction : current.nextAction;
    assertTransition({
        from: current.stage,
        to: args.to,
        context: { ownerUserId, nextAction, hasAgreement: agreements.length > 0 },
    });
    const db = getDb();
    const now = new Date();
    // The stage, its history and its event land together or not at all: a
    // stage without its stint would make time-in-stage lie.
    const row = await db.transaction(async tx => {
        const [updated] = await tx
            .update(partnerRelationships)
            .set({
                stage: args.to,
                stageChangedAt: now,
                lastActivityAt: now,
                ownerUserId,
                nextAction,
                ...(args.nextActionAt !== undefined ? { nextActionAt: args.nextActionAt } : {}),
            })
            .where(
                and(
                    eq(partnerRelationships.id, args.relationshipId),
                    eq(partnerRelationships.companyId, args.companyId),
                    // Nobody moved it since we read it; otherwise the history forks.
                    eq(partnerRelationships.stage, current.stage)
                )
            )
            .returning();
        if (!updated)
            throw new StageTransitionError(
                "stage_changed_concurrently",
                "Someone else moved this deal just now. Reload and try again."
            );
        const closed = await tx
            .update(dealStageHistory)
            .set({ exitedAt: now })
            .where(
                and(
                    eq(dealStageHistory.relationshipId, args.relationshipId),
                    isNull(dealStageHistory.exitedAt)
                )
            )
            .returning({ id: dealStageHistory.id });
        if (closed.length === 0) {
            // A deal from before the history table that the migration did not
            // see (none should exist): record what we know of its last stint.
            await tx.insert(dealStageHistory).values({
                companyId: args.companyId,
                relationshipId: args.relationshipId,
                stage: current.stage,
                enteredAt: current.stageChangedAt,
                exitedAt: now,
            });
        }
        await tx.insert(dealStageHistory).values({
            companyId: args.companyId,
            relationshipId: args.relationshipId,
            stage: args.to,
            enteredAt: now,
            actorUserId: args.actorUserId,
        });
        await tx.insert(relationshipEvents).values({
            companyId: args.companyId,
            relationshipId: args.relationshipId,
            type: "stage_changed",
            payload: { from: current.stage, to: args.to },
            actorUserId: args.actorUserId,
            occurredAt: now,
        });
        return updated;
    });
    return toRelationship(row);
}

/** The opening stint of newly created deals: in their first stage since creation. */
async function openFirstStints(rows: readonly PartnerRelationshipRow[]): Promise<void> {
    if (rows.length === 0) return;
    await getDb()
        .insert(dealStageHistory)
        .values(
            rows.map(r => ({
                companyId: r.companyId,
                relationshipId: r.id,
                stage: r.stage,
                enteredAt: r.createdAt,
            }))
        )
        .onConflictDoNothing();
}

export interface StageDuration {
    /** Median days of finished stints in this stage; null with none finished. */
    medianDays: number | null;
    /** Finished stints the median is over. */
    completed: number;
    /** Deals in this stage right now. */
    open: number;
    /** How long the deals there right now have been there (median days); null with none. */
    openMedianDays: number | null;
}

/**
 * How long deals sit in each stage, from the stage history: finished stints
 * and the ones still running. Scoped to one segment (program).
 */
export async function stageDurations(
    companyId: bigint,
    programId: string,
    now = new Date()
): Promise<Partial<Record<RelationshipStage, StageDuration>>> {
    const db = getDb();
    const days = sql<number>`extract(epoch from (coalesce(${dealStageHistory.exitedAt}, ${now.toISOString()}::timestamptz) - ${dealStageHistory.enteredAt})) / 86400.0`;
    const rows = await db
        .select({
            stage: dealStageHistory.stage,
            completed: sql<number>`count(*) filter (where ${dealStageHistory.exitedAt} is not null)::int`,
            open: sql<number>`count(*) filter (where ${dealStageHistory.exitedAt} is null)::int`,
            medianDays: sql<
                number | null
            >`percentile_cont(0.5) within group (order by ${days}) filter (where ${dealStageHistory.exitedAt} is not null)`,
            openMedianDays: sql<
                number | null
            >`percentile_cont(0.5) within group (order by ${days}) filter (where ${dealStageHistory.exitedAt} is null)`,
        })
        .from(dealStageHistory)
        .innerJoin(
            partnerRelationships,
            eq(partnerRelationships.id, dealStageHistory.relationshipId)
        )
        .where(
            and(
                eq(dealStageHistory.companyId, companyId),
                eq(partnerRelationships.programId, programId)
            )
        )
        .groupBy(dealStageHistory.stage);
    const round = (v: number | string | null) =>
        v === null ? null : Math.round(Number(v) * 10) / 10;
    const out: Partial<Record<RelationshipStage, StageDuration>> = {};
    for (const row of rows) {
        out[row.stage] = {
            medianDays: round(row.medianDays),
            completed: Number(row.completed),
            open: Number(row.open),
            openMedianDays: round(row.openMedianDays),
        };
    }
    return out;
}

// ─── Import ──────────────────────────────────────────────────────────────────

export async function importPartners(args: {
    companyId: bigint;
    programId: string;
    userId: string;
    rows: readonly ImportPartnerRow[];
}): Promise<{ created: number; existing: number; relationships: RelationshipRecord[] }> {
    const db = getDb();
    const { resolveOrganizations } = await import("@launchstack/tools/org-resolver");
    const resolved = resolveOrganizations(
        args.rows.map(r => ({
            name: r.name,
            domain: r.domain,
            country: r.country,
            source: "import",
        }))
    );
    const orgs = await upsertOrgs({ companyId: args.companyId, runId: null, orgs: resolved });
    const byKey = new Map(orgs.map(o => [o.resolveKey, o]));

    let created = 0;
    let existing = 0;
    const out: RelationshipRecord[] = [];
    for (const row of args.rows) {
        const key = resolveOrganizations([
            { name: row.name, domain: row.domain, country: row.country },
        ])[0]?.resolveKey;
        const org = key ? byKey.get(key) : undefined;
        if (!org) continue;
        const [inserted] = await db
            .insert(partnerRelationships)
            .values({
                id: randomUUID(),
                companyId: args.companyId,
                programId: args.programId,
                orgId: org.id,
                kind: row.kind,
                territory: row.territoryCountry
                    ? { country: row.territoryCountry.toUpperCase() }
                    : null,
                stage: row.stage,
                ownerUserId: row.ownerUserId ?? args.userId,
                source: "import",
                lastActivityAt: new Date(),
            })
            .onConflictDoNothing()
            .returning();
        if (inserted) {
            created += 1;
            await openFirstStints([inserted]);
            const record = toRelationship(inserted);
            out.push(record);
            await addEvent({
                companyId: args.companyId,
                relationshipId: record.id,
                type: "imported",
                payload: { stage: row.stage },
                actorUserId: args.userId,
                touch: false,
            });
        } else {
            existing += 1;
        }
    }
    // Imported partners' domains join the program's exclusion list.
    const domains = orgs.map(o => o.domain).filter((d): d is string => Boolean(d));
    if (domains.length > 0) {
        const program = await getProgram(args.programId, args.companyId);
        if (program) {
            await updateProgram(args.programId, args.companyId, {
                knownPartnerDomains: mergeUnique(program.knownPartnerDomains, domains),
            });
        }
    }
    return { created, existing, relationships: out };
}

// ─── Agreements ──────────────────────────────────────────────────────────────

export async function createAgreement(args: {
    companyId: bigint;
    relationshipId: string;
    input: AgreementInput;
}): Promise<AgreementRecord> {
    const db = getDb();
    const [row] = await db
        .insert(distributionAgreements)
        .values({
            id: randomUUID(),
            companyId: args.companyId,
            relationshipId: args.relationshipId,
            territory: args.input.territory ?? null,
            exclusivity: args.input.exclusivity,
            startsOn: args.input.startsOn ?? null,
            endsOn: args.input.endsOn ?? null,
            terms: args.input.terms,
            documentId: args.input.documentId ?? null,
            renewalReminderAt: args.input.renewalReminderAt
                ? new Date(args.input.renewalReminderAt)
                : null,
        })
        .returning();
    if (!row) throw new Error("Failed to create agreement");
    return toAgreement(row);
}

export async function updateAgreement(
    id: string,
    companyId: bigint,
    input: Partial<AgreementInput>
): Promise<AgreementRecord | null> {
    const db = getDb();
    const values: Partial<InferInsertModel<typeof distributionAgreements>> = {};
    if (input.territory !== undefined) values.territory = input.territory ?? null;
    if (input.exclusivity !== undefined) values.exclusivity = input.exclusivity;
    if (input.startsOn !== undefined) values.startsOn = input.startsOn ?? null;
    if (input.endsOn !== undefined) values.endsOn = input.endsOn ?? null;
    if (input.terms !== undefined) values.terms = input.terms;
    if (input.documentId !== undefined) values.documentId = input.documentId ?? null;
    if (input.renewalReminderAt !== undefined) {
        values.renewalReminderAt = input.renewalReminderAt
            ? new Date(input.renewalReminderAt)
            : null;
    }
    const [row] = await db
        .update(distributionAgreements)
        .set(values)
        .where(
            and(eq(distributionAgreements.id, id), eq(distributionAgreements.companyId, companyId))
        )
        .returning();
    return row ? toAgreement(row) : null;
}

export async function listAgreements(
    companyId: bigint,
    relationshipId: string
): Promise<AgreementRecord[]> {
    const db = getDb();
    const rows = await db
        .select()
        .from(distributionAgreements)
        .where(
            and(
                eq(distributionAgreements.companyId, companyId),
                eq(distributionAgreements.relationshipId, relationshipId)
            )
        )
        .orderBy(desc(distributionAgreements.createdAt));
    return rows.map(toAgreement);
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

export interface CoverageCell {
    country: string;
    kind: PartnerKind;
    /** contracted or active */
    covered: number;
    /** contacted … negotiating */
    inPipeline: number;
    candidates: number;
    targeted: boolean;
}

export interface DashboardData {
    programId: string;
    counts: Record<RelationshipStage, number>;
    funnel: Array<{ stage: RelationshipStage; count: number }>;
    inPipeline: number;
    stale: number;
    dueThisWeek: number;
    renewalsDue: number;
    coverage: CoverageCell[];
    coveredCells: number;
    targetedCells: number;
    /** Median days of finished stints per stage, from the stage history. */
    medianDaysInStage: Partial<Record<RelationshipStage, number>>;
    attention: PartnerListItem[];
}

export async function getDashboard(companyId: bigint, programId: string): Promise<DashboardData> {
    const db = getDb();
    const program = await getProgram(programId, companyId);
    const items = await listPartners(companyId, { programId, limit: 500, orderBy: "activity" });

    const counts = Object.fromEntries(
        STAGE_ORDER.concat(["lost", "nurture"]).map(s => [s, 0])
    ) as Record<RelationshipStage, number>;
    for (const item of items) counts[item.relationship.stage] += 1;

    const funnelStages: RelationshipStage[] = STAGE_ORDER;
    // Cumulative funnel: a deal at "meeting" has also passed "contacted".
    const funnel = funnelStages.map((stage, index) => ({
        stage,
        count: items.filter(item => {
            const rank = STAGE_ORDER.indexOf(item.relationship.stage);
            return rank >= 0 && rank >= STAGE_ORDER.indexOf(stage) && (index > 0 || true);
        }).length,
    }));

    const now = new Date();
    const weekAhead = new Date(now.getTime() + 7 * 86_400_000);
    const inPipeline = items.filter(i => IN_MOTION_STAGES.includes(i.relationship.stage)).length;
    const stale = items.filter(i => i.stale).length;
    const dueThisWeek = items.filter(
        i => i.relationship.nextActionAt && i.relationship.nextActionAt <= weekAhead
    ).length;

    const renewalRows = await db
        .select({ id: distributionAgreements.id })
        .from(distributionAgreements)
        .innerJoin(
            partnerRelationships,
            eq(partnerRelationships.id, distributionAgreements.relationshipId)
        )
        .where(
            and(
                eq(distributionAgreements.companyId, companyId),
                eq(partnerRelationships.programId, programId),
                isNotNull(distributionAgreements.renewalReminderAt),
                lt(distributionAgreements.renewalReminderAt, weekAhead)
            )
        );

    // Coverage: territory × kind from the program, filled from relationships.
    const cellMap = new Map<string, CoverageCell>();
    const kinds = program?.partnerKinds ?? [];
    for (const territory of program?.targetTerritories ?? []) {
        for (const kind of kinds) {
            cellMap.set(`${territory.country}|${kind}`, {
                country: territory.country,
                kind,
                covered: 0,
                inPipeline: 0,
                candidates: 0,
                targeted: true,
            });
        }
    }
    for (const item of items) {
        const country = item.relationship.territory?.country ?? item.org.country;
        if (!country) continue;
        const key = `${country}|${item.relationship.kind}`;
        let cell = cellMap.get(key);
        if (!cell) {
            cell = {
                country,
                kind: item.relationship.kind,
                covered: 0,
                inPipeline: 0,
                candidates: 0,
                targeted: false,
            };
            cellMap.set(key, cell);
        }
        const stage = item.relationship.stage;
        if (stage === "won") cell.covered += 1;
        else if (IN_MOTION_STAGES.includes(stage)) cell.inPipeline += 1;
        else if (stage === "lead" || stage === "qualified") cell.candidates += 1;
    }
    const coverage = [...cellMap.values()].sort(
        (a, b) => a.country.localeCompare(b.country) || a.kind.localeCompare(b.kind)
    );
    const targetedCells = coverage.filter(c => c.targeted).length;
    const coveredCells = coverage.filter(c => c.targeted && c.covered > 0).length;

    // Time in stage, from the stage history (finished stints and running ones).
    const durations = await stageDurations(companyId, programId, now);
    const medianDaysInStage: Partial<Record<RelationshipStage, number>> = {};
    for (const [stage, d] of Object.entries(durations) as Array<[RelationshipStage, StageDuration]>)
        if (d.medianDays !== null) medianDaysInStage[stage] = d.medianDays;

    const attention = items
        .filter(
            i =>
                i.stale || (i.relationship.nextActionAt && i.relationship.nextActionAt <= weekAhead)
        )
        .sort((a, b) => {
            const ad = a.relationship.nextActionAt?.getTime() ?? Number.POSITIVE_INFINITY;
            const bd = b.relationship.nextActionAt?.getTime() ?? Number.POSITIVE_INFINITY;
            return ad - bd;
        })
        .slice(0, 25);

    return {
        programId,
        counts,
        funnel,
        inPipeline,
        stale,
        dueThisWeek,
        renewalsDue: renewalRows.length,
        coverage,
        coveredCells,
        targetedCells,
        medianDaysInStage,
        attention,
    };
}
