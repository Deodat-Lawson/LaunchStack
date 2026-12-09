export const WEEKLY_REVIEW_SCALAR_REJECTION_REASONS = [
    "over_limit",
    "incomplete_ending",
    "abbreviation_boundary",
    "numeric",
    "schema",
    "refusal",
    "timeout",
] as const;

export type WeeklyReviewScalarRejectionReason =
    (typeof WEEKLY_REVIEW_SCALAR_REJECTION_REASONS)[number];

export function isWeeklyReviewScalarRejectionReason(
    value: unknown
): value is WeeklyReviewScalarRejectionReason {
    return WEEKLY_REVIEW_SCALAR_REJECTION_REASONS.some(reason => reason === value);
}
