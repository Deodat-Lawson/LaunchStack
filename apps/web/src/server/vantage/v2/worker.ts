import { inngest } from "~/server/inngest/client";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";
import { WeeklyReviewConflict } from "../weekly-review-types";
import { vantageV2Enabled } from "./enabled";
import { executeVantageTask, vantageTaskStopAt, type TaskExecutionAttemptContext } from "./execute";
import {
    createTaskExecutionRepository,
    TaskClaimDeferred,
    TaskClaimRefused,
} from "./execution-repository";
import { taskAuthorityFailure } from "./authority-failure";
import { vantageV2RetryPolicy } from "./model-journal";
import { createVantageTaskModel } from "./task-model";
import { defaultVantageTaskSweepPorts, sweepVantageTasks } from "./sweep";
import { createHeartbeatRepository, type VantageAgentIdentity } from "./heartbeat-repository";
import { runVantageHeartbeat, vantageHeartbeatKey, type VantageHeartbeatReason } from "./heartbeat";

export const VANTAGE_TASK_EVENT = "vantage/task.requested" as const;
export const VANTAGE_HEARTBEAT_EVENT = "vantage/agent.heartbeat" as const;

export async function reconcileVantageTasks() {
    return sweepVantageTasks(defaultVantageTaskSweepPorts(wakeVantageTasks));
}

export async function runVantageTask(taskId: string, expected?: VantageAgentIdentity) {
    if (!vantageV2Enabled()) return { status: "disabled" };
    const repository = createTaskExecutionRepository();
    let claim;
    try {
        claim = await repository.claim(taskId, expected);
    } catch (error) {
        if (error instanceof TaskClaimRefused) return { status: "refused", reason: error.reason };
        if (error instanceof TaskClaimDeferred)
            return { status: "deferred", reason: error.message };
        throw error;
    }
    if (!claim) return { status: "skipped" };
    const authorize = async () => {
        await repository.inspect(claim);
    };
    let inspecting = true;
    try {
        const frozen = await repository.inspect(claim);
        inspecting = false;
        // Same early stop as the agent loop, so no provider call outlives the commit window.
        const stopAt = vantageTaskStopAt(claim);
        const policy = (execution: TaskExecutionAttemptContext) =>
            vantageV2RetryPolicy({
                actor: { companyId: claim.companyId, userId: claim.ownerId },
                reviewId: claim.reviewId,
                stage: "task_execution",
                deadlineAt: stopAt,
                assertAuthority: query => repository.assertInTransaction(query, claim),
                execution,
            });
        return await withWorkspaceChatModels(
            BigInt(claim.companyId),
            { feature: "vantage", userId: claim.ownerId, enforce: false },
            () =>
                executeVantageTask(claim, {
                    authorize,
                    refs: frozen.sources.map(source => source.ref),
                    readBrief: async () => (await repository.inspect(claim)).brief,
                    readExcerpt: async (_claim, ref) => {
                        const source = (await repository.inspect(claim)).sources.find(
                            item => item.ref === ref
                        );
                        if (!source) throw new Error("task_source_unavailable");
                        return source.text;
                    },
                    beforeAttempt: (info, execution) => policy(execution).beforeAttempt(info),
                    model: (_turn, retry) =>
                        createVantageTaskModel(Math.min(stopAt, retry.deadlineAt), retry),
                    askOwner: (current, question) => repository.pauseForInput(current, question),
                    commit: (current, result) => repository.commit(current, result),
                    fail: (current, reason) => repository.fail(current, reason),
                })
        );
    } catch (error) {
        await repository.fail(
            claim,
            inspecting || error instanceof WeeklyReviewConflict
                ? taskAuthorityFailure(error)
                : "task_provider_unavailable"
        );
        return { status: "failed" };
    }
}

export async function wakeVantageTasks(taskIds: readonly string[]) {
    if (!vantageV2Enabled() || !taskIds.length) return;
    await inngest.send(taskIds.map(taskId => ({ name: VANTAGE_TASK_EVENT, data: { taskId } })));
}

export async function wakeVantageAgents(
    identities: readonly VantageAgentIdentity[],
    reason: VantageHeartbeatReason
) {
    if (!vantageV2Enabled() || !identities.length) return;
    const unique = new Map(identities.map(identity => [vantageHeartbeatKey(identity), identity]));
    await inngest.send(
        [...unique].map(([key, identity]) => ({
            name: VANTAGE_HEARTBEAT_EVENT,
            data: { ...identity, key, reason },
        }))
    );
}

export function wakeVantageAgent(identity: VantageAgentIdentity, reason: VantageHeartbeatReason) {
    return wakeVantageAgents([identity], reason);
}

export const vantageTaskJob = inngest.createFunction(
    {
        id: "vantage-task",
        name: "Vantage read-only task",
        retries: 0,
        concurrency: [{ key: "event.data.taskId", limit: 1 }, { limit: 4 }],
    },
    { event: VANTAGE_TASK_EVENT },
    async ({ event, step }) => step.run("execute", () => runVantageTask(event.data.taskId))
);

export const vantageTaskSweepJob = inngest.createFunction(
    {
        id: "vantage-task-sweep",
        name: "Vantage task recovery",
        retries: 0,
        concurrency: [{ limit: 1 }],
    },
    { cron: "*/5 * * * *" },
    async ({ step }) => step.run("redispatch-due-tasks", reconcileVantageTasks)
);

export const vantageHeartbeatJob = inngest.createFunction(
    {
        id: "vantage-agent-heartbeat",
        name: "Vantage agent heartbeat",
        retries: 0,
        concurrency: [{ key: "event.data.key", limit: 1 }, { limit: 4 }],
    },
    { event: VANTAGE_HEARTBEAT_EVENT },
    async ({ event, step }) => {
        const { companyId, ownerId, personaId } = event.data;
        const identity = { companyId, ownerId, personaId };
        const repository = createHeartbeatRepository();
        return runVantageHeartbeat({
            begin: () =>
                step.run("verify-identity", async () => {
                    if (!vantageV2Enabled() || !(await repository.verifyIdentity(identity)))
                        return false;
                    await repository.recordHeartbeat(identity);
                    return true;
                }),
            ready: () => step.run("list-ready-tasks", () => repository.readyTaskIds(identity)),
            execute: taskId => step.run(`task-${taskId}`, () => runVantageTask(taskId, identity)),
        });
    }
);

export async function scheduleVantageHeartbeats() {
    if (!vantageV2Enabled()) return { agents: 0 };
    const ready = await createHeartbeatRepository().readyAgents();
    await wakeVantageAgents(ready, "schedule");
    return { agents: ready.length };
}

export const vantageHeartbeatScheduleJob = inngest.createFunction(
    {
        id: "vantage-agent-heartbeat-schedule",
        name: "Vantage scheduled heartbeats",
        retries: 0,
        concurrency: [{ limit: 1 }],
    },
    { cron: "1-59/5 * * * *" },
    async ({ step }) => step.run("wake-ready-agents", scheduleVantageHeartbeats)
);
