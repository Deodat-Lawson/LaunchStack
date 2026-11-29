/**
 * Scheduler runs on the worker (ADR-017).
 *
 * `scheduler-run` is the parent workflow of one run:
 *
 *   claim   queued → running, owned by this Inngest run. A second delivery
 *           of the same run finds it claimed and stops here.
 *   plan    loads the subapp's model, prompts and skills and runs the first
 *           agent phase. It either records the result, or saves a child-task
 *           plan and leaves the run `waiting_for_children`.
 *   child-* one `step.invoke` per child, all started together. Inngest holds
 *           this function until their completion events arrive — it takes up
 *           no execution slot while it waits — and then queues the next step.
 *   finish  reads the child outcomes from Postgres, runs the last agent
 *           phase and records the final status and result.
 *
 * `scheduler-child-task` runs one child and records the child's own outcome.
 * It is only ever started by `step.invoke`. A parent that stops waiting does
 * not stop it: the child finishes and still writes its own history.
 *
 * Postgres, not Inngest, is the record. Every step re-reads where the run is
 * and is fenced on the claim, so a step Inngest executes twice converges, and
 * what `step.invoke` returns is only the signal to go and read the outcomes.
 *
 * A step body does not inherit the handler's async context, so each step
 * that can call a model enters the workspace's models itself.
 *
 * Retries are few, and they are for faults outside the work itself. A phase
 * that fails for a reason repeating cannot fix (the model refused, the agent
 * ran out of steps or time, the plan is invalid) records that outcome and
 * returns; only what nobody classified — a lost database connection, a worker
 * stopped by a deploy in the middle of a step — reaches Inngest as a thrown
 * error. Each step may then be tried twice more. A retried step repeats its
 * agent phase, model calls included; nothing is recorded twice. A child that
 * still fails is recorded as failed, and the parent carries on without it.
 */
import { getSchedulerRuntime } from "~/server/scheduler/runtime";
import {
    SCHEDULER_CHILD_TASK_EVENT,
    SCHEDULER_RUN_CANCELLED_EVENT,
    SCHEDULER_RUN_EVENT,
} from "~/server/scheduler/events";
import { schedulerAiUse } from "~/server/scheduler/usage";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";

import { inngest } from "../client";

/** How a child ended, as the parent's own return value records it. */
export interface InvokedChild {
    childKey: string;
    /** The child's status, or `unavailable` when the invoke itself failed or timed out. */
    status: string;
}

function messageOf(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === "string" && error.length > 0) return error;
    return "The function failed";
}

export const schedulerChildTaskJob = inngest.createFunction(
    {
        id: "scheduler-child-task",
        name: "Scheduler: Child Task",
        retries: 2,
        concurrency: [{ key: "event.data.companyId", limit: 6 }, { limit: 24 }],
        cancelOn: [{ event: SCHEDULER_RUN_CANCELLED_EVENT, match: "data.runId" }],
        onFailure: async ({ error, event }) => {
            const taskId = Number(event.data.event.data.taskId);
            if (!Number.isInteger(taskId)) return;
            try {
                await getSchedulerRuntime().executor.failChild({
                    taskId,
                    claimToken: event.data.run_id,
                    error: messageOf(error),
                });
            } catch (failureError) {
                console.error("[scheduler] Could not mark a child task failed:", failureError);
            }
        },
    },
    { event: SCHEDULER_CHILD_TASK_EVENT },
    async ({ event, step, runId: claimToken }) => {
        const taskId = Number(event.data.taskId);
        const { executor } = getSchedulerRuntime();

        const claim = await step.run("claim", () => executor.claimChild({ taskId, claimToken }));
        if (claim.state !== "claimed") {
            return { taskId, childKey: null, status: claim.status ?? "skipped", late: false };
        }
        return step.run("execute", () =>
            withWorkspaceChatModels(BigInt(claim.companyId), schedulerAiUse(claim, false), () =>
                executor.executeChild({ taskId, claimToken })
            )
        );
    }
);

export const schedulerRunJob = inngest.createFunction(
    {
        id: "scheduler-run",
        name: "Scheduler: Run",
        retries: 2,
        concurrency: [{ key: "event.data.companyId", limit: 4 }, { limit: 16 }],
        cancelOn: [{ event: SCHEDULER_RUN_CANCELLED_EVENT, match: "data.runId" }],
        onFailure: async ({ error, event }) => {
            const runId = Number(event.data.event.data.runId);
            if (!Number.isInteger(runId)) return;
            try {
                // Fenced on the run that failed: a duplicate delivery that
                // gave up cannot fail a run another delivery is working on.
                await getSchedulerRuntime().executor.failRun({
                    runId,
                    claimToken: event.data.run_id,
                    error: messageOf(error),
                });
            } catch (failureError) {
                console.error("[scheduler] Could not mark a run failed:", failureError);
            }
        },
    },
    { event: SCHEDULER_RUN_EVENT },
    async ({ event, step, runId: claimToken }) => {
        const runId = Number(event.data.runId);
        const { executor } = getSchedulerRuntime();

        const claim = await step.run("claim", () => executor.claim({ runId, claimToken }));
        if (claim.state !== "claimed") {
            return { runId, state: "skipped" as const, reason: claim.reason };
        }
        const companyId = BigInt(claim.companyId);

        const planned = await step.run("plan", () =>
            withWorkspaceChatModels(companyId, schedulerAiUse(claim, true), () =>
                executor.plan({ runId, claimToken })
            )
        );
        if (planned.state !== "delegated") return planned;

        // Each invoke is caught on its own: one child failing or timing out
        // must not stop the parent from collecting the others.
        const children: InvokedChild[] = await Promise.all(
            planned.children.map(async child => {
                try {
                    const outcome = await step.invoke(`child-${child.childKey}`, {
                        function: schedulerChildTaskJob,
                        data: { taskId: child.taskId, runId, companyId: claim.companyId },
                        timeout: child.waitMs,
                    });
                    return { childKey: child.childKey, status: outcome.status };
                } catch {
                    return { childKey: child.childKey, status: "unavailable" };
                }
            })
        );

        const finished = await step.run("finish", () =>
            withWorkspaceChatModels(companyId, schedulerAiUse(claim, false), () =>
                executor.finish({ runId, claimToken })
            )
        );
        return { ...finished, children };
    }
);
