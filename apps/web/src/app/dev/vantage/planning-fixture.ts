import type { V2Carryover, V2Plan, V2Settings, V2Task } from "~/app/employer/tools/vantage/v2-api";
import type { VantageAgentStatus } from "~/server/vantage/v2/heartbeat-repository";
import type { WeeklyReviewDto } from "~/server/vantage/weekly-review-client-types";

import type { PreviewFailure, PreviewState } from "./scenario";

/**
 * A browser-only, fictional stand-in for `/api/vantage/planning/*`: goals and
 * agents, the plan made from a brief's decisions, its tasks, carry-over from
 * last week and each agent's heartbeat. Task moves follow the server's rules
 * (`server/vantage/v2/repository.ts`): approval queues agent work and opens
 * your to-dos, an edit clears approval, Wake the agent moves its work one step.
 * Nothing here calls a model.
 */

const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
        status,
        headers: { "Content-Type": "application/json" },
    });
const fail = (error: string, status = 409) => json({ error }, status);

export const PREVIEW_OWNER = "preview-founder";
const ANALYST = "research-analyst";
const WRITER = "writer";
const ROSTER: V2Settings["personas"] = [
    { id: ANALYST, name: "Research analyst", role: "Evidence analysis and comparison" },
    { id: WRITER, name: "Writer", role: "Drafts replies and documents" },
];

type Seed = Pick<
    V2Task,
    "title" | "description" | "acceptanceCriterion" | "workType" | "priority"
> & { assignee: string; refs: string[] };

/** Two tasks per decided topic, as drawn on the Plan board. */
const TASKS: Seed[][] = [
    [
        {
            title: "Interview five teams that stalled at bank connection",
            description:
                "Call five teams from the stalled list and note the step where each one stopped.",
            acceptanceCriterion: "Five calls are logged, with the step where each team stopped.",
            workType: "human_action",
            priority: "high",
            assignee: PREVIEW_OWNER,
            refs: [],
        },
        {
            title: "Summarize where stalled teams drop off",
            description:
                "Count the stalled teams at each onboarding step from the weekly operating notes.",
            acceptanceCriterion: "Each drop-off step has its count, cited to the funnel notes.",
            workType: "analysis",
            priority: "high",
            assignee: ANALYST,
            refs: ["doc:102@1"],
        },
    ],
    [
        {
            title: "Compare two SSO vendors against an internal estimate",
            description:
                "Two vendors that support SAML for 140 seats, against Ravi’s build estimate.",
            acceptanceCriterion:
                "Cost, time to ship and risks for each option, with sources and open questions.",
            workType: "comparison",
            priority: "medium",
            assignee: ANALYST,
            refs: ["doc:103@1"],
        },
        {
            title: "Ask Acme for the date they decide on the rollout",
            description: "Ask Acme’s IT lead when they decide on the 140-seat rollout.",
            acceptanceCriterion: "The date is in the task note.",
            workType: "human_action",
            priority: "medium",
            assignee: PREVIEW_OWNER,
            refs: [],
        },
    ],
    [
        {
            title: "Draft one signup definition and explain the 162 vs 149 gap",
            description:
                "Write one signup definition and say why the Stripe and PostHog counts differ.",
            acceptanceCriterion: "A one-paragraph definition, with both exports cited.",
            workType: "draft",
            priority: "medium",
            assignee: ANALYST,
            refs: ["doc:104@1"],
        },
        {
            title: "Replace the growth claim in the investor deck",
            description: "Swap the 40% weekly growth claim for the reconciled number.",
            acceptanceCriterion: "The deck uses the reconciled number.",
            workType: "human_action",
            priority: "low",
            assignee: PREVIEW_OWNER,
            refs: [],
        },
    ],
];

/** The workspace's active agents: the roster, or none with `?fail=agents`. */
let personas: V2Settings["personas"] = ROSTER;
let settings: Pick<V2Settings, "goals" | "personaIds">;
let plans: Map<string, V2Plan>;
let carryover: Map<string, V2Carryover[]>;
let unavailableCarryover: Map<string, number>;
let heartbeats: Map<string, string | null>;
let failures: Set<PreviewFailure>;
let sequence = 0;
let reviews: (id: string) => WeeklyReviewDto | undefined = () => undefined;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Approval binds version and hash. Low-entropy and obviously fake. */
const hashOf = (plan: Pick<V2Plan, "id" | "version">) =>
    `${plan.id.slice(-4)}${plan.version.toString(16)}`.padStart(64, "0");
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const shortDate = (iso: string, days: number) =>
    new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
    });

function makeTask(review: WeeklyReviewDto, topicIndex: number, seed: Seed): V2Task | null {
    const topic = review.report.topics[topicIndex];
    if (!topic) return null;
    const available = new Set(review.evidence.inputSnapshot?.sources.map(s => s.ref) ?? []);
    const refs = seed.refs.filter(ref => available.has(ref));
    return {
        id: uuid(++sequence),
        parentId: null,
        topicId: topic.id,
        title: seed.title,
        description: seed.description,
        acceptanceCriterion: seed.acceptanceCriterion,
        workType: seed.workType,
        priority: seed.priority,
        ...(seed.assignee === PREVIEW_OWNER || !personas.some(p => p.id === seed.assignee)
            ? { assigneeType: "owner" as const, assigneeId: PREVIEW_OWNER }
            : { assigneeType: "persona" as const, assigneeId: seed.assignee }),
        status: "proposed",
        version: 1,
        refs,
        provenance: refs.length ? "grounded" : "proposal",
    };
}

function makePlan(review: WeeklyReviewDto): V2Plan {
    const tasks = TASKS.flatMap((seeds, topic) =>
        seeds.flatMap(seed => makeTask(review, topic, seed) ?? [])
    );
    const plan: V2Plan = {
        id: uuid(++sequence),
        reviewId: review.id,
        version: 1,
        hash: "",
        approvedVersion: null,
        approvedHash: null,
        tasks,
        discarded: [{ reason: "task_result_refs_invalid" }],
    };
    plan.hash = hashOf(plan);
    return plan;
}

/** Last week's unfinished agent task, offered to this week's plan. */
function lastWeeksTask(lastWeek: WeeklyReviewDto): V2Carryover {
    const task: V2Task = {
        id: uuid(++sequence),
        parentId: null,
        topicId: lastWeek.report.topics[0]?.id ?? "topic",
        title: "Compare SSO vendor pricing",
        description: "Price two SAML vendors for a 140-seat rollout.",
        acceptanceCriterion: "Per-seat and annual cost for each vendor, with sources.",
        workType: "comparison",
        priority: "medium",
        assigneeType: "persona",
        assigneeId: ANALYST,
        status: "failed",
        version: 3,
        refs: [],
        provenance: "proposal",
        originReviewId: lastWeek.id,
        originPlanId: uuid(9_000),
        originWeek: lastWeek.evidence.inputSnapshot?.week,
        originTopicTitle: lastWeek.report.topics[0]?.title,
        reason: "task_execution_failed",
        latestAttempt: {
            id: uuid(9_001),
            number: 1,
            status: "failed",
            reason: "task_execution_failed",
            leaseUntil: null,
        },
    };
    return {
        task,
        topicTitle: lastWeek.report.topics[0]?.title,
        sourcePlanId: uuid(9_000),
        sourceReviewId: lastWeek.id,
        sourceWeek: lastWeek.evidence.inputSnapshot?.week ?? "",
        included: false,
    };
}

function approve(plan: V2Plan) {
    for (const task of plan.tasks) {
        if (task.assigneeType === "owner" && task.status === "proposed") task.status = "todo";
        else if (
            task.assigneeType === "persona" &&
            ["proposed", "failed", "blocked"].includes(task.status)
        )
            task.status = "queued";
        else continue;
        task.version++;
    }
    plan.approvedVersion = plan.version;
    plan.approvedHash = plan.hash;
}

const find = (title: string, plan: V2Plan) => plan.tasks.find(task => task.title === title)!;

/** Puts the approved plan's tasks where the Work board draws them. */
function setWork(plan: V2Plan, review: WeeklyReviewDto) {
    approve(plan);
    plan.version = 2;
    plan.hash = hashOf(plan);
    plan.approvedVersion = 2;
    plan.approvedHash = plan.hash;
    const week = review.evidence.inputSnapshot?.week ?? "";
    const summarize = find("Summarize where stalled teams drop off", plan);
    Object.assign(summarize, {
        status: "submitted",
        version: 4,
        result: "24 of the 38 stalled teams reviewed stopped at bank connection, the largest drop-off.",
        structuredResult: {
            summary:
                "24 of the 38 stalled teams reviewed stopped at bank connection, the largest drop-off.",
            claims: [
                {
                    text: "Of the 38 stalled teams reviewed, 24 stopped at bank connection.",
                    refs: summarize.refs,
                },
            ],
            unknowns: ["Where did the other 14 teams stop? The notes do not say."],
            disposition: "ready_for_review",
        },
        latestAttempt: { id: uuid(++sequence), number: 1, status: "submitted", leaseUntil: null },
    } satisfies Partial<V2Task>);
    Object.assign(find("Compare two SSO vendors against an internal estimate", plan), {
        status: "waiting_input",
        version: 4,
        question: "Should I weigh time to ship or total cost more heavily?",
        latestAttempt: {
            id: uuid(++sequence),
            number: 1,
            status: "waiting_input",
            leaseUntil: null,
        },
    } satisfies Partial<V2Task>);
    Object.assign(find("Draft one signup definition and explain the 162 vs 149 gap", plan), {
        status: "running",
        version: 5,
        latestAttempt: {
            id: uuid(++sequence),
            number: 2,
            status: "running",
            leaseUntil: minutes(25),
        },
    } satisfies Partial<V2Task>);
    Object.assign(find("Ask Acme for the date they decide on the rollout", plan), {
        status: "completed",
        version: 3,
        result: `Acme decides on ${shortDate(week, 11)}.`,
    } satisfies Partial<V2Task>);
    heartbeats.set(ANALYST, minutes(-4));
}

/** Every status the Work screen can show, for the "Every other state" board. */
function setStates(plan: V2Plan, review: WeeklyReviewDto) {
    setWork(plan, review);
    const extra = (seed: Seed, patch: Partial<V2Task>) => {
        const task = makeTask(review, 0, seed);
        if (task) plan.tasks.push(Object.assign(task, { version: 3 }, patch));
    };
    const agent = (title: string, workType: V2Task["workType"]): Seed => ({
        title,
        description: `${title}, from the weekly operating notes.`,
        acceptanceCriterion: "Each figure is cited to the operating notes.",
        workType,
        priority: "medium",
        assignee: ANALYST,
        refs: ["doc:102@1"],
    });
    extra(agent("List the five largest stalled accounts", "analysis"), { status: "queued" });
    extra(agent("Draft the bank-connection help article", "draft"), {
        status: "failed",
        reason: "task_execution_failed",
        latestAttempt: {
            id: uuid(++sequence),
            number: 1,
            status: "failed",
            reason: "task_execution_failed",
            leaseUntil: null,
        },
    });
    extra(agent("Compare onboarding steps with two competitors", "comparison"), {
        status: "blocked",
        reason: "task_read_failed",
        structuredResult: {
            summary: "The competitor pages could not be read, so no comparison was made.",
            claims: [],
            unknowns: ["Which onboarding steps do competitors ask for before the first invoice?"],
            disposition: "blocked",
        },
        latestAttempt: {
            id: uuid(++sequence),
            number: 1,
            status: "blocked",
            reason: "task_read_failed",
            leaseUntil: null,
        },
    });
    extra(agent("Estimate the cost of a second bank provider", "analysis"), {
        status: "running",
        latestAttempt: {
            id: uuid(++sequence),
            number: 1,
            status: "running",
            leaseUntil: minutes(-30),
        },
    });
    extra(
        {
            ...agent("Book a call with the bank-connection vendor", "human_action"),
            assignee: PREVIEW_OWNER,
            refs: [],
        },
        { assigneeType: "owner", assigneeId: PREVIEW_OWNER, status: "cancelled" }
    );
    plan.version = 3;
    plan.hash = hashOf(plan);
    plan.approvedVersion = 3;
    plan.approvedHash = plan.hash;
}

/**
 * Seeds the planning store for one preview state. `thisWeek` is the brief the
 * week opens on and `lastWeek` the one before it; `lookup` reads any brief.
 */
export function resetPlanningFixture({
    state = "decide",
    fail = [],
    thisWeek,
    lastWeek,
    lookup,
}: {
    state?: PreviewState;
    fail?: PreviewFailure[];
    thisWeek?: WeeklyReviewDto;
    lastWeek?: WeeklyReviewDto;
    lookup: (id: string) => WeeklyReviewDto | undefined;
}) {
    sequence = 0;
    reviews = lookup;
    failures = new Set(fail);
    personas = failures.has("agents") ? [] : ROSTER;
    settings =
        state === "setup"
            ? { goals: [], personaIds: [] }
            : {
                  goals: [
                      "Find why teams stall before their first invoice.",
                      "Land Acme’s 140-seat rollout without new engineering.",
                      "Report one signup number investors can check.",
                  ],
                  personaIds: personas.length ? [ANALYST] : [],
              };
    plans = new Map();
    carryover = new Map();
    unavailableCarryover = new Map();
    heartbeats = new Map([
        [ANALYST, state === "setup" ? null : minutes(-60 * 40)],
        [WRITER, null],
    ]);
    if (!thisWeek) return;
    // Last week's unfinished task: offered to this week's plan, and in the agent's recent work.
    if (lastWeek) carryover.set(thisWeek.id, [lastWeeksTask(lastWeek)]);
    if (failures.has("carryover")) unavailableCarryover.set(thisWeek.id, 1);
    if (!["plan", "work", "states"].includes(state)) return;
    const plan = makePlan(thisWeek);
    plans.set(thisWeek.id, plan);
    if (state === "work") setWork(plan, thisWeek);
    if (state === "states") setStates(plan, thisWeek);
}

function owning(taskId: string) {
    for (const plan of plans.values()) {
        const task = plan.tasks.find(t => t.id === taskId);
        if (task) return { plan, task };
    }
    return null;
}

const approved = (plan: V2Plan) =>
    plan.approvedVersion === plan.version && plan.approvedHash === plan.hash;

/** An edit or removal changes the plan: new version, approval cleared, live work back to proposed. */
function changed(plan: V2Plan) {
    plan.version++;
    plan.hash = hashOf(plan);
    plan.approvedVersion = null;
    plan.approvedHash = null;
    for (const task of plan.tasks)
        if (["todo", "queued", "running", "waiting_input"].includes(task.status)) {
            task.status = "proposed";
            task.version++;
            delete task.question;
            delete task.result;
            delete task.structuredResult;
            delete task.reason;
            delete task.latestAttempt;
        }
}

function status(personaId: string): VantageAgentStatus {
    const mine = [...plans.values()].flatMap(plan =>
        approved(plan)
            ? plan.tasks.filter(
                  task => task.assigneeType === "persona" && task.assigneeId === personaId
              )
            : []
    );
    const project = ({ id, title, status }: V2Task) => ({ id, title, status });
    const running = mine.filter(
        task =>
            task.status === "running" &&
            Date.parse(task.latestAttempt?.leaseUntil ?? "") > Date.now()
    );
    const recent = mine.filter(task =>
        ["submitted", "completed", "cancelled", "failed", "blocked", "waiting_input"].includes(
            task.status
        )
    );
    const lastWeek = [...carryover.values()]
        .flat()
        .filter(item => item.task.assigneeId === personaId)
        .map(item => item.task);
    return {
        lastHeartbeat: heartbeats.get(personaId) ?? null,
        currentTask: running[0] ? project(running[0]) : null,
        currentTasks: running.map(project),
        queue: mine.filter(task => task.status === "queued").map(project),
        recentOutcomes: [...recent, ...lastWeek].slice(0, 10).map(project),
    };
}

/** Wake the agent: one step of its work, so the preview shows the change. */
function wake(personaId: string) {
    heartbeats.set(personaId, new Date().toISOString());
    const mine = [...plans.values()].flatMap(plan =>
        approved(plan)
            ? plan.tasks.filter(
                  task => task.assigneeType === "persona" && task.assigneeId === personaId
              )
            : []
    );
    const running = mine.find(task => task.status === "running");
    if (running) {
        running.status = "submitted";
        running.version++;
        running.result = `${running.title}: a first draft is ready for your review.`;
        running.structuredResult = {
            summary: `${running.title}: a first draft is ready for your review.`,
            claims: running.refs.length
                ? [{ text: "Drafted from the cited source only.", refs: running.refs }]
                : [],
            unknowns: [],
            disposition: "ready_for_review",
        };
        running.latestAttempt = {
            id: running.latestAttempt?.id ?? uuid(++sequence),
            number: running.latestAttempt?.number ?? 1,
            status: "submitted",
            leaseUntil: null,
        };
        return;
    }
    const queued = mine.find(task => task.status === "queued");
    if (queued) {
        queued.status = "running";
        queued.version++;
        queued.latestAttempt = {
            id: uuid(++sequence),
            number: (queued.latestAttempt?.number ?? 0) + 1,
            status: "running",
            leaseUntil: minutes(25),
        };
    }
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Answers `/api/vantage/planning/*`. */
export async function simulatePlanning(
    url: URL,
    init: RequestInit | undefined,
    admin: boolean
): Promise<Response> {
    const path = url.pathname.slice("/api/vantage/planning".length).split("/").filter(Boolean);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: Record<string, unknown> = {};
    try {
        if (typeof init?.body === "string") body = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
        return fail("invalid_request", 400);
    }
    if (method !== "GET") {
        if (!admin && path[0] === "settings") return fail("forbidden", 403);
        if (failures.has("save")) return fail("v2_temporarily_unavailable", 503);
        if (failures.has("stale") && (path[0] === "reviews" || path[0] === "tasks"))
            return fail("plan_version_conflict");
    }

    if (path[0] === "settings") {
        if (failures.has("settings")) return fail("v2_unavailable", 500);
        if (method === "PUT") {
            const goals = Array.isArray(body.goals)
                ? body.goals.filter((goal): goal is string => typeof goal === "string")
                : null;
            const ids = Array.isArray(body.personaIds)
                ? body.personaIds.filter((id): id is string => typeof id === "string")
                : null;
            if (!goals || !ids || ids.some(id => !personas.some(p => p.id === id)))
                return fail("invalid_request", 400);
            settings = { goals: goals.map(goal => goal.trim()).filter(Boolean), personaIds: ids };
        }
        return json({ ...clone(settings), personas });
    }

    if (path[0] === "agents" && path[2] === "heartbeat") {
        const persona = decodeURIComponent(path[1] ?? "");
        if (!personas.some(p => p.id === persona)) return fail("task_assignee_invalid", 403);
        if (failures.has("heartbeat")) return fail("v2_unavailable", 500);
        if (method === "POST") {
            wake(persona);
            return json({ queued: true });
        }
        return json(status(persona));
    }

    if (path[0] === "reviews" && path[2] === "plan") {
        const reviewId = decodeURIComponent(path[1] ?? "");
        const review = reviews(reviewId);
        if (!review) return fail("review_not_found", 404);
        if (failures.has("plan")) return fail("v2_unavailable", 500);
        let plan = plans.get(reviewId) ?? null;
        if (path.length === 3 && method === "GET") {
            const open = plan && !approved(plan);
            return json({
                plan: clone(plan),
                carryover: open ? clone(carryover.get(reviewId) ?? []) : [],
                unavailableCarryoverCount: open ? (unavailableCarryover.get(reviewId) ?? 0) : 0,
            });
        }
        if (path.length === 3 && method === "POST") {
            if (!plan) {
                if (!review.decisions.length) return fail("plan_requires_decisions");
                plan = makePlan(review);
                plans.set(reviewId, plan);
            }
            return json({ plan: clone(plan) });
        }
        if (!plan) return fail("plan_unavailable", 404);
        if (path[3] === "approve" && method === "POST") {
            if (body.version !== plan.version || body.hash !== plan.hash)
                return fail("plan_version_conflict");
            if (approved(plan)) return fail("plan_already_approved");
            if (unavailableCarryover.get(reviewId)) return fail("task_unavailable", 403);
            for (const item of plan.includedCarryover ?? []) {
                // Proposed here; approval below queues it for its agent or opens it as a to-do.
                const moved = clone(item.task);
                moved.status = "proposed";
                moved.version++;
                delete moved.reason;
                delete moved.latestAttempt;
                plan.tasks.push(moved);
            }
            if (plan.includedCarryover?.length) {
                const taken = new Set(plan.includedCarryover.map(item => item.taskId));
                carryover.set(
                    reviewId,
                    (carryover.get(reviewId) ?? []).filter(item => !taken.has(item.task.id))
                );
                plan.includedCarryover = [];
            }
            approve(plan);
            return json({ plan: clone(plan) });
        }
        if (path[3] === "carryover" && method === "PUT") {
            if (body.expectedVersion !== plan.version) return fail("plan_version_conflict");
            if (approved(plan)) return fail("plan_already_approved");
            if (body.clearUnavailable === true) unavailableCarryover.delete(reviewId);
            else {
                const item = (carryover.get(reviewId) ?? []).find(
                    candidate => candidate.task.id === body.taskId
                );
                if (!item || typeof body.included !== "boolean")
                    return fail("task_unavailable", 404);
                item.included = body.included;
                plan.includedCarryover = (plan.includedCarryover ?? []).filter(
                    selection => selection.taskId !== item.task.id
                );
                if (item.included)
                    plan.includedCarryover.push({
                        taskId: item.task.id,
                        taskVersion: item.task.version,
                        sourcePlanId: item.sourcePlanId,
                        sourceReviewId: item.sourceReviewId,
                        sourceWeek: item.sourceWeek,
                        task: clone(item.task),
                    });
            }
            plan.version++;
            plan.hash = hashOf(plan);
            return json({ plan: clone(plan) });
        }
        return fail("plan_unavailable", 404);
    }

    if (path[0] === "tasks") {
        const found = owning(decodeURIComponent(path[1] ?? ""));
        if (!found) return fail("task_unavailable", 404);
        const { plan, task } = found;
        if (body.expectedVersion !== task.version) return fail("task_version_conflict");
        if (path.length === 2 && method === "PATCH") {
            const patch = { ...body };
            delete patch.expectedVersion;
            Object.assign(task, patch);
            task.version++;
            changed(plan);
            return json({ task: clone(task) });
        }
        if (path.length === 2 && method === "DELETE") {
            plan.tasks = plan.tasks.filter(t => t.id !== task.id);
            changed(plan);
            return json({ removed: true });
        }
        if (!approved(plan)) return fail("plan_approval_required");
        if (path[2] === "question" && method === "POST") {
            if (task.status !== "waiting_input" || typeof body.answer !== "string")
                return fail("task_transition_invalid");
            task.status = "queued";
            task.version++;
            delete task.question;
            return json({ task: clone(task) });
        }
        if (path[2] === "action" && method === "POST") {
            const ownerTodo = task.assigneeType === "owner" && task.status === "todo";
            const action = body.action;
            if (action === "cancel") {
                if (
                    ["completed", "cancelled"].includes(task.status) ||
                    (task.assigneeType === "owner" && !ownerTodo)
                )
                    return fail("task_transition_invalid");
                task.status = "cancelled";
            } else if (action === "complete") {
                if (!ownerTodo || typeof body.result !== "string" || !body.result.trim())
                    return fail("task_transition_invalid");
                task.status = "completed";
                task.result = body.result;
            } else if (action === "accept") {
                if (task.status !== "submitted") return fail("task_transition_invalid");
                task.status = "completed";
            } else if (action === "run" || action === "rework") {
                const expired =
                    action === "run" &&
                    task.status === "running" &&
                    Date.parse(task.latestAttempt?.leaseUntil ?? "") <= Date.now();
                const from =
                    action === "rework"
                        ? ["submitted", "failed", "blocked"]
                        : ["queued", "failed", "blocked"];
                if (task.assigneeType !== "persona" || (!from.includes(task.status) && !expired))
                    return fail("task_transition_invalid");
                task.status = "queued";
                delete task.result;
                delete task.structuredResult;
                delete task.reason;
                delete task.latestAttempt;
            } else return fail("invalid_request", 400);
            task.version++;
            return json({ task: clone(task) });
        }
    }
    return fail("not_found", 404);
}

resetPlanningFixture({ lookup: () => undefined });
