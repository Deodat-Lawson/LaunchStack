import { describe, expect, it } from "vitest";
import {
    fitWeeklyReviewSentences,
    inspectWeeklyReviewSentenceFit,
    weeklyReviewKnownInlineRefs,
    weeklyReviewTextIsComplete,
} from "./weekly-review-sentences";

const refs = new Set(["doc:1@1", "doc:2@2"]);

describe("weekly review scalar sentence boundaries", () => {
    it.each([
        ["We spoke to Det.", "Nguyen about the review."],
        ["We spoke to Gen.", "Nguyen about the review."],
        ["We spoke to Lt.", "Nguyen about the review."],
        ["We spoke to Sgt.", "Nguyen about the review."],
        ["We met on St.", "John Street about the review."],
        ["We met with Sen.", "Smith to review the files."],
        ["The meeting was chaired by Gov.", "Rivera and lasted ten minutes."],
        ["We received an update from Rev.", "Hayes about the meeting."],
        ["We heard from Atty.", "Nguyen before the next review."],
        ["Report submitted by Assoc.", "Prof. Smith during the review."],
        ["The analysis was reviewed by Engr.", "Garcia before publication."],

        ["The document references Ch.", "Two for the remaining details."],
        ["The next point is listed in Sec.", "Four of the attached report."],
        ['The update came from Atty."', "Nguyen before the next review."],
        ["The evidence was checked by J.", "R. Chen during the review."],
        ["The first measured rate was 3.", "14 percent after normalization."],
        ["1.", "Review and reconcile the document before proceeding."],
        ["Step 1.", "Review and reconcile the document before proceeding."],
        ["1.2.", "Review and reconcile the document before proceeding."],
    ])("does not retain %s as a complete sentence", (prefix, continuation) => {
        const text = `${prefix} ${continuation} This is a later sentence.`;
        expect(fitWeeklyReviewSentences(text, prefix.length, refs)).toBeUndefined();
    });

    it.each([
        "We heard from Atty.[doc:1@1]",
        "Report submitted by Assoc.[doc:1@1]",
        "The team is waiting...",
        "The team is waiting…",
        "The team is waiting:",
        "The team is waiting —",
        "The report was prepared by.",
        "The report was written according to.",
        "The review was prepared by the.",
        "The review was prepared with.",
        "The review was delayed because.",
    ])("does not accept an uncertain terminal fragment %s", prefix => {
        expect(
            fitWeeklyReviewSentences(
                `${prefix} The next sentence supplies the details.`,
                prefix.length,
                refs
            )
        ).toBeUndefined();
    });

    it("keeps an earlier complete sentence when the next segment ends in an abbreviation", () => {
        const first = "The review was completed.[doc:1@1]";
        const continuation = "We heard from Atty. Nguyen before the next review.[doc:2@2]";
        expect(
            fitWeeklyReviewSentences(`${first} ${continuation}`, first.length + 24, refs)
        ).toEqual({
            text: first,
            dropped: 1,
            removedRefs: ["doc:2@2"],
        });
    });

    it("retains complete prose containing abbreviations, initials, and decimals", () => {
        const first =
            "Assoc. Prof. J. R. Chen and Atty. Nguyen measured a 3.14 percent change.[doc:1@1]";
        const last = "A different measurement was discarded.[doc:2@2]";
        expect(fitWeeklyReviewSentences(`${first} ${last}`, first.length, refs)).toEqual({
            text: first,
            dropped: 1,
            removedRefs: ["doc:2@2"],
        });
    });

    it("retains a complete numbered sentence without its next item's marker", () => {
        const first = "1. Confirm the recorded scope.";
        const last = "2. Discuss the next two scenarios.";
        expect(fitWeeklyReviewSentences(`${first}\n${last}`, first.length, refs)).toEqual({
            text: first,
            dropped: 1,
            removedRefs: [],
        });
    });

    it("does not interpret an unspaced decimal point as a sentence terminal", () => {
        const text = "The recorded change was 3.14 percent.";
        expect(
            fitWeeklyReviewSentences(text, "The recorded change was 3.".length, refs)
        ).toBeUndefined();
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
    const remainder =
        "The following discussion " + "adds a separate decision for review ".repeat(8) + ".";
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
        expect(fitWeeklyReviewSentences(fragment + " " + remainder, 160, frozen)).toBeUndefined();
    });
    it.each(markers)("preserves complete prose and trim offsets with %s", marker => {
        const first = "The report was prepared by counsel " + marker + ".";
        const last = "Another proposal was discussed.[doc:2@2]";
        expect(weeklyReviewTextIsComplete(first, refs)).toBe(true);
        expect(fitWeeklyReviewSentences(first + " " + last, first.length, refs)).toEqual({
            text: first,
            dropped: 1,
            removedRefs: ["doc:2@2"],
        });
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

it("preserves the rejection reason when Markdown hides an incomplete boundary", () => {
    const before = "The report was prepared by [source](url).";
    const after = "The owner " + "reviewed the material ".repeat(9) + "today.";
    expect(inspectWeeklyReviewSentenceFit(before + " " + after, 160, new Set())).toEqual({
        reason: "incomplete_ending",
    });
});
