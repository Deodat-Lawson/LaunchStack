/** @jest-environment jsdom */
import React from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { renderWithLocale } from "~/i18n/testing/render";
import { ThisWeekScreen } from "~/app/employer/tools/vantage/_screens/ThisWeekScreen";
import { useWeeklyReviewData } from "~/app/employer/tools/vantage/_lib/useWeeklyReviewData";
import { vantageApi } from "~/app/employer/tools/vantage/api";
jest.mock("~/components/tool-app/nav", () => ({ useOptionalToolNav: () => null }));
jest.mock("~/app/employer/tools/vantage/_lib/useWeeklyReviewData", () => ({
    useWeeklyReviewData: jest.fn(),
}));
jest.mock("~/app/employer/tools/vantage/api", () => ({
    ...jest.requireActual("~/app/employer/tools/vantage/api"),
    weeklyReviewApi: { evidence: jest.fn() },
    vantageApi: { addCommitment: jest.fn() },
}));
jest.mock("~/components/ui/select", () => {
    const { isValidElement } = jest.requireActual("react");
    // An <option> holds text only: the version's words without their <Mono> spans.
    const text = (node: any): string =>
        node === null || node === undefined || typeof node === "boolean"
            ? ""
            : typeof node === "string" || typeof node === "number"
              ? String(node)
              : Array.isArray(node)
                ? node.map(text).join("")
                : isValidElement(node)
                  ? text((node.props as { children?: unknown }).children)
                  : "";
    return {
        Select: ({ children, value, onValueChange, disabled }: any) => (
            <select
                aria-label="Report history"
                value={value ?? ""}
                disabled={disabled}
                onChange={event => onValueChange(event.target.value)}
            >
                {children}
            </select>
        ),
        SelectTrigger: () => null,
        SelectValue: () => null,
        SelectContent: ({ children }: any) => <>{children}</>,
        SelectItem: ({ children, value }: any) => <option value={value}>{text(children)}</option>,
    };
});
const proposal = "Propose five customer calls before increasing paid spend";

function report(id = "run-a") {
    return {
        id,
        version: 1,
        decisions: [] as any[],
        evidence: {} as any,
        report: {
            headline: `Report ${id}`,
            brief: "A calm weekly brief",
            summary: "The longer summary",
            keyFigures: [],
            topics: [0, 1].map(index => ({
                id: `topic-${index}`,
                title: `Topic ${index}`,
                decisionQuestion: `Question ${index}`,
                recommendation: {
                    call: proposal,
                    confidence: "low",
                    because: "Reason",
                    wouldChangeIf: "New evidence",
                    refs: [],
                } as any,
                proposedNextStep: "Next step",
                proposedOwner: null,
                proposedDue: null,
                helpRequested: null,
                facts: [],
                conflicts: [],
                unknowns: [] as string[],
                whyItMatters: "Why",
                whyNow: "Now",
                rationale: "Reason",
            })),
        },
    };
}
let data: any;
const mockRecord = jest.fn();
function card(index = 0) {
    return within(screen.getByTestId(`review-topic-topic-${index}`));
}
/** Opens a closed, undecided topic; the open one closes. */
function open(index = 0) {
    fireEvent.click(
        card(index).getByRole("button", { name: `Open decision ${index + 1}: Question ${index}` })
    );
}
const field = (index = 0) => card(index).getByRole("textbox", { name: "Your decision" });
const strip = () => within(screen.getByRole("list", { name: "The week, step by step" }));
beforeEach(() => {
    sessionStorage.clear();
    mockRecord.mockReset().mockResolvedValue(false);
    data = {
        enabled: true,
        loading: false,
        contextLoading: false,
        ready: true,
        review: report(),
        context: { canConfigure: true, policy: { architecture_document_id: "1" }, documents: [] },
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
        runs: [{ id: "run-a", status: "accepted", review_version: 1, created_at: "2026-11-16" }],
        generate: jest.fn(),
        reload: jest.fn(),
        reloadContext: jest.fn(),
        recordDecision: mockRecord,
        selectReport: jest.fn(),
    };
    (useWeeklyReviewData as jest.Mock).mockImplementation(() => data);
});

test("shared Judge testing notice is explicit only for dependent runs", () => {
    data.review.evidence = { judgeIndependent: false, qualityEvidence: "shared-judge-test" };
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(
        screen.getByText(
            "Testing mode: Generation and Judge used the same deployment. Judge was not independent."
        )
    ).toBeInTheDocument();
});

test("without V2 the week is the brief and the decisions: no plan, approval or degradation notice", () => {
    data.context.v2Enabled = false;
    data.review.evidence = { topicRetrieval: { degradation: { reason: "provider" } } };
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(strip().getAllByRole("button")).toHaveLength(2);
    expect(strip().queryByRole("button", { name: /Plan/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve the plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create the plan" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Some topic research was unavailable/)).not.toBeInTheDocument();
});

test("opens on the first undecided topic with the suggestion, and saves nothing on mount, opening or changing week", () => {
    renderWithLocale(<ThisWeekScreen week="2026-11-18" />, "en");
    expect(useWeeklyReviewData).toHaveBeenCalledWith("2026-11-16");
    expect(screen.getByRole("heading", { name: "Week of Nov 16–22" })).toBeVisible();
    expect(screen.getByText(/wait for you/)).toHaveTextContent("2 decisions wait for you.");
    expect(strip().getByRole("button", { name: /Decide/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("review-topic-topic-0")).toHaveAttribute("data-state", "open");
    expect(card().getByText(proposal)).toBeVisible();
    expect(card().getByText("Vantage suggests · low confidence")).toBeVisible();
    expect(card().getByRole("button", { name: "Agree" })).toBeEnabled();
    expect(card().queryByRole("textbox")).not.toBeInTheDocument();
    open(1);
    expect(screen.getByTestId("review-topic-topic-0")).toHaveAttribute("data-state", "closed");
    expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "open");
    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    expect(mockRecord).not.toHaveBeenCalled();
});

test("Agree sends the displayed suggestion unchanged only after the click", async () => {
    data.review.report.topics[0].recommendation.call = "  Keep this suggestion verbatim  ";
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(mockRecord).not.toHaveBeenCalled();
    fireEvent.click(card().getByRole("button", { name: "Agree" }));
    await waitFor(() =>
        expect(mockRecord).toHaveBeenCalledWith("topic-0", "  Keep this suggestion verbatim  ")
    );
});

test("Write my own opens Your decision with the suggestion in it, and Cancel brings the suggestion back without saving", () => {
    renderWithLocale(<ThisWeekScreen />, "en");
    fireEvent.click(card().getByRole("button", { name: "Write my own" }));
    expect(field()).toHaveValue(proposal);
    expect(field()).toHaveFocus();
    expect(card().queryByRole("button", { name: "Reset to suggestion" })).not.toBeInTheDocument();
    fireEvent.change(field(), { target: { value: "My edited decision" } });
    expect(field()).toHaveValue("My edited decision");
    expect(card().getByRole("button", { name: "Save decision" })).toBeEnabled();
    fireEvent.click(card().getByRole("button", { name: "Cancel" }));
    expect(card().queryByRole("textbox")).not.toBeInTheDocument();
    expect(card().getByRole("button", { name: "Agree" })).toBeVisible();
    expect(mockRecord).not.toHaveBeenCalled();
});

test("Reset to suggestion shows once the text differs, puts the suggestion back, and Save sends the edited text", async () => {
    renderWithLocale(<ThisWeekScreen />, "en");
    fireEvent.click(card().getByRole("button", { name: "Write my own" }));
    fireEvent.change(field(), { target: { value: "Five calls, and pause the paid test" } });
    fireEvent.click(card().getByRole("button", { name: "Reset to suggestion" }));
    expect(field()).toHaveValue(proposal);
    expect(field()).toHaveFocus();
    expect(card().queryByRole("button", { name: "Reset to suggestion" })).not.toBeInTheDocument();
    expect(mockRecord).not.toHaveBeenCalled();
    // Change one word of the suggestion and save it.
    const edited = proposal.replace("five", "six");
    fireEvent.change(field(), { target: { value: edited } });
    expect(card().getByRole("button", { name: "Reset to suggestion" })).toBeEnabled();
    fireEvent.click(card().getByRole("button", { name: "Save decision" }));
    await waitFor(() => expect(mockRecord).toHaveBeenCalledWith("topic-0", edited));
});

test("changing a decided topic starts from the decision, with no Reset to suggestion", () => {
    data.review.decisions = [
        {
            topicId: "topic-0",
            decision: "Hold paid spend",
            version: 2,
            recordedAt: "2026-11-16T10:00:00Z",
        },
    ];
    renderWithLocale(<ThisWeekScreen />, "en");
    fireEvent.click(card().getByRole("button", { name: "Change decision 1: Question 0" }));
    expect(field()).toHaveValue("Hold paid spend");
    fireEvent.change(field(), { target: { value: "Hold paid spend until the calls are done" } });
    expect(card().queryByRole("button", { name: "Reset to suggestion" })).not.toBeInTheDocument();
});

test("keyboard focus stays on the topic when the button pressed goes away: Cancel, Agree, Change", async () => {
    renderWithLocale(<ThisWeekScreen />, "en");
    // Cancel on an undecided topic: back on Write my own, beside the suggestion.
    fireEvent.click(card().getByRole("button", { name: "Write my own" }));
    expect(field()).toHaveFocus();
    fireEvent.click(card().getByRole("button", { name: "Cancel" }));
    expect(card().getByRole("button", { name: "Write my own" })).toHaveFocus();
    // Agree: once saved, on the decided topic's Change, while the next topic opens below it.
    mockRecord.mockImplementation(async (topicId: string, decision: string) => {
        data.review = {
            ...data.review,
            decisions: [{ topicId, decision, version: 1, recordedAt: "2026-11-16T10:00:00Z" }],
        };
        return true;
    });
    const agree = card().getByRole("button", { name: "Agree" });
    agree.focus();
    fireEvent.click(agree);
    const change = await card().findByRole("button", { name: "Change decision 1: Question 0" });
    await waitFor(() => expect(change).toHaveFocus());
    expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "open");
    // Change: the cursor at the end of the decision. Cancel: back on Change.
    fireEvent.click(change);
    expect(field()).toHaveValue(proposal);
    expect(field()).toHaveFocus();
    expect((field() as HTMLTextAreaElement).selectionStart).toBe(proposal.length);
    fireEvent.click(card().getByRole("button", { name: "Cancel" }));
    expect(card().getByRole("button", { name: "Change decision 1: Question 0" })).toHaveFocus();
    expect(mockRecord).toHaveBeenCalledTimes(1);
});

test("a deliberately cleared draft stays empty and disabled after opening another topic and coming back", () => {
    renderWithLocale(<ThisWeekScreen />, "en");
    fireEvent.click(card().getByRole("button", { name: "Write my own" }));
    fireEvent.change(field(), { target: { value: "Something" } });
    fireEvent.change(field(), { target: { value: "" } });
    open(1);
    open();
    expect(field()).toHaveValue("");
    expect(card().getByRole("button", { name: "Save decision" })).toBeDisabled();
    expect(card().getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(mockRecord).not.toHaveBeenCalled();
});

test("topic drafts survive moving between topics and briefs, including newer edits during a save", async () => {
    let finish!: (value: boolean) => void;
    mockRecord.mockReturnValue(
        new Promise<boolean>(resolve => {
            finish = resolve;
        })
    );
    const view = renderWithLocale(<ThisWeekScreen />, "en");
    fireEvent.click(card().getByRole("button", { name: "Write my own" }));
    fireEvent.change(field(), { target: { value: "Submitted" } });
    fireEvent.click(card().getByRole("button", { name: "Save decision" }));
    expect(card().getByRole("button", { name: "Recording decision" })).toBeDisabled();
    fireEvent.change(field(), { target: { value: "Newer" } });
    open(1);
    fireEvent.click(card(1).getByRole("button", { name: "Write my own" }));
    fireEvent.change(field(1), { target: { value: "Other topic" } });
    expect(field(1)).toHaveFocus();
    await act(async () => {
        finish(true);
    });
    // The first topic's save finishing doesn't pull focus back from the second.
    expect(field(1)).toHaveFocus();
    open();
    expect(field()).toHaveValue("Newer");
    open(1);
    expect(field(1)).toHaveValue("Other topic");
    data.review = report("history");
    view.rerender(<ThisWeekScreen />);
    expect(card().getByText(proposal)).toBeVisible();
    expect(card().queryByRole("textbox")).not.toBeInTheDocument();
    data.review = report();
    view.rerender(<ThisWeekScreen />);
    expect(field(1)).toHaveValue("Other topic");
});

/** A third topic, and a save that waits until `finish` is called; true saves it. */
function slowSaveWithThreeTopics() {
    data.review.report.topics.push({
        ...data.review.report.topics[1],
        id: "topic-2",
        title: "Topic 2",
        decisionQuestion: "Question 2",
    });
    const save: { finish: (saved: boolean) => void } = { finish: () => undefined };
    mockRecord.mockImplementation(
        (topicId: string, decision: string) =>
            new Promise<boolean>(resolve => {
                save.finish = saved => {
                    if (saved)
                        data.review = {
                            ...data.review,
                            decisions: [
                                {
                                    topicId,
                                    decision,
                                    version: 1,
                                    recordedAt: "2026-11-16T10:00:00Z",
                                },
                            ],
                        };
                    resolve(saved);
                };
            })
    );
    return save;
}

test("a save that lands after you moved into a later topic leaves that topic open and your focus in it", async () => {
    const save = slowSaveWithThreeTopics();
    renderWithLocale(<ThisWeekScreen />, "en");
    const agree = card().getByRole("button", { name: "Agree" });
    agree.focus();
    fireEvent.click(agree);
    open(2);
    fireEvent.click(card(2).getByRole("button", { name: "Write my own" }));
    fireEvent.change(field(2), { target: { value: "Third topic" } });
    expect(field(2)).toHaveFocus();
    await act(async () => {
        save.finish(true);
    });
    expect(screen.getByTestId("review-topic-topic-0")).toHaveAttribute("data-decided", "true");
    expect(field(2)).toHaveFocus();
    expect(field(2)).toHaveValue("Third topic");
    expect(screen.getByTestId("review-topic-topic-2")).toHaveAttribute("data-state", "open");
    expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "closed");
});

test("a save that lands while you rest on another topic's Open leaves you there, with nothing opened", async () => {
    const save = slowSaveWithThreeTopics();
    renderWithLocale(<ThisWeekScreen />, "en");
    const agree = card().getByRole("button", { name: "Agree" });
    agree.focus();
    fireEvent.click(agree);
    const openNext = card(1).getByRole("button", { name: "Open decision 2: Question 1" });
    openNext.focus();
    await act(async () => {
        save.finish(true);
    });
    expect(screen.getByTestId("review-topic-topic-0")).toHaveAttribute("data-decided", "true");
    expect(openNext).toHaveFocus();
    expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "closed");
    // Staying on the topic you saved still opens the next one and lands on Change.
    fireEvent.click(openNext);
    expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "open");
    const agreeNext = card(1).getByRole("button", { name: "Agree" });
    agreeNext.focus();
    fireEvent.click(agreeNext);
    await act(async () => {
        save.finish(true);
    });
    expect(card(1).getByRole("button", { name: "Change decision 2: Question 1" })).toHaveFocus();
    expect(screen.getByTestId("review-topic-topic-2")).toHaveAttribute("data-state", "open");
});

test("a topic without a suggestion opens on an empty Your decision", () => {
    data.review.report.topics[0].recommendation = null;
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(field()).toHaveValue("");
    expect(card().getByRole("button", { name: "Save decision" })).toBeDisabled();
    expect(card().queryByRole("button", { name: "Agree" })).not.toBeInTheDocument();
    expect(card().queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    fireEvent.change(field(), { target: { value: "My own decision" } });
    expect(card().queryByRole("button", { name: "Reset to suggestion" })).not.toBeInTheDocument();
});

test("Change prefills the latest decision, lists the earlier ones, and appends only on an explicit save", async () => {
    data.review.decisions = [
        { topicId: "topic-0", decision: "Earlier", version: 2, recordedAt: "2026-11-16T10:00:00Z" },
        {
            topicId: "topic-0",
            decision: "Human decision\nSecond line",
            version: 3,
            recordedAt: "2026-11-16T11:00:00Z",
        },
    ];
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "open");
    expect(screen.getByTestId("review-topic-topic-0")).toHaveAttribute("data-decided", "true");
    expect(card().getByText(/Human decision/)).toBeVisible();
    expect(card().queryByText("Earlier")).not.toBeInTheDocument();
    fireEvent.click(card().getByRole("button", { name: "Change decision 1: Question 0" }));
    expect(screen.getByTestId("review-topic-topic-0")).toHaveAttribute("data-state", "open");
    expect(field()).toHaveValue("Human decision\nSecond line");
    expect(card().getByText("Previous decisions")).toBeVisible();
    expect(card().getByText("Earlier")).toBeVisible();
    expect(mockRecord).not.toHaveBeenCalled();
    fireEvent.click(card().getByRole("button", { name: "Save decision" }));
    await waitFor(() =>
        expect(mockRecord).toHaveBeenCalledWith("topic-0", "Human decision\nSecond line")
    );
});

test("each save checks its topic, opens the next once and updates every count", async () => {
    mockRecord.mockImplementation(async (topicId: string, text: string) => {
        data = {
            ...data,
            review: {
                ...data.review,
                decisions: [
                    ...data.review.decisions,
                    { topicId, decision: text, version: 2, recordedAt: "2026-11-16T10:00:00Z" },
                ],
            },
        };
        return true;
    });
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(screen.getByRole("region", { name: "0 of 2 topics decided" })).toBeVisible();
    fireEvent.click(card().getByRole("button", { name: "Agree" }));
    await waitFor(() =>
        expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "open")
    );
    expect(screen.getByTestId("review-topic-topic-0")).toHaveAttribute("data-state", "closed");
    expect(screen.getByTestId("review-topic-topic-0")).toHaveAttribute("data-decided", "true");
    expect(screen.getByRole("region", { name: "1 of 2 topics decided" })).toBeVisible();
    expect(screen.getByText("1 of 2 done")).toBeVisible();
    expect(strip().getByRole("button", { name: /Decide/ })).toHaveTextContent("1 of 2");
    expect(screen.getByText(/wait for you|waits for you/)).toHaveTextContent(
        "1 decision waits for you."
    );
    fireEvent.click(card(1).getByRole("button", { name: "Agree" }));
    await waitFor(() =>
        expect(screen.getByRole("region", { name: "2 of 2 topics decided" })).toBeVisible()
    );
    expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "closed");
    expect(screen.getByText("You decided all 2.")).toBeVisible();
});

test("week arrows move a week at a time and Regenerate writes the brief again", () => {
    renderWithLocale(<ThisWeekScreen week="2026-11-16" />, "en");
    expect(document.querySelector('input[type="date"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(useWeeklyReviewData).toHaveBeenLastCalledWith("2026-11-09");
    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    expect(useWeeklyReviewData).toHaveBeenLastCalledWith("2026-11-16");
    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(data.generate).toHaveBeenCalledTimes(1);
});

test("the Brief step shows the whole brief, Read it links to it, and creation-off keeps it with Regenerate disabled", () => {
    data.review.report.topics[0].unknowns = ["Unknown"];
    const view = renderWithLocale(<ThisWeekScreen />, "en");
    expect(screen.queryByText("The longer summary")).not.toBeInTheDocument();
    const readIt = screen.getByRole("link", { name: "Read it" });
    const location = new URL(readIt.getAttribute("href")!, "http://localhost");
    expect(location.searchParams.get("at")).toMatch(/^\/weekly-brief\?week=[^&]+&report=run-a$/);
    expect(card().getByRole("button", { name: /Why and evidence/ })).toHaveTextContent("1 unknown");
    expect(card().getByRole("button", { name: /Why and evidence/ })).not.toHaveTextContent(
        "0 conflicts"
    );
    fireEvent.click(strip().getByRole("button", { name: /Brief/ }));
    expect(strip().getByRole("button", { name: /Brief/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("A calm weekly brief")).toBeVisible();
    expect(screen.getByText("The longer summary")).toBeVisible();
    expect(screen.queryByTestId("review-topic-topic-0")).not.toBeInTheDocument();
    data = { ...data, enabled: false };
    view.rerender(<ThisWeekScreen />);
    expect(screen.getByText("Report run-a")).toBeVisible();
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeDisabled();
});

test("History numbers this week's briefs in the order they were written, not by decision count", () => {
    data.runs = [
        { id: "run-b", status: "accepted", review_version: 1, created_at: "2026-11-17T09:00:00Z" },
        { id: "failed", status: "failed", review_version: 1, created_at: "2026-11-16T12:00:00Z" },
        { id: "run-a", status: "accepted", review_version: 4, created_at: "2026-11-16T09:00:00Z" },
    ];
    renderWithLocale(<ThisWeekScreen />, "en");
    const options = within(screen.getByRole("combobox", { name: "Report history" })).getAllByRole(
        "option"
    );
    expect(options.map(option => option.getAttribute("value"))).toEqual(["run-b", "run-a"]);
    expect(options[0]).toHaveTextContent(/^Version 2 · Nov 17/);
    expect(options[1]).toHaveTextContent(/^Version 1 · Nov 16/);
    fireEvent.change(screen.getByRole("combobox", { name: "Report history" }), {
        target: { value: "run-b" },
    });
    expect(data.selectReport).toHaveBeenCalledWith("run-b");
});

test("an empty week offers Generate the brief in the page, and setup sends the owner to Context first", () => {
    data.review = null;
    data.runs = [];
    const view = renderWithLocale(<ThisWeekScreen />, "en");
    expect(screen.getByText("Your week starts here")).toBeVisible();
    expect(screen.getAllByRole("button", { name: /Generate the brief|Regenerate/ })).toHaveLength(
        1
    );
    fireEvent.click(screen.getByRole("button", { name: "Generate the brief" }));
    expect(data.generate).toHaveBeenCalledTimes(1);
    data.context = { ...data.context, policy: null };
    view.rerender(<ThisWeekScreen />);
    expect(screen.getByText("Set up your company context")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Context" })).toBeVisible();
    expect(
        screen.queryByRole("button", { name: /Generate the brief|Regenerate/ })
    ).not.toBeInTheDocument();
});

test("progress exposes only server-observed phases", () => {
    data.generation = {
        ...data.generation,
        running: true,
        startedAt: Date.now(),
        stage: "checking",
        visitedStages: ["gathering", "checking"],
    };
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(screen.getByTestId("review-generation-stage")).toHaveTextContent("Checking the brief");
    expect(document.querySelector('[data-stage="writing"]')).toHaveAttribute(
        "data-state",
        "pending"
    );
    expect(document.querySelector('[data-stage="checking"]')).toHaveAttribute(
        "data-state",
        "active"
    );
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeDisabled();
});

test.each([
    ["en", "revising", "Revising from evidence feedback"],
    ["en", "regenerating", "Writing a new draft from the frozen evidence"],
    ["zh-CN", "revising", "根据证据反馈修订周报"],
    ["zh-CN", "regenerating", "根据冻结证据重新生成草稿"],
] as const)("shows the observed recovery phase in %s: %s", (locale, phase, label) => {
    data.generation = {
        ...data.generation,
        running: true,
        startedAt: Date.now(),
        stage: phase,
        visitedStages: ["gathering", "writing", "checking", phase],
    };
    renderWithLocale(<ThisWeekScreen />, locale);
    expect(screen.getByTestId("review-generation-stage")).toHaveTextContent(label);
    expect(document.querySelector(`[data-stage="${phase}"]`)).toHaveAttribute(
        "data-state",
        "active"
    );
    expect(
        document.querySelector(
            `[data-stage="${phase === "revising" ? "regenerating" : "revising"}"]`
        )
    ).toBeNull();
});

test("a stopped brief names its stage and says nothing was saved", () => {
    data.generation = {
        ...data.generation,
        error: "review_failed",
        failedStage: "checking",
        visitedStages: ["gathering", "writing", "checking"],
    };
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(screen.getByTestId("review-generation-stage")).toHaveTextContent(
        "Brief stopped during: Checking the brief"
    );
    expect(document.querySelector('[data-stage="checking"]')).toHaveAttribute(
        "data-state",
        "failedStatus"
    );
    expect(screen.getByText("Nothing was saved. Regenerate to try again.")).toBeVisible();
});

test("keeps last failure guidance and recovery counts visible after reload", () => {
    data.runs.unshift({
        id: "failed-recovery",
        status: "failed",
        failureRecord: {
            code: "judge_admission_failed",
            stage: "judge",
            statusClass: "validation",
            validatorCodes: [],
            judgeCodes: ["judge_critical_expectation_missed"],
            recovery: {
                steps: [
                    { generation: 1, revision: 0, stage: "generation", codes: [] },
                    {
                        generation: 1,
                        revision: 0,
                        stage: "judge",
                        judgeAttempt: 1,
                        codes: ["judge_evidence_quote_invalid"],
                    },
                    {
                        generation: 1,
                        revision: 0,
                        stage: "judge",
                        judgeAttempt: 2,
                        codes: ["judge_critical_expectation_missed"],
                    },
                    { generation: 1, revision: 1, stage: "generation", codes: [] },
                    { generation: 2, revision: 0, stage: "generation", codes: [] },
                    { generation: 2, revision: 0, stage: "format_repair", codes: [] },
                ],
            },
        },
    });
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(
        screen.getByText(
            /Recovery used 2 generation attempts, 1 revision, 1 Judge retry and 1 compaction repair/
        )
    ).toBeVisible();
    expect(
        screen.getByText(/The report missed a key point supported by the evidence/)
    ).toBeVisible();
});

test.each([
    {
        code: "judge_admission_failed",
        stage: "judge",
        judgeCodes: ["judge_metric_coverage_below_threshold"],
        message: "报告对必读证据的覆盖不足。请核对公司架构文档和本周的其他必读文档，然后重新生成。",
    },
    {
        code: "invalid_source_citation",
        stage: "generation_validation",
        judgeCodes: [],
        message:
            "草稿中的一条引用无法对应到本次周报的证据。请核对「上下文」中的来源，然后重新生成。",
    },
    {
        code: "invalid_source_citation",
        stage: "generation_validation",
        judgeCodes: [],
        validatorCodes: ["invalid_source_citation", "citation_repair_failed"],
        citationRepair: "failed",
        message: "自动修复未能生成证据引用有效的草稿。请核对「上下文」中的来源，然后重新生成。",
    },
])(
    "explains the latest stored failure in Chinese after reload: $code",
    ({ message, ...failure }) => {
        data.runs.unshift({
            id: "failed",
            status: "failed",
            failureRecord: {
                ...failure,
                statusClass: "validation",
            },
        });
        renderWithLocale(<ThisWeekScreen />, "zh-CN");
        expect(screen.getByRole("alert")).toHaveTextContent(message);
        expect(screen.getByText("Report run-a")).toBeInTheDocument();
    }
);

test("shows exact frozen Judge expectation addresses and localized verdicts after reload", () => {
    const sourceRef = "unit:" + "a".repeat(64);
    data.runs.unshift({
        id: "failed",
        status: "failed",
        failureRecord: {
            code: "judge_admission_failed",
            stage: "judge",
            statusClass: "validation",
            judgeCodes: ["judge_critical_expectation_missed"],
            criticalExpectations: [
                { expectationId: "required-0", sourceRef: "doc:9@11", verdict: "partial" },
                { expectationId: "required-1", sourceRef, verdict: "missed" },
            ],
        },
    });
    renderWithLocale(<ThisWeekScreen />, "zh-CN");
    expect(screen.getByRole("alert")).toHaveTextContent(
        "仅部分覆盖要求 required-0（来源 doc:9@11）。"
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
        "遗漏要求 required-1（来源 " + sourceRef + "）。"
    );
    expect(screen.getByText("Report run-a")).toBeInTheDocument();
});

test("explains provider-confirmed Generation truncation", () => {
    data.runs.unshift({
        id: "failed",
        status: "failed",
        failureRecord: {
            code: "generation_output_truncated",
            stage: "generation",
            statusClass: "validation",
            validatorCodes: ["generation_output_truncated"],
        },
    });
    renderWithLocale(<ThisWeekScreen />, "en");
    expect(screen.getByRole("alert")).toHaveTextContent(
        "The model reached its output limit before it finished the brief."
    );
});

test("review decisions expose no commitment bridge or persisted workflow markers", async () => {
    sessionStorage.setItem("vantage-review-commitments:run-a", '{"topic-0":true}');
    const readStorage = jest.spyOn(Storage.prototype, "getItem");
    const writeStorage = jest.spyOn(Storage.prototype, "setItem");
    try {
        renderWithLocale(<ThisWeekScreen />, "en");
        expect(
            screen.queryByRole("button", { name: "Add to commitments" })
        ).not.toBeInTheDocument();
        expect(screen.queryByText("Added to commitments")).not.toBeInTheDocument();
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(card().getByText(proposal)).toBeVisible();
        fireEvent.click(card().getByRole("button", { name: "Agree" }));
        await waitFor(() => expect(mockRecord).toHaveBeenCalledWith("topic-0", proposal));
        expect(vantageApi.addCommitment).not.toHaveBeenCalled();
        expect(readStorage).not.toHaveBeenCalledWith("vantage-review-commitments:run-a");
        expect(writeStorage).not.toHaveBeenCalled();
    } finally {
        readStorage.mockRestore();
        writeStorage.mockRestore();
    }
});
