import { vantageV2Enabled } from "./v2/enabled";
import {
    fingerprint,
    SCOPED_EVALUATION_VERSION,
    SCOPED_RUBRIC_VERSION,
} from "@launchstack/pipelines/vantage/weekly-review-validation";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { priceUsage, type ChatProviderAttemptUsageIdentity } from "@launchstack/llm";
import { createSlot } from "@launchstack/runtime/slot";
import {
    CiphertextAuthenticationError,
    decryptSecret,
    encryptSecret,
} from "@launchstack/store/crypto";
import {
    calculateWeeklyReviewBudget,
    WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES,
    sanitizeVantageWeeklyReviewSchemaIssues,
    sanitizeWeeklyReviewCompactionRecord,
    sanitizeWeeklyReviewShape,
    sanitizeWeeklyReviewFitRecord,
    sanitizeWeeklyReviewRecoveryRecord,
    sanitizeWeeklyReviewRecoveryStep,
    weeklyReviewEvaluation,
    weeklyReviewAdmissionBytes,
    validateScopedWeeklyReviewInput,
    type WeeklyReviewV21,
    type WeeklyReviewInput,
    type WeeklyReviewRecoveryStep,
} from "@launchstack/pipelines/vantage/weekly-review-v21";
import {
    REVIEW_RUN_LIMIT_MS,
    SOURCE_SNAPSHOT_REGENERATION_REQUIRED,
    WeeklyReviewConflict,
    type AssertWeeklyReviewAuthority,
    type FrozenDependency,
    type WeeklyReviewActor,
    type WeeklyReviewDatabase,
    type WeeklyReviewQuery,
} from "./weekly-review-types";

import { matchesOffer, type TopicFreeze } from "./weekly-review-topic-freeze";
import { minimizeExplorationTrace } from "./weekly-review-topic-exploration";
import {
    TOPIC_FIRST_LIMITS,
    topicInputHash,
    topicManifestHash,
    type TopicManifest,
} from "./weekly-review-topic-types";
import {
    PROVIDER_ATTEMPT_STAGES,
    VANTAGE_V2_MODEL_STAGES,
    safeReviewCount,
    safeWeeklyReviewProviderOutcome,
    weeklyReviewFailureRecord,
    weeklyReviewProviderAttempt,
    type WeeklyReviewFailureInput,
    type WeeklyReviewProviderAttemptInput,
    type VantageV2ModelStage,
} from "./weekly-review-failure-record";
import { recordWeeklyReviewAttemptUsage } from "./weekly-review-attempt-usage";
import { retryVantageContention } from "./weekly-review-contention";
import {
    readJudgeDeploymentDiagnostics,
    type WeeklyReviewJudgeDeployment,
} from "./weekly-review-judge-policy";

const WeeklyReviewV21SchemaForCarryover = z.object({
    topics: z.array(
        z.object({
            id: z.string(),
            facts: z.array(z.object({ refs: z.array(z.string()) })),
            conflicts: z.array(z.object({ refs: z.array(z.string()) })),
            recommendation: z.object({ refs: z.array(z.string()) }).nullable(),
        })
    ),
});
const StoredReportSchema = z
    .object({
        schema: z.literal("vantage-weekly-review/v2.1"),
        id: z.string().min(1),
        companyId: z.string().min(1),
        ownerId: z.string().min(1),
        report: z
            .object({ topics: z.array(z.object({ id: z.string().min(1) }).passthrough()) })
            .passthrough(),
        evidence: z.unknown(),
    })
    .strict();
const StoredDecisionSchema = z
    .object({
        key: z.string().min(1),
        expectedVersion: z.number().int().positive(),
        topicId: z.string().min(1),
        decision: z.string().min(1),
        outcome: z.string().optional(),
        actorId: z.string().min(1),
        version: z.number().int().positive(),
        recordedAt: z.string().datetime(),
    })
    .strict();
export type StoredWeeklyReview = z.infer<typeof StoredReportSchema>;
export type StoredWeeklyReviewDecision = z.infer<typeof StoredDecisionSchema>;
export type ReadWeeklyReview = StoredWeeklyReview & {
    version: number;
    decisions: StoredWeeklyReviewDecision[];
};
const parseStoredReport = (text: string): StoredWeeklyReview => {
    const raw: unknown = JSON.parse(text);
    return StoredReportSchema.parse(raw);
};
const parseStoredDecision = (text: string): StoredWeeklyReviewDecision => {
    const raw: unknown = JSON.parse(text);
    return StoredDecisionSchema.parse(raw);
};
const scalarText = (value: unknown): string => {
    if (typeof value === "string" || typeof value === "number" || typeof value === "bigint")
        return String(value);
    if (value instanceof Date) return value.toISOString();
    throw new WeeklyReviewConflict("review_storage_corrupt", 500);
};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type RecoveryStep = WeeklyReviewRecoveryStep;
function parseRecoveryStep(value: unknown): RecoveryStep {
    const step = sanitizeWeeklyReviewRecoveryStep(value);
    if (!step) throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
    return step;
}
const recoverySlot = (step: RecoveryStep) => (step.generation - 1) * 2 + step.revision + 1;
const recoveryOrdinal = (step: RecoveryStep) => step.scalarAttempt ?? step.judgeAttempt ?? 1;
const recoverySelfErrors = new Set([
    "invalid-judgment",
    "judge_schema_invalid",
    "judge_evidence_quote_invalid",
    "judge_coverage_invalid",
    "judge_expectation_verdict_invalid",
    "judge_source_evidence_missing",
    "judge_output_evidence_missing",
    "judge_rating_output_evidence_missing",
    "judge_rating_source_evidence_missing",
]);
const recoveryRevisionCodes = new Set([
    "judge_critical_expectation_missed",
    "judge_metric_coverage_below_threshold",
]);
const recoveryCandidateCodes = new Set([
    "generation_output_json_invalid",
    "generation_output_schema_invalid",
    "generation_output_truncated",
    "generation_output_too_large",
    "generation_structured_output_invalid",
    "report_schema_invalid",
    "report_budget_exceeded",
    "judge_input_budget_exceeded",
    "invalid_source_citation",
    "unsupported_derivation_input",
    "invalid_numeric_derivation",
    "derivation_reference_mismatch",
    "unsupported_proposal_detail",
    "compaction_repair_failed",
    "generation_validation_failed",
    "judge_admission_failed",
]);
const recoveryStopCodes = new Set([
    "review_deadline_exceeded",
    "provider_attempt_timeout",
    "source_authority_changed",
    "source_access_denied",
    "review_access_denied",
    "weekly_review_disabled",
    "active_review_changed",
    "timeout",
    "cancelled",
    "provider-error",
    "judge_timeout_invalid",
]);
/** Omitted sources are not read-authority dependencies. Keep their identifiers
 * only in the encrypted admission record, even if access was allowed at capture. */
function reportReadEvidence(value: unknown, topicRun: boolean): unknown {
    if (!value || typeof value !== "object") return value;
    const evidence = value as Record<string, unknown>;
    if (topicRun) {
        const snapshot = evidence.inputSnapshot as WeeklyReviewInput | undefined;
        const context = snapshot?.retrievalContext;
        if (!snapshot || context?.schemaVersion !== "vantage-topic-retrieval/v1") return null;
        const publicSnapshot = {
            candidateId: snapshot.candidateId,
            week: snapshot.week,
            asOf: snapshot.asOf,
            role: snapshot.role,
            mandatoryCoverage: snapshot.mandatoryCoverage,
            sources: snapshot.sources,
            scopedEvidence: snapshot.scopedEvidence,
            ...(vantageV2Enabled() && snapshot.taskLedger
                ? { taskLedger: snapshot.taskLedger }
                : {}),
        };
        return {
            schemaVersion: evidence.schemaVersion,
            inputSnapshot: publicSnapshot,
            sourceRegistry: snapshot.sources.map(({ ref, version, hash, purpose, title }) => ({
                ref,
                version,
                hash,
                purpose,
                title,
            })),
            qualityEvidence: evidence.qualityEvidence,
            ...(typeof evidence.judgeIndependent === "boolean"
                ? { judgeIndependent: evidence.judgeIndependent }
                : {}),
            scopedEvidence: snapshot.scopedEvidence,
            budget: evidence.budget,
            retrievalMode: "topic-first",
            topicRetrieval: {
                mode: context.mode,
                lane: context.lane,
                seedReasons: context.seedReasons,
                outcome: context.degradation ? "degraded" : "frozen",
                ...(context.degradation ? { degradation: context.degradation } : {}),
            },
        };
    }
    if (
        !["vantage-admission/v2", "vantage-admission/v3"].includes(
            String(evidence.schemaVersion)
        ) ||
        !evidence.selectionDiagnostics ||
        typeof evidence.selectionDiagnostics !== "object"
    )
        return value;
    const { omitted, dynamicRetrieval, ...diagnostics } = evidence.selectionDiagnostics as Record<
        string,
        unknown
    >;
    // Discovery may include sources that were never frozen and later became private.
    // Preserve the full encrypted trace while exposing only aggregate discovery metadata.
    const dynamic =
        dynamicRetrieval && typeof dynamicRetrieval === "object"
            ? (dynamicRetrieval as Record<string, unknown>)
            : undefined;
    // Historical traces may repeat the same omission across selection passes.
    const uniqueOmitted = Array.isArray(omitted)
        ? [
              ...new Map(
                  omitted.map((item: unknown, index: number) => {
                      const entry =
                          item && typeof item === "object"
                              ? (item as Record<string, unknown>)
                              : undefined;
                      return [
                          entry && typeof entry.id === "string"
                              ? JSON.stringify([entry.id, entry.version ?? null])
                              : index,
                          item,
                      ];
                  })
              ).values(),
          ]
        : [];
    const publicDecision = (value: unknown): unknown => {
        if (!value || typeof value !== "object") return value;
        const decision = value as Record<string, unknown>;
        const withoutRefs = (gaps: unknown) =>
            Array.isArray(gaps)
                ? gaps.map((gap: unknown) => {
                      if (!gap || typeof gap !== "object") return gap;
                      const publicGap = { ...(gap as Record<string, unknown>) };
                      delete publicGap.supportingRefs;
                      return publicGap;
                  })
                : gaps;
        return {
            ...decision,
            gaps: withoutRefs(decision.gaps),
            unresolved: withoutRefs(decision.unresolved),
        };
    };
    const followUp =
        dynamic?.followUp && typeof dynamic.followUp === "object"
            ? (dynamic.followUp as Record<string, unknown>)
            : undefined;
    const omissionReasonCounts: Record<string, number> = {};
    for (const item of uniqueOmitted) {
        if (item && typeof item === "object" && "reason" in item && typeof item.reason === "string")
            omissionReasonCounts[item.reason] = (omissionReasonCounts[item.reason] ?? 0) + 1;
    }
    return {
        ...evidence,
        selectionDiagnostics: {
            ...diagnostics,
            ...(dynamic
                ? {
                      dynamicRetrieval: {
                          schemaVersion: dynamic.schemaVersion,
                          mode: dynamic.mode,
                          roleStatus: dynamic.roleStatus,
                          roleRevision: dynamic.roleRevision,
                          rankingCandidateCount:
                              typeof dynamic.rankingCandidateCount === "number"
                                  ? dynamic.rankingCandidateCount
                                  : Array.isArray(dynamic.ranking)
                                    ? dynamic.ranking.length
                                    : 0,
                          bounds: dynamic.bounds,
                          decision: publicDecision(dynamic.decision),
                          finalDecision: publicDecision(dynamic.finalDecision),
                          followUp: followUp
                              ? {
                                    rounds: followUp.rounds,
                                    queryCount: followUp.queryCount,
                                    // Older persisted acquiredCount included cached matches.
                                    // Preserve its historical value without relabeling it as new.
                                    acquiredCount:
                                        typeof followUp.acquiredCount === "number"
                                            ? followUp.acquiredCount
                                            : Array.isArray(followUp.acquired)
                                              ? followUp.acquired.length
                                              : 0,
                                    ...Object.fromEntries(
                                        [
                                            "newlyAcquiredCount",
                                            "cachedMatchCount",
                                            "admittedCount",
                                            "admittedFromCacheCount",
                                        ]
                                            .filter(key => typeof followUp[key] === "number")
                                            .map(key => [key, followUp[key]])
                                    ),
                                }
                              : undefined,
                      },
                  }
                : {}),
            omittedCount: uniqueOmitted.length,
            omissionReasonCounts,
        },
    };
}
function dependenciesOf(row: Record<string, unknown>): FrozenDependency[] {
    const dependencies = storedJson(row.dependencies);
    if (
        !Array.isArray(dependencies) ||
        dependencies.some(source => !source || typeof source !== "object")
    )
        throw new WeeklyReviewConflict(SOURCE_SNAPSHOT_REGENERATION_REQUIRED);
    return dependencies as FrozenDependency[];
}

function reviewRunDeadline(row: Record<string, unknown>): number {
    const topic = row.retrieval_mode === "topic_first";
    // The exploration claim is recorded after preparation, using the database clock.
    const anchor = topic ? row.exploration_deadline_at : row.created_at;
    const time = anchor instanceof Date ? anchor.getTime() : Date.parse(String(anchor));
    return time + REVIEW_RUN_LIMIT_MS - (topic ? TOPIC_FIRST_LIMITS.explorationMs : 0);
}
/** A reservation whose owner can no longer be working on it: nothing dispatched
 * for the expiry window, and its run (or digest preparation) deadline has passed.
 * `r` names a weekly-review run row. The limits are constants, inlined. */
const overdueReservation = (r: string) => `${r}.status='reserved'
    AND coalesce(${r}.last_dispatch_at,${r}.created_at)<=now()-(${TOPIC_FIRST_LIMITS.expirySeconds}*interval '1 second')
    AND CASE WHEN ${r}.exploration_dispatched THEN
        coalesce(${r}.exploration_deadline_at+(${REVIEW_RUN_LIMIT_MS - TOPIC_FIRST_LIMITS.explorationMs}*interval '1 millisecond'),'-infinity'::timestamptz)<=clock_timestamp()
      ELSE NOT EXISTS (
        SELECT 1 FROM pdr_ai_v2_vantage_weekly_review_run_manifests m
        WHERE m.run_id=${r}.id AND (m.trace->'stages'->>'digestDeadlineAt')::timestamptz>clock_timestamp()
      ) END`;
/** Rough input size of an attempt that never reported usage (about four bytes a token). */
const estimatedInputTokens = (messageBytes: unknown) => {
    const bytes = Number(messageBytes);
    return Number.isFinite(bytes) && bytes > 0 ? Math.ceil(bytes / 4) : 0;
};
/** One lock per (company, owner, week): reservation, activation and restore queue on it.
 * The database spells the week, so a date value and a date string take the same lock. */
const lockWeek = (query: WeeklyReviewQuery, actor: WeeklyReviewActor, week: unknown) =>
    query("SELECT pg_advisory_xact_lock(hashtextextended($1||':'||$2||':'||$3::date::text,0))", [
        actor.companyId,
        actor.userId,
        week,
    ]);
/** The week's active pointer and its version; version 0 means no pointer yet. */
async function activePointer(query: WeeklyReviewQuery, actor: WeeklyReviewActor, week: unknown) {
    const [row] = await query(
        "SELECT run_id,version::text AS version FROM pdr_ai_v2_vantage_weekly_review_active WHERE company_id=$1::bigint AND owner_id=$2 AND week_start=$3::date",
        [actor.companyId, actor.userId, week]
    );
    return {
        runId: row?.run_id == null ? null : scalarText(row.run_id),
        version: row ? String(row.version) : "0",
    };
}
const SET_ACTIVE =
    "INSERT INTO pdr_ai_v2_vantage_weekly_review_active(company_id,owner_id,week_start,run_id) VALUES($1::bigint,$2,$3::date,$4::uuid) ON CONFLICT(company_id,owner_id,week_start) DO UPDATE SET run_id=EXCLUDED.run_id,version=pdr_ai_v2_vantage_weekly_review_active.version+1";
const requireRow = (rows: Record<string, unknown>[]) => {
    if (!rows[0]) throw new WeeklyReviewConflict("review_not_found", 404);
    return rows[0];
};
const storedJson = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    try {
        return JSON.parse(value) as unknown;
    } catch {
        return null;
    }
};
const failureOf = (row: Record<string, unknown>) =>
    row.status === "failed"
        ? weeklyReviewFailureRecord(row.failure_code, storedJson(row.failure_record))
        : null;
const runSummary = (row: Record<string, unknown>) => ({
    id: scalarText(row.id),
    week_start: scalarText(row.week_start).slice(0, 10),
    status: ["reserved", "accepted", "failed"].includes(String(row.status))
        ? String(row.status)
        : "unknown",
    review_version: safeReviewCount(row.review_version),
    created_at: row.created_at == null ? null : scalarText(row.created_at),
    failureRecord: failureOf(row),
});

// Route bundles and request-scoped repositories share the queue in each web process.
// Database locks, constraints, and SERIALIZABLE retries still fence other processes.
const mutationQueue = createSlot<Map<string, Promise<void>>>("vantage-weekly-review-mutations");

async function serializeMutation<T>(
    actor: WeeklyReviewActor,
    scope: "run" | "reservation",
    id: string,
    work: () => Promise<T>
): Promise<T> {
    const tails = mutationQueue.get() ?? new Map<string, Promise<void>>();
    mutationQueue.set(tails);
    const key = JSON.stringify([actor.companyId, actor.userId, scope, id]);
    const previous = tails.get(key);
    let release!: () => void;
    const tail = new Promise<void>(resolve => {
        release = resolve;
    });
    tails.set(key, tail);
    try {
        await previous;
        return await work();
    } finally {
        release();
        if (tails.get(key) === tail) tails.delete(key);
    }
}

export function createWeeklyReviewRepository(
    database: WeeklyReviewDatabase,
    authority: AssertWeeklyReviewAuthority
) {
    async function assertRecoveryOrder(
        query: WeeklyReviewQuery,
        actor: WeeklyReviewActor,
        id: string,
        step: RecoveryStep,
        row: Record<string, unknown>
    ) {
        const deadline = reviewRunDeadline(row);
        if (!Number.isFinite(deadline) || Date.now() >= deadline)
            throw new WeeklyReviewConflict("review_deadline_exceeded", 503);
        const rows = await query(
            "SELECT id,stage,attempt_ordinal,recovery_slot,recovery_step,settled_at,outcome FROM pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE run_id=$1::uuid AND company_id=$2::bigint AND owner_id=$3 ORDER BY started_at,id",
            [id, actor.companyId, actor.userId]
        );
        const slot = recoverySlot(step);
        const conflict = () => {
            throw new WeeklyReviewConflict("dispatch_already_reserved_or_invalid_order");
        };
        if (
            rows.some(
                row =>
                    row.settled_at == null ||
                    (Number(row.recovery_slot) === slot &&
                        row.stage === step.stage &&
                        Number(row.attempt_ordinal) === recoveryOrdinal(step))
            )
        )
            conflict();
        const prior = rows.filter(row => row.recovery_slot != null);
        if (
            rows.some(
                row =>
                    row.recovery_slot == null &&
                    ["generation", "format_repair", "judge"].includes(String(row.stage))
            )
        )
            conflict();
        const current = prior.filter(row => Number(row.recovery_slot) === slot);
        const semantic = (row: Record<string, unknown> | undefined) => {
            const outcome = storedJson(row?.outcome) as {
                statusClass?: string;
                recovery?: { codes?: unknown };
            } | null;
            const codes = Array.isArray(outcome?.recovery?.codes)
                ? outcome.recovery.codes.filter((code): code is string => typeof code === "string")
                : null;
            return { physical: outcome?.statusClass, codes };
        };
        const last = prior.at(-1);
        const lastResult = semantic(last);
        if (step.stage === "generation") {
            if (current.length) conflict();
            if (slot === 1) {
                if (prior.length) conflict();
            } else if (step.revision === 1) {
                const judges = prior.filter(
                    row => Number(row.recovery_slot) === slot - 1 && row.stage === "judge"
                );
                const judged = judges.at(-1);
                const result = semantic(judged);
                if (
                    !judged ||
                    last?.id !== judged.id ||
                    result.physical !== "success" ||
                    !result.codes ||
                    result.codes.some(
                        code => recoverySelfErrors.has(code) || recoveryStopCodes.has(code)
                    ) ||
                    result.codes.includes("judge_revision_unavailable") ||
                    !result.codes.some(code => recoveryRevisionCodes.has(code))
                )
                    conflict();
            } else {
                if (
                    step.generation !== 2 ||
                    !last ||
                    Number(last.recovery_slot) > 2 ||
                    !lastResult.codes?.length ||
                    !lastResult.codes.some(code => recoveryCandidateCodes.has(code)) ||
                    lastResult.codes.some(code => recoveryStopCodes.has(code)) ||
                    (last.stage === "judge" &&
                        Number(last.attempt_ordinal) === 1 &&
                        lastResult.codes.some(code => recoverySelfErrors.has(code))) ||
                    (last.stage === "judge" &&
                        Number(last.recovery_slot) === 1 &&
                        !lastResult.codes.some(code => recoverySelfErrors.has(code)) &&
                        lastResult.codes.some(code => recoveryRevisionCodes.has(code)) &&
                        !lastResult.codes.includes("judge_revision_unavailable"))
                )
                    conflict();
            }
            return;
        }
        const generation = current.find(row => row.stage === "generation");
        if (!generation || semantic(generation).physical !== "success") conflict();
        const generationOutcome = storedJson(generation?.outcome) as {
            compactionRepair?: { outcome?: string };
            deterministicFit?: unknown;
        } | null;
        const repairs = current.filter(row => row.stage === "format_repair");
        const scalarOrdinal = (row: Record<string, unknown>) =>
            sanitizeWeeklyReviewRecoveryStep(storedJson(row.recovery_step))?.scalarAttempt;
        if (step.stage === "format_repair") {
            if (generationOutcome?.compactionRepair?.outcome !== "attempted") conflict();
            const ordinal = step.scalarAttempt;
            if (ordinal === undefined) {
                if (current.some(row => row.stage !== "generation")) conflict();
                return;
            }
            // Each ordinal is claimed under the run lock across all recovery slots.
            // A skipped ordinal may denote a request that did not reach the wire.
            if (
                Number(last?.recovery_slot) !== slot ||
                current.some(row => row.stage === "judge") ||
                prior.some(row => (scalarOrdinal(row) ?? 0) >= ordinal) ||
                repairs.some(row => {
                    const { codes } = semantic(row);
                    return (
                        scalarOrdinal(row) === undefined ||
                        !codes ||
                        codes.some(code => recoveryStopCodes.has(code))
                    );
                }) ||
                semantic(generation).codes?.some(code => recoveryStopCodes.has(code))
            )
                conflict();
        } else {
            if (
                current.some(
                    row =>
                        row.stage === "judge" &&
                        Number(row.attempt_ordinal) >= (step.judgeAttempt ?? 1)
                )
            )
                conflict();
            if (step.judgeAttempt === 2) {
                const previous = current.find(
                    row => row.stage === "judge" && Number(row.attempt_ordinal) === 1
                );
                const result = semantic(previous);
                if (
                    !previous ||
                    last?.id !== previous.id ||
                    !result.codes ||
                    !result.codes.some(code => recoverySelfErrors.has(code)) ||
                    result.codes.some(code => recoveryStopCodes.has(code))
                )
                    conflict();
            } else if (current.some(row => row.stage === "judge")) conflict();
            if (repairs.some(row => scalarOrdinal(row) !== undefined)) {
                // A failed scalar needs either a completed follow-up on the
                // same field or a verified optional topic drop before Judge.
                const fit = sanitizeWeeklyReviewFitRecord(generationOutcome?.deterministicFit);
                const compactionOutcome = generationOutcome?.compactionRepair?.outcome;
                if (
                    Number(last?.recovery_slot) !== slot ||
                    !fit?.scalarRewrites?.length ||
                    (compactionOutcome !== "succeeded" && compactionOutcome !== "failed") ||
                    semantic(generation).codes?.some(code => recoveryStopCodes.has(code))
                )
                    conflict();
                const journaled = repairs.map(repair => {
                    const ordinal = scalarOrdinal(repair);
                    const attempts = fit?.scalarRewrites?.filter(
                        entry => entry.attempt === ordinal
                    );
                    if (ordinal === undefined || attempts?.length !== 1) return conflict();
                    const entry = attempts?.[0];
                    const { physical, codes } = semantic(repair);
                    if (!entry || !codes || codes.some(code => recoveryStopCodes.has(code)))
                        return conflict();
                    return { entry, physical, codes };
                });
                const followedUp = new Set<number>();
                for (const { entry } of journaled) {
                    if (entry.followUpOf === undefined) continue;
                    const previous = journaled.find(
                        item => item.entry.attempt === entry.followUpOf
                    );
                    const failureCode =
                        entry.path === "$.summary"
                            ? "summary_rewrite_failed"
                            : "scalar_rewrite_failed";
                    if (
                        !previous ||
                        previous.entry.followUpOf !== undefined ||
                        previous.entry.path !== entry.path ||
                        previous.entry.topicIndex !== entry.topicIndex ||
                        previous.entry.status !== "failed" ||
                        previous.entry.reason !== "over_limit" ||
                        previous.entry.returnedLength === undefined ||
                        previous.entry.topicDropped ||
                        previous.physical !== "success" ||
                        previous.codes.length !== 1 ||
                        previous.codes[0] !== failureCode
                    )
                        conflict();
                    followedUp.add(entry.followUpOf);
                }
                for (const { entry, physical, codes } of journaled) {
                    if (entry.status === "applied") {
                        if (physical !== "success" || codes.length !== 0) conflict();
                    } else if (
                        !followedUp.has(entry.attempt) &&
                        (!entry.topicDropped ||
                            !/^\$\.topics\[\d+\]\./.test(entry.path) ||
                            !codes.length ||
                            !fit?.topicFits?.some(
                                topic =>
                                    topic.index === entry.topicIndex &&
                                    topic.outcome === "dropped_rewrite_failed"
                            ) ||
                            !fit.dropped.some(
                                topic =>
                                    topic.path === `topics[${entry.topicIndex}]` &&
                                    topic.reason === "topic_scalar_rewrite_failed"
                            ))
                    )
                        conflict();
                }
            } else {
                const repaired = repairs[0];
                if (
                    repaired &&
                    (semantic(repaired).physical !== "success" || semantic(repaired).codes?.length)
                )
                    conflict();
                if (!repaired && semantic(generation).codes?.length) conflict();
            }
        }
    }
    async function assertGenerationAnnotation(
        query: WeeklyReviewQuery,
        actor: WeeklyReviewActor,
        id: string,
        row: Record<string, unknown>,
        attemptId: string
    ) {
        if (row.status !== "reserved" || !row.generation_dispatched)
            throw new WeeklyReviewConflict("dispatch_already_reserved_or_invalid_order");
        if (!row.judge_dispatched) return;
        const [current] = await query(
            `SELECT a.recovery_slot FROM pdr_ai_v2_vantage_weekly_review_provider_attempts a
             WHERE a.id=$1::uuid AND a.run_id=$2::uuid AND a.company_id=$3::bigint AND a.owner_id=$4
                AND a.stage='generation' AND a.recovery_slot IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM pdr_ai_v2_vantage_weekly_review_provider_attempts later
                    WHERE later.run_id=a.run_id AND (later.recovery_slot>a.recovery_slot OR
                        (later.recovery_slot=a.recovery_slot AND later.stage='judge')))`,
            [attemptId, id, actor.companyId, actor.userId]
        );
        if (!current) throw new WeeklyReviewConflict("dispatch_already_reserved_or_invalid_order");
    }
    const visibleRunSummary = async (actor: WeeklyReviewActor, row: Record<string, unknown>) => {
        const summary = runSummary(row);
        const failure = summary.failureRecord;
        if (!failure?.criticalExpectations?.length) return summary;
        const entries = failure.criticalExpectations;
        delete failure.criticalExpectations;
        try {
            const matched = new Set<FrozenDependency>();
            const visible = entries.filter(({ sourceRef }) => {
                const dependency = dependenciesOf(row).find(
                    item =>
                        (item.purpose === "company-architecture" ||
                            item.purpose === "workspace-required") &&
                        (item.kind === "document"
                            ? sourceRef === "doc:" + item.id + "@" + item.version
                            : item.scope?.dependency.units.some(unit => unit.ref === sourceRef))
                );
                if (!dependency) return false;
                matched.add(dependency);
                return true;
            });
            if (visible.length) {
                // Authority takes row locks. Keep it out of the read-only history snapshot
                // and roll back any failed probe before inspecting another run.
                await transact(query => authority(query, actor, [...matched], "read"));
                failure.criticalExpectations = visible;
            }
        } catch {
            // Keep the general failure visible if frozen source authority is no longer available.
        }
        return summary;
    };
    const transact = async <T>(
        work: (query: WeeklyReviewQuery) => Promise<T>,
        access?: "READ ONLY"
    ): Promise<T> => {
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                return await database.transaction(async query => {
                    await query(
                        "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE" +
                            (access ? ", " + access : "")
                    );
                    await query("SET LOCAL lock_timeout='1000ms'");
                    await query("SET LOCAL statement_timeout='5000ms'");
                    return work(query);
                });
            } catch (error) {
                const value = error as { code?: string; cause?: { code?: string } };
                const code = value.code ?? value.cause?.code;
                if (code === "40001" || code === "40P01") {
                    if (attempt < 2) continue;
                    throw new WeeklyReviewConflict("review_concurrent_update");
                }
                if (code === "55P03" || code === "57014")
                    throw new WeeklyReviewConflict("review_lock_unavailable", 503);
                throw error;
            }
        }
        throw new WeeklyReviewConflict("review_concurrent_update");
    };
    const runTransaction = <T>(
        actor: WeeklyReviewActor,
        id: string,
        work: (query: WeeklyReviewQuery) => Promise<T>
    ) =>
        // PostgreSQL accepts equivalent UUID spellings in path parameters.
        serializeMutation(actor, "run", id.replace(/[{}-]/g, "").toLowerCase(), () =>
            transact(work)
        );
    const reservationTransaction = <T>(
        actor: WeeklyReviewActor,
        key: string,
        work: (query: WeeklyReviewQuery) => Promise<T>
    ) => serializeMutation(actor, "reservation", key, () => transact(work));
    const clearTerminalTrace = (query: WeeklyReviewQuery, id: string) =>
        query(
            "UPDATE pdr_ai_v2_vantage_weekly_review_run_manifests SET trace=NULL WHERE run_id=$1::uuid AND trace IS NOT NULL",
            [id]
        );
    const rowFor = async (
        query: WeeklyReviewQuery,
        actor: WeeklyReviewActor,
        id: string,
        lock = false
    ) =>
        requireRow(
            await query(
                "SELECT * FROM pdr_ai_v2_vantage_weekly_review_runs WHERE id=$1::uuid AND company_id=$2::bigint AND owner_id=$3" +
                    (lock ? " FOR UPDATE" : ""),
                [id, actor.companyId, actor.userId]
            )
        );
    async function readAccepted(
        query: WeeklyReviewQuery,
        actor: WeeklyReviewActor,
        id: string,
        phase: "read" | "decision" = "read"
    ): Promise<ReadWeeklyReview> {
        const row = await rowFor(query, actor, id);
        if (row.status !== "accepted") throw new WeeklyReviewConflict("review_not_accepted", 404);
        await authority(query, actor, dependenciesOf(row), phase);
        let plaintext: string;
        try {
            plaintext = decryptSecret(
                String(row.ciphertext),
                "vantage-report:" + actor.companyId + ":" + actor.userId + ":" + id
            );
        } catch (error) {
            if (error instanceof CiphertextAuthenticationError)
                throw new WeeklyReviewConflict(SOURCE_SNAPSHOT_REGENERATION_REQUIRED);
            throw error;
        }
        const payload = parseStoredReport(plaintext);
        if (
            payload.id !== id ||
            payload.companyId !== actor.companyId ||
            payload.ownerId !== actor.userId ||
            payload.schema !== row.schema_version
        )
            throw new WeeklyReviewConflict("review_identity_invalid", 403);
        const decisions = await query(
            "SELECT ciphertext FROM pdr_ai_v2_vantage_weekly_review_decisions WHERE company_id=$1::bigint AND run_id=$2::uuid ORDER BY version",
            [actor.companyId, id]
        );
        return {
            ...payload,
            evidence: reportReadEvidence(payload.evidence, row.retrieval_mode === "topic_first"),
            version: Number(row.review_version),
            decisions: decisions.map(item =>
                parseStoredDecision(decryptSecret(String(item.ciphertext)))
            ),
        };
    }
    const parseManifest = async (query: WeeklyReviewQuery, id: string) => {
        const record = requireRow(
            await query(
                "SELECT * FROM pdr_ai_v2_vantage_weekly_review_run_manifests WHERE run_id=$1::uuid",
                [id]
            )
        );
        const manifest = record.manifest as TopicManifest;
        if (record.manifest_hash !== topicManifestHash(manifest))
            throw new WeeklyReviewConflict("candidate_admission_invalid");
        return { record, manifest };
    };
    const checkedManifest = async (
        query: WeeklyReviewQuery,
        id: string,
        row: Record<string, unknown>
    ) => {
        const result = await parseManifest(query, id);
        if (row.input_hash !== topicInputHash(result.manifest))
            throw new WeeklyReviewConflict("candidate_admission_invalid");
        return result;
    };
    async function topicAuthority(
        query: WeeklyReviewQuery,
        actor: WeeklyReviewActor,
        id: string,
        row: Record<string, unknown>
    ) {
        const result = await checkedManifest(query, id, row);
        const { manifest } = result;
        const offered = manifest.offered.map(
            (offer): FrozenDependency => ({ ...offer, kind: "document" })
        );
        await authority(
            query,
            { ...actor, authorityEpoch: String(row.authority_epoch) },
            [...manifest.fixedDependencies, ...offered],
            "exploration",
            manifest.cutoff
        );
        return result;
    }
    const attemptAccounting = async (
        query: WeeklyReviewQuery,
        actor: WeeklyReviewActor,
        id: string
    ) => {
        const [totals] = await query(
            `SELECT count(*)::int AS attempts,
                    count(*) FILTER (WHERE outcome IS NOT NULL AND outcome->>'statusClass'<>'success')::int AS failures,
                    bool_or(stage='citation_repair') AS citation_repair,
                    bool_or(stage='format_repair') AS format_repair,
                    count(*) FILTER (WHERE spend_unresolved)::int AS pending_attempts,
                    count(*) FILTER (WHERE spend_unresolved AND reserved_maximum_usd IS NULL)::int AS unpriced_attempts,
                    coalesce(sum(reserved_maximum_usd) FILTER (WHERE spend_unresolved),0) AS known_unresolved_usd,
                    CASE WHEN count(*) FILTER (WHERE spend_unresolved AND reserved_maximum_usd IS NULL)>0
                         THEN NULL ELSE coalesce(sum(reserved_maximum_usd)
                             FILTER (WHERE spend_unresolved),0) END AS unresolved_maximum_usd,
                    jsonb_agg(recovery_step || jsonb_build_object('codes',coalesce(outcome->'recovery'->'codes','[]'::jsonb)) ORDER BY started_at,id)
                        FILTER (WHERE recovery_step IS NOT NULL AND
                            (outcome->'dispatched' = 'true'::jsonb OR
                             (outcome->'dispatched' IS NULL AND jsonb_typeof(outcome->'httpStatus') = 'number'))) AS recovery_steps,
                    (jsonb_agg(outcome->'schemaIssues' ORDER BY started_at DESC,id DESC)
                        FILTER (WHERE stage='generation' AND outcome ? 'schemaIssues'))->0 AS schema_issues,
                    (jsonb_agg(outcome->'compactionRepair' ORDER BY started_at DESC,id DESC)
                        FILTER (WHERE stage='generation' AND outcome ? 'compactionRepair'))->0 AS compaction_repair,
                    (jsonb_agg(outcome->'deterministicFit' ORDER BY started_at DESC,id DESC)
                        FILTER (WHERE stage='generation' AND outcome ? 'deterministicFit'))->0 AS deterministic_fit,
                    (jsonb_agg(outcome->'generationShape' ORDER BY started_at DESC,id DESC)
                        FILTER (WHERE stage='generation' AND outcome ? 'generationShape'))->0 AS generation_shape,
                    jsonb_agg(jsonb_build_object(
                        'stage',stage,'attempt',attempt_ordinal,'recoveryStep',recovery_step,
                        'finishReason',outcome->'finishReason','inputTokens',outcome->'usage'->'inputTokens',
                        'outputTokens',outcome->'usage'->'outputTokens','estimatedUsd',outcome->'estimatedUsd'
                    ) ORDER BY started_at,id)
                        FILTER (WHERE stage IN ('generation','citation_repair','format_repair','judge')) AS model_attempts
               FROM (
                   SELECT *, settled_at IS NULL OR (
                       coalesce(outcome->>'dispatched','true')<>'false'
                       AND coalesce(outcome->>'statusClass','unknown')<>'connection_failed'
                       AND (outcome->'usage'->>'inputTokens' IS NULL OR outcome->'usage'->>'outputTokens' IS NULL)
                       AND NOT (outcome->'usage'->>'totalTokens' IS NOT NULL
                           AND (outcome->'usage'->>'inputTokens' IS NOT NULL OR outcome->'usage'->>'outputTokens' IS NOT NULL)
                           AND (outcome->'usage'->>'totalTokens')::numeric >= coalesce(
                               (outcome->'usage'->>'inputTokens')::numeric,
                               (outcome->'usage'->>'outputTokens')::numeric))
                   ) AS spend_unresolved
                   FROM pdr_ai_v2_vantage_weekly_review_provider_attempts
                   WHERE company_id=$1::bigint AND owner_id=$2 AND run_id=$3::uuid
               ) attempts`,
            [actor.companyId, actor.userId, id]
        );
        const [latest] = await query(
            "SELECT outcome,stage,message_bytes FROM pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE company_id=$1::bigint AND owner_id=$2 AND run_id=$3::uuid ORDER BY started_at DESC,id DESC LIMIT 1",
            [actor.companyId, actor.userId, id]
        );
        return {
            totals,
            citationRepairReserved: totals?.citation_repair === true,
            formatRepairReserved: totals?.format_repair === true,
            schemaIssues: sanitizeVantageWeeklyReviewSchemaIssues(
                storedJson(totals?.schema_issues)
            ),
            compactionRepair: sanitizeWeeklyReviewCompactionRecord(
                storedJson(totals?.compaction_repair)
            ),
            generationShape: sanitizeWeeklyReviewShape(storedJson(totals?.generation_shape)),
            deterministicFit: sanitizeWeeklyReviewFitRecord(storedJson(totals?.deterministic_fit)),
            provider: safeWeeklyReviewProviderOutcome(storedJson(latest?.outcome)),
            modelAttempts: storedJson(totals?.model_attempts),
            stage: PROVIDER_ATTEMPT_STAGES.find(stage => stage === latest?.stage),
            messageBytes: safeReviewCount(latest?.message_bytes),
            recovery: sanitizeWeeklyReviewRecoveryRecord({
                steps: storedJson(totals?.recovery_steps) ?? [],
                timedOut: true,
            }),
            unresolvedSpend: {
                currency: "USD" as const,
                attempts: safeReviewCount(totals?.pending_attempts) ?? 0,
                unpricedAttempts: safeReviewCount(totals?.unpriced_attempts) ?? 0,
                knownMaximumUsd: Number(totals?.known_unresolved_usd ?? 0),
                maximumUsd:
                    totals?.unresolved_maximum_usd == null
                        ? null
                        : Number(totals.unresolved_maximum_usd),
            },
        };
    };
    const checkedRetryDispatch = async (
        query: WeeklyReviewQuery,
        actor: WeeklyReviewActor,
        id: string,
        row: Record<string, unknown>,
        kind: "generation" | "judge",
        expectedActiveId?: string | null,
        snapshotHash?: string,
        recovery = false
    ) => {
        if (row.status !== "reserved") throw new WeeklyReviewConflict("review_not_reserved");
        if (
            !row[kind + "_dispatched"] ||
            !row.generation_dispatched ||
            (kind === "generation" && row.judge_dispatched && !recovery)
        )
            throw new WeeklyReviewConflict("dispatch_already_reserved_or_invalid_order");
        if (
            row.retrieval_mode === "topic_first" &&
            (!row.snapshot_hash || row.snapshot_hash !== snapshotHash)
        )
            throw new WeeklyReviewConflict("candidate_admission_invalid");
        await authority(query, actor, dependenciesOf(row), "dispatch");
        if (kind === "generation" && expectedActiveId !== undefined) {
            const active = await query(
                "SELECT run_id FROM pdr_ai_v2_vantage_weekly_review_active WHERE company_id=$1::bigint AND owner_id=$2 AND week_start=$3::date",
                [actor.companyId, actor.userId, row.week_start]
            );
            if ((active[0]?.run_id ?? null) !== expectedActiveId)
                throw new WeeklyReviewConflict("active_review_changed");
        }
    };
    /** Fail an overdue reservation. Attempts that never settled are metered at an
     * estimate, so a run whose process died still counts its spend. False if not overdue. */
    const expireOverdueRun = async (
        query: WeeklyReviewQuery,
        actor: WeeklyReviewActor,
        id: string
    ): Promise<boolean> => {
        const changed = await query(
            `UPDATE pdr_ai_v2_vantage_weekly_review_runs r SET status='failed',failure_code='dispatch_uncertain_expired',failure_record=$3::jsonb,ciphertext=NULL,key_version=NULL
             WHERE r.id=$1::uuid AND r.company_id=$2::bigint AND r.owner_id=$4 AND ${overdueReservation("r")}
             RETURNING id`,
            [
                id,
                actor.companyId,
                JSON.stringify(weeklyReviewFailureRecord("dispatch_uncertain_expired")),
                actor.userId,
            ]
        );
        if (!changed.length) return false;
        // The attempts stay unsettled (a late settlement still journals its outcome and the
        // spend stays unresolved in accounting); the mark keeps that settlement from
        // metering a second time.
        const unsettled = await query(
            "UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts SET estimate_metered_at=clock_timestamp() WHERE run_id=$1::uuid AND company_id=$2::bigint AND owner_id=$3 AND settled_at IS NULL AND estimate_metered_at IS NULL RETURNING id,message_bytes,reserved_maximum_usd",
            [id, actor.companyId, actor.userId]
        );
        for (const attempt of unsettled) {
            const inputTokens = estimatedInputTokens(attempt.message_bytes);
            const maximumUsd =
                attempt.reserved_maximum_usd == null ? null : Number(attempt.reserved_maximum_usd);
            // The model is not journaled, so the estimate is the request size, with the
            // reserved maximum as its stated cost where the attempt was priced.
            if (query.recordAiUsage && (inputTokens > 0 || (maximumUsd ?? 0) > 0))
                await query.recordAiUsage(BigInt(actor.companyId), actor.userId, {
                    owner: "deployment",
                    route: "weekly-review-unsettled-estimate",
                    modelId: "",
                    inputTokens: Math.max(inputTokens, 1),
                    outputTokens: 0,
                    ...(maximumUsd !== null ? { costUsd: maximumUsd } : {}),
                });
        }
        const accounting = await attemptAccounting(query, actor, id);
        const failure = weeklyReviewFailureRecord("dispatch_uncertain_expired", {
            counts: {
                providerAttempts: safeReviewCount(accounting.totals?.attempts),
                providerFailures: safeReviewCount(accounting.totals?.failures),
            },
            provider: accounting.provider,
            modelAttempts: accounting.modelAttempts,
            citationRepair: accounting.citationRepairReserved ? "attempted" : undefined,
            formatRepair: accounting.formatRepairReserved ? "attempted" : undefined,
            schemaIssues: accounting.schemaIssues,
            compactionRepair: accounting.compactionRepair,
            generationShape: accounting.generationShape,
            deterministicFit: accounting.deterministicFit,
            recovery: accounting.recovery,
            unresolvedSpend: accounting.unresolvedSpend,
        });
        await query(
            "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET failure_record=$2::jsonb WHERE id=$1::uuid AND status='failed'",
            [id, JSON.stringify(failure)]
        );
        await clearTerminalTrace(query, id);
        return true;
    };
    /** One live run per (company, owner, week). Call holding the week lock. Overdue
     * reservations are expired on the way; a live one is a conflict naming that run. */
    const claimWeek = async (query: WeeklyReviewQuery, actor: WeeklyReviewActor, week: string) => {
        const reserved = await query(
            `SELECT r.id::text AS id, (${overdueReservation("r")}) AS overdue
             FROM pdr_ai_v2_vantage_weekly_review_runs r
             WHERE r.company_id=$1::bigint AND r.owner_id=$2 AND r.week_start=$3::date AND r.status='reserved'
             ORDER BY r.created_at,r.id`,
            [actor.companyId, actor.userId, week]
        );
        for (const run of reserved) {
            const id = String(run.id);
            if (run.overdue === true && (await expireOverdueRun(query, actor, id))) continue;
            throw new WeeklyReviewConflict("review_in_progress", 409, id);
        }
    };
    return {
        findByKey(actor: WeeklyReviewActor, week: string, key: string) {
            return transact(async query => {
                const [row] = await query(
                    "SELECT id,week_start,status FROM pdr_ai_v2_vantage_weekly_review_runs WHERE company_id=$1::bigint AND owner_id=$2 AND idempotency_key=$3",
                    [actor.companyId, actor.userId, key]
                );
                if (!row) return null;
                if (scalarText(row.week_start).slice(0, 10) !== week)
                    throw new WeeklyReviewConflict("idempotency_conflict");
                return { id: String(row.id), status: String(row.status) };
            }, "READ ONLY");
        },
        reserveTopic(actor: WeeklyReviewActor, key: string, id: string, manifest: TopicManifest) {
            return reservationTransaction(actor, key, async query => {
                await lockWeek(query, actor, manifest.week);
                const [prior] = await query(
                    "SELECT id,week_start,status FROM pdr_ai_v2_vantage_weekly_review_runs WHERE company_id=$1::bigint AND owner_id=$2 AND idempotency_key=$3",
                    [actor.companyId, actor.userId, key]
                );
                if (prior) {
                    if (scalarText(prior.week_start).slice(0, 10) !== manifest.week)
                        throw new WeeklyReviewConflict("idempotency_conflict");
                    return { id: String(prior.id), status: String(prior.status), created: false };
                }
                // A second key for the same week (another tab, or Generate pressed again after
                // the stream dropped) must not pay for a second exploration, generation and Judge.
                await claimWeek(query, actor, manifest.week);
                const active = await activePointer(query, actor, manifest.week);
                if (active.runId !== manifest.expectedActiveId)
                    throw new WeeklyReviewConflict("active_review_changed");
                await query(
                    `
                    INSERT INTO pdr_ai_v2_vantage_weekly_review_runs
                        (id,company_id,owner_id,week_start,idempotency_key,input_hash,status,dependencies,
                         retrieval_mode,pinned_cutoff,pinned_as_of,authority_epoch,expected_active_version)
                    VALUES ($1::uuid,$2::bigint,$3,$4::date,$5,$6,'reserved',$7::jsonb,
                            'topic_first',$8::timestamptz,$9::timestamptz,$10,$11::bigint)
                `,
                    [
                        id,
                        actor.companyId,
                        actor.userId,
                        manifest.week,
                        key,
                        topicInputHash(manifest),
                        JSON.stringify(manifest.fixedDependencies),
                        manifest.cutoff,
                        manifest.asOf,
                        manifest.epoch,
                        active.version,
                    ]
                );
                await query(
                    `
                    INSERT INTO pdr_ai_v2_vantage_weekly_review_run_manifests
                        (run_id,company_id,owner_id,manifest_hash,manifest)
                    VALUES ($1::uuid,$2::bigint,$3,$4,$5::jsonb)
                `,
                    [
                        id,
                        actor.companyId,
                        actor.userId,
                        topicManifestHash(manifest),
                        JSON.stringify(manifest),
                    ]
                );
                return { id, status: "reserved", created: true };
            });
        },
        beginDigestPreparation(actor: WeeklyReviewActor, id: string, deadlineAt?: number) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (
                    row.status !== "reserved" ||
                    row.retrieval_mode !== "topic_first" ||
                    row.exploration_dispatched
                )
                    throw new WeeklyReviewConflict("review_not_reserved");
                await topicAuthority(query, actor, id, row);
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET last_dispatch_at=clock_timestamp() WHERE id=$1::uuid",
                    [id]
                );
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_run_manifests SET trace=COALESCE(trace,'{}'::jsonb)||jsonb_build_object('stages',COALESCE(trace->'stages','{}'::jsonb)||$2::jsonb) WHERE run_id=$1::uuid",
                    [
                        id,
                        JSON.stringify({
                            digestStartedAt: new Date().toISOString(),
                            ...(deadlineAt === undefined
                                ? {}
                                : { digestDeadlineAt: new Date(deadlineAt).toISOString() }),
                        }),
                    ]
                );
            });
        },
        recordDigestPreparation(
            actor: WeeklyReviewActor,
            id: string,
            values: {
                digestIds?: string[];
                timing: {
                    digestStartedAt?: string;
                    digestCompletedAt: string;
                    digestDurationMs: number;
                    digestOutcome: "ready" | "failed";
                };
            }
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (
                    row.status !== "reserved" ||
                    row.retrieval_mode !== "topic_first" ||
                    row.exploration_dispatched
                )
                    throw new WeeklyReviewConflict("review_not_reserved");
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_run_manifests SET digest_ids=COALESCE($2::jsonb,digest_ids),trace=COALESCE(trace,'{}'::jsonb)||jsonb_build_object('stages',COALESCE(trace->'stages','{}'::jsonb)||$3::jsonb) WHERE run_id=$1::uuid",
                    [
                        id,
                        values.digestIds ? JSON.stringify(values.digestIds) : null,
                        JSON.stringify(values.timing),
                    ]
                );
            });
        },
        claimExploration(actor: WeeklyReviewActor, id: string) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (
                    row.status !== "reserved" ||
                    row.retrieval_mode !== "topic_first" ||
                    row.exploration_dispatched
                )
                    throw new WeeklyReviewConflict("dispatch_already_reserved_or_invalid_order");
                const { manifest } = await topicAuthority(query, actor, id, row);
                const [active] = await query(
                    "SELECT run_id FROM pdr_ai_v2_vantage_weekly_review_active WHERE company_id=$1::bigint AND owner_id=$2 AND week_start=$3::date",
                    [actor.companyId, actor.userId, manifest.week]
                );
                if ((active?.run_id ?? null) !== manifest.expectedActiveId)
                    throw new WeeklyReviewConflict("active_review_changed");
                const [claimed] = await query(
                    `
                    UPDATE pdr_ai_v2_vantage_weekly_review_runs
                    SET exploration_dispatched=true, exploration_deadline_at=clock_timestamp()+($2::int*interval '1 millisecond'),
                        last_dispatch_at=clock_timestamp()
                    WHERE id=$1::uuid RETURNING exploration_deadline_at
                `,
                    [id, TOPIC_FIRST_LIMITS.explorationMs]
                );
                return Date.parse(scalarText(claimed?.exploration_deadline_at));
            });
        },
        freezeTopic(
            actor: WeeklyReviewActor,
            id: string,
            build: (query: WeeklyReviewQuery) => Promise<TopicFreeze>
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (
                    row.status !== "reserved" ||
                    row.retrieval_mode !== "topic_first" ||
                    !row.exploration_dispatched ||
                    row.snapshot_hash ||
                    row.generation_dispatched
                )
                    throw new WeeklyReviewConflict("dispatch_already_reserved_or_invalid_order");
                if (Date.now() >= Date.parse(scalarText(row.exploration_deadline_at)))
                    throw new WeeklyReviewConflict("topic_exploration_failed:timeout");
                const { manifest } = await topicAuthority(query, actor, id, row);
                await authority(query, actor, manifest.fixedDependencies, "dispatch");
                const frozen = await build(query);
                const snapshotHash = fingerprint(frozen.input);
                const updated = await query(
                    `
                    UPDATE pdr_ai_v2_vantage_weekly_review_runs
                    SET dependencies=$2::jsonb, snapshot_hash=$3, last_dispatch_at=clock_timestamp()
                    WHERE id=$1::uuid AND clock_timestamp() < exploration_deadline_at RETURNING id
                `,
                    [id, JSON.stringify(frozen.dependencies), snapshotHash]
                );
                if (!updated.length)
                    throw new WeeklyReviewConflict("topic_exploration_failed:timeout");
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_run_manifests SET snapshot_commitment=$2::jsonb WHERE run_id=$1::uuid",
                    [
                        id,
                        JSON.stringify({
                            snapshotHash,
                            dependencyHash: fingerprint(frozen.dependencies),
                            ...(frozen.summary.degradation
                                ? { degradation: frozen.summary.degradation }
                                : {}),
                        }),
                    ]
                );
                return frozen;
            });
        },
        recordJudgeDeployment(
            actor: WeeklyReviewActor,
            id: string,
            deployment: WeeklyReviewJudgeDeployment
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (
                    row.status !== "reserved" ||
                    row.retrieval_mode !== "topic_first" ||
                    !row.snapshot_hash ||
                    row.generation_dispatched
                )
                    throw new WeeklyReviewConflict("dispatch_already_reserved_or_invalid_order");
                await authority(query, actor, dependenciesOf(row), "dispatch");
                const diagnostics = readJudgeDeploymentDiagnostics(deployment);
                if (!diagnostics) throw new WeeklyReviewConflict("review_model_unavailable");
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_run_manifests SET snapshot_commitment=COALESCE(snapshot_commitment,'{}'::jsonb)||jsonb_build_object('judgeDeployment',$2::jsonb) WHERE run_id=$1::uuid",
                    [id, JSON.stringify(diagnostics)]
                );
            });
        },
        recordExploration(
            actor: WeeklyReviewActor,
            id: string,
            values: {
                trace?: unknown;
                digestIds?: string[];
                timing?: { explorationStartedAt?: string; explorationCompletedAt?: string };
            }
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (row.status !== "reserved" || !row.exploration_dispatched || row.snapshot_hash)
                    throw new WeeklyReviewConflict("review_not_reserved");
                const trace =
                    values.trace === undefined
                        ? null
                        : JSON.stringify(minimizeExplorationTrace(values.trace));
                if (trace !== null && Buffer.byteLength(trace) > 510000)
                    throw new WeeklyReviewConflict("topic_exploration_failed:trace_limit");
                await query(
                    `
                    UPDATE pdr_ai_v2_vantage_weekly_review_run_manifests
                    SET trace=COALESCE(trace,'{}'::jsonb)||COALESCE($2::jsonb,'{}'::jsonb)||
                        jsonb_build_object('stages',COALESCE(trace->'stages','{}'::jsonb)||COALESCE($4::jsonb,'{}'::jsonb)),
                        digest_ids=COALESCE($3::jsonb,digest_ids)
                    WHERE run_id=$1::uuid
                `,
                    [
                        id,
                        trace,
                        values.digestIds ? JSON.stringify(values.digestIds) : null,
                        values.timing ? JSON.stringify(values.timing) : null,
                    ]
                );
            });
        },
        async topicCarryover(
            query: WeeklyReviewQuery,
            actor: WeeklyReviewActor,
            week: string
        ): Promise<TopicManifest["carryover"]> {
            const [row] = await query(
                `
                SELECT r.* FROM pdr_ai_v2_vantage_weekly_review_active a
                JOIN pdr_ai_v2_vantage_weekly_review_runs r ON r.id=a.run_id
                    AND r.company_id=a.company_id AND r.owner_id=a.owner_id
                WHERE a.company_id=$1::bigint AND a.owner_id=$2 AND a.week_start=$3::date-7 AND r.status='accepted'
            `,
                [actor.companyId, actor.userId, week]
            );
            if (!row) return "unavailable";
            try {
                await authority(query, actor, dependenciesOf(row), "read");
                const priorRunId = String(row.id);
                const stored = parseStoredReport(
                    decryptSecret(
                        String(row.ciphertext),
                        "vantage-report:" + actor.companyId + ":" + actor.userId + ":" + priorRunId
                    )
                );
                if (
                    stored.companyId !== actor.companyId ||
                    stored.ownerId !== actor.userId ||
                    stored.id !== priorRunId
                )
                    return "unavailable";
                const decisions = await query(
                    "SELECT ciphertext FROM pdr_ai_v2_vantage_weekly_review_decisions WHERE company_id=$1::bigint AND run_id=$2::uuid AND actor_id=$3",
                    [actor.companyId, priorRunId, actor.userId]
                );
                const decided = new Set(
                    decisions.map(
                        item => parseStoredDecision(decryptSecret(String(item.ciphertext))).topicId
                    )
                );
                const parsed = WeeklyReviewV21SchemaForCarryover.safeParse(stored.report);
                if (!parsed.success) return "unavailable";
                const refs = new Set(
                    parsed.data.topics
                        .filter(topic => !decided.has(topic.id))
                        .flatMap(topic => [
                            ...topic.facts,
                            ...topic.conflicts,
                            ...(topic.recommendation ? [topic.recommendation] : []),
                        ])
                        .flatMap(fact => fact.refs)
                );
                const ids = dependenciesOf(row)
                    .filter(
                        dep =>
                            refs.has("doc:" + dep.id + "@" + dep.version) ||
                            dep.scope?.dependency.units.some(unit => refs.has(unit.ref))
                    )
                    .map(dep => dep.id);
                return {
                    priorRunId,
                    reviewVersion: Number(row.review_version),
                    seedIds: [...new Set(ids)],
                };
            } catch (error) {
                if (
                    error instanceof WeeklyReviewConflict &&
                    error.code === "retrieval_acquisition_timeout"
                )
                    throw error;
                return "unavailable";
            }
        },
        expireUncertain(actor: WeeklyReviewActor, id: string) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                await authority(query, actor, [], "recovery");
                if (row.status !== "reserved")
                    return { id, status: String(row.status), expired: false };
                if (!(await expireOverdueRun(query, actor, id)))
                    throw new WeeklyReviewConflict("review_reservation_not_expired");
                return { id, status: "failed", expired: true };
            });
        },
        /** The worker's sweep: expire every overdue reservation, whoever owns it. A web
         * process that died mid-run never comes back to fail its own reservation. */
        async expireOverdueReservations(limit = 200) {
            const due = await transact(
                query =>
                    query(
                        `SELECT r.id::text AS id, r.company_id::text AS company_id, r.owner_id
                         FROM pdr_ai_v2_vantage_weekly_review_runs r
                         WHERE ${overdueReservation("r")}
                         ORDER BY coalesce(r.last_dispatch_at,r.created_at),r.id LIMIT $1`,
                        [limit]
                    ),
                "READ ONLY"
            );
            let expired = 0;
            for (const run of due) {
                const actor = { companyId: String(run.company_id), userId: String(run.owner_id) };
                try {
                    const done = await runTransaction(actor, String(run.id), async query => {
                        await rowFor(query, actor, String(run.id), true);
                        return expireOverdueRun(query, actor, String(run.id));
                    });
                    if (done) expired++;
                } catch (error) {
                    // One run's lock contention must not stop the sweep; the next tick retries it.
                    if (!(error instanceof WeeklyReviewConflict)) throw error;
                }
            }
            return { due: due.length, expired };
        },
        /** The live (not overdue) reservation for a week, if any. */
        liveRun(actor: WeeklyReviewActor, week: string) {
            return transact(async query => {
                const [row] = await query(
                    `SELECT r.id::text AS id FROM pdr_ai_v2_vantage_weekly_review_runs r
                     WHERE r.company_id=$1::bigint AND r.owner_id=$2 AND r.week_start=$3::date
                       AND r.status='reserved' AND NOT (${overdueReservation("r")})
                     ORDER BY r.created_at,r.id LIMIT 1`,
                    [actor.companyId, actor.userId, week]
                );
                return row ? String(row.id) : null;
            }, "READ ONLY");
        },
        /** Content-free state for a caller waiting on a run another request is driving.
         * An overdue reservation is expired here, so a waiter never outlives a dead run. */
        async runState(actor: WeeklyReviewActor, id: string) {
            const read = () =>
                transact(async query => {
                    const row = requireRow(
                        await query(
                            `SELECT r.status,r.failure_code,r.failure_record,(${overdueReservation("r")}) AS overdue
                             FROM pdr_ai_v2_vantage_weekly_review_runs r
                             WHERE r.id=$1::uuid AND r.company_id=$2::bigint AND r.owner_id=$3`,
                            [id, actor.companyId, actor.userId]
                        )
                    );
                    return row;
                }, "READ ONLY");
            let row = await read();
            if (row.status === "reserved" && row.overdue === true) {
                await runTransaction(actor, id, async query => {
                    await rowFor(query, actor, id, true);
                    await expireOverdueRun(query, actor, id);
                });
                row = await read();
            }
            return {
                status: String(row.status),
                failure: failureOf(row),
            };
        },
        restore(
            actor: WeeklyReviewActor,
            id: string,
            input: { expectedActiveId: string | null; key: string }
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (row.status !== "accepted")
                    throw new WeeklyReviewConflict("review_not_accepted");
                await authority(query, actor, dependenciesOf(row), "decision");
                const digest = hash({ id, expectedActiveId: input.expectedActiveId });
                await lockWeek(query, actor, row.week_start);
                const replay = await query(
                    "SELECT id,payload_hash,run_id FROM pdr_ai_v2_vantage_weekly_review_activation_events WHERE company_id=$1::bigint AND owner_id=$2 AND idempotency_key=$3",
                    [actor.companyId, actor.userId, input.key]
                );
                if (replay[0]) {
                    if (replay[0].payload_hash !== digest)
                        throw new WeeklyReviewConflict("idempotency_conflict");
                    return { id: String(replay[0].id), runId: id, replayed: true };
                }
                const current = await query(
                    "SELECT run_id FROM pdr_ai_v2_vantage_weekly_review_active WHERE company_id=$1::bigint AND owner_id=$2 AND week_start=$3::date",
                    [actor.companyId, actor.userId, row.week_start]
                );
                if ((current[0]?.run_id ?? null) !== input.expectedActiveId)
                    throw new WeeklyReviewConflict("active_review_changed");
                const eventId = randomUUID();
                await query(
                    "INSERT INTO pdr_ai_v2_vantage_weekly_review_activation_events(id,company_id,owner_id,week_start,actor_id,idempotency_key,payload_hash,kind,previous_run_id,run_id) VALUES($1::uuid,$2::bigint,$3,$4::date,$5,$6,$7,'restored',$8::uuid,$9::uuid)",
                    [
                        eventId,
                        actor.companyId,
                        actor.userId,
                        row.week_start,
                        actor.userId,
                        input.key,
                        digest,
                        input.expectedActiveId,
                        id,
                    ]
                );
                await query(SET_ACTIVE, [actor.companyId, actor.userId, row.week_start, id]);
                return { id: eventId, runId: id, replayed: false };
            });
        },
        active(actor: WeeklyReviewActor, week: string) {
            return transact(async query => {
                const rows = await query(
                    "SELECT run_id FROM pdr_ai_v2_vantage_weekly_review_active WHERE company_id=$1::bigint AND owner_id=$2 AND week_start=$3::date",
                    [actor.companyId, actor.userId, week]
                );
                return rows[0]?.run_id ? scalarText(rows[0].run_id) : null;
            });
        },
        reserve(
            actor: WeeklyReviewActor,
            week: string,
            key: string,
            inputHash: string,
            dependencies: FrozenDependency[],
            candidateId?: string
        ) {
            return reservationTransaction(actor, key, async query => {
                await authority(query, actor, dependencies, "prepare");
                await lockWeek(query, actor, week);
                const [prior] = await query(
                    "SELECT 1 FROM pdr_ai_v2_vantage_weekly_review_runs WHERE company_id=$1::bigint AND owner_id=$2 AND idempotency_key=$3",
                    [actor.companyId, actor.userId, key]
                );
                if (!prior) await claimWeek(query, actor, week);
                const rows = await query(
                    "INSERT INTO pdr_ai_v2_vantage_weekly_review_runs(id,company_id,owner_id,week_start,idempotency_key,input_hash,status,dependencies) VALUES($1::uuid,$2::bigint,$3,$4::date,$5,$6,'reserved',$7::jsonb) ON CONFLICT(company_id,owner_id,idempotency_key) DO NOTHING RETURNING *",
                    [
                        candidateId ?? randomUUID(),
                        actor.companyId,
                        actor.userId,
                        week,
                        key,
                        inputHash,
                        JSON.stringify(dependencies),
                    ]
                );
                const row =
                    rows[0] ??
                    requireRow(
                        await query(
                            "SELECT * FROM pdr_ai_v2_vantage_weekly_review_runs WHERE company_id=$1::bigint AND owner_id=$2 AND idempotency_key=$3",
                            [actor.companyId, actor.userId, key]
                        )
                    );
                if (
                    row.input_hash !== inputHash ||
                    (row.week_start instanceof Date
                        ? row.week_start.toISOString().slice(0, 10)
                        : scalarText(row.week_start).slice(0, 10)) !== week
                )
                    throw new WeeklyReviewConflict("idempotency_conflict");
                return { id: String(row.id), status: String(row.status), created: !!rows[0] };
            });
        },
        /** The dispatch linearization point: authority checked and reservation locked.
         * Never hold this transaction through an external HTTP request. */
        authorizeDispatch(
            actor: WeeklyReviewActor,
            id: string,
            kind: "generation" | "judge" = "generation",
            expectedActiveId?: string | null,
            snapshotHash?: string
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (row.status !== "reserved")
                    throw new WeeklyReviewConflict("review_not_reserved");
                if (
                    row.retrieval_mode === "topic_first" &&
                    (!row.snapshot_hash || row.snapshot_hash !== snapshotHash)
                )
                    throw new WeeklyReviewConflict("candidate_admission_invalid");
                await authority(query, actor, dependenciesOf(row), "dispatch");
                if (row[kind + "_dispatched"] || (kind === "judge" && !row.generation_dispatched))
                    throw new WeeklyReviewConflict("dispatch_already_reserved_or_invalid_order");
                // Compare the week-owned pointer, without reading the old report's
                // frozen sources. A revoked old report must remain replaceable.
                // Final activation still performs CAS for races after this check.
                if (kind === "generation" && expectedActiveId !== undefined) {
                    const active = await query(
                        "SELECT run_id FROM pdr_ai_v2_vantage_weekly_review_active WHERE company_id=$1::bigint AND owner_id=$2 AND week_start=$3::date",
                        [actor.companyId, actor.userId, row.week_start]
                    );
                    if ((active[0]?.run_id ?? null) !== expectedActiveId)
                        throw new WeeklyReviewConflict("active_review_changed");
                }
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET " +
                        kind +
                        "_dispatched=true WHERE id=$1::uuid",
                    [id]
                );
                if (row.retrieval_mode === "topic_first")
                    await query(
                        "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET last_dispatch_at=clock_timestamp() WHERE id=$1::uuid",
                        [id]
                    );
            });
        },
        revalidateDispatch(
            actor: WeeklyReviewActor,
            id: string,
            kind: "generation" | "judge",
            expectedActiveId?: string | null,
            snapshotHash?: string,
            recoveryStep?: RecoveryStep
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                const recovery =
                    recoveryStep === undefined ? undefined : parseRecoveryStep(recoveryStep);
                if (
                    recovery &&
                    (recovery.stage === "judge" ? kind !== "judge" : kind !== "generation")
                )
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                await checkedRetryDispatch(
                    query,
                    actor,
                    id,
                    row,
                    kind,
                    expectedActiveId,
                    snapshotHash,
                    Boolean(recovery)
                );
                if (recovery) await assertRecoveryOrder(query, actor, id, recovery, row);
            });
        },
        beginProviderAttempt(
            actor: WeeklyReviewActor,
            id: string,
            input: WeeklyReviewProviderAttemptInput
        ): Promise<string> {
            const attemptId = randomUUID();
            return runTransaction(actor, id, async query => {
                if (
                    !(PROVIDER_ATTEMPT_STAGES as readonly string[]).includes(input.stage) ||
                    !Number.isSafeInteger(input.attempt) ||
                    input.attempt < 1 ||
                    input.attempt > 2147483647 ||
                    (input.messageBytes !== null &&
                        (safeReviewCount(input.messageBytes) === null ||
                            input.messageBytes > 2147483647))
                )
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                const deadline =
                    typeof input.deadlineAt === "string"
                        ? Date.parse(input.deadlineAt)
                        : input.deadlineAt;
                if (
                    deadline !== undefined &&
                    (!Number.isFinite(deadline) || Date.now() >= deadline)
                )
                    throw new WeeklyReviewConflict("provider_attempt_timeout", 503);
                const row = await rowFor(query, actor, id, true);
                if (row.status !== "reserved")
                    throw new WeeklyReviewConflict("review_not_reserved");
                const recovery =
                    input.recoveryStep === undefined
                        ? undefined
                        : parseRecoveryStep(input.recoveryStep);
                if (
                    recovery &&
                    (recovery.stage !== input.stage ||
                        input.attempt !== recoveryOrdinal(recovery) ||
                        row.retrieval_mode !== "topic_first")
                )
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                const isRepair =
                    input.stage === "citation_repair" || input.stage === "format_repair";
                if (input.stage === "generation" || input.stage === "judge" || isRepair) {
                    await checkedRetryDispatch(
                        query,
                        actor,
                        id,
                        row,
                        input.stage === "judge" ? "judge" : "generation",
                        input.expectedActiveId,
                        input.snapshotHash,
                        Boolean(recovery)
                    );
                    if (recovery) {
                        await assertRecoveryOrder(query, actor, id, recovery, row);
                    } else if (isRepair) {
                        if (
                            row.retrieval_mode !== "topic_first" ||
                            input.attempt !== 1 ||
                            input.expectedActiveId === undefined
                        )
                            throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                        const [attempts] = await query(
                            `SELECT bool_or(stage='generation' AND settled_at IS NOT NULL AND outcome->>'statusClass'='success') AS generation_settled,
                                    bool_or(stage='generation' AND settled_at IS NOT NULL AND outcome->>'statusClass'='success'
                                        AND outcome->'compactionRepair'->>'outcome'='attempted'
                                        AND jsonb_array_length(outcome->'compactionRepair'->'classes')>0) AS compaction_ready,
                                    bool_or(stage IN ('citation_repair','format_repair')) AS repair_reserved
                               FROM pdr_ai_v2_vantage_weekly_review_provider_attempts
                              WHERE company_id=$1::bigint AND owner_id=$2 AND run_id=$3::uuid`,
                            [actor.companyId, actor.userId, id]
                        );
                        if (
                            attempts?.generation_settled !== true ||
                            (input.stage === "format_repair" &&
                                attempts.compaction_ready !== true) ||
                            attempts.repair_reserved
                        )
                            throw new WeeklyReviewConflict(
                                "dispatch_already_reserved_or_invalid_order"
                            );
                    }
                } else {
                    if (
                        row.retrieval_mode !== "topic_first" ||
                        row.snapshot_hash ||
                        row.generation_dispatched ||
                        (input.stage === "digest"
                            ? row.exploration_dispatched
                            : !row.exploration_dispatched)
                    )
                        throw new WeeklyReviewConflict(
                            "dispatch_already_reserved_or_invalid_order"
                        );
                    if (
                        input.stage === "exploration" &&
                        Date.now() >= Date.parse(scalarText(row.exploration_deadline_at))
                    )
                        throw new WeeklyReviewConflict("topic_exploration_failed:timeout");
                    const { manifest } = await topicAuthority(query, actor, id, row);
                    await authority(query, actor, manifest.fixedDependencies, "dispatch");
                }
                if (deadline !== undefined && Date.now() >= deadline)
                    throw new WeeklyReviewConflict("provider_attempt_timeout", 503);
                await query(
                    "INSERT INTO pdr_ai_v2_vantage_weekly_review_provider_attempts(id,run_id,company_id,owner_id,stage,attempt_ordinal,message_bytes,recovery_slot,recovery_step,reserved_maximum_usd) VALUES($1::uuid,$2::uuid,$3::bigint,$4,$5,$6,$7,$8,$9::jsonb,$10::numeric)",
                    [
                        attemptId,
                        id,
                        actor.companyId,
                        actor.userId,
                        input.stage,
                        input.attempt,
                        input.messageBytes,
                        recovery ? recoverySlot(recovery) : null,
                        recovery ? JSON.stringify(recovery) : null,
                        typeof input.reservedMaximumUsd === "number" &&
                        Number.isFinite(input.reservedMaximumUsd) &&
                        input.reservedMaximumUsd >= 0
                            ? Math.ceil(input.reservedMaximumUsd * 100_000_000) / 100_000_000
                            : null,
                    ]
                );
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET last_dispatch_at=clock_timestamp() WHERE id=$1::uuid",
                    [id]
                );
                return attemptId;
            });
        },
        /** Record parser diagnostics on the same physical Generation attempt. */
        recordGenerationSchemaIssues(
            actor: WeeklyReviewActor,
            id: string,
            attemptId: string,
            issues: unknown
        ): Promise<void> {
            const safe = sanitizeVantageWeeklyReviewSchemaIssues(issues);
            if (!safe.length) throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                await assertGenerationAnnotation(query, actor, id, row, attemptId);
                const recorded = await query(
                    `UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts
                        SET outcome=jsonb_set(outcome,'{schemaIssues}',$5::jsonb)
                      WHERE id=$1::uuid AND run_id=$2::uuid AND company_id=$3::bigint AND owner_id=$4
                        AND stage='generation' AND settled_at IS NOT NULL AND outcome->>'statusClass'='success'
                        AND (outcome->'schemaIssues' IS NULL OR outcome->'schemaIssues'=$5::jsonb)
                     RETURNING id`,
                    [attemptId, id, actor.companyId, actor.userId, JSON.stringify(safe)]
                );
                if (!recorded.length)
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            });
        },
        recordGenerationShape(
            actor: WeeklyReviewActor,
            id: string,
            attemptId: string,
            shape: unknown
        ): Promise<void> {
            const safe = sanitizeWeeklyReviewShape(shape);
            if (!safe) throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                await assertGenerationAnnotation(query, actor, id, row, attemptId);
                const recorded = await query(
                    `UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts
                        SET outcome=jsonb_set(outcome,'{generationShape}',$5::jsonb)
                      WHERE id=$1::uuid AND run_id=$2::uuid AND company_id=$3::bigint AND owner_id=$4
                        AND stage='generation' AND settled_at IS NOT NULL AND outcome->>'statusClass'='success'
                        AND (outcome->'generationShape' IS NULL OR outcome->'generationShape'=$5::jsonb)
                     RETURNING id`,
                    [attemptId, id, actor.companyId, actor.userId, JSON.stringify(safe)]
                );
                if (!recorded.length)
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            });
        },
        recordDeterministicFit(
            actor: WeeklyReviewActor,
            id: string,
            attemptId: string,
            record: unknown
        ): Promise<void> {
            const safe = sanitizeWeeklyReviewFitRecord(record);
            if (!safe) throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                await assertGenerationAnnotation(query, actor, id, row, attemptId);
                const recorded = await query(
                    `UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts
                        SET outcome=jsonb_set(outcome,'{deterministicFit}',$5::jsonb)
                      WHERE id=$1::uuid AND run_id=$2::uuid AND company_id=$3::bigint AND owner_id=$4
                        AND stage='generation' AND settled_at IS NOT NULL AND outcome->>'statusClass'='success'
                        AND (outcome->'deterministicFit' IS NULL OR outcome->'deterministicFit'=$5::jsonb)
                     RETURNING id`,
                    [attemptId, id, actor.companyId, actor.userId, JSON.stringify(safe)]
                );
                if (!recorded.length)
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            });
        },
        recordCompactionRepair(
            actor: WeeklyReviewActor,
            id: string,
            generationAttemptId: string,
            record: unknown
        ): Promise<void> {
            const safe = sanitizeWeeklyReviewCompactionRecord(record);
            if (!safe) throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                await assertGenerationAnnotation(query, actor, id, row, generationAttemptId);
                const encoded = JSON.stringify(safe);
                const recorded = await query(
                    `UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts
                        SET outcome=jsonb_set(outcome,'{compactionRepair}',$5::jsonb)
                      WHERE id=$1::uuid AND run_id=$2::uuid AND company_id=$3::bigint AND owner_id=$4
                        AND stage='generation' AND settled_at IS NOT NULL AND outcome->>'statusClass'='success'
                        AND (outcome->'compactionRepair' IS NULL OR outcome->'compactionRepair'=$5::jsonb OR
                            (outcome->'compactionRepair'->>'outcome'='attempted'
                                AND outcome->'compactionRepair'->'classes'=$5::jsonb->'classes'
                                AND outcome->'compactionRepair'->'before'=$5::jsonb->'before'))
                     RETURNING id`,
                    [generationAttemptId, id, actor.companyId, actor.userId, encoded]
                );
                if (!recorded.length)
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                // Settlement records physical usage first. Attach only the same sanitized
                // metadata to an already settled repair, preserving its provider receipt.
                await query(
                    `UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts
                        SET outcome=jsonb_set(outcome,'{compactionRepair}',$4::jsonb)
                      WHERE run_id=$1::uuid AND company_id=$2::bigint AND owner_id=$3
                        AND stage='format_repair' AND settled_at IS NOT NULL
                        AND recovery_slot IS NOT DISTINCT FROM (
                            SELECT recovery_slot FROM pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE id=$5::uuid)`,
                    [id, actor.companyId, actor.userId, encoded, generationAttemptId]
                );
            });
        },
        recordProviderRecoveryOutcome(
            actor: WeeklyReviewActor,
            id: string,
            attemptId: string,
            input: { step: RecoveryStep; codes: readonly string[] }
        ): Promise<void> {
            const step = parseRecoveryStep(input.step);
            const validCodes = new Set<string>(WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES);
            if (input.codes.length > 64 || input.codes.some(code => !validCodes.has(code)))
                throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            const safe = { step, codes: [...new Set(input.codes)] };
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (row.status !== "reserved" && row.status !== "failed")
                    throw new WeeklyReviewConflict("review_not_reserved");
                const changed = await query(
                    `UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts
                        SET outcome=jsonb_set(outcome,'{recovery}',$5::jsonb)
                      WHERE id=$1::uuid AND run_id=$2::uuid AND company_id=$3::bigint AND owner_id=$4
                        AND recovery_step=$6::jsonb AND settled_at IS NOT NULL
                        AND (outcome->'recovery' IS NULL OR outcome->'recovery'=$5::jsonb)
                     RETURNING id`,
                    [
                        attemptId,
                        id,
                        actor.companyId,
                        actor.userId,
                        JSON.stringify(safe),
                        JSON.stringify(step),
                    ]
                );
                if (!changed.length)
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            });
        },
        /** Append an attempt after the V2 caller checks its accepted brief and task fence. */
        async journalAcceptedAttempt(
            query: WeeklyReviewQuery,
            actor: WeeklyReviewActor,
            id: string,
            input: {
                stage: VantageV2ModelStage;
                attempt: number;
                messageBytes: number | null;
                reservedMaximumUsd?: number;
                taskExecution?: {
                    taskId: string;
                    claimToken: string;
                    attemptId: string;
                    turn: number;
                };
            }
        ): Promise<string> {
            if (!VANTAGE_V2_MODEL_STAGES.includes(input.stage))
                throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            const execution = input.taskExecution;
            if (
                (input.stage === "task_execution") !== (execution !== undefined) ||
                (execution &&
                    (!Number.isSafeInteger(input.attempt) ||
                        input.attempt < 1 ||
                        input.attempt > 3 ||
                        !z.string().uuid().safeParse(execution.taskId).success ||
                        !z.string().uuid().safeParse(execution.claimToken).success ||
                        !z.string().uuid().safeParse(execution.attemptId).success ||
                        !Number.isSafeInteger(execution.turn) ||
                        execution.turn < 1 ||
                        execution.turn > 6))
            )
                throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            const attemptId = randomUUID();
            await query(
                "INSERT INTO pdr_ai_v2_vantage_weekly_review_provider_attempts(id,run_id,company_id,owner_id,stage,attempt_ordinal,message_bytes,reserved_maximum_usd,task_id,task_claim_token,task_attempt_id,task_turn) VALUES($1::uuid,$2::uuid,$3::bigint,$4,$5,$6,$7,$8::numeric,$9::uuid,$10::uuid,$11::uuid,$12)",
                [
                    attemptId,
                    id,
                    actor.companyId,
                    actor.userId,
                    input.stage,
                    input.attempt,
                    input.messageBytes,
                    typeof input.reservedMaximumUsd === "number" &&
                    Number.isFinite(input.reservedMaximumUsd) &&
                    input.reservedMaximumUsd >= 0
                        ? Math.ceil(input.reservedMaximumUsd * 100_000_000) / 100_000_000
                        : null,
                    execution?.taskId ?? null,
                    execution?.claimToken ?? null,
                    execution?.attemptId ?? null,
                    execution?.turn ?? null,
                ]
            );
            return attemptId;
        },
        /** Settlement cannot send content or resurrect a run. A revoked actor may
         * settle an already-journaled attempt using only owner scope and safe metering. */
        completeProviderAttempt(
            actor: WeeklyReviewActor,
            id: string,
            attemptId: string,
            outcome: unknown,
            usageIdentity?: ChatProviderAttemptUsageIdentity
        ): Promise<void> {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                const attempt = requireRow(
                    await query(
                        "SELECT outcome,settled_at,reserved_maximum_usd,estimate_metered_at FROM pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE id=$1::uuid AND run_id=$2::uuid AND company_id=$3::bigint AND owner_id=$4 FOR UPDATE",
                        [attemptId, id, actor.companyId, actor.userId]
                    )
                );
                const safe = safeWeeklyReviewProviderOutcome(outcome);
                Reflect.deleteProperty(safe, "meteringIncomplete");
                Reflect.deleteProperty(safe, "unresolvedMaximumUsd");
                let { inputTokens, outputTokens } = safe.usage;
                const totalTokens = safe.usage.totalTokens;
                if (totalTokens !== null) {
                    if (
                        inputTokens === null &&
                        outputTokens !== null &&
                        totalTokens >= outputTokens
                    )
                        inputTokens = totalTokens - outputTokens;
                    if (outputTokens === null && inputTokens !== null && totalTokens >= inputTokens)
                        outputTokens = totalTokens - inputTokens;
                }
                const estimatedUsd =
                    usageIdentity?.pricing && inputTokens !== null && outputTokens !== null
                        ? priceUsage(
                              {
                                  inputTokens,
                                  outputTokens,
                                  ...(safe.usage.cachedInputTokens !== null
                                      ? { cachedInputTokens: safe.usage.cachedInputTokens }
                                      : {}),
                              },
                              usageIdentity.pricing
                          )
                        : null;
                const meteringIncomplete =
                    (inputTokens === null || outputTokens === null) &&
                    safe.dispatched !== false &&
                    safe.statusClass !== "connection_failed";
                if (attempt.settled_at != null) {
                    const previousReceipt = safeWeeklyReviewProviderOutcome(
                        storedJson(attempt.outcome)
                    );
                    const incomingReceipt = { ...safe };
                    Reflect.deleteProperty(previousReceipt, "estimatedUsd");
                    Reflect.deleteProperty(incomingReceipt, "estimatedUsd");
                    Reflect.deleteProperty(previousReceipt, "meteringIncomplete");
                    Reflect.deleteProperty(incomingReceipt, "meteringIncomplete");
                    Reflect.deleteProperty(previousReceipt, "unresolvedMaximumUsd");
                    Reflect.deleteProperty(incomingReceipt, "unresolvedMaximumUsd");
                    if (hash(previousReceipt) !== hash(incomingReceipt))
                        throw new WeeklyReviewConflict("provider_attempt_already_settled");
                    return;
                }
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts SET outcome=$2::jsonb,settled_at=clock_timestamp() WHERE id=$1::uuid AND settled_at IS NULL",
                    [
                        attemptId,
                        JSON.stringify({
                            ...safe,
                            estimatedUsd,
                            ...(meteringIncomplete
                                ? {
                                      meteringIncomplete: true,
                                      unresolvedMaximumUsd:
                                          attempt.reserved_maximum_usd == null
                                              ? null
                                              : Number(attempt.reserved_maximum_usd),
                                  }
                                : {}),
                        }),
                    ]
                );
                // Expiry already metered this attempt at an estimate.
                if (usageIdentity && attempt.estimate_metered_at == null)
                    await recordWeeklyReviewAttemptUsage(query, actor, safe.usage, usageIdentity);
                if (row.status === "failed") {
                    const previous = failureOf(row)!;
                    const accounting = await attemptAccounting(query, actor, id);
                    const failure = weeklyReviewFailureRecord(previous.code, {
                        ...previous,
                        provider: accounting.provider,
                        modelAttempts: accounting.modelAttempts,
                        unresolvedSpend: accounting.unresolvedSpend,
                        ...(previous.code === "dispatch_uncertain_expired"
                            ? { recovery: accounting.recovery }
                            : {}),
                        counts: {
                            ...previous.counts,
                            providerAttempts: safeReviewCount(accounting.totals?.attempts),
                            providerFailures: safeReviewCount(accounting.totals?.failures),
                        },
                    });
                    await query(
                        "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET failure_record=$2::jsonb WHERE id=$1::uuid AND status='failed'",
                        [id, JSON.stringify(failure)]
                    );
                }
            });
        },
        fail(
            actor: WeeklyReviewActor,
            id: string,
            code: string,
            diagnostic?: WeeklyReviewFailureInput
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (row.status !== "reserved") return;
                const accounting = await attemptAccounting(query, actor, id);
                const failure = weeklyReviewFailureRecord(code, {
                    ...diagnostic,
                    stage: diagnostic?.stage ?? accounting.stage,
                    provider: accounting.provider,
                    modelAttempts: accounting.modelAttempts,
                    unresolvedSpend: accounting.unresolvedSpend,
                    citationRepair: accounting.citationRepairReserved
                        ? (diagnostic?.citationRepair ?? "attempted")
                        : undefined,
                    formatRepair: accounting.formatRepairReserved
                        ? (diagnostic?.formatRepair ?? "attempted")
                        : undefined,
                    schemaIssues: accounting.schemaIssues.length
                        ? accounting.schemaIssues
                        : diagnostic?.schemaIssues,
                    compactionRepair: accounting.compactionRepair ?? diagnostic?.compactionRepair,
                    generationShape: accounting.generationShape ?? diagnostic?.generationShape,
                    deterministicFit: accounting.deterministicFit ?? diagnostic?.deterministicFit,
                    counts: {
                        ...diagnostic?.counts,
                        messageBytes: diagnostic?.counts?.messageBytes ?? accounting.messageBytes,
                        providerAttempts: safeReviewCount(accounting.totals?.attempts),
                        providerFailures: safeReviewCount(accounting.totals?.failures),
                    },
                });
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET status='failed',failure_code=$4,failure_record=$5::jsonb,ciphertext=NULL,key_version=NULL WHERE id=$1::uuid AND company_id=$2::bigint AND owner_id=$3 AND status='reserved'",
                    [id, actor.companyId, actor.userId, failure.code, JSON.stringify(failure)]
                );
                await clearTerminalTrace(query, id);
                return failure;
            });
        },
        accept(
            actor: WeeklyReviewActor,
            id: string,
            input: {
                report: unknown;
                evidence: unknown;
                expectedActiveId: string | null;
                deadlineAt?: number;
            }
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                const deadlineAt =
                    input.deadlineAt === undefined && row.retrieval_mode !== "topic_first"
                        ? undefined
                        : Math.min(input.deadlineAt ?? Infinity, reviewRunDeadline(row));
                if (row.status !== "reserved")
                    throw new WeeklyReviewConflict("review_not_reserved");
                if (
                    deadlineAt !== undefined &&
                    (!Number.isFinite(deadlineAt) || Date.now() >= deadlineAt)
                )
                    throw new WeeklyReviewConflict("review_deadline_exceeded", 503);
                await authority(query, actor, dependenciesOf(row), "activation");
                await lockWeek(query, actor, row.week_start);
                // Compare the pointer's version as well as its value: a restore to another
                // report and back leaves the same run id but is still a change since reservation.
                const active = await activePointer(query, actor, row.week_start);
                if (
                    active.runId !== input.expectedActiveId ||
                    (row.expected_active_version != null &&
                        scalarText(row.expected_active_version) !== active.version)
                )
                    throw new WeeklyReviewConflict("active_review_changed");
                if (!row.generation_dispatched || !row.judge_dispatched)
                    throw new WeeklyReviewConflict("unjudged_candidate");
                const evidence = input.evidence as {
                    schemaVersion?: string;
                    candidateId?: string;
                    reportHash?: string;
                    inputHash?: string;
                    evaluationHash?: string;
                    evaluationInputBytes?: number;
                    judgeInputBytes?: number;
                    generationModel?: string;
                    judgeModel?: string;
                    judgeIndependent?: boolean;
                    inputSnapshot?: WeeklyReviewInput;
                    selectionDiagnostics?: Record<string, unknown>;
                    scopedEvidence?: WeeklyReviewInput["scopedEvidence"];
                    sourceRegistry?: unknown;
                    freezeHash?: string;
                    budget?: ReturnType<typeof calculateWeeklyReviewBudget>;
                    recovery?: { accepted?: unknown };
                    evaluation?: {
                        status?: string;
                        verdict?: string;
                        error?: unknown;
                        integrityIssues?: { severity?: string }[];
                        scopedEvidence?: WeeklyReviewInput["scopedEvidence"];
                        version?: string;
                        rubricVersion?: string;
                        scenarioId?: string;
                        scenarioVersion?: string;
                        scenarioFingerprint?: string;
                        inputFingerprint?: string;
                        candidateId?: string;
                        pipelineVersion?: string;
                        contextCompleteness?: string;
                    };
                } | null;
                if (
                    !evidence ||
                    ![
                        "vantage-admission/v1",
                        "vantage-admission/v2",
                        "vantage-admission/v3",
                    ].includes(evidence.schemaVersion ?? "") ||
                    evidence.candidateId !== id ||
                    evidence.reportHash !== hash(input.report) ||
                    !/^[a-f0-9]{64}$/.test(evidence.inputHash ?? "") ||
                    !/^[a-f0-9]{64}$/.test(evidence.evaluationHash ?? "") ||
                    evidence.evaluation?.status !== "assessed" ||
                    evidence.evaluation.verdict !== "pass" ||
                    evidence.evaluation.error ||
                    !Array.isArray(evidence.evaluation.integrityIssues) ||
                    evidence.evaluation.integrityIssues.some(issue => issue.severity === "error")
                )
                    throw new WeeklyReviewConflict("candidate_admission_invalid");
                const topicRun = row.retrieval_mode === "topic_first";
                if (topicRun) {
                    const [lastRecovery] =
                        evidence.recovery === undefined
                            ? []
                            : await query(
                                  `SELECT stage,recovery_step,outcome,settled_at FROM pdr_ai_v2_vantage_weekly_review_provider_attempts
                         WHERE run_id=$1::uuid AND company_id=$2::bigint AND owner_id=$3 AND recovery_slot IS NOT NULL
                         ORDER BY started_at DESC,id DESC LIMIT 1`,
                                  [id, actor.companyId, actor.userId]
                              );
                    if (evidence.recovery !== undefined) {
                        const outcome = storedJson(lastRecovery?.outcome) as {
                            statusClass?: string;
                            recovery?: { codes?: unknown };
                        } | null;
                        if (
                            !lastRecovery ||
                            lastRecovery.stage !== "judge" ||
                            lastRecovery.settled_at == null ||
                            outcome?.statusClass !== "success" ||
                            !Array.isArray(outcome.recovery?.codes) ||
                            outcome.recovery.codes.length !== 0 ||
                            !evidence.recovery.accepted ||
                            fingerprint(storedJson(lastRecovery.recovery_step)) !==
                                fingerprint(evidence.recovery.accepted)
                        )
                            throw new WeeklyReviewConflict("candidate_admission_invalid");
                    }
                    const { manifest, record } = await checkedManifest(query, id, row);
                    const snapshot = evidence.inputSnapshot;
                    const frozen = dependenciesOf(row);
                    const commitment = record.snapshot_commitment as {
                        snapshotHash?: string;
                        dependencyHash?: string;
                        judgeDeployment?: unknown;
                    } | null;
                    const deployment = readJudgeDeploymentDiagnostics(commitment?.judgeDeployment);
                    if (
                        !deployment ||
                        deployment.independent !==
                            (deployment.generationModel !== deployment.judgeModel) ||
                        (!deployment.independent && !deployment.sharedDeploymentAllowed) ||
                        evidence.generationModel !== deployment.generationModel ||
                        evidence.judgeModel !== deployment.judgeModel ||
                        evidence.judgeIndependent !== deployment.independent
                    )
                        throw new WeeklyReviewConflict("candidate_admission_invalid");
                    const context = snapshot?.retrievalContext;
                    if (
                        !snapshot ||
                        context?.schemaVersion !== "vantage-topic-retrieval/v1" ||
                        evidence.schemaVersion === "vantage-admission/v1" ||
                        snapshot.week !== manifest.week ||
                        snapshot.asOf !== manifest.asOf ||
                        snapshot.candidateId !== id ||
                        manifest.expectedActiveId !== input.expectedActiveId ||
                        fingerprint(snapshot) !== row.snapshot_hash ||
                        commitment?.snapshotHash !== row.snapshot_hash ||
                        commitment?.dependencyHash !== fingerprint(frozen) ||
                        fingerprint(frozen.slice(0, manifest.fixedDependencies.length)) !==
                            fingerprint(manifest.fixedDependencies)
                    )
                        throw new WeeklyReviewConflict("candidate_admission_invalid");
                    const { traceHash, ...contextFields } = context;
                    if (
                        traceHash !==
                        fingerprint([
                            record.manifest_hash,
                            { ...snapshot, retrievalContext: contextFields },
                        ])
                    )
                        throw new WeeklyReviewConflict("candidate_admission_invalid");
                    const fixed = new Map(manifest.fixed.map(source => [source.ref, source]));
                    const retrieved = frozen.slice(manifest.fixedDependencies.length);
                    if (
                        retrieved.some(
                            dep => !manifest.offered.some(offer => matchesOffer(offer, dep))
                        ) ||
                        snapshot.sources.length !==
                            fixed.size +
                                retrieved.reduce(
                                    (count, dep) =>
                                        count + (dep.scope?.dependency.units.length ?? 0),
                                    0
                                ) ||
                        new Set(snapshot.sources.map(source => source.ref)).size !==
                            snapshot.sources.length ||
                        [...fixed.keys()].some(
                            ref => !snapshot.sources.some(source => source.ref === ref)
                        )
                    )
                        throw new WeeklyReviewConflict("candidate_admission_invalid");
                    for (const source of snapshot.sources) {
                        const known = fixed.get(source.ref);
                        const parent = retrieved.find(dep =>
                            dep.scope?.dependency.units.some(unit => unit.ref === source.ref)
                        );
                        const unit = parent?.scope?.dependency.units.find(
                            unit => unit.ref === source.ref
                        );
                        const placed =
                            known ??
                            (parent && unit
                                ? {
                                      id: parent.id,
                                      version: parent.version,
                                      hash: unit.excerptHash,
                                      purpose: parent.purpose,
                                      audience: parent.scope?.dependency.audience,
                                  }
                                : undefined);
                        if (
                            !placed ||
                            placed.version !== source.version ||
                            placed.purpose !== source.purpose ||
                            placed.hash !== source.hash ||
                            (source as { audience?: string }).audience !== placed.audience ||
                            createHash("sha256").update(source.text).digest("hex") !== source.hash
                        )
                            throw new WeeklyReviewConflict("candidate_admission_invalid");
                    }
                }
                if (
                    dependenciesOf(row).some(
                        dependency => dependency.kind === "scoped-document"
                    ) !==
                    (evidence.schemaVersion === "vantage-admission/v3")
                )
                    throw new WeeklyReviewConflict("candidate_admission_invalid");
                if (
                    evidence.schemaVersion === "vantage-admission/v2" ||
                    evidence.schemaVersion === "vantage-admission/v3"
                ) {
                    try {
                        if (
                            !evidence.inputSnapshot ||
                            evidence.inputSnapshot.candidateId !== id ||
                            hash(evidence.inputSnapshot) !== evidence.inputHash
                        )
                            throw new Error("invalid_input");
                        if (!topicRun && evidence.inputSnapshot.retrievalContext) {
                            const context = evidence.inputSnapshot.retrievalContext;
                            const trace = evidence.selectionDiagnostics?.dynamicRetrieval as
                                | Record<string, unknown>
                                | undefined;
                            if (
                                !trace ||
                                hash(trace) !== context.traceHash ||
                                trace.mode !== context.mode ||
                                hash(trace.selectedRefs) !==
                                    hash(evidence.inputSnapshot.sources.map(source => source.ref))
                            )
                                throw new Error("invalid_retrieval_trace");
                        }
                        const budget = calculateWeeklyReviewBudget(
                            evidence.inputSnapshot,
                            topicRun
                                ? "topic-first"
                                : evidence.schemaVersion === "vantage-admission/v3"
                                  ? "scoped-v2"
                                  : "internal-v1"
                        );
                        if (!budget.feasible || hash(budget) !== hash(evidence.budget))
                            throw new Error("invalid_budget");
                        if (evidence.schemaVersion === "vantage-admission/v3") {
                            const snapshot = evidence.inputSnapshot;
                            const reservedWeek =
                                row.week_start instanceof Date
                                    ? row.week_start.toISOString().slice(0, 10)
                                    : scalarText(row.week_start).slice(0, 10);
                            if (snapshot.week !== reservedWeek)
                                throw new Error("invalid_reserved_week");
                            validateScopedWeeklyReviewInput(snapshot);
                            if (
                                !snapshot.scopedEvidence?.length ||
                                fingerprint(evidence.scopedEvidence) !==
                                    fingerprint(snapshot.scopedEvidence) ||
                                fingerprint(evidence.evaluation.scopedEvidence) !==
                                    fingerprint(snapshot.scopedEvidence)
                            )
                                throw new Error("invalid_scope");
                            const frozen = dependenciesOf(row);
                            const scoped = frozen.filter(
                                dependency => dependency.kind === "scoped-document"
                            );
                            if (
                                fingerprint(
                                    scoped.map(dependency => dependency.scope?.dependency)
                                ) !== fingerprint(snapshot.scopedEvidence)
                            )
                                throw new Error("invalid_frozen_scope");
                            const mandatory = frozen.filter(
                                dependency =>
                                    dependency.purpose === "company-architecture" ||
                                    dependency.purpose === "workspace-required"
                            );
                            if (
                                snapshot.mandatoryCoverage.required !== mandatory.length ||
                                snapshot.mandatoryCoverage.included !== mandatory.length
                            )
                                throw new Error("invalid_mandatory_coverage");
                            for (const dependency of frozen.filter(
                                dependency => dependency.kind === "document"
                            ))
                                if (
                                    !snapshot.sources.some(
                                        source =>
                                            source.ref ===
                                            "doc:" + dependency.id + "@" + dependency.version
                                    )
                                )
                                    throw new Error("missing_frozen_source");
                            for (const source of snapshot.sources) {
                                if (source.ref.startsWith("unit:")) continue;
                                if (
                                    !frozen.some(
                                        dependency =>
                                            dependency.kind === "document" &&
                                            source.ref ===
                                                "doc:" + dependency.id + "@" + dependency.version &&
                                            dependency.version === source.version &&
                                            dependency.hash === source.hash &&
                                            createHash("sha256")
                                                .update(source.text, "utf8")
                                                .digest("hex") === source.hash &&
                                            dependency.purpose === source.purpose
                                    )
                                )
                                    throw new Error("invalid_frozen_source");
                            }
                            const evaluation = weeklyReviewEvaluation(
                                input.report as WeeklyReviewV21,
                                snapshot
                            );
                            const assessed = evidence.evaluation;
                            if (
                                assessed.version !== SCOPED_EVALUATION_VERSION ||
                                assessed.rubricVersion !== SCOPED_RUBRIC_VERSION ||
                                assessed.scenarioId !== evaluation.scenario.id ||
                                assessed.scenarioVersion !== evaluation.scenario.version ||
                                assessed.scenarioFingerprint !== fingerprint(evaluation.scenario) ||
                                assessed.inputFingerprint !== fingerprint(evaluation) ||
                                assessed.candidateId !== evaluation.actual.id ||
                                assessed.pipelineVersion !== evaluation.actual.pipelineVersion ||
                                assessed.contextCompleteness !==
                                    evaluation.scenario.contextCompleteness
                            )
                                throw new Error("invalid_assessment_identity");
                            const admissionBytes = weeklyReviewAdmissionBytes(
                                input.report as WeeklyReviewV21,
                                snapshot
                            );
                            if (
                                admissionBytes.evaluationInputBytes !==
                                    evidence.evaluationInputBytes ||
                                admissionBytes.judgeInputBytes !== evidence.judgeInputBytes ||
                                admissionBytes.judgeInputBytes > budget.limits.judgeInputBytes
                            )
                                throw new Error("invalid_judge_budget");
                            if (
                                hash(evaluation) !== evidence.evaluationHash ||
                                Buffer.byteLength(JSON.stringify(evaluation)) >
                                    budget.limits.judgeInputBytes ||
                                hash(snapshot.sources) !== evidence.freezeHash ||
                                hash(
                                    snapshot.sources.map(
                                        ({ ref, version, hash, purpose, title }) => ({
                                            ref,
                                            version,
                                            hash,
                                            purpose,
                                            title,
                                        })
                                    )
                                ) !== hash(evidence.sourceRegistry)
                            )
                                throw new Error("invalid_evaluation");
                        }
                    } catch {
                        throw new WeeklyReviewConflict("candidate_admission_invalid");
                    }
                }
                if (deadlineAt !== undefined && Date.now() >= deadlineAt)
                    throw new WeeklyReviewConflict("review_deadline_exceeded", 503);
                const envelope = {
                    schema: "vantage-weekly-review/v2.1",
                    id,
                    companyId: actor.companyId,
                    ownerId: actor.userId,
                    report: input.report,
                    evidence: input.evidence,
                };
                const sealed = encryptSecret(
                    JSON.stringify(envelope),
                    "vantage-report:" + actor.companyId + ":" + actor.userId + ":" + id
                );
                if (deadlineAt !== undefined && Date.now() >= deadlineAt)
                    throw new WeeklyReviewConflict("review_deadline_exceeded", 503);
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET status='accepted',ciphertext=$2,key_version=$3,accepted_at=now() WHERE id=$1::uuid",
                    [id, sealed.ciphertext, sealed.keyVersion]
                );
                await query(SET_ACTIVE, [actor.companyId, actor.userId, row.week_start, id]);
                await query(
                    "INSERT INTO pdr_ai_v2_vantage_weekly_review_activation_events(id,company_id,owner_id,week_start,actor_id,idempotency_key,payload_hash,kind,previous_run_id,run_id) VALUES($1::uuid,$2::bigint,$3,$4::date,$5,$6,$7,'accepted',$8::uuid,$9::uuid)",
                    [
                        randomUUID(),
                        actor.companyId,
                        actor.userId,
                        row.week_start,
                        actor.userId,
                        "accept:" + id,
                        hash({ id, expectedActiveId: input.expectedActiveId }),
                        input.expectedActiveId,
                        id,
                    ]
                );
                // Any wait or write above may consume the remaining run budget.
                // Throw inside this transaction so the report and active pointer roll back together.
                if (deadlineAt !== undefined && Date.now() >= deadlineAt)
                    throw new WeeklyReviewConflict("review_deadline_exceeded", 503);
                return id;
            });
        },
        readAccepted,
        get(actor: WeeklyReviewActor, id: string): Promise<ReadWeeklyReview> {
            return retryVantageContention("read_review", () =>
                transact(query => readAccepted(query, actor, id))
            );
        },
        async list(actor: WeeklyReviewActor) {
            const rows = await transact(
                query =>
                    query(
                        "SELECT id,week_start,status,review_version,created_at,failure_code,failure_record,dependencies FROM pdr_ai_v2_vantage_weekly_review_runs WHERE company_id=$1::bigint AND owner_id=$2 ORDER BY created_at DESC,id DESC LIMIT 52",
                        [actor.companyId, actor.userId]
                    ),
                "READ ONLY"
            );
            const summaries = [];
            for (const row of rows) summaries.push(await visibleRunSummary(actor, row));
            return summaries;
        },
        async status(actor: WeeklyReviewActor, id: string) {
            const { row, manifest, attempts, unresolvedSpend } = await transact(async query => {
                const row = await rowFor(query, actor, id);
                const [manifest] = await query(
                    "SELECT snapshot_commitment->'judgeDeployment' AS judge_deployment FROM pdr_ai_v2_vantage_weekly_review_run_manifests WHERE run_id=$1::uuid AND company_id=$2::bigint AND owner_id=$3",
                    [id, actor.companyId, actor.userId]
                );
                const attempts = await query(
                    "SELECT id,stage,attempt_ordinal,message_bytes,reserved_maximum_usd,started_at,settled_at,outcome,recovery_slot,recovery_step,task_id,task_attempt_id,task_turn FROM pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE company_id=$1::bigint AND owner_id=$2 AND run_id=$3::uuid ORDER BY started_at DESC,id DESC LIMIT 257",
                    [actor.companyId, actor.userId, id]
                );
                const { unresolvedSpend } = await attemptAccounting(query, actor, id);
                return { row, manifest, attempts, unresolvedSpend };
            }, "READ ONLY");
            return {
                ...(await visibleRunSummary(actor, row)),
                judgeDeployment: readJudgeDeploymentDiagnostics(manifest?.judge_deployment),
                providerAttempts: attempts.slice(0, 256).map(weeklyReviewProviderAttempt),
                providerAttemptsTruncated: attempts.length > 256,
                unresolvedSpend,
            };
        },
        decide(
            actor: WeeklyReviewActor,
            id: string,
            input: {
                key: string;
                expectedVersion: number;
                topicId: string;
                decision: string;
                outcome?: string;
            }
        ) {
            return runTransaction(actor, id, async query => {
                const row = await rowFor(query, actor, id, true);
                if (row.status !== "accepted")
                    throw new WeeklyReviewConflict("review_not_accepted");
                await authority(query, actor, dependenciesOf(row), "decision");
                const digest = hash(input);
                const old = await query(
                    "SELECT payload_hash,version FROM pdr_ai_v2_vantage_weekly_review_decisions WHERE company_id=$1::bigint AND run_id=$2::uuid AND actor_id=$3 AND idempotency_key=$4",
                    [actor.companyId, id, actor.userId, input.key]
                );
                if (old[0]) {
                    if (old[0].payload_hash !== digest)
                        throw new WeeklyReviewConflict("idempotency_conflict");
                    return Number(old[0].version);
                }
                if (Number(row.review_version) !== input.expectedVersion)
                    throw new WeeklyReviewConflict("stale_review");
                const payload = parseStoredReport(
                    decryptSecret(
                        String(row.ciphertext),
                        "vantage-report:" + actor.companyId + ":" + actor.userId + ":" + id
                    )
                );
                const topics = payload.report?.topics;
                if (
                    !Array.isArray(topics) ||
                    !topics.some((topic: { id?: string }) => topic.id === input.topicId)
                )
                    throw new WeeklyReviewConflict("topic_not_found", 404);
                const version = Number(row.review_version) + 1;
                await query(
                    "INSERT INTO pdr_ai_v2_vantage_weekly_review_decisions(id,company_id,run_id,actor_id,idempotency_key,payload_hash,ciphertext,version) VALUES($1::uuid,$2::bigint,$3::uuid,$4,$5,$6,$7,$8)",
                    [
                        randomUUID(),
                        actor.companyId,
                        id,
                        actor.userId,
                        input.key,
                        digest,
                        encryptSecret(
                            JSON.stringify({
                                ...input,
                                actorId: actor.userId,
                                version,
                                recordedAt: new Date().toISOString(),
                            })
                        ).ciphertext,
                        version,
                    ]
                );
                await query(
                    "UPDATE pdr_ai_v2_vantage_weekly_review_runs SET review_version=$2 WHERE id=$1::uuid",
                    [id, version]
                );
                return version;
            });
        },
    };
}
