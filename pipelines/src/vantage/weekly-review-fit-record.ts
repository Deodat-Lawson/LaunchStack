import {
    WEEKLY_REVIEW_TOPIC_FIT_OUTCOMES,
    type WeeklyReviewFitRecord,
    type WeeklyReviewFitReason,
} from "./weekly-review-fit";
import { isWeeklyReviewScalarRejectionReason } from "./weekly-review-scalar-reasons";
import { WEEKLY_REVIEW_TEXT_LIMITS } from "./weekly-review-text-limits";

const reasons = new Set<WeeklyReviewFitReason>([
    "array_limit",
    "item_string_limit",
    "invalid_citation_ref",
    "unsupported_item",
    "unsupported_derivation_input",
    "invalid_numeric_derivation",
    "topic_without_facts",
    "topic_scalar_rewrite_failed",
    "topic_scalar_rewrite_unavailable",
    "scalar_sentences_dropped",
    "scalar_citations_dropped",
]);
const index = String.raw`\[\d{1,6}\]`;
const reviewFields = Object.keys(WEEKLY_REVIEW_TEXT_LIMITS.review).join("|");
const figureFields = Object.keys(WEEKLY_REVIEW_TEXT_LIMITS.keyFigure).join("|");
const topicFields = Object.keys(WEEKLY_REVIEW_TEXT_LIMITS.topic).join("|");
const recommendationFields = Object.keys(WEEKLY_REVIEW_TEXT_LIMITS.recommendation).join("|");
const scalarPath = new RegExp(
    String.raw`^\$\.(?:${reviewFields}|keyFigures${index}\.(?:${figureFields})|topics${index}\.(?:${topicFields}|recommendation\.(?:${recommendationFields})))$`
);
const scalarCitationPath = new RegExp(
    String.raw`^\$\.(?:keyFigures${index}|topics${index}\.(?:recommendation|(?:facts|conflicts)${index}))\.refs$`
);
const listScalarPath =
    /^(?:\$\.)?topics\[\d{1,6}\]\.(?:(?:facts|conflicts)\[\d{1,6}\]\.text|unknowns\[\d{1,6}\])$/;
const listPath =
    /^(?:\$\.)?(?:topics|facts|conflicts|unknowns|keyFigures|headline|brief|summary|recommendation|refs)(?:\[\d{1,6}\]|\.(?:facts|conflicts|unknowns|keyFigures|recommendation|refs|text|description|title|call|because|wouldChangeIf))*$/;
const object = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
const count = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
const topicOutcomes = new Set<string>(WEEKLY_REVIEW_TOPIC_FIT_OUTCOMES);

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
            item.path.length > 180 ||
            !(item.reason === "scalar_sentences_dropped"
                ? scalarPath.test(item.path) || listScalarPath.test(item.path)
                : item.reason === "scalar_citations_dropped"
                  ? scalarCitationPath.test(item.path)
                  : listPath.test(item.path)) ||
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
    const scalarRewrite = object(source.scalarRewrite);
    const fitRejections = (Array.isArray(source.fitRejections) ? source.fitRejections : [])
        .slice(0, 512)
        .flatMap(raw => {
            const item = object(raw);
            return item &&
                typeof item.path === "string" &&
                item.path.length <= 180 &&
                (scalarPath.test(item.path) || listScalarPath.test(item.path)) &&
                isWeeklyReviewScalarRejectionReason(item.reason)
                ? [{ path: item.path, reason: item.reason }]
                : [];
        });
    const rawTopicFits = Array.isArray(source.topicFits) ? source.topicFits : [];
    const topicFits: NonNullable<WeeklyReviewFitRecord["topicFits"]> = [];
    for (const raw of rawTopicFits.slice(0, 512)) {
        const item = object(raw);
        if (
            !item ||
            !count(item.index) ||
            typeof item.trimmed !== "boolean" ||
            typeof item.outcome !== "string" ||
            !topicOutcomes.has(item.outcome)
        )
            continue;
        topicFits.push({
            index: item.index,
            trimmed: item.trimmed,
            outcome: item.outcome as (typeof WEEKLY_REVIEW_TOPIC_FIT_OUTCOMES)[number],
        });
    }
    return {
        dropped,
        counts: totals,
        totalDropped: source.totalDropped,
        truncated:
            source.truncated === true ||
            source.dropped.length > 512 ||
            rawTopicFits.length > 512 ||
            (Array.isArray(source.fitRejections) && source.fitRejections.length > 512),
        ...(fitRejections.length ? { fitRejections } : {}),
        ...(topicFits.length ? { topicFits } : {}),
        ...(scalarRewrite &&
        typeof scalarRewrite.path === "string" &&
        scalarRewrite.path.length <= 180 &&
        scalarPath.test(scalarRewrite.path) &&
        (scalarRewrite.status === "applied" || scalarRewrite.status === "failed")
            ? {
                  scalarRewrite: {
                      path: scalarRewrite.path,
                      status: scalarRewrite.status,
                      ...(scalarRewrite.status === "failed" &&
                      isWeeklyReviewScalarRejectionReason(scalarRewrite.reason)
                          ? { reason: scalarRewrite.reason }
                          : {}),
                  },
              }
            : {}),
        ...(source.summaryRewrite === "applied" || source.summaryRewrite === "failed"
            ? { summaryRewrite: source.summaryRewrite }
            : {}),
    };
}
