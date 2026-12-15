/** @jest-environment jsdom */

import React from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";

import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    FIT_RUBRIC_VERSION,
    type FitDimensionResult,
    type FitDimensions,
    type ProgramView,
    type TrackerOpportunity,
} from "@launchstack/pipelines/accelerators";
import { loadPublishedCatalogue } from "@launchstack/pipelines/accelerators/catalogue";
import { available } from "@launchstack/pipelines/accelerators/intelligence";
import { join } from "node:path";

import { ProgramsScreen } from "~/app/employer/tools/accelerators/_screens/ProgramsScreen";
import { IntroProvider } from "~/app/employer/tools/accelerators/_lib/intro";
import { SelectionProvider } from "~/app/employer/tools/accelerators/_lib/selection";
import { TrackerProvider, latestByProgram } from "~/app/employer/tools/accelerators/_lib/tracker";
import {
    applyVisionFilters,
    DEFAULT_VISION_FILTERS,
} from "~/app/employer/tools/accelerators/_lib/vision-filters";
import {
    DEFAULT_DISCOVERY_FILTERS,
    filterPrograms,
    rankPrograms,
} from "~/app/employer/tools/accelerators/_lib/discovery";
import type { ProgramDetailsMap } from "~/app/employer/tools/accelerators/_lib/details";
import { acceleratorsApi } from "~/app/employer/tools/accelerators/api";
import { renderWithLocale } from "~/i18n/testing/render";
import { programDetails } from "~/server/accelerators/details";
import programFixture from "../../../../fixtures/accelerators/programs/abovea-startup-accelerator.json";

jest.mock("@launchstack/pipelines/accelerators/db", () => ({}));

const mockUseAccelerators = jest.fn();
jest.mock("~/app/employer/tools/accelerators/_lib/context", () => ({
    ...jest.requireActual("~/app/employer/tools/accelerators/_lib/context"),
    useAccelerators: () => mockUseAccelerators(),
}));

let mockSearch = "";
jest.mock("~/components/tool-app/nav", () => ({
    useToolNav: () => ({ entryKey: 1 }),
    useToolPathname: () => "/accelerators",
    useToolRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
    useToolSearchParams: () => new URLSearchParams(mockSearch),
}));
jest.mock("~/components/tool-app/ToolLink", () => ({
    ToolLink: ({ href, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
        <a href={href} {...rest}>
            {children}
        </a>
    ),
}));
jest.mock("~/app/employer/tools/accelerators/api", () => ({
    ...jest.requireActual("~/app/employer/tools/accelerators/api"),
    acceleratorsApi: { tracker: { list: jest.fn() } },
}));

// A returning visitor: the list, not the first-visit intro, takes the screen.
beforeEach(() => window.localStorage.setItem("accelerators.intro.v1:local", "dismissed"));

// jsdom does not provide structuredClone, which the catalogue loader uses.
globalThis.structuredClone ??= <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const baseProgram = CatalogueProgramSchema.parse(programFixture);
const baseline = loadPublishedCatalogue(join(__dirname, "../../../../fixtures/accelerators"))
    .dossiers[0]!;
const today = new Date().toISOString().slice(0, 10);
const inTenDays = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);

const unknownDimension: FitDimensionResult = {
    score: null,
    applicable: true,
    note: "Unknown",
    evidence: { sourceIds: [], companyEvidenceIds: [] },
};
const dimensions = Object.fromEntries(
    FIT_DIMENSION_KEYS.map(key => [key, unknownDimension])
) as FitDimensions;

function view(
    id: string,
    name: string,
    score: number | null,
    eligibility: "unknown" | "ineligible" = "unknown"
): ProgramView {
    const matched = score !== null;
    return {
        program: { ...baseProgram, id, name },
        contentHash: "v1",
        fit: matched
            ? {
                  rubricVersion: FIT_RUBRIC_VERSION,
                  // A confirmed "ineligible" (review finding A5): the requirement and the
                  // company evidence that fails it are cited, and its dimension is graded 0.
                  eligibility:
                      eligibility === "ineligible"
                          ? {
                                status: eligibility,
                                note: "",
                                evidence: { sourceIds: ["terms"], companyEvidenceIds: [1] },
                            }
                          : { status: eligibility, note: "" },
                  dimensions:
                      eligibility === "ineligible"
                          ? {
                                ...dimensions,
                                stage: {
                                    ...unknownDimension,
                                    score: 0,
                                    evidence: { sourceIds: ["terms"], companyEvidenceIds: [1] },
                                },
                            }
                          : dimensions,
                  overall: { score, missing: 0, deduction: 0 },
              }
            : null,
        freshness: matched
            ? { status: "current", reasons: [], assessedAt: "2026-11-02T00:00:00Z" }
            : { status: "not_assessed", reasons: [], assessedAt: null },
    };
}

function dossierFor(id: string, sector: string | null, deadline: string | null) {
    const dossier = structuredClone(baseline);
    const evidence = [dossier.evidence[0]!.id];
    dossier.tags = sector
        ? [{ id: `sector-${sector}`, facet: "sector", label: sector, evidenceIds: evidence }]
        : [];
    dossier.batches.cycles = deadline
        ? [
              {
                  id: `${id}-next`,
                  label: "Next",
                  announcedDeadline: available(
                      { at: null, dateOnly: deadline, timezone: null, rolling: false },
                      evidence,
                      "fact"
                  ),
              },
          ]
        : [];
    return programDetails(dossier);
}

const programs = [
    view("alpha", "Alpha Labs", 82),
    view("bravo", "Bravo Ventures", 55, "ineligible"),
    view("charlie", "Charlie Works", 30),
    view("delta", "Delta Studio", null),
    view("echo", "Echo Foundry", 67),
];
const details: ProgramDetailsMap = {
    alpha: dossierFor("alpha", "Climate", null),
    bravo: dossierFor("bravo", "Fintech", null),
    charlie: dossierFor("charlie", "Climate", inTenDays),
    echo: dossierFor("echo", "Health", null),
};

function opportunity(
    id: string,
    programId: string,
    updatedAt: string,
    status: TrackerOpportunity["status"] = "shortlisted"
): TrackerOpportunity {
    return {
        id,
        programId,
        cycleId: null,
        priority: "medium",
        status,
        notes: "",
        submittedOn: null,
        nextAction: null,
        plannedDeadline: null,
        plannedDeadlineOn: null,
        createdAt: "2026-11-01T00:00:00Z",
        updatedAt,
        tasks: [],
    };
}

it("keeps the first of two tracker items updated at the same time", () => {
    const first = opportunity("one", "alpha", "2026-11-05T00:00:00Z");
    const second = opportunity("two", "alpha", "2026-11-05T00:00:00Z");
    expect(latestByProgram([first, second]).get("alpha")).toBe(first);

    const older = opportunity("old", "bravo", "2026-11-01T00:00:00Z");
    const newer = opportunity("new", "bravo", "2026-11-09T00:00:00Z");
    expect(latestByProgram([older, newer]).get("bravo")).toBe(newer);
    expect(latestByProgram([newer, older]).get("bravo")).toBe(newer);
    expect(latestByProgram([]).size).toBe(0);
});

/** The list stays readable behind the open Filters sheet, which hides it from assistive tech. */
function snapshot() {
    const list = screen
        .getByRole("heading", { name: "All Programs", hidden: true })
        .closest("section")!;
    const rows = within(list)
        .getAllByRole("link", { hidden: true })
        .map(link => link.textContent);
    const figures = screen.getAllByRole("listitem", { hidden: true }).map(item => item.textContent);
    const dialog = screen.getByRole("dialog");
    const options = within(dialog)
        .getAllByText(/./)
        .map(node => node.textContent);
    return { rows, figures, options };
}

it("shows the same rows, header figures, facet counts and tracked badges after a filter round trip", async () => {
    mockUseAccelerators.mockReturnValue({
        home: {
            programs,
            details,
            costs: { matchPerProgram: 1 },
            canEdit: true,
            profileReady: true,
        },
        runBusy: false,
        match: jest.fn(),
    });
    jest.mocked(acceleratorsApi.tracker.list).mockResolvedValue({
        opportunities: [
            opportunity("old", "alpha", "2026-11-01T00:00:00Z", "shortlisted"),
            opportunity("new", "alpha", "2026-11-09T00:00:00Z", "applied"),
        ],
    });
    mockSearch = "";
    // A fresh element each time, so React re-renders instead of reusing the last one.
    const ui = () => (
        <TrackerProvider>
            <SelectionProvider>
                <IntroProvider>
                    <ProgramsScreen />
                </IntroProvider>
            </SelectionProvider>
        </TrackerProvider>
    );
    const { rerender } = renderWithLocale(ui(), "en");
    await screen.findAllByText(/Applied/);
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    const before = snapshot();

    const ranked = rankPrograms(programs, "en");
    const expected = applyVisionFilters(
        filterPrograms(ranked, DEFAULT_DISCOVERY_FILTERS, details),
        DEFAULT_VISION_FILTERS,
        { details, tracker: [], today }
    );
    expect(before.rows).toHaveLength(expected.length);
    expected.forEach((item, index) => expect(before.rows[index]).toContain(item.program.name));
    expect(before.rows.join("|")).not.toContain("Bravo Ventures");
    expect(before.rows[0]).toContain("Applied");
    expect(before.figures.join("|")).toContain("1closing in 30 days");
    expect(before.options).toContain("Climate");

    mockSearch = "tracked=tracked&sector=sector-Climate";
    rerender(ui());
    const filtered = snapshot();
    expect(filtered.rows).toHaveLength(1);
    expect(filtered.rows[0]).toContain("Alpha Labs");

    mockSearch = "";
    rerender(ui());
    await act(async () => {});
    expect(snapshot()).toEqual(before);
});

it("keeps hand-picked Programs through a filter change and scores exactly those", async () => {
    const match = jest.fn().mockResolvedValue(undefined);
    mockUseAccelerators.mockReturnValue({
        home: {
            programs,
            details,
            costs: { matchPerProgram: 1 },
            canEdit: true,
            profileReady: true,
        },
        runBusy: false,
        match,
    });
    jest.mocked(acceleratorsApi.tracker.list).mockResolvedValue({ opportunities: [] });
    mockSearch = "";
    const ui = () => (
        <TrackerProvider>
            <SelectionProvider>
                <IntroProvider>
                    <ProgramsScreen />
                </IntroProvider>
            </SelectionProvider>
        </TrackerProvider>
    );
    const { rerender } = renderWithLocale(ui(), "en");
    fireEvent.click(await screen.findByRole("button", { name: "Select" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Alpha Labs" }));
    expect(screen.getByText("1 Program selected")).toBeInTheDocument();

    // A filter that hides the pick does not drop it.
    mockSearch = "q=no-such-program";
    rerender(ui());
    expect(screen.queryByRole("checkbox", { name: "Select Alpha Labs" })).not.toBeInTheDocument();
    expect(screen.getByText("1 Program selected")).toBeInTheDocument();

    // Alpha's saved result is current, so the only way to score the pick is to re-score it.
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Re-score 1 Program" }));
    });
    expect(match).toHaveBeenCalledWith(["alpha"], true);
    expect(screen.queryByText("1 Program selected")).not.toBeInTheDocument();
});
