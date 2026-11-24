/**
 * The two workflows the service ships with.
 *
 * `scheduler/smoke` involves no model. It exists so an operator can prove,
 * after a deploy, that a job really travels the whole path — tick, dispatch,
 * Inngest, claim, parallel children through `step.invoke`, result — without
 * spending a token. Its input can ask for failing or slow children, which is
 * how the failure paths are exercised end to end.
 *
 * `scheduler/brief` is the reference agentic workflow: a model, prompts and
 * one skill, with every phase left to the agent. It is what a subapp's own
 * workflow looks like, and it is the one run against a real model before
 * anything about the prompts in ./agent.ts changes.
 */
import { z } from "zod";

import { WorkflowError } from "./errors";
import { clockSkill } from "./skills";
import type { JsonValue } from "./types";
import { defineWorkflow, type PlannedTask, type WorkflowDefinition } from "./workflow";

export const BUILTIN_SUBAPP = "scheduler";

const smokeInput = z
    .object({
        /** How many child tasks to delegate; 0 finishes without delegating. */
        children: z.number().int().min(0).max(8).default(2),
        /** Each child waits this long before answering. */
        childDelayMs: z.number().int().min(0).max(600_000).default(0),
        /** Ids of children that fail, e.g. ["part-2"]. */
        failChildren: z.array(z.string()).max(8).default([]),
        /** Per-child waits that override `childDelayMs`, e.g. {"part-1": 30000}. */
        slowChildren: z.record(z.number().int().min(0).max(3_600_000)).default({}),
        /** Each child's own time limit, in seconds. */
        childTimeoutSeconds: z.number().int().min(1).max(7200).optional(),
        /** Echoed back in the result. */
        note: z.string().max(500).optional(),
    })
    .strict();

type SmokeInput = z.infer<typeof smokeInput>;

/** Wait, or stop waiting when the phase's time is up. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const stopped = () => reject(new Error("The phase's time ran out"));
        if (signal.aborted) {
            stopped();
            return;
        }
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            stopped();
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

export const smokeWorkflow: WorkflowDefinition = defineWorkflow({
    subapp: BUILTIN_SUBAPP,
    name: "smoke",
    version: "1",
    description:
        "Checks the whole path without a model: delegates to child tasks, waits for them, writes a result.",
    inputSchema: smokeInput,
    maxChildren: 8,
    async plan(context) {
        const input = context.input as unknown as SmokeInput;
        if (input.children === 0) {
            return {
                kind: "result",
                result: {
                    ok: true,
                    delegated: 0,
                    scheduledFor: context.scheduledInstant.toISOString(),
                    note: input.note ?? null,
                },
            };
        }
        const tasks: PlannedTask[] = Array.from({ length: input.children }, (_, index) => {
            const id = `part-${index + 1}`;
            return {
                id,
                title: `Part ${index + 1} of ${input.children}`,
                instructions: `Report back as ${id}.`,
                input: { index: index + 1 },
                timeoutSeconds: input.childTimeoutSeconds,
            };
        });
        return { kind: "delegate", tasks };
    },
    async runChild(context, task) {
        const input = context.input as unknown as SmokeInput;
        const delay = input.slowChildren[task.id] ?? input.childDelayMs;
        if (delay > 0) await sleep(delay, context.signal);
        if (input.failChildren.includes(task.id)) {
            throw new WorkflowError("smoke_child_failed", `${task.id} was asked to fail`);
        }
        return { part: task.id, index: task.input.index ?? null, waitedMs: delay };
    },
    async synthesize(context, outcomes) {
        const input = context.input as unknown as SmokeInput;
        const delivered = outcomes.filter(outcome => outcome.status === "succeeded");
        const result: JsonValue = {
            ok: delivered.length === outcomes.length,
            delegated: outcomes.length,
            delivered: delivered.map(outcome => outcome.id),
            missing: outcomes
                .filter(outcome => outcome.status !== "succeeded")
                .map(outcome => ({ id: outcome.id, status: outcome.status })),
            parts: delivered.map(outcome => outcome.result),
            scheduledFor: context.scheduledInstant.toISOString(),
            note: input.note ?? null,
        };
        return result;
    },
});

const briefInput = z
    .object({
        /** What the brief is about: a question, or a few parts to cover. */
        goal: z.string().min(3).max(4000),
        /** Who will read it. */
        audience: z.string().max(200).optional(),
        /**
         * Parts to work on separately. When given, each is handed to its own
         * agent, they work in parallel, and the brief is written from what
         * they return. Without it the agent decides whether to split the goal.
         */
        parts: z.array(z.string().min(3).max(500)).min(2).max(5).optional(),
    })
    .strict();

const briefResult = z.object({
    title: z.string().min(1).max(200).describe("A plain title for the brief."),
    summary: z
        .string()
        .min(1)
        .describe("The brief itself, in Markdown. Lead with the answer; keep it short."),
    keyPoints: z
        .array(z.string().min(1))
        .max(12)
        .describe("The points a reader must take away, most important first."),
    openQuestions: z
        .array(z.string().min(1))
        .max(12)
        .describe("What is still unknown or was assumed. Empty when nothing is."),
});

export const briefWorkflow: WorkflowDefinition = defineWorkflow({
    subapp: BUILTIN_SUBAPP,
    name: "brief",
    version: "1",
    description:
        "Writes a short brief on a goal: answers it directly, or works its parts in parallel (the ones listed in `parts`, or the ones it finds) and combines them.",
    usageFeature: "scheduledJobs",
    inputSchema: briefInput,
    resultSchema: briefResult,
    maxChildren: 5,
    agent: {
        model: { route: "default", maxTurns: 8, tokenBudget: 60_000 },
        prompts: {
            system: [
                "You write short, decision-ready briefs for the founders of a startup.",
                "You are precise. You keep what is established apart from what you assume, and you say when you do not know.",
                "You never pad: no preamble, no restating the question, no closing summary of the summary.",
            ].join("\n"),
            plan: [
                "The job input has a `goal`, and may name an `audience` and list `parts`.",
                "If `parts` is given, delegate: one task for each part, in the order given, and no other tasks.",
                "Otherwise, if the goal is one question you can answer well yourself, answer it now; if it has several distinct parts — separate questions, options to compare, areas to cover — delegate one task per part, so the parts are worked in parallel.",
                "Give each task the full context it needs: the goal, the audience, the part's question, and what a good answer contains.",
            ].join("\n"),
            child: [
                "Work on your part only. Give concrete, specific points rather than generalities.",
                "End your summary with what you are unsure of or had to assume, if anything.",
            ].join("\n"),
            synthesize: [
                "Combine the parts into one brief for the audience. Reconcile them rather than pasting them together, and keep any real disagreement between parts visible.",
                "Carry the parts' uncertainties into `openQuestions`.",
            ].join("\n"),
        },
        skills: [clockSkill],
    },
});

export const builtinWorkflows: readonly WorkflowDefinition[] = [smokeWorkflow, briefWorkflow];
