import { VantageApiError } from "./api";
import type { VantageTask } from "~/server/vantage/v2/contracts";

export type V2Settings = {
    goals: string[];
    personaIds: string[];
    personas: { id: string; name: string; role: string }[];
};
export type V2Task = {
    id: string;
    parentId: string | null;
    topicId: string;
    title: string;
    description: string;
    acceptanceCriterion: string;
    workType?: VantageTask["workType"];
    priority: "low" | "medium" | "high";
    assigneeType: "owner" | "persona";
    assigneeId: string;
    status: VantageTask["status"];
    version: number;
    refs: string[];
    provenance: "proposal" | "grounded";
    originReviewId?: string;
    originPlanId?: string;
    originWeek?: string;
    originTopicTitle?: string;
    question?: string;
    result?: string;
    structuredResult?: {
        summary: string;
        claims: { text: string; refs: string[] }[];
        unknowns: string[];
        disposition: "ready_for_review" | "blocked";
    };
    reason?: string;
    latestAttempt?: {
        id: string;
        number: number;
        status: V2Task["status"];
        reason?: string;
        leaseUntil: string | null;
    };
};
export type V2Carryover = {
    task: V2Task;
    topicTitle?: string;
    sourcePlanId: string;
    sourceReviewId: string;
    sourceWeek: string;
    included: boolean;
};
export type V2Plan = {
    id: string;
    reviewId: string;
    version: number;
    hash: string;
    approvedVersion: number | null;
    approvedHash: string | null;
    tasks: V2Task[];
    discarded: { reason: string }[];
    includedCarryover?: {
        taskId: string;
        taskVersion: number;
        sourcePlanId: string;
        sourceReviewId: string;
        sourceWeek: string;
        task: V2Task;
    }[];
};
export type V2Action = "run" | "accept" | "rework" | "cancel" | "complete";
export type V2TaskPatch = Pick<
    V2Task,
    | "title"
    | "description"
    | "acceptanceCriterion"
    | "workType"
    | "priority"
    | "assigneeType"
    | "assigneeId"
>;

async function request<T>(path: string, method = "GET", payload?: unknown): Promise<T> {
    const response = await fetch(`/api/vantage/planning${path}`, {
        method,
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const code =
            body && typeof body === "object" && "error" in body && typeof body.error === "string"
                ? body.error
                : "v2_unavailable";
        throw new VantageApiError(code, response.status, body);
    }
    return body as T;
}
const planPath = (id: string) => `/reviews/${encodeURIComponent(id)}/plan`;
export const v2Api = {
    answer: (task: V2Task, answer: string) =>
        request(`/tasks/${encodeURIComponent(task.id)}/question`, "POST", {
            expectedVersion: task.version,
            answer,
        }),
    settings: () => request<V2Settings>("/settings"),
    saveSettings: (settings: Pick<V2Settings, "goals" | "personaIds">) =>
        request<V2Settings>("/settings", "PUT", settings),
    plan: (reviewId: string) =>
        request<{
            plan: V2Plan | null;
            carryover?: V2Carryover[];
            unavailableCarryoverCount?: number;
        }>(planPath(reviewId)),
    create: (reviewId: string) => request<{ plan: V2Plan }>(planPath(reviewId), "POST", {}),
    approve: (plan: V2Plan) =>
        request(planPath(plan.reviewId) + "/approve", "POST", {
            version: plan.version,
            hash: plan.hash,
        }),
    includeCarryover: (
        plan: V2Plan,
        change: { taskId: string; included: boolean } | { clearUnavailable: true }
    ) =>
        request(planPath(plan.reviewId) + "/carryover", "PUT", {
            expectedVersion: plan.version,
            ...change,
        }),
    edit: (task: V2Task, patch: V2TaskPatch) =>
        request(`/tasks/${encodeURIComponent(task.id)}`, "PATCH", {
            expectedVersion: task.version,
            ...patch,
        }),
    remove: (task: V2Task) =>
        request(`/tasks/${encodeURIComponent(task.id)}`, "DELETE", {
            expectedVersion: task.version,
        }),
    action: (task: V2Task, action: V2Action, result?: string) =>
        request(`/tasks/${encodeURIComponent(task.id)}/action`, "POST", {
            action,
            expectedVersion: task.version,
            ...(result === undefined ? {} : { result }),
        }),
};
