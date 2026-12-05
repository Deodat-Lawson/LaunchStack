/** Shared exact numeric-token semantics for fitting, validation and repair. */
export function weeklyReviewSourceContainsNumber(text: string, value: number): boolean {
    return (text.match(/[-+]?\d[\d,]*(?:\.\d+)?/g) ?? []).some(
        token => Number(token.replace(/,/g, "")) === value
    );
}
