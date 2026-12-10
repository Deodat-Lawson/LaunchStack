/**
 * Review proof (Vantage agent-output handling): which model-invented numbers
 * and citations survive the deterministic gates before the LLM judge.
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

describe("numbers the deterministic gates do not check", () => {
    it("accepts a key figure that appears nowhere in the evidence when derivation is null", () => {
        const invented = report({
            keyFigures: [
                { label: "ARR", value: "$9.9M", tone: "positive", refs: [ref], derivation: null },
            ],
        });
        expect(() => validateWeeklyReviewV21(invented, input())).not.toThrow();
        const fit = fitWeeklyReview(invented, input());
        expect((fit.result as WeeklyReviewV21).keyFigures).toEqual(invented.keyFigures);
        expect(fit.record.totalDropped).toBe(0);
    });

    it("rejects the very same figure only if the model volunteers a derivation", () => {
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
        // ...so omitting the arithmetic is the path of least resistance.
    });

    it("accepts invented quantities inside fact text", () => {
        const r = report();
        r.topics[0]!.facts = [{ text: "Revenue grew 340% to $4.2M year over year.", refs: [ref] }];
        expect(() => validateWeeklyReviewV21(r, input())).not.toThrow();
    });
});

describe("hallucinated citations are silently narrowed, not rejected", () => {
    it("keeps the fact text and drops only the unknown ref", () => {
        const r = report();
        r.topics[0]!.facts = [
            {
                text: "The board approved a $2M budget.",
                refs: [ref, "doc:board-minutes@v9"], // the support was supposed to come from here
            },
        ];
        expect(() => validateWeeklyReviewV21(r, input())).toThrow("invalid_source_citation");
        const fit = fitWeeklyReview(r, input());
        const kept = (fit.result as WeeklyReviewV21).topics[0]!.facts[0]!;
        expect(kept).toEqual({ text: "The board approved a $2M budget.", refs: [ref] });
        expect(fit.record.dropped).toEqual([
            { path: "topics[0].facts[0].refs", reason: "invalid_citation_ref", count: 1 },
        ]);
        // After the fit the unsupported claim is now "validly" cited to the finance doc.
        expect(() => validateWeeklyReviewV21(fit.result, input())).not.toThrow();
    });
});
