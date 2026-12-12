/**
 * Scheduler runs on the worker (ADR-017).
 *
 * `scheduler-run` is the parent workflow of one run:
 *
 *   plan    claims the run (queued → running, owned by this Inngest run; a
 *           second delivery of the same run finds it claimed and stops),
 *           then loads the subapp's model, prompts and skills and runs the
 *           first agent phase. It either records the result, or saves a
 *           child-task plan and leaves the run `waiting_for_children`.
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
 * The claim is made inside the step that does the work, not in a step of its
 * own. Inngest limits how many steps run at once and queues the rest, and a
 * run's time limit (and a child's) counts from its claim: claimed in a
 * separate step, it would be running down while the work still waited for a
 * slot. Claimed where the work starts, the limit measures the work.
 *
 * Postgres, not Inngest, is the record. Every step re-reads where the run is
 * and is fenced on the claim, so a step Inngest executes twice converges, and
 * what `step.invoke` returns is only the signal to go and read the outcomes.
 *
 * A step body does not inherit the handler's async context, so each step
 * that can call a model enters the workspace's models itself.
 *
 * Retries are for faults outside the work itself. A phase that fails for a
 * reason repeating cannot fix (the model refused, its answer could not be
 * used, the agent ran out of steps or time, the plan is invalid) records that
 * outcome and returns; only what nobody classified — a lost database
 * connection, a worker stopped by a deploy in the middle of a step, a model
 * provider that could not be reached — reaches Inngest as a thrown error.
 *
 * Inngest counts a try it could not deliver (the worker was down) as an
 * attempt, so a step gets enough retries for its growing backoff to outlast a
 * restart: tens of minutes, not two quick tries inside one. They do not
 * multiply the work. The executor counts the attempts that reached a worker
 * in Postgres and holds each phase to three (`phaseAttempts`): the third ends
 * an unclassified fault with a named error and records it, and a try after
 * that ends the phase without starting work. A retried step repeats its agent
 * phase, model calls included; nothing is recorded twice. A child that still
 * fails is recorded as failed, and the parent carries on without it.
 *
 * When a function gives up, its failure handler records that. The handler is
 * not allowed to swallow its own failure: what made the steps fail is most
 * often the database, which the handler needs too, and Inngest runs a
 * failure handler that throws once more. If that fails as well, the
 * reconciler ends the run at its deadline and closes the child.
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
    /** What the invoke failed with, when it did. */
    error?: string;
}

/**
 * Tries after the first that Inngest gives a step. With Inngest's growing
 * backoff, eight span tens of minutes: a worker that is down for a restart
 * or a deploy is waited for. The work itself is held to fewer attempts by the
 * executor (above), so a fault in it is not paid for eight times over.
 */
const RETRIES = 8;
const isLastAttempt = (attempt: number) => attempt >= RETRIES;

function messageOf(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === "string" && error.length > 0) return error;
    return "The function failed";
}

export const schedulerChildTaskJob = inngest.createFunction(
    {
        id: "scheduler-child-task",
        name: "Scheduler: Child Task",
        retries: RETRIES,
        concurrency: [{ key: "event.data.companyId", limit: 6 }, { limit: 24 }],
        cancelOn: [{ event: SCHEDULER_RUN_CANCELLED_EVENT, match: "data.runId" }],
        onFailure: async ({ error, event }) => {
            const taskId = Number(event.data.event.data.taskId);
            if (!Number.isInteger(taskId)) return;
            await getSchedulerRuntime().executor.failChild({
                taskId,
                claimToken: event.data.run_id,
                error: messageOf(error),
            });
        },
    },
    { event: SCHEDULER_CHILD_TASK_EVENT },
    async ({ event, step, runId: claimToken, attempt }) => {
        const taskId = Number(event.data.taskId);
        const { executor } = getSchedulerRuntime();

        return step.run("execute", async () => {
            const claim = await executor.claimChild({ taskId, claimToken });
            if (claim.state !== "claimed") {
                return {
                    taskId,
                    childKey: null,
                    status: claim.status ?? "skipped",
                    late: false,
                };
            }
            return withWorkspaceChatModels(
                BigInt(claim.companyId),
                schedulerAiUse(claim, false),
                () =>
                    executor.executeChild({
                        taskId,
                        claimToken,
                        lastAttempt: isLastAttempt(attempt),
                    })
            );
        });
    }
);

export const schedulerRunJob = inngest.createFunction(
    {
        id: "scheduler-run",
        name: "Scheduler: Run",
        retries: RETRIES,
        concurrency: [{ key: "event.data.companyId", limit: 4 }, { limit: 16 }],
        cancelOn: [{ event: SCHEDULER_RUN_CANCELLED_EVENT, match: "data.runId" }],
        onFailure: async ({ error, event }) => {
            const runId = Number(event.data.event.data.runId);
            if (!Number.isInteger(runId)) return;
            // Fenced on the run that failed: a duplicate delivery that gave
            // up cannot fail a run another delivery is working on.
            await getSchedulerRuntime().executor.failRun({
                runId,
                claimToken: event.data.run_id,
                error: messageOf(error),
            });
        },
    },
    { event: SCHEDULER_RUN_EVENT },
    async ({ event, step, runId: claimToken, attempt }) => {
        const runId = Number(event.data.runId);
        const { executor } = getSchedulerRuntime();

        const started = await step.run("plan", async () => {
            const claim = await executor.claim({ runId, claimToken });
            if (claim.state !== "claimed") {
                return { claimed: false as const, reason: claim.reason };
            }
            // The first phase is the one a person at their AI allowance is
            // refused at, each time it is attempted.
            const planned = await withWorkspaceChatModels(
                BigInt(claim.companyId),
                schedulerAiUse(claim, true),
                () => executor.plan({ runId, claimToken, lastAttempt: isLastAttempt(attempt) })
            );
            return {
                claimed: true as const,
                planned,
                companyId: claim.companyId,
                usageFeature: claim.usageFeature,
                createdBy: claim.createdBy,
            };
        });
        if (!started.claimed) {
            return { runId, state: "skipped" as const, reason: started.reason };
        }
        const { planned } = started;
        if (planned.state !== "delegated") return planned;

        // Each invoke is caught on its own: one child failing or timing out
        // must not stop the parent from collecting the others.
        const children: InvokedChild[] = await Promise.all(
            planned.children.map(async child => {
                try {
                    const outcome = await step.invoke(`child-${child.childKey}`, {
                        function: schedulerChildTaskJob,
                        data: { taskId: child.taskId, runId, companyId: started.companyId },
                        timeout: child.waitMs,
                    });
                    return { childKey: child.childKey, status: outcome.status };
                } catch (error) {
                    return {
                        childKey: child.childKey,
                        status: "unavailable",
                        error: messageOf(error),
                    };
                }
            })
        );

        const finished = await step.run("finish", () =>
            withWorkspaceChatModels(BigInt(started.companyId), schedulerAiUse(started, false), () =>
                executor.finish({
                    runId,
                    claimToken,
                    lastAttempt: isLastAttempt(attempt),
                    // Children whose function ended without handing back
                    // an outcome. The executor decides what that means.
                    gaveUp: children
                        .filter(child => child.status === "unavailable")
                        .map(child => ({ childKey: child.childKey, error: child.error })),
                })
            )
        );
        return { ...finished, children };
    }
);
