import type { WeeklyReviewFitRecord, WeeklyReviewFitReason } from "./weekly-review-fit";

const reasons = new Set<WeeklyReviewFitReason>([
    "array_limit",
    "item_string_limit",
    "invalid_citation_ref",
    "unsupported_item",
    "unsupported_derivation_input",
    "topic_without_facts",
]);
const object = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
const count = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;

/** Rebuild only bounded structural diagnostics. Provider text never enters the journal. */
export function sanitizeWeeklyReviewFitRecord(value: unknown): WeeklyReviewFitRecord | undefined {
    const source = object(value);
    if (!source || !Array.isArray(source.dropped) || !count(source.totalDropped)) return undefined;
    const dropped: WeeklyReviewFitRecord["dropped"] = [];
    for (const raw of source.dropped.slice(0, 512)) {
        const item = object(raw);
        if (
            !item ||
            typeof item.path !== "string" ||
            !/^(?:\$\.)?(?:topics|facts|conflicts|unknowns|keyFigures|headline|brief|summary|recommendation|refs)(?:\[\d{1,6}\]|\.(?:facts|conflicts|unknowns|keyFigures|recommendation|refs|text|description|title|call|because|wouldChangeIf))*$/.test(
                item.path
            ) ||
            item.path.length > 180 ||
            !reasons.has(item.reason as WeeklyReviewFitReason) ||
            !count(item.count) ||
            item.count === 0
        )
            continue;
        dropped.push({
            path: item.path,
            reason: item.reason as WeeklyReviewFitReason,
            count: item.count,
        });
    }
    const totals: WeeklyReviewFitRecord["counts"] = {};
    const inputCounts = object(source.counts);
    for (const reason of reasons) {
        const amount = inputCounts?.[reason];
        if (count(amount) && amount > 0) totals[reason] = amount;
    }
    return {
        dropped,
        counts: totals,
        totalDropped: source.totalDropped,
        truncated: source.truncated === true || source.dropped.length > 512,
    };
}
