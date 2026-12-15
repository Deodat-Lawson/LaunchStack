/** @jest-environment jsdom */

import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    FIT_RUBRIC_VERSION,
    type FitDimensionResult,
    type FitDimensions,
    type ProgramView,
} from "@launchstack/pipelines/accelerators";

import { ToolNavProvider } from "~/components/tool-app/nav";
import { DealTab } from "~/app/employer/tools/accelerators/_components/ProgramDetailsSections";
import type { ProgramDetails } from "~/app/employer/tools/accelerators/_lib/details";
import programFixture from "../../../../fixtures/accelerators/programs/abovea-startup-accelerator.json";
import { FitPanel } from "~/app/employer/tools/accelerators/_components/FitPanel";
import { FitStatus, Narrative } from "~/app/employer/tools/accelerators/_components/ProgramFacts";
import {
    RUN_AUTO_DISMISS_MS,
    RunStatus,
} from "~/app/employer/tools/accelerators/_components/RunStatus";
import { ACCELERATORS_ROOTS } from "~/app/employer/tools/accelerators/_lib/screens";
import { ScoreProgramButton } from "~/app/employer/tools/accelerators/_components/ScoreProgramButton";
import { renderWithLocale } from "~/i18n/testing/render";

const mockUseAccelerators = jest.fn();
jest.mock("~/app/employer/tools/accelerators/_lib/context", () => ({
    ...jest.requireActual("~/app/employer/tools/accelerators/_lib/context"),
    useAccelerators: () => mockUseAccelerators(),
}));
beforeEach(() => mockUseAccelerators.mockReturnValue({ home: null }));

const program = CatalogueProgramSchema.parse(programFixture);
const unknownDimension: FitDimensionResult = {
    score: null,
    applicable: true,
    note: "Unknown",
    evidence: { sourceIds: [], companyEvidenceIds: [] },
};
const unknownDimensions = Object.fromEntries(
    FIT_DIMENSION_KEYS.map(key => [key, unknownDimension])
) as FitDimensions;
function view(score: number | null, matched = true): ProgramView {
    return {
        program,
        contentHash: "program-version",
        fit: matched
            ? {
                  rubricVersion: FIT_RUBRIC_VERSION,
                  eligibility: { status: "unknown", note: "Unknown" },
                  dimensions: unknownDimensions,
                  overall: { score, missing: 0, deduction: 0 },
              }
            : null,
        freshness: matched
            ? { status: "current", reasons: [], assessedAt: "2026-11-02T00:00:00Z" }
            : { status: "not_assessed", reasons: [], assessedAt: null },
    };
}

it("does not turn an unknown fit into zero or a genuine zero into unknown", () => {
    const { rerender } = render(<FitStatus view={view(null)} ring />);
    const unknownLabel = screen.getByRole("img").getAttribute("aria-label");
    expect(screen.queryByText("0", { exact: true })).not.toBeInTheDocument();

    rerender(<FitStatus view={view(0)} ring />);
    expect(screen.getByText("0", { exact: true })).toBeVisible();
    expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("0"));
    expect(screen.getByRole("img").getAttribute("aria-label")).not.toBe(unknownLabel);
});

it("distinguishes an unassessed Program from a saved unscorable fit", () => {
    const { rerender } = render(<FitStatus view={view(null, false)} ring />);
    const unmatchedLabel = screen.getByRole("img").getAttribute("aria-label");
    rerender(<FitStatus view={view(null)} ring />);
    expect(screen.getByRole("img").getAttribute("aria-label")).not.toBe(unmatchedLabel);
});

it("keeps a genuine zero with its eligibility and assessed time", () => {
    const saved = view(0);
    saved.fit!.eligibility = { status: "ineligible", note: "Requires a Singapore company." };

    const { container } = render(<FitPanel view={saved} />);

    expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("0"));
    expect(screen.getByText("Not eligible")).toBeVisible();
    expect(container.querySelector("time")).toHaveAttribute("dateTime", "2026-11-02T00:00:00Z");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("keeps too little evidence apart from a Program that was never assessed", () => {
    const { container, rerender } = render(<FitPanel view={view(null)} />);
    const insufficientLabel = screen.getByRole("img").getAttribute("aria-label");
    expect(container.querySelector("time")).toBeVisible();
    expect(screen.queryByText("0", { exact: true })).not.toBeInTheDocument();

    rerender(<FitPanel view={view(null, false)} />);

    expect(screen.getByRole("img").getAttribute("aria-label")).not.toBe(insufficientLabel);
    expect(container.querySelector("time")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText("0", { exact: true })).not.toBeInTheDocument();
});

it("says why a result is out of date without discarding its previous score", () => {
    const saved: ProgramView = {
        ...view(72),
        freshness: {
            status: "out_of_date",
            reasons: ["profile_changed", "rubric_changed"],
            assessedAt: "2026-11-02T00:00:00Z",
        },
    };
    const { rerender } = render(<FitPanel view={saved} />);

    expect(screen.getByRole("status")).toHaveTextContent(/company profile changed/);
    expect(screen.getByRole("status")).toHaveTextContent(/scoring rules changed/);
    expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("72"));

    rerender(<FitPanel view={view(72)} />);

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAccessibleName(expect.stringContaining("72"));
});

it("shows no grades for a result saved under an older rubric", () => {
    render(
        <FitPanel
            view={{
                ...view(null, false),
                freshness: {
                    status: "out_of_date",
                    reasons: ["rubric_changed"],
                    assessedAt: "2026-11-02T00:00:00Z",
                },
            }}
        />
    );
    expect(screen.getByRole("status")).toHaveTextContent(/scoring rules changed/);
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText("0", { exact: true })).not.toBeInTheDocument();
});

it.each([false, true])(
    "identifies interpreted source text without labelling a direct account (%s)",
    interpretation => {
        render(
            <Narrative
                title="Target applicants"
                narrative={{ ...program.targetApplicants, interpretation }}
            />
        );
        if (interpretation) expect(screen.getByRole("note")).toBeVisible();
        else expect(screen.queryByRole("note")).not.toBeInTheDocument();
    }
);

function scoringRun(overrides: object) {
    const programProgress = [
        { programId: "p-scored", name: "Scored Accelerator", state: "scored", score: 72 },
        { programId: "p-failed", name: "Failed Accelerator", state: "failed", score: null },
        ...Array.from({ length: 10 }, (_, index) => ({
            programId: `p-current-${index}`,
            name: `Current Accelerator ${index}`,
            state: "scoring",
            score: null,
        })),
        ...Array.from({ length: 11 }, (_, index) => ({
            programId: `p-queued-${index}`,
            name: `Queued Accelerator ${index}`,
            state: "queued",
            score: null,
        })),
    ];
    return {
        id: "41",
        status: "running",
        programs: 23,
        programProgress,
        progress: { done: 2, total: 23 },
        summary: null,
        errorCode: null,
        createdAt: "2026-11-02T00:00:00Z",
        startedAt: "2026-11-02T00:00:00Z",
        completedAt: null,
        ...overrides,
    };
}

function renderRunStatus(locale: "en" | "zh-CN" = "en") {
    return renderWithLocale(
        <ToolNavProvider toolId="accelerators" roots={ACCELERATORS_ROOTS}>
            <RunStatus />
        </ToolNavProvider>,
        locale
    );
}

it("keeps progress visible and opens searchable program results on demand", () => {
    mockUseAccelerators.mockReturnValue({
        activeRun: scoringRun({}),
        pollError: null,
        resumePolling: jest.fn(),
    });
    renderRunStatus();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "9");
    expect(screen.getByRole("progressbar")).toHaveAccessibleName("2 of 23 Programs done");
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    const current = screen.getByRole("link", { name: "Current Accelerator 0" });
    expect(current).toHaveAttribute(
        "href",
        expect.stringContaining("feature=accelerators&at=%2Fprograms%2Fp-current-0")
    );
    expect(current.closest("li")).toHaveTextContent("Scoring now");
    expect(
        screen.getByRole("link", { name: "Queued Accelerator 0" }).closest("li")
    ).toHaveTextContent("Queued");
    expect(screen.getByRole("img", { name: "72 / 100 fit" })).toBeInTheDocument();
    expect(
        screen.getByRole("link", { name: "Failed Accelerator" }).closest("li")
    ).toHaveTextContent("Failed");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "QUEUED accelerator 10" } });
    expect(screen.getByRole("link")).toHaveAccessibleName("Queued Accelerator 10");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

it("explains a run stopped by lost access in the reader's Chinese locale", () => {
    mockUseAccelerators.mockReturnValue({
        activeRun: scoringRun({
            status: "failed",
            errorCode: "access_revoked",
            completedAt: "2026-11-02T00:00:01Z",
        }),
        pollError: null,
        resumePolling: jest.fn(),
    });
    renderRunStatus("zh-CN");
    expect(screen.getByRole("alert")).toHaveTextContent(/\p{Script=Han}/u);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/access_revoked/);
});

it("reports what a run with failed batches still scored", () => {
    mockUseAccelerators.mockReturnValue({
        activeRun: scoringRun({
            status: "partial",
            programs: 4,
            programProgress: [
                { programId: "p-scored", name: "Scored Accelerator", state: "scored", score: 72 },
                { programId: "p-failed", name: "Failed Accelerator", state: "failed", score: null },
                { programId: "p-other", name: "Other Accelerator", state: "failed", score: null },
                { programId: "p-missing", name: "No Evidence", state: "not_assessed", score: null },
            ],
            progress: { done: 4, total: 4 },
            summary: { scored: 1, notAssessed: 1, unscored: 2 },
            completedAt: "2026-11-02T00:00:01Z",
        }),
        pollError: null,
        resumePolling: jest.fn(),
    });
    renderRunStatus();
    expect(screen.getByText("Completed with gaps")).toBeInTheDocument();
    expect(
        screen.getByText(
            /Scored 1 Program\. .*1 Program could not be assessed.*2 Programs were not scored/
        )
    ).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "3 gaps" }));
    expect(screen.getByRole("link", { name: "No Evidence" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Failed Accelerator" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Scored Accelerator" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByRole("link", { name: "Scored Accelerator" })).toBeInTheDocument();
});

it("counts saved scores, not stopped programs, when a run is cancelled", () => {
    mockUseAccelerators.mockReturnValue({
        activeRun: scoringRun({
            status: "cancelled",
            errorCode: "cancelled",
            programs: 2,
            progress: { done: 2, total: 2 },
            programProgress: [
                { programId: "saved", name: "Saved Program", state: "scored", score: 72 },
                { programId: "stopped", name: "Stopped Program", state: "failed", score: null },
            ],
        }),
    });
    renderRunStatus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("1 / 2 scored")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByRole("img", { name: "72 / 100 fit" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Stopped Program" }).closest("li")).toHaveTextContent(
        "Not scored"
    );
});

describe("dismissing a settled run", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    function renderRun(status: string) {
        const dismissRun = jest.fn();
        mockUseAccelerators.mockReturnValue({
            activeRun: scoringRun({
                status,
                progress: { done: 23, total: 23 },
                completedAt: status === "running" ? null : "2026-11-02T00:00:01Z",
            }),
            pollError: null,
            resumePolling: jest.fn(),
            dismissRun,
        });
        renderRunStatus();
        return dismissRun;
    }

    it("clears a clean completion on its own, but not while the pointer is on it", () => {
        const dismissRun = renderRun("completed");
        const panel = screen.getByText("Completed").closest("section")!;
        fireEvent.pointerEnter(panel);
        act(() => jest.advanceTimersByTime(RUN_AUTO_DISMISS_MS * 2));
        expect(dismissRun).not.toHaveBeenCalled();
        fireEvent.pointerLeave(panel);
        act(() => jest.advanceTimersByTime(RUN_AUTO_DISMISS_MS));
        expect(dismissRun).toHaveBeenCalledTimes(1);
    });

    it("keeps a run with gaps until it is dismissed", () => {
        const dismissRun = renderRun("partial");
        act(() => jest.advanceTimersByTime(RUN_AUTO_DISMISS_MS * 2));
        expect(dismissRun).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        expect(dismissRun).toHaveBeenCalledTimes(1);
    });

    it("offers no dismiss while the run is still going", () => {
        renderRun("running");
        expect(screen.queryByRole("button", { name: "Dismiss" })).not.toBeInTheDocument();
    });
});

it("renders unpublished deal facts as Not published, without invented terms or per-fact links", () => {
    const unpublished = {
        state: "unavailable" as const,
        value: null,
        detail: null,
        claim: null,
        evidenceIds: ["checked"],
    };
    const details = {
        deal: {
            summary: unpublished,
            formatted: unpublished,
            cash: unpublished,
            equity: unpublished,
            instrument: unpublished,
            benefits: unpublished,
            comparable: unpublished,
        },
    } as ProgramDetails;
    renderWithLocale(<DealTab details={details} />, "en");
    // Every unpublished deal fact is named once, on one line, instead of a field per gap.
    expect(screen.getByText(/^Not published: /)).toHaveTextContent(/Upfront cash.*Fixed equity/);
    expect(screen.queryByText(/[$€£]\s?\d|\d\s?%/)).not.toBeInTheDocument();
    // Sources are listed once for the whole Program, not repeated under each fact.
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

it("keeps unchecked facts distinct from unpublished facts", () => {
    renderWithLocale(<DealTab details={undefined} />, "zh-CN");
    expect(screen.getByText(/^尚未核查：/)).toBeInTheDocument();
    expect(screen.queryByText(/^未公布/)).not.toBeInTheDocument();
});

describe("scoring one Program from its page", () => {
    const home = (overrides: object = {}) => ({
        canEdit: true,
        profileReady: true,
        ...overrides,
    });

    it("scores an unassessed Program without re-scoring", () => {
        const match = jest.fn().mockResolvedValue(undefined);
        mockUseAccelerators.mockReturnValue({ home: home(), runBusy: false, match });
        render(<ScoreProgramButton view={view(null, false)} />);
        fireEvent.click(screen.getByRole("button", { name: "Score this Program" }));
        expect(match).toHaveBeenCalledWith([program.id], false);
    });

    it("asks to re-score when the saved result is still current", () => {
        const match = jest.fn().mockResolvedValue(undefined);
        mockUseAccelerators.mockReturnValue({ home: home(), runBusy: false, match });
        render(<ScoreProgramButton view={view(64)} />);
        fireEvent.click(screen.getByRole("button", { name: /Score again/ }));
        expect(match).toHaveBeenCalledWith([program.id], true);
    });

    it.each([
        ["a read-only role", { canEdit: false }, false],
        ["a missing company profile", { profileReady: false }, false],
        ["a run already in progress", {}, true],
    ])("cannot start with %s", (_, overrides, runBusy) => {
        const match = jest.fn();
        mockUseAccelerators.mockReturnValue({ home: home(overrides), runBusy, match });
        render(<ScoreProgramButton view={view(null, false)} />);
        const button = screen.getByRole("button");
        expect(button).toBeDisabled();
        fireEvent.click(button);
        expect(match).not.toHaveBeenCalled();
    });
});
