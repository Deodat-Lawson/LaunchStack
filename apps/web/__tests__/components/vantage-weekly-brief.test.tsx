/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";

import { VantageTool } from "~/app/employer/tools/vantage/VantageTool";
import { ThisWeekScreen } from "~/app/employer/tools/vantage/_screens/ThisWeekScreen";
import { WeeklyBriefScreen } from "~/app/employer/tools/vantage/_screens/WeeklyBriefScreen";
import { weeklyBriefPath } from "~/app/employer/tools/vantage/_lib/paths";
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
            keyFigures: [{ label: "Staging windows", value: "2", refs: [source.ref] }],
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

function serve(brief: unknown = acceptedBrief(), refusal?: { code: string; status: number }) {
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
            return response({ enabled: true, v2Enabled: false, documents: [], policy: null });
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

test("full brief renders in reading order and opens exact-version numbered footnotes", async () => {
    const brief = acceptedBrief();
    serve({ ...brief, evidence: { ...brief.evidence, judgeIndependent: false } });
    renderWithLocale(<WeeklyBriefScreen week={week} reportId={reportId} />, "en");
    const article = await screen.findByRole("article");
    expect(
        within(article)
            .getAllByRole("heading", { level: 2 })
            .map(h => h.textContent)
    ).toEqual(["Summary", "Key figures", "Approval scope", "Sources used"]);
    expect(within(article).getByText("The staging window closes this week.")).toBeVisible();
    expect(within(article).getByText("Staging was approved.")).toBeVisible();
    expect(
        within(article).getByText("An earlier draft proposed production rollout.")
    ).toBeVisible();
    expect(within(article).getByText("Proceed in staging.")).toBeVisible();
    expect(within(article).getByText("Staging windows")).toBeVisible();
    expect(within(article).getByText("2")).toBeVisible();
    expect(article).toHaveTextContent("The launch approval covers staging only.");
    expect(
        within(article).getByText(
            "Testing mode: Generation and Judge used the same deployment. Judge was not independent."
        )
    ).toBeVisible();
    expect(article).not.toHaveTextContent("doc:4@7");
    expect(within(article).queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Regenerate" })).not.toBeInTheDocument();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        reviews + "?weekStart=" + week,
        reviews + "/" + reportId,
    ]);

    const citations = within(article).getAllByRole("button", {
        name: "Source 1: Launch records, version 7",
    });
    expect(citations).toHaveLength(4);
    expect(citations[0]).toHaveTextContent("[1]");
    expect(
        within(article).getAllByRole("button", { name: "Source 2: Decision notes, version 2" })[0]
    ).toHaveTextContent("[2]");
    const sourcesHeading = within(article).getByRole("heading", { name: "Sources used" });
    expect(within(sourcesHeading.parentElement!).getAllByRole("listitem")).toHaveLength(2);

    fireEvent.click(citations[0]!);
    expect(await screen.findByText(source.text)).toBeVisible();
    expect(screen.getByRole("dialog")).toBeVisible();
    const url = new URL(fetcher.mock.calls.at(-1)?.[0], "http://localhost");
    expect(url.pathname).toBe(reviews + "/" + reportId + "/evidence");
    expect(url.searchParams.get("ref")).toBe(source.ref);
});

test("the compact reading link opens the exact report inside the active Weekly brief tab", async () => {
    serve();
    renderWithLocale(
        <VantageTool host={{ request: { at: "/?week=" + week, nonce: 1 }, active: true }} />,
        "en"
    );
    const headline = await screen.findByRole("heading", { name: "Weekly launch approvals" });
    const read = within(headline.parentElement!).getByRole("link", { name: "Read full brief" });
    expect(new URL(read.getAttribute("href")!, "http://localhost").searchParams.get("at")).toBe(
        weeklyBriefPath(week, reportId)
    );
    expect(
        screen.queryByText("Staging can proceed under the listed conditions.")
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Staging windows")).not.toBeInTheDocument();

    fireEvent.click(read);

    const article = await screen.findByRole("article");
    expect(within(article).getByRole("heading", { name: "Weekly launch approvals" })).toBeVisible();
    expect(
        within(article).getByText("Staging can proceed under the listed conditions.")
    ).toBeVisible();
    expect(within(article).getByText("Staging windows")).toBeVisible();
    expect(screen.getByRole("link", { name: "Weekly brief" })).toHaveAttribute(
        "aria-current",
        "page"
    );
    expect(fetcher.mock.calls.map(([url]) => url)).toContain(reviews + "/" + reportId);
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
    expect(within(article).getByRole("heading", { name: "摘要" })).toBeVisible();
    expect(within(article).getByRole("heading", { name: "Approval scope" })).toBeVisible();
    expect(within(article).getAllByRole("heading", { level: 2 })).toHaveLength(3);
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
    expect(await screen.findByText("Week of Nov 16")).toBeVisible();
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
