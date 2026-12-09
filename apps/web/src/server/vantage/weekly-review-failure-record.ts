/** Keep operational records free of provider messages, quotes, and arbitrary error strings.
 * Judge attribution uses exact frozen source addresses and server-defined expectation IDs. */
import {
    WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES,
    sanitizeVantageWeeklyReviewSchemaIssues,
    sanitizeWeeklyReviewCompactionRecord,
    sanitizeWeeklyReviewShape,
    sanitizeWeeklyReviewFitRecord,
    sanitizeWeeklyReviewRecoveryRecord,
    sanitizeWeeklyReviewRecoveryStep,
    type WeeklyReviewRecoveryRecord,
    type WeeklyReviewRecoveryStep,
    type WeeklyReviewCriticalExpectation,
} from "@launchstack/pipelines/vantage/weekly-review-v21";
import { safeChatProviderFinishReason, type ChatProviderFinishReason } from "@launchstack/llm";
export const REVIEW_FAILURE_STAGES = [
    "prepare",
    "digest",
    "exploration",
    "generation",
    "citation_repair",
    "format_repair",
    "generation_validation",
    "evaluation_input",
    "judge",
    "admission",
    "recovery",
    "unknown",
] as const;
export type WeeklyReviewFailureStage = (typeof REVIEW_FAILURE_STAGES)[number];
export const REVIEW_FAILURE_CLASSES = [
    "authority",
    "budget",
    "timeout",
    "provider",
    "validation",
    "conflict",
    "internal",
    "unknown",
] as const;
export type WeeklyReviewFailureClass = (typeof REVIEW_FAILURE_CLASSES)[number];
export const REVIEW_VALIDATOR_CODES = [
    ...WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES,
    "invalid_source_citation",
    "required_context_incomplete",
    "required_context_audience",
    "independent_judge_required",
    "context_budget_exceeded",
    "unsupported_proposal_detail",
    "invalid_numeric_derivation",
    "candidate_admission_invalid",
    "invalid_report_schema",
    "unknown-citation",
    "future-citation",
    "uncited-fact",
    "marked-unsupported",
    "empty-output",
    "duplicate-task",
] as const;
export const REVIEW_JUDGE_CODES = [
    ...WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES,
    "judge_admission_failed",
    "judge_schema_invalid",
    "judge_evidence_invalid",
    "judge_coverage_incomplete",
    "grounding",
    "completeness",
    "relevance",
    "actionability",
    "temporal",
    "unsupported",
    "uncertain",
] as const;
export const REVIEW_FAILURE_CODES = [
    "candidate_not_admitted",
    "dispatch_uncertain_expired",
    "review_deadline_exceeded",
    "review_access_denied",
    "review_mutation_denied",
    "review_configuration_denied",
    "source_access_denied",
    "source_context_unavailable",
    "source_authority_changed",
    "source_snapshot_regeneration_required",
    "topic_authority_revoked",
    "weekly_review_disabled",
    "active_review_changed",
    "review_concurrent_update",
    "review_lock_unavailable",
    "review_model_unavailable",
    "provider_failure",
    "provider_attempt_failed",
    "provider_timeout",
    "provider_attempt_timeout",
    "provider_input_budget_exceeded",
    "provider_request_not_dispatched",
    "dispatch_already_reserved_or_invalid_order",
    "invalid_provider_attempt",
    "structured_attempt_setup_failed",
    "validation_or_provider_failure",
    "topic_exploration_failed:timeout",
    "topic_exploration_failed:model_unavailable",
    "topic_exploration_failed:evidence_budget_invalid",
    "topic_exploration_failed:catalogue_limit",
    "topic_exploration_failed:trace_limit",
    "topic_exploration_failed:invalid_response",
    "topic_exploration_failed:provider_failure",
    "topic_exploration_failed:tool_limit",
    "topic_exploration_failed:byte_limit",
    "topic_exploration_failed:turn_limit",
    "topic_exploration_failed:incomplete",
    "topic_digest_failed:timeout",
    "topic_digest_failed:provider",
    "topic_exploration_failed:provider",
    "topic_exploration_failed:http_429",
    "topic_exploration_failed:http_503",
    "topic_exploration_failed:call_limit",
    "topic_exploration_failed:not_offered",
    "topic_exploration_failed:range_invalid",
    "topic_exploration_failed:transport_no_http",
    "topic_exploration_failed:provider_response_invalid",
    "topic_exploration_failed:submission_invalid",
    "topic_exploration_failed:submission_missing",
    ...Array.from({ length: 200 }, (_, index) => `topic_exploration_failed:http_${400 + index}`),
    ...REVIEW_VALIDATOR_CODES,
    ...REVIEW_JUDGE_CODES,
] as const;
export interface WeeklyReviewFailureCounts {
    sourceUnits: number | null;
    evidenceBytes: number | null;
    messageBytes: number | null;
    citationsChecked: number | null;
    citationsFailed: number | null;
    providerAttempts: number | null;
    providerFailures: number | null;
}
export interface WeeklyReviewFailureInput {
    stage?: WeeklyReviewFailureStage;
    statusClass?: WeeklyReviewFailureClass;
    validatorCodes?: readonly string[];
    judgeCodes?: readonly string[];
    criticalExpectations?: readonly WeeklyReviewCriticalExpectation[];
    citationRepair?: WeeklyReviewCitationRepair;
    formatRepair?: WeeklyReviewCitationRepair;
    schemaIssues?: unknown;
    compactionRepair?: unknown;
    generationShape?: unknown;
    deterministicFit?: unknown;
    recovery?: unknown;
    dispatchRefusals?: unknown;
    counts?: Partial<WeeklyReviewFailureCounts>;
    provider?: unknown;
    modelAttempts?: unknown;
    unresolvedSpend?: unknown;
}
export interface WeeklyReviewFailureRecord {
    schemaVersion: "vantage-failure/v1";
    stage: WeeklyReviewFailureStage;
    code: string;
    statusClass: WeeklyReviewFailureClass;
    validatorCodes: string[];
    judgeCodes: string[];
    criticalExpectations?: WeeklyReviewCriticalExpectation[];
    citationRepair?: WeeklyReviewCitationRepair;
    formatRepair?: WeeklyReviewCitationRepair;
    schemaIssues?: ReturnType<typeof sanitizeVantageWeeklyReviewSchemaIssues>;
    compactionRepair?: ReturnType<typeof sanitizeWeeklyReviewCompactionRecord>;
    generationShape?: ReturnType<typeof sanitizeWeeklyReviewShape>;
    deterministicFit?: ReturnType<typeof sanitizeWeeklyReviewFitRecord>;
    recovery?: WeeklyReviewRecoveryRecord;
    dispatchRefusals?: { step: WeeklyReviewRecoveryStep; code: string }[];
    counts: WeeklyReviewFailureCounts;
    provider: WeeklyReviewProviderOutcome;
    modelAttempts?: WeeklyReviewModelAttempt[];
    unresolvedSpend?: {
        currency: "USD";
        attempts: number;
        maximumUsd: number | null;
        knownMaximumUsd: number | null;
        unpricedAttempts: number;
    };
}
export interface WeeklyReviewModelAttempt {
    stage: "generation" | "citation_repair" | "format_repair" | "judge";
    attempt: number | null;
    finishReason: ChatProviderFinishReason | null;
    outputTokens: number | null;
    inputTokens?: number | null;
    estimatedUsd?: number | null;
    recoveryStep?: WeeklyReviewRecoveryStep;
}
export type WeeklyReviewCitationRepair = "attempted" | "succeeded" | "failed";
export const safeReviewCount = (value: unknown): number | null =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const object = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
const safeUsd = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const member = <T extends string>(value: unknown, values: readonly T[], fallback: T): T =>
    typeof value === "string" && (values as readonly string[]).includes(value)
        ? (value as T)
        : fallback;
const codes = (value: unknown, allowed: readonly string[]): string[] =>
    Array.isArray(value)
        ? [
              ...new Set(
                  value.filter(
                      (item): item is string => typeof item === "string" && allowed.includes(item)
                  )
              ),
          ].slice(0, 32)
        : [];
function safeModelAttempts(value: unknown): WeeklyReviewModelAttempt[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => {
        const row = object(item);
        const stage = row.stage;
        if (
            stage !== "generation" &&
            stage !== "judge" &&
            stage !== "citation_repair" &&
            stage !== "format_repair"
        )
            return [];
        return [
            {
                stage,
                attempt: safeReviewCount(row.attempt),
                finishReason: safeChatProviderFinishReason(row.finishReason) ?? null,
                outputTokens: safeReviewCount(row.outputTokens),
                ...(row.inputTokens !== undefined
                    ? { inputTokens: safeReviewCount(row.inputTokens) }
                    : {}),
                ...(row.estimatedUsd !== undefined
                    ? { estimatedUsd: safeUsd(row.estimatedUsd) }
                    : {}),
                ...(sanitizeWeeklyReviewRecoveryStep(row.recoveryStep)
                    ? { recoveryStep: sanitizeWeeklyReviewRecoveryStep(row.recoveryStep) }
                    : {}),
            },
        ];
    });
}
export function safeWeeklyReviewFailureCode(value: unknown): string {
    return member(value, REVIEW_FAILURE_CODES, "candidate_not_admitted");
}
function failureClass(code: string): WeeklyReviewFailureClass {
    if (
        code === "source_snapshot_regeneration_required" ||
        /access_denied|authority|mutation_denied|configuration_denied|disabled/.test(code)
    )
        return "authority";
    if (/expired|timeout|deadline/.test(code)) return "timeout";
    if (/budget|byte_limit|catalogue_limit|trace_limit|call_limit/.test(code)) return "budget";
    if (/provider|model_unavailable|transport_no_http|:http_[45][0-9]{2}$/.test(code))
        return "provider";
    if (/changed|concurrent|lock_unavailable/.test(code)) return "conflict";
    if ([...REVIEW_VALIDATOR_CODES, ...REVIEW_JUDGE_CODES].includes(code as never))
        return "validation";
    return "unknown";
}
function safeCriticalExpectations(value: unknown): WeeklyReviewCriticalExpectation[] {
    if (!Array.isArray(value)) return [];
    const result: WeeklyReviewCriticalExpectation[] = [];
    for (const entry of value.slice(0, 16)) {
        const { expectationId, sourceRef, verdict } = object(entry);
        if (
            typeof expectationId === "string" &&
            /^required-(?:[0-9]|1[0-5])$/.test(expectationId) &&
            typeof sourceRef === "string" &&
            /^(?:doc:[1-9][0-9]{0,18}@[1-9][0-9]{0,18}|unit:[a-f0-9]{64})$/.test(sourceRef) &&
            (verdict === "partial" || verdict === "missed")
        )
            result.push({ expectationId, sourceRef, verdict });
    }
    return result;
}
/** Also decodes historical/corrupt records, returning a stable safe fallback. */
export function weeklyReviewFailureRecord(
    code: unknown,
    input?: unknown
): WeeklyReviewFailureRecord {
    const value = object(input),
        count = object(value.counts);
    const safeCode = safeWeeklyReviewFailureCode(code);
    const modelAttempts = safeModelAttempts(value.modelAttempts);
    const citationRepair = value.citationRepair;
    const formatRepair = value.formatRepair;
    const schemaIssues = sanitizeVantageWeeklyReviewSchemaIssues(value.schemaIssues);
    const compactionRepair = sanitizeWeeklyReviewCompactionRecord(value.compactionRepair);
    const generationShape = sanitizeWeeklyReviewShape(value.generationShape);
    const deterministicFit = sanitizeWeeklyReviewFitRecord(value.deterministicFit);
    const recovery = sanitizeWeeklyReviewRecoveryRecord(value.recovery);
    const dispatchRefusals = (Array.isArray(value.dispatchRefusals) ? value.dispatchRefusals : [])
        .slice(0, 16)
        .flatMap(item => {
            const { step: rawStep, code } = object(item);
            const step = sanitizeWeeklyReviewRecoveryStep(rawStep);
            if (!step) return [];
            const safeCode = safeWeeklyReviewFailureCode(code);
            return [
                {
                    step,
                    code:
                        safeCode === "candidate_not_admitted"
                            ? "provider_request_not_dispatched"
                            : safeCode,
                },
            ];
        });
    const criticalExpectations =
        value.stage === "judge" || value.statusClass === "timeout"
            ? safeCriticalExpectations(value.criticalExpectations)
            : [];
    return {
        schemaVersion: "vantage-failure/v1",
        stage: member(
            value.stage,
            REVIEW_FAILURE_STAGES,
            safeCode === "dispatch_uncertain_expired" ? "recovery" : "unknown"
        ),
        code: safeCode,
        statusClass: member(value.statusClass, REVIEW_FAILURE_CLASSES, failureClass(safeCode)),
        validatorCodes: codes(value.validatorCodes, REVIEW_VALIDATOR_CODES),
        judgeCodes: codes(value.judgeCodes, REVIEW_JUDGE_CODES),
        ...(criticalExpectations.length ? { criticalExpectations } : {}),
        ...(citationRepair === "attempted" ||
        citationRepair === "succeeded" ||
        citationRepair === "failed"
            ? { citationRepair }
            : {}),
        ...(formatRepair === "attempted" ||
        formatRepair === "succeeded" ||
        formatRepair === "failed"
            ? { formatRepair }
            : {}),
        ...(schemaIssues.length ? { schemaIssues } : {}),
        ...(compactionRepair ? { compactionRepair } : {}),
        ...(generationShape ? { generationShape } : {}),
        ...(deterministicFit ? { deterministicFit } : {}),
        ...(recovery ? { recovery } : {}),
        ...(dispatchRefusals.length ? { dispatchRefusals } : {}),
        counts: {
            sourceUnits: safeReviewCount(count.sourceUnits),
            evidenceBytes: safeReviewCount(count.evidenceBytes),
            messageBytes: safeReviewCount(count.messageBytes),
            citationsChecked: safeReviewCount(count.citationsChecked),
            citationsFailed: safeReviewCount(count.citationsFailed),
            providerAttempts: safeReviewCount(count.providerAttempts),
            providerFailures: safeReviewCount(count.providerFailures),
        },
        provider: safeWeeklyReviewProviderOutcome(value.provider),
        ...(modelAttempts.length ? { modelAttempts } : {}),
        ...(value.unresolvedSpend !== undefined
            ? {
                  unresolvedSpend: {
                      currency: "USD" as const,
                      attempts: safeReviewCount(object(value.unresolvedSpend).attempts) ?? 0,
                      unpricedAttempts:
                          safeReviewCount(object(value.unresolvedSpend).unpricedAttempts) ?? 0,
                      knownMaximumUsd: safeUsd(object(value.unresolvedSpend).knownMaximumUsd),
                      maximumUsd: safeUsd(object(value.unresolvedSpend).maximumUsd),
                  },
              }
            : {}),
    };
}

export const PROVIDER_ATTEMPT_STAGES = [
    "digest",
    "exploration",
    "generation",
    "citation_repair",
    "format_repair",
    "judge",
] as const;
export type WeeklyReviewProviderStage = (typeof PROVIDER_ATTEMPT_STAGES)[number];
export const VANTAGE_V2_MODEL_STAGES = ["decomposition", "task_execution"] as const;
export type VantageV2ModelStage = (typeof VANTAGE_V2_MODEL_STAGES)[number];
export interface WeeklyReviewProviderAttemptInput {
    stage: WeeklyReviewProviderStage;
    /** One based within a logical provider operation; concurrent digests may share it. */
    attempt: number;
    messageBytes: number | null;
    deadlineAt?: number | string;
    snapshotHash?: string;
    expectedActiveId?: string | null;
    recoveryStep?: WeeklyReviewRecoveryStep;
    reservedMaximumUsd?: number;
}

export const PROVIDER_STATUS_CLASSES = [
    "success",
    "rate_limited",
    "unavailable",
    "connection_failed",
    "rejected",
    "unknown",
    "aborted",
    "deadline",
] as const;
export type WeeklyReviewProviderStatusClass = (typeof PROVIDER_STATUS_CLASSES)[number];
export interface WeeklyReviewProviderOutcome {
    statusClass: WeeklyReviewProviderStatusClass;
    httpStatus: number | null;
    dispatched?: boolean;
    retryAfterMs: number | null;
    finishReason: ChatProviderFinishReason | null;
    estimatedUsd?: number | null;
    meteringIncomplete?: boolean;
    unresolvedMaximumUsd?: number | null;
    usage: {
        inputTokens: number | null;
        outputTokens: number | null;
        totalTokens: number | null;
        reasoningTokens: number | null;
        cachedInputTokens: number | null;
    };
}
export function safeWeeklyReviewProviderOutcome(input: unknown): WeeklyReviewProviderOutcome {
    const value = object(input),
        usage = object(value.usage),
        status = safeReviewCount(value.httpStatus);
    return {
        statusClass: member(value.statusClass, PROVIDER_STATUS_CLASSES, "unknown"),
        httpStatus: status !== null && status >= 100 && status <= 599 ? status : null,
        ...(typeof value.dispatched === "boolean" ? { dispatched: value.dispatched } : {}),
        retryAfterMs: safeReviewCount(value.retryAfterMs),
        finishReason: safeChatProviderFinishReason(value.finishReason) ?? null,
        ...(value.estimatedUsd !== undefined ? { estimatedUsd: safeUsd(value.estimatedUsd) } : {}),
        ...(value.meteringIncomplete === true ? { meteringIncomplete: true } : {}),
        ...(value.unresolvedMaximumUsd !== undefined
            ? { unresolvedMaximumUsd: safeUsd(value.unresolvedMaximumUsd) }
            : {}),
        usage: {
            inputTokens: safeReviewCount(usage.inputTokens),
            outputTokens: safeReviewCount(usage.outputTokens),
            totalTokens: safeReviewCount(usage.totalTokens),
            reasoningTokens: safeReviewCount(usage.reasoningTokens),
            cachedInputTokens: safeReviewCount(usage.cachedInputTokens),
        },
    };
}
const date = (value: unknown): string | null => {
    const time =
        value instanceof Date
            ? value.getTime()
            : typeof value === "string"
              ? Date.parse(value)
              : NaN;
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
};
export interface WeeklyReviewProviderAttempt {
    id: string;
    stage: WeeklyReviewProviderStage | VantageV2ModelStage | "unknown";
    attempt: number | null;
    messageBytes: number | null;
    reservedMaximumUsd?: number | null;
    taskExecution?: { taskId: string; attemptId: string; turn: number };
    startedAt: string | null;
    settledAt: string | null;
    status: "pending" | "settled";
    recoveryStep?: WeeklyReviewRecoveryStep;
    outcome: WeeklyReviewProviderOutcome & {
        schemaIssues?: ReturnType<typeof sanitizeVantageWeeklyReviewSchemaIssues>;
        compactionRepair?: ReturnType<typeof sanitizeWeeklyReviewCompactionRecord>;
        generationShape?: ReturnType<typeof sanitizeWeeklyReviewShape>;
        deterministicFit?: ReturnType<typeof sanitizeWeeklyReviewFitRecord>;
        recovery?: { step: WeeklyReviewRecoveryStep; codes: string[] };
    };
}
/** A positive field list prevents accidental exposure after future schema additions. */
export function weeklyReviewProviderAttempt(input: unknown): WeeklyReviewProviderAttempt {
    const value = object(input);
    const taskTurn = safeReviewCount(value.task_turn);
    const taskExecution =
        value.stage === "task_execution" &&
        typeof value.task_id === "string" &&
        /^[a-f0-9-]{36}$/i.test(value.task_id) &&
        typeof value.task_attempt_id === "string" &&
        /^[a-f0-9-]{36}$/i.test(value.task_attempt_id) &&
        taskTurn !== null &&
        taskTurn >= 1 &&
        taskTurn <= 6
            ? { taskId: value.task_id, attemptId: value.task_attempt_id, turn: taskTurn }
            : undefined;
    const recoveryStep = sanitizeWeeklyReviewRecoveryStep(value.recovery_step);
    const outcomeRecovery = object(object(value.outcome).recovery);
    const outcomeStep = sanitizeWeeklyReviewRecoveryStep(outcomeRecovery.step);
    const generationShape =
        value.stage === "generation"
            ? sanitizeWeeklyReviewShape(object(value.outcome).generationShape)
            : undefined;
    const deterministicFit =
        value.stage === "generation"
            ? sanitizeWeeklyReviewFitRecord(object(value.outcome).deterministicFit)
            : undefined;
    const compactionRepair =
        value.stage === "generation" || value.stage === "format_repair"
            ? sanitizeWeeklyReviewCompactionRecord(object(value.outcome).compactionRepair)
            : undefined;
    const schemaIssues =
        value.stage === "generation"
            ? sanitizeVantageWeeklyReviewSchemaIssues(object(value.outcome).schemaIssues)
            : [];
    return {
        id:
            typeof value.id === "string" && /^[a-f0-9-]{36}$/i.test(value.id)
                ? value.id
                : "unavailable",
        stage: member(
            value.stage,
            [...PROVIDER_ATTEMPT_STAGES, ...VANTAGE_V2_MODEL_STAGES, "unknown"],
            "unknown"
        ),
        attempt: safeReviewCount(value.attempt_ordinal),
        messageBytes: safeReviewCount(value.message_bytes),
        ...(value.reserved_maximum_usd !== undefined
            ? {
                  reservedMaximumUsd:
                      value.reserved_maximum_usd === null
                          ? null
                          : safeUsd(Number(value.reserved_maximum_usd)),
              }
            : {}),
        startedAt: date(value.started_at),
        settledAt: date(value.settled_at),
        status: value.settled_at == null ? "pending" : "settled",
        ...(recoveryStep ? { recoveryStep } : {}),
        ...(taskExecution ? { taskExecution } : {}),
        outcome: {
            ...safeWeeklyReviewProviderOutcome(value.outcome),
            ...(schemaIssues.length ? { schemaIssues } : {}),
            ...(compactionRepair ? { compactionRepair } : {}),
            ...(generationShape ? { generationShape } : {}),
            ...(deterministicFit ? { deterministicFit } : {}),
            ...(outcomeStep
                ? {
                      recovery: {
                          step: outcomeStep,
                          codes: codes(outcomeRecovery.codes, WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES),
                      },
                  }
                : {}),
        },
    };
}
