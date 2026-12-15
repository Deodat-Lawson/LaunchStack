/**
 * A whole run, step by step, the way the Inngest functions drive it — on a
 * real Postgres, with a scripted model in place of a real one.
 *
 * Each test plays the part of the two functions: the parent calls `claim`,
 * `plan` and `finish`; a child calls `claimChild` and `executeChild`.
 */
import { ChatConfigurationError } from "@launchstack/llm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { briefWorkflow, smokeWorkflow } from "../src/builtin";
import type { SchedulerConfigOverrides } from "../src/config";
import { WorkflowError } from "../src/errors";
import { createScheduler, type Scheduler } from "../src/service";
import {
    callsTool,
    recordingPublisher,
    scriptedModel,
    submits,
    type ScriptedTurn,
} from "../src/testing";
import type { JsonObject, JsonValue } from "../src/types";
import { createWorkflowRegistry, defineWorkflow, type WorkflowDefinition } from "../src/workflow";

import { TEST_DATABASE_URL, openTestContext, type TestContext } from "./helpers";

/** An agentic workflow with nothing replaced by code. */
const agendaWorkflow = defineWorkflow({
    subapp: "vantage",
    name: "weekly-agenda",
    version: "7",
    usageFeature: "vantage",
    maxChildren: 4,
    inputSchema: z.object({ goal: z.string().min(1) }).strict(),
    agent: {
        model: { route: "reasoning", maxTurns: 3 },
        prompts: { system: "You prepare the weekly agenda." },
    },
});

const hugeResultWorkflow = defineWorkflow({
    subapp: "vantage",
    name: "huge",
    version: "1",
    plan: async () => ({ kind: "result", result: { blob: "x".repeat(600_000) } }),
    runChild: async () => null,
    synthesize: async () => null,
});

const brokenPlanWorkflow = defineWorkflow({
    subapp: "vantage",
    name: "broken-plan",
    version: "1",
    plan: async () => ({
        kind: "delegate",
        tasks: [
            { id: "dup", title: "One", instructions: "x" },
            { id: "dup", title: "Two", instructions: "y" },
        ],
    }),
    runChild: async () => null,
    synthesize: async () => null,
});

/** A child that works until its time is up, and a plan that gives it five seconds. */
const stallingWorkflow = defineWorkflow({
    subapp: "vantage",
    name: "stalling",
    version: "1",
    plan: async () => ({
        kind: "delegate",
        tasks: [
            { id: "stuck", title: "Stuck", instructions: "Never finishes.", timeoutSeconds: 5 },
        ],
    }),
    runChild: context =>
        new Promise<never>((_, reject) => {
            context.signal.addEventListener("abort", () => reject(new Error("socket hang up")), {
                once: true,
            });
        }),
    synthesize: async () => ({ ok: true }),
});

/** Rejects when the phase is told to stop; never settles on its own. */
const untilStopped = (signal: AbortSignal) =>
    new Promise<never>((_, reject) => {
        const stop = () => reject(new Error("stopped"));
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
    });

/** Phases that keep working until they are stopped: for cancelling under them. */
const patientWorkflow = defineWorkflow({
    subapp: "vantage",
    name: "patient",
    version: "1",
    async plan(context) {
        if (context.input.slowPlan === true) await untilStopped(context.signal);
        return {
            kind: "delegate",
            tasks: [
                {
                    id: "wait",
                    title: "Wait",
                    instructions: "Works until stopped.",
                    timeoutSeconds:
                        typeof context.input.childSeconds === "number"
                            ? context.input.childSeconds
                            : undefined,
                },
            ],
        };
    },
    runChild: context => untilStopped(context.signal),
    async synthesize(context) {
        if (context.input.slowFinish === true) await untilStopped(context.signal);
        return { ok: true };
    },
});

const flakyWorkflow = (state: { failures: number }): WorkflowDefinition =>
    defineWorkflow({
        subapp: "vantage",
        name: "flaky",
        version: "1",
        async plan() {
            if (state.failures > 0) {
                state.failures -= 1;
                throw new Error("upstream returned 503");
            }
            return { kind: "result", result: { ok: true } };
        },
        runChild: async () => null,
        synthesize: async () => null,
    });

describe.skipIf(!TEST_DATABASE_URL)("run executor (integration)", () => {
    let ctx: TestContext;
    let slot = Date.parse("2028-01-01T00:00:00.000Z");
    let tokens = 0;
    const token = () => `inngest-run-test-exec-${String(++tokens).padStart(4, "0")}`;
    const flaky = { failures: 0 };

    beforeAll(async () => {
        ctx = await openTestContext("executor");
    });
    afterAll(async () => {
        await ctx?.close();
    });

    function scheduler(
        turns: ScriptedTurn[] = [],
        extra: WorkflowDefinition[] = [],
        config: SchedulerConfigOverrides = {}
    ) {
        const model = scriptedModel(turns);
        const service = createScheduler({
            db: ctx.handle.db,
            clock: ctx.clock,
            registry: createWorkflowRegistry([
                smokeWorkflow,
                briefWorkflow,
                agendaWorkflow,
                hugeResultWorkflow,
                brokenPlanWorkflow,
                stallingWorkflow,
                patientWorkflow,
                flakyWorkflow(flaky),
                ...extra,
            ]),
            publisher: recordingPublisher(),
            models: model.models,
            config,
            onEvent: event => void ctx.events.push(event),
        });
        return { service, model };
    }

    /** A queued run of `workflow`, created through the public API and a real tick. */
    async function queued(
        service: Scheduler,
        options: {
            subapp?: string;
            workflow: string;
            input?: JsonObject;
            allowPartialResults?: boolean;
            runTimeoutSeconds?: number;
            childTimeoutSeconds?: number;
            createdBy?: string;
        }
    ): Promise<{ jobId: number; runId: number }> {
        slot += 86_400_000;
        ctx.clock.set(new Date(slot));
        const job = await service.jobs.create({
            companyId: ctx.companyId,
            subapp: options.subapp ?? "vantage",
            workflow: options.workflow,
            name: "Executor test",
            schedule: { kind: "once", at: new Date(slot) },
            input: options.input,
            allowPartialResults: options.allowPartialResults,
            runTimeoutSeconds: options.runTimeoutSeconds,
            childTimeoutSeconds: options.childTimeoutSeconds,
            createdBy: options.createdBy,
        });
        for (let i = 0; i < 20; i++) {
            const result = await service.tick();
            if (result.due < service.config.tickBatchSize) break;
        }
        const [run] = await service.runs.list({ companyId: ctx.companyId, jobId: job.id });
        return { jobId: job.id, runId: run!.id };
    }

    const run = (service: Scheduler, runId: number) => service.runs.get(ctx.companyId, runId);

    it("claims, loads the workflow's model, prompts and skills, and records a direct result", async () => {
        const { service, model } = scheduler([
            submits({
                decision: "result",
                result: { summary: "Nothing needs a decision this week." },
            }),
        ]);
        const { jobId, runId } = await queued(service, {
            workflow: "weekly-agenda",
            input: { goal: "Prepare Thursday" },
            createdBy: "user_test_founder",
        });
        const claimToken = token();

        const claim = await service.executor.claim({ runId, claimToken });
        expect(claim).toMatchObject({
            state: "claimed",
            runId,
            companyId: ctx.companyId.toString(),
            subapp: "vantage",
            workflow: "weekly-agenda",
            usageFeature: "vantage",
            createdBy: "user_test_founder",
        });
        expect((await run(service, runId))!.status).toBe("running");

        ctx.clock.advance(4000);
        const planned = await service.executor.plan({ runId, claimToken });
        expect(planned).toEqual({ state: "finished", runId, status: "succeeded" });

        const stored = (await run(service, runId))!;
        expect(stored).toMatchObject({
            status: "succeeded",
            result: { summary: "Nothing needs a decision this week." },
            definitionVersion: "7",
            modelId: "scripted-model",
            usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, modelCalls: 1 },
            missing: null,
            children: [],
        });
        // What was loaded is recorded on the run.
        expect(stored.definitionHash).toMatch(/^[0-9a-f]{64}$/);
        // The model saw the workflow's prompt and the job's input.
        expect(model.calls).toHaveLength(1);
        expect(model.calls[0]!.system).toContain("You prepare the weekly agenda.");
        const user = model.calls[0]!.transcript[0]!;
        expect(user.role === "user" && user.text).toContain("Prepare Thursday");
        // A one-time job is complete once its run has a terminal outcome.
        expect((await service.jobs.get(ctx.companyId, jobId))!.status).toBe("completed");
        expect(await service.executor.scopeOfRun(runId)).toMatchObject({
            companyId: ctx.companyId,
            usageFeature: "vantage",
            createdBy: "user_test_founder",
        });
    });

    it("delegates: saves the plan, runs each child as its own agent, then writes the result from the stored outcomes", async () => {
        const { service, model } = scheduler([
            // plan
            submits({
                decision: "delegate",
                tasks: [
                    {
                        id: "pricing",
                        title: "Pricing",
                        instructions: "Review this week's pricing changes.",
                    },
                    {
                        id: "pipeline",
                        title: "Pipeline",
                        instructions: "Review this week's pipeline.",
                    },
                ],
            }),
            // the two children, in the order they execute below
            submits({ summary: "Pricing rose 4% on the SMB tier." }),
            submits({ summary: "Two enterprise deals slipped to next month." }),
            // synthesis
            submits({ summary: "Topics: SMB pricing; slipped enterprise deals." }),
        ]);
        const { runId } = await queued(service, {
            workflow: "weekly-agenda",
            input: { goal: "Prepare Thursday" },
        });
        const parent = token();
        await service.executor.claim({ runId, claimToken: parent });

        const planned = await service.executor.plan({ runId, claimToken: parent });
        expect(planned.state).toBe("delegated");
        if (planned.state !== "delegated") return;
        expect(planned.children.map(child => child.childKey)).toEqual(["pricing", "pipeline"]);
        // The parent waits for its children until the run's deadline, half an hour away.
        expect(planned.children.map(child => child.waitMs)).toEqual([1_800_000, 1_800_000]);
        const waiting = (await run(service, runId))!;
        expect(waiting.status).toBe("waiting_for_children");
        expect(waiting.children.map(child => [child.childKey, child.status])).toEqual([
            ["pricing", "pending"],
            ["pipeline", "pending"],
        ]);

        for (const child of planned.children) {
            const worker = token();
            const claim = await service.executor.claimChild({
                taskId: child.taskId,
                claimToken: worker,
            });
            expect(claim).toMatchObject({
                state: "claimed",
                childKey: child.childKey,
                usageFeature: "vantage",
            });
            const outcome = await service.executor.executeChild({
                taskId: child.taskId,
                claimToken: worker,
            });
            expect(outcome).toEqual({
                taskId: child.taskId,
                childKey: child.childKey,
                status: "succeeded",
                late: false,
            });
        }

        const finished = await service.executor.finish({ runId, claimToken: parent });
        expect(finished).toEqual({ state: "finished", runId, status: "succeeded" });

        const stored = (await run(service, runId))!;
        expect(stored).toMatchObject({
            status: "succeeded",
            result: { summary: "Topics: SMB pricing; slipped enterprise deals." },
            missing: null,
            // The parent's own two phases; each child keeps its own usage.
            usage: { modelCalls: 2, totalTokens: 240 },
        });
        expect(stored.children.map(child => [child.childKey, child.status, child.result])).toEqual([
            ["pricing", "succeeded", { summary: "Pricing rose 4% on the SMB tier." }],
            ["pipeline", "succeeded", { summary: "Two enterprise deals slipped to next month." }],
        ]);
        expect(stored.children.every(child => child.usage?.modelCalls === 1)).toBe(true);

        // Each child saw only its own task; the last phase saw the stored outcomes.
        const [, firstChild, , synthesis] = model.calls;
        const childText = firstChild!.transcript[0]!;
        expect(childText.role === "user" && childText.text).toContain("# Your task: Pricing");
        expect(childText.role === "user" && childText.text).not.toContain(
            "Review this week's pipeline"
        );
        const synthesisText = synthesis!.transcript[0]!;
        expect(synthesisText.role === "user" && synthesisText.text).toContain(
            "Two enterprise deals slipped to next month."
        );
        expect(synthesisText.role === "user" && synthesisText.text).toContain(
            "Every delegated task delivered."
        );
    });

    it("replays every step without redoing its work", async () => {
        const { service, model } = scheduler([
            submits({
                decision: "delegate",
                tasks: [{ id: "only", title: "Only", instructions: "Do the one thing." }],
            }),
            submits({ summary: "Did the one thing." }),
            submits({ summary: "Final." }),
        ]);
        const { runId } = await queued(service, {
            workflow: "weekly-agenda",
            input: { goal: "g" },
        });
        const parent = token();

        // Inngest re-executes a step whose result it did not record. Every
        // step below is called twice; the model is only ever called once per phase.
        const claimA = await service.executor.claim({ runId, claimToken: parent });
        const claimB = await service.executor.claim({ runId, claimToken: parent });
        expect(claimB).toEqual(claimA);

        const planA = await service.executor.plan({ runId, claimToken: parent });
        const planB = await service.executor.plan({ runId, claimToken: parent });
        expect(planA.state).toBe("delegated");
        expect(planB).toEqual(planA);
        expect(model.calls).toHaveLength(1);
        if (planA.state !== "delegated") return;

        const taskId = planA.children[0]!.taskId;
        const worker = token();
        await service.executor.claimChild({ taskId, claimToken: worker });
        expect(await service.executor.claimChild({ taskId, claimToken: worker })).toMatchObject({
            state: "claimed",
        });
        const childA = await service.executor.executeChild({ taskId, claimToken: worker });
        const childB = await service.executor.executeChild({ taskId, claimToken: worker });
        expect(childB).toEqual(childA);
        expect(model.calls).toHaveLength(2);

        const finishA = await service.executor.finish({ runId, claimToken: parent });
        const finishB = await service.executor.finish({ runId, claimToken: parent });
        expect(finishA).toEqual({ state: "finished", runId, status: "succeeded" });
        expect(finishB).toEqual(finishA);
        expect(model.calls).toHaveLength(3);
        expect(model.remaining()).toBe(0);
    });

    it("stops a duplicate delivery at the claim: one run, executed once", async () => {
        const { service, model } = scheduler([
            submits({ decision: "result", result: { summary: "Once." } }),
        ]);
        const { runId } = await queued(service, {
            workflow: "weekly-agenda",
            input: { goal: "g" },
        });
        const first = token();
        const duplicate = token();
        expect((await service.executor.claim({ runId, claimToken: first })).state).toBe("claimed");
        expect(await service.executor.claim({ runId, claimToken: duplicate })).toEqual({
            state: "skipped",
            runId,
            reason: "already_claimed",
        });
        // Even if the duplicate carried on, it could neither plan nor finish.
        expect(await service.executor.plan({ runId, claimToken: duplicate })).toEqual({
            state: "stopped",
            runId,
            reason: "lost_claim",
        });
        expect(await service.executor.finish({ runId, claimToken: duplicate })).toEqual({
            state: "stopped",
            runId,
            reason: "lost_claim",
        });
        expect(model.calls).toHaveLength(0);
        await service.executor.plan({ runId, claimToken: first });
        expect(model.calls).toHaveLength(1);
        expect((await run(service, runId))!.status).toBe("succeeded");
    });

    describe("children that do not deliver", () => {
        async function delegatedSmoke(
            service: Scheduler,
            options: { allowPartialResults: boolean; failChildren?: string[] }
        ) {
            const { jobId, runId } = await queued(service, {
                subapp: "scheduler",
                workflow: "smoke",
                input: { children: 3, failChildren: options.failChildren ?? [] },
                allowPartialResults: options.allowPartialResults,
                childTimeoutSeconds: 60,
            });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            const planned = await service.executor.plan({ runId, claimToken: parent });
            if (planned.state !== "delegated")
                throw new Error(`expected a plan, got ${planned.state}`);
            return { jobId, runId, parent, children: planned.children };
        }

        async function executeAll(service: Scheduler, children: { taskId: number }[]) {
            const statuses: string[] = [];
            for (const child of children) {
                const worker = token();
                await service.executor.claimChild({ taskId: child.taskId, claimToken: worker });
                statuses.push(
                    (
                        await service.executor.executeChild({
                            taskId: child.taskId,
                            claimToken: worker,
                        })
                    ).status
                );
            }
            return statuses;
        }

        it("a job that allows partial results finishes and names what is missing", async () => {
            const { service } = scheduler();
            const { runId, parent, children } = await delegatedSmoke(service, {
                allowPartialResults: true,
                failChildren: ["part-2"],
            });
            expect(await executeAll(service, children)).toEqual([
                "succeeded",
                "failed",
                "succeeded",
            ]);

            const finished = await service.executor.finish({ runId, claimToken: parent });
            expect(finished).toEqual({ state: "finished", runId, status: "partial" });
            const stored = (await run(service, runId))!;
            expect(stored.status).toBe("partial");
            // The child's failure is recorded on the child…
            expect(stored.children[1]).toMatchObject({
                childKey: "part-2",
                status: "failed",
                errorCode: "smoke_child_failed",
                errorMessage: "part-2 was asked to fail",
            });
            // …and the parent names it as missing.
            expect(stored.missing).toEqual([
                {
                    childKey: "part-2",
                    title: "Part 2 of 3",
                    status: "failed",
                    reason: "part-2 was asked to fail",
                },
            ]);
            expect(stored.result).toMatchObject({
                ok: false,
                delivered: ["part-1", "part-3"],
                missing: [{ id: "part-2", status: "failed" }],
            });
        });

        it("a job that does not allow partial results fails, and still records what was missing", async () => {
            const { service } = scheduler();
            const { jobId, runId, parent, children } = await delegatedSmoke(service, {
                allowPartialResults: false,
                failChildren: ["part-1"],
            });
            await executeAll(service, children);
            const finished = await service.executor.finish({ runId, claimToken: parent });
            expect(finished).toEqual({ state: "finished", runId, status: "failed" });
            const stored = (await run(service, runId))!;
            expect(stored).toMatchObject({
                status: "failed",
                errorCode: "children_failed",
                result: null,
            });
            expect(stored.errorMessage).toContain("1 of 3 child tasks did not deliver");
            expect(stored.missing?.map(item => item.childKey)).toEqual(["part-1"]);
            expect((await service.jobs.get(ctx.companyId, jobId))!.status).toBe("completed");
        });

        it("a child still working when the parent stops waiting is recorded as timed out, then updates its own history", async () => {
            const { service } = scheduler();
            const { runId, parent, children } = await delegatedSmoke(service, {
                allowPartialResults: true,
            });
            const [one, two, three] = children;
            // One finishes in time; two has started but not finished; three never started.
            const slowWorker = token();
            await executeAll(service, [one!]);
            await service.executor.claimChild({ taskId: two!.taskId, claimToken: slowWorker });

            ctx.clock.advance(61_000);
            const finished = await service.executor.finish({ runId, claimToken: parent });
            expect(finished).toEqual({ state: "finished", runId, status: "partial" });
            const atFinish = (await run(service, runId))!;
            expect(atFinish.children.map(child => [child.childKey, child.status])).toEqual([
                ["part-1", "succeeded"],
                ["part-2", "timed_out"],
                ["part-3", "timed_out"],
            ]);
            expect(atFinish.missing?.map(item => [item.childKey, item.status])).toEqual([
                ["part-2", "timed_out"],
                ["part-3", "timed_out"],
            ]);

            // The slow child finishes after the parent has already recorded its result.
            ctx.clock.advance(30_000);
            const late = await service.executor.executeChild({
                taskId: two!.taskId,
                claimToken: slowWorker,
            });
            expect(late).toEqual({
                taskId: two!.taskId,
                childKey: "part-2",
                status: "succeeded",
                late: true,
            });
            const after = (await run(service, runId))!;
            const lateChild = after.children[1]!;
            expect(lateChild).toMatchObject({ status: "succeeded", late: true });
            expect(lateChild.timedOutAt).not.toBeNull();
            expect(lateChild.finishedAt!.getTime()).toBeGreaterThan(after.finishedAt!.getTime());
            // The parent's record of what was missing stands.
            expect(after.status).toBe("partial");
            expect(after.missing?.map(item => item.childKey)).toEqual(["part-2", "part-3"]);

            // The child that never started is not started now.
            expect(
                await service.executor.claimChild({ taskId: three!.taskId, claimToken: token() })
            ).toMatchObject({ state: "skipped", reason: "abandoned", status: "timed_out" });
        });

        it("a child that runs out of its own time says so itself, once", async () => {
            const { service } = scheduler();
            const { runId } = await queued(service, { workflow: "stalling" });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            const planned = await service.executor.plan({ runId, claimToken: parent });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            // Five seconds for the child. The parent waits until the run's deadline.
            expect(planned.children[0]!.waitMs).toBe(1_800_000);

            const worker = token();
            const taskId = planned.children[0]!.taskId;
            await service.executor.claimChild({ taskId, claimToken: worker });
            // 4.5 of its 5 seconds are gone; the rest passes for real.
            ctx.clock.advance(4500);
            const outcome = await service.executor.executeChild({ taskId, claimToken: worker });
            expect(outcome).toEqual({
                taskId,
                childKey: "stuck",
                status: "timed_out",
                late: false,
            });

            const child = (await run(service, runId))!.children[0]!;
            expect(child).toMatchObject({
                status: "timed_out",
                errorCode: "timeout",
                errorMessage: "The child did not finish within its 5 seconds",
                late: false,
            });
            // Its own verdict: finished, and not because the parent gave up on it.
            expect(child.finishedAt).not.toBeNull();
            expect(child.timedOutAt).toBeNull();

            // A replayed step does not run the child again.
            const started = Date.now();
            expect(await service.executor.executeChild({ taskId, claimToken: worker })).toEqual(
                outcome
            );
            expect(Date.now() - started).toBeLessThan(500);

            // The parent then fails, naming the child (this job does not allow partial results).
            expect(await service.executor.finish({ runId, claimToken: parent })).toEqual({
                state: "finished",
                runId,
                status: "failed",
            });
            expect((await run(service, runId))!.missing).toEqual([
                {
                    childKey: "stuck",
                    title: "Stuck",
                    status: "timed_out",
                    reason: "The child did not finish within its 5 seconds",
                },
            ]);
        });

        it("tells the last agent phase what is missing", async () => {
            const { service, model } = scheduler([
                submits({
                    decision: "delegate",
                    tasks: [
                        { id: "a", title: "Alpha", instructions: "Do alpha." },
                        { id: "b", title: "Beta", instructions: "Do beta." },
                    ],
                }),
                submits({ summary: "Alpha is done." }),
                submits({ summary: "Agenda from alpha only; beta is missing." }),
            ]);
            const { runId } = await queued(service, {
                workflow: "weekly-agenda",
                input: { goal: "g" },
                allowPartialResults: true,
                childTimeoutSeconds: 30,
            });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            const planned = await service.executor.plan({ runId, claimToken: parent });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const worker = token();
            await service.executor.claimChild({
                taskId: planned.children[0]!.taskId,
                claimToken: worker,
            });
            await service.executor.executeChild({
                taskId: planned.children[0]!.taskId,
                claimToken: worker,
            });
            ctx.clock.advance(31_000);

            expect(await service.executor.finish({ runId, claimToken: parent })).toEqual({
                state: "finished",
                runId,
                status: "partial",
            });
            const synthesis = model.calls[2]!.transcript[0]!;
            const text = synthesis.role === "user" ? synthesis.text : "";
            // Named by id only; why it is missing is inside its own block.
            expect(text).toContain("These tasks did not deliver: b.");
            expect(text).toContain('<task id="b" status="timed_out">');
            expect((await run(service, runId))!.result).toEqual({
                summary: "Agenda from alpha only; beta is missing.",
            });
        });
    });

    describe("a run that is cancelled while a phase is under way", () => {
        // Phases look for a cancellation every 25 ms here (5 s in a deployment).
        const quick = { cancelCheckMs: 25 };
        const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

        it("stops a child that is still working, and keeps nothing of it", async () => {
            const { service } = scheduler([], [], quick);
            const { runId } = await queued(service, { workflow: "patient" });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            const planned = await service.executor.plan({ runId, claimToken: parent });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const taskId = planned.children[0]!.taskId;
            const worker = token();
            await service.executor.claimChild({ taskId, claimToken: worker });

            let settled = false;
            const working = service.executor
                .executeChild({ taskId, claimToken: worker })
                .finally(() => (settled = true));
            // Left alone it keeps working: its own limit is ten minutes away.
            await pause(150);
            expect(settled).toBe(false);

            await service.runs.cancel(ctx.companyId, runId, "no longer needed");
            expect(await working).toEqual({
                taskId,
                childKey: "wait",
                status: "cancelled",
                late: false,
            });

            const after = (await run(service, runId))!;
            expect(after.status).toBe("cancelled");
            expect(after.children[0]).toMatchObject({
                status: "cancelled",
                errorCode: "run_cancelled",
                result: null,
                late: false,
            });
            // The parent's last step, arriving afterwards, finds the run ended.
            expect(await service.executor.finish({ runId, claimToken: parent })).toEqual({
                state: "finished",
                runId,
                status: "cancelled",
            });
        });

        it("stops a plan that is still being made", async () => {
            const { service } = scheduler([], [], quick);
            const { runId } = await queued(service, {
                workflow: "patient",
                input: { slowPlan: true },
            });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            const planning = service.executor.plan({ runId, claimToken: parent });
            await pause(100);
            await service.runs.cancel(ctx.companyId, runId, "no longer needed");

            expect(await planning).toEqual({ state: "finished", runId, status: "cancelled" });
            const after = (await run(service, runId))!;
            expect(after.status).toBe("cancelled");
            expect(after.children).toHaveLength(0);
            expect(after.result).toBeNull();
        });

        it("stops the last phase", async () => {
            const { service } = scheduler([], [], quick);
            const { runId } = await queued(service, {
                workflow: "patient",
                input: { slowFinish: true },
                allowPartialResults: true,
            });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            await service.executor.plan({ runId, claimToken: parent });
            // The child never started; the parent writes up what it has.
            const finishing = service.executor.finish({ runId, claimToken: parent });
            await pause(100);
            await service.runs.cancel(ctx.companyId, runId, "no longer needed");

            expect(await finishing).toEqual({ state: "finished", runId, status: "cancelled" });
            expect((await run(service, runId))!).toMatchObject({
                status: "cancelled",
                result: null,
            });
        });

        it("does not stop a child whose parent only stopped waiting for it", async () => {
            const { service } = scheduler([], [], quick);
            const { runId } = await queued(service, {
                workflow: "patient",
                input: { childSeconds: 5 },
                allowPartialResults: true,
            });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            const planned = await service.executor.plan({ runId, claimToken: parent });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const taskId = planned.children[0]!.taskId;
            const worker = token();
            await service.executor.claimChild({ taskId, claimToken: worker });
            // 3.8 of its 5 seconds are gone; the rest passes for real.
            ctx.clock.advance(3800);
            const started = Date.now();
            const working = service.executor.executeChild({ taskId, claimToken: worker });

            // The parent gives up on it and finishes without it.
            expect(await service.executor.finish({ runId, claimToken: parent })).toEqual({
                state: "finished",
                runId,
                status: "partial",
            });
            // The child is not called off: it works on to its own limit, a
            // good second (and some forty looks) later, and records that.
            const outcome = await working;
            expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
            expect(outcome).toEqual({ taskId, childKey: "wait", status: "timed_out", late: true });
            expect((await run(service, runId))!.children[0]).toMatchObject({
                status: "timed_out",
                errorMessage: "The child did not finish within its 5 seconds",
                late: true,
            });
        });
    });

    describe("faults", () => {
        it("fails at once for a workflow this worker does not have", async () => {
            const { service } = scheduler();
            const { runId } = await queued(service, {
                workflow: "weekly-agenda",
                input: { goal: "g" },
            });
            // A worker built from an older release: the workflow is not in its registry.
            const older = createScheduler({
                db: ctx.handle.db,
                clock: ctx.clock,
                registry: createWorkflowRegistry([smokeWorkflow]),
                publisher: recordingPublisher(),
            });
            const claimToken = token();
            await older.executor.claim({ runId, claimToken });
            expect(await older.executor.plan({ runId, claimToken })).toEqual({
                state: "finished",
                runId,
                status: "failed",
            });
            expect((await run(service, runId))!).toMatchObject({
                status: "failed",
                errorCode: "workflow_not_registered",
            });
        });

        it("fails at once for input the workflow does not accept", async () => {
            const { service, model } = scheduler();
            const { runId } = await queued(service, {
                workflow: "weekly-agenda",
                input: { goal: "", extra: true },
            });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            await service.executor.plan({ runId, claimToken });
            const stored = (await run(service, runId))!;
            expect(stored).toMatchObject({ status: "failed", errorCode: "invalid_input" });
            expect(stored.errorMessage).toContain("goal");
            expect(model.calls).toHaveLength(0);
        });

        it("fails when the agent never hands in something valid within its turn cap", async () => {
            const bad = submits({ decision: "delegate", tasks: [] });
            const { service } = scheduler([bad, bad, bad]);
            const { runId } = await queued(service, {
                workflow: "weekly-agenda",
                input: { goal: "g" },
            });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            expect(await service.executor.plan({ runId, claimToken })).toMatchObject({
                state: "finished",
                status: "failed",
            });
            expect((await run(service, runId))!).toMatchObject({
                status: "failed",
                errorCode: "agent_step_limit",
            });
        });

        it("fails with the reason when the workspace has no usable model", async () => {
            const { service } = scheduler();
            const noModel = createScheduler({
                db: ctx.handle.db,
                clock: ctx.clock,
                registry: service.registry,
                publisher: recordingPublisher(),
                models: () => {
                    throw new ChatConfigurationError(
                        "This person has used their AI allowance for this workspace this month."
                    );
                },
            });
            const { runId } = await queued(service, {
                workflow: "weekly-agenda",
                input: { goal: "g" },
            });
            const claimToken = token();
            await noModel.executor.claim({ runId, claimToken });
            await noModel.executor.plan({ runId, claimToken });
            expect((await run(service, runId))!).toMatchObject({
                status: "failed",
                errorCode: "model_unavailable",
                errorMessage:
                    "This person has used their AI allowance for this workspace this month.",
            });
        });

        it("refuses a code-only workflow that declares model spend at its plan, before its code runs", async () => {
            const planned: string[] = [];
            const spending = defineWorkflow({
                subapp: "vantage",
                name: "spending-code",
                version: "1",
                spendsModel: true,
                plan: async () => {
                    planned.push("plan");
                    return { kind: "result", result: { ok: true } };
                },
                runChild: async () => null,
                synthesize: async () => null,
            });
            const { service } = scheduler([], [spending]);
            const noModel = createScheduler({
                db: ctx.handle.db,
                clock: ctx.clock,
                registry: service.registry,
                publisher: recordingPublisher(),
                models: () => {
                    throw new ChatConfigurationError(
                        "This person has used their AI allowance for this workspace this month."
                    );
                },
            });
            const { runId } = await queued(service, { workflow: "spending-code" });
            const claimToken = token();
            await noModel.executor.claim({ runId, claimToken });
            await noModel.executor.plan({ runId, claimToken });
            expect(planned).toEqual([]);
            expect((await run(service, runId))!).toMatchObject({
                status: "failed",
                errorCode: "model_unavailable",
            });
        });

        it("asks a code-only workflow that declares no model spend for no model", async () => {
            const quiet = defineWorkflow({
                subapp: "vantage",
                name: "quiet-code",
                version: "1",
                plan: async () => ({ kind: "result", result: { ok: true } }),
                runChild: async () => null,
                synthesize: async () => null,
            });
            const { service } = scheduler([], [quiet]);
            const noModel = createScheduler({
                db: ctx.handle.db,
                clock: ctx.clock,
                registry: service.registry,
                publisher: recordingPublisher(),
                models: () => {
                    throw new ChatConfigurationError("no model here");
                },
            });
            const { runId } = await queued(service, { workflow: "quiet-code" });
            const claimToken = token();
            await noModel.executor.claim({ runId, claimToken });
            expect(await noModel.executor.plan({ runId, claimToken })).toEqual({
                state: "finished",
                runId,
                status: "succeeded",
            });
        });

        it("ends a run claimed after its workflow's queued expiry as never started", async () => {
            const prompt = defineWorkflow({
                subapp: "vantage",
                name: "prompt-code",
                version: "1",
                queuedExpiryMs: 5 * 60_000,
                plan: async () => ({ kind: "result", result: { ok: true } }),
                runChild: async () => null,
                synthesize: async () => null,
            });
            const { service } = scheduler([], [prompt]);
            const { runId } = await queued(service, { workflow: "prompt-code" });
            ctx.clock.advance(6 * 60_000);
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            expect(await service.executor.plan({ runId, claimToken })).toEqual({
                state: "finished",
                runId,
                status: "failed",
            });
            expect((await run(service, runId))!).toMatchObject({ errorCode: "never_started" });
        });

        it("throws a fault that may pass, so the step is retried; the run stays claimed", async () => {
            const { service } = scheduler();
            flaky.failures = 2;
            const { runId } = await queued(service, { workflow: "flaky" });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            await expect(service.executor.plan({ runId, claimToken })).rejects.toThrow(
                "upstream returned 503"
            );
            await expect(service.executor.plan({ runId, claimToken })).rejects.toThrow(
                "upstream returned 503"
            );
            expect((await run(service, runId))!.status).toBe("running");
            // The third attempt goes through.
            expect(await service.executor.plan({ runId, claimToken })).toEqual({
                state: "finished",
                runId,
                status: "succeeded",
            });
        });

        it("records the failure when the function gives up, but only for the run it claimed", async () => {
            const { service } = scheduler();
            flaky.failures = 99;
            const { runId } = await queued(service, { workflow: "flaky" });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            await expect(service.executor.plan({ runId, claimToken })).rejects.toThrow();

            // Some other function run's failure handler: not the claimant, so nothing happens.
            await service.executor.failRun({ runId, claimToken: token(), error: "not mine" });
            expect((await run(service, runId))!.status).toBe("running");

            await service.executor.failRun({ runId, claimToken, error: "upstream returned 503" });
            expect((await run(service, runId))!).toMatchObject({
                status: "failed",
                errorCode: "run_failed",
                errorMessage: "upstream returned 503",
            });
            flaky.failures = 0;
        });

        it("times a run out when its deadline passed before it could plan", async () => {
            const { service, model } = scheduler();
            const { runId } = await queued(service, {
                workflow: "weekly-agenda",
                input: { goal: "g" },
                runTimeoutSeconds: 30,
            });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            ctx.clock.advance(31_000);
            expect(await service.executor.plan({ runId, claimToken })).toEqual({
                state: "finished",
                runId,
                status: "timed_out",
            });
            expect((await run(service, runId))!.errorCode).toBe("deadline_exceeded");
            expect(model.calls).toHaveLength(0);
        });

        it("waits until the run's deadline, not for a child's own limit: a child may start late", async () => {
            const { service } = scheduler();
            const { runId } = await queued(service, {
                subapp: "scheduler",
                workflow: "smoke",
                input: { children: 2 },
                runTimeoutSeconds: 900,
                childTimeoutSeconds: 60,
            });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            const planned = await service.executor.plan({ runId, claimToken: parent });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            // 15 minutes for the run, one for each child: the parent waits the 15.
            expect(planned.children.map(child => child.waitMs)).toEqual([900_000, 900_000]);

            // The second child sits in the queue for five minutes, far longer
            // than its own minute, and then starts. Its minute begins now.
            ctx.clock.advance(300_000);
            const worker = token();
            const late = planned.children[1]!.taskId;
            expect(
                await service.executor.claimChild({ taskId: late, claimToken: worker })
            ).toMatchObject({ state: "claimed" });
            expect(
                await service.executor.executeChild({ taskId: late, claimToken: worker })
            ).toEqual({ taskId: late, childKey: "part-2", status: "succeeded", late: false });
            const child = (await run(service, runId))!.children[1]!;
            expect(child.startedAt!.getTime() - child.createdAt.getTime()).toBe(300_000);
            expect(child).toMatchObject({ status: "succeeded", late: false, timedOutAt: null });
        });

        it("never waits for a child past the parent's deadline", async () => {
            const { service } = scheduler();
            const { runId } = await queued(service, {
                subapp: "scheduler",
                workflow: "smoke",
                input: { children: 2 },
                runTimeoutSeconds: 120,
                childTimeoutSeconds: 600,
            });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            ctx.clock.advance(20_000);
            const planned = await service.executor.plan({ runId, claimToken });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            // 120 s deadline, 20 s used: 100 s left, not the child's 600 s.
            expect(planned.children.map(child => child.waitMs)).toEqual([100_000, 100_000]);
        });

        it("waits in whole seconds, rounded up, and never for less than one", async () => {
            const { service } = scheduler();
            const wait = async (usedMs: number) => {
                const { runId } = await queued(service, {
                    subapp: "scheduler",
                    workflow: "smoke",
                    input: { children: 1 },
                    runTimeoutSeconds: 120,
                    childTimeoutSeconds: 600,
                });
                const claimToken = token();
                await service.executor.claim({ runId, claimToken });
                ctx.clock.advance(usedMs);
                const planned = await service.executor.plan({ runId, claimToken });
                if (planned.state !== "delegated") throw new Error("expected a plan");
                return planned.children[0]!.waitMs;
            };
            // 99.75 s are left. Inngest would wait 99 s of that; 100 s is asked for.
            expect(await wait(20_250)).toBe(100_000);
            // 0.4 s left: Inngest reads a wait under a second as no wait at all.
            expect(await wait(119_600)).toBe(1000);
        });

        it("refuses a result that is too large to store", async () => {
            const { service } = scheduler();
            const { runId } = await queued(service, { workflow: "huge" });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            await service.executor.plan({ runId, claimToken });
            expect((await run(service, runId))!).toMatchObject({
                status: "failed",
                errorCode: "result_too_large",
                result: null,
            });
        });

        it("refuses a plan with more tasks than a run may have, whoever wrote the plan", async () => {
            // Thirteen tasks from a workflow's own code; the limit is twelve.
            const greedy = defineWorkflow({
                subapp: "vantage",
                name: "greedy",
                version: "1",
                plan: async () => ({
                    kind: "delegate",
                    tasks: Array.from({ length: 13 }, (_, index) => ({
                        id: `task-${index + 1}`,
                        title: `Task ${index + 1}`,
                        instructions: "Do one thing.",
                    })),
                }),
                runChild: async () => null,
                synthesize: async () => null,
            });
            const { service } = scheduler([], [greedy]);
            const { runId } = await queued(service, { workflow: "greedy" });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            expect(await service.executor.plan({ runId, claimToken })).toEqual({
                state: "finished",
                runId,
                status: "failed",
            });
            const stored = (await run(service, runId))!;
            expect(stored).toMatchObject({
                status: "failed",
                errorCode: "invalid_plan",
                errorMessage: "The plan has 13 tasks; at most 12 are allowed",
            });
            expect(stored.children).toEqual([]);
        });

        it("refuses a plan with repeated child ids, and saves none of it", async () => {
            const { service } = scheduler();
            const { runId } = await queued(service, { workflow: "broken-plan" });
            const claimToken = token();
            await service.executor.claim({ runId, claimToken });
            await service.executor.plan({ runId, claimToken });
            const stored = (await run(service, runId))!;
            expect(stored).toMatchObject({ status: "failed", errorCode: "invalid_plan" });
            expect(stored.children).toEqual([]);
        });

        it("records a child's failure when its function gives up", async () => {
            const { service } = scheduler();
            const { runId } = await queued(service, {
                subapp: "scheduler",
                workflow: "smoke",
                input: { children: 1 },
            });
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            const planned = await service.executor.plan({ runId, claimToken: parent });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const worker = token();
            await service.executor.claimChild({
                taskId: planned.children[0]!.taskId,
                claimToken: worker,
            });
            await service.executor.failChild({
                taskId: planned.children[0]!.taskId,
                claimToken: worker,
                error: "worker ran out of memory",
            });
            expect((await run(service, runId))!.children[0]).toMatchObject({
                status: "failed",
                errorCode: "child_failed",
                errorMessage: "worker ran out of memory",
            });
        });
    });

    it("runs the built-in brief workflow: a tool call, a plan, children, a result in its schema", async () => {
        const brief = {
            title: "Pricing options",
            summary: "Raise SMB by 5%; hold enterprise.",
            keyPoints: ["SMB churn is price-insensitive", "Enterprise renewals cluster in Q1"],
            openQuestions: ["How will the top three competitors respond?"],
        };
        const { service, model } = scheduler([
            callsTool("current_time", {}),
            submits({
                decision: "delegate",
                tasks: [
                    {
                        id: "smb",
                        title: "SMB pricing",
                        instructions: "Assess a 5% SMB increase.",
                        skills: ["clock"],
                    },
                    {
                        id: "enterprise",
                        title: "Enterprise pricing",
                        instructions: "Assess holding enterprise.",
                    },
                ],
            }),
            submits({ summary: "SMB can take 5%." }),
            submits({ summary: "Hold enterprise until Q1." }),
            // A result in the wrong shape is sent back, then corrected.
            submits({ summary: "missing the other fields" }),
            submits(brief),
        ]);
        const { runId } = await queued(service, {
            subapp: "scheduler",
            workflow: "brief",
            input: { goal: "Should we change pricing?", audience: "founders" },
        });
        const parent = token();
        const claim = await service.executor.claim({ runId, claimToken: parent });
        expect(claim).toMatchObject({ state: "claimed", usageFeature: "scheduledJobs" });
        const planned = await service.executor.plan({ runId, claimToken: parent });
        if (planned.state !== "delegated") throw new Error("expected a plan");
        // The clock tool answered from the run's own clock.
        const toolResult = model.calls[1]!.transcript.find(item => item.role === "tool");
        expect(toolResult?.role === "tool" && toolResult.content).toContain(
            ctx.clock.now().toISOString()
        );
        for (const child of planned.children) {
            const worker = token();
            await service.executor.claimChild({ taskId: child.taskId, claimToken: worker });
            await service.executor.executeChild({ taskId: child.taskId, claimToken: worker });
        }
        expect(await service.executor.finish({ runId, claimToken: parent })).toEqual({
            state: "finished",
            runId,
            status: "succeeded",
        });
        const stored = (await run(service, runId))!;
        expect(stored.result).toEqual(brief as unknown as JsonValue);
        expect(stored.children.map(child => child.skills)).toEqual([["clock"], null]);
        expect(model.remaining()).toBe(0);
    });

    it("a workflow can end a phase with its own error", async () => {
        const refusing = defineWorkflow({
            subapp: "vantage",
            name: "refusing",
            version: "1",
            plan: async () => {
                throw new WorkflowError("no_evidence", "There is no evidence for this week yet");
            },
            runChild: async () => null,
            synthesize: async () => null,
        });
        const { service } = scheduler([], [refusing]);
        const { runId } = await queued(service, { workflow: "refusing" });
        const claimToken = token();
        await service.executor.claim({ runId, claimToken });
        await service.executor.plan({ runId, claimToken });
        expect((await run(service, runId))!).toMatchObject({
            status: "failed",
            errorCode: "no_evidence",
            errorMessage: "There is no evidence for this week yet",
        });
    });
});
