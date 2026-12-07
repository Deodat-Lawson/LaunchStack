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
    const options = {
        draft: { summary: "The original generated brief." },
        path: "$.topics[0].whyNow",
        maxCharacters: 50,
        originalText:
            "The original field has an important qualification. More context [doc:one@v1].",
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
    it("states the field, exact cap and current trimmed character count", async () => {
        const test = setup({ whyNow: "A decision is due." });
        test.options.originalText = "  " + test.options.originalText + "  ";
        await expect(rewriteWeeklyReviewScalar(test.options)).resolves.toBe("A decision is due.");
        expect(test.invoke).toHaveBeenCalledTimes(1);
        const [, , messages, limits] = test.invoke.mock.calls[0] as unknown as [
            unknown,
            unknown,
            { content: string }[],
            Record<string, unknown>,
        ];
        expect(messages[0]!.content).toContain("$.topics[0].whyNow");
        expect(messages[0]!.content).toContain("at most 50 characters");
        expect(messages[0]!.content).toContain(
            "The field currently contains " +
                test.options.originalText.trim().length +
                " characters."
        );
        expect(messages[1]!.content).toBe(JSON.stringify(test.options.draft));
        expect(limits).toMatchObject({
            maxOutputTokens: 1024,
            timeoutMs: 100,
            maxInputBytes: 1000,
            beforeDispatch: test.beforeDispatch,
        });
    });

    it("returns an already fitting rewrite unchanged", async () => {
        const text = "A decision is due [doc:one@v1].";
        const test = setup({ whyNow: text });
        await expect(rewriteWeeklyReviewScalar(test.options)).resolves.toBe(text);
        expect(test.invoke).toHaveBeenCalledTimes(1);
    });

    it("trims an over-limit return at a complete sentence with its attached citation", async () => {
        const first = "The deadline is approaching.[doc:one@v1]";
        const test = setup({
            whyNow: first + " This explanation exceeds the remaining field space.",
        });
        await expect(rewriteWeeklyReviewScalar(test.options)).resolves.toBe(first);
        expect(test.invoke).toHaveBeenCalledTimes(1);
    });

    it("fails closed when no complete returned sentence fits", async () => {
        const test = setup({ whyNow: "An important sentence " + "cannot be cut ".repeat(8) + "." });
        await expect(rewriteWeeklyReviewScalar(test.options)).rejects.toThrow(
            "scalar_rewrite_no_complete_sentence"
        );
        expect(test.invoke).toHaveBeenCalledTimes(1);
    });

    it("fails closed when only an abbreviation fragment would fit", async () => {
        const test = setup({
            whyNow: "We heard from Atty. Nguyen " + "about the deadline ".repeat(8) + ".",
        });
        test.options.maxCharacters = "We heard from Atty.".length;
        await expect(rewriteWeeklyReviewScalar(test.options)).rejects.toThrow(
            "scalar_rewrite_no_complete_sentence"
        );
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

it.each(
    ["[doc:one@v1]", "([doc:one@v1])", "(doc:one@v1)", "[source](https://source.invalid)"].flatMap(
        marker =>
            [
                "",
                " The following discussion " + "adds another decision to review ".repeat(6) + ".",
            ].map(trailing => ({ marker, trailing }))
    )
)(
    "rejects an incomplete scalar rewrite with $marker and trailing text $trailing",
    ({ marker, trailing }) => {
        const test = setup({ whyNow: "The report was prepared by " + marker + "." + trailing });
        test.options.maxCharacters = 160;
        return expect(rewriteWeeklyReviewScalar(test.options)).rejects.toThrow(
            "scalar_rewrite_no_complete_sentence"
        );
    }
);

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
