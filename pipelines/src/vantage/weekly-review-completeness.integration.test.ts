import { describe, expect, it } from "vitest";
import { fitWeeklyReview } from "./weekly-review-fit";

describe("required scalar rewrite routing", () => {
    it.each([
        ["The migration is approved.", "over_limit", "guarded"],
        ["We spoke to Det.", "abbreviation_boundary", "rewrite"],
        ["The report was prepared by.", "incomplete_ending", "rewrite"],
        ["The report was written according to.", "incomplete_ending", "rewrite"],
    ])(
        "routes the original over-limit field to the bounded rewrite: %s",
        (prefix, reason, outcome) => {
            const whyNow =
                prefix +
                " That approval applies only to staging systems " +
                "with the specified control ".repeat(10) +
                ".";
            const raw = {
                headline: "Headline",
                brief: "Brief",
                summary: "Summary",
                keyFigures: [],
                topics: [
                    {
                        title: "Follow up with Dr.",
                        facts: [{ text: "A supported fact", refs: ["source"] }],
                        conflicts: [],
                        unknowns: [],
                        recommendation: null,
                        whyNow,
                        whyItMatters: "Material",
                        decisionQuestion: "Decide?",
                        rationale: "Reason",
                        proposedNextStep: "",
                        proposedOwner: "Atty.",
                        proposedDue: null,
                        helpRequested: null,
                    },
                ],
            };
            const fit = fitWeeklyReview(raw, {
                sources: [{ ref: "source", purpose: "retrieved", text: "Evidence" }],
            });
            expect(fit.scalarRewriteFields).toEqual([
                {
                    path: "$.topics[0].whyNow",
                    limit: 220,
                    value: whyNow,
                    reason,
                },
            ]);
            expect(fit.result).toEqual(raw);
            expect(fit.record.dropped).toEqual([]);
            expect(fit.record.proseFits).toEqual([{ path: "$.topics[0].whyNow", outcome }]);
        }
    );
});
