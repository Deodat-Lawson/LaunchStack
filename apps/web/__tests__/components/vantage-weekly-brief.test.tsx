/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";

import { VantageTool } from "~/app/employer/tools/vantage/VantageTool";
import { ThisWeekScreen } from "~/app/employer/tools/vantage/_screens/ThisWeekScreen";
import { WeeklyBriefScreen } from "~/app/employer/tools/vantage/_screens/WeeklyBriefScreen";
import { renderWithLocale } from "~/i18n/testing/render";

const week = "2026-11-23";
const reportId = "accepted-brief";
const source = {
    ref: "doc:4@7",
    title: "Launch records",
    version: "7",
    text: "The approval applies to staging only.",
    purpose: "workspace-required",
    hash: "frozen",
};
const secondSource = {
    ...source,
    ref: "doc:8@2",
    title: "Decision notes",
    version: "2",
};
const topic = {
    id: "retained-topic",
    title: "Approval scope",
    decisionQuestion: "Can the rollout proceed?",
    whyNow: "The staging window closes this week.",
    whyItMatters: "Changes later this month need separate approval.",
    facts: [{ text: "Staging was approved. [doc:4@7]", refs: [source.ref] }],
    conflicts: [
        { text: "An earlier draft proposed production rollout.", refs: [secondSource.ref] },
    ],
    recommendation: {
        call: "Proceed in staging.",
        because: "Approval applies to staging only.",
        wouldChangeIf: "An authorized owner approves production separately.",
        confidence: "high",
        refs: [source.ref],
    },
    rationale: "The approval has a limited scope.",
    proposedNextStep: "Confirm the staging window.",
    proposedOwner: "Release owner",
    proposedDue: null,
    unknowns: [],
    helpRequested: null,
};
const summary = "The launch approval covers staging only. [[doc:4@7; doc:8@2]]";
function acceptedBrief() {
    return {
        id: reportId,
        version: 1,
        decisions: [],
        report: {
            headline: "Weekly launch approvals",
            brief: "Staging can proceed under the listed conditions.",
            summary,
            keyFigures: [
                { label: "Staging windows", value: "2", tone: "concern", refs: [source.ref] },
            ],
            topics: [topic],
        },
        evidence: { inputSnapshot: { week, sources: [source, secondSource] } },
    };
}

const reviews = "/api/vantage/reviews";
const originalFetch = globalThis.fetch;
const originalResizeObserver = globalThis.ResizeObserver;
const fetcher = jest.fn();
jest.mock("~/lib/use-permissions", () => ({
    usePermissions: () => ({ can: () => false, loaded: true }),
}));
function response(payload: unknown, status = 200) {
    return Promise.resolve({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(payload),
    });
}

function serve(
    brief: unknown = acceptedBrief(),
    refusal?: { code: string; status: number },
    documents: { id: string; title: string; category: string }[] = []
) {
    fetcher.mockImplementation((url: string, init?: RequestInit) => {
        expect(init?.method ?? "GET").toBe("GET");
        if (url === reviews + "?weekStart=" + week) {
            return response({
                enabled: true,
                activeId: reportId,
                runs: [
                    {
                        id: reportId,
                        week_start: week,
                        status: "accepted",
                        review_version: 1,
                        created_at: "2026-11-23T12:00:00Z",
                    },
                ],
            });
        }
        if (url.startsWith(reviews + "?weekStart=")) {
            return response({ enabled: true, activeId: null, runs: [] });
        }
        if (url === reviews + "/" + reportId) {
            return refusal ? response({ error: refusal.code }, refusal.status) : response(brief);
        }
        if (url.startsWith(reviews + "/" + reportId + "/evidence?")) {
            return response({ ...source, scope: null });
        }
        if (url === reviews + "/context") {
            return response({ enabled: true, v2Enabled: false, documents, policy: null });
        }
        if (url === reviews + "/context/role") {
            return response({ enabled: true, canEdit: false, role: null });
        }
        throw new Error("Unexpected review request: " + url);
    });
}

beforeEach(() => {
    globalThis.fetch = fetcher;
    globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    fetcher.mockReset();
});
afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.ResizeObserver = originalResizeObserver;
});

test("full brief renders in reading order and opens each exact passage in place", async () => {
    serve();
    renderWithLocale(<WeeklyBriefScreen week={week} reportId={reportId} />, "en");
    const article = await screen.findByRole("article");
    expect(within(article).getByRole("heading", { level: 1 })).toHaveTextContent(
        "Weekly launch approvals"
    );
    expect(
        within(article)
            .getAllByRole("heading", { level: 2 })
            .map(h => h.textContent)
    ).toEqual(["Key figures", "Approval scope", "Sources used"]);
    expect(article).toHaveTextContent("Weekly brief · Week of Nov 23–29");
    // Under the title, the one-line brief and then the summary, both drawn as the large grey lead.
    const lead = [...article.querySelectorAll("[data-brief-lead]")];
    expect(lead.map(paragraph => paragraph.getAttribute("data-brief-lead"))).toEqual([
        "brief",
        "summary",
    ]);
    expect(lead[0]).toHaveTextContent("Staging can proceed under the listed conditions.");
    expect(lead[1]).toHaveTextContent("The launch approval covers staging only.");
    expect(lead[1]).toHaveClass("text-ink-2", "text-[20px]", "leading-[30px]");
    expect(lead[1]!.className).toBe(lead[0]!.className);
    expect(article).toHaveTextContent("Written by Vantage from 2 sources.");
    expect(article).toHaveTextContent("Decision 1 of 1 · not decided yet");
    // Why now is said once, under the title.
    expect(within(article).getAllByText("The staging window closes this week.")).toHaveLength(1);
    expect(within(article).getByText("Staging was approved.")).toBeVisible();
    expect(
        within(article).getByText("An earlier draft proposed production rollout.")
    ).toBeVisible();
    expect(within(article).getByText("Proceed in staging.")).toBeVisible();
    expect(article).toHaveTextContent("Vantage suggests · high confidence");
    expect(article).toHaveTextContent("Next step: Confirm the staging window. Release owner.");
    expect(within(article).getByText("Staging windows")).toBeVisible();
    // A figure's tone is coloured on screen and said in words to a screen reader.
    expect(within(article).getByText("Needs attention")).toHaveClass("sr-only");
    expect(article).not.toHaveTextContent("doc:4@7");
    expect(within(article).queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Regenerate" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Print brief" })).toBeVisible();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        reviews + "?weekStart=" + week,
        reviews + "/" + reportId,
    ]);

    const citations = within(article).getAllByRole("button", {
        name: "Source: Launch records, version 7",
    });
    expect(citations).toHaveLength(4);
    expect(citations[0]).toHaveTextContent("Launch records");
    expect(
        within(article).getAllByRole("button", { name: "Source: Decision notes, version 2" })[0]
    ).toHaveTextContent("Decision notes");
    const sourcesHeading = within(article).getByRole("heading", { name: "Sources used" });
    const sources = sourcesHeading.parentElement!;
    expect(within(sources).getAllByRole("listitem")).toHaveLength(2);
    expect(
        within(sources).getByRole("button", { name: "What was read from each source" })
    ).toHaveAttribute("aria-expanded", "false");

    // A chip opens its exact passage under its sentence, not in a dialog.
    const quote = "“" + source.text + "”";
    fireEvent.click(citations[0]!);
    expect(await within(article).findByText(quote)).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(citations[0]).toHaveAttribute("aria-expanded", "true");
    const url = new URL(fetcher.mock.calls.at(-1)?.[0], "http://localhost");
    expect(url.pathname).toBe(reviews + "/" + reportId + "/evidence");
    expect(url.searchParams.get("ref")).toBe(source.ref);

    // One passage at a time: opening the fact's chip closes the summary's.
    fireEvent.click(citations[2]!);
    await waitFor(() => expect(citations[2]).toHaveAttribute("aria-expanded", "true"));
    expect(citations[0]).toHaveAttribute("aria-expanded", "false");
    expect(await within(article).findAllByText(quote)).toHaveLength(1);
    fireEvent.click(citations[2]!);
    await waitFor(() => expect(within(article).queryByText(quote)).not.toBeInTheDocument());

    // A source's title opens what the brief used from it.
    const title = within(sources).getByRole("button", { name: "Launch records" });
    fireEvent.click(title);
    expect(title).toHaveAttribute("aria-expanded", "true");
    expect(await within(sources).findByText(quote)).toBeVisible();
});

test("a source the brief did not record shows its number, never its ref, until the page has its title", async () => {
    const brief = acceptedBrief();
    const unrecorded = "doc:101@202";
    serve(
        {
            ...brief,
            report: {
                ...brief.report,
                topics: [
                    { ...topic, facts: [{ text: "Staging was approved.", refs: [unrecorded] }] },
                ],
            },
        },
        undefined,
        [{ id: "101", title: "Company architecture", category: "Shared" }]
    );
    renderWithLocale(<WeeklyBriefScreen week={week} reportId={reportId} />, "en");
    const article = await screen.findByRole("article");
    const numbered = within(article).getByRole("button", { name: "Source 3, version 202" });
    expect(numbered).toHaveTextContent(/^Source 3$/);
    expect(article).not.toHaveTextContent(unrecorded);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        reviews + "?weekStart=" + week,
        reviews + "/" + reportId,
    ]);

    // What was read loads the context; the chip and the source row then take its title.
    fireEvent.click(
        within(article).getByRole("button", { name: "What was read from each source" })
    );
    const named = await within(article).findByRole("button", {
        name: "Source: Company architecture, version 202",
    });
    expect(named).toHaveTextContent(/^Company architecture$/);
    const sources = within(article).getByRole("heading", { name: "Sources used" }).parentElement!;
    expect(within(sources).getByRole("button", { name: "Company architecture" })).toBeVisible();
    expect(article).not.toHaveTextContent(unrecorded);
});

test("Rationale shows only on a topic that has one", async () => {
    const brief = acceptedBrief();
    serve({
        ...brief,
        report: {
            ...brief.report,
            topics: [topic, { ...topic, id: "second-topic", title: "Second scope", rationale: "" }],
        },
    });
    renderWithLocale(<WeeklyBriefScreen week={week} reportId={reportId} />, "en");
    const first = await screen.findByRole("region", { name: "Approval scope" });
    const second = screen.getByRole("region", { name: "Second scope" });
    expect(within(first).getByText("Rationale")).toBeVisible();
    expect(within(first).getByText("The approval has a limited scope.")).toBeVisible();
    expect(within(second).getByText("Why it matters")).toBeVisible();
    expect(within(second).queryByText("Rationale")).not.toBeInTheDocument();
});

test("a decided topic reads as agreed, with its owner, due date and help requested", async () => {
    const brief = acceptedBrief();
    serve({
        ...brief,
        decisions: [
            {
                key: "decision-1",
                expectedVersion: 1,
                topicId: topic.id,
                decision: "Proceed in staging.",
                actorId: "founder",
                version: 2,
                recordedAt: "2026-11-24T09:00:00.000Z",
            },
        ],
        report: {
            ...brief.report,
            topics: [
                {
                    ...topic,
                    proposedDue: "2026-11-27",
                    helpRequested: "An introduction to the release approver.",
                },
            ],
        },
    });
    renderWithLocale(<WeeklyBriefScreen week={week} reportId={reportId} />, "en");
    const article = await screen.findByRole("article");
    expect(article).toHaveTextContent("Decision 1 of 1 · decided");
    expect(article).toHaveTextContent("Vantage suggested · high confidence · you agreed");
    expect(article).not.toHaveTextContent("Your decision:");
    expect(article).toHaveTextContent(
        "Next step: Confirm the staging window. Release owner, due Nov 27."
    );
    expect(article).toHaveTextContent("Help requested: An introduction to the release approver.");
    const contents = screen.getByRole("navigation", { name: "On this page" });
    expect(
        within(contents).getByRole("link", { name: /^Approval scope ?, decided$/ })
    ).toBeVisible();
    expect(contents).toHaveTextContent("1 of 1 decided.");
    expect(within(contents).getByRole("link", { name: "Open This week" })).toBeVisible();
});

test("a decision that differs from the suggestion keeps the suggestion and shows the decision", async () => {
    const brief = acceptedBrief();
    serve({
        ...brief,
        decisions: [
            {
                key: "decision-1",
                expectedVersion: 1,
                topicId: topic.id,
                decision: "Hold until production is approved",
                actorId: "founder",
                version: 2,
                recordedAt: "2026-11-24T09:00:00.000Z",
            },
        ],
    });
    renderWithLocale(<WeeklyBriefScreen week={week} reportId={reportId} />, "en");
    const article = await screen.findByRole("article");
    expect(article).toHaveTextContent("Vantage suggested · high confidence");
    expect(article).not.toHaveTextContent("you agreed");
    expect(article).toHaveTextContent("Your decision: Hold until production is approved.");
});

test("a brief without dropped sections renders only retained content in Chinese", async () => {
    const brief = acceptedBrief();
    serve({
        ...brief,
        report: {
            ...brief.report,
            keyFigures: [],
            topics: [{ ...topic, conflicts: [], recommendation: null }],
        },
        evidence: {
            ...brief.evidence,
            deterministicFit: {
                dropped: [{ path: "topics[1]", reason: "topic_scalar_rewrite_failed", count: 1 }],
            },
        },
    });
    renderWithLocale(<WeeklyBriefScreen week={week} reportId={null} />, "zh-CN");
    const article = await screen.findByRole("article");
    expect(within(article).getByRole("heading", { name: "Approval scope" })).toBeVisible();
    expect(within(article).getAllByRole("heading", { level: 2 })).toHaveLength(2);
    expect(article).toHaveTextContent("第 1 项决策（共 1 项）· 尚未决定");
    expect(within(article).queryByText("关键数据")).not.toBeInTheDocument();
    expect(
        within(article).queryByText("An earlier draft proposed production rollout.")
    ).not.toBeInTheDocument();
    expect(within(article).queryByText("Proceed in staging.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打印简报" })).toBeVisible();
});

test("the sidebar opens the week selected in This Week and marks the reader active", async () => {
    serve();
    renderWithLocale(
        <VantageTool host={{ request: { at: "/?week=2026-11-16", nonce: 1 }, active: true }} />,
        "en"
    );
    expect(await screen.findByText("Week of Nov 16–22")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    await screen.findByRole("heading", { name: "Weekly launch approvals" });

    const sidebar = screen.getByRole("link", { name: "Weekly brief" });
    const at = new URL(sidebar.getAttribute("href")!, "http://localhost").searchParams.get("at");
    expect(at).toBe("/weekly-brief?week=" + week);
    fireEvent.click(sidebar);
    expect(await screen.findByRole("article")).toBeVisible();
    await waitFor(() =>
        expect(screen.getByRole("link", { name: "Weekly brief" })).toHaveAttribute(
            "aria-current",
            "page"
        )
    );
});

test.each([
    {
        locale: "en",
        guidance: "This saved brief can no longer be opened. Generate a new brief to continue.",
        back: "Back to This week",
    },
    {
        locale: "zh-CN",
        guidance: "此简报已无法打开。请重新生成简报后继续。",
        back: "返回本周",
    },
] as const)(
    "an unreadable archived brief shows regeneration guidance in $locale",
    async ({ locale, guidance, back }) => {
        serve(acceptedBrief(), { code: "source_snapshot_regeneration_required", status: 409 });
        const thisWeek = renderWithLocale(<ThisWeekScreen week={week} />, locale);
        const previewAlert = await screen.findByRole("alert");
        expect(previewAlert).toHaveTextContent(guidance);
        expect(within(previewAlert).queryByRole("button")).not.toBeInTheDocument();
        expect(screen.queryByText("Weekly launch approvals")).not.toBeInTheDocument();
        thisWeek.unmount();

        renderWithLocale(<WeeklyBriefScreen week={week} reportId={reportId} />, locale);
        const readerAlert = await screen.findByRole("alert");
        expect(readerAlert).toHaveTextContent(guidance);
        expect(within(readerAlert).queryByRole("button")).not.toBeInTheDocument();
        expect(screen.queryByRole("article")).not.toBeInTheDocument();
        const returnLink = screen.getByRole("link", { name: back });
        expect(
            new URL(returnLink.getAttribute("href")!, "http://localhost").searchParams.get("at")
        ).toBe("/?week=" + week);
    }
);

test.each([
    {
        code: "review_not_found",
        status: 404,
        message: "This report is no longer available in this workspace.",
    },
    {
        code: "review_access_denied",
        status: 403,
        message: "You do not have access to this report.",
    },
])(
    "a non-owner receives $code in both surfaces from the same GET",
    async ({ code, status, message }) => {
        serve(acceptedBrief(), { code, status });
        const thisWeek = renderWithLocale(<ThisWeekScreen week={week} />, "en");
        expect(await screen.findByText(message)).toBeVisible();
        expect(screen.queryByText("Weekly launch approvals")).not.toBeInTheDocument();
        expect(fetcher.mock.calls.map(([url]) => url)).toContain(reviews + "/" + reportId);
        thisWeek.unmount();
        fetcher.mockClear();

        renderWithLocale(<WeeklyBriefScreen week={week} reportId={reportId} />, "en");
        expect(await screen.findByText(message)).toBeVisible();
        expect(screen.queryByRole("article")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Print brief" })).not.toBeInTheDocument();
        expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
            reviews + "?weekStart=" + week,
            reviews + "/" + reportId,
        ]);
    }
);
