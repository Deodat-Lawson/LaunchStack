import { weeklyReviewUngroundedNumbers } from "./weekly-review-source-numbers";

/**
 * The numbers in a cited claim (a fact, a conflict, or a key figure without a
 * derivation) that its own cited sources do not state. Every quantity a report
 * shows must be read from the evidence or computed from it by a declared
 * derivation; otherwise only the AI judge could catch an invented one.
 */
export function weeklyReviewUngroundedClaimNumbers(
    text: string,
    refs: readonly unknown[],
    sources: ReadonlyMap<string, { text: string }>
): string[] {
    // Citation refs carry identifiers (`doc:7@v3`), not quantities.
    const masked = [...sources.keys()]
        .sort((a, b) => b.length - a.length)
        .reduce((value, ref) => value.replaceAll(ref, " "), text);
    const cited = refs.flatMap(ref => {
        const source = typeof ref === "string" ? sources.get(ref) : undefined;
        return source ? [source.text] : [];
    });
    return weeklyReviewUngroundedNumbers(masked, cited);
}
