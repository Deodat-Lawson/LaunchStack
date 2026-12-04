import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { scoreBrief } from "./vantage-brief-score.mjs";

function fixture(text = "The pilot includes 12 accounts. Expansion is not approved.") {
    return {
        brief: {
            report: {
                topics: [
                    {
                        title: "Pilot scope",
                        facts: [{ text: "The pilot includes 12 accounts.", refs: ["s1"] }],
                        conflicts: [],
                    },
                ],
            },
            evidence: {
                inputSnapshot: {
                    sources: [
                        { ref: "s1", text, hash: createHash("sha256").update(text).digest("hex") },
                    ],
                },
            },
        },
        expectedFindings: [
            {
                id: "scope",
                statement: "Pilot has twelve accounts",
                quote: "The pilot includes 12 accounts.",
                groups: [["pilot"], ["12 accounts", "twelve accounts"]],
            },
        ],
    };
}
test("exact cited claim returns exact evidence and complete coverage", () => {
    const result = scoreBrief(fixture());
    assert.equal(result.claims[0].status, "supported");
    assert.equal(result.claims[0].evidence[0].quote, "The pilot includes 12 accounts.");
    assert.equal(result.findings[0].status, "present");
    assert.equal(result.aggregate.faithfulness, 1);
});
test("wrong ref and corrupted source hash are refused", () => {
    const input = fixture();
    input.brief.report.topics[0].facts[0].refs = ["missing"];
    assert.equal(scoreBrief(input).claims[0].reason, "missing_cited_source");
    input.brief.report.topics[0].facts[0].refs = ["s1"];
    input.brief.evidence.inputSnapshot.sources[0].hash = "0".repeat(64);
    assert.equal(scoreBrief(input).claims[0].reason, "source_hash_mismatch");
});
test("fabricated direct quotation cannot pass lexical screening", () => {
    const input = fixture();
    input.brief.report.topics[0].facts[0].text = 'The pilot includes "13 accounts".';
    assert.equal(scoreBrief(input).claims[0].reason, "quote_missing_from_cited_source");
});
test("a changed number or removed negation is unsupported", () => {
    const input = fixture();
    input.brief.report.topics[0].facts[0].text = "The pilot includes 13 accounts.";
    assert.equal(scoreBrief(input).claims[0].status, "unsupported");
    input.brief.report.topics[0].facts[0].text = "Expansion is approved.";
    assert.equal(scoreBrief(input).claims[0].status, "unsupported");
});
test("keeps a decimal in the exact supporting sentence", () => {
    const input = fixture("Retry rate is 2.5%. Expansion is still on hold.");
    input.brief.report.topics[0].facts[0].text = "Retry rate is 2.5%.";
    const [claim] = scoreBrief(input).claims;
    assert.equal(claim.status, "supported");
    assert.equal(claim.evidence[0].quote, "Retry rate is 2.5%.");
});
test("coverage retains gold quotes and distinguishes partial and missed", () => {
    const input = fixture();
    input.expectedFindings.push(
        {
            id: "partial",
            statement: "Pilot has a deadline",
            quote: "Deadline is Friday.",
            groups: [["pilot"], ["Friday"]],
        },
        {
            id: "missed",
            statement: "Security signed",
            quote: "Security signed.",
            groups: [["security"], ["signed"]],
        }
    );
    assert.deepEqual(
        scoreBrief(input).findings.map(finding => finding.status),
        ["present", "partial", "missed"]
    );
    assert.equal(scoreBrief(input).findings[1].quote, "Deadline is Friday.");
});
test("unrelated cited prose requires review and empty evidence has null score", () => {
    const input = fixture("An unrelated report about recruitment.");
    assert.equal(scoreBrief(input).claims[0].status, "needs_review");
    input.brief.report.topics = [];
    assert.equal(scoreBrief(input).aggregate.faithfulness, null);
});
