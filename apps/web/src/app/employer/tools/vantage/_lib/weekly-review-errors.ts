"use client";

import { useTranslations } from "next-intl";
import { VantageApiError, type WeeklyReviewFailureSummary } from "../api";

const messages = {
    required_context_incomplete: "requiredContext",
    source_access_denied: "sourceAccess",
    source_authority_changed: "sourceChanged",
    source_snapshot_regeneration_required: "sourceSnapshotRegenerate",
    source_version_unavailable: "sourceVersion",
    required_context_audience: "companyAudience",
    candidate_not_admitted: "notAdmitted",
    candidate_admission_invalid: "notAdmitted",
    unjudged_candidate: "notAdmitted",
    review_failed_use_new_key: "notAdmitted",
    context_budget_exceeded: "contextCapacity",
    dynamic_context_budget_exceeded: "contextCapacity",
    retrieval_source_too_large: "sourceCapacity",
    source_context_too_long: "sourceCapacity",
    source_context_unavailable: "sourceUnavailable",
    active_review_changed: "activeChanged",
    review_concurrent_update: "activeChanged",
    stale_review: "staleReview",
    stale_context_policy: "staleContext",
    stale_context_preferences: "staleContext",
    partially_visible_configuration: "hiddenContext",
    scoped_evidence_disabled: "scopesDisabled",
    review_configuration_denied: "configurationDenied",
    review_mutation_denied: "mutationDenied",
    review_access_denied: "accessDenied",
    review_identity_invalid: "accessDenied",
    review_policy_forbidden: "configurationDenied",
    business_role_forbidden: "configurationDenied",
    weekly_review_disabled: "disabled",
    invalid_review_week: "invalidWeek",
    invalid_review_request: "invalidRequest",
    invalid_context_policy: "invalidContext",
    invalid_context_preferences: "invalidContext",
    invalid_business_role: "invalidRole",
    review_stream_incomplete: "interrupted",
    review_stream_invalid: "interrupted",
    review_unavailable: "unavailable",
    review_temporarily_unavailable: "temporarilyUnavailable",
    independent_judge_required: "judgeNotIndependent",
    review_not_found: "notFound",
    review_not_accepted: "notFound",
    topic_not_found: "staleReview",
    idempotency_key_required: "invalidRequest",
    idempotency_conflict: "alreadyRequested",
    dispatch_uncertain: "uncertain",
    review_dispatch_uncertain: "uncertain",
    review_in_progress: "inProgress",
    dispatch_uncertain_expired: "uncertain",
} as const;

export function weeklyReviewErrorCode(error: unknown): string {
    if (typeof error === "string") return error;
    if (error instanceof VantageApiError || error instanceof Error) return error.message;
    return "review_unavailable";
}

/** Keep server codes and untrusted diagnostic text out of the interface. */
export function useWeeklyReviewErrorText() {
    const t = useTranslations("vantage.weeklyReview.errors");
    return (error: unknown) => {
        const code = weeklyReviewErrorCode(error);
        const key = Object.prototype.hasOwnProperty.call(messages, code)
            ? messages[code as keyof typeof messages]
            : "unavailable";
        return t(key);
    };
}

export function useWeeklyReviewFailureText() {
    const t = useTranslations("vantage.weeklyReview.failure");
    const weeklyReviewErrorText = useWeeklyReviewErrorText();
    return (failure: WeeklyReviewFailureSummary) => {
        const steps = failure.recovery?.steps ?? [];
        const recoverySummary = steps.length
            ? t("recoverySummary", {
                  generations: steps.filter(
                      step => step.stage === "generation" && step.revision === 0
                  ).length,
                  revisions: new Set(
                      steps
                          .filter(step => step.revision === 1 && step.stage === "generation")
                          .map(step => step.generation)
                  ).size,
                  judgeRetries: steps.filter(
                      step => step.stage === "judge" && step.judgeAttempt === 2
                  ).length,
                  compactions: steps.filter(step => step.stage === "format_repair").length,
              })
            : "";
        const describe = () => {
            if (failure.code === "source_snapshot_regeneration_required")
                return weeklyReviewErrorText(failure.code);
            if (failure.statusClass === "authority") return t("authority");
            if (failure.statusClass === "budget") return t("budget");
            if (failure.statusClass === "timeout") return t("timeout", { stage: failure.stage });
            if (failure.statusClass === "provider") return t("provider");
            const validatorCodes = Array.isArray(failure.validatorCodes)
                ? failure.validatorCodes
                : [];
            if (
                failure.code === "generation_output_truncated" ||
                validatorCodes.includes("generation_output_truncated")
            )
                return t("generationTruncated");
            if (
                failure.citationRepair === "failed" ||
                failure.code === "citation_repair_failed" ||
                validatorCodes.includes("citation_repair_failed")
            )
                return t("citationRepairFailed");
            if (
                failure.code === "invalid_source_citation" ||
                (failure.stage !== "judge" && validatorCodes.includes("invalid_source_citation"))
            )
                return t("sourceCitation");
            const judgeCodes = Array.isArray(failure.judgeCodes) ? failure.judgeCodes : [];
            const critical =
                failure.code === "judge_critical_expectation_missed" ||
                judgeCodes.includes("judge_critical_expectation_missed");
            const metrics =
                failure.code === "judge_metric_coverage_below_threshold" ||
                judgeCodes.includes("judge_metric_coverage_below_threshold");
            if (critical) {
                const guidance = t(metrics ? "judgeCriticalAndMetrics" : "judgeCritical");
                const details = failure.criticalExpectations?.map(
                    ({ expectationId, sourceRef, verdict }) =>
                        t(
                            verdict === "partial"
                                ? "judgeExpectationPartial"
                                : "judgeExpectationMissed",
                            {
                                expectationId,
                                sourceRef,
                            }
                        )
                );
                return [guidance, ...(details ?? [])].join(" ");
            }
            if (metrics) return t("judgeMetrics");
            if (failure.stage === "judge") return t("judge");
            if (failure.statusClass === "validation") return t("validation");
            return t("unknown");
        };
        return [describe(), recoverySummary].filter(Boolean).join(" ");
    };
}
