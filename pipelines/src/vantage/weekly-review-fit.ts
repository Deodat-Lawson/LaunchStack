import { weeklyReviewSourceContainsNumber } from "./weekly-review-source-numbers";

export type WeeklyReviewFitReason =
    | "array_limit"
    | "item_string_limit"
    | "invalid_citation_ref"
    | "unsupported_item"
    | "unsupported_derivation_input"
    | "topic_without_facts";
export interface WeeklyReviewFitRecord {
    dropped: { path: string; reason: WeeklyReviewFitReason; count: number }[];
    counts: Partial<Record<WeeklyReviewFitReason, number>>;
    totalDropped: number;
    truncated: boolean;
}
export interface WeeklyReviewFitInput {
    sources: readonly { ref: string; text: string; purpose: string }[];
    priorityRefs?: readonly string[];
}
export interface WeeklyReviewFitResult {
    result: unknown;
    record: WeeklyReviewFitRecord;
    requiredFields: string[];
    emptyTopics: boolean;
    repairCandidate?: unknown;
}
const object = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((ref): ref is string => typeof ref === "string") : [];
const topicLimits: Readonly<Record<string, number>> = {
    title: 200,
    whyItMatters: 800,
    whyNow: 160,
    decisionQuestion: 500,
    rationale: 600,
    proposedNextStep: 600,
    proposedOwner: 120,
    helpRequested: 500,
};
const recommendationLimits: Readonly<Record<string, number>> = {
    call: 140,
    because: 240,
    wouldChangeIf: 160,
};

/** Remove unsupported or oversized list entries without rewriting any retained prose. */
export function fitWeeklyReview(raw: unknown, input: WeeklyReviewFitInput): WeeklyReviewFitResult {
    const record: WeeklyReviewFitRecord = {
        dropped: [],
        counts: {},
        totalDropped: 0,
        truncated: false,
    };
    const requiredFields: string[] = [];
    const originalRecommendations = new Map<object, unknown>();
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
    const fields = (
        entry: Record<string, unknown>,
        path: string,
        limits: Readonly<Record<string, number>>
    ) => {
        for (const [key, limit] of Object.entries(limits)) {
            const value = entry[key];
            if (typeof value === "string" && value.trim().length > limit)
                requiredFields.push(path ? "$." + path + "." + key : "$." + key);
        }
    };
    const cleanRefs = (entry: Record<string, unknown>, path: string) => {
        if (!Array.isArray(entry.refs)) return entry;
        const refs = entry.refs.filter(ref => typeof ref === "string" && sources.has(ref));
        if (refs.length === entry.refs.length) return entry;
        drop(path + ".refs", "invalid_citation_ref", entry.refs.length - refs.length);
        return { ...entry, refs };
    };
    const invalidInputs = (entry: Record<string, unknown>) => {
        const derivation = object(entry.derivation);
        if (!derivation || !Array.isArray(derivation.inputs)) return false;
        return derivation.inputs.some(rawInput => {
            const item = object(rawInput);
            if (!item || typeof item.ref !== "string" || typeof item.value !== "number")
                return true;
            const source = sources.get(item.ref);
            return (
                !strings(entry.refs).includes(item.ref) ||
                !source ||
                !weeklyReviewSourceContainsNumber(source.text, item.value)
            );
        });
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
                if (invalidInputs(entry)) {
                    drop(itemPath, "unsupported_derivation_input");
                    return;
                }
            }
            kept.push(entry ?? value);
            originalIndexes.push(index);
        });
        return limitArray(kept, maximum, path, originalIndexes);
    };
    const original = object(raw);
    if (!original) return { result: raw, record, requiredFields, emptyTopics: false };
    const result = { ...original };
    fields(result, "", { headline: 120, brief: 300, summary: 1200 });
    result.keyFigures = items(result.keyFigures, 3, "keyFigures");
    if (Array.isArray(result.keyFigures))
        result.keyFigures.forEach((value, index) => {
            const figure = object(value);
            if (figure) fields(figure, "keyFigures[" + index + "]", { label: 32, value: 64 });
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
                originalRecommendations.set(topic, recommendation);
                topic.recommendation = cleanRefs(recommendation, path + ".recommendation");
            }
            topics.push(topic);
            originalIndexes.push(index);
        });
        result.topics = limitArray(topics, 3, "topics", originalIndexes);
    }
    let repairCandidate: unknown;
    if (Array.isArray(result.topics)) {
        const repairTopics = result.topics.map((value: unknown, index) => {
            const topic = object(value);
            if (!topic) return value;
            const path = "topics[" + index + "]";
            fields(topic, path, topicLimits);
            const recommendation = object(topic.recommendation);
            if (!recommendation) return value;
            fields(recommendation, path + ".recommendation", recommendationLimits);
            if (Array.isArray(recommendation.refs) && recommendation.refs.length === 0) {
                requiredFields.push("$." + path + ".recommendation.refs");
                return {
                    ...topic,
                    recommendation: originalRecommendations.get(topic) ?? recommendation,
                };
            }
            return value;
        });
        if (requiredFields.some(path => path.endsWith(".recommendation.refs")))
            repairCandidate = { ...result, topics: repairTopics };
    }
    return {
        result,
        record,
        requiredFields,
        emptyTopics: Array.isArray(result.topics) && result.topics.length === 0,
        ...(repairCandidate ? { repairCandidate } : {}),
    };
}
