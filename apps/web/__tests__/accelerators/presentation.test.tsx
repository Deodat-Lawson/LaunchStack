/** @jest-environment jsdom */

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";

import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    FIT_RUBRIC_VERSION,
    type FitDimensionResult,
    type FitDimensions,
    type ProgramView,
} from "@launchstack/pipelines/accelerators";

import { DealTab } from "~/app/employer/tools/accelerators/_components/ProgramDetailsSections";
import type { ProgramDetails } from "~/app/employer/tools/accelerators/_lib/details";
import programFixture from "../../../../fixtures/accelerators/programs/abovea-startup-accelerator.json";
import { FitPanel } from "~/app/employer/tools/accelerators/_components/FitPanel";
import { FitStatus, Narrative } from "~/app/employer/tools/accelerators/_components/ProgramFacts";
import { RunStatus } from "~/app/employer/tools/accelerators/_components/RunStatus";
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
    return {
        id: "41",
        status: "running",
        programs: 23,
        progress: { done: 1, total: 3 },
        summary: null,
        errorCode: null,
        createdAt: "2026-11-02T00:00:00Z",
        startedAt: "2026-11-02T00:00:00Z",
        completedAt: null,
        ...overrides,
    };
}

it("shows a live run's progress in finished batches", () => {
    mockUseAccelerators.mockReturnValue({
        activeRun: scoringRun({}),
        pollError: null,
        resumePolling: jest.fn(),
    });
    renderWithLocale(<RunStatus />, "en");
    expect(screen.getByText("Scoring 23 Programs")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "33");
    expect(screen.getAllByText("1 of 3 batches done")).not.toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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
    renderWithLocale(<RunStatus />, "zh-CN");
    expect(screen.getByRole("alert")).toHaveTextContent(/\p{Script=Han}/u);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/access_revoked/);
});

it("reports what a run with failed batches still scored", () => {
    mockUseAccelerators.mockReturnValue({
        activeRun: scoringRun({
            status: "partial",
            progress: { done: 3, total: 3 },
            summary: { scored: 19, notAssessed: 1, unscored: 3 },
            completedAt: "2026-11-02T00:00:01Z",
        }),
        pollError: null,
        resumePolling: jest.fn(),
    });
    renderWithLocale(<RunStatus />, "en");
    expect(screen.getByText("Completed with gaps")).toBeInTheDocument();
    expect(
        screen.getByText(
            /Scored 19 Programs\. .*1 Program could not be assessed.*3 Programs were not scored/
        )
    ).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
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
