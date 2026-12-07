import { describe, expect, it } from "vitest";
import { fitWeeklyReview } from "./weekly-review-fit";

describe("required scalar rewrite routing", () => {
    it.each([
        "The migration is approved.",
        "We spoke to Det.",
        "The report was prepared by.",
        "The report was written according to.",
    ])("routes the complete over-limit field to the bounded rewrite: %s", prefix => {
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
                limit: 160,
                value: whyNow,
                reason: "over_limit",
            },
        ]);
        expect(fit.result).toEqual(raw);
        expect(fit.record.dropped).toEqual([]);
    });
});
