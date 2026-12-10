/** @jest-environment jsdom */
import React from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { renderWithLocale } from "~/i18n/testing/render";
import { ThisWeekScreen } from "~/app/employer/tools/vantage/_screens/ThisWeekScreen";
import { V2SettingsPanel } from "~/app/employer/tools/vantage/_components/V2SettingsPanel";
import { useWeeklyReviewData } from "~/app/employer/tools/vantage/_lib/useWeeklyReviewData";
import { v2Api, type V2Plan } from "~/app/employer/tools/vantage/v2-api";
import { VantageApiError } from "~/app/employer/tools/vantage/api";

jest.mock("~/app/employer/tools/vantage/v2-api", () => ({
    v2Api: {
        settings: jest.fn(),
        plan: jest.fn(),
        approve: jest.fn(),
        create: jest.fn(),
        edit: jest.fn(),
        remove: jest.fn(),
        action: jest.fn(),
        saveSettings: jest.fn(),
        includeCarryover: jest.fn(),
        answer: jest.fn(),
    },
}));
jest.mock("~/components/tool-app/nav", () => ({ useOptionalToolNav: () => null }));
jest.mock("~/app/employer/tools/vantage/_lib/useWeeklyReviewData", () => ({
    useWeeklyReviewData: jest.fn(),
}));
// The agent cards read their heartbeat over fetch; here they only say who they are.
jest.mock("~/app/employer/tools/vantage/_components/look/AgentCard", () => ({
    AgentCard: ({ name, extra = [] }: any) => (
        <div>
            <p>{name}</p>
            {extra.map((row: any) => (
                <p key={row.label}>
                    {row.label}: {row.value}
                </p>
            ))}
        </div>
    ),
}));
// The passage viewer fetches; here it says which source was opened.
jest.mock("~/app/employer/tools/vantage/_components/ReviewCitationDialog", () => ({
    ReviewCitationDialog: ({ reference }: any) =>
        reference ? <p>Inspecting {reference}</p> : null,
}));

const topic = {
    id: "topic",
    title: "Choose an option",
    decisionQuestion: "Which option?",
    recommendation: null,
    facts: [],
    conflicts: [],
    unknowns: [],
    whyItMatters: "Why",
    whyNow: "Now",
    rationale: "Reason",
    proposedNextStep: "Next",
    proposedOwner: null,
    proposedDue: null,
    helpRequested: null,
};
const review: any = {
    id: "review-1",
    version: 2,
    evidence: {},
    decisions: [
        {
            topicId: "topic",
            decision: "Compare the two options",
            version: 1,
            recordedAt: "2026-11-16T10:00:00Z",
        },
    ],
    report: {
        headline: "Compare before you commit",
        brief: "Brief",
        summary: "",
        keyFigures: [],
        topics: [topic],
    },
};
let data: any;
let plan: V2Plan;
const approved = (value: V2Plan): V2Plan => ({
    ...value,
    approvedVersion: value.version,
    approvedHash: value.hash,
});
const renderWeek = (locale: "en" | "zh-CN" = "en") =>
    renderWithLocale(<ThisWeekScreen week="2026-11-16" />, locale);
const strip = () => within(screen.getByRole("list", { name: "The week, step by step" }));
/** Opens a … menu from the keyboard and picks an item. */
async function menu(label: string, item: string) {
    fireEvent.keyDown(screen.getByRole("button", { name: label }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}
const originalResizeObserver = globalThis.ResizeObserver;
beforeAll(() => {
    // Radix measures its menus; jsdom has no ResizeObserver.
    globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});
afterAll(() => {
    globalThis.ResizeObserver = originalResizeObserver;
});
beforeEach(() => {
    jest.resetAllMocks();
    plan = {
        id: "plan-1",
        reviewId: review.id,
        version: 3,
        hash: "hash-three",
        approvedVersion: null,
        approvedHash: null,
        discarded: [],
        tasks: [
            {
                id: "task",
                parentId: null,
                topicId: "topic",
                title: "Compare options",
                description: "Review the options",
                acceptanceCriterion: "Compare both options",
                priority: "medium",
                assigneeType: "owner",
                assigneeId: "me",
                status: "proposed",
                version: 2,
                refs: [],
                provenance: "proposal",
            },
        ],
    };
    data = {
        enabled: true,
        loading: false,
        contextLoading: false,
        ready: true,
        review,
        context: {
            canConfigure: true,
            policy: { architecture_document_id: "1" },
            documents: [],
            v2Enabled: true,
        },
        roleContext: { canEdit: true },
        generation: {
            running: false,
            stage: null,
            failedStage: null,
            error: null,
            complete: false,
            startedAt: null,
            visitedStages: [],
        },
        runs: [
            {
                id: review.id,
                status: "accepted",
                review_version: 2,
                created_at: "2026-11-16T09:00:00Z",
            },
        ],
        generate: jest.fn(),
        reload: jest.fn(),
        reloadContext: jest.fn(),
        recordDecision: jest.fn(),
        selectReport: jest.fn(),
    };
    (useWeeklyReviewData as jest.Mock).mockImplementation(() => data);
    jest.mocked(v2Api.settings).mockResolvedValue({
        goals: ["Reduce churn"],
        personaIds: [],
        personas: [],
    });
    jest.mocked(v2Api.plan).mockImplementation(async () => ({ plan }));
    jest.mocked(v2Api.approve).mockResolvedValue({});
    jest.mocked(v2Api.action).mockResolvedValue({});
});

test("the week opens on Decide until every topic is decided, and Create the plan moves to the plan", async () => {
    data.review = { ...review, decisions: [] };
    let created = false;
    jest.mocked(v2Api.plan).mockImplementation(async () => ({ plan: created ? plan : null }));
    jest.mocked(v2Api.create).mockImplementation(async () => {
        created = true;
        return { plan };
    });
    renderWeek();
    expect(await screen.findByText("No plan yet")).toBeVisible();
    expect(strip().getByRole("button", { name: /Decide/ })).toHaveAttribute("aria-pressed", "true");
    expect(strip().getByRole("button", { name: /Plan/ })).toHaveTextContent("Not yet");
    fireEvent.click(screen.getByRole("button", { name: "Create the plan" }));
    expect(await screen.findByRole("button", { name: "Edit task: Compare options" })).toBeVisible();
    expect(v2Api.create).toHaveBeenCalledWith("review-1");
    expect(strip().getByRole("button", { name: /Plan/ })).toHaveAttribute("aria-pressed", "true");
    expect(strip().getByRole("button", { name: /Plan/ })).toHaveTextContent(
        "1 taskNeeds your approval"
    );
});

test("proposed tasks sit under their decision's topic and edit in place", async () => {
    renderWeek();
    const edit = await screen.findByRole("button", { name: "Edit task: Compare options" });
    expect(strip().getByRole("button", { name: /Plan/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: /Choose an option/ })).toBeVisible();
    expect(screen.getByText("Done when: Compare both options")).toBeVisible();
    expect(screen.getByText("No source cited")).toBeVisible();
    expect(screen.getByRole("button", { name: "Remove task: Compare options" })).toBeEnabled();
    expect(screen.getByText(/all for you\. Nothing runs until you approve\./)).toHaveTextContent(
        "You decided this week’s topic. 1 task, all for you. Nothing runs until you approve."
    );
    fireEvent.click(edit);
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Compare options");
    expect(screen.getByRole("textbox", { name: "Details" })).toHaveValue("Review the options");
    expect(screen.getByRole("textbox", { name: "Done when" })).toHaveValue("Compare both options");
    expect(screen.getByRole("radio", { name: "Medium" })).toHaveAttribute("data-state", "on");
    expect(screen.getByRole("button", { name: "Save task" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "Task" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Your long-term goals" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save goals and agents" })).not.toBeInTheDocument();
});

test("Change decision on a topic group reopens that decision with its text", async () => {
    renderWeek();
    fireEvent.click(
        await screen.findByRole("button", { name: "Change decision: Choose an option" })
    );
    expect(strip().getByRole("button", { name: /Decide/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("textbox", { name: "Your decision" })).toHaveValue(
        "Compare the two options"
    );
    expect(data.recordDecision).not.toHaveBeenCalled();
});

test("a carried task names the week and topic it came from, not this week's topic", async () => {
    plan.tasks[0] = {
        ...plan.tasks[0]!,
        originReviewId: "prior-review",
        originWeek: "2026-11-23",
        originTopicTitle: "Prior customer renewal",
    };
    renderWeek();
    await screen.findByRole("button", { name: "Edit task: Compare options" });
    expect(screen.getByRole("heading", { name: "Carried-over tasks" })).toBeVisible();
    expect(screen.getByText(/^Prior customer renewal · from the week of Nov 23/)).toBeVisible();
    expect(screen.queryByRole("heading", { name: /Choose an option/ })).not.toBeInTheDocument();
});

test("the owner answers a waiting task through the versioned question endpoint", async () => {
    plan = approved(plan);
    plan.tasks[0] = {
        ...plan.tasks[0]!,
        status: "waiting_input",
        assigneeType: "persona",
        question: "Which period?",
    };
    jest.mocked(v2Api.answer).mockResolvedValue({});
    renderWeek();
    expect(await screen.findByText("Which period?")).toBeVisible();
    expect(strip().getByRole("button", { name: /Work/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/waits for you/)).toHaveTextContent(
        "1 task waits for you: a question."
    );
    const send = screen.getByRole("button", { name: "Answer and resume" });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), {
        target: { value: "This week" },
    });
    fireEvent.click(send);
    await waitFor(() =>
        expect(v2Api.answer).toHaveBeenCalledWith(
            expect.objectContaining({ id: "task", version: 2 }),
            "This week"
        )
    );
});

test("last week's tasks stay read-only while the owner includes and removes the same task ID", async () => {
    const task = {
        ...plan.tasks[0]!,
        id: "previous-task",
        title: "Previous comparison",
        status: "failed" as const,
    };
    const item = {
        task,
        sourcePlanId: "previous-plan",
        sourceReviewId: "previous-review",
        sourceWeek: "2026-11-23",
        included: false,
    };
    jest.mocked(v2Api.plan).mockImplementation(async () => ({ plan, carryover: [item] }));
    jest.mocked(v2Api.includeCarryover).mockImplementation(async (_plan, change) => {
        plan = {
            ...plan,
            version: plan.version + 1,
            hash: "changed-hash",
            includedCarryover:
                "included" in change && change.included
                    ? [{ ...item, taskId: task.id, taskVersion: task.version }]
                    : [],
        };
        return {};
    });
    renderWeek();
    expect(await screen.findByText("Previous comparison")).toBeVisible();
    expect(screen.getByText(/^Week of Nov 23.* · could not finish$/)).toBeVisible();
    const details = screen.getByRole("button", { name: "Carryover details" });
    expect(details).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(details);
    expect(screen.getByText(/Brief ID/)).toHaveTextContent(
        "Brief ID previous-review · Task ID previous-task"
    );
    expect(
        screen.queryByRole("button", { name: "Edit task: Previous comparison" })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Include in this plan" }));
    await screen.findByRole("button", { name: "Remove from this plan" });
    expect(v2Api.includeCarryover).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ version: 3 }),
        { taskId: "previous-task", included: true }
    );
    expect(screen.getByText(/^From the week of Nov 23.* · could not finish$/)).toBeVisible();
    expect(
        screen.queryByRole("button", { name: "Edit task: Previous comparison" })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove from this plan" }));
    await screen.findByRole("button", { name: "Include in this plan" });
    expect(v2Api.includeCarryover).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ version: 4 }),
        { taskId: "previous-task", included: false }
    );
});

test("same-topic overlaps warn on both tasks and only the owner chooses which to remove", async () => {
    data.review = {
        ...review,
        decisions: [{ ...review.decisions[0], topicId: "topic-1" }],
        report: { ...review.report, topics: [{ ...topic, id: "topic-1" }] },
    };
    plan.tasks[0]!.topicId = "topic-1";
    const previous = {
        ...plan.tasks[0]!,
        id: "previous-task",
        topicId: "topic-0",
        title: "Compare both options",
        status: "failed" as const,
    };
    const item = {
        task: previous,
        sourcePlanId: "previous-plan",
        sourceReviewId: "previous-review",
        sourceWeek: "2026-11-23",
        topicTitle: "Choose an option",
        included: true,
    };
    plan.includedCarryover = [{ ...item, taskId: previous.id, taskVersion: previous.version }];
    jest.mocked(v2Api.plan).mockImplementation(async () => ({
        plan,
        carryover: [
            item,
            {
                ...item,
                topicTitle: "Another decision",
                task: { ...previous, id: "unrelated", topicId: "topic-1" },
            },
        ],
    }));
    jest.mocked(v2Api.remove).mockImplementation(async () => {
        plan = { ...plan, tasks: [] };
        return {};
    });
    renderWeek();
    const candidate = await screen.findByText(/May overlap with .Compare options./);
    const proposal = screen
        .getByRole("button", { name: "Edit task: Compare options" })
        .closest("li")!;
    expect(within(proposal).getByText(/May overlap with .Compare both options./)).toBeVisible();
    expect(candidate).toBeVisible();
    expect(screen.getAllByText(/May overlap with/)).toHaveLength(2);
    expect(v2Api.includeCarryover).not.toHaveBeenCalled();
    expect(v2Api.remove).not.toHaveBeenCalled();
    fireEvent.click(within(proposal).getByRole("button", { name: "Remove task: Compare options" }));
    expect(screen.getByRole("dialog", { name: "Remove this task?" })).toHaveTextContent(
        "“Compare options” leaves the plan, and the plan needs your approval again."
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove task" }));
    await waitFor(() => expect(screen.queryByText(/May overlap with/)).not.toBeInTheDocument());
    expect(v2Api.remove).toHaveBeenCalledWith(expect.objectContaining({ id: "task" }));
    expect(v2Api.includeCarryover).not.toHaveBeenCalled();
});

test("carried source refs do not open the current brief's source inspector", async () => {
    plan = {
        ...plan,
        tasks: [
            {
                ...plan.tasks[0]!,
                originReviewId: "previous-review",
                originWeek: "2026-11-23",
                refs: ["source:old"],
                provenance: "grounded",
            },
        ],
    };
    renderWeek();
    expect(await screen.findByRole("heading", { name: "Carried-over tasks" })).toBeVisible();
    expect(screen.getByText("Supporting evidence belongs to the original brief.")).toBeVisible();
    expect(screen.getByText(/^From the week of Nov 23/)).toBeVisible();
    const row = screen.getByRole("button", { name: "Edit task: Compare options" }).closest("li")!;
    // Carryover details, edit and remove: no chip for the old brief's source.
    expect(within(row).getAllByRole("button")).toHaveLength(3);
    expect(screen.queryByText(/Inspecting/)).not.toBeInTheDocument();
});

test("an inaccessible selection must be cleared before approval", async () => {
    let unavailableCarryoverCount = 1;
    jest.mocked(v2Api.plan).mockImplementation(async () => ({ plan, unavailableCarryoverCount }));
    jest.mocked(v2Api.includeCarryover).mockImplementation(async () => {
        unavailableCarryoverCount = 0;
        return {};
    });
    renderWeek();
    const clear = await screen.findByRole("button", { name: "Remove inaccessible tasks" });
    const approve = screen.getByRole("button", { name: "Approve the plan" });
    expect(approve).toBeDisabled();
    fireEvent.click(clear);
    await waitFor(() => expect(approve).toBeEnabled());
    expect(v2Api.includeCarryover).toHaveBeenCalledWith(plan, { clearUnavailable: true });
});

test("queued sweep retries show localized automatic recovery status", async () => {
    plan = approved({
        ...plan,
        tasks: [
            {
                ...plan.tasks[0]!,
                assigneeType: "persona",
                status: "queued",
                reason: "task_retrying_automatically",
            },
        ],
    });
    renderWeek("zh-CN");
    expect(await screen.findByText(/正在自动重试/)).toBeVisible();
});

test("approval binds the exact displayed version and hash, and a stale approval reloads without replay", async () => {
    jest.mocked(v2Api.approve).mockRejectedValueOnce(new VantageApiError("stale_plan", 409, null));
    renderWeek();
    const approve = await screen.findByRole("button", { name: "Approve the plan" });
    expect(v2Api.approve).not.toHaveBeenCalled();
    fireEvent.click(approve);
    await screen.findByText(/This plan changed/);
    expect(v2Api.approve).toHaveBeenCalledTimes(1);
    expect(v2Api.approve).toHaveBeenCalledWith(
        expect.objectContaining({ version: 3, hash: "hash-three" })
    );
    expect(v2Api.plan).toHaveBeenCalledTimes(2);
    expect(strip().getByRole("button", { name: /Plan/ })).toHaveAttribute("aria-pressed", "true");
});

test("Plan details in the … menu shows the exact version's hash", async () => {
    renderWeek();
    await screen.findByRole("button", { name: "Approve the plan" });
    expect(screen.getByText("Version 3")).toBeVisible();
    await menu("More: refresh the plan, plan details", "Plan details");
    expect(screen.getByText(/Plan details: hash/)).toHaveTextContent(
        "Plan details: hash hash-three. Approval binds this exact version."
    );
});

test.each(["initial load", "approval", "manual refresh", "stale-plan refresh"])(
    "%s explains that an incomplete source snapshot requires regeneration",
    async path => {
        const guidance =
            "This saved brief can no longer be opened. Generate a new brief to continue.";
        const regeneration = new VantageApiError(
            "source_snapshot_regeneration_required",
            409,
            null
        );
        if (path === "initial load") jest.mocked(v2Api.plan).mockRejectedValueOnce(regeneration);
        if (path === "approval") jest.mocked(v2Api.approve).mockRejectedValueOnce(regeneration);
        if (path === "stale-plan refresh")
            jest.mocked(v2Api.approve).mockRejectedValueOnce(
                new VantageApiError("stale_plan", 409, null)
            );
        renderWeek();
        if (path !== "initial load") {
            const approve = await screen.findByRole("button", { name: "Approve the plan" });
            if (path !== "approval") jest.mocked(v2Api.plan).mockRejectedValueOnce(regeneration);
            if (path === "manual refresh")
                await menu("More: refresh the plan, plan details", "Refresh plan");
            else fireEvent.click(approve);
        }
        expect(await screen.findByText(guidance)).toBeVisible();
        expect(
            screen.queryByRole("button", { name: "Edit task: Compare options" })
        ).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Create the plan" })).not.toBeInTheDocument();
        expect(v2Api.approve).toHaveBeenCalledTimes(
            path === "approval" || path === "stale-plan refresh" ? 1 : 0
        );
        expect(v2Api.plan).toHaveBeenCalledTimes(
            path === "initial load" || path === "approval" ? 1 : 2
        );
    }
);

test("an unsaved edit blocks approval", async () => {
    renderWeek();
    fireEvent.click(await screen.findByRole("button", { name: "Edit task: Compare options" }));
    expect(screen.getByRole("button", { name: "Approve the plan" })).toBeEnabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Task" }), {
        target: { value: "New title" },
    });
    expect(screen.getByRole("button", { name: "Approve the plan" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save task" })).toBeEnabled();
});

test("approval moves the week to its work, and completion shows the saved note", async () => {
    jest.mocked(v2Api.approve).mockImplementation(async () => {
        plan = {
            ...plan,
            approvedVersion: 3,
            approvedHash: "hash-three",
            tasks: [{ ...plan.tasks[0]!, status: "todo", version: 3 }],
        };
        return {};
    });
    jest.mocked(v2Api.action).mockImplementation(async (_task, _action, result) => {
        plan = { ...plan, tasks: [{ ...plan.tasks[0]!, status: "completed", version: 4, result }] };
        return {};
    });
    renderWeek();
    fireEvent.click(await screen.findByRole("button", { name: "Approve the plan" }));
    expect(await screen.findByText("To do")).toBeVisible();
    expect(strip().getByRole("button", { name: /Work/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/yours to do/)).toHaveTextContent("1 task is yours to do.");
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));
    const done = screen.getByRole("button", { name: "Mark done" });
    expect(done).toBeDisabled();
    const note = screen.getByRole("textbox", { name: "Completion notes" });
    fireEvent.change(note, { target: { value: "  " } });
    expect(done).toBeDisabled();
    fireEvent.change(note, { target: { value: "  Compared both options  " } });
    fireEvent.click(done);
    expect(await screen.findByText("Your note: Compared both options")).toBeVisible();
    expect(v2Api.action).toHaveBeenCalledWith(
        expect.objectContaining({ id: "task", version: 3 }),
        "complete",
        "Compared both options"
    );
    expect(screen.getByText("Done")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Mark done" })).not.toBeInTheDocument();
    expect(
        screen.queryByRole("button", { name: "More: cancel this task" })
    ).not.toBeInTheDocument();
});

test("an approved owner cancels a to-do task from its … menu without a note", async () => {
    plan = approved(plan);
    plan.tasks[0]!.status = "todo";
    jest.mocked(v2Api.action).mockImplementation(async () => {
        plan = { ...plan, tasks: [{ ...plan.tasks[0]!, status: "cancelled", version: 3 }] };
        return {};
    });
    renderWeek("zh-CN");
    expect(await screen.findByText("待办")).toBeVisible();
    expect(screen.getByRole("button", { name: "标记为已完成" })).toBeEnabled();
    await menu("更多：取消这项任务", "取消任务");
    expect(await screen.findByText("已取消")).toBeVisible();
    expect(v2Api.action).toHaveBeenCalledWith(
        expect.objectContaining({ id: "task", version: 2 }),
        "cancel",
        undefined
    );
    expect(screen.queryByRole("button", { name: "标记为已完成" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "更多：取消这项任务" })).not.toBeInTheDocument();
});

test("a task action 503 asks for a manual refresh without replaying the change", async () => {
    plan = approved(plan);
    plan.tasks[0]!.status = "todo";
    jest.mocked(v2Api.action).mockRejectedValueOnce(
        new VantageApiError("review_temporarily_unavailable", 503, null)
    );
    renderWeek();
    fireEvent.click(await screen.findByRole("button", { name: "Mark done" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Completion notes" }), {
        target: { value: "Compared both options" },
    });
    const complete = screen.getByRole("button", { name: "Mark done" });
    fireEvent.click(complete);
    expect(
        await screen.findByText(
            "The plan is temporarily unavailable. Refresh the plan to check whether your change was saved before trying again."
        )
    ).toBeVisible();
    expect(complete).toBeDisabled();
    expect(v2Api.action).toHaveBeenCalledTimes(1);
    expect(v2Api.plan).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Refresh plan" }));
    await waitFor(() => expect(complete).toBeEnabled());
    expect(v2Api.plan).toHaveBeenCalledTimes(2);
    expect(v2Api.action).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Completion notes" })).toHaveValue(
        "Compared both options"
    );
    fireEvent.click(complete);
    await waitFor(() => expect(v2Api.action).toHaveBeenCalledTimes(2));
});

test("editing an approved task's criterion withdraws approval after the server reloads", async () => {
    plan = approved(plan);
    plan.tasks[0]!.status = "todo";
    jest.mocked(v2Api.edit).mockImplementation(async () => {
        plan = {
            ...plan,
            version: 4,
            hash: "hash-four",
            approvedVersion: null,
            approvedHash: null,
            tasks: plan.tasks.map(task =>
                task.id === "task"
                    ? {
                          ...task,
                          version: 3,
                          status: "proposed",
                          acceptanceCriterion: "Document the trade-offs",
                      }
                    : task
            ),
        };
        return {};
    });
    renderWeek();
    await screen.findByText("To do");
    fireEvent.click(screen.getByRole("button", { name: "Change the plan" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit task: Compare options" }));
    const criterion = screen.getByRole("textbox", { name: "Done when" });
    expect(criterion).toBeEnabled();
    fireEvent.change(criterion, { target: { value: "Document the trade-offs" } });
    // The task's own buttons wait for its unsaved edit, on the Work stage too.
    fireEvent.click(strip().getByRole("button", { name: /Work/ }));
    expect(screen.getByRole("button", { name: "Mark done" })).toBeDisabled();
    fireEvent.click(strip().getByRole("button", { name: /Plan/ }));
    expect(screen.getByRole("textbox", { name: "Done when" })).toHaveValue(
        "Document the trade-offs"
    );
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    expect(await screen.findByText("Version 4")).toBeVisible();
    expect(v2Api.edit).toHaveBeenCalledWith(
        expect.objectContaining({ version: 2 }),
        expect.objectContaining({ acceptanceCriterion: "Document the trade-offs" })
    );
    expect(screen.getByText("Done when: Document the trade-offs")).toBeVisible();
    expect(screen.getByRole("button", { name: "Approve the plan" })).toBeEnabled();
});

test("a member reads the plan but cannot change it, and Chinese controls render for the owner", async () => {
    data.roleContext = { canEdit: false };
    const member = renderWeek("zh-CN");
    expect(await screen.findByText("Compare options")).toBeVisible();
    expect(screen.queryByRole("button", { name: "批准计划" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /编辑任务/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /移除任务/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存目标与智能体" })).not.toBeInTheDocument();
    member.unmount();
    data.roleContext = { canEdit: true };
    renderWeek("zh-CN");
    expect(await screen.findByRole("button", { name: "批准计划" })).toBeEnabled();
});

test("editing an agent's criterion asks the owner to choose the kind of work before saving", async () => {
    plan.tasks[0] = {
        ...plan.tasks[0]!,
        workType: "analysis",
        assigneeType: "persona",
        assigneeId: "agent",
    };
    jest.mocked(v2Api.settings).mockResolvedValue({
        goals: [],
        personaIds: ["agent"],
        personas: [{ id: "agent", name: "Analyst", role: "Research lead" }],
    });
    renderWeek();
    expect(await screen.findByText("On approval: 1 task")).toBeVisible();
    expect(screen.getByText("Analyst · Analysis")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Edit task: Compare options" }));
    expect(screen.getByRole("combobox", { name: "Who does it" })).toHaveTextContent("Analyst");
    fireEvent.change(screen.getByRole("textbox", { name: "Done when" }), {
        target: { value: "Compare the risks using the frozen brief." },
    });
    expect(screen.getByRole("button", { name: "Save task" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Kind of work" })).toHaveTextContent(
        "Choose a work type"
    );
    expect(
        screen.getByText("Choose the read-only work that satisfies this acceptance criterion.")
    ).toBeVisible();
    expect(v2Api.edit).not.toHaveBeenCalled();
});

test("saving one task keeps another task's unsaved edit", async () => {
    plan.tasks.push({ ...plan.tasks[0]!, id: "sibling", title: "Second task" });
    jest.mocked(v2Api.edit).mockImplementation(async () => {
        plan = {
            ...plan,
            version: 4,
            hash: "hash-four",
            tasks: plan.tasks.map(task =>
                task.id === "task" ? { ...task, version: 3, title: "Saved first task" } : task
            ),
        };
        return {};
    });
    renderWeek();
    fireEvent.click(await screen.findByRole("button", { name: "Edit task: Compare options" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit task: Second task" }));
    const titles = screen.getAllByRole("textbox", { name: "Task" });
    fireEvent.change(titles[0]!, { target: { value: "Saved first task" } });
    fireEvent.change(titles[1]!, { target: { value: "Unsaved sibling draft" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Save task" })[0]!);
    expect(await screen.findByText("Version 4")).toBeVisible();
    expect(screen.getByText("Saved first task")).toBeVisible();
    expect(screen.getByDisplayValue("Unsaved sibling draft")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve the plan" })).toBeDisabled();
});

test("a degraded brief and a safe task failure stay visible, with Try again", async () => {
    plan = approved({
        ...plan,
        tasks: plan.tasks.map(task =>
            task.id === "task"
                ? {
                      ...task,
                      assigneeType: "persona",
                      assigneeId: "agent",
                      status: "failed",
                      reason: "task_provider_unavailable",
                      result: "Partial comparison",
                  }
                : task
        ),
    });
    data.review = {
        ...review,
        evidence: { topicRetrieval: { degradation: { reason: "provider" } } },
    };
    renderWeek();
    expect(
        await screen.findByText("The agent provider is unavailable. Try again later.")
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Compare options" }));
    expect(screen.getByText("Partial comparison")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
        expect(v2Api.action).toHaveBeenCalledWith(
            expect.objectContaining({ id: "task", version: 2 }),
            "run",
            undefined
        )
    );
    fireEvent.click(strip().getByRole("button", { name: /Plan/ }));
    expect(screen.getByText(/Some topic research was unavailable/)).toBeVisible();
});

test("an agent's typed result shows its findings with sources and open questions; unknown reasons stay private", async () => {
    plan = approved({
        ...plan,
        tasks: plan.tasks.map(task =>
            task.id === "task"
                ? {
                      ...task,
                      assigneeType: "persona",
                      status: "submitted",
                      reason: "unrecognized-internal-detail",
                      latestAttempt: {
                          id: "attempt-1",
                          number: 2,
                          status: "submitted",
                          leaseUntil: null,
                      },
                      structuredResult: {
                          summary: "A comparison draft",
                          claims: [{ text: "Vendor A supports SSO", refs: ["doc:1@v1"] }],
                          unknowns: ["What is the renewal price?"],
                          disposition: "ready_for_review",
                      },
                  }
                : task
        ),
    });
    renderWeek();
    expect(await screen.findByText("A comparison draft")).toBeVisible();
    expect(screen.getByText("Vendor A supports SSO")).toBeVisible();
    expect(screen.getByText(/What is the renewal price\?/)).toBeVisible();
    expect(screen.getByText("Agent finished a draft")).toBeVisible();
    expect(screen.queryByText(/unrecognized-internal-detail/)).not.toBeInTheDocument();
    expect(screen.queryByText(/could not finish/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept result" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Request rework" })).toBeEnabled();
    fireEvent.click(
        within(screen.getByText("Vendor A supports SSO").closest("li")!).getByRole("button")
    );
    expect(screen.getByText("Inspecting doc:1@v1")).toBeVisible();
});

test("an accepted result stays visible without asking the owner to review it again", async () => {
    plan = approved({
        ...plan,
        tasks: [
            {
                ...plan.tasks[0]!,
                assigneeType: "persona",
                status: "completed",
                structuredResult: {
                    summary: "A comparison the owner accepted",
                    claims: [],
                    unknowns: [],
                    disposition: "ready_for_review",
                },
            },
        ],
    });
    renderWeek();
    expect(await screen.findByText("Result accepted.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Compare options" }));
    expect(screen.getByText("A comparison the owner accepted")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Accept result" })).not.toBeInTheDocument();
});

test("settings stay collapsed until needed and confirm a successful save", async () => {
    const agent = { id: "agent", name: "Analyst", role: "Research lead" };
    jest.mocked(v2Api.settings).mockResolvedValue({
        goals: ["Reduce churn"],
        personaIds: [],
        personas: [agent],
    });
    jest.mocked(v2Api.saveSettings).mockResolvedValue({
        goals: ["Promote activation"],
        personaIds: [agent.id],
        personas: [agent],
    });
    renderWithLocale(<V2SettingsPanel canEdit />, "en");
    const disclosure = screen.getByRole("button", { name: "Settings" });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(v2Api.settings).not.toHaveBeenCalled();
    fireEvent.click(disclosure);
    const goals = await screen.findByRole("textbox", { name: "Your long-term goals" });
    expect(goals).toHaveValue("Reduce churn");
    fireEvent.change(goals, { target: { value: "  Promote activation\n\n" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Analyst (Research lead)" }));
    fireEvent.click(disclosure);
    expect(screen.queryByRole("textbox", { name: "Your long-term goals" })).not.toBeInTheDocument();
    fireEvent.click(disclosure);
    expect(screen.getByRole("checkbox", { name: "Analyst (Research lead)" })).toBeChecked();
    expect(v2Api.settings).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Settings saved.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save goals and agents" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Settings saved.");
    expect(v2Api.saveSettings).toHaveBeenCalledWith({
        goals: ["Promote activation"],
        personaIds: [agent.id],
    });
    expect(screen.getByRole("textbox", { name: "Your long-term goals" })).toHaveValue(
        "Promote activation"
    );
});

test("Chinese settings confirm the save and respect read-only access", async () => {
    jest.mocked(v2Api.saveSettings).mockResolvedValue({
        goals: ["Reduce churn"],
        personaIds: [],
        personas: [],
    });
    const settings = renderWithLocale(<V2SettingsPanel canEdit={false} />, "zh-CN");
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    const save = await screen.findByRole("button", { name: "保存目标与智能体" });
    expect(save).toBeDisabled();
    expect(v2Api.saveSettings).not.toHaveBeenCalled();
    settings.unmount();
    renderWithLocale(<V2SettingsPanel canEdit />, "zh-CN");
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(await screen.findByRole("button", { name: "保存目标与智能体" }));
    expect(await screen.findByRole("status")).toHaveTextContent("设置已保存。");
});

test("a failed settings save preserves the draft and shows no confirmation", async () => {
    jest.mocked(v2Api.saveSettings).mockRejectedValue(new Error());
    renderWithLocale(<V2SettingsPanel canEdit />, "en");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const goals = await screen.findByRole("textbox", { name: "Your long-term goals" });
    fireEvent.change(goals, { target: { value: "Draft goal" } });
    fireEvent.click(screen.getByRole("button", { name: "Save goals and agents" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save settings.");
    expect(goals).toHaveValue("Draft goal");
    expect(screen.queryByText("Settings saved.")).not.toBeInTheDocument();
});
