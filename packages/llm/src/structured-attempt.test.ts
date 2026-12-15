import { afterEach, describe, expect, it, vi } from "vitest";
import { HumanMessage } from "@langchain/core/messages";
import { z } from "zod";
import { applyMessageBehavior } from "./messages";
import { createOpenAiCompatibleChat } from "./openai-compatible-transport";
import { getChatModelPreset } from "./presets";
import type { ResolvedChatModel } from "./chat-model-factory";
import {
    getStructuredSchemaFailure,
    invokeStructuredAttempt,
    sanitizeStructuredSchemaIssues,
    StructuredAttemptSetupError,
} from "./structured-attempt";

afterEach(() => vi.unstubAllGlobals());

function injectedModel(instructions = "endpoint policy", strict = false) {
    const behavior = getChatModelPreset("google/gemini-3.8-flash")!.behavior;
    return {
        modelId: "injected",
        behavior,
        chat: createOpenAiCompatibleChat({
            endpoint: {
                owner: "workspace",
                baseUrl: "https://injected.invalid/v1",
                apiKey: "synthetic",
                systemInstructions: instructions,
            },
            modelId: "injected",
            behavior,
            maxRetries: 2,
            ...(strict
                ? {
                      requestPatch: {
                          response_format: {
                              type: "json_schema",
                              json_schema: {
                                  name: "result",
                                  strict: true,
                                  schema: {
                                      type: "object",
                                      properties: { ok: { type: "boolean" } },
                                      required: ["ok"],
                                      additionalProperties: false,
                                  },
                              },
                          },
                      },
                  }
                : {}),
        }),
        prepareMessages: messages => applyMessageBehavior(behavior, messages),
    } as ResolvedChatModel;
}

const schema = z.object({ ok: z.boolean() });
const completion = (content = '{"ok":true}', finishReason = "stop") =>
    new Response(
        JSON.stringify({
            id: "injected",
            object: "chat.completion",
            created: 1,
            model: "injected",
            choices: [
                {
                    index: 0,
                    message: { role: "assistant", content },
                    finish_reason: finishReason,
                },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
        { headers: { "content-type": "application/json" } }
    );

describe("final prepared structured input", () => {
    it("normalizes parsed JSON before applying the original response schema", async () => {
        const fetch = vi.fn(async () => completion('{"facts":[1,2]}'));
        vi.stubGlobal("fetch", fetch);
        const limited = z.object({ facts: z.array(z.number()).max(1) }).strict();
        const outcome = await invokeStructuredAttempt(injectedModel(), limited, [], {
            signal: new AbortController().signal,
            timeoutMs: 1000,
            maxOutputTokens: 256,
            beforeSchemaValidation: candidate => {
                expect(candidate).toEqual({ facts: [1, 2] });
                return { facts: [1] };
            },
        });
        expect(outcome.result).toEqual({ facts: [1] });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("keeps a parsed schema failure private and reports only allowed paths and rules", async () => {
        const candidate = {
            topics: [{ detail: "PRIVATE_REPORT_TEXT", metadata: { PrivateCustomer: 100 } }],
        };
        const reportSchema = z.object({
            topics: z.array(
                z.object({ detail: z.number(), metadata: z.record(z.string()) }).strict()
            ),
        });
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => completion(JSON.stringify(candidate)))
        );
        const options = {
            signal: new AbortController().signal,
            timeoutMs: 1000,
            maxOutputTokens: 256,
        };
        const rejected = invokeStructuredAttempt(injectedModel(), reportSchema, [], {
            ...options,
            schemaDiagnosticFields: ["topics", "detail", "metadata"],
        });
        await expect(rejected).rejects.toMatchObject({ reason: "schema_invalid" });
        const error = await rejected.catch((failure: unknown) => failure);
        expect(JSON.stringify(error)).not.toMatch(
            /PRIVATE_REPORT_TEXT|PrivateCustomer|candidate|issues/
        );
        expect(String(error)).not.toMatch(/PRIVATE_REPORT_TEXT|PrivateCustomer/);
        expect(getStructuredSchemaFailure(error)).toEqual({
            candidate,
            issues: [
                { path: "$.topics[0].detail", rule: "invalid_type" },
                { path: "$.topics[0].metadata.*", rule: "invalid_type" },
            ],
        });
        const untracked = await invokeStructuredAttempt(
            injectedModel(),
            reportSchema,
            [],
            options
        ).catch((failure: unknown) => failure);
        expect(getStructuredSchemaFailure(untracked)).toBeUndefined();
    });

    it("rechecks persisted schema diagnostics without preserving extra fields or unknown keys", () => {
        const issue = { path: "$.topics[0].detail", rule: "invalid_type" };
        expect(
            sanitizeStructuredSchemaIssues(
                [
                    { ...issue, content: "PRIVATE_REPORT_TEXT" },
                    issue,
                    { ...issue, path: "$.topics[0].metadata.*" },
                    { ...issue, path: "$.topics[0].PrivateCustomer" },
                    { ...issue, path: "$.topics[9007199254740992].detail" },
                    { ...issue, path: "$junk.topics[0].detail" },
                    { ...issue, rule: "PRIVATE_REPORT_TEXT" },
                ],
                ["topics", "detail", "metadata"]
            )
        ).toEqual([issue, { ...issue, path: "$.topics[0].metadata.*" }]);
    });

    it.each([
        { content: "PRIVATE_PROVIDER_RESPONSE", reason: "json_invalid" },
        { content: '{"ok":"PRIVATE_PROVIDER_RESPONSE"}', reason: "schema_invalid" },
        { content: "x".repeat(32_000) + "PRIVATE_PROVIDER_RESPONSE", reason: "output_too_large" },
    ])("classifies a structured response failure as $reason", async ({ content, reason }) => {
        const send = vi.fn(async () => completion(content));
        vi.stubGlobal("fetch", send);
        const rejected = invokeStructuredAttempt(
            injectedModel(),
            schema,
            [new HumanMessage("hello")],
            {
                signal: new AbortController().signal,
                timeoutMs: 1000,
                maxOutputTokens: 256,
                schemaDiagnosticFields: ["ok"],
            }
        );
        await expect(rejected).rejects.toMatchObject({
            name: "InvalidStructuredAttemptError",
            message: "The model returned invalid structured output.",
            reason,
        });
        const failure = await rejected.catch((error: unknown) => error);
        expect(Boolean(getStructuredSchemaFailure(failure))).toBe(reason === "schema_invalid");
        expect(send).toHaveBeenCalledTimes(1);
    });
    it.each(['{"ok":', '{"ok":true}'])(
        "rejects an explicit length finish before validating the response: %s",
        async content => {
            const send = vi.fn(async () => completion(content, "length"));
            vi.stubGlobal("fetch", send);
            const rejected = invokeStructuredAttempt(
                injectedModel(),
                schema,
                [new HumanMessage("hello")],
                {
                    signal: new AbortController().signal,
                    timeoutMs: 1000,
                    maxOutputTokens: 256,
                    schemaDiagnosticFields: ["ok"],
                }
            );
            await expect(rejected).rejects.toMatchObject({ reason: "output_truncated" });
            expect(
                getStructuredSchemaFailure(await rejected.catch((error: unknown) => error))
            ).toBeUndefined();
            expect(send).toHaveBeenCalledTimes(1);
        }
    );
    it("maps the strict JSON SDK length error before schema validation", async () => {
        const send = vi.fn(async (_input, init) => {
            expect(JSON.parse(init.body).response_format.type).toBe("json_schema");
            return completion('{"ok":', "length");
        });
        vi.stubGlobal("fetch", send);
        await expect(
            invokeStructuredAttempt(
                injectedModel(undefined, true),
                schema,
                [new HumanMessage("hi")],
                {
                    signal: new AbortController().signal,
                    timeoutMs: 1000,
                    maxOutputTokens: 256,
                }
            )
        ).rejects.toMatchObject({ reason: "output_truncated" });
        expect(send).toHaveBeenCalledTimes(1);
    });
    it.each([24000, 200000, 240000])(
        "admits exactly %i bytes and rejects one more before dispatch",
        async maximum => {
            let bytes = 0;
            const fetch = vi.fn(async (_input, init) => {
                bytes = Buffer.byteLength(JSON.stringify(JSON.parse(init.body).messages), "utf8");
                expect(init.redirect).toBe("error");
                return completion();
            });
            vi.stubGlobal("fetch", fetch);
            const model = injectedModel('policy ????"\\');
            const marker = vi.fn(async () => {});
            const options = {
                signal: new AbortController().signal,
                timeoutMs: 1000,
                maxOutputTokens: 256,
                maxInputBytes: maximum,
                beforeDispatch: marker,
            };
            await invokeStructuredAttempt(model, schema, [new HumanMessage('????"\\')], options);
            const overhead = bytes;
            fetch.mockClear();
            marker.mockClear();
            const payload = '????"\\' + "x".repeat(maximum - overhead);
            const result = await invokeStructuredAttempt(
                model,
                schema,
                [new HumanMessage(payload)],
                options
            );
            expect(result.result).toEqual({ ok: true });
            expect(bytes).toBe(maximum);
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(marker).toHaveBeenCalledTimes(1);
            fetch.mockClear();
            marker.mockClear();
            await expect(
                invokeStructuredAttempt(model, schema, [new HumanMessage(payload + "x")], options)
            ).rejects.toBeInstanceOf(StructuredAttemptSetupError);
            expect(fetch).not.toHaveBeenCalled();
            expect(marker).not.toHaveBeenCalled();
        }
    );
    it("preserves the default content-only 24000-byte limit including non-factory ChatOpenAI", async () => {
        let finalBytes = 0;
        const fetch = vi.fn(async (_input, init) => {
            finalBytes = Buffer.byteLength(JSON.stringify(JSON.parse(init.body).messages));
            return completion();
        });
        vi.stubGlobal("fetch", fetch);
        const model = injectedModel("endpoint-policy".repeat(100));
        const options = {
            signal: new AbortController().signal,
            timeoutMs: 1000,
            maxOutputTokens: 256,
        };
        const { structuredSchemaInstruction } = await import("./structured-attempt");
        const overhead = Buffer.byteLength(
            JSON.stringify([structuredSchemaInstruction(schema), ""])
        );
        const payload = "x".repeat(24000 - overhead);
        await invokeStructuredAttempt(model, schema, [new HumanMessage(payload)], options);
        expect(finalBytes).toBeGreaterThan(24000);
        expect(fetch).toHaveBeenCalledTimes(1);
        await expect(
            invokeStructuredAttempt(model, schema, [new HumanMessage(payload + "x")], options)
        ).rejects.toBeInstanceOf(StructuredAttemptSetupError);
        expect(fetch).toHaveBeenCalledTimes(1);
        // Clone only the SDK configuration to produce a non-factory endpoint fetch.
        const original = model.chat.lc_kwargs.configuration as { fetch: typeof globalThis.fetch };
        model.chat.lc_kwargs.configuration = { ...original, fetch: globalThis.fetch };
        await invokeStructuredAttempt(model, schema, [new HumanMessage("hello")], options);
        expect(fetch).toHaveBeenCalledTimes(2);
    });
    it("keeps one provider attempt on failure", async () => {
        const fetch = vi.fn(async () => new Response("synthetic failure", { status: 503 }));
        vi.stubGlobal("fetch", fetch);
        const marker = vi.fn(async () => {});
        await expect(
            invokeStructuredAttempt(injectedModel(), schema, [new HumanMessage("hello")], {
                signal: new AbortController().signal,
                timeoutMs: 1000,
                maxOutputTokens: 256,
                maxInputBytes: 200000,
                beforeDispatch: marker,
            })
        ).rejects.toThrow();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(marker).toHaveBeenCalledTimes(1);
    });
    it("does not dispatch after authorization cancels the attempt", async () => {
        const fetch = vi.fn();
        vi.stubGlobal("fetch", fetch);
        const controller = new AbortController();
        await expect(
            invokeStructuredAttempt(injectedModel(), schema, [new HumanMessage("hello")], {
                signal: controller.signal,
                timeoutMs: 1000,
                maxOutputTokens: 256,
                beforeDispatch: async () => controller.abort(),
            })
        ).rejects.toThrow();
        expect(fetch).not.toHaveBeenCalled();
    });
});

it("provides a content-free refusal reason when a caller opts in", async () => {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => completion("", "content_filter"))
    );
    await expect(
        invokeStructuredAttempt(injectedModel(), schema, [new HumanMessage("synthetic")], {
            signal: new AbortController().signal,
            timeoutMs: 1000,
            maxOutputTokens: 200,
            detectRefusal: true,
        })
    ).rejects.toMatchObject({ reason: "refusal" });
});
