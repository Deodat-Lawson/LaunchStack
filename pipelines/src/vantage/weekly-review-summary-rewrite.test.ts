import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { invokeStructuredAttempt, ResolvedChatModel } from "@launchstack/llm";
import {
    rewriteWeeklyReviewScalar,
    weeklyReviewScalarRejection,
} from "./weekly-review-summary-rewrite";

function setup(answer: unknown) {
    const invoke = vi.fn(
        async (_model: unknown, schema: z.ZodType, _messages: unknown, _limits: unknown) => ({
            result: schema.parse(answer),
        })
    );
    const beforeDispatch = vi.fn(async () => {});
    const originalText =
        "The migration is approved. That approval is limited to staging [doc:one@v1].";
    const options = {
        draft: {
            summary: "The original generated brief.",
            topics: [{ whyNow: originalText }],
        },
        path: "$.topics[0].whyNow",
        maxCharacters: 50,
        originalText,
        frozenRefs: new Set(["doc:one@v1", "doc:two@v1"]),
        model: {} as ResolvedChatModel,
        invoke: invoke as unknown as typeof invokeStructuredAttempt,
        timeoutMs: 100,
        maxInputBytes: 1000,
        beforeDispatch,
    };
    return { options, invoke, beforeDispatch };
}

afterEach(() => vi.useRealTimers());

describe("bounded single-field rewrite", () => {
    it("requires all qualifiers within the field's exact cap and sends the original draft", async () => {
        const shorter = "Only staging migration is approved.";
        const test = setup({ whyNow: shorter });
        test.options.originalText = "  " + test.options.originalText + "  ";
        test.options.draft.topics[0]!.whyNow = test.options.originalText;
        await expect(rewriteWeeklyReviewScalar(test.options)).resolves.toBe(shorter);
        expect(test.invoke).toHaveBeenCalledTimes(1);
        const [, , messages, limits] = test.invoke.mock.calls[0] as unknown as [
            unknown,
            unknown,
            { content: string }[],
            Record<string, unknown>,
        ];
        expect(messages[0]!.content).toContain("$.topics[0].whyNow");
        expect(messages[0]!.content).toContain("at most 50 characters");
        expect(messages[0]!.content).toContain("For English, aim for 7 words or fewer");
        expect(messages[0]!.content).toContain(
            "The field currently contains " +
                test.options.originalText.trim().length +
                " characters."
        );
        expect(messages[0]!.content).toContain("Preserve every condition, scope limit, qualifier");
        expect(messages[0]!.content).toContain("Keep restrictions attached to the claims");
        expect(messages[0]!.content).toContain("refuse the rewrite");
        expect(messages[1]!.content).toBe(JSON.stringify(test.options.draft));
        expect(limits).toMatchObject({
            maxOutputTokens: 1024,
            timeoutMs: 100,
            maxInputBytes: 1000,
            beforeDispatch: test.beforeDispatch,
        });
    });

    it("returns an already fitting rewrite unchanged", async () => {
        const text = "A decision is due for each new site [doc:one@v1].";
        const test = setup({ whyNow: text });
        await expect(rewriteWeeklyReviewScalar(test.options)).resolves.toBe(text);
        expect(test.invoke).toHaveBeenCalledTimes(1);
    });

    it.each([
        "The migration is approved.[doc:one@v1] That approval is limited to staging.",
        "An important sentence " + "cannot be cut ".repeat(8) + ".",
        "We heard from Atty. Nguyen " + "about the deadline ".repeat(8) + ".",
    ])("fails oversized prose even when a complete prefix fits", async whyNow => {
        const test = setup({ whyNow });
        const error = await rewriteWeeklyReviewScalar(test.options).catch(error => error);
        expect(error).toMatchObject({ message: "scalar_rewrite_over_limit" });
        expect(weeklyReviewScalarRejection(error)).toBe("over_limit");
        expect(test.invoke).toHaveBeenCalledTimes(1);
    });

    it.each([
        "We spoke to Det.",
        "We spoke to Gen.",
        "We spoke to Lt.",
        "We spoke to Sgt.",
        "We met on St.",
        "We heard from Atty.",
        "Report submitted by Assoc.",
        "The report was prepared by.",
        "The report was written according to.",
        "The report would.",
    ])("fails closed on an incomplete under-cap rewrite %s", async text => {
        const test = setup({ whyNow: text });
        await expect(rewriteWeeklyReviewScalar(test.options)).rejects.toThrow(
            "scalar_rewrite_no_complete_sentence"
        );
        expect(test.invoke).toHaveBeenCalledTimes(1);
    });

    it.each([
        { summary: "Wrong field." },
        { whyNow: "A decision is due.", summary: "Unexpected field." },
        { whyNow: 42 },
        { whyNow: "" },
        { whyNow: "x".repeat(8193) },
    ])("rejects a malformed or oversized envelope", async answer => {
        const test = setup(answer);
        await expect(rewriteWeeklyReviewScalar(test.options)).rejects.toBeInstanceOf(z.ZodError);
        expect(test.invoke).toHaveBeenCalledTimes(1);
    });

    it("refuses newly introduced citation refs", async () => {
        const test = setup({ whyNow: "A decision is due [doc:two@v1]." });
        await expect(rewriteWeeklyReviewScalar(test.options)).rejects.toThrow(
            "scalar_rewrite_invalid_ref"
        );
    });

    it("propagates provider refusal without another rewrite call", async () => {
        const test = setup(undefined);
        test.invoke.mockRejectedValueOnce(new Error("provider_refusal"));
        await expect(rewriteWeeklyReviewScalar(test.options)).rejects.toThrow("provider_refusal");
        expect(test.invoke).toHaveBeenCalledTimes(1);
    });

    it("aborts and fails when a provider ignores the deadline", async () => {
        vi.useFakeTimers();
        const test = setup(undefined);
        test.invoke.mockImplementationOnce(() => new Promise(() => {}));
        const pending = expect(rewriteWeeklyReviewScalar(test.options)).rejects.toThrow(
            "scalar_rewrite_timeout"
        );
        await vi.advanceTimersByTimeAsync(test.options.timeoutMs);
        await pending;
        const limits = test.invoke.mock.calls[0]![3] as { signal: AbortSignal };
        expect(limits.signal.aborted).toBe(true);
        expect(test.invoke).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });
});

it.each([
    "[doc:one@v1]",
    "([doc:one@v1])",
    "(doc:one@v1)",
    "[source](https://source.invalid)",
    "[doc:one@v1], [doc:two@v1]",
    "([doc:one@v1]); [[doc:two@v1]]",
])("checks attribution after stripping %s from an in-cap rewrite", async marker => {
    const complete = "The report was prepared by counsel " + marker + ".";
    const test = setup({ whyNow: "The report was prepared by " + marker + "." });
    test.options.originalText = complete;
    test.options.maxCharacters = 160;
    const error = await rewriteWeeklyReviewScalar(test.options).catch(error => error);
    expect(error).toMatchObject({ message: "scalar_rewrite_no_complete_sentence" });
    expect(weeklyReviewScalarRejection(error)).toBe("incomplete_ending");

    const control = setup({ whyNow: complete });
    control.options.originalText = complete;
    control.options.maxCharacters = 160;
    await expect(rewriteWeeklyReviewScalar(control.options)).resolves.toBe(complete);
});

it.each([
    ["The report was prepared by [doc:one@v1].", "incomplete_ending"],
    ["We spoke to Det.", "abbreviation_boundary"],
    ["x".repeat(161), "over_limit"],
])("classifies failed rewrite without model text", async (text, reason) => {
    const test = setup({ whyNow: text });
    test.options.maxCharacters = 160;
    const error = await rewriteWeeklyReviewScalar(test.options).catch(error => error);
    expect(weeklyReviewScalarRejection(error)).toBe(reason);
    expect(JSON.stringify({ reason: weeklyReviewScalarRejection(error) })).not.toContain(text);
});
it.each(["Paris", "Net revenue", "Moved on", "$3", "12.5%", "(?3)"])(
    "allows phrase rewrite %s without sentence completion checks",
    async text => {
        const test = setup({ label: text });
        test.options.path = "$.keyFigures[0].label";
        await expect(rewriteWeeklyReviewScalar(test.options)).resolves.toBe(text);
    }
);
it.each([
    ["title", "Follow up with Dr."],
    ["proposedOwner", "Atty."],
])("allows topic phrase field %s without sentence completion checks", async (field, text) => {
    const test = setup({ [field]: text });
    test.options.path = "$.topics[0]." + field;
    await expect(rewriteWeeklyReviewScalar(test.options)).resolves.toBe(text);
});
it("classifies overlong phrase without truncating it", async () => {
    const test = setup({ label: "x".repeat(33) });
    test.options.path = "$.keyFigures[0].label";
    test.options.maxCharacters = 32;
    const error = await rewriteWeeklyReviewScalar(test.options).catch(error => error);
    expect(weeklyReviewScalarRejection(error)).toBe("over_limit");
});

it.each([
    ["provider_refusal", "refusal"],
    ["scalar_rewrite_timeout", "timeout"],
    ["invalid_numeric_derivation", "numeric"],
    ["unsupported_derivation_input", "numeric"],
    ["private provider response", "schema"],
])("bounds persisted rejection metadata for %s", (message, reason) => {
    expect(weeklyReviewScalarRejection(new Error(message))).toBe(reason);
});
