import { readScenario, seedPreview } from "~/app/dev/vantage/scenario";
import { simulateVantage } from "~/app/dev/vantage/simulator";
import type { V2Plan, V2Task } from "~/app/employer/tools/vantage/v2-api";
import type { VantageAgentStatus } from "~/server/vantage/v2/heartbeat-repository";

async function call<T = unknown>(path: string, method = "GET", body?: object) {
    const response = await simulateVantage(
        new URL(`/api/vantage/${path}`, "http://preview.local"),
        { method, ...(body ? { body: JSON.stringify(body) } : {}) },
        true
    );
    if (!response) throw Error(`Not intercepted: ${path}`);
    return { status: response.status, body: (await response.json()) as T };
}
async function thisWeeksReview() {
    const list = await call<{ runs: { id: string; week_start: string }[] }>("reviews");
    return list.body.runs[0]!.id;
}
const plan = async (reviewId: string) =>
    (
        await call<{ plan: V2Plan | null; carryover: { task: V2Task }[] }>(
            `planning/reviews/${reviewId}/plan`
        )
    ).body;
const byTitle = (tasks: V2Task[], title: string) => tasks.find(task => task.title === title)!;

beforeEach(() => jest.useFakeTimers({ now: new Date("2026-12-09T12:00:00Z") }));
afterEach(() => jest.useRealTimers());

test("the URL picks the state and failures; unknown values fall back", () => {
    expect(readScenario("?state=work&fail=plan,nope,heartbeat")).toEqual({
        state: "work",
        fail: ["plan", "heartbeat"],
    });
    expect(readScenario("?state=later")).toEqual({ state: "decide", fail: [] });
});

test("decide: a brief with nothing decided, last week's in History, no plan yet", async () => {
    seedPreview({ state: "decide", fail: [] });
    const context = await call<{ v2Enabled: boolean }>("reviews/context");
    expect(context.body.v2Enabled).toBe(true);
    const list = await call<{ runs: { week_start: string }[] }>("reviews");
    expect(list.body.runs.map(run => run.week_start)).toEqual(["2026-12-07", "2026-11-30"]);
    const id = await thisWeeksReview();
    expect((await plan(id)).plan).toBeNull();
    expect((await call(`planning/reviews/${id}/plan`, "POST", {})).status).toBe(409);
    const settings = await call<{ goals: string[]; personaIds: string[] }>("planning/settings");
    expect(settings.body.goals).toHaveLength(3);
    expect(settings.body.personaIds).toEqual(["research-analyst"]);
});

test("plan → approve → wake → accept follows the server's task moves", async () => {
    seedPreview({ state: "plan", fail: [] });
    const id = await thisWeeksReview();
    const first = await plan(id);
    expect(first.plan!.tasks).toHaveLength(6);
    expect(first.plan!.tasks.every(task => task.status === "proposed")).toBe(true);
    expect(first.carryover.map(item => item.task.title)).toEqual(["Compare SSO vendor pricing"]);

    // Include last week's task, then approve the exact version and hash.
    const carried = first.carryover[0]!.task;
    const included = await call<{ plan: V2Plan }>(`planning/reviews/${id}/plan/carryover`, "PUT", {
        expectedVersion: first.plan!.version,
        taskId: carried.id,
        included: true,
    });
    expect(
        (
            await call(`planning/reviews/${id}/plan/approve`, "POST", {
                version: first.plan!.version,
                hash: first.plan!.hash,
            })
        ).status
    ).toBe(409);
    const approved = await call<{ plan: V2Plan }>(`planning/reviews/${id}/plan/approve`, "POST", {
        version: included.body.plan.version,
        hash: included.body.plan.hash,
    });
    const tasks = approved.body.plan.tasks;
    expect(tasks).toHaveLength(7);
    expect(byTitle(tasks, "Interview five teams that stalled at bank connection").status).toBe(
        "todo"
    );
    expect(byTitle(tasks, "Summarize where stalled teams drop off").status).toBe("queued");
    expect(byTitle(tasks, "Compare SSO vendor pricing").status).toBe("queued");
    expect((await plan(id)).carryover).toEqual([]);

    // Wake the agent: queued → running, then running → submitted.
    await call("planning/agents/research-analyst/heartbeat", "POST", {});
    let status = (await call<VantageAgentStatus>("planning/agents/research-analyst/heartbeat"))
        .body;
    expect(status.currentTasks.map(task => task.title)).toEqual([
        "Summarize where stalled teams drop off",
    ]);
    expect(status.lastHeartbeat).toBe("2026-12-09T12:00:00.000Z");
    await call("planning/agents/research-analyst/heartbeat", "POST", {});
    const submitted = byTitle(
        (await plan(id)).plan!.tasks,
        "Summarize where stalled teams drop off"
    );
    expect(submitted.status).toBe("submitted");
    const accepted = await call(`planning/tasks/${submitted.id}/action`, "POST", {
        action: "accept",
        expectedVersion: submitted.version,
    });
    expect(accepted.status).toBe(200);
    status = (await call<VantageAgentStatus>("planning/agents/research-analyst/heartbeat")).body;
    expect(status.recentOutcomes[0]).toMatchObject({ status: "completed" });
});

test("an edit clears approval and puts live work back to proposed", async () => {
    seedPreview({ state: "work", fail: [] });
    const id = await thisWeeksReview();
    const before = (await plan(id)).plan!;
    expect(before.approvedVersion).toBe(before.version);
    const todo = byTitle(before.tasks, "Replace the growth claim in the investor deck");
    const edited = await call(`planning/tasks/${todo.id}`, "PATCH", {
        expectedVersion: todo.version,
        priority: "high",
    });
    expect(edited.status).toBe(200);
    const after = (await plan(id)).plan!;
    expect(after.approvedVersion).toBeNull();
    expect(
        byTitle(after.tasks, "Draft one signup definition and explain the 162 vs 149 gap")
    ).toMatchObject({
        status: "proposed",
    });
    expect(byTitle(after.tasks, "Ask Acme for the date they decide on the rollout").status).toBe(
        "completed"
    );
});

test("work and states draw the boards' statuses; answers and stalled runs resume", async () => {
    seedPreview({ state: "states", fail: [] });
    const id = await thisWeeksReview();
    const tasks = (await plan(id)).plan!.tasks;
    expect(new Set(tasks.map(task => task.status))).toEqual(
        new Set([
            "todo",
            "submitted",
            "waiting_input",
            "running",
            "completed",
            "queued",
            "failed",
            "blocked",
            "cancelled",
        ])
    );
    const question = tasks.find(task => task.status === "waiting_input")!;
    expect(
        (
            await call(`planning/tasks/${question.id}/question`, "POST", {
                expectedVersion: question.version,
                answer: "Time to ship.",
            })
        ).status
    ).toBe(200);
    const stalled = byTitle(tasks, "Estimate the cost of a second bank provider");
    expect(
        (
            await call(`planning/tasks/${stalled.id}/action`, "POST", {
                action: "run",
                expectedVersion: stalled.version,
            })
        ).status
    ).toBe(200);
    const live = byTitle(tasks, "Draft one signup definition and explain the 162 vs 149 gap");
    expect(
        (
            await call(`planning/tasks/${live.id}/action`, "POST", {
                action: "run",
                expectedVersion: live.version,
            })
        ).status
    ).toBe(409);
});

test("failures and the empty and setup weeks", async () => {
    seedPreview({ state: "work", fail: ["plan", "heartbeat", "settings"] });
    const id = await thisWeeksReview();
    expect((await call(`planning/reviews/${id}/plan`)).status).toBe(500);
    expect((await call("planning/agents/research-analyst/heartbeat")).status).toBe(500);
    expect((await call("planning/settings")).status).toBe(500);

    seedPreview({ state: "plan", fail: ["save"] });
    const saving = (await plan(await thisWeeksReview())).plan!;
    expect(
        (
            await call(`planning/reviews/${saving.reviewId}/plan/approve`, "POST", {
                version: saving.version,
                hash: saving.hash,
            })
        ).status
    ).toBe(503);

    seedPreview({ state: "empty", fail: [] });
    const empty = await call<{ activeId: string | null }>("reviews?weekStart=2026-12-07");
    expect(empty.body.activeId).toBeNull();

    seedPreview({ state: "setup", fail: [] });
    const setup = await call<{ policy: { architecture_document_id: string | null } }>(
        "reviews/context"
    );
    expect(setup.body.policy.architecture_document_id).toBeNull();
    expect((await call<{ runs: unknown[] }>("reviews")).body.runs).toEqual([]);
    expect((await call<{ commitments: unknown[] }>("commitments")).body.commitments).toEqual([]);
    expect(JSON.stringify((await call("evidence")).body)).not.toContain("Northwind");
});

test("topics you follow: listed, added and changed against their revision", async () => {
    seedPreview({ state: "decide", fail: [] });
    type Topic = { id: string; title: string; status: string; revision: number; watches: string[] };
    const list = async () =>
        (
            await call<{ topics: Topic[]; documents: { id: string }[]; canEdit: boolean }>(
                "reviews/context/topics"
            )
        ).body;
    const first = await list();
    expect(first.topics.map(t => `${t.title}:${t.status}`)).toEqual([
        "Activation:active",
        "Acme rollout:active",
        "Pricing-page default:closed",
    ]);
    expect(first.documents.map(d => d.id)).toEqual(["101", "102", "103", "104"]);
    expect(first.canEdit).toBe(true);

    const fields = {
        openQuestions: [],
        decisionChangers: [],
        keywords: [],
        people: [],
        metrics: [],
    };
    const added = await call("reviews/context/topics", "POST", {
        ...fields,
        title: "Hiring",
        status: "active",
        watches: ["101"],
    });
    expect(added.status).toBe(200);
    expect((await list()).topics).toHaveLength(4);
    expect(
        (
            await call("reviews/context/topics", "POST", {
                ...fields,
                title: "x",
                status: "active",
                watches: ["999"],
            })
        ).status
    ).toBe(400);

    const closed = first.topics[2]!;
    const reopen = { ...fields, title: closed.title, status: "active", watches: [], id: closed.id };
    expect(
        (await call("reviews/context/topics", "PATCH", { ...reopen, expectedRevision: 1 })).status
    ).toBe(200);
    // A form opened before that change conflicts instead of overwriting it.
    const stale = await call<{ error: string }>("reviews/context/topics", "PATCH", {
        ...reopen,
        status: "closed",
        expectedRevision: 1,
    });
    expect(stale).toEqual({ status: 409, body: { error: "stale_personal_topic" } });
    expect((await list()).topics.find(t => t.id === closed.id)).toMatchObject({
        status: "active",
        revision: 2,
    });

    seedPreview({ state: "setup", fail: [] });
    expect((await list()).topics).toEqual([]);
});

test("save fails every change, briefs' settings included; agents can be none", async () => {
    seedPreview({ state: "decide", fail: ["save"] });
    const role = await call<{ error: string }>("reviews/context/role", "PATCH", {
        expectedVersion: 0,
        role: null,
    });
    expect(role).toEqual({ status: 503, body: { error: "review_unavailable" } });
    expect((await call("reviews/context/topics")).status).toBe(200);
    expect((await call("planning/settings", "PUT", { goals: [], personaIds: [] })).status).toBe(
        503
    );

    seedPreview({ state: "plan", fail: ["agents"] });
    const settings = await call<{ personas: unknown[]; personaIds: string[] }>("planning/settings");
    expect(settings.body).toMatchObject({ personas: [], personaIds: [] });
    const tasks = (await plan(await thisWeeksReview())).plan!.tasks;
    expect(tasks.every(task => task.assigneeType === "owner")).toBe(true);
});
