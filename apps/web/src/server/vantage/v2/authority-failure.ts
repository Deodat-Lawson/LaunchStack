import { WeeklyReviewConflict } from "../weekly-review-types";

export const TASK_AUTHORITY_UNAVAILABLE = "task_authority_unavailable";

export function isTransientTaskAuthorityFailure(error: unknown): boolean {
    if (error instanceof WeeklyReviewConflict)
        return (
            error.status >= 500 ||
            [
                "review_concurrent_update",
                "review_lock_unavailable",
                "retrieval_acquisition_timeout",
            ].includes(error.code)
        );
    return true;
}

export function taskAuthorityFailure(error: unknown): string {
    return isTransientTaskAuthorityFailure(error)
        ? TASK_AUTHORITY_UNAVAILABLE
        : "task_authority_revoked";
}
