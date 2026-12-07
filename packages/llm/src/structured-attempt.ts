/** One provider call, with SDK retries disabled. The caller owns all repair/retry policy. */
import type { BaseMessageLike } from "@langchain/core/messages";
import { zodToJsonSchema } from "zod-to-json-schema";
import { ZodIssueCode, type z } from "zod";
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
    | "output_truncated"
    | "refusal";

export interface StructuredSchemaIssue {
    path: string;
    rule: z.ZodIssue["code"];
}

interface StructuredSchemaFailure {
    candidate: unknown;
    issues: readonly StructuredSchemaIssue[];
}

const schemaFailures = new WeakMap<InvalidStructuredAttemptError, StructuredSchemaFailure>();
const MAX_SCHEMA_ISSUES = 32;
const MAX_SCHEMA_PATH_COMPONENTS = 16;
const SCHEMA_FIELD = /^[A-Za-z_][\w]{0,63}$/;
const MAX_SCHEMA_PATH_LENGTH = 1 + 65 * MAX_SCHEMA_PATH_COMPONENTS + 2;

/** Available in memory to callers that opted in. Error serialization contains neither value. */
export function getStructuredSchemaFailure(error: unknown): StructuredSchemaFailure | undefined {
    return error instanceof InvalidStructuredAttemptError ? schemaFailures.get(error) : undefined;
}

function safeSchemaIssues(issues: readonly z.ZodIssue[], approvedFields: readonly string[]) {
    const fields = new Set(approvedFields.filter(field => SCHEMA_FIELD.test(field)));
    const result: StructuredSchemaIssue[] = [];
    const seen = new Set<string>();
    function collect(current: readonly z.ZodIssue[]) {
        for (const issue of current) {
            if (result.length >= MAX_SCHEMA_ISSUES) return;
            let path = "$";
            for (const component of issue.path.slice(0, MAX_SCHEMA_PATH_COMPONENTS)) {
                if (
                    typeof component === "number" &&
                    Number.isSafeInteger(component) &&
                    component >= 0
                )
                    path += `[${component}]`;
                else
                    path +=
                        typeof component === "string" && fields.has(component)
                            ? `.${component}`
                            : ".*";
            }
            if (issue.path.length > MAX_SCHEMA_PATH_COMPONENTS) path += ".*";
            const key = `${path}:${issue.code}`;
            if (!seen.has(key)) {
                result.push({ path, rule: issue.code });
                seen.add(key);
            }
            if (issue.code === "invalid_union") {
                for (const error of issue.unionErrors) collect(error.issues);
            }
        }
    }
    collect(issues);
    return result;
}

/** Recheck stored diagnostics against the same schema field vocabulary used at collection. */
export function sanitizeStructuredSchemaIssues(
    value: unknown,
    approvedFields: readonly string[]
): readonly StructuredSchemaIssue[] {
    if (!Array.isArray(value)) return [];
    const fields = new Set(approvedFields.filter(field => SCHEMA_FIELD.test(field)));
    const issues: StructuredSchemaIssue[] = [];
    const seen = new Set<string>();
    for (const issue of value.slice(0, MAX_SCHEMA_ISSUES) as unknown[]) {
        if (!issue || typeof issue !== "object" || !("path" in issue) || !("rule" in issue))
            continue;
        const { path, rule } = issue;
        if (
            typeof path !== "string" ||
            !path.startsWith("$") ||
            path.length > MAX_SCHEMA_PATH_LENGTH ||
            typeof rule !== "string" ||
            !Object.hasOwn(ZodIssueCode, rule)
        )
            continue;
        const components =
            path.slice(1).match(/\.(?:[A-Za-z_][\w]{0,63}|\*)|\[(?:0|[1-9]\d{0,15})\]/g) ?? [];
        if (
            components.length > MAX_SCHEMA_PATH_COMPONENTS + 1 ||
            components.join("") !== path.slice(1) ||
            components.some(component =>
                component.startsWith("[")
                    ? !Number.isSafeInteger(Number(component.slice(1, -1)))
                    : component !== ".*" && !fields.has(component.slice(1))
            )
        )
            continue;
        const key = `${path}:${rule}`;
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push({ path, rule: rule as StructuredSchemaIssue["rule"] });
    }
    return issues;
}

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
        /** Surface explicit provider refusal metadata without retaining its contents. */
        detectRefusal?: boolean;
        /** Opt in to a final serialized UTF-8 message ceiling, including endpoint instructions
         * and role structure. Omission preserves the legacy 24000-byte content-only check. */
        maxInputBytes?: number;
        /** Runs after preparation and limit checks, immediately before provider dispatch. */
        beforeDispatch?: () => Promise<void>;
        /** Opt in to schema diagnostics and private access to the rejected parsed candidate.
         * Pass only schema-declared fields, never field names extracted from model output. */
        schemaDiagnosticFields?: readonly string[];
        /** Optional deterministic normalization after JSON parsing. The original schema
         * still specifies the model response and validates the normalized candidate. */
        beforeSchemaValidation?: (candidate: unknown) => unknown;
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
        if (preparationError)
            throw new Error("Prepared request failed", { cause: preparationError });
        // Strict JSON uses the SDK parser, which throws before model metadata is exposed.
        if (error instanceof Error && error.constructor.name === "LengthFinishReasonError")
            throw new InvalidStructuredAttemptError("output_truncated");
        throw error;
    });
    const finishReason = safeChatProviderFinishReason(response.response_metadata?.finish_reason);
    if (
        options.detectRefusal &&
        (finishReason === "content_filter" || Boolean(response.additional_kwargs?.refusal))
    )
        throw new InvalidStructuredAttemptError("refusal");
    if (finishReason === "length") throw new InvalidStructuredAttemptError("output_truncated");
    const text = normalizeModelContent(response.content);
    if (Buffer.byteLength(text, "utf8") > STRUCTURED_ATTEMPT_MAX_OUTPUT_BYTES)
        throw new InvalidStructuredAttemptError("output_too_large");
    let payload: unknown;
    try {
        payload = JSON.parse(text);
    } catch {
        throw new InvalidStructuredAttemptError("json_invalid");
    }
    let parsed: ReturnType<typeof schema.safeParse>;
    try {
        if (options.beforeSchemaValidation) payload = options.beforeSchemaValidation(payload);
        parsed = schema.safeParse(payload);
    } catch {
        throw new InvalidStructuredAttemptError("schema_invalid");
    }
    if (!parsed.success) {
        const error = new InvalidStructuredAttemptError("schema_invalid");
        if (options.schemaDiagnosticFields !== undefined) {
            schemaFailures.set(error, {
                candidate: payload,
                issues: safeSchemaIssues(parsed.error.issues, options.schemaDiagnosticFields),
            });
        }
        throw error;
    }
    return { result: parsed.data, usage: normalizeTokenUsage(response) };
}
