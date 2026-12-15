/**
 * The README's example, compiled and run: what a subapp writes to get a
 * scheduled agentic workflow, and what it gets back.
 *
 * Everything below the imports uses the package's public entry points only —
 * if this file stops compiling, the README is wrong.
 */
import { defineAgentTool } from "@launchstack/llm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
    clockSkill,
    createScheduler,
    createWorkflowRegistry,
    defineWorkflow,
    parseSkillMarkdown,
    SchedulerNotFoundError,
    type Scheduler,
} from "../src/index";
import { callsTool, recordingPublisher, scriptedModel, submits } from "../src/testing";

import { TEST_DATABASE_URL, createCompany, openTestContext, type TestContext } from "./helpers";

// ── What the subapp writes ───────────────────────────────────────────────────

const agendaSkillMarkdown = `---
name: Weekly agenda
description: How to draft the founders' weekly agenda from the week's evidence.
---
# Drafting the agenda

Read the week's evidence with \`read_evidence\` before proposing a topic.
Propose three to five topics. For each: the facts, why it matters now, and the
decision the founders have to make.
`;

const readEvidenceTool = defineAgentTool({
    name: "read_evidence",
    description: "Returns this week's evidence items for an area.",
    inputSchema: z.object({ area: z.string() }),
    run: input => ({ content: `[evidence for ${input.area}] churn rose from 2.1% to 3.4%` }),
});

const weeklyAgenda = defineWorkflow({
    subapp: "vantage",
    name: "weekly-agenda",
    version: "1",
    usageFeature: "vantage",
    inputSchema: z.object({ focus: z.string().optional() }).strict(),
    resultSchema: z.object({
        topics: z.array(z.object({ title: z.string(), decision: z.string() })).min(1),
    }),
    agent: {
        model: { route: "reasoning", maxTurns: 10, tokenBudget: 80_000 },
        prompts: {
            system: "You prepare the founders' weekly agenda from this week's evidence.",
            plan: "Split the work by area only when the areas are independent.",
            synthesize: "Three to five topics, each with the decision to make.",
        },
        skills: [
            clockSkill,
            parseSkillMarkdown(agendaSkillMarkdown, { tools: [readEvidenceTool] }),
        ],
    },
});

// ── The same thing, run ──────────────────────────────────────────────────────

describe.skipIf(!TEST_DATABASE_URL)("usage example (integration)", () => {
    let ctx: TestContext;
    let scheduler: Scheduler;
    const model = scriptedModel([
        // plan: look at the evidence, then split by area
        callsTool("read_evidence", { area: "retention" }),
        submits({
            decision: "delegate",
            tasks: [
                {
                    id: "retention",
                    title: "Retention",
                    instructions: "Explain the churn rise and what it would take to reverse it.",
                    skills: ["weekly-agenda"],
                },
                {
                    id: "pipeline",
                    title: "Pipeline",
                    instructions: "Summarise this week's pipeline changes.",
                },
            ],
        }),
        // the two children
        submits({ summary: "Churn rose to 3.4%, driven by the SMB tier after the price change." }),
        submits({ summary: "Two enterprise deals slipped into next month." }),
        // synthesis
        submits({
            topics: [
                {
                    title: "SMB churn after the price change",
                    decision: "Roll back or grandfather?",
                },
                { title: "Slipped enterprise deals", decision: "Who owns each close plan?" },
            ],
        }),
    ]);

    beforeAll(async () => {
        ctx = await openTestContext("usage-example", { now: "2026-11-23T12:00:00.000Z" });
        scheduler = createScheduler({
            db: ctx.handle.db,
            clock: ctx.clock,
            registry: createWorkflowRegistry([weeklyAgenda]),
            publisher: recordingPublisher(),
            models: model.models,
        });
    });
    afterAll(async () => {
        await ctx?.close();
    });

    it("a subapp schedules its workflow and reads the result", async () => {
        // Creating "the" job is idempotent: call it on every boot if you like.
        const { job, created } = await scheduler.jobs.ensure({
            companyId: ctx.companyId,
            subapp: "vantage",
            workflow: "weekly-agenda",
            jobKey: "weekly-agenda",
            name: "Weekly agenda",
            schedule: { kind: "cron", expression: "0 9 * * 4", timezone: "America/New_York" },
            input: { focus: "pricing" },
            createdBy: "user_test_founder",
            allowPartialResults: true,
        });
        expect(created).toBe(true);
        expect(
            (
                await scheduler.jobs.ensure({
                    companyId: ctx.companyId,
                    subapp: "vantage",
                    workflow: "weekly-agenda",
                    jobKey: "weekly-agenda",
                    name: "Weekly agenda",
                    schedule: {
                        kind: "cron",
                        expression: "0 9 * * 4",
                        timezone: "America/New_York",
                    },
                })
            ).job.id
        ).toBe(job.id);
        // Monday 23 Nov 2026, noon UTC: the next Thursday 09:00 in New York is the 26th, 14:00 UTC.
        expect(job.nextRunAt?.toISOString()).toBe("2026-11-26T14:00:00.000Z");

        // Thursday morning: the worker's tick turns the due slot into a run…
        ctx.clock.set("2026-11-26T14:00:03.000Z");
        for (let i = 0; i < 20; i++) {
            if ((await scheduler.tick()).due < scheduler.config.tickBatchSize) break;
        }
        const [queued] = await scheduler.runs.list({ companyId: ctx.companyId, jobId: job.id });
        expect(queued).toMatchObject({ status: "queued", trigger: "schedule" });
        // …and the job is already armed for the Thursday after.
        expect((await scheduler.jobs.get(ctx.companyId, job.id))!.nextRunAt?.toISOString()).toBe(
            "2026-12-03T14:00:00.000Z"
        );

        // The worker's Inngest functions then step through the run.
        const runId = queued!.id;
        const parent = "inngest-run-test-usage-parent";
        await scheduler.executor.claim({ runId, claimToken: parent });
        const planned = await scheduler.executor.plan({ runId, claimToken: parent });
        if (planned.state !== "delegated") throw new Error("expected the agent to delegate");
        for (const [index, child] of planned.children.entries()) {
            const worker = `inngest-run-test-usage-child-${index}`;
            await scheduler.executor.claimChild({ taskId: child.taskId, claimToken: worker });
            await scheduler.executor.executeChild({ taskId: child.taskId, claimToken: worker });
        }
        await scheduler.executor.finish({ runId, claimToken: parent });

        // What the subapp reads back.
        const run = await scheduler.runs.get(ctx.companyId, runId);
        expect(run).toMatchObject({
            status: "succeeded",
            definitionVersion: "1",
            result: {
                topics: [
                    {
                        title: "SMB churn after the price change",
                        decision: "Roll back or grandfather?",
                    },
                    { title: "Slipped enterprise deals", decision: "Who owns each close plan?" },
                ],
            },
        });
        expect(run!.children.map(child => [child.childKey, child.status])).toEqual([
            ["retention", "succeeded"],
            ["pipeline", "succeeded"],
        ]);
        // The skill's tool was really called, and the child got only the skill it asked for.
        const toolResult = model.calls[1]!.transcript.find(item => item.role === "tool");
        expect(toolResult?.role === "tool" && toolResult.content).toContain("churn rose");
        expect(model.calls[2]!.tools.map(tool => tool.name)).toEqual([
            "read_evidence",
            "submit_result",
        ]);
        expect(model.remaining()).toBe(0);
    });

    it("another workspace cannot reach the job or its runs", async () => {
        const other = await createCompany(ctx.handle, "usage-example-other");
        try {
            expect(await scheduler.jobs.getByKey(other, "vantage", "weekly-agenda")).toBeNull();
            expect(await scheduler.runs.list({ companyId: other })).toEqual([]);
            const [mine] = await scheduler.jobs.list({ companyId: ctx.companyId });
            await expect(scheduler.jobs.runNow(other, mine!.id)).rejects.toBeInstanceOf(
                SchedulerNotFoundError
            );
        } finally {
            await ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE id = ${other.toString()}`;
        }
    });
});
