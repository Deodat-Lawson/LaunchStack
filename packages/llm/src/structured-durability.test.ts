/**
 * Regression tests for the December 2026 agentic durability review, findings
 * X1 and X2, against the real OpenAI-compatible transport with a fake fetch.
 *
 * Before the fix the deployment's chat kept LangChain's six retries: a
 * malformed, truncated or refused reply was sent seven times and escaped as a
 * raw SyntaxError or length error, and a provider that never answered was
 * re-sent every five minutes. Now a reply that arrived gets one repair and then
 * a StructuredOutputError with its reason; only 429 and 503 are retried; and a
 * hung call is cut by a per-call timeout or the caller's AbortSignal.
 */
import { HumanMessage } from "@langchain/core/messages";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { ResolvedChatModel } from "./chat-model-factory";
import { applyMessageBehavior } from "./messages";
import {
    createOpenAiCompatibleChat,
    STRUCTURED_CALL_TIMEOUT_MS,
    structuredCallChat,
} from "./openai-compatible-transport";
import { getChatModelPreset } from "./presets";
import { invokeStructured, StructuredOutputError } from "./structured-output";
import type { ChatModelBehavior } from "./types";

const NATIVE = getChatModelPreset("google/gemini-3.8-flash")!.behavior;
const PROMPT_ONLY: ChatModelBehavior = { ...NATIVE, nativeStructuredOutput: [] };
const Schema = z.object({ answer: z.string() });
const VALID = '{"answer":"ok"}';

type Reply = Response | "hang";
let replies: Reply[] = [];
let calls = 0;

function completion(
    content: string | null,
    finishReason = "stop",
    extra: Record<string, unknown> = {}
): Response {
    return new Response(
        JSON.stringify({
            id: "test",
            object: "chat.completion",
            created: 1,
            model: "injected",
            choices: [
                {
                    index: 0,
                    message: { role: "assistant", content, ...extra },
                    finish_reason: finishReason,
                },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { headers: { "content-type": "application/json" } }
    );
}

function status(code: number, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify({ error: { message: "nope" } }), {
        status: code,
        headers: { "content-type": "application/json", ...headers },
    });
}

function stubFetch() {
    vi.stubGlobal("fetch", (async (_input: unknown, init?: RequestInit) => {
        calls += 1;
        const next = replies.shift() ?? completion(VALID);
        if (next !== "hang") return next;
        // Accepts the connection and never answers, until the request is aborted.
        return new Promise<Response>((_, reject) => {
            const signal = init?.signal;
            const fail = () =>
                reject(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
            if (signal?.aborted) fail();
            signal?.addEventListener("abort", fail, { once: true });
        });
    }) as typeof fetch);
}

function resolved(
    behavior: ChatModelBehavior = NATIVE,
    options: { timeoutMs?: number; maxRetries?: number } = {}
): ResolvedChatModel {
    return {
        route: "default",
        name: "primary",
        modelId: "injected",
        behavior,
        inheritsDefault: false,
        reasoning: {} as ResolvedChatModel["reasoning"],
        chat: createOpenAiCompatibleChat({
            endpoint: { baseUrl: "https://injected.invalid/v1", apiKey: "placeholder" },
            modelId: "injected",
            behavior,
            ...options,
        }),
        prepareMessages: messages => applyMessageBehavior(behavior, messages),
    };
}

const ask = (model: ResolvedChatModel, extra: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
    invokeStructured(model, Schema, [new HumanMessage("q")], { name: "answer", ...extra });

async function failure(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("expected the call to fail");
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    replies = [];
    calls = 0;
});

describe("X1: a reply that arrived is repaired once, never re-sent", () => {
    it.each([
        ["malformed", () => completion("{not json"), "json_invalid"],
        ["truncated", () => completion('{"answer":"o', "length"), "output_truncated"],
        ["refused (content filter)", () => completion(null, "content_filter"), "refusal"],
        ["schema-invalid", () => completion('{"answer":1}'), "schema_invalid"],
    ] as const)(
        "native json-schema, %s: two calls, then StructuredOutputError(%s)",
        async (_label, reply, reason) => {
            stubFetch();
            replies = [reply(), reply()];
            const error = await failure(ask(resolved()));
            expect(error).toBeInstanceOf(StructuredOutputError);
            expect((error as StructuredOutputError).reason).toBe(reason);
            expect(calls).toBe(2);
        }
    );

    it.each([
        ["malformed", () => completion("{not json"), "json_invalid"],
        ["truncated", () => completion('{"answer":"o', "length"), "output_truncated"],
        ["refused", () => completion("I can't help", "content_filter"), "refusal"],
    ] as const)(
        "prompt path, %s: two calls, then StructuredOutputError(%s)",
        async (_label, reply, reason) => {
            stubFetch();
            replies = [reply(), reply()];
            const error = await failure(ask(resolved(PROMPT_ONLY)));
            expect(error).toBeInstanceOf(StructuredOutputError);
            expect((error as StructuredOutputError).reason).toBe(reason);
            expect(calls).toBe(2);
        }
    );

    it("an empty reply carrying only a refusal field takes the prompt path once: three calls at most", async () => {
        // LangChain drops `message.refusal` on chat completions, so the reply
        // reads as an endpoint that ignored the schema (see invokeStructured).
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        stubFetch();
        replies = [0, 1, 2, 3].map(() => completion(null, "stop", { refusal: "no" }));
        const error = await failure(ask(resolved()));
        expect(error).toBeInstanceOf(StructuredOutputError);
        expect(calls).toBe(3);
    });

    it("returns the repaired result when the repair succeeds", async () => {
        stubFetch();
        replies = [completion("{not json"), completion(VALID)];
        await expect(ask(resolved())).resolves.toEqual({ answer: "ok" });
        expect(calls).toBe(2);
    });

    it("a malformed reply from a workspace endpoint is also sent once, not three times", async () => {
        stubFetch();
        replies = [completion("{not json"), completion("{not json")];
        const model = resolved();
        model.chat = createOpenAiCompatibleChat({
            endpoint: {
                owner: "workspace",
                baseUrl: "https://injected.invalid/v1",
                apiKey: "placeholder",
            },
            modelId: "injected",
            behavior: NATIVE,
        });
        await expect(ask(model)).rejects.toBeInstanceOf(StructuredOutputError);
        expect(calls).toBe(2);
    });
});

describe("X1: provider retry only for 429 and 503", () => {
    it.each([429, 503])("retries a %s, honouring Retry-After", async code => {
        stubFetch();
        replies = [status(code, { "retry-after": "0" }), completion(VALID)];
        await expect(ask(resolved())).resolves.toEqual({ answer: "ok" });
        expect(calls).toBe(2);
    });

    it("stops after three sends when the provider stays busy", async () => {
        stubFetch();
        replies = [0, 1, 2, 3].map(() => status(503, { "retry-after": "0" }));
        const error = await failure(ask(resolved()));
        expect(error).not.toBeInstanceOf(StructuredOutputError);
        expect((error as { status?: number }).status).toBe(503);
        expect(calls).toBe(3);
    });

    it.each([500, 502, 401])("does not re-send an HTTP %s", async code => {
        stubFetch();
        replies = [status(code)];
        const error = await failure(ask(resolved()));
        expect(error).not.toBeInstanceOf(StructuredOutputError);
        expect((error as { status?: number }).status).toBe(code);
        expect(calls).toBe(1);
    });

    it("keeps one send for a caller that resolved the model with maxRetries: 0", async () => {
        stubFetch();
        replies = [status(429, { "retry-after": "0" })];
        const error = await failure(ask(resolved(NATIVE, { maxRetries: 0 })));
        expect((error as { status?: number }).status).toBe(429);
        expect(calls).toBe(1);
    });
});

describe("X2: a hung provider is cut off, not re-sent", () => {
    it("the per-call timeout ends a call that never answers", async () => {
        stubFetch();
        replies = ["hang"];
        const started = Date.now();
        const error = await failure(ask(resolved(), { timeoutMs: 100 }));
        expect(error).not.toBeInstanceOf(StructuredOutputError);
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(calls).toBe(1);
    });

    it("the caller's AbortSignal ends a call that never answers", async () => {
        stubFetch();
        replies = ["hang"];
        const controller = new AbortController();
        setTimeout(() => controller.abort(new Error("child deadline")), 50);
        const started = Date.now();
        await failure(ask(resolved(), { signal: controller.signal }));
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(calls).toBe(1);
    });

    it("an already-aborted signal sends nothing", async () => {
        stubFetch();
        await failure(ask(resolved(), { signal: AbortSignal.abort() }));
        expect(calls).toBe(0);
    });

    it("defaults to the bounded per-call timeout, and honours one the caller resolved with", () => {
        const plain = structuredCallChat(resolved().chat);
        expect(plain).toHaveProperty("timeout", STRUCTURED_CALL_TIMEOUT_MS);
        expect(plain.lc_kwargs.maxRetries).toBe(0);
        const slow = structuredCallChat(resolved(NATIVE, { timeoutMs: 900_000 }).chat);
        expect(slow).toHaveProperty("timeout", 900_000);
        const narrowed = structuredCallChat(resolved().chat, { timeoutMs: 30_000 });
        expect(narrowed).toHaveProperty("timeout", 30_000);
    });
});
