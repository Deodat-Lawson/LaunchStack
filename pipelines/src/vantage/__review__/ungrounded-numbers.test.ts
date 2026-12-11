/**
 * Regression (durability review V6): model-invented numbers and citations are
 * stopped by the deterministic gates, not left for the LLM judge. A key figure
 * must be stated by a cited source or carry a derivation; every number in a
 * fact must be stated by one of its cited sources; and a fact that cited an
 * unknown source is dropped rather than kept on its remaining refs.
 *
 *   cd pipelines && npx vitest run src/vantage/__review__/ungrounded-numbers.test.ts
 */
import { describe, expect, it } from "vitest";
import { fitWeeklyReview } from "../weekly-review-fit";
import {
    validateWeeklyReviewV21,
    type WeeklyReviewInput,
    type WeeklyReviewV21,
} from "../weekly-review-v21";

const ref = "doc:finance@v1";
const input = (): WeeklyReviewInput => ({
    candidateId: "candidate-1",
    week: "2026-11-09",
    asOf: "2026-11-09T12:00:00Z",
    role: "finance",
    mandatoryCoverage: { required: 1, included: 1 },
    sources: [
        {
            ref,
            version: "v1",
            hash: "a".repeat(64),
            purpose: "workspace-required",
            title: "Finance",
            // The only quantities in the evidence:
            text: "Revenue is 12000. Cost is 3000. Alice proposed review on 2026-11-10.",
        },
    ],
});
const report = (overrides: Partial<WeeklyReviewV21> = {}): WeeklyReviewV21 => ({
    schemaVersion: "vantage-weekly-review/v2.1",
    headline: "Approve the expansion budget.",
    brief: "Approve the budget this week.",
    summary: "Revenue supports the plan.",
    keyFigures: [],
    topics: [
        {
            title: "Approve the budget",
            facts: [{ text: "Revenue is 12000.", refs: [ref] }],
            conflicts: [],
            whyItMatters: "It funds the plan",
            whyNow: "The review was proposed",
            decisionQuestion: "Approve the budget?",
            rationale: "Revenue supports it",
            recommendation: null,
            proposedNextStep: "",
            unknowns: [],
            proposedOwner: null,
            proposedDue: null,
            helpRequested: null,
        },
    ],
    ...overrides,
});

describe("numbers the deterministic gates check", () => {
    it("rejects a key figure that appears nowhere in the cited evidence when derivation is null", () => {
        const invented = report({
            keyFigures: [
                { label: "ARR", value: "$9.9M", tone: "positive", refs: [ref], derivation: null },
            ],
        });
        expect(() => validateWeeklyReviewV21(invented, input())).toThrow("ungrounded_number");
        const fit = fitWeeklyReview(invented, input());
        expect((fit.result as WeeklyReviewV21).keyFigures).toEqual([]);
        expect(fit.record.dropped).toEqual([
            { path: "keyFigures[0]", reason: "ungrounded_number", count: 1 },
        ]);
        expect(() => validateWeeklyReviewV21(fit.result, input())).not.toThrow();
    });

    it("keeps a key figure a cited source states, in any written form", () => {
        for (const value of ["12000", "12,000", "$12k", "12 thousand"]) {
            const stated = report({
                keyFigures: [
                    { label: "Revenue", value, tone: "neutral", refs: [ref], derivation: null },
                ],
            });
            expect(() => validateWeeklyReviewV21(stated, input())).not.toThrow();
            expect(fitWeeklyReview(stated, input()).record.totalDropped).toBe(0);
        }
    });

    it("still rejects the same figure when the model declares an unsupported derivation", () => {
        const declared = report({
            keyFigures: [
                {
                    label: "ARR",
                    value: "$9.9M",
                    tone: "positive",
                    refs: [ref],
                    derivation: { op: "sum", inputs: [{ value: 9_900_000, ref }] },
                },
            ],
        });
        expect(() => validateWeeklyReviewV21(declared, input())).toThrow(
            "unsupported_derivation_input"
        );
    });

    it("rejects invented quantities inside fact text", () => {
        const r = report();
        r.topics[0]!.facts = [
            { text: "Revenue is 12000.", refs: [ref] },
            { text: "Revenue grew 340% to $4.2M year over year.", refs: [ref] },
        ];
        expect(() => validateWeeklyReviewV21(r, input())).toThrow("ungrounded_number");
        const fit = fitWeeklyReview(r, input());
        expect((fit.result as WeeklyReviewV21).topics[0]!.facts).toEqual([
            { text: "Revenue is 12000.", refs: [ref] },
        ]);
        expect(fit.record.dropped).toEqual([
            { path: "topics[0].facts[1]", reason: "ungrounded_number", count: 1 },
        ]);
    });

    it("accepts fact numbers its cited source states, including dates and inline refs", () => {
        const r = report();
        r.topics[0]!.facts = [
            { text: `Revenue is $12,000 and cost is 3,000 [${ref}].`, refs: [ref] },
            { text: "Alice proposed a review on 2026-11-10.", refs: [ref] },
            { text: "Q3 planning is open.", refs: [ref] },
        ];
        expect(() => validateWeeklyReviewV21(r, input())).not.toThrow();
        expect(fitWeeklyReview(r, input()).record.totalDropped).toBe(0);
    });
});

describe("hallucinated citations drop the claim", () => {
    it("drops a fact that cited an unknown source instead of keeping it on the remaining ref", () => {
        const r = report();
        r.topics[0]!.facts = [
            { text: "Revenue is 12000.", refs: [ref] },
            {
                text: "The board approved the budget.",
                refs: [ref, "doc:board-minutes@v9"], // the support was supposed to come from here
            },
        ];
        expect(() => validateWeeklyReviewV21(r, input())).toThrow("invalid_source_citation");
        const fit = fitWeeklyReview(r, input());
        expect((fit.result as WeeklyReviewV21).topics[0]!.facts).toEqual([
            { text: "Revenue is 12000.", refs: [ref] },
        ]);
        expect(fit.record.dropped).toEqual([
            { path: "topics[0].facts[1].refs", reason: "invalid_citation_ref", count: 1 },
            { path: "topics[0].facts[1]", reason: "claim_citation_invalid", count: 1 },
        ]);
        expect(() => validateWeeklyReviewV21(fit.result, input())).not.toThrow();
    });
});
