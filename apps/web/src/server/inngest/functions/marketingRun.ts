/**
 * A post-writer run on the worker, for deployments that set
 * MARKETING_EXECUTOR=worker. One attempt per Inngest attempt: a failure with
 * attempts left puts the run back in the queue and throws, so Inngest retries
 * it — and the retry resumes from the stages the last attempt checkpointed
 * instead of redoing them. A run that fails for good is marked failed so the
 * screen never polls forever.
 *
 * An attempt that finds the run still held ("skipped") is usually this
 * function's own previous attempt, killed with its worker: the claim reads as
 * live until its heartbeat goes stale. So the function sleeps until then and
 * tries again rather than ending with the run stuck `running`. The
 * reconciler cron is the backstop for anything this misses.
 */
import { finishMarketingRun } from "@launchstack/pipelines/marketing/runs";

import {
    attemptMarketingRun,
    failureMessage,
    marketingRunRetryAt,
    reconcileMarketingRuns,
} from "~/server/marketing/executor";

import { inngest } from "../client";

export class MarketingRunRetry extends Error {
    constructor(runId: string) {
        super(`Post-writer run ${runId} failed an attempt; retrying from its checkpoints`);
        this.name = "MarketingRunRetry";
    }
}

/**
 * How many times one execution waits out another holder's claim. A dead
 * holder lapses after one wait; a live one (a duplicate event) finishes the
 * run itself, and the reconciler covers whatever is left.
 */
export const MAX_HOLD_WAITS = 4;

export const marketingRunJob = inngest.createFunction(
    {
        id: "marketing-run",
        name: "Post writer run",
        // Three executions in all, matching MAX_ATTEMPTS (the run row counts them too;
        // Inngest wants a literal here).
        retries: 2,
        concurrency: [{ key: "event.data.companyId", limit: 2 }, { limit: 8 }],
        onFailure: async ({ error, event }) => {
            const runId = String(event.data.event.data.runId ?? "");
            if (!runId) return;
            try {
                await finishMarketingRun(runId, {
                    status: "failed",
                    errorMessage: failureMessage(error),
                });
            } catch (failureError) {
                console.error("[marketing-run] Could not mark run failed:", failureError);
            }
        },
    },
    { event: "marketing/run.requested" },
    async ({ event, step, attempt }) => {
        const { runId } = event.data;
        // attemptMarketingRun enters the workspace's model scope itself, inside the step.
        const companyId = BigInt(event.data.companyId);
        let outcome = await step.run(`attempt-${attempt}`, () =>
            attemptMarketingRun(runId, companyId)
        );
        for (let wait = 1; outcome === "skipped" && wait <= MAX_HOLD_WAITS; wait++) {
            const retryAt = await step.run(`held-${attempt}-${wait}`, () =>
                marketingRunRetryAt(runId, companyId)
            );
            if (!retryAt) break;
            await step.sleepUntil(`wait-${attempt}-${wait}`, new Date(retryAt));
            outcome = await step.run(`attempt-${attempt}-${wait}`, () =>
                attemptMarketingRun(runId, companyId)
            );
        }
        if (outcome === "retry") throw new MarketingRunRetry(runId);
        return { runId, outcome };
    }
);

/** Re-sends or fails post-writer runs nothing will finish (see reconcileMarketingRuns). */
export const marketingRunReconciler = inngest.createFunction(
    {
        id: "marketing-run-reconciler",
        name: "Post writer run reconciler",
        retries: 1,
        concurrency: [{ limit: 1 }],
    },
    { cron: "*/5 * * * *" },
    async ({ step }) => step.run("reconcile", () => reconcileMarketingRuns())
);
