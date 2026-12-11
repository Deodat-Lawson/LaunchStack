/** @jest-environment jsdom */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { renderWithLocale } from "~/i18n/testing/render";
jest.mock("~/app/employer/tools/vantage/_lib/weekly-review-errors", () => ({
    useWeeklyReviewErrorText: () => () => "Request failed",
}));
import { ReviewCitationDialog } from "~/app/employer/tools/vantage/_components/ReviewCitationDialog";
import {
    ReviewCitationChips,
    reviewSources,
} from "~/app/employer/tools/vantage/_components/ReviewCitationChips";
import { weeklyReviewApi } from "~/app/employer/tools/vantage/api";
import type { WeeklyReviewDto } from "~/server/vantage/weekly-review-client-types";
jest.mock("~/app/employer/tools/vantage/api", () => ({ weeklyReviewApi: { evidence: jest.fn() } }));
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => {
        resolve = done;
    });
    return { promise, resolve };
}
const evidence = (title: string) => ({
    title,
    version: "7",
    ref: "doc:1@7",
    text: "Frozen excerpt",
    hash: "hash",
    purpose: "company-architecture",
    scope: null,
});
const originalResizeObserver = globalThis.ResizeObserver;
beforeAll(() => {
    // Radix measures the focused Tooltip trigger; jsdom has no layout observer.
    globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
});
afterAll(() => {
    globalThis.ResizeObserver = originalResizeObserver;
});
beforeEach(() => jest.clearAllMocks());
test("chips name their source; labels keep title and version; an unknown source is named by its number, never its ref", () => {
    const inspect = jest.fn();
    renderWithLocale(
        <ReviewCitationChips
            refs={["doc:1@7", "unknown-ref"]}
            sources={[{ ref: "doc:1@7", title: "Architecture", version: "7" }]}
            onInspect={inspect}
        />,
        "en"
    );
    const chip = screen.getByRole("button", { name: "Source: Architecture, version 7" });
    expect(chip).toHaveTextContent(/^Architecture$/);
    fireEvent.click(chip);
    expect(inspect).toHaveBeenCalledWith("doc:1@7");
    const unknown = screen.getByRole("button", { name: "Source 2" });
    expect(unknown).toHaveTextContent(/^Source 2$/);
    fireEvent.click(unknown);
    expect(inspect).toHaveBeenLastCalledWith("unknown-ref");
    expect(document.body).not.toHaveTextContent("unknown-ref");
});

test("a chip's tooltip gives the whole title and version", async () => {
    renderWithLocale(
        <ReviewCitationChips
            refs={["doc:1@7"]}
            sources={[{ ref: "doc:1@7", title: "Architecture", version: "7" }]}
            onInspect={jest.fn()}
        />,
        "en"
    );
    const chip = screen.getByRole("button", { name: "Source: Architecture, version 7" });
    expect(chip).not.toHaveAttribute("title");
    act(() => chip.focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Source: Architecture, version 7");
});

test("a source the brief did not record takes its title from the page's documents or another version of it, else its number", () => {
    renderWithLocale(
        <>
            <ReviewCitationChips
                refs={["doc:101@202"]}
                sources={[]}
                documents={[{ id: "101", title: "Company architecture", category: "Shared" }]}
                onInspect={jest.fn()}
            />
            <ReviewCitationChips
                refs={["doc:5@3"]}
                sources={[{ ref: "doc:5@2", title: "Funnel notes", version: "2" }]}
                onInspect={jest.fn()}
            />
            <ReviewCitationChips
                refs={["doc:9@4"]}
                sources={[{ ref: "doc:1@7", title: "Architecture", version: "7" }]}
                onInspect={jest.fn()}
            />
        </>,
        "zh-CN"
    );
    expect(
        screen.getByRole("button", { name: "来源：Company architecture，版本 202" })
    ).toHaveTextContent(/^Company architecture$/);
    expect(screen.getByRole("button", { name: "来源：Funnel notes，版本 3" })).toHaveTextContent(
        /^Funnel notes$/
    );
    expect(screen.getByRole("button", { name: "来源 2，版本 4" })).toHaveTextContent(/^来源 2$/);
    expect(document.body).not.toHaveTextContent(/doc:\d+@/);
});

test("one report inventory deduplicates frozen refs and numbers missing metadata after them", () => {
    const report = {
        report: {
            keyFigures: [{ refs: ["doc:2@8"] }],
            topics: [
                {
                    facts: [{ refs: ["doc:1@7", "unavailable-ref"] }],
                    conflicts: [],
                    recommendation: { refs: ["doc:1@7"] },
                },
            ],
        },
        evidence: {
            inputSnapshot: {
                sources: [
                    { ref: "doc:1@7", title: "Architecture", version: "7" },
                    { ref: "doc:1@7", title: "Architecture", version: "7" },
                    { ref: "doc:2@8", title: "QA evidence", version: "8" },
                ],
            },
        },
    } as unknown as WeeklyReviewDto;
    const sources = reviewSources(report);
    expect(sources.map(source => source.ref)).toEqual(["doc:1@7", "doc:2@8", "unavailable-ref"]);
    renderWithLocale(
        <>
            <ReviewCitationChips
                refs={["doc:2@8", "doc:1@7", "doc:1@7"]}
                sources={sources}
                onInspect={jest.fn()}
            />
            <ReviewCitationChips
                refs={["doc:1@7", "unavailable-ref"]}
                sources={sources}
                onInspect={jest.fn()}
            />
        </>,
        "en"
    );
    expect(screen.getAllByRole("button", { name: "Source: Architecture, version 7" })).toHaveLength(
        2
    );
    expect(
        screen.getByRole("button", { name: "Source: QA evidence, version 8" })
    ).toHaveTextContent(/^QA evidence$/);
    expect(screen.getByRole("button", { name: "Source 3" })).toHaveTextContent(/^Source 3$/);
    expect(document.body).not.toHaveTextContent("unavailable-ref");
});

test("clicking a chip opens the exact passage with its version and purpose", async () => {
    (weeklyReviewApi.evidence as jest.Mock).mockResolvedValue(evidence("Architecture"));
    function Harness() {
        const [reference, setReference] = React.useState<string | null>(null);
        return (
            <>
                <ReviewCitationChips
                    refs={["doc:1@7"]}
                    sources={[{ ref: "doc:1@7", title: "Architecture", version: "7" }]}
                    onInspect={setReference}
                />
                <ReviewCitationDialog
                    reportId="run"
                    reference={reference}
                    onClose={() => setReference(null)}
                />
            </>
        );
    }
    renderWithLocale(<Harness />, "en");
    const chip = screen.getByRole("button", { name: "Source: Architecture, version 7" });
    fireEvent.click(chip);
    expect(await screen.findByText("“Frozen excerpt”")).toBeVisible();
    expect(screen.getByRole("dialog")).toHaveTextContent(
        "Architecture, version 7 · Company architecture"
    );
    expect(weeklyReviewApi.evidence).toHaveBeenCalledWith("run", "doc:1@7");
});
test("citation dialog shows frozen text and ignores a stale response after switching", async () => {
    const first = deferred<any>();
    const second = deferred<any>();
    (weeklyReviewApi.evidence as jest.Mock)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
    const view = renderWithLocale(
        <ReviewCitationDialog reportId="run-a" reference="doc:1@7" onClose={jest.fn()} />,
        "en"
    );
    view.rerender(
        <ReviewCitationDialog reportId="run-b" reference="doc:2@8" onClose={jest.fn()} />
    );
    await act(async () => {
        second.resolve(evidence("Current source"));
    });
    expect(screen.getByRole("dialog")).toHaveTextContent("Current source");
    expect(screen.getByText("“Frozen excerpt”")).toBeVisible();
    expect(screen.queryByText(/^Reference/)).not.toBeInTheDocument();
    await act(async () => {
        first.resolve(evidence("Stale source"));
    });
    expect(screen.queryByText("Stale source")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Technical details" }));
    expect(screen.getByText(/^Reference/)).toHaveTextContent("Reference doc:1@7 · hash hash");
});
