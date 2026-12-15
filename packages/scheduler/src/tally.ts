/**
 * Counting the model calls a phase makes, whatever makes them.
 *
 * An agent phase reports its own turns (`PhaseMeter`), but a phase that is
 * the workflow's own code calls models the scheduler never sees. Every chat
 * call passes the chat scope's usage recorder (@launchstack/llm), so a phase
 * runs inside a copy of the host's scope whose recorder also tells a tally,
 * and then hands the host's recorder the same event. Outside a scope (a test,
 * a host that counts nothing) the tally stays empty and the meter is used.
 */
import { getChatModelsScope, runWithChatModelsScope, type ChatUsageEvent } from "@launchstack/llm";

import { EMPTY_USAGE, type TokenUsage } from "./types";

export interface UsageTally {
    usage: TokenUsage;
}

export function newUsageTally(): UsageTally {
    return { usage: EMPTY_USAGE };
}

function count(tally: UsageTally, event: ChatUsageEvent): void {
    // Embeddings and paid searches are counted by the host; a run's usage
    // is its model calls.
    if (event.kind !== undefined && event.kind !== "chat") return;
    const input = Number.isFinite(event.inputTokens) ? Math.max(0, event.inputTokens) : 0;
    const output = Number.isFinite(event.outputTokens) ? Math.max(0, event.outputTokens) : 0;
    const calls =
        event.calls !== undefined && Number.isFinite(event.calls) ? Math.max(0, event.calls) : 1;
    const before = tally.usage;
    tally.usage = {
        inputTokens: before.inputTokens + input,
        outputTokens: before.outputTokens + output,
        totalTokens: before.totalTokens + input + output,
        modelCalls: before.modelCalls + calls,
    };
}

/** Run `fn` with every model call made inside it counted on `tally` as well. */
export function tallied<T>(tally: UsageTally, fn: () => Promise<T>): Promise<T> {
    const outer = getChatModelsScope();
    if (!outer) return fn();
    const host = outer.usage;
    return runWithChatModelsScope(
        {
            ...outer,
            usage: {
                record(event) {
                    try {
                        count(tally, event);
                    } catch {
                        // Counting never fails a call.
                    }
                    host?.record(event);
                },
            },
        },
        fn
    );
}

/** The fullest account among those given: the one that saw the most calls. */
export function fullestUsage(...accounts: (TokenUsage | null | undefined)[]): TokenUsage {
    let best: TokenUsage = EMPTY_USAGE;
    for (const usage of accounts) {
        if (!usage) continue;
        if (
            usage.modelCalls > best.modelCalls ||
            (usage.modelCalls === best.modelCalls && usage.totalTokens > best.totalTokens)
        ) {
            best = usage;
        }
    }
    return best;
}
