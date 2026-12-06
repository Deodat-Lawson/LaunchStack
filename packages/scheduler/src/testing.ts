/**
 * Test doubles for code that uses the scheduler: a model that answers from a
 * script, a clock you set, and a publisher that records what it was given.
 * Nothing here talks to a network.
 */
import { SUBMIT_TOOL_NAME, type AgentModelPort, type AgentModelResponse } from "@launchstack/llm";
import type { ClockPort } from "@launchstack/runtime";

import type { ModelPortFactory } from "./agent";
import { silentLogger, type DispatchMessage, type RunPublisher } from "./ports";
import type { WorkflowContext } from "./workflow";

type RespondInput = Parameters<AgentModelPort["respond"]>[0];

/** One scripted model turn: a ready response, or a function that builds one from what the model was shown. */
export type ScriptedTurn = AgentModelResponse | ((input: RespondInput) => AgentModelResponse);

/** A turn in which the model hands in `result` through `submit_result`. */
export function submits(result: unknown): AgentModelResponse {
    return {
        text: "",
        toolCalls: [{ id: "call_submit", name: SUBMIT_TOOL_NAME, arguments: result }],
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
    };
}

/** A turn in which the model calls one of its tools. */
export function callsTool(name: string, args: unknown = {}): AgentModelResponse {
    return {
        text: "",
        toolCalls: [{ id: `call_${name}`, name, arguments: args }],
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
    };
}

export interface ScriptedModel {
    /** Pass as `models` to `createScheduler`. */
    models: ModelPortFactory;
    /** Everything the model was shown, in call order. */
    calls: RespondInput[];
    /** Scripted turns not used yet. */
    remaining(): number;
}

/**
 * A model that plays `turns` in order, one per model call, across every
 * phase of every run. Running out of turns is an error: a test that makes
 * more calls than it scripted should fail loudly.
 */
export function scriptedModel(turns: ScriptedTurn[], modelId = "scripted-model"): ScriptedModel {
    const queue = [...turns];
    const calls: RespondInput[] = [];
    const port: AgentModelPort = {
        async respond(input) {
            calls.push(input);
            const next = queue.shift();
            if (next === undefined) {
                throw new Error("The scripted model was called more times than it has turns");
            }
            const response = typeof next === "function" ? next(input) : next;
            return { modelId, ...response };
        },
    };
    return { models: () => ({ port, modelId }), calls, remaining: () => queue.length };
}

/** A clock that only moves when told to. */
export function manualClock(start: Date | string): ClockPort & {
    set(next: Date | string): void;
    advance(ms: number): void;
} {
    let current = new Date(start).getTime();
    return {
        now: () => new Date(current),
        set(next) {
            current = new Date(next).getTime();
        },
        advance(ms) {
            current += ms;
        },
    };
}

/** A publisher that records messages, and fails while `failing` is set. */
export function recordingPublisher(): RunPublisher & {
    published: DispatchMessage[];
    cancelled: number[];
    /** While set, `publish` throws this message. */
    failing: string | null;
} {
    const publisher = {
        published: [] as DispatchMessage[],
        cancelled: [] as number[],
        failing: null as string | null,
        async publish(message: DispatchMessage) {
            if (publisher.failing !== null) throw new Error(publisher.failing);
            publisher.published.push(message);
        },
        async cancel(run: { runId: number }) {
            publisher.cancelled.push(run.runId);
        },
    };
    return publisher;
}

/**
 * A run as a workflow's own code sees it, for testing `plan`, `runChild`,
 * `synthesize` and skill tools without a database. Override what matters.
 */
export function workflowContext(overrides: Partial<WorkflowContext> = {}): WorkflowContext {
    return {
        companyId: 7n,
        jobId: 1,
        runId: 2,
        subapp: "vantage",
        workflow: "weekly-agenda",
        input: {},
        scheduledInstant: new Date("2026-11-23T09:00:00.000Z"),
        trigger: "schedule",
        missedSlots: 0,
        createdBy: null,
        traceId: "trace-test-0001",
        now: new Date("2026-11-23T09:00:02.000Z"),
        signal: new AbortController().signal,
        logger: silentLogger,
        ...overrides,
    };
}
