import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import { invokeStructured, resolveChatModel } from "@launchstack/llm";
import { withEffectReceipt } from "./effect-receipt";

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
});

export async function structuredCall(
    actor: { runId?: string; stepId?: string; leaseToken?: string; orgId: string; userId: string },
    payload: unknown,
    authorize: (ids: number[], requireAll: boolean) => Promise<void>
) {
    const data = input.parse(payload);
    await authorize(data.documentIds, data.requireAll);
    const response = await withEffectReceipt(actor, data.callKey, data, async () => {
        const model = resolveChatModel({ route: data.route, temperature: data.temperature });
        const result = await invokeStructured(
            model,
            zodSchema(data.schema),
            [new SystemMessage(data.system), new HumanMessage(data.user)],
            { name: data.name }
        );
        return { result, modelId: model.modelId };
    });
    await authorize(data.documentIds, data.requireAll);
    return response;
}
