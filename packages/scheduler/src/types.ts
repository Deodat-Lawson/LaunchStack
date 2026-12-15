/**
 * Plain shapes shared by the tables and the service. No imports, so the
 * schema file and every consumer can use them without pulling in anything else.
 */

/** What can be stored in a jsonb column and sent through an Inngest step. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
// An interface, not `Record<string, JsonValue>`: a type alias cannot refer to
// itself through a generic, and JSON is recursive.
export interface JsonObject {
    [key: string]: JsonValue;
}

/** Tokens a run or a child spent, summed over its model calls. */
export interface TokenUsage {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    modelCalls: number;
}

export const EMPTY_USAGE: TokenUsage = Object.freeze({
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    modelCalls: 0,
});

export function addUsage(
    a: TokenUsage | null | undefined,
    b: TokenUsage | null | undefined
): TokenUsage {
    const left = a ?? EMPTY_USAGE;
    const right = b ?? EMPTY_USAGE;
    return {
        inputTokens: left.inputTokens + right.inputTokens,
        outputTokens: left.outputTokens + right.outputTokens,
        totalTokens: left.totalTokens + right.totalTokens,
        modelCalls: left.modelCalls + right.modelCalls,
    };
}

/** A child a run finished without: which one, how it ended, and why. */
export interface MissingChild {
    childKey: string;
    title: string;
    /** The child's status when the parent stopped waiting. */
    status: "pending" | "running" | "failed" | "timed_out" | "cancelled";
    reason: string;
}
