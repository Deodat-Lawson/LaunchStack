import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import { invokeStructuredWithUsage, resolveChatModel } from "@launchstack/llm";
import { GrantsAdapterError, withEffectReceipt } from "./effect-receipt";

interface WireSchema {
    type?: string;
    enum?: string[];
    anyOf?: WireSchema[];
    items?: WireSchema;
    properties?: Record<string, WireSchema>;
}

// The Python models supply closed, fully required object schemas. Preserve
// native structured output and the platform's JSON repair on other endpoints.
function zodSchema(s: WireSchema): z.ZodType<unknown> {
    if (s.anyOf?.length === 2 && s.anyOf[1]?.type === "null")
        return zodSchema(s.anyOf[0]!).nullable();
    if (s.enum?.length) return z.enum(s.enum as [string, ...string[]]);
    switch (s.type) {
        case "string":
            return z.string();
        case "integer":
            return z.number().int();
        case "number":
            return z.number();
        case "boolean":
            return z.boolean();
        case "array":
            if (s.items) return z.array(zodSchema(s.items));
            break;
        case "object":
            return z
                .object(
                    Object.fromEntries(
                        Object.entries(s.properties ?? {}).map(([k, v]) => [k, zodSchema(v)])
                    )
                )
                .strict();
    }
    throw new Error("Unsupported structured schema");
}

const input = z.object({
    name: z.string().min(1),
    callKey: z.string().min(1),
    route: z.enum(["fast", "default"]),
    temperature: z.number().min(0).max(1),
    system: z.string(),
    user: z.string(),
    schema: z.custom<WireSchema>(s => typeof s === "object" && s !== null),
    documentIds: z.array(z.number().int().positive()),
    requireAll: z.boolean(),
    maxTokens: z.number().int().min(1).max(4096).optional(),
    timeoutMs: z.number().int().min(1).max(120_000).optional(),
});

export async function structuredCall(
    actor: { runId?: string; stepId?: string; leaseToken?: string; orgId: string; userId: string },
    payload: unknown,
    authorize: (ids: number[], requireAll: boolean) => Promise<void>
) {
    const data = input.parse(payload);
    await authorize(data.documentIds, data.requireAll);
    const model = resolveChatModel({
        route: data.route,
        temperature: data.temperature,
        maxOutputTokens: data.maxTokens,
        timeoutMs: data.timeoutMs,
        maxRetries: data.maxTokens === undefined ? undefined : 0,
    });
    const response = await withEffectReceipt(actor, data.callKey, data, async () => {
        const { result, usage } = await invokeStructuredWithUsage(
            model,
            zodSchema(data.schema),
            [new SystemMessage(data.system), new HumanMessage(data.user)],
            { name: data.name, singleAttempt: data.maxTokens !== undefined }
        );
        // Some workspace endpoints reject output-limit parameters. Preserve their
        // configured route and record usage before admitting the result to the graph.
        return { result, modelId: model.modelId, usage };
    });
    await authorize(data.documentIds, data.requireAll);
    if (data.maxTokens !== undefined) {
        const output =
            response.usage?.outputTokens ?? Buffer.byteLength(JSON.stringify(response.result));
        if (output > data.maxTokens) {
            throw new GrantsAdapterError(
                422,
                "The model result exceeded this workflow’s output budget"
            );
        }
    }
    return response;
}
