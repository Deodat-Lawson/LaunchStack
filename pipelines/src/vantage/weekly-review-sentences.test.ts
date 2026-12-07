import { describe, expect, it } from "vitest";
import {
    weeklyReviewSentenceRejection,
    weeklyReviewKnownInlineRefs,
    weeklyReviewTextIsComplete,
} from "./weekly-review-sentences";

const refs = new Set(["doc:1@1", "doc:2@2"]);

describe("weekly review scalar completion reasons", () => {
    it.each([
        ["We spoke to Det.", "abbreviation_boundary"],
        ["We spoke to Gen.", "abbreviation_boundary"],
        ["We met on St.", "abbreviation_boundary"],
        ["The analysis was reviewed by Engr.", "abbreviation_boundary"],
        ["The next point is listed in Sec.", "abbreviation_boundary"],
        ['The update came from Atty."', "abbreviation_boundary"],
        ["The evidence was checked by J.", "abbreviation_boundary"],
        ["We heard from Atty.[doc:1@1]", "abbreviation_boundary"],
        ["The team is waiting...", "incomplete_ending"],
        ["The team is waiting…", "incomplete_ending"],
        ["The team is waiting:", "incomplete_ending"],
        ["The team is waiting —", "incomplete_ending"],
        ["The report was prepared by.", "incomplete_ending"],
        ["The report was written according to.", "incomplete_ending"],
        ["The review was prepared by the.", "incomplete_ending"],
        ["The review was delayed because.", "incomplete_ending"],
    ])("reports the final rejection for %s", (text, reason) => {
        expect(weeklyReviewSentenceRejection(text, refs)).toBe(reason);
    });
});

describe("weekly review final scalar completeness", () => {
    it.each(["Det.", "Gen.", "Lt.", "Sgt.", "St.", "A.B.", "Atty.", "Assoc."])(
        "rejects an ambiguous capitalized ending %s",
        abbreviation =>
            expect(weeklyReviewTextIsComplete("We spoke to " + abbreviation)).toBe(false)
    );
    it.each([
        "by",
        "to",
        "the",
        "or",
        "has",
        "would",
        "is",
        "with",
        "according to",
        "can't",
        "wouldn't",
    ])("rejects a final incomplete function word %s", ending => {
        expect(weeklyReviewTextIsComplete("The report was prepared " + ending + ".")).toBe(false);
        expect(
            weeklyReviewTextIsComplete("The report was prepared " + ending + ".[doc:1@1]", refs)
        ).toBe(false);
    });
    it.each([
        "The report was prepared by Nguyen.",
        "The company has completed the review.",
        "What should the owner decide?",
        "Keep expansion paused",
        "Do not expand yet.",
        "A report from Lt. Nguyen confirms readiness.",
        "Assoc. Prof. J. R. Chen and Atty. Nguyen measured a 3.14 percent change.",
        "1. Confirm the recorded scope.",
        "The recorded value is 3.14.",
        "The total is zero.",
        "The next milestone is release sign-off.",
        "The owner has a Follow-Up.",
    ])("permits completed prose and scalar phrases %s", text =>
        expect(weeklyReviewTextIsComplete(text)).toBe(true)
    );
});

describe("completion checks with inline markers", () => {
    const ref = "doc:1@1";
    const frozen = new Set([ref]);
    const markers = [
        "[doc:1@1]",
        "[[doc:1@1]]",
        "doc:1@1",
        "<sup>[doc:1@1]</sup>",
        "(doc:1@1)",
        "([doc:1@1])",
        "([[doc:1@1]])",
        "( ([doc:1@1]) )",
        "(doc:1@1, doc:2@2)",
        "[doc:1@1], [doc:2@2]",
        "[[doc:1@1]]; [doc:2@2]",
        "([doc:1@1]); (doc:2@2)",
        "[source](url), [doc:2@2]",
        "[doc:1@1](https://x.invalid)",
        "[source](url)",
        "[source](https://x.invalid/report_(final))",
        "[source](https://x.invalid/report_(version_(final)))",
        String.raw`[source](https://x.invalid/report_\(final\))`,
    ];
    it.each(markers)("rejects dangling attribution before %s", marker => {
        const fragment = "The report was prepared by " + marker + ".";
        expect(weeklyReviewTextIsComplete(fragment, frozen)).toBe(false);
        expect(weeklyReviewTextIsComplete(fragment)).toBe(false);
    });
    it.each(markers)("preserves complete attribution with %s", marker => {
        const complete = "The report was prepared by counsel " + marker + ".";
        expect(weeklyReviewTextIsComplete(complete, refs)).toBe(true);
        expect(weeklyReviewTextIsComplete(complete)).toBe(true);
    });
    it("preserves sentence punctuation outside the citation group", () => {
        expect(
            weeklyReviewSentenceRejection("The report is available [doc:1@1], [doc:2@2];", refs)
        ).toBe("incomplete_ending");
    });
    it("keeps frozen-ref attribution separate from display stripping", () => {
        expect(
            weeklyReviewKnownInlineRefs(
                "([doc:1@1]) [doc:2@2](url) [doc:missing@1] [source](url)",
                refs
            )
        ).toEqual(["doc:1@1", "doc:2@2"]);
    });
    it("preserves a named attribution and its citation", () => {
        expect(
            weeklyReviewTextIsComplete("The report was prepared by **counsel** [doc:1@1].", frozen)
        ).toBe(true);
        expect(weeklyReviewTextIsComplete("The report was prepared by (counsel).")).toBe(true);
    });
    it("preserves incomplete-link text when stripping display links", () => {
        expect(weeklyReviewTextIsComplete("[source](url The report was prepared by.")).toBe(false);
    });
});

it("preserves the rejection reason when Markdown hides an incomplete ending", () => {
    expect(weeklyReviewSentenceRejection("The report was prepared by [source](url).")).toBe(
        "incomplete_ending"
    );
});
