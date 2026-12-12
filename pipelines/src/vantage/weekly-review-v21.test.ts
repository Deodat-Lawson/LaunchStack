import { afterEach, describe, it, expect, vi } from "vitest";
import {
    getChatModelPreset,
    InvalidStructuredAttemptError,
    resolveChatModel,
    type ResolvedChatModel,
} from "@launchstack/llm";
import { RATED_CRITERIA, type ValidationJudge, type Judgment } from "./validation/contracts";
import { evaluateVantage } from "./validation/evaluate";
import { outputUnits } from "./validation/input";
import * as evaluationInputModule from "./validation/input";
import { fitWeeklyReview } from "./weekly-review-fit";
import {
    WeeklyReviewDiagnosticError,
    weeklyReviewDiagnosticSnapshot,
    WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES,
    WeeklyReviewV21Schema,
    validateWeeklyReviewV21,
    weeklyReviewEvaluation,
    runWeeklyReviewV21,
    reviewFingerprint,
    type WeeklyReviewInput,
    type WeeklyReviewV21,
    type WeeklyReviewCompactionRecord,
    type WeeklyReviewShape,
} from "./weekly-review-v21";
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
            text: "Revenue is 12000. Cost is 3000. Alice proposed review on 2026-11-10. Legal review requested.",
        },
    ],
});
/** These sources replace the revenue and cost sentences the default claims quote. */
const withoutClaimNumbers = (r: WeeklyReviewV21): WeeklyReviewV21 => {
    r.topics[0]!.facts = [{ text: "Revenue is recorded.", refs: [ref] }];
    r.topics[0]!.conflicts = [{ text: "Cost is recorded.", refs: [ref] }];
    return r;
};
const report = (): WeeklyReviewV21 => ({
    schemaVersion: "vantage-weekly-review/v2.1",
    headline: "Revenue review.",
    brief: "Reconcile recorded amounts",
    summary: "Revenue is 12000.",
    keyFigures: [
        {
            label: "Margin",
            value: "9000",
            tone: "neutral",
            refs: [ref],
            derivation: {
                op: "difference",
                inputs: [
                    { value: 12000, ref },
                    { value: 3000, ref },
                ],
            },
        },
    ],
    topics: [
        {
            title: "Review margin",
            facts: [{ text: "Revenue is 12000.", refs: [ref] }],
            conflicts: [{ text: "Cost is 3000.", refs: [ref] }],
            whyItMatters: "Understand margin",
            whyNow: "A review was proposed",
            decisionQuestion: "Which amount is authoritative?",
            rationale: "Definitions matter",
            recommendation: {
                call: "Reconcile definitions",
                confidence: "low",
                because: "Recorded amounts need review",
                refs: [ref],
                wouldChangeIf: "Definitions agree",
            },
            proposedNextStep: "Compare definitions",
            unknowns: ["Accounting policy"],
            proposedOwner: "Alice",
            proposedDue: "2026-11-10",
            helpRequested: "Legal review requested",
        },
    ],
});
const model = (id: string) => ({ modelId: id }) as ResolvedChatModel;
function passingJudge(): ValidationJudge {
    return {
        kind: "fixture-replay",
        id: "synthetic-only",
        evaluate: async request => {
            const source = request.input.scenario.documents[0]!,
                unit = request.outputUnits[0]!;
            const evidence = [
                { kind: "source" as const, id: source.id, quote: source.text.slice(0, 20) },
                { kind: "output" as const, id: unit.id, quote: unit.text },
            ];
            return {
                judgment: {
                    expectations: request.input.scenario.expectations.map(item => ({
                        expectationId: item.id,
                        verdict: "met",
                        reason: "Synthetic assessment",
                        evidence,
                    })),
                    ratings: RATED_CRITERIA.map(criterion => ({
                        criterion,
                        score: 4,
                        reason: "Synthetic assessment",
                        evidence,
                    })),
                },
            };
        },
    };
}
function ports() {
    return {
        generation: model("generation-distinct"),
        judge: model("judge-distinct"),
        authorizeDispatch: vi.fn(async (_kind: "generation" | "judge") => {}),
        invoke: vi.fn(async () => ({
            result: report(),
            usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        })),
        validationJudge: passingJudge(),
    };
}
const run = (p: ReturnType<typeof ports>) =>
    runWeeklyReviewV21(input(), { ...p, invoke: p.invoke as never });
describe("canonical V2.1 contract and admission", () => {
    it("rejects evaluator-incompatible source text before admitting any provider dispatch", async () => {
        const candidate = input();
        candidate.sources[0]!.text = "x".repeat(6001);
        const p = ports();
        await expect(
            runWeeklyReviewV21(candidate, { ...p, invoke: p.invoke as never })
        ).rejects.toThrow();
        expect(p.authorizeDispatch).not.toHaveBeenCalled();
        expect(p.invoke).not.toHaveBeenCalled();
    });
    it("accepts one report, rejects companion and wrapped reports", () => {
        expect(WeeklyReviewV21Schema.safeParse(report()).success).toBe(true);
        expect(WeeklyReviewV21Schema.safeParse({ ...report(), native: {} }).success).toBe(false);
        expect(
            WeeklyReviewV21Schema.safeParse({ native: {}, experimental: report() }).success
        ).toBe(false);
    });
    it.each([
        ["summary", 1600, "$.summary"],
        ["brief", 340, "$.brief"],
        ["whyNow", 220, "$.topics[0].whyNow"],
    ] as const)("enforces the expanded %s character limit", (field, limit, path) => {
        const draft = report();
        const target = field === "whyNow" ? draft.topics[0]! : draft;
        const atLimit = "x".repeat(limit - 1) + ".";
        Object.assign(target, { [field]: atLimit });
        expect(validateWeeklyReviewV21(draft, input())).toEqual(draft);
        expect(fitWeeklyReview(draft, input()).result).toEqual(draft);

        Object.assign(target, { [field]: "x" + atLimit });
        expect(() => validateWeeklyReviewV21(draft, input())).toThrow();
        expect(fitWeeklyReview(draft, input()).scalarRewriteFields).toMatchObject([
            { path, limit, reason: "over_limit" },
        ]);
    });
    it("rejects unknown source versions", () => {
        const r = report();
        r.topics[0]!.facts[0]!.refs = ["doc:finance@v2"];
        expect(() => validateWeeklyReviewV21(r, input())).toThrow("invalid_source_citation");
    });
    it.each(["value", "input", "reference"])("rejects invalid derivation %s", kind => {
        const r = report(),
            f = r.keyFigures[0]!;
        if (kind === "value") f.value = "10000";
        else if (kind === "input") f.derivation!.inputs[0]!.value = 99000;
        else f.derivation!.inputs[0]!.ref = "doc:other@v1";
        expect(() => validateWeeklyReviewV21(r, input())).toThrow();
    });
    it.each([
        [6, 3, "difference", "âˆ’3"],
        [5, 5, "difference", "TBD"],
        [120, 3, "sum", "12 of 3 accounts"],
    ] as const)("rejects and drops the audit derivation %s,%s %s %s", (a, b, op, value) => {
        const r = report();
        const i = input();
        i.sources[0]!.text += ` Exact operands ${a} and ${b}.`;
        r.keyFigures[0]!.value = value;
        r.keyFigures[0]!.derivation = {
            op,
            inputs: [
                { ref, value: a },
                { ref, value: b },
            ],
        };
        expect(() => validateWeeklyReviewV21(r, i)).toThrow("invalid_numeric_derivation");
        const fitted = fitWeeklyReview(r, i);
        expect((fitted.result as WeeklyReviewV21).keyFigures).toEqual([]);
        expect(fitted.record.counts.invalid_numeric_derivation).toBe(1);
        expect(() => validateWeeklyReviewV21(fitted.result, i)).not.toThrow();
    });
    it.each([
        ["ratio", 12, 3, "Recorded values 12 and 3.", "4 percent", false],
        ["ratio", 12, 3, "Recorded values 12 and 3.", "400%", true],
        ["ratio", 12, 3, "Recorded values 12 and 3.", "400 percent", true],
        ["sum", -3, 0, "Loss ($3). Adjustment $0.", "$3", false],
        ["sum", -3, 0, "Loss ($3). Adjustment $0.", "-$3", true],
        ["sum", -3, 0, "Loss ($3). Adjustment $0.", "($3)", true],
        ["sum", 3, 0, "Loss ($3). Adjustment $0.", "$3", false],
    ] as const)(
        "uses identical evidence and unit rules in fit and validation",
        (op, a, b, source, value, valid) => {
            const r = withoutClaimNumbers(report());
            const i = input();
            i.sources[0]!.text =
                source + " Alice proposed review on 2026-11-10. Legal review requested.";
            r.keyFigures[0]!.value = value;
            r.keyFigures[0]!.derivation = {
                op,
                inputs: [
                    { ref, value: a },
                    { ref, value: b },
                ],
            };
            expect((fitWeeklyReview(r, i).result as WeeklyReviewV21).keyFigures).toHaveLength(
                valid ? 1 : 0
            );
            if (valid) expect(() => validateWeeklyReviewV21(r, i)).not.toThrow();
            else expect(() => validateWeeklyReviewV21(r, i)).toThrow();
        }
    );
    it.each([
        ["sum", "This is a 3-4 account range.", [3], "3", "unsupported_derivation_input"],
        ["sum", "This is a 3 – 4 account range.", [4], "4", "unsupported_derivation_input"],
        ["sum", "This is a 3 to 4 account range.", [3], "3", "unsupported_derivation_input"],
        ["sum", "Forecast:($4) to ($3).", [-4], "($4)", "unsupported_derivation_input"],
        ["sum", "Forecast:($4) to ($3).", [-3], "($3)", "unsupported_derivation_input"],
        ["sum", "Balance:[$4].", [4], "$4", null],
        [
            "sum",
            "The balance forecast ranges from ($4) to ($3).",
            [-4],
            "-$4",
            "unsupported_derivation_input",
        ],
        [
            "sum",
            "The balance forecast ranges from ($4) to ($3).",
            [-3],
            "($3)",
            "unsupported_derivation_input",
        ],
        ["sum", "The total was 3 million.", [3], "3", "invalid_numeric_derivation"],
        ["sum", "The total was 3\u00a0million.", [3], "3 million", null],
        ["sum", "The share was 3\u00a0%.", [3], "3", "invalid_numeric_derivation"],
        ["sum", "The share was 3\u00a0%.", [3], "3%", null],
        ["sum", "The balance was $\u00a03.", [3], "3", "invalid_numeric_derivation"],
        ["sum", "The balance was $\u00a03.", [3], "$3", null],
        ["sum", "The balance was 3\u202fUSD.", [3], "3 USD", null],
        ["sum", "The balance was USD\u20073.", [3], "3 EUR", "invalid_numeric_derivation"],
        [
            "sum",
            "Initial funding was $3 million. Later funding was $750k.",
            [3, 750],
            "$3.75 million",
            null,
        ],
        [
            "sum",
            "Initial funding was $3 million. Later funding was $750k.",
            [3, 750],
            "$753",
            "invalid_numeric_derivation",
        ],
        [
            "difference",
            "The previous count was 3 million. The deduction is 500 thousand.",
            [3, 500],
            "2.5 million",
            null,
        ],
        ["divide", "The numerator was 3 million. The denominator was 500k.", [3, 500], "6", null],
        ["share", "The part was 1 million EUR. The whole was 2m EUR.", [1, 2], "50%", null],
    ] as const)(
        "applies whole source tokens in fit and final validation (%s, %s, %j, %s)",
        (op, source, operands, value, error) => {
            const r = withoutClaimNumbers(report());
            const i = input();
            i.sources[0]!.text =
                source + " Alice proposed review on 2026-11-10. Legal review requested.";
            r.keyFigures[0]!.value = value;
            r.keyFigures[0]!.derivation = {
                op,
                inputs: operands.map(value => ({ ref, value })),
            };

            const fitted = fitWeeklyReview(r, i);
            if (error) {
                expect(() => validateWeeklyReviewV21(r, i)).toThrow(error);
                expect(fitted.record.counts[error]).toBe(1);
                expect((fitted.result as WeeklyReviewV21).keyFigures).toEqual([]);
            } else {
                expect(validateWeeklyReviewV21(r, i).keyFigures[0]!.value).toBe(value);
                expect((fitted.result as WeeklyReviewV21).keyFigures).toEqual(r.keyFigures);
            }
            expect(() => validateWeeklyReviewV21(fitted.result, i)).not.toThrow();
        }
    );

    it.each([
        [
            "All 24 simulated controller interruptions restored the departure ledger.",
            24,
            "24 interruptions",
            true,
            "invalid_numeric_derivation",
        ],
        [
            "All 17 corridor accounts were amended.",
            17,
            "17 accounts",
            false,
            "invalid_numeric_derivation",
        ],
        [
            "All 24 simulated controller interruptions restored the departure ledger.",
            24,
            "24 interruptions restored",
            false,
            "invalid_numeric_derivation",
        ],
        [
            "The three organizations are already enabled.",
            3,
            "3",
            false,
            "unsupported_derivation_input",
        ],
        [
            "All 24 simulated controller interruptions restored the departure ledger.",
            24,
            "24",
            true,
            "derivation_reference_mismatch",
        ],
        [
            "All 24 simulated controller interruptions restored the departure ledger.",
            24,
            "24",
            false,
            null,
        ],
        ["All 17 corridor accounts were amended.", 17, "17", false, null],
        ["There are 3 enabled organizations.", 3, "3", false, null],
        [
            "All 24 simulated controller interruptions restored the departure ledger.",
            24,
            "23",
            false,
            "invalid_numeric_derivation",
        ],
    ] as const)(
        "keeps the numeric grammar and source binding for a direct quantity",
        (source, operand, value, wrongRef, expected) => {
            const r = withoutClaimNumbers(report());
            const i = input();
            i.sources[0]!.text =
                source + " Alice proposed review on 2026-11-10. Legal review requested.";
            r.keyFigures[0]!.value = value;
            r.keyFigures[0]!.derivation = {
                op: "count",
                inputs: [{ ref: wrongRef ? "doc:missing@1" : ref, value: operand }],
            };
            const fitted = fitWeeklyReview(r, i);
            expect((fitted.result as WeeklyReviewV21).keyFigures).toHaveLength(expected ? 0 : 1);
            if (wrongRef)
                expect(() => validateWeeklyReviewV21(r, i)).toThrow(
                    "derivation_reference_mismatch"
                );
            else if (expected) expect(() => validateWeeklyReviewV21(r, i)).toThrow(expected);
            else expect(validateWeeklyReviewV21(r, i).keyFigures[0]!.value).toBe(value);
        }
    );

    it.each(["proposedOwner", "proposedDue", "helpRequested"] as const)(
        "rejects unsupported %s",
        field => {
            const r = report();
            r.topics[0]![field] = field === "proposedDue" ? "2099-01-01" : "Unsupported detail";
            expect(() => validateWeeklyReviewV21(r, input())).toThrow(
                "unsupported_proposal_detail"
            );
        }
    );
    it("rejects incomplete mandatory context", () => {
        const i = input();
        i.mandatoryCoverage.included = 0;
        expect(() => validateWeeklyReviewV21(report(), i)).toThrow("required_context_incomplete");
    });
    it("addresses all displayed field values in exact candidate evaluation", () => {
        const r = report(),
            e = weeklyReviewEvaluation(r, input()),
            text = outputUnits(e)
                .map(u => u.text)
                .join("\n");
        for (const field of [
            r.headline,
            r.brief,
            r.summary,
            ...Object.values(r.topics[0]!).filter((v): v is string => typeof v === "string"),
            r.topics[0]!.unknowns[0]!,
            r.topics[0]!.recommendation!.call,
            r.keyFigures[0]!.label,
        ])
            expect(text).toContain(field);
        expect(e.actual.id).toBe(input().candidateId);
        expect(e.scenario.documents[0]!.id).toBe(ref);
    });
    it("admits exactly the report judged and fingerprints it", async () => {
        const p = ports(),
            result = await run(p);
        expect(result.evidence.reportHash).toBe(reviewFingerprint(result.report));
        expect(p.invoke).toHaveBeenCalledTimes(1);
        expect(p.authorizeDispatch.mock.calls.map(c => c[0])).toEqual(["generation", "judge"]);
        expect(result.evidence.schemaVersion).toBe("vantage-admission/v1");
        expect(result.evidence).not.toHaveProperty("budget");
        expect(result.evidence).not.toHaveProperty("selectionDiagnostics");
    });
    it("records private internal diagnostics without putting them into model input", async () => {
        const p = ports();
        const selectionDiagnostics = {
            privateMarker: "server-private-only",
            omitted: ["unselected-ref"],
        };
        const result = await runWeeklyReviewV21(input(), {
            ...p,
            invoke: p.invoke as never,
            budgetProfile: "internal-v1",
            selectionDiagnostics,
        });
        expect(result.evidence.schemaVersion).toBe("vantage-admission/v2");
        expect(result.evidence.budget?.reportReserveBytes).toBe(2800);
        expect(result.evidence.selectionDiagnostics).toEqual(selectionDiagnostics);
        selectionDiagnostics.omitted.push("later-mutation");
        expect(result.evidence.selectionDiagnostics).not.toEqual(selectionDiagnostics);
        expect(JSON.stringify(p.invoke.mock.calls)).not.toContain("server-private-only");
        expect(JSON.stringify(result.evidence.inputSnapshot)).not.toContain("server-private-only");
    });
    it("ignores selection diagnostics when the internal profile is disabled", async () => {
        const p = ports();
        const result = await runWeeklyReviewV21(input(), {
            ...p,
            invoke: p.invoke as never,
            selectionDiagnostics: { privateMarker: "server-private-only" },
        });
        expect(result.evidence.schemaVersion).toBe("vantage-admission/v1");
        expect(result.evidence).not.toHaveProperty("selectionDiagnostics");
    });
    it("refuses an unavailable internal reserve before either provider dispatch", async () => {
        const candidate = input();
        candidate.sources[0]!.text = "x".repeat(4500);
        candidate.sources.push({ ...candidate.sources[0]!, ref: "doc:second@v1" });
        candidate.mandatoryCoverage = { required: 2, included: 2 };
        const p = ports();
        await expect(
            runWeeklyReviewV21(candidate, {
                ...p,
                invoke: p.invoke as never,
                budgetProfile: "internal-v1",
            })
        ).rejects.toThrow("context_budget_exceeded");
        expect(p.authorizeDispatch).not.toHaveBeenCalled();
        expect(p.invoke).not.toHaveBeenCalled();
    });
    it.each([undefined, false])(
        "rejects identical identities with override %s before transport",
        async override => {
            const p = ports();
            p.judge = p.generation;
            await expect(
                runWeeklyReviewV21(input(), {
                    ...p,
                    invoke: p.invoke as never,
                    allowSharedJudgeDeployment: override,
                })
            ).rejects.toThrow("independent_judge_required");
            expect(p.invoke).not.toHaveBeenCalled();
        }
    );
    it("allows shared identities only with the explicit testing override and records dependence", async () => {
        const p = ports();
        p.judge = p.generation;
        const result = await runWeeklyReviewV21(input(), {
            ...p,
            invoke: p.invoke as never,
            allowSharedJudgeDeployment: true,
        });
        expect(result.evidence.judgeIndependent).toBe(false);
        expect(result.evidence.generationModel).toBe(result.evidence.judgeModel);
        expect(p.authorizeDispatch.mock.calls.map(call => call[0])).toEqual([
            "generation",
            "judge",
        ]);
    });
    it("keeps distinct identities independent when the testing override is enabled", async () => {
        const p = ports();
        const result = await runWeeklyReviewV21(input(), {
            ...p,
            invoke: p.invoke as never,
            allowSharedJudgeDeployment: true,
        });
        expect(result.evidence.judgeIndependent).toBe(true);
    });
    it("revocation before Generation prevents transport", async () => {
        const p = ports();
        p.authorizeDispatch.mockRejectedValueOnce(Error("revoked"));
        await expect(run(p)).rejects.toThrow("revoked");
        expect(p.invoke).not.toHaveBeenCalled();
    });
    it("revocation after Generation prevents Judge", async () => {
        const p = ports(),
            judge = vi.spyOn(p.validationJudge, "evaluate");
        p.authorizeDispatch.mockImplementation(async kind => {
            if (kind === "judge") throw Error("revoked");
        });
        await expect(run(p)).rejects.toThrow("revoked");
        expect(p.invoke).toHaveBeenCalledTimes(1);
        expect(judge).not.toHaveBeenCalled();
    });
    it("rejects unavailable Judge", async () => {
        const p = ports();
        p.validationJudge.evaluate = async () => {
            throw Error("unavailable");
        };
        await expect(run(p)).rejects.toThrow("judge_admission_failed");
    });
    it("a low-scoring valid Judge cannot admit the report", async () => {
        const p = ports(),
            base = passingJudge();
        p.validationJudge = {
            ...base,
            evaluate: async (request, signal) => {
                const answer = await base.evaluate(request, signal);
                const judgment = answer.judgment as { ratings: { score: number }[] };
                judgment.ratings.forEach(r => (r.score = 0));
                return answer;
            },
        };
        await expect(run(p)).rejects.toThrow("judge_admission_failed");
    });
    it("fabricated Judge evidence cannot pass admission", async () => {
        const p = ports(),
            base = passingJudge();
        p.validationJudge = {
            ...base,
            evaluate: async (request, signal) => {
                const answer = await base.evaluate(request, signal);
                const judgment = answer.judgment as {
                    ratings: { evidence: { quote: string }[] }[];
                };
                judgment.ratings[0]!.evidence[0]!.quote = "This exact quote was never supplied";
                return answer;
            },
        };
        await expect(run(p)).rejects.toThrow("judge_admission_failed");
    });
    it("rejects missing configured Judge without network", async () => {
        const p = ports();
        await expect(
            runWeeklyReviewV21(input(), {
                ...p,
                invoke: p.invoke as never,
                validationJudge: undefined,
            })
        ).rejects.toThrow();
    });
    it("invalid candidate never reaches Judge", async () => {
        const p = ports(),
            bad = report();
        bad.topics[0]!.facts[0]!.refs = ["doc:denied@v1"];
        p.invoke.mockResolvedValueOnce({
            result: bad,
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        });
        await expect(run(p)).rejects.toThrow("deterministic_fit_no_topics");
        expect(p.authorizeDispatch.mock.calls.map(c => c[0])).toEqual(["generation"]);
    });
    it("incomplete required context is refused before any provider dispatch", async () => {
        const p = ports(),
            value = input();
        value.mandatoryCoverage.included = 0;
        await expect(
            runWeeklyReviewV21(value, { ...p, invoke: p.invoke as never })
        ).rejects.toThrow("required_context_incomplete");
        expect(p.invoke).not.toHaveBeenCalled();
        expect(p.authorizeDispatch).not.toHaveBeenCalled();
    });
    it("bounds an abort-ignoring provider and never dispatches Judge", async () => {
        vi.useFakeTimers();
        try {
            const p = ports(),
                judge = vi.spyOn(p.validationJudge, "evaluate");
            const invoke = vi.fn(() => new Promise<never>(() => {}));
            const pending = runWeeklyReviewV21(input(), {
                ...p,
                invoke: invoke as never,
                generationTimeoutMs: 1,
            });
            const rejected = expect(pending).rejects.toThrow("provider_timeout");
            await vi.advanceTimersByTimeAsync(2);
            await rejected;
            expect(invoke).toHaveBeenCalledTimes(1);
            expect(p.authorizeDispatch.mock.calls.map(call => call[0])).toEqual(["generation"]);
            expect(judge).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
    it("provider timeout propagates without Judge admission", async () => {
        const p = ports();
        p.invoke.mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));
        await expect(run(p)).rejects.toThrow("Timed out");
        expect(p.authorizeDispatch.mock.calls.map(c => c[0])).toEqual(["generation"]);
    });
});

describe("observational generation completion", () => {
    it("notifies before deterministic validation rejects the generated report", async () => {
        const p = ports();
        const complete = vi.fn();
        p.invoke.mockResolvedValue({
            result: { ...report(), schemaVersion: "invalid" } as never,
            usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        });
        await expect(
            runWeeklyReviewV21(input(), {
                ...p,
                invoke: p.invoke as never,
                onGenerationComplete: complete,
            })
        ).rejects.toThrow();
        expect(complete).toHaveBeenCalledTimes(1);
        expect(p.authorizeDispatch.mock.calls).toEqual([["generation"]]);
    });
    it("observer failure cannot change admission or add provider dispatches", async () => {
        const p = ports();
        const result = await runWeeklyReviewV21(input(), {
            ...p,
            invoke: p.invoke as never,
            onGenerationComplete: () => {
                throw Error("disconnected");
            },
        });
        expect(result.report.headline).toBe(report().headline);
        expect(p.authorizeDispatch.mock.calls).toEqual([["generation"], ["judge"]]);
        expect(p.invoke).toHaveBeenCalledTimes(1);
    });
});

describe("content-free topic-first failure diagnostics", () => {
    const topicInput = () => ({
        ...input(),
        retrievalContext: {
            schemaVersion: "vantage-topic-retrieval/v1" as const,
            mode: "topic-first" as const,
            guidanceLabel: "owner notes, not evidence" as const,
            topics: [],
            seedReasons: [],
            lane: { outcome: "none_eligible" as const, candidates: 0, admitted: 0 },
            traceHash: "a".repeat(64),
        },
    });
    it("conveys required-source coverage to topic-first Generation without business metrics", async () => {
        const p = ports();
        const context = topicInput();
        const candidate = await runWeeklyReviewV21(context, {
            ...p,
            invoke: p.invoke as never,
            budgetProfile: "topic-first",
        });
        expect(p.invoke).toHaveBeenCalledWith(
            p.generation,
            WeeklyReviewV21Schema,
            [
                expect.objectContaining({
                    content: expect.stringMatching(
                        /Review each company-architecture and workspace-required source[\s\S]*check the report against every required source[\s\S]*Maximum serialized UTF-8 report bytes: 32000/
                    ),
                }),
                expect.objectContaining({ content: JSON.stringify(context) }),
            ],
            expect.objectContaining({ maxOutputTokens: 8000 })
        );
        expect(candidate.evidence.evaluation.expectations).toEqual([
            expect.objectContaining({ expectationId: "required-0", verdict: "met" }),
        ]);
        expect(candidate.evidence.evaluation.metrics).toEqual(
            expect.arrayContaining([expect.objectContaining({ criterion: "coverage", score: 100 })])
        );
    });
    describe("bounded compaction through the injected provider transport", () => {
        afterEach(() => vi.unstubAllGlobals());

        function repairPorts(draft: unknown, corrected: unknown, finishReason = "stop") {
            const observed: { model: string; messages: { content: string }[] }[] = [];
            const fetch = vi.fn(async (url: string, init: RequestInit) => {
                expect(url).toContain("injected.invalid");
                if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
                const request = JSON.parse(init.body);
                observed.push(request);
                const generation = request.model === "generation";
                return new Response(
                    JSON.stringify({
                        id: "injected",
                        object: "chat.completion",
                        created: 1,
                        model: request.model,
                        choices: [
                            {
                                index: 0,
                                message: {
                                    role: "assistant",
                                    content: JSON.stringify(
                                        generation
                                            ? draft
                                            : typeof corrected === "function"
                                              ? corrected(request.messages)
                                              : corrected
                                    ),
                                },
                                finish_reason: generation ? finishReason : "stop",
                            },
                        ],
                        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
                    }),
                    { headers: { "content-type": "application/json" } }
                );
            });
            vi.stubGlobal("fetch", fetch);
            const injectedModel = (id: string) =>
                resolveChatModel({
                    config: {
                        version: 1,
                        endpoint: {
                            owner: "workspace",
                            baseUrl: "https://injected.invalid/v1",
                            apiKey: "synthetic",
                        },
                        models: new Map([
                            [
                                id,
                                {
                                    id,
                                    behavior:
                                        getChatModelPreset("google/gemini-3.8-flash")!.behavior,
                                },
                            ],
                        ]),
                        routes: {
                            default: id,
                            reasoning: undefined,
                            fast: undefined,
                            vision: undefined,
                        },
                    },
                });
            return {
                observed,
                fetch,
                generation: injectedModel("generation"),
                judge: model("judge"),
                compactionGeneration: injectedModel("compaction-repair"),
                authorizeDispatch: vi.fn(async (_kind: "generation" | "judge") => {}),
                onGenerationSchemaIssues: vi.fn(async () => {}),
                validationJudge: passingJudge(),
                budgetProfile: "topic-first" as const,
            };
        }

        function compactionPorts(draft: unknown, corrected: unknown, finishReason = "stop") {
            const p = repairPorts(draft, corrected, finishReason);
            return {
                ...p,
                authorizeCompaction: vi.fn(async () => {}),
                onGenerationShape: vi.fn(async (_shape: WeeklyReviewShape) => {}),
                onCompaction: vi.fn(async (_record: WeeklyReviewCompactionRecord) => {}),
            };
        }

        it("keeps a valid first response and records its shape without a repair send", async () => {
            const p = compactionPorts(report(), report());
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.evidence.generationShape).toMatchObject({
                topicCount: 1,
                topics: [{ index: 0, facts: 1, conflicts: 1 }],
            });
            expect(result.evidence.compactionRepair).toBeUndefined();
            expect(p.fetch).toHaveBeenCalledTimes(1);
            expect(p.authorizeCompaction).not.toHaveBeenCalled();
            expect(p.onCompaction).not.toHaveBeenCalled();

            const prompt = JSON.stringify(p.observed[0]!.messages);
            expect(prompt).toContain(
                "Enforced character caps: brief 340, summary 1600, topic whyNow 220"
            );
            expect(prompt).toContain(
                "For English, aim for 51 words or fewer in the brief, 240 in the summary, and 33 in each topic's whyNow"
            );
        });

        it("fits an ordinary over-limit summary without sending a rewrite", async () => {
            const draft = report();
            draft.summary =
                "Revenue is 12000. " + "Recorded costs warrant a careful review. ".repeat(45);
            const p = compactionPorts(draft, { summary: "unused" });
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.report.summary.length).toBeLessThanOrEqual(1600);
            expect(draft.summary.startsWith(result.report.summary)).toBe(true);
            expect(result.evidence.deterministicFit?.proseFits).toEqual([
                { path: "$.summary", outcome: "trimmed" },
            ]);
            expect(result.report.topics).toEqual([{ ...draft.topics[0], id: "topic-0" }]);
            expect(p.fetch).toHaveBeenCalledTimes(1);
            expect(p.authorizeCompaction).not.toHaveBeenCalled();
        });

        it("gives the rewrite the full approval restriction rather than keeping only its first sentence", async () => {
            const draft = report();
            draft.topics[0]!.whyNow =
                "The migration is approved. That approval is limited to the staging environment and covers the data copy, backup verification, and rollback rehearsal only while the designated reviewers are available to witness each operation from start to finish.";
            const whyNow =
                "Staging migration is approved for data copy, backup verification and rollback rehearsal only while designated reviewers can witness each operation.";
            const p = compactionPorts(draft, { whyNow });
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.report.topics).toEqual([{ ...draft.topics[0], whyNow, id: "topic-0" }]);
            expect(result.evidence.deterministicFit?.topicFits).toEqual([
                { index: 0, trimmed: false, outcome: "rewrite_applied" },
            ]);
            expect(result.evidence.deterministicFit?.proseFits).toEqual([
                { path: "$.topics[0].whyNow", outcome: "guarded" },
            ]);
            expect(p.observed[1]!.messages.at(-1)!.content).toBe(JSON.stringify(draft));
            expect(JSON.stringify(p.observed[1]!.messages)).toContain(
                "Preserve every condition, scope limit, qualifier"
            );
            expect(p.fetch).toHaveBeenCalledTimes(2);
        });

        it("keeps generic citation compaction from shortening an unresolved summary", async () => {
            const draft = report();
            draft.summary =
                "The migration is approved. " +
                "That approval is limited to staging operations, including " +
                "approval details ".repeat(96) +
                "before launch.";
            draft.topics[0]!.recommendation!.refs = ["doc:unfrozen@v1"];
            const corrected = report();
            corrected.summary = "The migration is approved.";
            const p = compactionPorts(draft, corrected);
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            await expect(runWeeklyReviewV21(topicInput(), p)).rejects.toThrow(
                "report_schema_invalid"
            );
            expect(p.fetch).toHaveBeenCalledTimes(1);
            expect(p.authorizeCompaction).not.toHaveBeenCalled();
            expect(judge).not.toHaveBeenCalled();
        });

        it.each([
            ["A review was proposed.", "applied", "rewrite_applied"],
            ["The report was prepared by.", "failed", "dropped_rewrite_failed"],
        ] as const)(
            "tries the topic rewrite before settling %s",
            async (whyNow, status, outcome) => {
                const draft = report();
                const valid = { ...draft.topics[0]!, title: "Other eligible topic" };
                draft.topics[0]!.whyNow = "x".repeat(221);
                draft.topics.push(valid);
                const p = compactionPorts(draft, { whyNow });
                const judge = vi.spyOn(p.validationJudge, "evaluate");
                const result = await runWeeklyReviewV21(topicInput(), p);
                const reportTopics =
                    status === "applied" ? [{ ...draft.topics[0]!, whyNow }, valid] : [valid];
                expect(result.report.topics).toEqual(
                    reportTopics.map((topic, index) => ({ ...topic, id: "topic-" + index }))
                );
                expect(result.evidence.deterministicFit?.topicFits).toEqual([
                    { index: 0, trimmed: false, outcome },
                    { index: 1, trimmed: false, outcome: "kept" },
                ]);
                expect(result.evidence.deterministicFit?.scalarRewrite).toEqual({
                    path: "$.topics[0].whyNow",
                    status,
                    ...(status === "failed" ? { reason: "incomplete_ending" } : {}),
                });
                expect(p.fetch).toHaveBeenCalledTimes(2);
                expect(p.authorizeCompaction).toHaveBeenCalledTimes(1);
                expect(judge).toHaveBeenCalledTimes(1);
            }
        );

        it("repairs several fields and caps the review at three scalar attempts", async () => {
            const draft = report();
            draft.summary = "s".repeat(1601);
            draft.topics[0]!.whyNow = "x".repeat(221);
            draft.topics[0]!.title = "x".repeat(201);
            draft.topics.push({ ...draft.topics[0]!, title: "Second topic" });
            const p = compactionPorts(draft, (messages: unknown) => {
                const instructions = JSON.stringify(messages);
                if (instructions.includes("at $.summary in"))
                    return { summary: "Revenue is 12000." };
                if (instructions.includes("at $.topics[0].title in"))
                    return { title: "Review margin" };
                return { whyNow: "A review was proposed." };
            });
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.report.topics).toHaveLength(1);
            expect(result.evidence.deterministicFit?.topicFits).toEqual([
                { index: 0, trimmed: false, outcome: "rewrite_applied" },
                { index: 1, trimmed: false, outcome: "dropped_rewrite_unavailable" },
            ]);
            expect(result.evidence.deterministicFit?.scalarRewrites).toEqual([
                { attempt: 1, path: "$.summary", status: "applied" },
                { attempt: 2, path: "$.topics[0].title", status: "applied", topicIndex: 0 },
                { attempt: 3, path: "$.topics[0].whyNow", status: "applied", topicIndex: 0 },
            ]);
            expect(p.fetch).toHaveBeenCalledTimes(4);
            expect(p.authorizeCompaction).toHaveBeenCalledTimes(3);
        });

        it("reserves a valid fallback when overflowing topics outrank it and the rewrite fails", async () => {
            const draft = report();
            const valid = { ...draft.topics[0]!, title: "Valid fourth topic", conflicts: [] };
            draft.topics[0]!.whyNow = "x".repeat(221);
            draft.topics.push(
                { ...draft.topics[0]!, title: "Second blocked topic" },
                { ...draft.topics[0]!, title: "Third blocked topic" },
                valid
            );
            const p = compactionPorts(draft, { whyNow: "The report was prepared by." });
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.report.topics).toEqual([{ ...valid, id: "topic-0" }]);
            expect(result.evidence.deterministicFit?.topicFits).toEqual([
                { index: 0, trimmed: false, outcome: "dropped_rewrite_failed" },
                { index: 1, trimmed: false, outcome: "dropped_rewrite_failed" },
                { index: 2, trimmed: false, outcome: "dropped_array_limit" },
                { index: 3, trimmed: false, outcome: "kept" },
            ]);
            expect(result.evidence.deterministicFit?.scalarRewrites).toEqual([
                {
                    attempt: 1,
                    path: "$.topics[0].whyNow",
                    status: "failed",
                    reason: "incomplete_ending",
                    topicDropped: true,
                    topicIndex: 0,
                },
                {
                    attempt: 2,
                    path: "$.topics[0].whyNow",
                    status: "failed",
                    reason: "incomplete_ending",
                    topicDropped: true,
                    topicIndex: 1,
                },
            ]);
            expect(p.fetch).toHaveBeenCalledTimes(3);
        });

        it("rewrites only an unsplittable summary with one draft-only model call", async () => {
            const draft = report();
            draft.summary = "UNSPLITTABLE ".repeat(135);
            const p = compactionPorts(draft, { summary: "Revenue is 12000." });
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.report.summary).toBe("Revenue is 12000.");
            expect(result.report.topics).toEqual([{ ...draft.topics[0], id: "topic-0" }]);
            expect(result.report.keyFigures).toEqual(draft.keyFigures);
            expect(p.fetch).toHaveBeenCalledTimes(2);
            expect(p.authorizeCompaction).toHaveBeenCalledTimes(1);
            const repair = p.observed[1]!;
            const body = JSON.stringify(repair.messages);
            expect(body).toContain("UNSPLITTABLE");
            expect(body).not.toContain(input().sources[0]!.text);
            expect(body).not.toContain("frozenSources");
            expect(body).not.toContain('"evidence"');
        });

        it("follows up once on the same field and counts both sends against the budget", async () => {
            const draft = report();
            const inventedRef = " [doc:unfrozen@v1].";
            draft.summary = "UNSPLITTABLE ".repeat(135);
            draft.topics[0]!.whyNow = "x".repeat(221);
            draft.topics.push({ ...draft.topics[0]!, title: "Another oversized topic" });
            const p = compactionPorts(draft, (messages: unknown) => {
                const instructions = JSON.stringify(messages);
                if (!instructions.includes("at $.summary in"))
                    return { whyNow: "A review was proposed." };
                return {
                    summary: instructions.includes("previous answer for this same field")
                        ? "Revenue is 12000."
                        : "x".repeat(1626 - inventedRef.length) + inventedRef,
                };
            });
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.report.summary).toBe("Revenue is 12000.");
            expect(result.report.topics).toHaveLength(1);
            expect(result.evidence.deterministicFit?.topicFits?.[1]?.outcome).toBe(
                "dropped_rewrite_unavailable"
            );
            expect(result.evidence.deterministicFit?.scalarRewrites).toEqual([
                {
                    attempt: 1,
                    path: "$.summary",
                    status: "failed",
                    reason: "over_limit",
                    returnedLength: 1626,
                },
                { attempt: 2, path: "$.summary", status: "applied", followUpOf: 1 },
                { attempt: 3, path: "$.topics[0].whyNow", status: "applied", topicIndex: 0 },
            ]);
            expect(result.evidence.compactionRepair?.outcome).toBe("succeeded");
            expect(JSON.stringify(p.observed[1]!.messages)).toContain("Aim for 1440 characters");
            expect(JSON.stringify(p.observed[1]!.messages)).toContain("aim for 240 words or fewer");
            expect(JSON.stringify(p.observed[2]!.messages)).toContain(
                "was 1626 characters and exceeded the 1600-character cap"
            );
            expect(JSON.stringify(p.observed[2]!.messages)).toContain("aim for 240 words or fewer");
            expect(JSON.stringify(p.observed[2]!.messages)).not.toContain(inventedRef.trim());
            expect(p.observed[2]!.messages.at(-1)!.content).toBe(JSON.stringify(draft));
            expect(p.fetch).toHaveBeenCalledTimes(4);
            expect(p.authorizeCompaction).toHaveBeenCalledTimes(3);
        });

        it("drops just the topic when both its first rewrite and follow-up exceed the cap", async () => {
            const draft = report();
            const valid = { ...draft.topics[0]!, title: "Other eligible topic" };
            draft.topics[0]!.whyNow = "x".repeat(221);
            draft.topics.push(valid);
            const p = compactionPorts(draft, { whyNow: "x".repeat(222) });
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.report.topics).toEqual([{ ...valid, id: "topic-0" }]);
            expect(result.evidence.deterministicFit?.scalarRewrites).toEqual([
                {
                    attempt: 1,
                    path: "$.topics[0].whyNow",
                    status: "failed",
                    reason: "over_limit",
                    returnedLength: 222,
                    topicIndex: 0,
                },
                {
                    attempt: 2,
                    path: "$.topics[0].whyNow",
                    status: "failed",
                    reason: "over_limit",
                    returnedLength: 222,
                    topicIndex: 0,
                    topicDropped: true,
                    followUpOf: 1,
                },
            ]);
            expect(p.authorizeCompaction).toHaveBeenCalledTimes(2);
        });

        function setScalar(draft: WeeklyReviewV21, path: string, text: string) {
            const keys = path
                .slice(2)
                .replace(/\[(\d+)\]/g, ".$1")
                .split(".");
            let parent: unknown = draft;
            for (const key of keys.slice(0, -1)) parent = (parent as Record<string, unknown>)[key];
            (parent as Record<string, unknown>)[keys.at(-1)!] = text;
        }

        it.each([
            ["$.headline", 120, "Revenue review."],
            ["$.brief", 340, "Reconcile recorded amounts."],
            ["$.topics[0].title", 200, "Review margin"],
            ["$.topics[0].whyItMatters", 800, "Understand margin."],
            ["$.topics[0].whyNow", 220, "A review was proposed."],
            ["$.topics[0].decisionQuestion", 500, "Which amount is authoritative?"],
            ["$.topics[0].rationale", 600, "Definitions matter."],
            ["$.topics[0].proposedNextStep", 600, "Compare definitions."],
            ["$.topics[0].proposedOwner", 120, "Alice"],
            ["$.topics[0].helpRequested", 500, "Legal review requested"],
            ["$.topics[0].recommendation.call", 140, "Reconcile definitions."],
            ["$.topics[0].recommendation.because", 240, "Recorded amounts need review."],
            ["$.topics[0].recommendation.wouldChangeIf", 160, "Definitions agree."],
        ] as const)(
            "rewrites only unsplittable %s using the draft and its exact cap",
            async (path, limit, shortened) => {
                const draft = report();
                setScalar(draft, path, "x".repeat(limit + 1));
                const original = structuredClone(draft);
                const field = path.split(".").at(-1)!;
                const p = compactionPorts(draft, { [field]: shortened });
                const result = await runWeeklyReviewV21(topicInput(), p);
                const expected = report();
                setScalar(expected, path, shortened);
                expect(result.report).toEqual({
                    ...expected,
                    topics: expected.topics.map((topic, i) => ({ ...topic, id: "topic-" + i })),
                });
                expect(draft).toEqual(original);
                expect(result.evidence.deterministicFit?.scalarRewrite).toEqual({
                    path,
                    status: "applied",
                });
                expect(p.fetch).toHaveBeenCalledTimes(2);
                expect(p.authorizeCompaction).toHaveBeenCalledTimes(1);
                expect(JSON.stringify(p.observed[1]!.messages)).toContain(path);
                expect(JSON.stringify(p.observed[1]!.messages)).toContain(
                    "at most " + limit + " characters"
                );
                expect(p.observed[1]!.messages.at(-1)!.content).toBe(JSON.stringify(draft));
                expect(JSON.stringify(p.observed[1]!.messages)).not.toContain(
                    input().sources[0]!.text
                );
                expect(JSON.stringify(p.observed[1]!.messages)).not.toContain('"evidence"');
            }
        );

        it.each([
            { whyNow: "x".repeat(221) },
            { whyNow: "An invented reference [doc:unfrozen@1]." },
            { whyNow: "A newly attached frozen reference [" + ref + "]." },
            { whyNow: "A review was proposed.", headline: "Changed another field" },
        ])("fails closed on an invalid scalar rewrite before Judge", async correction => {
            const draft = report();
            draft.topics[0]!.whyNow = "x".repeat(221);
            const p = compactionPorts(draft, correction);
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            const error = await runWeeklyReviewV21(topicInput(), p).catch(error => error);
            expect(weeklyReviewDiagnosticSnapshot(error)?.ruleCodes).toContain(
                "scalar_rewrite_failed"
            );
            expect(weeklyReviewDiagnosticSnapshot(error)?.deterministicFit?.scalarRewrite).toEqual({
                path: "$.topics[0].whyNow",
                status: "failed",
                reason: correction.whyNow === "x".repeat(221) ? "over_limit" : "schema",
            });
            expect(judge).not.toHaveBeenCalled();
            expect(p.fetch).toHaveBeenCalledTimes(correction.whyNow.length > 220 ? 3 : 2);
        });

        it("checks authority before a non-summary scalar rewrite", async () => {
            const draft = report();
            draft.topics[0]!.whyNow = "x".repeat(221);
            const p = compactionPorts(draft, { whyNow: "A review was proposed." });
            p.authorizeCompaction.mockRejectedValueOnce(Error("authority_revoked"));
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            await expect(runWeeklyReviewV21(topicInput(), p)).rejects.toThrow();
            expect(p.fetch).toHaveBeenCalledTimes(1);
            expect(judge).not.toHaveBeenCalled();
        });

        it("ends the review on a wire-side rewrite refusal even when another topic fits", async () => {
            const draft = report();
            draft.topics.push({ ...draft.topics[0]!, title: "Other eligible topic" });
            draft.topics[0]!.whyNow = "x".repeat(221);
            const p = compactionPorts(draft, { whyNow: "Unused rewrite." });
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            const refused = Error("source_authority_changed");
            const invoke = vi.fn(async (model: ResolvedChatModel) => {
                if (model !== p.generation) throw refused;
                return { result: draft };
            });
            await expect(
                runWeeklyReviewV21(topicInput(), {
                    ...p,
                    invoke: invoke as never,
                    recovery: {
                        deadlineAt: Date.now() + 300000,
                        beforeCall: async () => {},
                        onOutcome: async step =>
                            step.stage === "format_repair" ? false : undefined,
                    },
                })
            ).rejects.toBe(refused);
            expect(invoke).toHaveBeenCalledTimes(2);
            expect(judge).not.toHaveBeenCalled();
        });

        it("bounds an abort-ignoring scalar rewrite by the original run deadline", async () => {
            const draft = report();
            draft.topics[0]!.whyNow = "x".repeat(221);
            const p = compactionPorts(draft, { whyNow: "A review was proposed." });
            const send = p.fetch.getMockImplementation()!;
            p.fetch.mockImplementation((url, init) => {
                if (typeof init.body !== "string") throw Error("Expected a JSON request body");
                const request = JSON.parse(init.body);
                return request.model === "generation"
                    ? send(url, init)
                    : new Promise<Response>(() => {});
            });
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            const started = performance.now();
            const error = await runWeeklyReviewV21(topicInput(), {
                ...p,
                recovery: {
                    deadlineAt: Date.now() + 40,
                    beforeCall: async () => {},
                    onOutcome: async () => {},
                },
            }).catch(error => error);
            expect(performance.now() - started).toBeLessThan(500);
            expect(weeklyReviewDiagnosticSnapshot(error)?.ruleCodes).toContain(
                "review_deadline_exceeded"
            );
            expect(p.fetch).toHaveBeenCalledTimes(2);
            expect(judge).not.toHaveBeenCalled();
        });

        it.each([
            { summary: "x".repeat(1601) },
            { summary: "Valid short summary.", refs: [ref] },
            { summary: "Valid short summary.", extra: "unexpected" },
        ])("refuses a failed summary rewrite before Judge", async correction => {
            const draft = report();
            draft.summary = "UNSPLITTABLE ".repeat(135);
            const p = compactionPorts(draft, correction);
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            const error = await runWeeklyReviewV21(topicInput(), p).catch(error => error);
            expect(weeklyReviewDiagnosticSnapshot(error)?.ruleCodes).toContain(
                "summary_rewrite_failed"
            );
            expect(judge).not.toHaveBeenCalled();
            expect(p.fetch).toHaveBeenCalledTimes(correction.summary.length > 1600 ? 3 : 2);
        });

        it("fails closed after a rejected summary rewrite and leaves later fields alone", async () => {
            const draft = report();
            draft.summary = "UNSPLITTABLE ".repeat(135);
            draft.headline = "h".repeat(121);
            const p = compactionPorts(draft, { summary: "The report was prepared by." });
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            const error = await runWeeklyReviewV21(topicInput(), p).catch(error => error);
            expect(weeklyReviewDiagnosticSnapshot(error)).toMatchObject({
                stage: "generation_validation",
                ruleCodes: ["summary_rewrite_failed"],
            });
            expect(p.onCompaction).toHaveBeenCalledTimes(2);
            expect(p.fetch).toHaveBeenCalledTimes(2);
            expect(judge).not.toHaveBeenCalled();
        });

        it("checks permission before sending the summary rewrite", async () => {
            const draft = report();
            draft.summary = "UNSPLITTABLE ".repeat(135);
            const p = compactionPorts(draft, { summary: "Revenue is 12000." });
            p.authorizeCompaction.mockRejectedValueOnce(Error("authority_revoked"));
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            await expect(runWeeklyReviewV21(topicInput(), p)).rejects.toThrow();
            expect(p.fetch).toHaveBeenCalledTimes(1);
            expect(judge).not.toHaveBeenCalled();
        });

        it("shares the three scalar rewrite slots across Judge-driven regeneration", async () => {
            const draft = report();
            draft.summary = "UNSPLITTABLE ".repeat(135);
            draft.headline = "h".repeat(121);
            draft.brief = "b".repeat(341);
            const p = compactionPorts(draft, (messages: unknown) => {
                const instructions = JSON.stringify(messages);
                if (instructions.includes("at $.summary in"))
                    return { summary: "Revenue is 12000." };
                if (instructions.includes("at $.headline in"))
                    return { headline: "Revenue review." };
                return { brief: "Reconcile recorded amounts." };
            });
            const passing = p.validationJudge.evaluate.bind(p.validationJudge);
            const judge = vi
                .spyOn(p.validationJudge, "evaluate")
                .mockImplementation(async (request, signal) => {
                    const assessment = await passing(request, signal);
                    (assessment.judgment as Judgment).expectations[0]!.verdict = "missed";
                    return assessment;
                });
            const beforeCall = vi.fn(async () => {});
            const onOutcome = vi.fn(async () => {});
            const error = await runWeeklyReviewV21(topicInput(), {
                ...p,
                recovery: { deadlineAt: Date.now() + 300000, beforeCall, onOutcome },
            }).catch(error => error);
            expect(weeklyReviewDiagnosticSnapshot(error)?.ruleCodes).toContain(
                "summary_rewrite_failed"
            );
            expect(judge).toHaveBeenCalledTimes(1);
            expect(
                p.observed.filter(request => request.model === "compaction-repair")
            ).toHaveLength(3);
            expect(
                p.observed.filter(request => request.model === "generation").length
            ).toBeGreaterThan(1);
            expect(beforeCall).toHaveBeenCalled();
            expect(onOutcome).toHaveBeenCalled();
        });

        it("does not compact a truncated response even if it contains complete JSON", async () => {
            const p = compactionPorts(report(), report(), "length");
            const error = await runWeeklyReviewV21(topicInput(), p).catch(error => error);
            expect(weeklyReviewDiagnosticSnapshot(error)).toMatchObject({
                stage: "generation",
                ruleCodes: ["generation_output_truncated"],
            });
            expect(p.fetch).toHaveBeenCalledTimes(1);
            expect(p.authorizeCompaction).not.toHaveBeenCalled();
            expect(p.onCompaction).not.toHaveBeenCalled();
        });

        it.each(["size", "citation", "derivation", "arithmetic", "combined"] as const)(
            "fits %s before validation and Judge without a repair send",
            async kind => {
                const draft = report();
                if (kind === "size" || kind === "combined")
                    draft.topics[0]!.facts = Array.from({ length: 7 }, () => ({
                        text: "Revenue is 12000.",
                        refs: [ref],
                    }));
                if (kind === "citation" || kind === "combined")
                    draft.topics[0]!.facts[0]!.refs = [ref, "doc:unfrozen@v1"];
                // A claim citing an unfrozen source is dropped whole; keep the topic.
                if (kind === "citation")
                    draft.topics[0]!.facts.push({ text: "Cost is 3000.", refs: [ref] });
                if (kind === "derivation" || kind === "combined")
                    draft.keyFigures[0]!.derivation!.inputs[0]!.value = 12001;
                if (kind === "arithmetic") draft.keyFigures[0]!.value = "11999";
                const p = compactionPorts(draft, report());
                const judge = vi.spyOn(p.validationJudge, "evaluate");
                const result = await runWeeklyReviewV21(topicInput(), p);
                expect(result.report.topics[0]!.facts.length).toBeLessThanOrEqual(6);
                expect(result.report.topics[0]!.facts[0]!.refs).toEqual([ref]);
                if (kind === "derivation" || kind === "arithmetic" || kind === "combined")
                    expect(result.report.keyFigures).toEqual([]);
                if (kind === "citation") {
                    expect(result.report.topics[0]!.facts).toEqual([
                        { text: "Cost is 3000.", refs: [ref] },
                    ]);
                    expect(result.evidence.deterministicFit?.counts).toMatchObject({
                        invalid_citation_ref: 1,
                        claim_citation_invalid: 1,
                    });
                }
                if (kind === "arithmetic")
                    expect(result.evidence.deterministicFit?.dropped).toEqual([
                        { path: "keyFigures[0]", reason: "invalid_numeric_derivation", count: 1 },
                    ]);
                expect(result.evidence.compactionRepair).toBeUndefined();
                expect(p.authorizeCompaction).not.toHaveBeenCalled();
                expect(p.fetch).toHaveBeenCalledTimes(1);
                expect(judge).toHaveBeenCalledTimes(1);
            }
        );

        it("drops an unsupported topic before Judge and reports the explicit fit code", async () => {
            const draft = report();
            draft.topics[0]!.facts[0]!.refs = ["doc:unfrozen@1"];
            const p = compactionPorts(draft, report());
            const judge = vi.spyOn(p.validationJudge, "evaluate");
            await expect(runWeeklyReviewV21(topicInput(), p)).rejects.toThrow(
                "deterministic_fit_no_topics"
            );
            expect(judge).not.toHaveBeenCalled();
            expect(p.fetch).toHaveBeenCalledTimes(1);
        });

        it("repairs only a recommendation that loses all frozen refs", async () => {
            const draft = report();
            draft.topics[0]!.recommendation!.refs = ["doc:unfrozen@1"];
            const corrected = report();
            corrected.topics[0]!.conflicts = [];
            const p = compactionPorts(draft, corrected);
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.evidence.deterministicFit).toMatchObject({
                dropped: [
                    {
                        path: "topics[0].recommendation.refs",
                        reason: "invalid_citation_ref",
                        count: 1,
                    },
                ],
            });
            expect(result.evidence.compactionRepair?.classes).toEqual(["citation"]);
            expect(result.report.topics[0]!.recommendation!.refs).toEqual([ref]);
            expect(result.report.topics[0]!.conflicts).toEqual(draft.topics[0]!.conflicts);
            expect(p.fetch).toHaveBeenCalledTimes(2);
        });

        it.each(["still oversized"] as const)(
            "refuses an invalid scalar rewrite with %s without a second repair or Judge",
            async failure => {
                const draft = report();
                draft.headline = "x".repeat(121);
                const corrected = failure === "still oversized" ? draft : report();
                const p = compactionPorts(draft, corrected);
                const judge = vi.spyOn(p.validationJudge, "evaluate");
                const error = await runWeeklyReviewV21(topicInput(), p).catch(error => error);
                expect(weeklyReviewDiagnosticSnapshot(error)).toMatchObject({
                    ruleCodes: ["scalar_rewrite_failed"],
                    compactionRepair: expect.objectContaining({
                        outcome: "failed",
                        before: expect.anything(),
                    }),
                });
                expect(p.fetch).toHaveBeenCalledTimes(2);
                expect(p.authorizeCompaction).toHaveBeenCalledTimes(1);
                expect(judge).not.toHaveBeenCalled();
            }
        );

        it("rewrites a required field after dropping an unrelated incorrect derivation", async () => {
            const draft = report();
            draft.headline = "x".repeat(121);
            draft.keyFigures[0]!.value = "9001";
            const p = compactionPorts(draft, { headline: "Revenue review." });
            const result = await runWeeklyReviewV21(topicInput(), p);
            expect(result.report.keyFigures).toEqual([]);
            expect(result.report.headline).toBe("Revenue review.");
            expect(p.fetch).toHaveBeenCalledTimes(2);
            expect(p.authorizeCompaction).toHaveBeenCalledTimes(1);
            expect(result.evidence.deterministicFit).toMatchObject({
                counts: { invalid_numeric_derivation: 1 },
                scalarRewrite: { path: "$.headline", status: "applied" },
            });
        });

        it.each(["label", "value"] as const)(
            "drops an optional figure with an overlong %s before rewrite",
            async field => {
                const draft = report();
                draft.keyFigures[0]![field] = "x".repeat(field === "label" ? 33 : 65);
                const p = compactionPorts(draft, {});
                const result = await runWeeklyReviewV21(topicInput(), p);
                expect(result.report.keyFigures).toEqual([]);
                expect(result.evidence.deterministicFit?.scalarRewrite).toBeUndefined();
                expect(p.authorizeCompaction).not.toHaveBeenCalled();
                expect(
                    p.observed.filter(request => request.model === "compaction-repair")
                ).toHaveLength(0);
            }
        );

        it.each(["unsupported owner", "invalid type"] as const)(
            "never repairs a size violation mixed with %s",
            async other => {
                const draft = report();
                draft.headline = "x".repeat(121);
                if (other === "unsupported owner")
                    draft.topics[0]!.proposedOwner = "Unfrozen owner";
                const raw = other === "invalid type" ? { ...draft, headline: 42 } : draft;
                const p = compactionPorts(raw, report());
                await expect(runWeeklyReviewV21(topicInput(), p)).rejects.toBeInstanceOf(
                    WeeklyReviewDiagnosticError
                );
                expect(p.fetch).toHaveBeenCalledTimes(1);
                expect(p.authorizeCompaction).not.toHaveBeenCalled();
                expect(p.onCompaction).not.toHaveBeenCalled();
            }
        );

        it("rechecks compaction authority and never sends on revocation", async () => {
            const draft = report();
            draft.headline = "x".repeat(121);
            const p = compactionPorts(draft, report());
            p.authorizeCompaction.mockRejectedValueOnce(Error("authority_revoked"));
            const error = await runWeeklyReviewV21(topicInput(), p).catch(error => error);
            expect(weeklyReviewDiagnosticSnapshot(error)).toMatchObject({
                compactionRepair: { outcome: "failed" },
            });
            expect(p.fetch).toHaveBeenCalledTimes(1);
        });

        it("retains successful compaction metrics when Judge rejects it", async () => {
            const draft = report();
            draft.topics[0]!.recommendation!.refs = ["doc:unfrozen@1"];
            const p = compactionPorts(draft, report());
            const passing = p.validationJudge.evaluate.bind(p.validationJudge);
            vi.spyOn(p.validationJudge, "evaluate").mockImplementation(async (request, signal) => {
                const assessment = await passing(request, signal);
                (assessment.judgment as Judgment).expectations[0]!.verdict = "missed";
                return assessment;
            });
            const error = await runWeeklyReviewV21(topicInput(), p).catch(error => error);
            expect(weeklyReviewDiagnosticSnapshot(error)).toMatchObject({
                stage: "judge",
                compactionRepair: {
                    outcome: "succeeded",
                    before: expect.anything(),
                    after: expect.anything(),
                },
            });
            expect(p.fetch).toHaveBeenCalledTimes(2);
        });
    });
    async function failure(p: ReturnType<typeof ports>) {
        try {
            await runWeeklyReviewV21(topicInput(), {
                ...p,
                invoke: p.invoke as never,
                budgetProfile: "topic-first",
            });
            throw new Error("Expected rejection");
        } catch (error) {
            expect(error).toBeInstanceOf(WeeklyReviewDiagnosticError);
            const snapshot = weeklyReviewDiagnosticSnapshot(error)!;
            const { criticalExpectations, ...contentFree } = snapshot;
            if (criticalExpectations)
                expect(criticalExpectations).toEqual([
                    { expectationId: "required-0", sourceRef: ref, verdict: "missed" },
                ]);
            const serialized = JSON.stringify(contentFree);
            for (const privateValue of [
                ref,
                "Revenue",
                "Alice",
                "Finance",
                "PRIVATE_CANARY",
                "Synthetic assessment",
            ])
                expect(serialized).not.toContain(privateValue);
            expect(
                snapshot.ruleCodes.every(code => WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES.includes(code))
            ).toBe(true);
            expect(Object.keys(snapshot.counts).sort()).toEqual(
                [
                    "sourceUnits",
                    "evidenceBytes",
                    "messageBytes",
                    "citationsChecked",
                    "citationsFailed",
                ].sort()
            );
            return { error: error as Error, snapshot };
        }
    }
    it.each([
        ["json_invalid", "generation_output_json_invalid"],
        ["schema_invalid", "generation_output_schema_invalid"],
        ["output_too_large", "generation_output_too_large"],
        ["output_truncated", "generation_output_truncated"],
        [undefined, "generation_structured_output_invalid"],
    ] as const)("audits a pre-validation generation failure (%s)", async (reason, code) => {
        const p = ports();
        const structuredFailure = new InvalidStructuredAttemptError(reason);
        structuredFailure.message = "PRIVATE_CANARY";
        p.invoke.mockRejectedValue(structuredFailure);
        const { error, snapshot } = await failure(p);
        expect(error.message).toBe(code);
        expect(snapshot.stage).toBe("generation");
        expect(snapshot.ruleCodes).toEqual([code]);
        expect(snapshot.counts).toMatchObject({
            sourceUnits: 1,
            citationsChecked: null,
            citationsFailed: null,
        });
        expect(p.invoke).toHaveBeenCalledTimes(1);
        expect(p.authorizeDispatch).toHaveBeenCalledTimes(1);
        expect(p.authorizeDispatch).toHaveBeenCalledWith("generation");
    });
    it.each([
        [
            "report_schema_invalid",
            (r: WeeklyReviewV21) => {
                r.headline = "PRIVATE_CANARY".repeat(10);
            },
        ],
        [
            "deterministic_fit_no_topics",
            (r: WeeklyReviewV21) => {
                r.topics[0]!.facts[0]!.refs = ["PRIVATE_CANARY"];
            },
        ],
        [
            "unsupported_proposal_detail",
            (r: WeeklyReviewV21) => {
                r.topics[0]!.proposedOwner = "PRIVATE_CANARY";
            },
        ],
    ] as const)("identifies %s without field values", async (code, mutate) => {
        const p = ports(),
            r = report();
        mutate(r);
        p.invoke.mockResolvedValue({
            result: r,
            usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        });
        const { snapshot } = await failure(p);
        expect(snapshot.stage).toBe("generation_validation");
        expect(snapshot.ruleCodes).toEqual([code]);
        expect(p.authorizeDispatch).toHaveBeenCalledTimes(1);
    });
    it("identifies a generic near-limit schema rejection", async () => {
        const p = ports(),
            r = report();
        r.headline = "x".repeat(121);
        p.invoke.mockResolvedValue({
            result: r,
            usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        });
        expect((await failure(p)).snapshot.ruleCodes).toEqual(["report_schema_invalid"]);
    });
    it.each([
        [
            "Evaluation input exceeds 14000 bytes; explicitly prepare smaller scenario excerpts. Nothing was truncated.",
            "evaluation_input_budget_exceeded",
        ],
        [
            "Invalid evaluation input. Use the versioned scenario/expectation/output schema.",
            "evaluation_input_schema_invalid",
        ],
        [
            "Expectation evidence must quote an available source at the scenario cutoff.",
            "expectation_source_citation_invalid",
        ],
        ["PRIVATE_CANARY", "evaluation_input_invalid"],
    ])("identifies evaluation rejection using fixed rules (%s)", async (message, code) => {
        const original = evaluationInputModule.parseEvaluationInput;
        const spy = vi
            .spyOn(evaluationInputModule, "parseEvaluationInput")
            .mockImplementation((raw, limit) => {
                if ((raw as { actual?: { summary?: string } }).actual?.summary === report().summary)
                    throw new Error(message);
                return original(raw, limit);
            });
        try {
            const { snapshot } = await failure(ports());
            expect(snapshot.stage).toBe("evaluation_input");
            expect(snapshot.ruleCodes).toEqual([code]);
            expect(snapshot.counts.messageBytes).toBeGreaterThan(0);
        } finally {
            spy.mockRestore();
        }
    });
    it.each([
        [
            "judge_schema_invalid",
            (j: Judgment) => {
                j.ratings[0]!.score = 99 as never;
            },
        ],
        [
            "judge_coverage_invalid",
            (j: Judgment) => {
                j.expectations = [];
            },
        ],
        [
            "judge_evidence_quote_invalid",
            (j: Judgment) => {
                j.ratings[0]!.evidence = j.ratings[0]!.evidence.map((e, index) =>
                    index === 0 ? { ...e, quote: "PRIVATE_CANARY" } : e
                );
            },
        ],
        [
            "judge_expectation_verdict_invalid",
            (j: Judgment) => {
                j.expectations[0]!.verdict = "violated";
            },
        ],
        [
            "judge_source_evidence_missing",
            (j: Judgment) => {
                j.expectations[0]!.evidence = j.expectations[0]!.evidence.filter(
                    e => e.kind === "output"
                );
            },
        ],
        [
            "judge_output_evidence_missing",
            (j: Judgment) => {
                j.expectations[0]!.evidence = j.expectations[0]!.evidence.filter(
                    e => e.kind === "source"
                );
            },
        ],
        [
            "judge_rating_output_evidence_missing",
            (j: Judgment) => {
                j.ratings[0]!.evidence = j.ratings[0]!.evidence.filter(e => e.kind === "source");
            },
        ],
        [
            "judge_rating_source_evidence_missing",
            (j: Judgment) => {
                j.ratings[0]!.evidence = j.ratings[0]!.evidence.filter(e => e.kind === "output");
            },
        ],
        [
            "judge_critical_expectation_missed",
            (j: Judgment) => {
                j.expectations[0]!.verdict = "missed";
            },
        ],
        [
            "judge_status_partial",
            (j: Judgment) => {
                j.ratings[0]!.score = null;
            },
        ],
        ...RATED_CRITERIA.map(
            criterion =>
                [
                    `judge_metric_${criterion}_below_threshold`,
                    (j: Judgment) => {
                        j.ratings.find(r => r.criterion === criterion)!.score = 2;
                    },
                ] as const
        ),
    ] as const)("identifies %s without assessment content", async (code, mutate) => {
        const p = ports(),
            original = passingJudge();
        p.validationJudge = {
            ...original,
            evaluate: async (request, signal) => {
                const answer = await original.evaluate(request, signal);
                mutate(answer.judgment as Judgment);
                return answer;
            },
        };
        const { error, snapshot } = await failure(p);
        expect(error.message).toBe("judge_admission_failed");
        expect(snapshot.stage).toBe("judge");
        expect(snapshot.ruleCodes).toContain(code);
        if (code === "judge_evidence_quote_invalid")
            expect(snapshot.counts.citationsFailed).toBe(1);
        if (code === "judge_schema_invalid") expect(snapshot.counts.citationsChecked).toBeNull();
    });
    it("keeps arbitrary provider text out of diagnostics", async () => {
        const p = ports();
        p.validationJudge = {
            ...passingJudge(),
            evaluate: async () => {
                throw new Error("PRIVATE_CANARY");
            },
        };
        const { snapshot } = await failure(p);
        expect(snapshot.ruleCodes).toContain("provider-error");
        expect(snapshot.counts.citationsChecked).toBeNull();
    });
    it("keeps observer failures from changing assessment", async () => {
        const assessed = await evaluateVantage(weeklyReviewEvaluation(report(), input()), {
            judge: passingJudge(),
            onDiagnostic: () => {
                throw new Error("PRIVATE_CANARY");
            },
        });
        expect(assessed.verdict).toBe("pass");
        expect(assessed.error).toBeNull();
    });
    it("identifies invalid Judge setup after Generation", async () => {
        const p = ports();
        try {
            await runWeeklyReviewV21(topicInput(), {
                ...p,
                validationJudge: undefined,
                invoke: p.invoke as never,
                budgetProfile: "topic-first",
                judgeTimeoutMs: NaN,
            });
            throw new Error("Expected setup failure");
        } catch (error) {
            expect((error as Error).message).toBe(
                "Invalid validation judge limits or configuration identity."
            );
            expect(weeklyReviewDiagnosticSnapshot(error)?.ruleCodes).toEqual([
                "judge_setup_invalid",
            ]);
        }
    });
    it("does not attach snapshots to legacy failures or forged objects", async () => {
        const p = ports();
        p.invoke.mockResolvedValue({
            result: {} as never,
            usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        });
        try {
            await run(p);
        } catch (error) {
            expect(weeklyReviewDiagnosticSnapshot(error)).toBeNull();
        }
        expect(
            weeklyReviewDiagnosticSnapshot({ stage: "judge", ruleCodes: ["PRIVATE_CANARY"] })
        ).toBeNull();
    });
    it("sanitizes numeric counts and returns independent snapshot copies", () => {
        const error = new WeeklyReviewDiagnosticError("PRIVATE_CANARY", {
            stage: "judge",
            ruleCodes: ["judge_admission_failed", "PRIVATE_CANARY" as never],
            counts: {
                sourceUnits: 1,
                evidenceBytes: NaN,
                messageBytes: Infinity,
                citationsChecked: -1,
                citationsFailed: 1.2,
            },
        });
        const snapshot = weeklyReviewDiagnosticSnapshot(error)!;
        expect(snapshot).toEqual({
            stage: "judge",
            ruleCodes: ["judge_admission_failed"],
            counts: {
                sourceUnits: 1,
                evidenceBytes: null,
                messageBytes: null,
                citationsChecked: null,
                citationsFailed: null,
            },
        });
        snapshot.ruleCodes.push("timeout");
        snapshot.counts.sourceUnits = 999;
        expect(weeklyReviewDiagnosticSnapshot(error)!.ruleCodes).toEqual([
            "judge_admission_failed",
        ]);
        expect(weeklyReviewDiagnosticSnapshot(error)!.counts.sourceUnits).toBe(1);
    });
});
