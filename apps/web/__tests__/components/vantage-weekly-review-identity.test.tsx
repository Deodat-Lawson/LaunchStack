/** @jest-environment jsdom */
import React from "react";
import { addDays } from "@launchstack/pipelines/vantage/week";
import { TextEncoder, TextDecoder } from "node:util";
import { ReadableStream } from "node:stream/web";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { renderWithLocale } from "~/i18n/testing/render";
import { ThisWeekScreen } from "~/app/employer/tools/vantage/_screens/ThisWeekScreen";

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

const mockFetch = jest.fn();
const weekA = "2026-11-09";
const weekB = "2026-11-02";
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => {
        resolve = done;
    });
    return { promise, resolve };
}
function response(value: unknown, ok = true, status = ok ? 200 : 403) {
    return {
        ok,
        status,
        text: async () => JSON.stringify(value),
        json: async () => value,
    };
}
function report(id: string) {
    return {
        id,
        version: 1,
        decisions: [],
        evidence: {},
        report: {
            headline: `Report ${id}`,
            brief: "Brief",
            summary: "Summary",
            keyFigures: [],
            topics: ["topic-0", "topic-1"].map(id => ({
                id,
                title: id,
                facts: [],
                conflicts: [],
                recommendation: null,
                proposedOwner: null,
                proposedDue: null,
                helpRequested: null,
                whyItMatters: "Why",
                whyNow: "Now",
                decisionQuestion: "Question",
                rationale: "Rationale",
                proposedNextStep: "Next",
                unknowns: [],
            })),
        },
    };
}
function list(activeId: string, week = weekA) {
    return {
        enabled: true,
        activeId,
        runs: [
            { id: activeId, status: "accepted", week_start: week, created_at: "2026-11-10" },
            { id: "history", status: "accepted", week_start: weekA, created_at: "2026-11-09" },
            { id: "other-week", status: "accepted", week_start: weekB, created_at: "2026-11-02" },
        ],
    };
}
function defaultFetch(url: string, options?: RequestInit): unknown {
    if (url.includes("?weekStart="))
        return response(list(url.endsWith(weekB) ? "B" : "A", url.endsWith(weekB) ? weekB : weekA));
    if (url.endsWith("/context/role"))
        return response({ role: null, version: 0, canEdit: true, enabled: true });
    if (url.endsWith("/context"))
        return response({
            enabled: true,
            scopedEvidenceEnabled: false,
            documents: [{ id: "current-context", title: "Current context" }],
            canConfigure: false,
            policy: null,
            preferences: null,
        });
    if (options?.method === "POST") {
        if (url === "/api/vantage/reviews") {
            const text =
                ["gathering", "writing", "checking", "saving"]
                    .map(stage => JSON.stringify({ type: "stage", stage }))
                    .join("\n") +
                "\n" +
                JSON.stringify({ type: "result", result: report("generated") }) +
                "\n";
            return {
                ok: true,
                status: 200,
                body: new ReadableStream({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode(text));
                        controller.close();
                    },
                }),
            };
        }
        return response({ version: 2 });
    }
    return response(report(url.split("/").at(-1)!));
}
function history(id: string) {
    fireEvent.change(screen.getByRole("combobox", { name: "Report history" }), {
        target: { value: id },
    });
}
let displayedWeek = weekA;
function changeWeek(value: string) {
    while (displayedWeek !== value) {
        const previous = displayedWeek > value;
        fireEvent.click(
            screen.getByRole("button", { name: previous ? "Previous week" : "Next week" })
        );
        displayedWeek = addDays(displayedWeek, previous ? -7 : 7);
    }
}
/** One topic is open at a time; its box is the only "Your decision". */
function saveButton() {
    return screen.getByRole("button", { name: "Save decision" });
}
const decision = () => screen.getByLabelText("Your decision");
function openTopic(number: number) {
    fireEvent.click(screen.getByRole("button", { name: `Open decision ${number}: Question` }));
}
beforeEach(() => {
    displayedWeek = weekA;
    Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: TextEncoder });
    Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: TextDecoder });
    sessionStorage.clear();
    mockFetch.mockReset().mockImplementation(async (url, options) => defaultFetch(url, options));
    global.fetch = mockFetch;
    Object.defineProperty(global.crypto, "randomUUID", {
        configurable: true,
        value: () => "test-key",
    });
});

it("namespaces drafts by report and restores them when returning to history", async () => {
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    fireEvent.change(decision(), { target: { value: "A only" } });
    history("history");
    await screen.findByRole("heading", { name: "Report history" });
    expect(decision()).toHaveValue("");
    history("A");
    await screen.findByText("Report A");
    expect(decision()).toHaveValue("A only");
});

it("offers a retry for a 503 and reloads the same historical report", async () => {
    let historyRequests = 0;
    mockFetch.mockImplementation(async (url, options) => {
        if (url.endsWith("/history") && ++historyRequests === 1)
            return response({ error: "review_temporarily_unavailable" }, false, 503);
        return defaultFetch(url, options);
    });
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    history("history");
    expect(
        await screen.findByText("The review is temporarily unavailable. Try loading it again.")
    ).toBeVisible();
    expect(historyRequests).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "Report history" })).toBeVisible();
    expect(historyRequests).toBe(2);
});

it.each(["topic_authority_revoked", "source_access_denied", "source_authority_changed"])(
    "clears the visible brief when a same-week read refuses %s",
    async code => {
        let refused = false;
        mockFetch.mockImplementation(async (url, options) =>
            refused && url.endsWith("/A")
                ? response({ error: code }, false, 403)
                : defaultFetch(url, options)
        );
        renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
        await screen.findByText("Report A");
        refused = true;
        history("A");
        await waitFor(() => expect(screen.queryByText("Report A")).not.toBeInTheDocument());
    }
);

it("preserves both newer same-topic edits and other-topic edits while a save waits", async () => {
    const saving = deferred<ReturnType<typeof response>>();
    mockFetch.mockImplementation(async (url, options) =>
        url.endsWith("/decisions") ? saving.promise : defaultFetch(url, options)
    );
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    fireEvent.change(decision(), { target: { value: "submitted" } });
    fireEvent.click(saveButton());
    fireEvent.change(decision(), { target: { value: "newer" } });
    openTopic(2);
    fireEvent.change(decision(), { target: { value: "other topic" } });
    await act(async () => {
        saving.resolve(response({}));
    });
    openTopic(1);
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(decision()).toHaveValue("newer");
    openTopic(2);
    expect(decision()).toHaveValue("other topic");
});

it("uses the true active pointer while displaying history and filters the chosen week", async () => {
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    // Only this week's briefs, numbered in the order they were written.
    const options = within(screen.getByRole("combobox", { name: "Report history" })).getAllByRole(
        "option"
    );
    expect(options.map(option => option.getAttribute("value"))).toEqual(["A", "history"]);
    expect(options[0]).toHaveTextContent(/^Version 2 · Nov 10/);
    expect(options[1]).toHaveTextContent(/^Version 1 · Nov 9/);
    history("history");
    await screen.findByRole("heading", { name: "Report history" });
    fireEvent.click(screen.getByRole("button", { name: /Generate the brief|Regenerate/ }));
    await waitFor(() =>
        expect(mockFetch).toHaveBeenCalledWith(
            "/api/vantage/reviews",
            expect.objectContaining({
                body: JSON.stringify({ weekStart: weekA, expectedActiveId: "A" }),
            })
        )
    );
});

it("loads context and permits replacement when the active report cannot be read", async () => {
    mockFetch.mockImplementation(async (url, options) =>
        url.endsWith("/A")
            ? response({ error: "source_access_denied" }, false)
            : defaultFetch(url, options)
    );
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByRole("alert");
    expect(mockFetch).toHaveBeenCalledWith("/api/vantage/reviews/context", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: /Generate the brief|Regenerate/ }));
    await waitFor(() =>
        expect(mockFetch).toHaveBeenCalledWith(
            "/api/vantage/reviews",
            expect.objectContaining({
                body: JSON.stringify({ weekStart: weekA, expectedActiveId: "A" }),
            })
        )
    );
});

it("ignores a late week list and disables generation until the selected week loads", async () => {
    const oldList = deferred<ReturnType<typeof response>>();
    mockFetch.mockImplementation(async (url, options) =>
        url.endsWith(`weekStart=${weekA}`) ? oldList.promise : defaultFetch(url, options)
    );
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    changeWeek(weekB);
    expect(screen.getByRole("button", { name: /Generate the brief|Regenerate/ })).toBeDisabled();
    await screen.findByText("Report B");
    await act(async () => {
        oldList.resolve(response(list("A")));
    });
    expect(screen.getByText("Report B")).toBeInTheDocument();
    expect(screen.queryByText("Report A")).not.toBeInTheDocument();
});

it("ignores late report and context results from the previous week", async () => {
    const oldReport = deferred<ReturnType<typeof response>>();
    const oldContext = deferred<ReturnType<typeof response>>();
    let contexts = 0;
    mockFetch.mockImplementation(async (url, options) => {
        if (url.endsWith("/A")) return oldReport.promise;
        if (url.endsWith("/context") && contexts++ === 0) return oldContext.promise;
        return defaultFetch(url, options);
    });
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await waitFor(() =>
        expect(mockFetch).toHaveBeenCalledWith("/api/vantage/reviews/A", expect.anything())
    );
    changeWeek(weekB);
    await screen.findByText("Report B");
    await act(async () => {
        oldReport.resolve(response(report("A")));
        oldContext.resolve(
            response({
                canConfigure: true,
                documents: [{ id: "secret-old", title: "Old context" }],
            })
        );
    });
    expect(screen.getByText("Report B")).toBeInTheDocument();
    expect(screen.queryByText("Report A")).not.toBeInTheDocument();
    // The late context (an owner without a company document) would ask for setup and
    // block Regenerate; the week shown keeps its own.
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeEnabled();
    expect(screen.queryByText("Set up your company context")).not.toBeInTheDocument();
});

it("does not reload an old report after a save completes in a new week", async () => {
    const saving = deferred<ReturnType<typeof response>>();
    mockFetch.mockImplementation(async (url, options) =>
        url.endsWith("/decisions") ? saving.promise : defaultFetch(url, options)
    );
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    fireEvent.change(decision(), { target: { value: "submitted" } });
    fireEvent.click(saveButton());
    changeWeek(weekB);
    await screen.findByText("Report B");
    const readsBefore = mockFetch.mock.calls.filter(([url]) => url.endsWith("/A")).length;
    await act(async () => {
        saving.resolve(response({}));
    });
    expect(screen.getByText("Report B")).toBeInTheDocument();
    expect(mockFetch.mock.calls.filter(([url]) => url.endsWith("/A"))).toHaveLength(readsBefore);
});

it("clears only the submitted unchanged draft after a successful save", async () => {
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    fireEvent.change(decision(), { target: { value: "submitted" } });
    openTopic(2);
    fireEvent.change(decision(), { target: { value: "keep" } });
    openTopic(1);
    fireEvent.click(saveButton());
    // Saved: the next undecided topic opens with its own draft.
    await waitFor(() =>
        expect(screen.getByTestId("review-topic-topic-1")).toHaveAttribute("data-state", "open")
    );
    expect(decision()).toHaveValue("keep");
    openTopic(1);
    expect(decision()).toHaveValue("");
    expect(mockFetch).toHaveBeenCalledWith(
        "/api/vantage/reviews/A/decisions",
        expect.objectContaining({
            body: JSON.stringify({ expectedVersion: 1, topicId: "topic-0", decision: "submitted" }),
        })
    );
});

it("keeps a new edit even when it returns to the submitted text", async () => {
    const saving = deferred<ReturnType<typeof response>>();
    mockFetch.mockImplementation(async (url, options) =>
        url.endsWith("/decisions") ? saving.promise : defaultFetch(url, options)
    );
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    fireEvent.change(decision(), { target: { value: "submitted" } });
    fireEvent.click(saveButton());
    fireEvent.change(decision(), { target: { value: "changed" } });
    fireEvent.change(decision(), { target: { value: "submitted" } });
    await act(async () => {
        saving.resolve(response({}));
    });
    openTopic(1);
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(decision()).toHaveValue("submitted");
});

it("keeps generation disabled when the new week list fails", async () => {
    mockFetch.mockImplementation(async (url, options) =>
        url.endsWith(`weekStart=${weekB}`)
            ? response({ error: "review_unavailable" }, false)
            : defaultFetch(url, options)
    );
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    changeWeek(weekB);
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: /Generate the brief|Regenerate/ })).toBeDisabled();
    expect(screen.queryByText("Report A")).not.toBeInTheDocument();
});

it.each([
    {
        failure: undefined,
        message:
            "The new brief did not pass quality checks, so your previous brief is still shown.",
    },
    {
        failure: {
            code: "judge_admission_failed",
            stage: "judge",
            statusClass: "validation",
            judgeCodes: [
                "judge_critical_expectation_missed",
                "judge_metric_coverage_below_threshold",
            ],
            validatorCodes: ["invalid_source_citation"],
            citationRepair: "succeeded",
        },
        message:
            "The report missed key findings from the required evidence. Review Company Architecture and the required documents for this week, then generate again.",
    },
    {
        failure: {
            code: "invalid_source_citation",
            stage: "generation_validation",
            statusClass: "validation",
            judgeCodes: [],
        },
        message:
            "The draft used a citation that could not be matched to this review’s evidence. Review the sources in Context, then generate again.",
    },
    {
        failure: {
            code: "invalid_source_citation",
            stage: "generation_validation",
            statusClass: "validation",
            judgeCodes: [],
            validatorCodes: ["invalid_source_citation", "citation_repair_failed"],
        },
        message:
            "Automatic citation repair could not produce a draft with valid evidence citations. Review the sources in Context, then generate again.",
    },
])(
    "keeps the accepted report and explains a failed quality check: $message",
    async ({ failure, message }) => {
        mockFetch.mockImplementation(async (url, options) => {
            if (url !== "/api/vantage/reviews" || options?.method !== "POST")
                return defaultFetch(url, options);
            return {
                ok: true,
                status: 200,
                body: new ReadableStream({
                    start(controller) {
                        for (const event of [
                            { type: "stage", stage: "gathering" },
                            { type: "stage", stage: "writing" },
                            { type: "stage", stage: "checking" },
                            {
                                type: "error",
                                error: "candidate_not_admitted",
                                status: 409,
                                failure,
                            },
                        ])
                            controller.enqueue(
                                new TextEncoder().encode(JSON.stringify(event) + "\n")
                            );
                        controller.close();
                    },
                }),
            };
        });
        renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
        await screen.findByText("Report A");
        fireEvent.click(screen.getByRole("button", { name: /Generate the brief|Regenerate/ }));
        expect(await screen.findByRole("alert")).toHaveTextContent(message);
        expect(screen.queryByText("judge_admission_failed")).not.toBeInTheDocument();
        expect(screen.getByText("Report A")).toBeInTheDocument();
        // The brief before it stays, so there is no stopped-brief card: only the notice.
        expect(document.querySelector("[data-stage]")).toBeNull();
    }
);

it("does not advance a stalled server stage on the elapsed timer", async () => {
    let finish!: () => void;
    mockFetch.mockImplementation(async (url, options) => {
        if (url !== "/api/vantage/reviews" || options?.method !== "POST")
            return defaultFetch(url, options);
        return {
            ok: true,
            status: 200,
            body: new ReadableStream({
                start(controller) {
                    controller.enqueue(
                        new TextEncoder().encode('{"type":"stage","stage":"gathering"}\n')
                    );
                    finish = () => {
                        controller.enqueue(
                            new TextEncoder().encode(
                                JSON.stringify({ type: "result", result: report("generated") }) +
                                    "\n"
                            )
                        );
                        controller.close();
                    };
                },
            }),
        };
    });
    renderWithLocale(<ThisWeekScreen week={weekA} />, "en");
    await screen.findByText("Report A");
    fireEvent.click(screen.getByRole("button", { name: /Generate the brief|Regenerate/ }));
    await waitFor(() =>
        expect(document.querySelector('[data-stage="gathering"]')).toHaveAttribute(
            "data-state",
            "active"
        )
    );
    jest.useFakeTimers();
    try {
        act(() => {
            jest.advanceTimersByTime(60000);
        });
        expect(document.querySelector('[data-stage="gathering"]')).toHaveAttribute(
            "data-state",
            "active"
        );
        expect(document.querySelector('[data-stage="writing"]')).toHaveAttribute(
            "data-state",
            "pending"
        );
        await act(async () => {
            finish();
        });
    } finally {
        jest.useRealTimers();
    }
    expect(await screen.findByText("Report generated")).toBeInTheDocument();
    expect(screen.getByTestId("review-generation-stage")).toHaveTextContent("Brief saved");
    expect(document.querySelector('[data-stage="writing"]')).toBeNull();
});
