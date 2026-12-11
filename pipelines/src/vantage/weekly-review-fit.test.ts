import { describe, expect, it } from "vitest";
import { applyWeeklyReviewScalarRewrite, fitWeeklyReview } from "./weekly-review-fit";
import { sanitizeWeeklyReviewFitRecord } from "./weekly-review-fit-record";
import { weeklyReviewKnownInlineRefs } from "./weekly-review-sentences";
import { WEEKLY_REVIEW_TEXT_LIMITS } from "./weekly-review-text-limits";

const input = {
    sources: [
        {
            ref: "required",
            purpose: "workspace-required",
            text: "There are 12 accounts and 3 regions.",
        },
        { ref: "other", purpose: "retrieved", text: "Other evidence counts 12 accounts." },
        { ref: "watched", purpose: "retrieved", text: "Watched evidence." },
    ],
    priorityRefs: ["watched"],
};
const fact = (text = "A fact", refs = ["other"]) => ({ text, refs });
const topic = (facts: unknown[] = [fact()]) => ({
    title: "Topic",
    facts,
    conflicts: [],
    unknowns: [],
    recommendation: null,
    whyNow: "Now",
    whyItMatters: "Matters",
    decisionQuestion: "Decide?",
    rationale: "Reason",
    proposedNextStep: "",
    proposedOwner: null,
    proposedDue: null,
    helpRequested: null,
});
const report = () => ({
    schemaVersion: "vantage-weekly-review/v2.1",
    headline: "Headline",
    brief: "Brief",
    summary: "Summary",
    keyFigures: [],
    topics: [topic()],
});
const fitted = (raw: unknown) => fitWeeklyReview(raw, input).result as ReturnType<typeof report>;

describe("deterministic weekly review fitting", () => {
    it("records original indexes when item removals precede array overflow", () => {
        const raw = {
            ...report(),
            topics: [
                topic([fact("unsupported", ["missing"])]),
                topic([
                    fact("x".repeat(601)),
                    ...Array.from({ length: 7 }, (_, i) => fact("fact " + "abcdefg"[i])),
                ]),
                topic(),
                topic(),
                topic(),
            ],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.record.dropped).toEqual([
            { path: "topics[0].facts[0].refs", reason: "invalid_citation_ref", count: 1 },
            { path: "topics[0].facts[0]", reason: "unsupported_item", count: 1 },
            { path: "topics[0]", reason: "topic_without_facts", count: 1 },
            { path: "topics[1].facts[0]", reason: "item_string_limit", count: 1 },
            { path: "topics[1].facts[7]", reason: "array_limit", count: 1 },
            { path: "topics[4]", reason: "array_limit", count: 1 },
        ]);
        expect((fit.result as typeof raw).topics[0]!.facts).toEqual(
            raw.topics[1]!.facts.slice(1, 7)
        );
        expect(fit.record.topicFits).toEqual([
            { index: 0, trimmed: false, outcome: "dropped_no_facts" },
            { index: 1, trimmed: false, outcome: "kept" },
            { index: 2, trimmed: false, outcome: "kept" },
            { index: 3, trimmed: false, outcome: "kept" },
            { index: 4, trimmed: false, outcome: "dropped_array_limit" },
        ]);
    });
    it("prioritizes required and watched citations, then distinct refs, then source order", () => {
        const values = [
            fact("ordinary a"),
            fact("ordinary b"),
            fact("ordinary c"),
            fact("ordinary d"),
            fact("ordinary e"),
            fact("ordinary f"),
            fact("watch", ["watched"]),
            fact("required", ["required", "other"]),
        ];
        const raw = { ...report(), topics: [topic(values)] };
        expect(fitted(raw).topics[0]!.facts).toEqual([
            values[0],
            values[1],
            values[2],
            values[3],
            values[6],
            values[7],
        ]);
    });
    it("limits every requested array and drops entire overlong list entries", () => {
        const raw = {
            ...report(),
            keyFigures: Array.from({ length: 5 }, (_, i) => ({
                label: "Count " + i,
                value: "12",
                tone: "neutral",
                refs: ["required"],
                derivation: null,
            })),
            topics: Array.from({ length: 5 }, () => ({
                ...topic([fact("x".repeat(601)), ...Array.from({ length: 8 }, () => fact())]),
                conflicts: Array.from({ length: 7 }, () => fact()),
                unknowns: ["x".repeat(301), ...Array.from({ length: 8 }, (_, i) => "Unknown " + i)],
            })),
        };
        const fit = fitWeeklyReview(raw, input);
        const result = fit.result as typeof raw;
        expect(result.keyFigures).toHaveLength(3);
        expect(result.topics).toHaveLength(3);
        expect(result.topics[0]!.facts).toHaveLength(6);
        expect(result.topics[0]!.conflicts).toHaveLength(4);
        expect(result.topics[0]!.unknowns).toHaveLength(6);
        expect(fit.record.counts.item_string_limit).toBe(10);
    });
    it("drops a 33-character figure label and preserves ranked eligible figures", () => {
        const figure = (label: string, refs: string[]) => ({
            label,
            value: "12",
            tone: "neutral",
            refs,
            derivation: null,
        });
        const ordinary = figure("Ordinary", ["other"]);
        const highPriority = figure("Priority", ["required"]);
        const raw = {
            ...report(),
            keyFigures: [
                figure("x".repeat(33), ["required"]),
                ordinary,
                figure("Ordinary 2", ["other"]),
                figure("Ordinary 3", ["other"]),
                highPriority,
            ],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.result).toMatchObject({
            keyFigures: [ordinary, raw.keyFigures[2], highPriority],
        });
        expect(fit.scalarRewriteFields).toEqual([]);
        expect(fit.record.fitRejections).toEqual([
            { path: "$.keyFigures[0].label", reason: "over_limit" },
        ]);
        expect(sanitizeWeeklyReviewFitRecord(fit.record)).toEqual(fit.record);
    });
    it("keeps an unfitted topic available for rewrite alongside fitted topics", () => {
        const backed = topic([fact("Supported.", ["required"])]);
        const oversized = { ...backed, whyNow: "x".repeat(221) };
        const fit = fitWeeklyReview({ ...report(), topics: [oversized, backed] }, input);
        expect(fit.result).toMatchObject({ topics: [oversized, backed] });
        expect(fit.scalarRewriteFields).toMatchObject([
            { path: "$.topics[0].whyNow", reason: "over_limit" },
        ]);
        expect(fit.record.fitRejections).toEqual([
            { path: "$.topics[0].whyNow", reason: "over_limit" },
        ]);
        const only = fitWeeklyReview({ ...report(), topics: [oversized] }, input);
        expect(only.scalarRewriteFields).toMatchObject([
            { path: "$.topics[0].whyNow", reason: "over_limit" },
        ]);
    });
    it("persists only allowlisted fit and rewrite reasons with structural paths", () => {
        const record = {
            dropped: [],
            counts: {},
            totalDropped: 0,
            fitRejections: [
                { path: "$.keyFigures[0].label", reason: "over_limit", text: "private" },
                { path: "topics[0].facts[1].text", reason: "private" },
                { path: "private", reason: "over_limit" },
            ],
            scalarRewrite: {
                path: "$.topics[0].whyNow",
                status: "failed",
                reason: "timeout",
                text: "private",
            },
            topicFits: [
                { index: 0, trimmed: true, outcome: "rewrite_applied", text: "private" },
                { index: 1, trimmed: false, outcome: "private" },
            ],
        };
        expect(sanitizeWeeklyReviewFitRecord(record)).toMatchObject({
            fitRejections: [{ path: "$.keyFigures[0].label", reason: "over_limit" }],
            scalarRewrite: { path: "$.topics[0].whyNow", status: "failed", reason: "timeout" },
            topicFits: [{ index: 0, trimmed: true, outcome: "rewrite_applied" }],
        });
        expect(JSON.stringify(sanitizeWeeklyReviewFitRecord(record))).not.toContain("private");
    });
    it("ranks blocked topics for rewrite without removing either candidate", () => {
        const first = { ...topic(), title: "Ordinary", whyNow: "x".repeat(222) };
        const second = {
            ...topic([fact("Named priority.", ["required"])]),
            title: "Priority",
            whyNow: "y".repeat(223),
        };
        const fit = fitWeeklyReview({ ...report(), topics: [first, second] }, input);
        expect(fit.result).toMatchObject({ topics: [first, second] });
        expect(fit.scalarRewriteFields).toMatchObject([
            { path: "$.topics[1].whyNow", reason: "over_limit", value: second.whyNow },
            { path: "$.topics[0].whyNow", reason: "over_limit", value: first.whyNow },
        ]);
    });

    it("drops over-limit optional prose whole even when the first complete sentence fits", () => {
        const first = "The shipment passed inspection [required].";
        const longTail =
            "The workers recorded " + "routine details ".repeat(42) + "afterward [other].";
        const retained = fact("Inspection records are available.", ["required"]);
        const raw = {
            ...report(),
            topics: [
                {
                    ...topic([fact(first + " " + longTail, ["required", "other"]), retained]),
                    conflicts: [
                        fact("The logs disagree. " + longTail),
                        fact("One log is unsigned."),
                    ],
                    unknowns: ["The reason is unknown. " + longTail, "Awaiting a signature."],
                },
            ],
        };
        const fit = fitWeeklyReview(raw, input);
        expect((fit.result as typeof raw).topics[0]).toMatchObject({
            facts: [retained],
            conflicts: [fact("One log is unsigned.")],
            unknowns: ["Awaiting a signature."],
        });
        expect(fit.scalarRewriteFields).toEqual([]);
        expect(fit.record.dropped).toEqual([
            { path: "topics[0].facts[0]", reason: "item_string_limit", count: 1 },
            { path: "topics[0].conflicts[0]", reason: "item_string_limit", count: 1 },
            { path: "topics[0].unknowns[0]", reason: "item_string_limit", count: 1 },
        ]);
        expect(fit.record.fitRejections).toEqual([
            { path: "$.topics[0].facts[0].text", reason: "over_limit" },
            { path: "$.topics[0].conflicts[0].text", reason: "over_limit" },
            { path: "$.topics[0].unknowns[0]", reason: "over_limit" },
        ]);
        expect(sanitizeWeeklyReviewFitRecord(fit.record)).toEqual(fit.record);
    });
    it("drops over-limit facts with qualifiers or inline refs without rewriting either", () => {
        const tail = "Only for " + "specified staging systems ".repeat(26) + "during this check.";
        const orphan =
            "The workers recorded " + "routine details ".repeat(42) + "afterward [other].";
        const raw = {
            ...report(),
            topics: [
                topic([
                    fact("The release is approved. " + tail),
                    fact("The shipment passed inspection. " + orphan),
                    fact("Ready for scheduling."),
                ]),
            ],
        };
        const fit = fitWeeklyReview(raw, input);
        expect((fit.result as typeof raw).topics[0]!.facts).toEqual([
            fact("Ready for scheduling."),
        ]);
        expect(fit.record.fitRejections).toEqual([
            { path: "$.topics[0].facts[0].text", reason: "over_limit" },
            { path: "$.topics[0].facts[1].text", reason: "over_limit" },
        ]);
        expect(fit.scalarRewriteFields).toEqual([]);
    });

    it("returns exact scalar paths for field repair and preserves the text", () => {
        const raw = {
            ...report(),
            headline: "h".repeat(121),
            topics: [{ ...topic(), whyNow: "n".repeat(221) }],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.requiredFields).toEqual(["$.headline", "$.topics[0].whyNow"]);
        expect(fit.scalarRewriteFields.some(field => field.path === "$.summary")).toBe(false);
        expect(fit.result).toEqual(raw);
    });
    it("trims a safe oversized summary and keeps citations attached to the retained prose", () => {
        const firstRef = "doc:11@12";
        const secondRef = "unit:" + "a".repeat(64);
        const droppedRef = "doc:13@14";
        const frozen = {
            ...input,
            sources: [
                ...input.sources,
                ...[firstRef, secondRef, droppedRef].map(ref => ({
                    ref,
                    purpose: "retrieved",
                    text: "Coverage evidence.",
                })),
            ],
        };
        const first = `Lead time improved [${firstRef}] by 0.5 days.[${firstRef}, ${secondRef}]`;
        const following = `The backlog contains ${"an open shipment ".repeat(105)}[${droppedRef}]. [${droppedRef}]`;
        const raw = { ...report(), summary: `${first}\n${following} Final fallback.` };
        const fit = fitWeeklyReview(raw, frozen);
        expect(fit.result).toEqual({ ...raw, summary: first });
        expect(fit.requiredFields).toEqual([]);
        expect(fit.scalarRewriteFields).toEqual([]);
        expect(fit.record.proseFits).toEqual([{ path: "$.summary", outcome: "trimmed" }]);
        expect(fit.record.dropped).toEqual([
            { path: "$.summary", reason: "scalar_sentences_dropped", count: 2 },
        ]);
        expect(
            weeklyReviewKnownInlineRefs(first, new Set([firstRef, secondRef, droppedRef]))
        ).toEqual([firstRef, firstRef, secondRef]);
    });

    it("passes the original summary to rewrite when its first citation exceeds the cap", () => {
        const citation = "[required]";
        const first = "a".repeat(WEEKLY_REVIEW_TEXT_LIMITS.review.summary - 1) + ".";
        const summary = `${first}${citation} Another complete sentence.`;
        const fit = fitWeeklyReview({ ...report(), summary }, input);
        expect(fit.scalarRewriteFields.some(field => field.path === "$.summary")).toBe(true);
        expect(fit.requiredFields).toEqual(["$.summary"]);
        expect(fit.result).toEqual({ ...report(), summary });
        expect(fit.record.proseFits).toEqual([{ path: "$.summary", outcome: "rewrite" }]);
        expect(fit.record.totalDropped).toBe(0);
    });

    it("queues the staging-only qualification with the whole topic scalar and keeps its facts", () => {
        const item = fact();
        const whyNow =
            "The migration is approved. That approval is limited to the staging environment and " +
            "covers the data copy, backup verification, and rollback rehearsal only while the " +
            "designated reviewers are available to witness each operation from start to finish.";
        expect(whyNow).toHaveLength(246);
        const raw = { ...report(), topics: [{ ...topic([item]), whyNow }] };
        const fit = fitWeeklyReview(raw, input);
        const result = fit.result as typeof raw;
        expect(result.topics[0]!.whyNow).toBe(whyNow);
        expect(fit.record.topicFits).toEqual([{ index: 0, trimmed: false, outcome: "kept" }]);
        expect(fit.record.proseFits).toEqual([{ path: "$.topics[0].whyNow", outcome: "guarded" }]);
        expect(fit.scalarRewriteFields).toEqual([
            {
                path: "$.topics[0].whyNow",
                limit: WEEKLY_REVIEW_TEXT_LIMITS.topic.whyNow,
                value: whyNow,
                reason: "over_limit",
            },
        ]);
        expect(result.topics[0]!.facts[0]).toBe(item);
        expect(raw.topics[0]!.whyNow).toBe(whyNow);
        expect(sanitizeWeeklyReviewFitRecord(fit.record)).toEqual(fit.record);
        expect(fit.record.dropped).toEqual([]);
    });

    it("guards a late qualifier and records its original topic index", () => {
        const neutral =
            "Planning notes covered " +
            "the delivery schedule and equipment ".repeat(6) +
            "in detail.";
        const whyNow =
            "The migration is approved. " + neutral + " The operation is SUBJECT TO sign-off.";
        const raw = {
            ...report(),
            topics: [topic([fact("Unsupported.", ["missing"])]), { ...topic(), whyNow }],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.result).toMatchObject({ topics: [{ whyNow }] });
        expect(fit.topicIndexes).toEqual([1]);
        expect(fit.scalarRewriteFields).toMatchObject([
            { path: "$.topics[0].whyNow", value: whyNow },
        ]);
        expect(fit.record.proseFits).toEqual([{ path: "$.topics[1].whyNow", outcome: "guarded" }]);
    });

    it("leaves oversized topic phrases intact without a sentence fit outcome", () => {
        const title = "Review the migration. " + "Operations planning details ".repeat(8);
        const raw = { ...report(), topics: [{ ...topic(), title }] };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.result).toEqual(raw);
        expect(fit.scalarRewriteFields).toMatchObject([
            { path: "$.topics[0].title", value: title },
        ]);
        expect(fit.record.proseFits).toBeUndefined();
    });

    it("does not treat a newline or honorific inside an overlong first sentence as a cut", () => {
        const whyNow = `According to Dr. Smith, the operator's report\n${"still lists ".repeat(16)}risks. Follow up tomorrow.`;
        const raw = { ...report(), topics: [{ ...topic(), whyNow }] };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.requiredFields).toEqual(["$.topics[0].whyNow"]);
        expect(fit.scalarRewriteFields.some(field => field.path === "$.summary")).toBe(false);
        expect(fit.result).toEqual(raw);
    });

    it("handles exact bare citation strings without treating prefixes or URL paths as refs", () => {
        const ref = "doc:17@21";
        const refs = new Set([ref]);
        expect(
            weeklyReviewKnownInlineRefs(
                `doc:17@212 doc:17@21.old prefix${ref} /${ref} ${ref}.`,
                refs
            )
        ).toEqual([ref]);
    });

    it("keeps ambiguous citation placement intact when queuing the summary", () => {
        const summary = `Delivery completed. [[required]] The operator recorded ${"delivery details ".repeat(100)}at the depot.`;
        const fit = fitWeeklyReview({ ...report(), summary }, input);
        expect(fit.scalarRewriteFields.some(field => field.path === "$.summary")).toBe(true);
        expect(fit.result).toMatchObject({ summary });
        expect(fit.record.totalDropped).toBe(0);
    });

    it("trims safe recommendation prose and prunes only its exclusive refs", () => {
        const kept = "Proceed with walkthrough [required].";
        const call = `${kept} Then discuss ${"open risks ".repeat(24)}with the operator [other] [watched].`;
        const recommendation = {
            call,
            confidence: "low",
            because: "Evidence is logged [watched].",
            wouldChangeIf: "Risk",
            refs: ["required", "other", "watched"],
        };
        const keyFigure = {
            label: "Account total. The signed accounting document gives the underlying population [required].",
            value: "12",
            derivation: { op: "sum", inputs: [{ ref: "required", value: 12 }] },
            refs: ["required"],
        };
        const raw = {
            ...report(),
            topics: [{ ...topic(), recommendation }],
            keyFigures: [keyFigure],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.result).toMatchObject({
            topics: [{ recommendation: { call: kept, refs: ["required", "watched"] } }],
            keyFigures: [],
        });
        expect(fit.scalarRewriteFields).toEqual([]);
        expect(fit.record.proseFits).toEqual([
            { path: "$.topics[0].recommendation.call", outcome: "trimmed" },
        ]);
        expect(fit.record.topicFits).toEqual([{ index: 0, trimmed: true, outcome: "kept" }]);
        expect(fit.record.dropped).toEqual([
            { path: "keyFigures[0]", count: 1, reason: "item_string_limit" },
            {
                path: "$.topics[0].recommendation.call",
                count: 1,
                reason: "scalar_sentences_dropped",
            },
            {
                path: "$.topics[0].recommendation.refs",
                count: 1,
                reason: "scalar_citations_dropped",
            },
        ]);
        expect(sanitizeWeeklyReviewFitRecord(fit.record)).toEqual(fit.record);
        expect(fit.record.fitRejections).toContainEqual({
            path: "$.keyFigures[0].label",
            reason: "over_limit",
        });
        expect(raw.topics[0]!.recommendation.refs).toEqual(["required", "other", "watched"]);
    });

    it("leaves fitting to the existing repair when it would remove all structured support", () => {
        const call = `Proceed with walkthrough. Then discuss ${"open risks ".repeat(24)}with the operator [other].`;
        const recommendation = {
            call,
            confidence: "low",
            because: "Evidence",
            wouldChangeIf: "Risk",
            refs: ["other"],
        };
        const fit = fitWeeklyReview(
            { ...report(), topics: [{ ...topic(), recommendation }] },
            input
        );
        expect(fit.requiredFields).toEqual(["$.topics[0].recommendation.call"]);
        expect(fit.result).toMatchObject({ topics: [{ recommendation }] });
        expect(fit.scalarRewriteFields).toMatchObject([
            { path: "$.topics[0].recommendation.call", value: call, reason: "schema" },
        ]);
        expect(fit.record.proseFits).toEqual([
            { path: "$.topics[0].recommendation.call", outcome: "rewrite" },
        ]);
        expect(fit.record.totalDropped).toBe(0);
    });

    it("sanitizes scalar paths and rewrite statuses without retaining prose or refs", () => {
        const valid = {
            path: "$.topics[1].recommendation.wouldChangeIf",
            reason: "scalar_sentences_dropped",
            count: 1,
        };
        const value = {
            dropped: [
                valid,
                { ...valid, path: "$.topics[1].recommendation.wouldChangeIf.refs" },
                { ...valid, path: "private sentence [doc:11@12]" },
            ],
            counts: { scalar_sentences_dropped: 1 },
            totalDropped: 1,
            summaryRewrite: "applied",
            summary: "private sentence",
        };
        expect(sanitizeWeeklyReviewFitRecord(value)).toEqual({
            dropped: [valid],
            counts: { scalar_sentences_dropped: 1 },
            totalDropped: 1,
            truncated: false,
            summaryRewrite: "applied",
        });
        expect(
            sanitizeWeeklyReviewFitRecord({ ...value, summaryRewrite: "private sentence" })
        ).not.toHaveProperty("summaryRewrite");
    });
    it("drops claims that cited an unknown ref, whatever else they cite", () => {
        const raw = {
            ...report(),
            topics: [
                topic([
                    fact("keep", ["other", "required"]),
                    fact("partly invented", ["other", "missing", "required"]),
                    fact("drop", ["missing"]),
                ]),
            ],
        };
        const fit = fitWeeklyReview(raw, input);
        expect((fit.result as typeof raw).topics[0]!.facts).toEqual([
            fact("keep", ["other", "required"]),
        ]);
        expect(fit.record.dropped).toEqual([
            { path: "topics[0].facts[1].refs", reason: "invalid_citation_ref", count: 1 },
            { path: "topics[0].facts[1]", reason: "claim_citation_invalid", count: 1 },
            { path: "topics[0].facts[2].refs", reason: "invalid_citation_ref", count: 1 },
            { path: "topics[0].facts[2]", reason: "unsupported_item", count: 1 },
        ]);
        expect(sanitizeWeeklyReviewFitRecord(fit.record)).toEqual(fit.record);
        expect(raw.topics[0]!.facts).toEqual([
            fact("keep", ["other", "required"]),
            fact("partly invented", ["other", "missing", "required"]),
            fact("drop", ["missing"]),
        ]);
    });
    it("drops claims and figures whose numbers their cited sources do not state", () => {
        const raw = {
            ...report(),
            keyFigures: [
                {
                    label: "Accounts",
                    value: "12",
                    tone: "neutral",
                    refs: ["required"],
                    derivation: null,
                },
                {
                    label: "ARR",
                    value: "$9.9M",
                    tone: "positive",
                    refs: ["required"],
                    derivation: null,
                },
            ],
            topics: [
                topic([
                    fact("There are 12 accounts in 3 regions.", ["required"]),
                    fact("Accounts grew 340%.", ["required"]),
                    fact("There are 12 accounts.", ["watched"]),
                ]),
            ],
        };
        const fit = fitWeeklyReview(raw, input);
        const result = fit.result as typeof raw;
        expect(result.keyFigures).toEqual([raw.keyFigures[0]]);
        expect(result.topics[0]!.facts).toEqual([raw.topics[0]!.facts[0]]);
        expect(fit.record.counts).toEqual({ ungrounded_number: 3 });
        expect(fit.record.fitRejections).toEqual([
            { path: "$.keyFigures[1].value", reason: "numeric" },
        ]);
        expect(sanitizeWeeklyReviewFitRecord(fit.record)).toEqual(fit.record);
    });
    it("preserves only the original unsupported recommendation for citation repair", () => {
        const recommendation = {
            call: "Choose",
            because: "Reason",
            wouldChangeIf: "Change",
            confidence: "low",
            refs: ["missing"],
        };
        const raw = { ...report(), topics: [{ ...topic(), recommendation }] };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.requiredFields).toEqual(["$.topics[0].recommendation.refs"]);
        expect((fit.result as typeof raw).topics[0]!.recommendation.refs).toEqual([]);
        expect((fit.repairCandidate as typeof raw).topics[0]!.recommendation).toEqual(
            recommendation
        );
    });
    it("drops derived figures whose input is absent in the exact cited source", () => {
        const figure = (value: number) => ({
            label: "Total",
            value: "12",
            tone: "neutral",
            refs: ["required"],
            derivation: { op: "sum", inputs: [{ ref: "required", value }] },
        });
        const raw = { ...report(), keyFigures: [figure(12), figure(13)] };
        expect(fitted(raw).keyFigures).toEqual([figure(12)]);
    });
    it.each([
        ["sum", 12, 3, "15", "99"],
        ["difference", 12, 3, "9", "15"],
        ["ratio", 12, 3, "4", "4%"],
        ["count", 12, 3, "2", "15"],
    ])(
        "drops an incorrect %s result while retaining the supported one",
        (op, a, b, value, wrong) => {
            const good = {
                label: "Total",
                value,
                tone: "neutral",
                refs: ["required"],
                derivation: {
                    op,
                    inputs: [
                        { ref: "required", value: a },
                        { ref: "required", value: b },
                    ],
                },
            };
            const bad = { ...good, value: wrong };
            const raw = { ...report(), keyFigures: [bad, good] };
            const fit = fitWeeklyReview(raw, input);
            expect(fit.result).toEqual({ ...raw, keyFigures: [good] });
            expect((fit.result as typeof raw).keyFigures[0]).toBe(good);
            expect(raw.keyFigures).toEqual([bad, good]);
            expect(fit.record.dropped).toEqual([
                { path: "keyFigures[0]", reason: "invalid_numeric_derivation", count: 1 },
            ]);
            expect(sanitizeWeeklyReviewFitRecord(fit.record)).toEqual(fit.record);
            expect(fitWeeklyReview(fit.result, input).record.totalDropped).toBe(0);
        }
    );
    it("drops empty topics and reports explicitly when all topics are lost", () => {
        const fit = fitWeeklyReview(
            { ...report(), topics: [topic([fact("drop", ["missing"])])] },
            input
        );
        expect(fit.emptyTopics).toBe(true);
        expect((fit.result as ReturnType<typeof report>).topics).toEqual([]);
        expect(fit.record.counts.topic_without_facts).toBe(1);
    });
    it("preserves kept items, never invents refs and is idempotent", () => {
        const values = [fact("one"), fact("two", ["required"])];
        const raw = { ...report(), topics: [topic(values)] };
        const before = JSON.stringify(raw);
        const first = fitWeeklyReview(raw, input);
        const second = fitWeeklyReview(first.result, input);
        expect(first.result).toEqual(raw);
        expect(JSON.stringify(raw)).toBe(before);
        expect(second.result).toEqual(first.result);
        expect(second.record.totalDropped).toBe(0);
        expect(fitted(raw).topics[0]!.facts[0]).toBe(values[0]);
    });
    it("contains only bounded paths, counts and reason codes in diagnostics", () => {
        const raw = {
            ...report(),
            topics: [topic(Array.from({ length: 600 }, () => fact("secret", ["missing"])))],
        };
        const fit = fitWeeklyReview(raw, input);
        expect(fit.record.dropped.length).toBeLessThanOrEqual(512);
        expect(fit.record.truncated).toBe(true);
        expect(JSON.stringify(fit.record)).not.toContain("secret");
        expect(JSON.stringify(fit.record)).not.toContain("missing");
    });
});

describe("scalar rewrite patches", () => {
    it("prunes only inline refs exclusive to rewritten prose and preserves the input", () => {
        const recommendation = {
            call: "Discuss the risk [other].",
            because: "Retain the watched signal [watched].",
            wouldChangeIf: "Definitions agree.",
            refs: ["other", "watched", "required"],
        };
        const raw = { ...report(), topics: [{ ...topic(), recommendation }] };
        const result = applyWeeklyReviewScalarRewrite(
            raw,
            "$.topics[0].recommendation.call",
            "Discuss the risk.",
            new Set(["other", "watched", "required"])
        );
        expect(result).toEqual({
            ...raw,
            topics: [
                {
                    ...raw.topics[0],
                    recommendation: {
                        ...recommendation,
                        call: "Discuss the risk.",
                        refs: ["watched", "required"],
                    },
                },
            ],
        });
        expect(raw.topics[0]!.recommendation.refs).toEqual(["other", "watched", "required"]);
    });

    it("retains a removed inline ref when a figure derivation still uses it", () => {
        const figure = {
            label: "Accounts [required].",
            value: "12",
            refs: ["required"],
            derivation: { op: "sum", inputs: [{ value: 12, ref: "required" }] },
        };
        expect(
            applyWeeklyReviewScalarRewrite(
                { ...report(), keyFigures: [figure] },
                "$.keyFigures[0].label",
                "Accounts.",
                new Set(["required"])
            )
        ).toMatchObject({ keyFigures: [{ ...figure, label: "Accounts." }] });
    });

    it("fails when removing an inline reference would orphan the entire structured claim", () => {
        const raw = {
            ...report(),
            topics: [{ ...topic(), recommendation: { call: "Proceed [other].", refs: ["other"] } }],
        };
        expect(() =>
            applyWeeklyReviewScalarRewrite(
                raw,
                "$.topics[0].recommendation.call",
                "Proceed.",
                new Set(["other"])
            )
        ).toThrow("scalar_rewrite_unsupported_field");
    });

    it("sanitizes scalar rewrite paths and statuses and strips arbitrary metadata", () => {
        const record = { dropped: [], counts: {}, totalDropped: 0, truncated: false };
        expect(
            sanitizeWeeklyReviewFitRecord({
                ...record,
                scalarRewrite: { path: "$.topics[0].whyNow", status: "applied", text: "private" },
            })
        ).toEqual({ ...record, scalarRewrite: { path: "$.topics[0].whyNow", status: "applied" } });
        expect(
            sanitizeWeeklyReviewFitRecord({
                ...record,
                scalarRewrite: { path: "private", status: "applied" },
            })
        ).not.toHaveProperty("scalarRewrite");
        expect(
            sanitizeWeeklyReviewFitRecord({
                ...record,
                scalarRewrite: { path: "$.summary", status: "private" },
            })
        ).not.toHaveProperty("scalarRewrite");
    });

    it("bounds the rewrite journal and keeps only structural metadata for a dropped topic", () => {
        const record = { dropped: [], counts: {}, totalDropped: 0, truncated: false };
        const summary = {
            attempt: 1,
            path: "$.summary",
            status: "applied",
            reason: "private response",
            text: "private draft",
            topicDropped: true,
            topicIndex: 0,
        };
        const droppedTopic = {
            attempt: 2,
            path: "$.topics[0].whyNow",
            status: "failed",
            reason: "over_limit",
            topicDropped: true,
            topicIndex: 4,
        };
        const sanitized = sanitizeWeeklyReviewFitRecord({
            ...record,
            scalarRewrites: [
                summary,
                { ...droppedTopic, text: "private response" },
                { ...droppedTopic, attempt: 3, path: "private path" },
                { ...droppedTopic, attempt: 3, path: "$.topics[1].whyNow" },
            ],
        });
        expect(sanitized).toEqual({
            ...record,
            truncated: true,
            scalarRewrites: [{ attempt: 1, path: "$.summary", status: "applied" }, droppedTopic],
        });
        expect(JSON.stringify(sanitized)).not.toContain("private");
        expect(
            sanitizeWeeklyReviewFitRecord({
                ...record,
                scalarRewrites: [{ ...droppedTopic, attempt: 4 }],
            })
        ).not.toHaveProperty("scalarRewrites");
    });
});
