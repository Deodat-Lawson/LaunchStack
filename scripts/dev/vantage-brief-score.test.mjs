import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRelayJudge, scoreBrief, scoreBriefWithJudge } from "./vantage-brief-score.mjs";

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

function semanticFixture(text, claim) {
    const input = fixture(text);
    input.brief.report.topics[0].facts[0].text = claim;
    input.expectedFindings = [];
    return input;
}

function supportedJudge(quote, ref = "s1") {
    return async request => ({
        verdicts: request.items.map(item => ({
            id: item.id,
            status: "supported",
            reason: "The cited excerpt entails the claim.",
            evidence: [{ ref, quote }],
        })),
    });
}

test("semantic judging accepts paraphrase and returns the actual supporting excerpt", async () => {
    const text = "A dozen accounts joined the evaluation. Twelve accounts remain enabled.";
    const input = semanticFixture(text, "The evaluation currently includes 12 enabled accounts.");
    const score = await scoreBriefWithJudge(input, { judge: supportedJudge(text) });
    assert.equal(score.claims[0].status, "supported");
    assert.equal(score.claims[0].evidence[0].quote, text);
    assert.equal(score.schemaVersion, "vantage-semantic-brief-score/v2");
});

test("several cited excerpts can jointly support a multi-clause paraphrase", async () => {
    const input = semanticFixture(
        "The trial includes six accounts.",
        "Six accounts participate and expansion awaits approval."
    );
    input.brief.evidence.inputSnapshot.sources.push({
        ref: "s2",
        text: "Permission to expand is pending.",
        hash: createHash("sha256").update("Permission to expand is pending.").digest("hex"),
    });
    input.brief.report.topics[0].facts[0].refs.push("s2");
    const score = await scoreBriefWithJudge(input, {
        judge: async request => ({
            verdicts: [
                {
                    id: request.items[0].id,
                    status: "supported",
                    reason: "Both clauses follow from the cited sources.",
                    evidence: [
                        { ref: "s1", quote: "The trial includes six accounts." },
                        { ref: "s2", quote: "Permission to expand is pending." },
                    ],
                },
            ],
        }),
    });
    assert.equal(score.claims[0].status, "supported");
    assert.equal(score.claims[0].evidence.length, 2);
});

test("a judge's numeric mistake and direct negation mistake are refused", async () => {
    let input = semanticFixture(
        "The pilot includes 12 accounts.",
        "The pilot includes 13 accounts."
    );
    let score = await scoreBriefWithJudge(input, {
        judge: supportedJudge("The pilot includes 12 accounts."),
    });
    assert.equal(score.claims[0].status, "unsupported");
    assert.equal(score.claims[0].reason, "numeric_value_missing_from_supporting_evidence");
    input = semanticFixture("Expansion is not approved.", "Expansion is approved.");
    score = await scoreBriefWithJudge(input, {
        judge: supportedJudge("Expansion is not approved."),
    });
    assert.equal(score.claims[0].reason, "direct_negation_contradiction");
});

test("claim requests contain only cited sources and exclude manual coverage material", async () => {
    const input = semanticFixture("A trial is underway.", "An evaluation has begun.");
    input.brief.evidence.inputSnapshot.sources.push({ ref: "private", text: "UNRELATED SECRET" });
    input.expectedFindings = fixture().expectedFindings;
    const requests = [];
    await scoreBriefWithJudge(input, {
        judge: async request => {
            requests.push(request);
            return {
                verdicts: request.items.map(item => ({
                    id: item.id,
                    status: request.kind === "claims" ? "supported" : "missed",
                    reason: "Evidence comparison.",
                    evidence:
                        request.kind === "claims"
                            ? [{ ref: "s1", quote: "A trial is underway." }]
                            : [],
                })),
            };
        },
    });
    assert.equal(requests[0].kind, "claims");
    assert.equal(requests[0].items[0].sources.length, 1);
    assert(!JSON.stringify(requests[0]).includes("UNRELATED SECRET"));
    assert(!JSON.stringify(requests[0]).includes(input.expectedFindings[0].statement));
});

test("fabricated, uncited, and absent supporting quotes fail validation", async () => {
    const input = semanticFixture("A trial is underway.", "An evaluation has begun.");
    await assert.rejects(
        scoreBriefWithJudge(input, { judge: supportedJudge("The trial is finished.") }),
        /judge_evidence_not_exact/
    );
    await assert.rejects(
        scoreBriefWithJudge(input, { judge: supportedJudge("A trial is underway.", "unrelated") }),
        /judge_evidence_not_exact/
    );
    await assert.rejects(
        scoreBriefWithJudge(input, {
            judge: async request => ({
                verdicts: [
                    {
                        id: request.items[0].id,
                        status: "supported",
                        reason: "Trust me.",
                        evidence: [],
                    },
                ],
            }),
        }),
        /judge_support_requires_evidence/
    );
});

test("invalid registry claims and invented direct quotations never reach a judge", async () => {
    const input = semanticFixture("A trial is underway.", 'The trial is "universally approved".');
    let calls = 0;
    const judge = async () => {
        calls++;
        throw Error("unexpected_call");
    };
    const score = await scoreBriefWithJudge(input, { judge });
    assert.equal(calls, 0);
    assert.equal(score.claims[0].reason, "quote_missing_from_cited_source");
    input.brief.report.topics[0].facts[0].text = "A trial is underway.";
    input.brief.evidence.inputSnapshot.sources[0].hash = "corrupted";
    const invalid = await scoreBriefWithJudge(input, { judge });
    assert.equal(calls, 0);
    assert.equal(invalid.claims[0].reason, "source_hash_mismatch");
});

test("duplicate verdicts and omitted verdicts fail without producing a partial score", async () => {
    const input = semanticFixture("A trial is underway.", "An evaluation has begun.");
    await assert.rejects(
        scoreBriefWithJudge(input, { judge: async () => ({ verdicts: [] }) }),
        /invalid_judge_verdict_count/
    );
    input.brief.report.topics[0].facts.push({ text: "A trial is underway.", refs: ["s1"] });
    await assert.rejects(
        scoreBriefWithJudge(input, {
            judge: async request => ({
                verdicts: [
                    ...Array.from({ length: 2 }, () => ({
                        id: request.items[0].id,
                        status: "needs_review",
                        reason: "Ambiguous.",
                        evidence: [],
                    })),
                ],
            }),
        }),
        /invalid_judge_verdict/
    );
});

test("semantic coverage quotes the report and preserves partial and missed findings", async () => {
    const input = fixture();
    const score = await scoreBriefWithJudge(input, {
        judge: async request => ({
            verdicts: request.items.map(item => ({
                id: item.id,
                status: request.kind === "claims" ? "supported" : "present",
                reason: "Equivalent meaning.",
                evidence: [
                    {
                        ref: request.kind === "claims" ? "s1" : "topics.0",
                        quote: "The pilot includes 12 accounts.",
                    },
                ],
            })),
        }),
    });
    assert.equal(score.findings[0].status, "present");
    assert.equal(score.aggregate.coverage, 1);
    assert.equal(score.provenance.calls.length, 2);
    assert.match(score.provenance.inputHash, /^[a-f0-9]{64}$/);
});

test("relay calls once, retains usage and refuses a truncated response", async () => {
    let calls = 0;
    let finish = "stop";
    const judge = createRelayJudge({
        url: "http://127.0.0.1:8080/v1/chat/completions",
        model: "fixture-model",
        apiKey: "synthetic",
        fetch: async (_url, init) => {
            calls++;
            const body = JSON.parse(init.body);
            assert.equal(body.response_format.type, "json_object");
            assert.equal(body.messages[0].role, "system");
            assert.equal(body.temperature, 0);
            assert.equal(body.max_tokens, 6000);
            assert.equal(Object.hasOwn(body, "max_completion_tokens"), false);
            assert.equal(Object.hasOwn(body, "reasoning_effort"), false);
            return Response.json({
                id: "request-1",
                model: "fixture-model",
                usage: { prompt_tokens: 10, completion_tokens: 3 },
                choices: [{ finish_reason: finish, message: { content: '{"verdicts":[]}' } }],
            });
        },
    });
    const result = await judge({ system: "synthetic", kind: "claims", items: [] });
    assert.equal(result.requestId, "request-1");
    assert.equal(result.usage.prompt_tokens, 10);
    finish = "length";
    await assert.rejects(
        judge({ system: "synthetic", kind: "claims", items: [] }),
        /judge_response_incomplete/
    );
    assert.equal(calls, 2);
});

test("Azure Luna uses its supported completion cap and low reasoning effort", async () => {
    let calls = 0;
    const judge = createRelayJudge({
        url: "http://127.0.0.1:8080/v1/chat/completions",
        model: "gpt-6-luna",
        apiKey: "synthetic",
        fetch: async (_url, init) => {
            calls++;
            const body = JSON.parse(init.body);
            assert.equal(body.model, "gpt-6-luna");
            assert.equal(body.max_completion_tokens, 6000);
            assert.equal(body.reasoning_effort, "low");
            assert.equal(Object.hasOwn(body, "temperature"), false);
            assert.equal(Object.hasOwn(body, "max_tokens"), false);
            assert.equal(body.stream, false);
            assert.deepEqual(body.response_format, { type: "json_object" });
            return Response.json({
                id: "request-azure-1",
                model: "gpt-6-luna",
                usage: { prompt_tokens: 10, completion_tokens: 3 },
                choices: [{ finish_reason: "stop", message: { content: '{"verdicts":[]}' } }],
            });
        },
    });
    const result = await judge({ system: "synthetic", kind: "claims", items: [] });
    assert.equal(result.requestId, "request-azure-1");
    assert.equal(calls, 1);
});

test("labeled selections materialize separate exact fragments with intervening context available", async () => {
    const text =
        "Mira owns the release. Recruiting is scheduled separately. Jonah must obtain rollback approval.";
    const input = semanticFixture(
        text,
        "Mira owns the release and Jonah must obtain rollback approval."
    );
    const score = await scoreBriefWithJudge(input, {
        judge: async request => {
            const source = request.items[0].sources[0];
            assert.equal(source.text, text);
            assert.deepEqual(source.excerpts, [
                { excerptId: "s0-e0", quote: "Mira owns the release." },
                { excerptId: "s0-e1", quote: "Recruiting is scheduled separately." },
                { excerptId: "s0-e2", quote: "Jonah must obtain rollback approval." },
            ]);
            return {
                verdicts: [
                    {
                        id: request.items[0].id,
                        status: "supported",
                        reason: "Both selected clauses are explicit.",
                        evidence: [{ excerptId: "s0-e0" }, { excerptId: "s0-e2" }],
                    },
                ],
            };
        },
    });
    assert.deepEqual(score.claims[0].evidence, [
        { ref: "s1", excerptId: "s0-e0", quote: "Mira owns the release." },
        { ref: "s1", excerptId: "s0-e2", quote: "Jonah must obtain rollback approval." },
    ]);
    assert.equal(score.claims[0].status, "supported");
});

test("report coverage uses labeled exact passages and source refs stay claim-scoped", async () => {
    const input = fixture();
    input.brief.evidence.inputSnapshot.sources.push({
        ref: "unrelated",
        text: "Expansion is approved.",
    });
    const score = await scoreBriefWithJudge(input, {
        judge: async request => {
            const source =
                request.kind === "claims" ? request.items[0].sources[0] : request.passages[0];
            const excerpt = source.excerpts.find(
                item => item.quote === "The pilot includes 12 accounts."
            );
            assert(excerpt);
            return {
                verdicts: request.items.map(item => ({
                    id: item.id,
                    status: request.kind === "claims" ? "supported" : "present",
                    reason: "Explicit excerpt.",
                    evidence: [{ excerptId: excerpt.excerptId }],
                })),
            };
        },
    });
    assert.equal(score.findings[0].evidence[0].quote, "The pilot includes 12 accounts.");
    assert.equal(score.aggregate.coverage, 1);
    input.expectedFindings = [];
    await assert.rejects(
        scoreBriefWithJudge(input, {
            judge: async request => ({
                verdicts: [
                    {
                        id: request.items[0].id,
                        status: "supported",
                        reason: "Unrelated source.",
                        evidence: [{ excerptId: "s1-e0" }],
                    },
                ],
            }),
        }),
        /judge_evidence_invalid_excerpt_id/
    );
});

test("invented labels and mixed or unknown proof fields are rejected", async () => {
    const input = semanticFixture(
        "The pilot includes 12 accounts.",
        "The pilot includes 12 accounts."
    );
    for (const excerptId of ["s0-e20", "S0-e0", "s1-e0", "p0-e0", "", 0, null]) {
        await assert.rejects(
            scoreBriefWithJudge(input, {
                judge: async request => ({
                    verdicts: [
                        {
                            id: request.items[0].id,
                            status: "supported",
                            reason: "Invalid selection.",
                            evidence: [{ excerptId }],
                        },
                    ],
                }),
            }),
            /judge_evidence_invalid_excerpt_id/
        );
    }
    for (const proof of [
        { excerptId: "s0-e0", quote: "The pilot includes 99 accounts." },
        { excerptId: "s0-e0", ref: "foreign" },
        { ref: "s1", excerptIndex: 0 },
        { ref: "s1", index: 0 },
    ]) {
        await assert.rejects(
            scoreBriefWithJudge(input, {
                judge: async request => ({
                    verdicts: [
                        {
                            id: request.items[0].id,
                            status: "supported",
                            reason: "Ambiguous selection.",
                            evidence: [proof],
                        },
                    ],
                }),
            }),
            /judge_evidence_mixed_or_unknown_fields/
        );
    }
});

test("excerpt labels resolve canonical refs from the claim's supplied allowlist", async () => {
    const input = semanticFixture("The trial is underway.", "The evaluation has begun.");
    input.brief.evidence.inputSnapshot.sources.push({
        ref: "canonical-second",
        text: "The evaluation has begun.",
        hash: createHash("sha256").update("The evaluation has begun.").digest("hex"),
    });
    input.brief.report.topics[0].facts[0].refs.push("canonical-second");
    const score = await scoreBriefWithJudge(input, {
        judge: async request => {
            assert.equal(request.items[0].sources[1].excerpts[0].excerptId, "s1-e0");
            return {
                verdicts: [
                    {
                        id: request.items[0].id,
                        status: "supported",
                        reason: "Explicit evidence.",
                        evidence: [{ excerptId: "s1-e0" }],
                    },
                ],
            };
        },
    });
    assert.deepEqual(score.claims[0].evidence, [
        { ref: "canonical-second", excerptId: "s1-e0", quote: "The evaluation has begun." },
    ]);
});

test("invalid excerpt selection re-asks only the affected claim batch once and records both calls", async () => {
    const input = semanticFixture(
        "The pilot includes 12 accounts.",
        "The pilot includes 12 accounts."
    );
    input.brief.report.topics[0].facts.push(
        { text: "The pilot includes 12 accounts.", refs: ["s1"] },
        { text: "The pilot includes 12 accounts.", refs: ["s1"] }
    );
    const requests = [];
    const score = await scoreBriefWithJudge(input, {
        batchSize: 1,
        judge: async request => {
            requests.push(request);
            const retry = requests.length === 3;
            if (retry) {
                assert.equal(request.evidenceCorrection.code, "judge_evidence_invalid_excerpt_id");
                assert.deepEqual(request.items, requests[1].items);
                assert.match(request.evidenceCorrection.instruction, /supplied excerpts/);
            }
            return {
                model: "synthetic",
                requestId: "request-" + requests.length,
                usage: { prompt_tokens: 10, completion_tokens: 2 },
                verdicts: [
                    {
                        id: request.items[0].id,
                        status: "supported",
                        reason: "The supplied excerpt states the claim.",
                        evidence: [{ excerptId: requests.length === 2 ? "s0-e99" : "s0-e0" }],
                    },
                ],
            };
        },
    });
    assert.deepEqual(
        requests.map(request => request.items[0].id),
        ["topics.0.facts.0", "topics.0.facts.1", "topics.0.facts.1", "topics.0.facts.2"]
    );
    assert.equal(score.aggregate.faithfulness, 1);
    assert.equal(score.aggregate.claims, 3);
    assert.equal(score.provenance.calls.length, 4);
    assert.deepEqual(
        score.provenance.calls.map(call => call.requestId),
        ["request-1", "request-2", "request-3", "request-4"]
    );
    assert.equal(score.provenance.calls[2].evidenceCorrection, "judge_evidence_invalid_excerpt_id");
});

test("finding excerpt selection retries against the same offered report passages", async () => {
    const input = fixture();
    const requests = [];
    const score = await scoreBriefWithJudge(input, {
        judge: async request => {
            requests.push(request);
            const invalid = request.kind === "findings" && !request.evidenceCorrection;
            const source =
                request.kind === "claims" ? request.items[0].sources[0] : request.passages[0];
            const excerpt = source.excerpts.find(
                item => item.quote === "The pilot includes 12 accounts."
            );
            return {
                verdicts: request.items.map(item => ({
                    id: item.id,
                    status: request.kind === "claims" ? "supported" : "present",
                    reason: "The supplied excerpt states the finding.",
                    evidence: [{ excerptId: invalid ? "p999-e0" : excerpt.excerptId }],
                })),
            };
        },
    });
    assert.deepEqual(
        requests.map(request => request.kind),
        ["claims", "findings", "findings"]
    );
    assert.deepEqual(requests[2].passages, requests[1].passages);
    assert.equal(score.aggregate.coverage, 1);
    assert.equal(score.aggregate.findings, 1);
    assert.equal(score.findings[0].evidence[0].quote, "The pilot includes 12 accounts.");
});

test("a repeated invalid excerpt selection fails closed after exactly one re-ask", async () => {
    const input = semanticFixture(
        "The pilot includes 12 accounts.",
        "The pilot includes 12 accounts."
    );
    let calls = 0;
    await assert.rejects(
        scoreBriefWithJudge(input, {
            judge: async request => {
                calls++;
                return {
                    verdicts: [
                        {
                            id: request.items[0].id,
                            status: "supported",
                            reason: "An invented label must fail.",
                            evidence: [{ excerptId: "p0-e0" }],
                        },
                    ],
                };
            },
        }),
        /judge_evidence_invalid_excerpt_id/
    );
    assert.equal(calls, 2);
});

test("a re-ask cannot use another claim's source or bypass evidence validation", async () => {
    const input = semanticFixture(
        "The pilot includes 12 accounts.",
        "The pilot includes 12 accounts."
    );
    let calls = 0;
    await assert.rejects(
        scoreBriefWithJudge(input, {
            judge: async request => {
                calls++;
                return {
                    verdicts: [
                        {
                            id: request.items[0].id,
                            status: "supported",
                            reason: "Evidence still requires exact membership.",
                            evidence:
                                calls === 1
                                    ? [{ excerptId: "s1-e0" }]
                                    : [
                                          {
                                              ref: "foreign",
                                              quote: "The pilot includes 12 accounts.",
                                          },
                                      ],
                        },
                    ],
                };
            },
        }),
        /judge_evidence_not_exact_or_not_cited/
    );
    assert.equal(calls, 2);
});

test("missing, empty and malformed source hashes cannot earn support or reach the judge", async () => {
    for (const sourceHash of [undefined, "", "not-a-hash"]) {
        const input = fixture();
        input.brief.evidence.inputSnapshot.sources[0].hash = sourceHash;
        assert.equal(scoreBrief(input).claims[0].status, "unsupported");
        let claimCalls = 0;
        const result = await scoreBriefWithJudge(input, {
            judge: async request => {
                if (request.kind === "claims") claimCalls++;
                return {
                    verdicts: request.items.map(item => ({
                        id: item.id,
                        status: "missed",
                        reason: "No finding.",
                        evidence: [],
                    })),
                };
            },
        });
        assert.equal(result.claims[0].reason, "source_hash_mismatch");
        assert.equal(claimCalls, 0);
    }
});

test("labeled quotes retain numeric and direct-negation checks", async () => {
    const judge = async request => ({
        verdicts: [
            {
                id: request.items[0].id,
                status: "supported",
                reason: "Selected source sentence.",
                evidence: [{ excerptId: "s0-e0" }],
            },
        ],
    });
    const numeric = await scoreBriefWithJudge(
        semanticFixture("The pilot includes 12 accounts.", "The pilot includes 13 accounts."),
        { judge }
    );
    assert.equal(numeric.claims[0].reason, "numeric_value_missing_from_supporting_evidence");
    const negation = await scoreBriefWithJudge(
        semanticFixture("Expansion is not approved.", "Expansion is approved."),
        { judge }
    );
    assert.equal(negation.claims[0].reason, "direct_negation_contradiction");
});

test("legacy adapters retain exact quote validation and inserted ellipses are refused", async () => {
    const text =
        "Mira owns the release. Recruiting is scheduled separately. Jonah must obtain rollback approval.";
    const input = semanticFixture(
        text,
        "Mira owns the release and Jonah must obtain rollback approval."
    );
    const result = await scoreBriefWithJudge(input, {
        judge: supportedJudge("Mira owns the release."),
    });
    assert.deepEqual(result.claims[0].evidence, [{ ref: "s1", quote: "Mira owns the release." }]);
    await assert.rejects(
        scoreBriefWithJudge(input, {
            judge: supportedJudge(
                "Mira owns the release. ... Jonah must obtain rollback approval."
            ),
        }),
        /judge_evidence_not_exact_or_not_cited/
    );
});

const equivalentQuantities = [
    ["all-13 facilities", "all 13 facilities"],
    ["1,780", "1780"],
    ["2 000", "2000"],
    ["2\u00a0240", "2240"],
    ["22\u202f000", "22000"],
    ["2,000.50", "2000.5"],
    ["+2.50", "2.5"],
    ["\u22122.50", "-2.5"],
    [".5", "0.50"],
    ["$22,000", "22000-dollar"],
    ["USD 22000", "22000 dollars"],
    ["$1.2 million", "$1,200,000"],
    ["1.5 seconds", "1500 ms"],
    ["2 minutes", "120 seconds"],
    ["2.5%", "250 basis points"],
    ["2.50 percent", "2.5%"],
    ["twelve", "12"],
    ["1 kg", "1000 grams"],
    ["1.5 kilometers", "150000 cm"],
    ["$1.2m", "$1,200,000"],
    ["GBP 10", "\u00a310"],
    ["Q4", "Q4"],
    ["ISO-27001:2022", "ISO-27001:2022"],
];
for (const [claimValue, sourceValue] of equivalentQuantities) {
    test(`numeric equivalents: ${claimValue} = ${sourceValue}`, async () => {
        const text = `The verified total is ${sourceValue}.`;
        const input = semanticFixture(text, `The verified total is ${claimValue}.`);
        assert.equal(
            (await scoreBriefWithJudge(input, { judge: supportedJudge(text) })).claims[0].status,
            "supported"
        );
        assert.equal(scoreBrief(input).claims[0].status, "supported");
    });
}
for (const [claimValue, sourceValue] of [
    ["all-13 facilities", "all 12 facilities"],
    ["1,780", "1 and 780"],
    ["2,000", "200"],
    ["1,78", "178"],
    ["2.5", "25"],
    ["-2.5", "2.5"],
    ["2.5", "-2.5"],
    ["2.5%", "2.5"],
    ["2.5%", "2.5 basis points"],
    ["2.5%", "2.5 percentage points"],
    ["$22,000", "22000 euros"],
    ["$1.2 million", "$1,200"],
    ["2 seconds", "2 ms"],
    ["2 kg", "2 grams"],
    ["2 km", "2 kg"],
    ["2m", "2000000"],
    ["Q4", "Q1"],
    ["Q4", "4"],
    ["ISO27001", "ISO27002"],
    ["ISO-27001:2022", "ISO-27001:2013"],
    ["GBP 10", "10 pounds of cargo"],
    ["$10", "10 pounds of cargo"],
    ["10 pounds of cargo", "GBP 10"],
]) {
    test(`numeric mismatch: ${claimValue} != ${sourceValue}`, async () => {
        const text = `The verified total is ${sourceValue}.`;
        const input = semanticFixture(text, `The verified total is ${claimValue}.`);
        const result = await scoreBriefWithJudge(input, { judge: supportedJudge(text) });
        assert.equal(result.claims[0].status, "unsupported");
        assert.equal(result.claims[0].reason, "numeric_value_missing_from_supporting_evidence");
        assert.notEqual(scoreBrief(input).claims[0].status, "supported");
    });
}
test("Elm corpus counts, dated requirement and dollar format survive exact evidence validation", async () => {
    const text =
        "On 2026-10-22, controller Sera Holt verified 1780 qualifying completed Elm loads against the 2000-load requirement for the 22000-dollar rebate.";
    const input = semanticFixture(
        text,
        "On 2026-10-22, the controller verified 1,780 qualifying completed loads against the 2,000-load requirement for the $22,000 rebate."
    );
    const score = await scoreBriefWithJudge(input, { judge: supportedJudge(text) });
    assert.equal(score.claims[0].status, "supported");
    assert.equal(score.claims[0].evidence[0].quote, text);
    input.brief.report.topics[0].facts[0].text = "Elm qualifying loads 1,780 / 2,000";
    assert.equal(
        (await scoreBriefWithJudge(input, { judge: supportedJudge(text) })).claims[0].status,
        "supported"
    );
    input.brief.report.topics[0].facts[0].text =
        'The controller verified "1,780 qualifying completed Elm loads".';
    assert.equal(
        (await scoreBriefWithJudge(input, { judge: supportedJudge(text) })).claims[0].reason,
        "quote_missing_from_cited_source"
    );
});

for (const [claim, source] of [
    ["The interest rate is 2.5%.", "The interest rate is 250 basis points."],
    [
        "The interest rate increased by 2.5 percentage points.",
        "The interest rate increased by 250 basis points.",
    ],
    [
        "The interest rate increased by 250 basis points.",
        "The interest rate increased by 2.5 percentage points.",
    ],
]) {
    test(`basis-point rate or absolute-change equivalent: ${claim}`, async () => {
        const input = semanticFixture(source, claim);
        assert.equal(
            (await scoreBriefWithJudge(input, { judge: supportedJudge(source) })).claims[0].status,
            "supported"
        );
        assert.equal(scoreBrief(input).claims[0].status, "supported");
    });
}
test("relative percent changes do not become percentage-point changes", async () => {
    const source = "The interest rate increased by 2.5%.";
    const input = semanticFixture(source, "The interest rate increased by 2.5 percentage points.");
    assert.equal(
        (await scoreBriefWithJudge(input, { judge: supportedJudge(source) })).claims[0].reason,
        "numeric_value_missing_from_supporting_evidence"
    );
});

for (const [claim, source] of [
    ["The interest rate increased by 2.5%.", "The interest rate increased by 250 basis points."],
    ["The interest rate increased by 250 basis points.", "The interest rate increased by 2.5%."],
    [
        "The interest rate had a 2.5% increase.",
        "The interest rate had a 250 basis points increase.",
    ],
]) {
    test(`relative percent change is not an absolute basis-point change: ${claim}`, async () => {
        const input = semanticFixture(source, claim);
        assert.equal(
            (await scoreBriefWithJudge(input, { judge: supportedJudge(source) })).claims[0].reason,
            "numeric_value_missing_from_supporting_evidence"
        );
        assert.notEqual(scoreBrief(input).claims[0].status, "supported");
    });
}

test("counts from separate selected excerpts cannot become a grouped number", async () => {
    const input = semanticFixture("1\n780", "The verified total is 1,780.");
    const score = await scoreBriefWithJudge(input, {
        judge: async request => ({
            verdicts: [
                {
                    id: request.items[0].id,
                    status: "supported",
                    reason: "Two selected counts.",
                    evidence: [{ excerptId: "s0-e0" }, { excerptId: "s0-e1" }],
                },
            ],
        }),
    });
    assert.equal(score.claims[0].reason, "numeric_value_missing_from_supporting_evidence");
});
