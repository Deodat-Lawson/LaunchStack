/**
 * The two workflows the service ships with: what input each takes, and what
 * the code-only one does in each phase.
 */
import { describe, expect, it } from "vitest";

import { BUILTIN_SUBAPP, briefWorkflow, builtinWorkflows, smokeWorkflow } from "./builtin";
import { WorkflowError } from "./errors";
import { workflowContext } from "./testing";
import type { JsonObject } from "./types";
import type { ChildOutcomeView } from "./workflow";

const parsed = (workflow: typeof smokeWorkflow, input: JsonObject) =>
    workflow.inputSchema!.safeParse(input);

/** A context whose input is what the workflow's own schema makes of `input`. */
function smokeContext(input: JsonObject, signal?: AbortSignal) {
    const result = parsed(smokeWorkflow, input);
    if (!result.success) throw new Error("the test input is not valid smoke input");
    return workflowContext({
        subapp: BUILTIN_SUBAPP,
        workflow: "smoke",
        input: result.data as JsonObject,
        ...(signal ? { signal } : {}),
    });
}

describe("the built-in workflows", () => {
    it("are scheduler/smoke and scheduler/brief", () => {
        expect(builtinWorkflows.map(workflow => `${workflow.subapp}/${workflow.name}`)).toEqual([
            "scheduler/smoke",
            "scheduler/brief",
        ]);
    });
});

describe("scheduler/brief input", () => {
    it("takes a goal, and optionally an audience and parts", () => {
        expect(parsed(briefWorkflow, { goal: "Why did churn rise?" }).success).toBe(true);
        expect(
            parsed(briefWorkflow, { goal: "Why did churn rise?", audience: "the board" }).success
        ).toBe(true);
        expect(
            parsed(briefWorkflow, {
                goal: "Compare our pricing options",
                parts: ["Per seat", "Per invoice"],
            }).success
        ).toBe(true);
    });

    it("wants two to five parts when parts are given", () => {
        const withParts = (parts: string[]) =>
            parsed(briefWorkflow, { goal: "Compare our pricing options", parts }).success;
        expect(withParts(["Per seat"])).toBe(false);
        expect(withParts(["Per seat", "Per invoice", "Flat tiers", "Freemium", "Custom"])).toBe(
            true
        );
        expect(withParts(["a1", "b2", "c3", "d4", "e5", "f6"])).toBe(false);
        // Five children at most, so five parts at most.
        expect(briefWorkflow.maxChildren).toBe(5);
    });

    it("refuses what it does not know, and a goal too short to mean anything", () => {
        expect(parsed(briefWorkflow, { goal: "Why?", depth: "deep" }).success).toBe(false);
        expect(parsed(briefWorkflow, { goal: "?" }).success).toBe(false);
        expect(parsed(briefWorkflow, {}).success).toBe(false);
    });

    it("tells the agent that listed parts are to be delegated, one task each", () => {
        const agent = briefWorkflow.agent;
        if (!agent || typeof agent === "function") throw new Error("expected a static agent");
        expect(agent.prompts.plan).toContain(
            "If `parts` is given, delegate: one task for each part"
        );
    });
});

describe("scheduler/smoke", () => {
    it("fills in its defaults and refuses unknown fields", () => {
        expect(parsed(smokeWorkflow, {})).toMatchObject({
            success: true,
            data: { children: 2, childDelayMs: 0, failChildren: [], slowChildren: {} },
        });
        expect(parsed(smokeWorkflow, { kids: 3 }).success).toBe(false);
        expect(parsed(smokeWorkflow, { children: 9 }).success).toBe(false);
    });

    it("finishes without delegating when asked for no children", async () => {
        const context = smokeContext({ children: 0, note: "path check" });
        expect(await smokeWorkflow.plan!(context)).toEqual({
            kind: "result",
            result: {
                ok: true,
                delegated: 0,
                scheduledFor: context.scheduledInstant.toISOString(),
                note: "path check",
            },
        });
    });

    it("delegates one task per child, with stable ids and the time limit it was given", async () => {
        const decision = await smokeWorkflow.plan!(
            smokeContext({ children: 3, childTimeoutSeconds: 7 })
        );
        if (decision.kind !== "delegate") throw new Error("expected a plan");
        expect(decision.tasks.map(task => [task.id, task.timeoutSeconds, task.input])).toEqual([
            ["part-1", 7, { index: 1 }],
            ["part-2", 7, { index: 2 }],
            ["part-3", 7, { index: 3 }],
        ]);
    });

    const task = (id: string, index: number) => ({
        id,
        title: `Part ${index}`,
        instructions: `Report back as ${id}.`,
        input: { index },
        skills: null,
    });

    it("a child reports back, or fails by name when asked to", async () => {
        const context = smokeContext({ children: 2, failChildren: ["part-2"] });
        expect(await smokeWorkflow.runChild!(context, task("part-1", 1))).toEqual({
            part: "part-1",
            index: 1,
            waitedMs: 0,
        });
        const failure = await smokeWorkflow.runChild!(context, task("part-2", 2)).catch(
            (error: unknown) => error
        );
        expect(failure).toBeInstanceOf(WorkflowError);
        expect(failure).toMatchObject({ code: "smoke_child_failed", retryable: false });
    });

    it("a slow child stops waiting the moment its phase is stopped", async () => {
        const controller = new AbortController();
        const context = smokeContext(
            { children: 1, slowChildren: { "part-1": 600_000 } },
            controller.signal
        );
        const started = Date.now();
        const working = smokeWorkflow.runChild!(context, task("part-1", 1));
        setTimeout(() => controller.abort(), 30);
        await expect(working).rejects.toThrow("The phase's time ran out");
        expect(Date.now() - started).toBeLessThan(2000);
        // And does not start at all on a phase that is already stopped.
        await expect(smokeWorkflow.runChild!(context, task("part-1", 1))).rejects.toThrow(
            "The phase's time ran out"
        );
    });

    it("writes up what was delivered and names what was not", async () => {
        const context = smokeContext({ children: 3, note: "partial" });
        const outcomes: ChildOutcomeView[] = [
            {
                id: "part-1",
                title: "Part 1",
                status: "succeeded",
                result: { part: "part-1" },
                error: null,
            },
            { id: "part-2", title: "Part 2", status: "failed", result: null, error: "boom" },
            { id: "part-3", title: "Part 3", status: "timed_out", result: null, error: "late" },
        ];
        expect(await smokeWorkflow.synthesize!(context, outcomes)).toEqual({
            ok: false,
            delegated: 3,
            delivered: ["part-1"],
            missing: [
                { id: "part-2", status: "failed" },
                { id: "part-3", status: "timed_out" },
            ],
            parts: [{ part: "part-1" }],
            scheduledFor: context.scheduledInstant.toISOString(),
            note: "partial",
        });
    });
});
