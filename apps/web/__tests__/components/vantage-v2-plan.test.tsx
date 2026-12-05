/** @jest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { NextIntlClientProvider } from "next-intl";
import { englishMessages } from "~/i18n/messages";
import { renderWithLocale } from "~/i18n/testing/render";
import { V2PlanPanel } from "~/app/employer/tools/vantage/_components/V2PlanPanel";
import { V2SettingsPanel } from "~/app/employer/tools/vantage/_components/V2SettingsPanel";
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
const review: any = {
    id: "review-1",
    evidence: {},
    report: {
        topics: [{ id: "topic", title: "Choose an option", facts: [], conflicts: [] }],
        keyFigures: [],
    },
};
let plan: V2Plan;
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
    jest.mocked(v2Api.settings).mockResolvedValue({
        goals: ["Reduce churn"],
        personaIds: [],
        personas: [],
    });
    jest.mocked(v2Api.plan).mockImplementation(async () => ({ plan }));
    jest.mocked(v2Api.approve).mockResolvedValue({});
    jest.mocked(v2Api.action).mockResolvedValue({});
});

test("top-level proposals appear as editable tasks under the accepted decision topic", async () => {
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    expect(await screen.findByRole("heading", { name: "Choose an option" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Task title" })).toHaveValue("Compare options");
    expect(screen.getByRole("button", { name: "Remove task" })).toBeEnabled();
    expect(screen.queryByRole("textbox", { name: "Your long-term goals" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save goals and agents" })).not.toBeInTheDocument();
});

test("a carried task uses its originating topic when week-local topic IDs repeat", async () => {
    plan.tasks[0] = {
        ...plan.tasks[0]!,
        originReviewId: "prior-review",
        originWeek: "2026-11-23",
        originTopicTitle: "Prior customer renewal",
    };
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    const card = await screen.findByRole("article", { name: "Compare options" });
    expect(within(card).getByText("Prior customer renewal")).toBeVisible();
    expect(within(card).queryByText("Choose an option")).not.toBeInTheDocument();
});

test("the owner answers a waiting task through the versioned question endpoint", async () => {
    plan.tasks[0] = {
        ...plan.tasks[0]!,
        status: "waiting_input",
        assigneeType: "persona",
        question: "Which period?",
    };
    plan.approvedVersion = plan.version;
    plan.approvedHash = plan.hash;
    jest.mocked(v2Api.answer).mockResolvedValue({});
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    expect(await screen.findByText("Which period?")).toBeVisible();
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

test("prior-week tasks stay read-only while the owner includes and removes the same task ID", async () => {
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
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    expect(await screen.findByText("Previous comparison")).toBeVisible();
    expect(screen.getByText("From week of Nov 23, 2026")).toBeVisible();
    const details = screen.getByText("Carryover details").closest("details");
    expect(details).not.toHaveAttribute("open");
    expect(details).toContainElement(screen.getByText("Brief ID previous-review"));
    expect(details).toContainElement(screen.getByText("Task ID previous-task"));
    expect(screen.getAllByRole("textbox", { name: "Task title" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Include in this plan" }));
    await screen.findByRole("button", { name: "Remove from this plan" });
    expect(v2Api.includeCarryover).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ version: 3 }),
        { taskId: "previous-task", included: true }
    );
    expect(screen.getAllByRole("textbox", { name: "Task title" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove from this plan" }));
    await screen.findByRole("button", { name: "Include in this plan" });
    expect(v2Api.includeCarryover).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ version: 4 }),
        { taskId: "previous-task", included: false }
    );
});

test("same-topic overlaps prompt on both tasks and only the owner chooses which to remove", async () => {
    const current = {
        ...review,
        report: { ...review.report, topics: [{ id: "topic-1", title: "Choose an option" }] },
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
    renderWithLocale(<V2PlanPanel review={current} canEdit onInspect={jest.fn()} />, "en");
    const candidate = await screen.findByText(/May overlap with Compare options/);
    const proposal = screen.getByRole("article", { name: "Compare options" });
    expect(within(proposal).getByText(/May overlap with Compare both options/)).toBeVisible();
    expect(candidate).toBeVisible();
    expect(screen.getAllByText(/May overlap with/)).toHaveLength(2);
    expect(v2Api.includeCarryover).not.toHaveBeenCalled();
    expect(v2Api.remove).not.toHaveBeenCalled();
    fireEvent.click(within(proposal).getByRole("button", { name: "Remove task" }));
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
    const inspect = jest.fn();
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={inspect} />, "en");
    expect(await screen.findByText("Carried-over tasks")).toBeVisible();
    expect(screen.getByText("Supporting evidence belongs to the original brief.")).toBeVisible();
    expect(screen.getByText("From week of Nov 23, 2026")).toBeVisible();
    expect(screen.queryByRole("button", { name: /source:old/ })).not.toBeInTheDocument();
    expect(inspect).not.toHaveBeenCalled();
});

test("an inaccessible selection must be cleared before approval", async () => {
    let unavailableCarryoverCount = 1;
    jest.mocked(v2Api.plan).mockImplementation(async () => ({ plan, unavailableCarryoverCount }));
    jest.mocked(v2Api.includeCarryover).mockImplementation(async () => {
        unavailableCarryoverCount = 0;
        return {};
    });
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    const clear = await screen.findByRole("button", { name: "Remove inaccessible tasks" });
    const approve = screen.getByRole("button", { name: "Approve whole plan" });
    expect(approve).toBeDisabled();
    fireEvent.click(clear);
    await waitFor(() => expect(approve).toBeEnabled());
    expect(v2Api.includeCarryover).toHaveBeenCalledWith(plan, { clearUnavailable: true });
});

test("queued sweep retries show localized automatic recovery status", async () => {
    plan = {
        ...plan,
        tasks: [{ ...plan.tasks[0]!, status: "queued", reason: "task_retrying_automatically" }],
    };
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "zh-CN");
    expect(await screen.findByText(/正在自动重试/)).toBeVisible();
});

test("approval binds exact displayed version/hash and stale approval refreshes without replay", async () => {
    jest.mocked(v2Api.approve).mockRejectedValueOnce(new VantageApiError("stale_plan", 409, null));
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    const approve = await screen.findByRole("button", { name: "Approve whole plan" });
    expect(v2Api.approve).not.toHaveBeenCalled();
    fireEvent.click(approve);
    await screen.findByText(/This plan changed/);
    expect(v2Api.approve).toHaveBeenCalledTimes(1);
    expect(v2Api.approve).toHaveBeenCalledWith(
        expect.objectContaining({ version: 3, hash: "hash-three" })
    );
    expect(v2Api.plan).toHaveBeenCalledTimes(2);
});

test.each(["initial load", "approval", "manual refresh", "stale-plan refresh"])(
    "%s explains that an incomplete source snapshot requires regeneration",
    async path => {
        const guidance =
            "This brief uses an older source snapshot. Regenerate the brief to continue.";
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
        render(
            <NextIntlClientProvider
                locale="en"
                messages={{
                    ...englishMessages,
                    vantage: {
                        ...englishMessages.vantage,
                        weeklyReview: {
                            ...englishMessages.vantage.weeklyReview,
                            errors: {
                                ...englishMessages.vantage.weeklyReview.errors,
                                sourceSnapshotRegenerate: guidance,
                            },
                        },
                    },
                }}
            >
                <V2PlanPanel review={review} canEdit onInspect={jest.fn()} />
            </NextIntlClientProvider>
        );
        if (path !== "initial load") {
            const approve = await screen.findByRole("button", { name: "Approve whole plan" });
            if (path !== "approval") jest.mocked(v2Api.plan).mockRejectedValueOnce(regeneration);
            fireEvent.click(
                path === "manual refresh"
                    ? screen.getByRole("button", { name: "Refresh plan" })
                    : approve
            );
        }
        expect(await screen.findByText(guidance)).toBeVisible();
        expect(screen.queryByRole("textbox", { name: "Task title" })).not.toBeInTheDocument();
        expect(v2Api.approve).toHaveBeenCalledTimes(
            path === "approval" || path === "stale-plan refresh" ? 1 : 0
        );
        expect(v2Api.plan).toHaveBeenCalledTimes(
            path === "initial load" || path === "approval" ? 1 : 2
        );
    }
);

test("unsaved edits block approval and uncited action has no citation chip", async () => {
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    const field = await screen.findByRole("textbox", { name: "Task title" });
    fireEvent.change(field, { target: { value: "New title" } });
    expect(screen.getByRole("button", { name: "Approve whole plan" })).toBeDisabled();
    expect(screen.getByText("Suggested action · no supporting citation")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /source/i })).not.toBeInTheDocument();
});

test("approval makes owner work to do and completion displays the saved note", async () => {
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
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    expect(await screen.findByText("Proposed")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Mark done" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel task" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve whole plan" }));
    expect(await screen.findByText("To do")).toBeVisible();
    const complete = screen.getByRole("button", { name: "Mark done" });
    expect(complete).toBeDisabled();
    const note = screen.getByRole("textbox", { name: "Completion notes" });
    fireEvent.change(note, { target: { value: "  " } });
    expect(complete).toBeDisabled();
    fireEvent.change(note, { target: { value: "  Compared both options  " } });
    fireEvent.click(complete);
    expect(await screen.findByText("Completed")).toBeVisible();
    expect(v2Api.action).toHaveBeenCalledWith(
        expect.objectContaining({ id: "task", version: 3 }),
        "complete",
        "Compared both options"
    );
    expect(screen.getByRole("heading", { name: "Completion notes" })).toBeVisible();
    expect(screen.getByText("Compared both options")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Mark done" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel task" })).not.toBeInTheDocument();
});

test("an approved owner can cancel a to-do task without entering a note", async () => {
    plan = { ...plan, approvedVersion: 3, approvedHash: "hash-three" };
    plan.tasks[0]!.status = "todo";
    jest.mocked(v2Api.action).mockImplementation(async () => {
        plan = { ...plan, tasks: [{ ...plan.tasks[0]!, status: "cancelled", version: 3 }] };
        return {};
    });
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "zh-CN");
    expect(await screen.findByText("待办")).toBeVisible();
    expect(screen.getByRole("button", { name: "标记为已完成" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "取消任务" }));
    expect(await screen.findByText("已取消")).toBeVisible();
    expect(v2Api.action).toHaveBeenCalledWith(
        expect.objectContaining({ id: "task", version: 2 }),
        "cancel",
        undefined
    );
    expect(screen.queryByRole("button", { name: "标记为已完成" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "取消任务" })).not.toBeInTheDocument();
});

test("a task action 503 requests a manual status refresh without replaying the mutation", async () => {
    plan = { ...plan, approvedVersion: 3, approvedHash: "hash-three" };
    plan.tasks[0]!.status = "todo";
    jest.mocked(v2Api.action).mockRejectedValueOnce(
        new VantageApiError("review_temporarily_unavailable", 503, null)
    );
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    const complete = await screen.findByRole("button", { name: "Mark done" });
    fireEvent.change(screen.getByRole("textbox", { name: "Completion notes" }), {
        target: { value: "Compared both options" },
    });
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

test("editing an approved acceptance criterion clears displayed consent after authoritative refresh", async () => {
    plan = { ...plan, approvedVersion: 3, approvedHash: "hash-three" };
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
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    const criterion = await screen.findByRole("textbox", { name: "Acceptance criterion" });
    expect(criterion).toBeEnabled();
    fireEvent.change(criterion, { target: { value: "Document the trade-offs" } });
    expect(screen.getByRole("button", { name: "Mark done" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await screen.findByText("Plan version 4");
    expect(v2Api.edit).toHaveBeenCalledWith(
        expect.objectContaining({ version: 2 }),
        expect.objectContaining({ acceptanceCriterion: "Document the trade-offs" })
    );
    expect(screen.queryByRole("button", { name: "Mark done" })).not.toBeInTheDocument();
    expect(screen.getByText("Proposed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Approve whole plan" })).toBeEnabled();
});

test("read-only access disables mutations and Chinese controls render", async () => {
    renderWithLocale(
        <V2PlanPanel review={review} canEdit={false} onInspect={jest.fn()} />,
        "zh-CN"
    );
    expect(await screen.findByRole("button", { name: "批准整个计划" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "保存目标与智能体" })).not.toBeInTheDocument();
});

test("editing a persona criterion asks the owner to classify the revised work before saving", async () => {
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
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    fireEvent.change(await screen.findByRole("textbox", { name: "Acceptance criterion" }), {
        target: { value: "Compare the risks using the frozen brief." },
    });
    expect(screen.getByRole("button", { name: "Save task" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Work type" })).toHaveTextContent(
        "Choose a work type"
    );
    expect(
        screen.getByText("Choose the read-only work that satisfies this acceptance criterion.")
    ).toBeVisible();
    expect(v2Api.edit).not.toHaveBeenCalled();
});

test("saving one task preserves an unchanged sibling's unsaved draft", async () => {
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
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    const titles = await screen.findAllByRole("textbox", { name: "Task title" });
    fireEvent.change(titles[0]!, { target: { value: "Saved first task" } });
    fireEvent.change(titles[1]!, { target: { value: "Unsaved sibling draft" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Save task" })[0]!);
    await screen.findByText("Plan version 4");
    expect(screen.getByDisplayValue("Unsaved sibling draft")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve whole plan" })).toBeDisabled();
});

test("degraded brief and safe task failure remain visible with a manual Run control", async () => {
    plan = {
        ...plan,
        approvedVersion: 3,
        approvedHash: "hash-three",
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
    };
    renderWithLocale(
        <V2PlanPanel
            review={{
                ...review,
                evidence: { topicRetrieval: { degradation: { reason: "provider" } } },
            }}
            canEdit
            onInspect={jest.fn()}
        />,
        "en"
    );
    expect(
        await screen.findByText(
            "Latest reason: The agent provider is unavailable. Try again later."
        )
    ).toBeInTheDocument();
    expect(screen.getByText("Partial comparison")).toBeInTheDocument();
    expect(screen.getByText(/Some topic research was unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() =>
        expect(v2Api.action).toHaveBeenCalledWith(
            expect.objectContaining({ id: "task", version: 2 }),
            "run",
            undefined
        )
    );
});

test("typed result renders findings with inspectable refs and questions, unknown reasons stay private", async () => {
    const inspect = jest.fn();
    plan = {
        ...plan,
        approvedVersion: 3,
        approvedHash: "hash-three",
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
    };
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={inspect} />, "en");
    expect(await screen.findByText("A comparison draft")).toBeInTheDocument();
    expect(screen.getByText("Vendor A supports SSO")).toBeInTheDocument();
    expect(screen.getByText("What is the renewal price?")).toBeInTheDocument();
    expect(screen.getByText("Latest attempt 2: Awaiting review")).toBeInTheDocument();
    expect(screen.queryByText(/unrecognized-internal-detail/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /doc:1@v1/ }));
    expect(inspect).toHaveBeenCalledWith("doc:1@v1");
});

test("an accepted result stays visible without asking the owner to review it again", async () => {
    plan = {
        ...plan,
        approvedVersion: 3,
        approvedHash: "hash-three",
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
    };
    renderWithLocale(<V2PlanPanel review={review} canEdit onInspect={jest.fn()} />, "en");
    expect(await screen.findByText("A comparison the owner accepted")).toBeInTheDocument();
    expect(screen.queryByText("Agent draft awaiting your review.")).not.toBeInTheDocument();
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
