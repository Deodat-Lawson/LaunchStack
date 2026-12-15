import { WeeklyReviewConflict } from "./weekly-review-types";

function contentionReason(error: unknown): string | null {
    if (
        error instanceof WeeklyReviewConflict &&
        (error.code === "retrieval_acquisition_timeout" || error.code === "review_lock_unavailable")
    )
        return error.code;
    const value = error as { code?: string; cause?: { code?: string } } | null;
    const code = value?.cause?.code ?? value?.code;
    return code === "55P03" || code === "57014" || code === "40001" || code === "40P01" ? code : null;
}

/** The caller retries a database transaction after rollback. External work must be outside. */
export async function retryVantageContention<T>(
    operation: "read_review" | "act_task",
    transaction: () => Promise<T>
): Promise<T> {
    try {
        return await transaction();
    } catch (error) {
        const reason = contentionReason(error);
        if (!reason) throw error;
        console.warn("[vantage] retrying transaction after contention", { operation, reason });
    }
    try {
        return await transaction();
    } catch (error) {
        const reason = contentionReason(error);
        if (!reason) throw error;
        console.warn("[vantage] transaction contention persisted", { operation, reason });
        throw new WeeklyReviewConflict("review_temporarily_unavailable", 503);
    }
}
