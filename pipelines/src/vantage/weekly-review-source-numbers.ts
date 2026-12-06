/** Shared exact numeric-token semantics for fitting, validation and repair. */
export function weeklyReviewSourceContainsNumber(text: string, value: number): boolean {
    return (text.match(/[-+]?\d[\d,]*(?:\.\d+)?/g) ?? []).some(
        token => Number(token.replace(/,/g, "")) === value
    );
}

export const WEEKLY_REVIEW_DERIVATION_OPS = ["sum", "difference", "ratio", "count"] as const;
type DerivationOperation = (typeof WEEKLY_REVIEW_DERIVATION_OPS)[number];

export function isWeeklyReviewDerivationOperation(value: unknown): value is DerivationOperation {
    return WEEKLY_REVIEW_DERIVATION_OPS.some(op => op === value);
}

export function weeklyReviewDerivationMatches(
    op: DerivationOperation,
    values: readonly number[],
    display: string
): boolean {
    const result =
        op === "sum"
            ? values.reduce((a, b) => a + b, 0)
            : op === "difference"
              ? values.slice(1).reduce((a, b) => a - b, values[0]!)
              : op === "ratio"
                ? values[0]! / values[1]!
                : values.length;
    const rendered = Number(display.replace(/[^\d.\-]/g, ""));
    return (
        Number.isFinite(result) && Number.isFinite(rendered) && Math.abs(rendered - result) <= 1e-6
    );
}
