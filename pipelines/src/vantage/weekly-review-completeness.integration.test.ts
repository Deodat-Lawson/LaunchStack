import { describe, expect, it } from "vitest";
import { fitWeeklyReview } from "./weekly-review-fit";

describe("required scalar completion routing", () => {
    it.each([
        "We spoke to Det.",
        "The report was prepared by.",
        "The report was written according to.",
    ])("routes an incomplete retained prefix to the bounded rewrite: %s", prefix => {
        const whyNow =
            prefix + " Nguyen supplied the details " + "before the review ".repeat(12) + ".";
        const raw = {
            headline: "Headline",
            brief: "Brief",
            summary: "Summary",
            keyFigures: [],
            topics: [
                {
                    title: "Topic",
                    facts: [{ text: "A supported fact", refs: ["source"] }],
                    conflicts: [],
                    unknowns: [],
                    recommendation: null,
                    whyNow,
                    whyItMatters: "Material",
                    decisionQuestion: "Decide?",
                    rationale: "Reason",
                    proposedNextStep: "",
                    proposedOwner: null,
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
                limit: 160,
                value: whyNow,
                reason: prefix.endsWith("Det.") ? "abbreviation_boundary" : "incomplete_ending",
            },
        ]);
        expect((fit.result as typeof raw).topics[0]!.whyNow).toBe(whyNow);
    });
});
