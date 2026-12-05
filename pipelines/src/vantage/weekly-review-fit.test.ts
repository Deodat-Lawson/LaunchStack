import { describe, expect, it } from "vitest";
import { fitWeeklyReview } from "./weekly-review-fit";

const input = {
    sources: [
        {
            ref: "required",
            purpose: "workspace-required",
            text: "There are 12 accounts and 3 regions.",
        },
        { ref: "other", purpose: "retrieved", text: "Other evidence." },
        { ref: "watched", purpose: "retrieved", text: "Watched evidence." },
    ],
    priorityRefs: ["watched"],
};
const fact = (text = "A fact", refs = ["other"]) => ({ text, refs });
const topic = (facts: unknown[] = [fact()]) => ({
    title: "Topic",
    facts,
    conflicts: [],
    unknowns: [],
    recommendation: null,
    whyNow: "Now",
    whyItMatters: "Matters",
    decisionQuestion: "Decide?",
    rationale: "Reason",
    proposedNextStep: "",
    proposedOwner: null,
    proposedDue: null,
    helpRequested: null,
});
const report = () => ({
    schemaVersion: "vantage-weekly-review/v2.1",
    headline: "Headline",
    brief: "Brief",
    summary: "Summary",
    keyFigures: [],
    topics: [topic()],
});
const fitted = (raw: unknown) => fitWeeklyReview(raw, input).result as ReturnType<typeof report>;

describe("deterministic weekly review fitting", () => {
    it("records original indexes when item removals precede array overflow", () => {
        const raw = {
            ...report(),
            topics: [
                topic([fact("unsupported", ["missing"])]),
                topic([
                    fact("x".repeat(601)),
                    ...Array.from({ length: 7 }, (_, i) => fact("fact " + i)),
                ]),
                topic(),
                topic(),
                topic(),
            ],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.record.dropped).toEqual([
            { path: "topics[0].facts[0].refs", reason: "invalid_citation_ref", count: 1 },
            { path: "topics[0].facts[0]", reason: "unsupported_item", count: 1 },
            { path: "topics[0]", reason: "topic_without_facts", count: 1 },
            { path: "topics[1].facts[0]", reason: "item_string_limit", count: 1 },
            { path: "topics[1].facts[7]", reason: "array_limit", count: 1 },
            { path: "topics[4]", reason: "array_limit", count: 1 },
        ]);
        expect((fit.result as typeof raw).topics[0]!.facts).toEqual(
            raw.topics[1]!.facts.slice(1, 7)
        );
    });
    it("prioritizes required and watched citations, then distinct refs, then source order", () => {
        const values = [
            fact("ordinary 1"),
            fact("ordinary 2"),
            fact("ordinary 3"),
            fact("ordinary 4"),
            fact("ordinary 5"),
            fact("ordinary 6"),
            fact("watch", ["watched"]),
            fact("required", ["required", "other"]),
        ];
        const raw = { ...report(), topics: [topic(values)] };
        expect(fitted(raw).topics[0]!.facts).toEqual([
            values[0],
            values[1],
            values[2],
            values[3],
            values[6],
            values[7],
        ]);
    });
    it("limits every requested array and drops entire overlong list entries", () => {
        const raw = {
            ...report(),
            keyFigures: Array.from({ length: 5 }, (_, i) => ({
                label: "Count " + i,
                value: "12",
                tone: "neutral",
                refs: ["required"],
                derivation: null,
            })),
            topics: Array.from({ length: 5 }, () => ({
                ...topic([fact("x".repeat(601)), ...Array.from({ length: 8 }, () => fact())]),
                conflicts: Array.from({ length: 7 }, () => fact()),
                unknowns: ["x".repeat(301), ...Array.from({ length: 8 }, (_, i) => "Unknown " + i)],
            })),
        };
        const fit = fitWeeklyReview(raw, input);
        const result = fit.result as typeof raw;
        expect(result.keyFigures).toHaveLength(3);
        expect(result.topics).toHaveLength(3);
        expect(result.topics[0]!.facts).toHaveLength(6);
        expect(result.topics[0]!.conflicts).toHaveLength(4);
        expect(result.topics[0]!.unknowns).toHaveLength(6);
        expect(fit.record.counts.item_string_limit).toBe(10);
    });
    it("returns exact scalar paths for field repair and preserves the text", () => {
        const raw = {
            ...report(),
            headline: "h".repeat(121),
            topics: [{ ...topic(), whyNow: "n".repeat(161) }],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.requiredFields).toEqual(["$.headline", "$.topics[0].whyNow"]);
        expect(fit.result).toEqual(raw);
    });
    it("filters unknown refs while preserving valid ref order and removes unsupported items", () => {
        const raw = {
            ...report(),
            topics: [
                topic([fact("keep", ["other", "missing", "required"]), fact("drop", ["missing"])]),
            ],
        };
        expect(fitted(raw).topics[0]!.facts).toEqual([fact("keep", ["other", "required"])]);
        expect(raw.topics[0]!.facts).toEqual([
            fact("keep", ["other", "missing", "required"]),
            fact("drop", ["missing"]),
        ]);
    });
    it("preserves only the original unsupported recommendation for citation repair", () => {
        const recommendation = {
            call: "Choose",
            because: "Reason",
            wouldChangeIf: "Change",
            confidence: "low",
            refs: ["missing"],
        };
        const raw = { ...report(), topics: [{ ...topic(), recommendation }] };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.requiredFields).toEqual(["$.topics[0].recommendation.refs"]);
        expect((fit.result as typeof raw).topics[0]!.recommendation.refs).toEqual([]);
        expect((fit.repairCandidate as typeof raw).topics[0]!.recommendation).toEqual(
            recommendation
        );
    });
    it("drops derived figures whose input is absent in the exact cited source", () => {
        const figure = (value: number) => ({
            label: "Total",
            value: "12",
            tone: "neutral",
            refs: ["required"],
            derivation: { op: "sum", inputs: [{ ref: "required", value }] },
        });
        const raw = { ...report(), keyFigures: [figure(12), figure(13)] };
        expect(fitted(raw).keyFigures).toEqual([figure(12)]);
    });
    it("leaves arithmetic mismatches for the existing validator", () => {
        const bad = {
            label: "Total",
            value: "99",
            refs: ["required"],
            derivation: { op: "sum", inputs: [{ ref: "required", value: 12 }] },
        };
        expect(fitted({ ...report(), keyFigures: [bad] }).keyFigures).toEqual([bad]);
    });
    it("drops empty topics and reports explicitly when all topics are lost", () => {
        const fit = fitWeeklyReview(
            { ...report(), topics: [topic([fact("drop", ["missing"])])] },
            input
        );
        expect(fit.emptyTopics).toBe(true);
        expect((fit.result as ReturnType<typeof report>).topics).toEqual([]);
        expect(fit.record.counts.topic_without_facts).toBe(1);
    });
    it("preserves kept items, never invents refs and is idempotent", () => {
        const values = [fact("one"), fact("two", ["required"])];
        const raw = { ...report(), topics: [topic(values)] };
        const before = JSON.stringify(raw);
        const first = fitWeeklyReview(raw, input);
        const second = fitWeeklyReview(first.result, input);
        expect(first.result).toEqual(raw);
        expect(JSON.stringify(raw)).toBe(before);
        expect(second.result).toEqual(first.result);
        expect(second.record.totalDropped).toBe(0);
        expect(fitted(raw).topics[0]!.facts[0]).toBe(values[0]);
    });
    it("contains only bounded paths, counts and reason codes in diagnostics", () => {
        const raw = {
            ...report(),
            topics: [topic(Array.from({ length: 600 }, () => fact("secret", ["missing"])))],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.record.dropped.length).toBeLessThanOrEqual(512);
        expect(fit.record.truncated).toBe(true);
        expect(JSON.stringify(fit.record)).not.toContain("secret");
        expect(JSON.stringify(fit.record)).not.toContain("missing");
    });
});
