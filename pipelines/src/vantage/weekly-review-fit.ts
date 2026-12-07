import {
    isWeeklyReviewDerivationOperation,
    weeklyReviewDerivationMatches,
    weeklyReviewSourceNumber,
} from "./weekly-review-source-numbers";
import type { WeeklyReviewScalarRejectionReason } from "./weekly-review-scalar-reasons";
import {
    inspectWeeklyReviewSentenceFit,
    weeklyReviewKnownInlineRefs,
} from "./weekly-review-sentences";
import { WEEKLY_REVIEW_TEXT_LIMITS, weeklyReviewScalarKind } from "./weekly-review-text-limits";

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
    let topicIndexes: number[] = [];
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
    const reject = (path: string, reason: WeeklyReviewScalarRejectionReason) => {
        const rejections = (record.fitRejections ??= []);
        if (rejections.length < 512) rejections.push({ path, reason });
        else record.truncated = true;
    };
    const planFields = (
        entry: Record<string, unknown>,
        path: string,
        limits: Readonly<Record<string, number>>,
        keepScopeQualifiers = false
    ) => {
        let fitted = entry;
        const shortened: {
            path: string;
            dropped: number;
            limit: number;
            value: string;
        }[] = [];
        const rejected: WeeklyReviewFitResult["scalarRewriteFields"] = [];
        const removedInlineRefs = new Set<string>();
        for (const [key, limit] of Object.entries(limits)) {
            const value = entry[key];
            if (typeof value !== "string" || value.trim().length <= limit) continue;
            const fieldPath = path + "." + key;
            const sentence = weeklyReviewScalarKind(key) === "sentence";
            const attempt =
                sentence || weeklyReviewScalarTopicIndex(fieldPath) !== undefined
                    ? inspectWeeklyReviewSentenceFit(value, limit, frozenRefs, keepScopeQualifiers)
                    : { reason: "over_limit" as const, fit: undefined };
            if (!attempt.fit) {
                rejected.push({
                    path: fieldPath,
                    limit,
                    value,
                    reason: sentence ? attempt.reason : "over_limit",
                });
                continue;
            }
            const fit = attempt.fit;
            if (fitted === entry) fitted = { ...entry };
            fitted[key] = fit.text;
            shortened.push({ path: fieldPath, dropped: fit.dropped, limit, value });
            for (const ref of fit.removedRefs) removedInlineRefs.add(ref);
        }
        let removedCitationCount = 0;
        const unfitWithoutReferences: WeeklyReviewFitResult["scalarRewriteFields"] = [];
        if (removedInlineRefs.size > 0 && Array.isArray(entry.refs)) {
            // Preserve refs used by sibling fields and derivations.
            const refs = refsAfterScalarRemoval(fitted, removedInlineRefs, frozenRefs)!;
            if (!refs.length && entry.refs.length) {
                for (const { path, limit, value } of shortened)
                    unfitWithoutReferences.push({ path, limit, value, reason: "schema" });
                return {
                    fitted: entry,
                    shortened: [],
                    rejected,
                    unfitWithoutReferences,
                    removedCitationCount,
                };
            }
            if (refs.length < entry.refs.length) {
                fitted.refs = refs;
                removedCitationCount = entry.refs.length - refs.length;
            }
        }
        return { fitted, shortened, rejected, unfitWithoutReferences, removedCitationCount };
    };
    const applyFields = (plan: ReturnType<typeof planFields>, path: string) => {
        for (const field of plan.rejected) {
            requiredFields.push(field.path);
            scalarRewriteFields.push(field);
            reject(field.path, field.reason);
        }
        for (const field of plan.unfitWithoutReferences) {
            requiredFields.push(field.path);
            reject(field.path, field.reason);
            if (weeklyReviewScalarTopicIndex(field.path) !== undefined)
                scalarRewriteFields.push(field);
        }
        if (plan.removedCitationCount)
            drop(path + ".refs", "scalar_citations_dropped", plan.removedCitationCount);
        for (const item of plan.shortened)
            drop(item.path, "scalar_sentences_dropped", item.dropped);
        return plan.fitted;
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
                const fieldPath = "$." + itemPath;
                if (typeof value === "string" && value.trim().length > stringLimit) {
                    const attempt = inspectWeeklyReviewSentenceFit(
                        value,
                        stringLimit,
                        frozenRefs,
                        true
                    );
                    if (!attempt.fit) {
                        drop(itemPath, "item_string_limit");
                        reject(fieldPath, attempt.reason);
                        return;
                    }
                    drop(fieldPath, "scalar_sentences_dropped", attempt.fit.dropped);
                    value = attempt.fit.text;
                } else if (entry) {
                    const planned = planFields(entry, fieldPath, { text: stringLimit }, true);
                    if (planned.rejected.length || planned.unfitWithoutReferences.length) {
                        drop(itemPath, "item_string_limit");
                        for (const field of planned.rejected) reject(field.path, field.reason);
                        for (const field of planned.unfitWithoutReferences)
                            reject(field.path, field.reason);
                        return;
                    }
                    entry = applyFields(planned, fieldPath);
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
                    const figure = entry;
                    const tooLong = Object.entries(WEEKLY_REVIEW_TEXT_LIMITS.keyFigure).filter(
                        ([field, cap]) => {
                            const text = figure[field];
                            return typeof text === "string" && text.trim().length > cap;
                        }
                    );
                    if (tooLong.length) {
                        drop(itemPath, "item_string_limit");
                        for (const [field] of tooLong)
                            reject("$." + itemPath + "." + field, "over_limit");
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
    const result = {
        ...applyFields(planFields(original, "$", WEEKLY_REVIEW_TEXT_LIMITS.review), "$"),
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
            // Keep room for topics that already fit. At most one topic can
            // consume the bounded rewrite, regardless of the priority ranks.
            let slotAvailable = !scalarRewriteFields.length;
            const ranked = topics.map((value, index) => ({ value, index })).sort(byPriority);
            for (const { value, index } of ranked) {
                const topic = object(value);
                if (!topic) continue;
                const path = `$.topics[${index}]`;
                const scalar = planFields(topic, path, WEEKLY_REVIEW_TEXT_LIMITS.topic, true);
                const recommendation = object(topic.recommendation);
                const nested =
                    recommendation &&
                    planFields(
                        recommendation,
                        path + ".recommendation",
                        WEEKLY_REVIEW_TEXT_LIMITS.recommendation,
                        true
                    );
                const blockers =
                    scalar.rejected.length +
                    scalar.unfitWithoutReferences.length +
                    (nested ? nested.rejected.length + nested.unfitWithoutReferences.length : 0);
                if (!blockers) feasible.add(index);
                else if (blockers === 1 && slotAvailable) {
                    feasible.add(index);
                    slotAvailable = false;
                }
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
            const fit = record.topicFits?.[topicIndexes[index]!];
            const plan = planFields(topic, path, WEEKLY_REVIEW_TEXT_LIMITS.topic, true);
            const fittedTopic = applyFields(plan, path);
            if (fit && plan.shortened.length) fit.trimmed = true;
            const recommendation = object(topic.recommendation);
            if (!recommendation) return { fitted: fittedTopic, repair: fittedTopic };
            const recommendationPath = path + ".recommendation";
            const recommendationPlan = planFields(
                recommendation,
                recommendationPath,
                WEEKLY_REVIEW_TEXT_LIMITS.recommendation,
                true
            );
            const fittedRecommendation = applyFields(recommendationPlan, recommendationPath);
            if (fit && recommendationPlan.shortened.length) fit.trimmed = true;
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
