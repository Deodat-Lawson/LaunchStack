/** @jest-environment jsdom */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { renderWithLocale } from "~/i18n/testing/render";
import zhVantage from "~/i18n/messages/zh-CN/vantage.json";
import zhBrief from "~/i18n/messages/zh-CN/vantageBrief.json";
import { ReportSources } from "~/app/employer/tools/vantage/_components/ReportSources";
import type {
    WeeklyReviewContextDto,
    WeeklyReviewDto,
} from "~/server/vantage/weekly-review-client-types";

function review(state = "relevant_spans_reviewed") {
    return {
        id: "accepted-review",
        version: 1,
        decisions: [],
        report: {
            headline: "Accepted report",
            brief: "Brief",
            summary: "Summary",
            keyFigures: [],
            topics: [],
        },
        evidence: {
            inputSnapshot: {
                sources: [{ ref: "doc:101@202", title: "Release evidence", version: "202" }],
                scopedEvidence: [
                    {
                        documentId: "101",
                        parentVersion: "202",
                        scopeHash: "scope-hash",
                        units: [],
                        coverage: {
                            state,
                            qualification: "Pricing decision spans approved by the administrator",
                            includedUnits: 2,
                            requiredUnits: 2,
                            originalCompleteness: "unknown",
                        },
                    },
                ],
            },
        },
    } as unknown as WeeklyReviewDto;
}
const context = {
    enabled: true,
    canConfigure: true,
    scopedEvidenceEnabled: false,
    policy: null,
    preferences: null,
    documents: [
        { id: "101", title: "Release evidence", category: "Shared" },
        { id: "102", title: "Security review not selected", category: "Shared" },
    ],
} satisfies WeeklyReviewContextDto;

const whatWasRead = "What was read from each source";

it("keeps what was read closed under the sources and preserves frozen qualifications with scope creation off", () => {
    const onInspect = jest.fn();
    renderWithLocale(
        <ReportSources
            layout="section"
            review={review()}
            context={context}
            onInspect={onInspect}
        />,
        "en"
    );
    expect(screen.getByRole("heading", { name: "Sources used" })).toBeVisible();
    const row = screen.getByRole("listitem");
    const source = screen.getByRole("button", { name: "Release evidence" });
    expect(source).toBeVisible();
    expect(row).toHaveTextContent("Supporting source · v202");
    expect(row).not.toHaveTextContent("doc:101@202");

    const toggle = screen.getByRole("button", { name: whatWasRead });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Chosen passages only")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Chosen passages only")).toBeVisible();
    expect(row).toHaveTextContent(
        "Chosen passages only · 2 of 2 required passages · not known if the whole original was read"
    );
    expect(screen.getByText("Pricing decision spans approved by the administrator")).toBeVisible();
    expect(screen.queryByText("No source was limited to chosen passages.")).not.toBeInTheDocument();

    // Without a place to open it in, a title hands its passage to the caller.
    fireEvent.click(source);
    expect(onInspect).toHaveBeenCalledWith("doc:101@202");
});

it("keeps This week's layout: every source behind one Sources used toggle", () => {
    const onInspect = jest.fn();
    renderWithLocale(
        <ReportSources review={review()} context={context} onInspect={onInspect} />,
        "en"
    );
    expect(screen.queryByRole("heading", { name: "Sources used" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: whatWasRead })).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Sources used" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Release evidence" })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listitem")).toHaveTextContent(
        "Chosen passages only · 2 of 2 required passages · not known if the whole original was read"
    );
    expect(screen.getByText("Security review not selected")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Release evidence" }));
    expect(onInspect).toHaveBeenCalledWith("doc:101@202");
});

it("shows current readable sources not selected without performing retrieval", () => {
    const fetch = jest.fn();
    global.fetch = fetch;
    renderWithLocale(
        <ReportSources
            layout="section"
            review={review()}
            context={context}
            onInspect={jest.fn()}
        />,
        "en"
    );
    fireEvent.click(screen.getByRole("button", { name: whatWasRead }));
    const title = screen.getByText("Security review not selected");
    expect(title).toBeVisible();
    expect(title.closest("p")).toHaveTextContent(
        "Readable, but not selected for this report: Security review not selected."
    );
    expect(fetch).not.toHaveBeenCalled();
});

it.each([
    ["full_document_reviewed", "Whole text read"],
    ["insufficient_evidence", "Not enough evidence"],
])("renders the frozen %s state in words", (state, label) => {
    renderWithLocale(
        <ReportSources
            layout="section"
            review={review(state)}
            context={context}
            onInspect={jest.fn()}
        />,
        "en"
    );
    fireEvent.click(screen.getByRole("button", { name: whatWasRead }));
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.queryByText("Chosen passages only")).not.toBeInTheDocument();
});

it("does not invent scoped coverage when a supported whole-document report has none", () => {
    const saved = review();
    saved.evidence = {
        inputSnapshot: {
            sources: [{ ref: "doc:101@202", title: "Release evidence", version: "202" }],
        },
    } as unknown as WeeklyReviewDto["evidence"];
    renderWithLocale(
        <ReportSources layout="section" review={saved} context={null} onInspect={jest.fn()} />,
        "en"
    );
    fireEvent.click(screen.getByRole("button", { name: whatWasRead }));
    expect(screen.getByText("No source was limited to chosen passages.")).toBeVisible();
    expect(screen.queryByText("Chosen passages only")).not.toBeInTheDocument();
    expect(screen.queryByText("Whole text read")).not.toBeInTheDocument();
    expect(screen.getByRole("listitem")).not.toHaveTextContent("required passage");
});

it("renders scope qualifications in Simplified Chinese", () => {
    renderWithLocale(
        <ReportSources
            layout="section"
            review={review()}
            context={context}
            onInspect={jest.fn()}
        />,
        "zh-CN"
    );
    expect(
        screen.getByRole("heading", { name: zhVantage.weeklyReview.founder.sourcesUsed })
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: zhBrief.sources.whatWasRead }));
    expect(screen.getByText("仅读取选定段落")).toBeVisible();
    expect(screen.getByRole("listitem")).toHaveTextContent("无法确定是否读取了完整原文");
});
