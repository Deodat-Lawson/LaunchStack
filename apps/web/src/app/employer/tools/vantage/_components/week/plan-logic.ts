/**
 * The plan's rules that do not depend on React: which failure reasons may be
 * shown, when two tasks look like the same work, how tasks group under their
 * topics and in which order the Work stage lists them.
 */
import type { WeeklyReviewDto } from "../../api";
import type { V2Carryover, V2Plan, V2Task } from "../../v2-api";

/** Reasons the server may send that have words; anything else is "unknown". */
export const SAFE_REASONS = [
    "task_authority_revoked",
    "task_authority_unavailable",
    "task_deadline",
    "task_execution_failed",
    "task_output_limit",
    "task_result_refs_invalid",
    "task_result_size",
    "task_read_failed",
    "task_source_unavailable",
    "task_provider_unavailable",
    "provider_input_budget_exceeded",
    "provider_attempt_timeout",
    "task_journal_refused",
    "task_journal_unavailable",
    "task_retrying_automatically",
] as const;
export type SafeReason = (typeof SAFE_REASONS)[number];

export function safeReason(reason: string): SafeReason | "unknown" {
    return SAFE_REASONS.find(code => code === reason) ?? "unknown";
}

export function textSignature(text: string) {
    const normalized = text.normalize("NFKC").toLowerCase();
    return {
        exact: normalized.replace(/[^\p{L}\p{N}]/gu, ""),
        words: new Set(normalized.match(/\p{Script=Han}|[\p{L}\p{N}]+/gu) ?? []),
    };
}

export function similarText(left: string, right: string) {
    const a = textSignature(left);
    const b = textSignature(right);
    if (a.exact && a.exact === b.exact) return true;
    const shared = [...a.words].filter(word => b.words.has(word)).length;
    return shared >= 2 && (2 * shared) / (a.words.size + b.words.size) >= 0.72;
}

/** Approval binds one exact version and hash. */
export function isApproved(plan: V2Plan | null): boolean {
    return (
        plan !== null && plan.approvedVersion === plan.version && plan.approvedHash === plan.hash
    );
}

/** A running attempt whose lease has run out: the agent stopped reporting back. */
export function isExpired(task: V2Task, now = Date.now()): boolean {
    return (
        task.status === "running" &&
        !!task.latestAttempt?.leaseUntil &&
        Date.parse(task.latestAttempt.leaseUntil) <= now
    );
}

/** Last week's tasks the server offers, plus those already chosen for this plan. */
export function availableCarryover(carryover: V2Carryover[], plan: V2Plan | null): V2Carryover[] {
    const items = [...carryover];
    for (const item of plan?.includedCarryover ?? [])
        if (!items.some(candidate => candidate.task.id === item.taskId))
            items.push({
                task: item.task,
                sourcePlanId: item.sourcePlanId,
                sourceReviewId: item.sourceReviewId,
                sourceWeek: item.sourceWeek,
                included: true,
            });
    return items;
}

export function isIncluded(plan: V2Plan | null, taskId: string): boolean {
    return plan?.includedCarryover?.some(selected => selected.taskId === taskId) === true;
}

/** Tasks by the topic they came from; carried tasks by the brief they came from. */
export function tasksByTopic(plan: V2Plan | null): Map<string, V2Task[]> {
    const groups = new Map<string, V2Task[]>();
    for (const task of plan?.tasks ?? []) {
        const key = task.originReviewId ? "carried:" + task.originReviewId : task.topicId;
        const tasks = groups.get(key);
        if (tasks) tasks.push(task);
        else groups.set(key, [task]);
    }
    return groups;
}

/**
 * A carried task and a task of this plan that look like the same work, on
 * the same topic: both get a warning naming the other, so the owner keeps
 * one. Never once the plan is approved.
 */
export function findOverlaps(
    review: WeeklyReviewDto | null,
    plan: V2Plan | null,
    items: V2Carryover[],
    approved: boolean
): Map<string, Set<string>> {
    const overlaps = new Map<string, Set<string>>();
    if (approved) return overlaps;
    const groups = tasksByTopic(plan);
    const add = (task: V2Task, other: V2Task) => {
        const titles = overlaps.get(task.id) ?? new Set<string>();
        titles.add(other.title);
        overlaps.set(task.id, titles);
    };
    for (const item of items) {
        const sourceTitle = item.topicTitle && textSignature(item.topicTitle).exact;
        // Generated report topic IDs are positions within that week's brief.
        const sameTopics = sourceTitle
            ? (review?.report.topics
                  .filter(topic => textSignature(topic.title).exact === sourceTitle)
                  .map(topic => topic.id) ?? [])
            : /^topic-\d+$/.test(item.task.topicId)
              ? []
              : [item.task.topicId];
        for (const task of sameTopics.flatMap(topicId => groups.get(topicId) ?? [])) {
            if (
                similarText(task.title, item.task.title) ||
                similarText(task.description, item.task.description)
            ) {
                add(task, item.task);
                add(item.task, task);
            }
        }
    }
    return overlaps;
}

/** How the Work stage names a task's state; "stalled" is running with its lease run out. */
export type WorkState =
    | "waiting_input"
    | "submitted"
    | "running"
    | "stalled"
    | "todo"
    | "queued"
    | "proposed"
    | "failed"
    | "blocked"
    | "completed"
    | "cancelled";

export function workState(task: V2Task, now = Date.now()): WorkState {
    if (isExpired(task, now)) return "stalled";
    return task.status;
}

/** What waits for you first, then what is moving, then what is finished. */
const ORDER: Record<WorkState, number> = {
    waiting_input: 0,
    submitted: 1,
    running: 2,
    stalled: 2,
    todo: 3,
    queued: 4,
    proposed: 5,
    failed: 6,
    blocked: 6,
    completed: 7,
    cancelled: 8,
};

export function workOrder(tasks: V2Task[], now = Date.now()): V2Task[] {
    return tasks
        .map((task, index) => ({ task, index, rank: ORDER[workState(task, now)] }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(entry => entry.task);
}

/** The counts the header sentence and the Work step say. */
export function workCounts(plan: V2Plan | null, now = Date.now()) {
    const tasks = plan?.tasks ?? [];
    const count = (test: (task: V2Task) => boolean) => tasks.filter(test).length;
    return {
        tasks: tasks.length,
        agentTasks: count(task => task.assigneeType === "persona"),
        questions: count(task => task.status === "waiting_input"),
        drafts: count(task => task.status === "submitted"),
        ownerTodo: count(task => task.assigneeType === "owner" && task.status === "todo"),
        running: count(task => task.status === "running"),
        stalled: count(task => isExpired(task, now)),
        queued: count(task => task.status === "queued"),
        done: count(task => task.status === "completed"),
        unfinished: count(task => task.status !== "completed" && task.status !== "cancelled"),
    };
}
