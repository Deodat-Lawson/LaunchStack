import {
    isWeeklyReviewDerivationOperation,
    weeklyReviewDerivationMatches,
    weeklyReviewSourceContainsNumber,
} from "./weekly-review-source-numbers";
import { fitWeeklyReviewSentences, weeklyReviewKnownInlineRefs } from "./weekly-review-sentences";
import { WEEKLY_REVIEW_TEXT_LIMITS } from "./weekly-review-text-limits";

export type WeeklyReviewFitReason =
    | "array_limit"
    | "item_string_limit"
    | "invalid_citation_ref"
    | "unsupported_item"
    | "unsupported_derivation_input"
    | "invalid_numeric_derivation"
    | "topic_without_facts"
    | "scalar_sentences_dropped"
    | "scalar_citations_dropped";
export interface WeeklyReviewFitRecord {
    dropped: { path: string; reason: WeeklyReviewFitReason; count: number }[];
    counts: Partial<Record<WeeklyReviewFitReason, number>>;
    totalDropped: number;
    truncated: boolean;
    summaryRewrite?: "applied" | "failed";
    scalarRewrite?: { path: string; status: "applied" | "failed" };
}
export interface WeeklyReviewFitInput {
    sources: readonly { ref: string; text: string; purpose: string }[];
    priorityRefs?: readonly string[];
}
export interface WeeklyReviewFitResult {
    result: unknown;
    record: WeeklyReviewFitRecord;
    requiredFields: string[];
    scalarRewriteFields: { path: string; limit: number; value: string }[];
    emptyTopics: boolean;
    repairCandidate?: unknown;
}
const object = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((ref): ref is string => typeof ref === "string") : [];
const derivationRefs = (entry: Record<string, unknown>): string[] => {
    const inputs = object(entry.derivation)?.inputs;
    if (!Array.isArray(inputs)) return [];
    return inputs.flatMap(input => {
        const ref = object(input)?.ref;
        return typeof ref === "string" ? [ref] : [];
    });
};
function refsAfterScalarRemoval(
    entry: Record<string, unknown>,
    removed: ReadonlySet<string>,
    frozenRefs: ReadonlySet<string>
): unknown[] | undefined {
    if (!Array.isArray(entry.refs)) return undefined;
    const retained = new Set([
        ...Object.values(entry).flatMap(value =>
            typeof value === "string" ? weeklyReviewKnownInlineRefs(value, frozenRefs) : []
        ),
        ...derivationRefs(entry),
    ]);
    return (entry.refs as unknown[]).filter(
        ref => typeof ref !== "string" || !removed.has(ref) || retained.has(ref)
    );
}
/** Fit oversized fields and lists by deletion, preserving the retained prose and sources. */
export function fitWeeklyReview(raw: unknown, input: WeeklyReviewFitInput): WeeklyReviewFitResult {
    const record: WeeklyReviewFitRecord = {
        dropped: [],
        counts: {},
        totalDropped: 0,
        truncated: false,
    };
    const requiredFields: string[] = [];
    const scalarRewriteFields: WeeklyReviewFitResult["scalarRewriteFields"] = [];
    const originalRecommendationRefs = new Map<object, unknown>();
    const sources = new Map(input.sources.map(source => [source.ref, source]));
    const frozenRefs = new Set(sources.keys());
    const priority = new Set([
        ...(input.priorityRefs ?? []),
        ...input.sources
            .filter(source =>
                ["company-architecture", "workspace-required"].includes(source.purpose)
            )
            .map(source => source.ref),
    ]);
    const drop = (path: string, reason: WeeklyReviewFitReason, count = 1) => {
        record.counts[reason] = (record.counts[reason] ?? 0) + count;
        record.totalDropped += count;
        if (record.dropped.length < 512) record.dropped.push({ path, reason, count });
        else record.truncated = true;
    };
    const fields = (
        entry: Record<string, unknown>,
        path: string,
        limits: Readonly<Record<string, number>>
    ) => {
        let fitted = entry;
        const shortened: { path: string; dropped: number }[] = [];
        const removedInlineRefs = new Set<string>();
        for (const [key, limit] of Object.entries(limits)) {
            const value = entry[key];
            if (typeof value !== "string" || value.trim().length <= limit) continue;
            const fieldPath = path + "." + key;
            // A retained figure's required value must pass arithmetic after its rewrite.
            const fit =
                key === "value" && derivationIssue(entry) === "invalid_numeric_derivation"
                    ? undefined
                    : fitWeeklyReviewSentences(value, limit, frozenRefs);
            if (!fit) {
                requiredFields.push(fieldPath);
                scalarRewriteFields.push({ path: fieldPath, limit, value });
                continue;
            }
            if (fitted === entry) fitted = { ...entry };
            fitted[key] = fit.text;
            shortened.push({ path: fieldPath, dropped: fit.dropped });
            for (const ref of fit.removedRefs) removedInlineRefs.add(ref);
        }
        if (removedInlineRefs.size > 0 && Array.isArray(entry.refs)) {
            // Preserve refs used by sibling fields and derivations.
            const refs = refsAfterScalarRemoval(fitted, removedInlineRefs, frozenRefs)!;
            if (refs.length < entry.refs.length) {
                if (refs.length === 0) {
                    requiredFields.push(...shortened.map(item => item.path));
                    return entry;
                }
                fitted.refs = refs;
                drop(path + ".refs", "scalar_citations_dropped", entry.refs.length - refs.length);
            }
        }
        for (const item of shortened) drop(item.path, "scalar_sentences_dropped", item.dropped);
        return fitted;
    };
    const cleanRefs = (entry: Record<string, unknown>, path: string) => {
        if (!Array.isArray(entry.refs)) return entry;
        const refs = entry.refs.filter(ref => typeof ref === "string" && sources.has(ref));
        if (refs.length === entry.refs.length) return entry;
        drop(path + ".refs", "invalid_citation_ref", entry.refs.length - refs.length);
        return { ...entry, refs };
    };
    const derivationIssue = (entry: Record<string, unknown>) => {
        const derivation = object(entry.derivation);
        if (!derivation || !Array.isArray(derivation.inputs)) return;
        const values: number[] = [];
        const refs = strings(entry.refs);
        for (const rawInput of derivation.inputs) {
            const item = object(rawInput);
            if (!item || typeof item.ref !== "string" || typeof item.value !== "number")
                return "unsupported_derivation_input";
            const source = sources.get(item.ref);
            if (
                !refs.includes(item.ref) ||
                !source ||
                !weeklyReviewSourceContainsNumber(source.text, item.value)
            )
                return "unsupported_derivation_input";
            values.push(item.value);
        }
        if (
            values.length &&
            isWeeklyReviewDerivationOperation(derivation.op) &&
            typeof entry.value === "string" &&
            !weeklyReviewDerivationMatches(derivation.op, values, entry.value)
        )
            return "invalid_numeric_derivation";
    };
    const score = (value: unknown): [number, number] => {
        const entry = object(value);
        const refs = new Set(entry ? strings(entry.refs) : []);
        if (entry && Array.isArray(entry.facts)) {
            for (const fact of entry.facts)
                for (const ref of strings(object(fact)?.refs)) refs.add(ref);
            for (const conflict of Array.isArray(entry.conflicts) ? entry.conflicts : [])
                for (const ref of strings(object(conflict)?.refs)) refs.add(ref);
            for (const ref of strings(object(entry.recommendation)?.refs)) refs.add(ref);
        }
        return [[...refs].some(ref => priority.has(ref)) ? 1 : 0, refs.size];
    };
    const limitArray = (
        values: unknown[],
        maximum: number,
        path: string,
        originalIndexes: readonly number[]
    ) => {
        if (values.length <= maximum) return values;
        const selected = new Set(
            values
                .map((value, index) => ({ index, score: score(value) }))
                .sort(
                    (a, b) =>
                        b.score[0] - a.score[0] || b.score[1] - a.score[1] || a.index - b.index
                )
                .slice(0, maximum)
                .map(item => item.index)
        );
        return values.filter((_value, index) => {
            if (selected.has(index)) return true;
            drop(path + "[" + originalIndexes[index] + "]", "array_limit");
            return false;
        });
    };
    const items = (rawItems: unknown, maximum: number, path: string, stringLimit?: number) => {
        if (!Array.isArray(rawItems)) return rawItems;
        const kept: unknown[] = [];
        const originalIndexes: number[] = [];
        rawItems.forEach((value, index) => {
            const itemPath = path + "[" + index + "]";
            let entry = object(value);
            const text = typeof value === "string" ? value : entry?.text;
            if (
                stringLimit !== undefined &&
                typeof text === "string" &&
                text.trim().length > stringLimit
            ) {
                drop(itemPath, "item_string_limit");
                return;
            }
            if (entry) {
                entry = cleanRefs(entry, itemPath);
                if (Array.isArray(entry.refs) && entry.refs.length === 0) {
                    drop(itemPath, "unsupported_item");
                    return;
                }
                const issue = derivationIssue(entry);
                const oversizedRequiredValue =
                    issue === "invalid_numeric_derivation" &&
                    path === "keyFigures" &&
                    typeof entry.value === "string" &&
                    entry.value.trim().length > WEEKLY_REVIEW_TEXT_LIMITS.keyFigure.value;
                if (issue && !oversizedRequiredValue) {
                    drop(itemPath, issue);
                    return;
                }
            }
            kept.push(entry ?? value);
            originalIndexes.push(index);
        });
        return limitArray(kept, maximum, path, originalIndexes);
    };
    const original = object(raw);
    if (!original)
        return {
            result: raw,
            record,
            requiredFields,
            scalarRewriteFields,
            emptyTopics: false,
        };
    const result = { ...fields(original, "$", WEEKLY_REVIEW_TEXT_LIMITS.review) };
    result.keyFigures = items(result.keyFigures, 3, "keyFigures");
    if (Array.isArray(result.keyFigures))
        result.keyFigures = result.keyFigures.map((value: unknown, index) => {
            const figure = object(value);
            return figure
                ? fields(figure, "$.keyFigures[" + index + "]", WEEKLY_REVIEW_TEXT_LIMITS.keyFigure)
                : value;
        });
    if (Array.isArray(result.topics)) {
        const topics: unknown[] = [];
        const originalIndexes: number[] = [];
        result.topics.forEach((value, index) => {
            const entry = object(value);
            if (!entry) {
                topics.push(value);
                originalIndexes.push(index);
                return;
            }
            const path = "topics[" + index + "]";
            const topic: Record<string, unknown> = {
                ...entry,
                facts: items(entry.facts, 6, path + ".facts", 600),
                conflicts: items(entry.conflicts, 4, path + ".conflicts", 600),
                unknowns: items(entry.unknowns, 6, path + ".unknowns", 300),
            };
            if (Array.isArray(topic.facts) && topic.facts.length === 0) {
                drop(path, "topic_without_facts");
                return;
            }
            const recommendation = object(topic.recommendation);
            if (recommendation) {
                originalRecommendationRefs.set(topic, recommendation.refs);
                topic.recommendation = cleanRefs(recommendation, path + ".recommendation");
            }
            topics.push(topic);
            originalIndexes.push(index);
        });
        result.topics = limitArray(topics, 3, "topics", originalIndexes);
    }
    let repairCandidate: unknown;
    if (Array.isArray(result.topics)) {
        const fittedTopics = result.topics.map((value: unknown, index) => {
            const topic = object(value);
            if (!topic) return { fitted: value, repair: value };
            const path = "$.topics[" + index + "]";
            const fittedTopic = fields(topic, path, WEEKLY_REVIEW_TEXT_LIMITS.topic);
            const recommendation = object(topic.recommendation);
            if (!recommendation) return { fitted: fittedTopic, repair: fittedTopic };
            const fittedRecommendation = fields(
                recommendation,
                path + ".recommendation",
                WEEKLY_REVIEW_TEXT_LIMITS.recommendation
            );
            const fitted =
                fittedRecommendation === recommendation
                    ? fittedTopic
                    : { ...fittedTopic, recommendation: fittedRecommendation };
            if (!Array.isArray(fittedRecommendation.refs) || fittedRecommendation.refs.length)
                return { fitted, repair: fitted };
            requiredFields.push(path + ".recommendation.refs");
            return {
                fitted,
                repair: {
                    ...fitted,
                    recommendation: {
                        ...fittedRecommendation,
                        refs: originalRecommendationRefs.get(topic) ?? fittedRecommendation.refs,
                    },
                },
            };
        });
        result.topics = fittedTopics.map(topic => topic.fitted);
        if (fittedTopics.some(topic => topic.repair !== topic.fitted))
            repairCandidate = { ...result, topics: fittedTopics.map(topic => topic.repair) };
    }
    return {
        result,
        record,
        requiredFields,
        scalarRewriteFields,
        emptyTopics: Array.isArray(result.topics) && result.topics.length === 0,
        ...(repairCandidate ? { repairCandidate } : {}),
    };
}

/** Patch one fitted scalar and prune only citations exclusive to the removed prose. */
export function applyWeeklyReviewScalarRewrite(
    draft: unknown,
    path: string,
    text: string,
    frozenRefs: ReadonlySet<string>,
    record?: WeeklyReviewFitRecord
): unknown {
    const root = object(draft);
    if (!root) throw Error("scalar_rewrite_invalid_path");
    const parsed =
        /^\$\.(?:(headline|brief|summary)|(keyFigures|topics)\[(\d+)\]\.(?:(recommendation)\.)?([a-zA-Z]+))$/.exec(
            path
        );
    if (!parsed) throw Error("scalar_rewrite_invalid_path");
    const [, reviewField, collection, rawIndex, recommendation, nestedField] = parsed;
    const key = reviewField ?? nestedField!;
    const allowed = reviewField
        ? WEEKLY_REVIEW_TEXT_LIMITS.review
        : collection === "keyFigures"
          ? WEEKLY_REVIEW_TEXT_LIMITS.keyFigure
          : recommendation
            ? WEEKLY_REVIEW_TEXT_LIMITS.recommendation
            : WEEKLY_REVIEW_TEXT_LIMITS.topic;
    if (!Object.hasOwn(allowed, key) || (recommendation && collection !== "topics"))
        throw Error("scalar_rewrite_invalid_path");
    const copy = structuredClone(root);
    let entry = copy;
    if (collection) {
        const entries = copy[collection];
        const selected = Array.isArray(entries) ? object(entries[Number(rawIndex)]) : undefined;
        const nested = recommendation ? object(selected?.recommendation) : selected;
        if (!nested) throw Error("scalar_rewrite_invalid_path");
        entry = nested;
    }
    const original = entry[key];
    if (typeof original !== "string") throw Error("scalar_rewrite_invalid_path");
    entry[key] = text;
    if (Array.isArray(entry.refs)) {
        const removed = new Set(weeklyReviewKnownInlineRefs(original, frozenRefs));
        const refs = refsAfterScalarRemoval(entry, removed, frozenRefs)!;
        if (!refs.length) throw Error("scalar_rewrite_unsupported_field");
        const removedCount = entry.refs.length - refs.length;
        entry.refs = refs;
        if (record && removedCount) {
            record.counts.scalar_citations_dropped =
                (record.counts.scalar_citations_dropped ?? 0) + removedCount;
            record.totalDropped += removedCount;
            if (record.dropped.length < 512)
                record.dropped.push({
                    path: path.slice(0, path.lastIndexOf(".")) + ".refs",
                    reason: "scalar_citations_dropped",
                    count: removedCount,
                });
            else record.truncated = true;
        }
    }
    return copy;
}
