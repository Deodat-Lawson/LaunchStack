import { describe, expect, it, vi } from "vitest";
import type { invokeStructuredAttempt, ResolvedChatModel } from "@launchstack/llm";
import {
    WeeklyReviewV21Schema,
    type WeeklyReviewInput,
    type WeeklyReviewV21,
} from "./weekly-review-v21";
import {
    assertWeeklyReviewCompaction,
    inspectWeeklyReviewCompaction,
    repairWeeklyReviewCompaction,
    sanitizeWeeklyReviewCompactionRecord,
    sanitizeWeeklyReviewShape,
    weeklyReviewCompactionAfter,
    weeklyReviewShape,
} from "./weekly-review-compaction";

const sources: WeeklyReviewInput["sources"] = [
    {
        ref: "doc:1@1",
        text: "Revenue is USD 12000. Sales reports USD 18000 including unsigned opportunities. Release is not approved. Security review is pending.",
        version: "1",
        hash: "1".repeat(64),
        purpose: "company-architecture",
        title: "Synthetic operating context",
    },
    {
        ref: "doc:2@1",
        text: "A release owner is required. The review is pending.",
        version: "1",
        hash: "2".repeat(64),
        purpose: "workspace-required",
        title: "Synthetic release requirements",
    },
];
function report(): WeeklyReviewV21 {
    return {
        schemaVersion: "vantage-weekly-review/v2.1",
        headline: "Review release readiness.",
        brief: "Release is not approved.",
        summary: "Release is not approved. Security review is pending.",
        keyFigures: [],
        topics: [
            {
                title: "Release decision.",
                facts: [
                    {
                        text: "Release is not approved. Security review is pending.",
                        refs: ["doc:1@1"],
                    },
                ],
                conflicts: [],
                whyItMatters: "Release is not approved.",
                whyNow: "Security review is pending.",
                decisionQuestion: "Should the release wait?",
                rationale: "Security review is pending.",
                recommendation: {
                    call: "Wait for review.",
                    confidence: "medium",
                    because: "Security review is pending.",
                    refs: ["doc:1@1"],
                    wouldChangeIf: "Security review is complete.",
                },
                proposedNextStep: "Record the security decision.",
                unknowns: ["Who owns release approval?"],
                proposedOwner: null,
                proposedDue: null,
                helpRequested: null,
            },
        ],
    };
}
const inspect = (candidate: unknown) =>
    inspectWeeklyReviewCompaction(candidate, WeeklyReviewV21Schema, sources);
describe("bounded Weekly Review compaction", () => {
    it.each([
        ["Release is approved; only for staging.", "Release is approved;"],
        ["Release is approved. Only for staging.", "Release is approved."],
        ["Release is approved. Unless the security review fails.", "Release is approved."],
        ["Release is approved. Subject to a named rollback owner.", "Release is approved."],
        ["Release is approved. This applies only to staging.", "Release is approved."],
    ])("keeps restrictive qualifiers atomic in %s", (original, shortened) => {
        const before = report(),
            after = report();
        before.topics[0]!.facts[0]!.text = original;
        after.topics[0]!.facts[0]!.text = shortened;
        expect(() => assertWeeklyReviewCompaction(before, after, sources)).toThrow(
            "compaction_repair_failed"
        );
        after.topics[0]!.facts[0]!.text = original;
        expect(() => assertWeeklyReviewCompaction(before, after, sources)).not.toThrow();
    });
    it("records all capped array and string dimensions without content and reads older shape records", () => {
        const before = report();
        before.keyFigures = [
            {
                label: "Revenue",
                value: "USD 12000",
                tone: "neutral",
                refs: ["doc:1@1"],
                derivation: { op: "sum", inputs: [{ value: 12000, ref: "doc:1@1" }] },
            },
        ];
        const shape = weeklyReviewShape(before);
        expect(shape.keyFigures).toEqual([
            {
                index: 0,
                labelLength: 7,
                valueLength: 9,
                refs: { count: 1, lengths: [7] },
                derivationInputCount: 1,
                derivationInputRefLengths: [7],
            },
        ]);
        expect(shape.topics[0]).toMatchObject({
            unknownCount: 1,
            unknownTextLengths: [26],
            factRefs: [{ count: 1, lengths: [7] }],
            conflictRefs: [],
            recommendationRefs: { count: 1, lengths: [7] },
        });
        expect(sanitizeWeeklyReviewShape(shape)).toEqual(shape);
        const old = {
            bytes: shape.bytes,
            topicCount: shape.topicCount,
            keyFigureCount: shape.keyFigureCount,
            textLengths: shape.textLengths,
            topics: shape.topics.map(topic => ({
                index: topic.index,
                facts: topic.facts,
                conflicts: topic.conflicts,
                factTextLengths: topic.factTextLengths,
                conflictTextLengths: topic.conflictTextLengths,
                textLengths: topic.textLengths,
            })),
        };
        expect(sanitizeWeeklyReviewShape(old)).toEqual(old);
        expect(
            sanitizeWeeklyReviewCompactionRecord({
                classes: ["schema_size"],
                before: old,
                outcome: "failed",
            })
        ).toBeDefined();
        expect(JSON.stringify(shape)).not.toContain("doc:1@1");
        expect(JSON.stringify(shape)).not.toContain("Revenue");
        expect(
            sanitizeWeeklyReviewShape({
                ...shape,
                keyFigures: [{ ...shape.keyFigures![0], title: "private" }],
            })
        ).toBeUndefined();
    });
    it("records exact size paths, maximums and current character/count sizes", () => {
        const before = report();
        before.topics[0]!.facts = Array.from({ length: 7 }, () => ({
            text: "Release is not approved. ".repeat(30).trim(),
            refs: ["doc:1@1"],
        }));
        const result = inspect(before);
        expect(result.eligible).toBe(true);
        expect(result.classes).toEqual(["schema_size"]);
        expect(result.violations).toContainEqual({
            class: "schema_size",
            path: "$.topics[0].facts",
            rule: "too_big",
            limit: 6,
            currentSize: 7,
        });
        expect(result.violations).toContainEqual({
            class: "schema_size",
            path: "$.topics[0].facts[0].text",
            rule: "too_big",
            limit: 600,
            currentSize: 749,
        });
        expect(result.before.topics[0]).toMatchObject({
            facts: 7,
            factTextLengths: Array(7).fill(749),
        });
    });
    it("combines citation and numeric-input violations in one inspection", () => {
        const before = report();
        before.topics[0]!.facts[0]!.refs = ["doc:missing@1"];
        before.keyFigures = [
            {
                label: "Revenue gap",
                value: "USD 5999",
                tone: "concern",
                refs: ["doc:1@1"],
                derivation: {
                    op: "difference",
                    inputs: [
                        { value: 18000, ref: "doc:1@1" },
                        { value: 12001, ref: "doc:1@1" },
                    ],
                },
            },
        ];
        const result = inspect(before);
        expect(result.eligible).toBe(true);
        expect(result.classes).toEqual(["citation", "derivation"]);
        expect(result.violations).toContainEqual({
            class: "citation",
            path: "$.topics[0].facts[0].refs[0]",
            rule: "invalid_source_citation",
            invalidInput: "doc:missing@1",
        });
        expect(result.violations).toContainEqual({
            class: "derivation",
            path: "$.keyFigures[0].derivation.inputs[1].value",
            rule: "unsupported_derivation_input",
            invalidInput: 12001,
        });
    });
    it("does not repair wrong arithmetic on fully supported inputs", () => {
        const before = report();
        before.keyFigures = [
            {
                label: "Revenue gap",
                value: "USD 5999",
                tone: "concern",
                refs: ["doc:1@1"],
                derivation: {
                    op: "difference",
                    inputs: [
                        { value: 18000, ref: "doc:1@1" },
                        { value: 12000, ref: "doc:1@1" },
                    ],
                },
            },
        ];
        expect(inspect(before)).toMatchObject({
            eligible: false,
            excludedCodes: ["invalid_numeric_derivation"],
        });
    });
    it("does not let size violations hide an unsupported owner or schema error", () => {
        const before = report();
        before.summary = "x".repeat(1601);
        before.topics[0]!.proposedOwner = "Invented person";
        expect(inspect(before)).toMatchObject({
            eligible: false,
            excludedCodes: ["unsupported_proposal_detail"],
        });
        expect(inspect({ ...before, keyFigures: "bad type" })).toMatchObject({
            eligible: false,
            excludedCodes: ["report_schema_invalid"],
        });
    });
    it("does not repair a mismatched derivation registry membership", () => {
        const before = report();
        before.keyFigures = [
            {
                label: "Count",
                value: "1",
                tone: "neutral",
                refs: ["doc:2@1"],
                derivation: { op: "count", inputs: [{ value: 12001, ref: "doc:1@1" }] },
            },
        ];
        expect(inspect(before)).toMatchObject({
            eligible: false,
            excludedCodes: ["derivation_reference_mismatch"],
        });
    });
    it("allows dropping least material facts and extracting complete sentences", () => {
        const before = report();
        before.topics[0]!.facts.push({ text: "A release owner is required.", refs: ["doc:2@1"] });
        const after = structuredClone(before);
        after.summary = "Security review is pending.";
        after.topics[0]!.facts = [{ text: "Release is not approved.", refs: ["doc:1@1"] }];
        expect(() => assertWeeklyReviewCompaction(before, after, sources)).not.toThrow();
    });
    it("allows merging related original facts with their combined frozen citations", () => {
        const before = report();
        before.topics[0]!.facts = [
            { text: "Release is not approved.", refs: ["doc:1@1"] },
            { text: "A release owner is required.", refs: ["doc:2@1"] },
        ];
        const after = structuredClone(before);
        after.topics[0]!.facts = [
            {
                text: "Release is not approved. A release owner is required.",
                refs: ["doc:1@1", "doc:2@1"],
            },
        ];
        expect(() => assertWeeklyReviewCompaction(before, after, sources)).not.toThrow();
        after.topics[0]!.facts[0]!.refs = ["doc:1@1"];
        expect(() => assertWeeklyReviewCompaction(before, after, sources)).toThrow(
            "compaction_repair_failed"
        );
    });
    it.each(["Release is approved.", "Security review is complete.", "Revenue doubled."])(
        "refuses a new or polarity-flipped claim %s",
        text => {
            const before = report(),
                after = report();
            after.topics[0]!.facts[0]!.text = text;
            expect(() => assertWeeklyReviewCompaction(before, after, sources)).toThrow(
                "compaction_repair_failed"
            );
        }
    );
    it("refuses moving a valid claim to a different supporting source", () => {
        const before = report(),
            after = report();
        after.topics[0]!.facts[0]!.refs = ["doc:2@1"];
        expect(() => assertWeeklyReviewCompaction(before, after, sources)).toThrow(
            "compaction_repair_failed"
        );
    });
    it("permits frozen ref correction and refuses a new nonfrozen source", () => {
        const before = report(),
            after = report();
        before.topics[0]!.facts[0]!.refs = ["doc:missing@1"];
        expect(() => assertWeeklyReviewCompaction(before, after, sources)).not.toThrow();
        after.topics[0]!.facts[0]!.refs = ["web:invented"];
        expect(() => assertWeeklyReviewCompaction(before, after, sources)).toThrow(
            "compaction_repair_failed"
        );
    });
    it("permits correcting exact source inputs and only the derived numeric rendering", () => {
        const before = report();
        const evidence = sources.map(source =>
            source.ref === "doc:1@1" ? { ...source, text: "Revenue $18000. Cost $12000." } : source
        );
        before.keyFigures = [
            {
                label: "Revenue gap",
                value: "$5999",
                tone: "concern",
                refs: ["doc:1@1"],
                derivation: {
                    op: "difference",
                    inputs: [
                        { value: 18000, ref: "doc:1@1" },
                        { value: 12001, ref: "doc:1@1" },
                    ],
                },
            },
        ];
        const after = structuredClone(before);
        after.keyFigures[0]!.derivation!.inputs[1]!.value = 12000;
        after.keyFigures[0]!.value = "$6000";
        expect(() => assertWeeklyReviewCompaction(before, after, evidence)).not.toThrow();
        after.keyFigures[0]!.value = "€6000";
        expect(() => assertWeeklyReviewCompaction(before, after, evidence)).toThrow(
            "compaction_repair_failed"
        );
        after.keyFigures = [];
        expect(() => assertWeeklyReviewCompaction(before, after, evidence)).not.toThrow();
    });
    it("bounds content-free shape diagnostics and rejects unknown diagnostic keys", () => {
        const before = report(),
            shape = weeklyReviewShape(before);
        expect(sanitizeWeeklyReviewShape(shape)).toEqual(shape);
        expect(JSON.stringify(shape)).not.toContain(before.summary);
        expect(sanitizeWeeklyReviewShape({ ...shape, sourceText: "private" })).toBeUndefined();
        expect(
            sanitizeWeeklyReviewCompactionRecord({
                outcome: "attempted",
                classes: ["citation"],
                before: shape,
            })
        ).toBeDefined();
        expect(
            sanitizeWeeklyReviewCompactionRecord({
                outcome: "attempted",
                classes: ["anything"],
                before: shape,
            })
        ).toBeUndefined();
    });
    it("sends exactly one bounded request with violations and frozen text, and records failed-after shape privately", async () => {
        const before = report();
        before.topics[0]!.facts[0]!.refs = ["unknown"];
        const after = report();
        after.topics[0]!.facts[0]!.text = "Release is approved.";
        const invoke = vi.fn(async () => ({
            result: after,
            usage: {},
        })) as unknown as typeof invokeStructuredAttempt;
        const authorize = vi.fn(async () => {});
        try {
            await repairWeeklyReviewCompaction({
                schema: WeeklyReviewV21Schema,
                candidate: before,
                sources,
                inspection: inspect(before),
                model: {} as ResolvedChatModel,
                invoke,
                limits: { timeoutMs: 1000, maxInputBytes: 80000, maxOutputTokens: 8000 },
                authorize,
            });
            expect.fail("New claim must fail");
        } catch (error) {
            expect(weeklyReviewCompactionAfter(error)).toEqual(weeklyReviewShape(after));
        }
        expect(invoke).toHaveBeenCalledTimes(1);
        const args = vi.mocked(invoke).mock.calls[0]!;
        expect(args[3]).toMatchObject({
            maxInputBytes: 80000,
            maxOutputTokens: 8000,
            beforeDispatch: authorize,
        });
        expect(JSON.stringify(args[2])).toContain("invalid_source_citation");
        expect(JSON.stringify(args[2])).toContain("doc:1@1");
    });
});
