import {
    WEEKLY_REVIEW_TOPIC_FIT_OUTCOMES,
    weeklyReviewScalarTopicIndex,
    type WeeklyReviewFitRecord,
    type WeeklyReviewFitReason,
} from "./weekly-review-fit";
import { isWeeklyReviewScalarRejectionReason } from "./weekly-review-scalar-reasons";
import {
    WEEKLY_REVIEW_SCALAR_RESPONSE_LIMIT,
    WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT,
    WEEKLY_REVIEW_TEXT_LIMITS,
    weeklyReviewScalarKind,
} from "./weekly-review-text-limits";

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
    "claim_citation_invalid",
    "ungrounded_number",
]);
const index = String.raw`\[\d{1,6}\]`;
const reviewFields = Object.keys(WEEKLY_REVIEW_TEXT_LIMITS.review).join("|");
const figureFields = Object.keys(WEEKLY_REVIEW_TEXT_LIMITS.keyFigure).join("|");
const topicFields = Object.keys(WEEKLY_REVIEW_TEXT_LIMITS.topic).join("|");
const recommendationFields = Object.keys(WEEKLY_REVIEW_TEXT_LIMITS.recommendation).join("|");
const scalarPath = new RegExp(
    String.raw`^\$\.(?:${reviewFields}|keyFigures${index}\.(?:${figureFields})|topics${index}\.(?:${topicFields}|recommendation\.(?:${recommendationFields})))$`
);
const scalarLimit = (path: string) => {
    const limits: Readonly<Record<string, number>> = path.startsWith("$.keyFigures[")
        ? WEEKLY_REVIEW_TEXT_LIMITS.keyFigure
        : path.includes(".recommendation.")
          ? WEEKLY_REVIEW_TEXT_LIMITS.recommendation
          : path.startsWith("$.topics[")
            ? WEEKLY_REVIEW_TEXT_LIMITS.topic
            : WEEKLY_REVIEW_TEXT_LIMITS.review;
    return limits[path.split(".").at(-1)!]!;
};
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
const rewrite = (value: unknown): WeeklyReviewFitRecord["scalarRewrite"] => {
    const item = object(value);
    if (
        !item ||
        typeof item.path !== "string" ||
        item.path.length > 180 ||
        !scalarPath.test(item.path) ||
        (item.status !== "applied" && item.status !== "failed")
    )
        return;
    return {
        path: item.path,
        status: item.status,
        ...(item.status === "failed" && isWeeklyReviewScalarRejectionReason(item.reason)
            ? { reason: item.reason }
            : {}),
    };
};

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
    const scalarRewrite = rewrite(source.scalarRewrite);
    const rawRewrites = Array.isArray(source.scalarRewrites) ? source.scalarRewrites : [];
    const scalarRewrites: NonNullable<WeeklyReviewFitRecord["scalarRewrites"]> = [];
    for (const raw of rawRewrites.slice(0, WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT)) {
        const item = object(raw);
        const safe = rewrite(item);
        if (
            !safe ||
            !item ||
            !count(item.attempt) ||
            item.attempt < 1 ||
            item.attempt > WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT
        )
            continue;
        const topicIndex =
            weeklyReviewScalarTopicIndex(safe.path) !== undefined && count(item.topicIndex)
                ? item.topicIndex
                : undefined;
        scalarRewrites.push({
            ...safe,
            attempt: item.attempt,
            ...(topicIndex !== undefined ? { topicIndex } : {}),
            ...(safe.status === "failed" && item.topicDropped === true && topicIndex !== undefined
                ? { topicDropped: true }
                : {}),
            ...(count(item.followUpOf) &&
            item.followUpOf > 0 &&
            item.followUpOf === item.attempt - 1
                ? { followUpOf: item.followUpOf }
                : {}),
            ...(safe.reason === "over_limit" &&
            count(item.returnedLength) &&
            item.returnedLength > scalarLimit(safe.path) &&
            item.returnedLength <= WEEKLY_REVIEW_SCALAR_RESPONSE_LIMIT
                ? { returnedLength: item.returnedLength }
                : {}),
        });
    }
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
    const rawProseFits = Array.isArray(source.proseFits) ? source.proseFits : [];
    const proseFits: NonNullable<WeeklyReviewFitRecord["proseFits"]> = rawProseFits
        .slice(0, 512)
        .flatMap(raw => {
            const item = object(raw);
            if (
                !item ||
                typeof item.path !== "string" ||
                item.path.length > 180 ||
                !scalarPath.test(item.path) ||
                weeklyReviewScalarKind(item.path.split(".").at(-1)!) !== "sentence" ||
                (item.outcome !== "trimmed" &&
                    item.outcome !== "guarded" &&
                    item.outcome !== "rewrite")
            )
                return [];
            return [{ path: item.path, outcome: item.outcome }];
        });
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
            rawProseFits.length > 512 ||
            rawRewrites.length > WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT ||
            (Array.isArray(source.fitRejections) && source.fitRejections.length > 512),
        ...(fitRejections.length ? { fitRejections } : {}),
        ...(proseFits.length ? { proseFits } : {}),
        ...(topicFits.length ? { topicFits } : {}),
        ...(scalarRewrite ? { scalarRewrite } : {}),
        ...(scalarRewrites.length ? { scalarRewrites } : {}),
        ...(source.summaryRewrite === "applied" || source.summaryRewrite === "failed"
            ? { summaryRewrite: source.summaryRewrite }
            : {}),
    };
}
