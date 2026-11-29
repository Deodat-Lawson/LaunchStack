/** One provider call, with SDK retries disabled. The caller owns all repair/retry policy. */
import type { BaseMessageLike } from "@langchain/core/messages";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { z } from "zod";
import type { ResolvedChatModel } from "./chat-model-factory";
import { systemMessageFor } from "./messages";
import { normalizeModelContent } from "./normalize-content";
import { hasPreparedRequestTransport, singleAttemptChat } from "./openai-compatible-transport";
import { safeChatProviderFinishReason } from "./provider-retry";
import { normalizeTokenUsage } from "./usage";

export const STRUCTURED_ATTEMPT_MAX_OUTPUT_BYTES = 32_000;
export type StructuredAttemptFailureReason =
    | "json_invalid"
    | "schema_invalid"
    | "output_too_large"
    | "output_truncated";

export class InvalidStructuredAttemptError extends Error {
    override readonly name = "InvalidStructuredAttemptError";
    constructor(readonly reason?: StructuredAttemptFailureReason) {
        super("The model returned invalid structured output.");
    }
}
export class StructuredAttemptSetupError extends Error {
    override readonly name = "StructuredAttemptSetupError";
    constructor() {
        super("The model attempt could not be prepared within its limits.");
    }
}
/** Shared with bounded callers so schema overhead is included before invoking a provider. */
export function structuredSchemaInstruction<T>(schema: z.ZodType<T>): string {
    return `Return only JSON matching this schema, without Markdown fences:\n${JSON.stringify(zodToJsonSchema(schema))}`;
}
export async function invokeStructuredAttempt<T>(
    resolved: ResolvedChatModel,
    schema: z.ZodType<T>,
    messages: readonly BaseMessageLike[],
    options: {
        signal: AbortSignal;
        timeoutMs: number;
        maxOutputTokens: number;
        /** Opt in to a final serialized UTF-8 message ceiling, including endpoint instructions
         * and role structure. Omission preserves the legacy 24000-byte content-only check. */
        maxInputBytes?: number;
        /** Runs after preparation and limit checks, immediately before provider dispatch. */
        beforeDispatch?: () => Promise<void>;
    }
) {
    const exactPreparedLimit = options.maxInputBytes !== undefined;
    const maxInputBytes = options.maxInputBytes ?? 24000;
    if (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 1)
        throw new StructuredAttemptSetupError();
    let authorized = false;
    const checkPrepared = async (messages: unknown) => {
        if (Buffer.byteLength(JSON.stringify(messages), "utf8") > maxInputBytes)
            throw new StructuredAttemptSetupError();
        options.signal.throwIfAborted();
        if (!authorized) {
            await options.beforeDispatch?.();
            authorized = true;
        }
        options.signal.throwIfAborted();
    };
    let preparationError: unknown;
    let chat;
    try {
        chat = singleAttemptChat(resolved.chat, resolved.behavior, {
            ...options,
            ...(exactPreparedLimit && hasPreparedRequestTransport(resolved.chat)
                ? {
                      guardPreparedRequest: async body => {
                          try {
                              const request: unknown = JSON.parse(body);
                              if (
                                  !request ||
                                  typeof request !== "object" ||
                                  !("messages" in request) ||
                                  !Array.isArray(request.messages)
                              )
                                  throw new StructuredAttemptSetupError();
                              await checkPrepared(request.messages);
                          } catch (error) {
                              preparationError = error;
                              throw error;
                          }
                      },
                  }
                : {}),
        });
    } catch {
        throw new StructuredAttemptSetupError();
    }
    const prompt = resolved.prepareMessages([
        ...systemMessageFor(resolved.behavior, structuredSchemaInstruction(schema)),
        ...messages,
    ]);
    if (!exactPreparedLimit) await checkPrepared(prompt.map(message => message.content));
    else if (!hasPreparedRequestTransport(resolved.chat))
        await checkPrepared(prompt.map(message => message.toDict()));
    const response = await chat.invoke(prompt, { signal: options.signal }).catch(error => {
        if (preparationError instanceof Error) throw preparationError;
        if (preparationError) throw new Error("Prepared request failed", { cause: preparationError });
        // Strict JSON uses the SDK parser, which throws before model metadata is exposed.
        if (error instanceof Error && error.constructor.name === "LengthFinishReasonError")
            throw new InvalidStructuredAttemptError("output_truncated");
        throw error;
    });
    if (safeChatProviderFinishReason(response.response_metadata?.finish_reason) === "length")
        throw new InvalidStructuredAttemptError("output_truncated");
    const text = normalizeModelContent(response.content);
    if (Buffer.byteLength(text, "utf8") > STRUCTURED_ATTEMPT_MAX_OUTPUT_BYTES)
        throw new InvalidStructuredAttemptError("output_too_large");
    let payload: unknown;
    try {
        payload = JSON.parse(text);
    } catch {
        throw new InvalidStructuredAttemptError("json_invalid");
    }
    let result: T;
    try {
        result = schema.parse(payload);
    } catch {
        throw new InvalidStructuredAttemptError("schema_invalid");
    }
    return { result, usage: normalizeTokenUsage(response) };
}
