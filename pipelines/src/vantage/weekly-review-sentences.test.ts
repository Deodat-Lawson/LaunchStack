import { describe, expect, it } from "vitest";
import { fitWeeklyReviewSentences } from "./weekly-review-sentences";

const refs = new Set(["doc:1@1", "doc:2@2"]);

describe("weekly review scalar sentence boundaries", () => {
    it.each([
        ["We met with Sen.", "Smith to review the files."],
        ["The meeting was chaired by Gov.", "Rivera and lasted ten minutes."],
        ["We received an update from Rev.", "Hayes about the meeting."],
        ["The evidence was checked by J.", "R. Chen during the review."],
        ["The first measured rate was 3.", "14 percent after normalization."],
        ["1.", "Review and reconcile the document before proceeding."],
        ["Step 1.", "Review and reconcile the document before proceeding."],
        ["1.2.", "Review and reconcile the document before proceeding."],
    ])("does not retain %s as a complete sentence", (prefix, continuation) => {
        const text = `${prefix} ${continuation} This is a later sentence.`;
        expect(fitWeeklyReviewSentences(text, prefix.length, refs)).toBeUndefined();
    });

    it("retains complete prose containing abbreviations, initials, and decimals", () => {
        const first = "Sen. J. R. Chen measured a 3.14 percent change.[doc:1@1]";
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
