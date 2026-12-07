import {
    isWeeklyReviewDerivationOperation,
    weeklyReviewDerivationMatches,
    weeklyReviewSourceNumber,
} from "./weekly-review-source-numbers";
import type { WeeklyReviewScalarRejectionReason } from "./weekly-review-scalar-reasons";
import { weeklyReviewKnownInlineRefs } from "./weekly-review-sentences";
import {
    WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT,
    WEEKLY_REVIEW_TEXT_LIMITS,
} from "./weekly-review-text-limits";

export type WeeklyReviewFitReason =
    | "array_limit"
    | "item_string_limit"
    | "invalid_citation_ref"
    | "unsupported_item"
    | "unsupported_derivation_input"
    | "invalid_numeric_derivation"
    | "topic_without_facts"
    | "topic_scalar_rewrite_failed"
    | "topic_scalar_rewrite_unavailable"
    | "scalar_sentences_dropped"
    | "scalar_citations_dropped";
export interface WeeklyReviewFitRecord {
    dropped: { path: string; reason: WeeklyReviewFitReason; count: number }[];
    counts: Partial<Record<WeeklyReviewFitReason, number>>;
    totalDropped: number;
    truncated: boolean;
    summaryRewrite?: "applied" | "failed";
    fitRejections?: { path: string; reason: WeeklyReviewScalarRejectionReason }[];
    topicFits?: WeeklyReviewTopicFit[];
    scalarRewrite?: {
        path: string;
        status: "applied" | "failed";
        reason?: WeeklyReviewScalarRejectionReason;
    };
    scalarRewrites?: (NonNullable<WeeklyReviewFitRecord["scalarRewrite"]> & {
        attempt: number;
        topicDropped?: true;
        topicIndex?: number;
    })[];
}
export const WEEKLY_REVIEW_TOPIC_FIT_OUTCOMES = [
    "kept",
    "rewrite_applied",
    "rewrite_failed",
    "dropped_rewrite_failed",
    "dropped_rewrite_unavailable",
    "dropped_no_facts",
    "dropped_array_limit",
] as const;
interface WeeklyReviewTopicFit {
    index: number;
    trimmed: boolean;
    outcome: (typeof WEEKLY_REVIEW_TOPIC_FIT_OUTCOMES)[number];
}

export function weeklyReviewScalarTopicIndex(path: string): number | undefined {
    const match = /^\$\.topics\[(\d+)\]\./.exec(path);
    return match ? Number(match[1]) : undefined;
}
export interface WeeklyReviewFitInput {
    sources: readonly { ref: string; text: string; purpose: string }[];
    priorityRefs?: readonly string[];
}
export interface WeeklyReviewFitResult {
    result: unknown;
    record: WeeklyReviewFitRecord;
    requiredFields: string[];
    scalarRewriteFields: {
        path: string;
        limit: number;
        value: string;
        reason: WeeklyReviewScalarRejectionReason;
    }[];
    emptyTopics: boolean;
    topicIndexes: number[];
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
/** Bound lists by removing whole entries. Oversized scalars remain intact for rewrite. */
export function fitWeeklyReview(raw: unknown, input: WeeklyReviewFitInput): WeeklyReviewFitResult {
    const record: WeeklyReviewFitRecord = {
        dropped: [],
        counts: {},
        totalDropped: 0,
        truncated: false,
    };
    const requiredFields: string[] = [];
    const scalarRewriteFields: WeeklyReviewFitResult["scalarRewriteFields"] = [];
    let topicIndexes: number[] = [];
    const originalRecommendationRefs = new Map<object, unknown>();
    const sources = new Map(input.sources.map(source => [source.ref, source]));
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
    const reject = (path: string, reason: WeeklyReviewScalarRejectionReason) => {
        const rejections = (record.fitRejections ??= []);
        if (rejections.length < 512) rejections.push({ path, reason });
        else record.truncated = true;
    };
    const oversizedFields = (
        entry: Record<string, unknown>,
        path: string,
        limits: Readonly<Record<string, number>>
    ): WeeklyReviewFitResult["scalarRewriteFields"] =>
        Object.entries(limits).flatMap(([key, limit]) => {
            const value = entry[key];
            return typeof value === "string" && value.trim().length > limit
                ? [{ path: path + "." + key, limit, value, reason: "over_limit" as const }]
                : [];
        });
    const queueFields = (fields: WeeklyReviewFitResult["scalarRewriteFields"]) => {
        for (const field of fields) {
            requiredFields.push(field.path);
            scalarRewriteFields.push(field);
            reject(field.path, field.reason);
        }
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
        const values: NonNullable<ReturnType<typeof weeklyReviewSourceNumber>>[] = [];
        const refs = strings(entry.refs);
        for (const rawInput of derivation.inputs) {
            const item = object(rawInput);
            if (!item || typeof item.ref !== "string" || typeof item.value !== "number")
                return "unsupported_derivation_input";
            const source = sources.get(item.ref);
            const value = source && weeklyReviewSourceNumber(source.text, item.value);
            if (!refs.includes(item.ref) || !value) return "unsupported_derivation_input";
            values.push(value);
        }
        if (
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
    const byPriority = (
        a: { value: unknown; index: number },
        b: { value: unknown; index: number }
    ) => {
        const [aPriority, aRefs] = score(a.value);
        const [bPriority, bRefs] = score(b.value);
        return bPriority - aPriority || bRefs - aRefs || a.index - b.index;
    };
    const limitArray = (
        values: unknown[],
        maximum: number,
        path: string,
        originalIndexes: readonly number[],
        onDrop?: (index: number) => void,
        preferred?: ReadonlySet<number>
    ) => {
        if (values.length <= maximum) return values;
        const selected = new Set(
            values
                .map((value, index) => ({ index, value }))
                .sort(
                    (a, b) =>
                        Number(preferred?.has(b.index) ?? false) -
                            Number(preferred?.has(a.index) ?? false) || byPriority(a, b)
                )
                .slice(0, maximum)
                .map(item => item.index)
        );
        return values.filter((_value, index) => {
            if (selected.has(index)) return true;
            drop(path + "[" + originalIndexes[index] + "]", "array_limit");
            onDrop?.(originalIndexes[index]!);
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
            if (entry) {
                entry = cleanRefs(entry, itemPath);
                if (Array.isArray(entry.refs) && entry.refs.length === 0) {
                    drop(itemPath, "unsupported_item");
                    return;
                }
            }
            if (stringLimit !== undefined) {
                const text = typeof value === "string" ? value : entry?.text;
                if (typeof text === "string" && text.trim().length > stringLimit) {
                    drop(itemPath, "item_string_limit");
                    reject("$." + itemPath + (entry ? ".text" : ""), "over_limit");
                    return;
                }
            }
            if (entry) {
                if (path === "keyFigures") {
                    const issue = derivationIssue(entry);
                    if (issue) {
                        drop(itemPath, issue);
                        reject("$." + itemPath + ".value", "numeric");
                        return;
                    }
                    const tooLong = oversizedFields(
                        entry,
                        "$." + itemPath,
                        WEEKLY_REVIEW_TEXT_LIMITS.keyFigure
                    );
                    if (tooLong.length) {
                        drop(itemPath, "item_string_limit");
                        for (const field of tooLong) reject(field.path, field.reason);
                        return;
                    }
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
            topicIndexes,
            emptyTopics: false,
        };
    const result = { ...original };
    queueFields(oversizedFields(original, "$", WEEKLY_REVIEW_TEXT_LIMITS.review));
    const topicFields = (topic: Record<string, unknown>, path: string) => {
        const recommendation = object(topic.recommendation);
        return [
            ...oversizedFields(topic, path, WEEKLY_REVIEW_TEXT_LIMITS.topic),
            ...(recommendation
                ? oversizedFields(
                      recommendation,
                      path + ".recommendation",
                      WEEKLY_REVIEW_TEXT_LIMITS.recommendation
                  )
                : []),
        ];
    };
    result.keyFigures = items(result.keyFigures, 3, "keyFigures");
    if (Array.isArray(result.topics)) {
        const topics: unknown[] = [];
        const originalIndexes: number[] = [];
        const topicFits: WeeklyReviewTopicFit[] = [];
        if (result.topics.length) record.topicFits = topicFits;
        result.topics.forEach((value, index) => {
            const fit: WeeklyReviewTopicFit = { index, trimmed: false, outcome: "kept" };
            if (topicFits.length < 512) topicFits.push(fit);
            else record.truncated = true;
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
                fit.outcome = "dropped_no_facts";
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
        const retained = new Set(originalIndexes);
        const feasible = new Set<number>();
        if (topics.length > 3) {
            // Keep room for already fitting topics if other candidates
            // would exhaust the review's bounded rewrite allowance.
            let available = WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT - scalarRewriteFields.length;
            const ranked = topics.map((value, index) => ({ value, index })).sort(byPriority);
            const ready: number[] = [];
            for (const { value, index } of ranked) {
                const topic = object(value);
                if (!topic) continue;
                const blockers = topicFields(topic, `$.topics[${index}]`).length;
                if (!blockers) {
                    ready.push(index);
                    feasible.add(index);
                } else if (blockers <= available) {
                    feasible.add(index);
                    available -= blockers;
                }
            }
            const firstReady = ready[0];
            if (
                firstReady !== undefined &&
                !ranked
                    .filter(item => feasible.has(item.index))
                    .slice(0, 3)
                    .some(item => ready.includes(item.index))
            ) {
                const lowestSelected = ranked.filter(item => feasible.has(item.index))[2]!;
                feasible.delete(lowestSelected.index);
            }
        }
        result.topics = limitArray(
            topics,
            3,
            "topics",
            originalIndexes,
            index => {
                retained.delete(index);
                const fit = topicFits[index];
                if (fit) fit.outcome = "dropped_array_limit";
            },
            feasible
        );
        topicIndexes = [...retained];
    }
    let repairCandidate: unknown;
    if (Array.isArray(result.topics)) {
        const fittedTopics = result.topics.map((value: unknown, index) => {
            const topic = object(value);
            if (!topic) return { fitted: value, repair: value };
            const path = "$.topics[" + index + "]";
            queueFields(topicFields(topic, path));
            const recommendation = object(topic.recommendation);
            if (
                !recommendation ||
                !Array.isArray(recommendation.refs) ||
                recommendation.refs.length
            )
                return { fitted: topic, repair: topic };
            requiredFields.push(path + ".recommendation.refs");
            return {
                fitted: topic,
                repair: {
                    ...topic,
                    recommendation: {
                        ...recommendation,
                        refs: originalRecommendationRefs.get(topic) ?? recommendation.refs,
                    },
                },
            };
        });
        result.topics = fittedTopics.map(topic => topic.fitted);
        if (fittedTopics.some(topic => topic.repair !== topic.fitted))
            repairCandidate = { ...result, topics: fittedTopics.map(topic => topic.repair) };
        const ranks = new Map(
            fittedTopics
                .map(({ fitted: value }, index) => ({ value, index }))
                .sort(byPriority)
                .map(({ index }, rank) => [index, rank])
        );
        const rank = (path: string) => ranks.get(weeklyReviewScalarTopicIndex(path) ?? -1) ?? -1;
        scalarRewriteFields.sort((a, b) => rank(a.path) - rank(b.path));
    }
    return {
        result,
        record,
        requiredFields,
        scalarRewriteFields,
        topicIndexes,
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
