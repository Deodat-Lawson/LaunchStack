/** @jest-environment jsdom */

/**
 * What Vantage asks on the numbers screen, wired the way MetricsScreen wires
 * it: two sources disagreeing about a metric (keep one, the other is removed,
 * Undo records it again exactly as it was) and metrics with no number this
 * week (record it, or ignore it for the week). The questions sit on the
 * metric they are about, as a caption with its answers under it.
 */
import React, { useCallback, useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { toast } from "sonner";

import type * as VantageApi from "~/app/employer/tools/vantage/api";
import type {
    MetricObservationDto,
    ObservationInput,
    WeeklySignals,
} from "~/app/employer/tools/vantage/api";

jest.mock("sonner", () => ({ toast: Object.assign(jest.fn(), { error: jest.fn() }) }));

const mockDeleteObservation = jest.fn();
const mockAddObservation = jest.fn();
jest.mock("~/app/employer/tools/vantage/api", () => ({
    ...jest.requireActual<typeof VantageApi>("~/app/employer/tools/vantage/api"),
    vantageApi: {
        deleteObservation: (...args: unknown[]) => mockDeleteObservation(...args),
        addObservation: (...args: unknown[]) => mockAddObservation(...args),
    },
}));

import {
    ConflictCaption,
    MissingRow,
    conflictId,
    metricQuestions,
} from "~/app/employer/tools/vantage/_components/MetricSuggestions";
import { useOneClick } from "~/app/employer/tools/vantage/_lib/actions";
import { addDaysIso, todayIso } from "~/app/employer/tools/vantage/_lib/format";
import { useHiddenSuggestions } from "~/app/employer/tools/vantage/_lib/hidden";

import { WEEK, signals } from "../vantage/factories";

const mockToast = jest.mocked(toast);

type Conflict = WeeklySignals["metricConflicts"][number];

const stripe = {
    observationId: "o-stripe",
    value: 120,
    periodStart: "2026-09-28",
    periodEnd: "2026-10-04",
    source: "Stripe",
};
const mixpanel = {
    observationId: "o-mixpanel",
    value: 95,
    periodStart: "2026-09-28",
    periodEnd: "2026-10-04",
    source: "Mixpanel",
};
const signups: Conflict = {
    metricId: "m-signups",
    key: "signups",
    name: "Signups",
    a: stripe,
    b: mixpanel,
};

function observation(over: Partial<MetricObservationDto>): MetricObservationDto {
    return {
        id: "o",
        metricId: "m-signups",
        metricKey: "signups",
        metricName: "Signups",
        value: 0,
        periodStart: "2026-09-28",
        periodEnd: "2026-10-04",
        source: null,
        note: null,
        createdAt: "2026-10-03T09:00:00.000Z",
        ...over,
    };
}

/** The numbers on file. A conflict is there while both of its numbers are. */
let onFile: MetricObservationDto[];

function read(): WeeklySignals {
    const ids = new Set(onFile.map(o => o.id));
    const restored = (side: Conflict["a"]) =>
        onFile.find(o => o.id === side.observationId || o.id === `${side.observationId}-again`);
    const a = restored(stripe);
    const b = restored(mixpanel);
    return signals({
        metricConflicts:
            a && b
                ? [
                      {
                          ...signups,
                          a: { ...stripe, observationId: a.id },
                          b: { ...mixpanel, observationId: b.id },
                      },
                  ]
                : [],
        metricsWithoutData: ids.has("o-mrr")
            ? []
            : [{ metricId: "m-mrr", key: "mrr", name: "MRR" }],
    });
}

const onRecord = jest.fn();

/** The questions as MetricsScreen lays them out: each conflict, then each metric missing a number. */
function Harness() {
    const [data, setData] = useState(() => ({ signals: read(), observations: onFile }));
    const refresh = useCallback(async () => {
        await Promise.resolve();
        setData({ signals: read(), observations: onFile });
    }, []);
    const { act: answer, gone } = useOneClick(refresh);
    const hidden = useHiddenSuggestions();
    const { conflicts, missing } = metricQuestions(data.signals, WEEK, gone, hidden);
    const names = new Map(data.signals.metricsWithoutData.map(m => [m.metricId, m.name]));
    return (
        <>
            {[...conflicts.values()].flat().map(c => (
                <ConflictCaption
                    key={conflictId(c)}
                    conflict={c}
                    observations={data.observations}
                    act={answer}
                />
            ))}
            {[...missing].map(id => (
                <MissingRow
                    key={id}
                    metricId={id}
                    name={names.get(id) ?? id}
                    week={WEEK}
                    act={answer}
                    onRecord={onRecord}
                />
            ))}
        </>
    );
}

const settle = () => act(() => new Promise<void>(r => setTimeout(r, 0)));
const CONFLICT = "Two numbers for Sep 28 – Oct 4: Stripe says 120, Mixpanel says 95.";
const MISSING = "No number yet this week for MRR.";
const group = (name: string) => screen.getByRole("group", { name });
const queryGroup = (name: string) => screen.queryByRole("group", { name });
const hiddenStore = () =>
    JSON.parse(window.localStorage.getItem("vantage:hidden:v1") ?? "{}") as Record<string, string>;

function lastToast() {
    const call = mockToast.mock.calls.at(-1) as unknown as
        | [string, { description?: string; action?: { label: string; onClick: () => void } }]
        | undefined;
    if (!call) throw new Error("no toast was shown");
    return { message: call[0], options: call[1] };
}

async function undo() {
    const { options } = lastToast();
    expect(options.action?.label).toBe("Undo");
    act(() => options.action?.onClick());
    await settle();
}

beforeEach(() => {
    window.localStorage.clear();
    jest.clearAllMocks();
    onFile = [
        observation({ id: "o-stripe", value: 120, source: "Stripe" }),
        observation({
            id: "o-mixpanel",
            value: 95,
            source: "Mixpanel",
            note: "From the weekly export",
        }),
    ];
    mockDeleteObservation.mockImplementation((id: string) => {
        onFile = onFile.filter(o => o.id !== id);
        return Promise.resolve({ ok: true });
    });
    mockAddObservation.mockImplementation((input: ObservationInput) => {
        const back = observation({
            ...input,
            id: input.source === "Stripe" ? "o-stripe-again" : "o-mixpanel-again",
        });
        onFile = [...onFile, back];
        return Promise.resolve({ observations: [back] });
    });
});

describe("numbers that disagree", () => {
    it("say which week and both numbers, with Keep, Keep and Ignore under the sentence", () => {
        render(<Harness />);
        const answers = group(CONFLICT);

        expect(screen.getByText(CONFLICT)).toBeInTheDocument();
        expect(within(answers).getByRole("button", { name: "Keep 120 · Stripe" })).toBeVisible();
        expect(within(answers).getByRole("button", { name: "Keep 95 · Mixpanel" })).toBeVisible();
        expect(within(answers).getByRole("button", { name: "Ignore" })).toBeVisible();
        expect(mockDeleteObservation).not.toHaveBeenCalled();
    });

    it("Keep A removes B, and Undo records B again exactly as it was", async () => {
        render(<Harness />);

        fireEvent.click(within(group(CONFLICT)).getByRole("button", { name: "Keep 120 · Stripe" }));
        expect(queryGroup(CONFLICT)).toBeNull();
        await settle();

        expect(mockDeleteObservation).toHaveBeenCalledTimes(1);
        expect(mockDeleteObservation).toHaveBeenCalledWith("o-mixpanel");
        expect(lastToast().message).toBe("Kept 120 for Signups");
        expect(lastToast().options.description).toBe("Removed 95 (Mixpanel)");
        expect(queryGroup(CONFLICT)).toBeNull();

        await undo();

        expect(mockAddObservation).toHaveBeenCalledWith({
            metricId: "m-signups",
            value: 95,
            periodStart: "2026-09-28",
            periodEnd: "2026-10-04",
            source: "Mixpanel",
            note: "From the weekly export",
        });
        expect(group(CONFLICT)).toBeInTheDocument();
    });

    it("Keep B removes A, and Undo restores A with no note when it had none", async () => {
        render(<Harness />);

        await act(async () => {
            fireEvent.click(
                within(group(CONFLICT)).getByRole("button", { name: "Keep 95 · Mixpanel" })
            );
        });
        await settle();

        expect(mockDeleteObservation).toHaveBeenCalledWith("o-stripe");
        await undo();

        expect(mockAddObservation).toHaveBeenCalledWith({
            metricId: "m-signups",
            value: 120,
            periodStart: "2026-09-28",
            periodEnd: "2026-10-04",
            source: "Stripe",
            note: null,
        });
    });

    it("Ignore keeps both numbers and sets the question aside on this browser", async () => {
        render(<Harness />);

        await act(async () => {
            fireEvent.click(within(group(CONFLICT)).getByRole("button", { name: "Ignore" }));
        });

        expect(queryGroup(CONFLICT)).toBeNull();
        expect(mockDeleteObservation).not.toHaveBeenCalled();
        expect(mockAddObservation).not.toHaveBeenCalled();
        expect(hiddenStore()).toEqual({
            "conflict:o-stripe:o-mixpanel": addDaysIso(todayIso(), 60),
        });
        expect(lastToast().message).toBe("Ignored — both numbers stay");
        expect(lastToast().options.action?.label).toBe("Undo");
    });

    it("say two numbers without sources when one side has none", () => {
        const unsourced: Conflict = { ...signups, b: { ...mixpanel, source: null } };
        render(
            <ConflictCaption conflict={unsourced} observations={[]} act={() => Promise.resolve()} />
        );
        const answers = group("Two numbers for Sep 28 – Oct 4: 120 and 95.");

        expect(within(answers).getByRole("button", { name: "Keep 120 · Stripe" })).toBeVisible();
        expect(within(answers).getByRole("button", { name: "Keep 95 · no source" })).toBeVisible();
    });

    it("say which sources disagree, with no answers, to a viewer who may not write", () => {
        render(<ConflictCaption conflict={signups} observations={[]} />);

        expect(screen.getByText(CONFLICT)).toBeInTheDocument();
        expect(screen.queryByRole("group")).toBeNull();
        expect(screen.queryByRole("button")).toBeNull();
    });
});

describe("no number this week", () => {
    it("Record it opens that metric, and Ignore hides it for the week", async () => {
        render(<Harness />);
        const row = group(MISSING);

        fireEvent.click(within(row).getByRole("button", { name: "Record it" }));
        expect(onRecord).toHaveBeenCalledWith("m-mrr");

        await act(async () => {
            fireEvent.click(within(row).getByRole("button", { name: "Ignore" }));
        });

        expect(queryGroup(MISSING)).toBeNull();
        expect(hiddenStore()).toEqual({ [`numbers:${WEEK}:m-mrr`]: addDaysIso(todayIso(), 7) });
        expect(mockAddObservation).not.toHaveBeenCalled();
    });

    it("shows nothing when there is nothing to settle", () => {
        onFile = [observation({ id: "o-mrr", metricId: "m-mrr" })];
        const { container } = render(<Harness />);

        expect(container).toBeEmptyDOMElement();
    });
});

describe("metricQuestions", () => {
    const none = new Set<string>();
    const twoConflicts = signals({
        metricConflicts: [
            signups,
            {
                ...signups,
                a: { ...stripe, observationId: "o-2" },
                b: { ...mixpanel, observationId: "o-3" },
            },
        ],
        metricsWithoutData: [{ metricId: "m-mrr", key: "mrr", name: "MRR" }],
    });

    it("groups the conflicts by metric and lists the metrics missing a number", () => {
        const { conflicts, missing } = metricQuestions(twoConflicts, WEEK, none, none);

        expect(conflicts.get("m-signups")?.map(conflictId)).toEqual([
            "conflict:o-stripe:o-mixpanel",
            "conflict:o-2:o-3",
        ]);
        expect([...missing]).toEqual(["m-mrr"]);
    });

    it("leaves out what was answered on this page or set aside on this browser", () => {
        const { conflicts, missing } = metricQuestions(
            twoConflicts,
            WEEK,
            new Set(["conflict:o-2:o-3"]),
            new Set(["conflict:o-stripe:o-mixpanel", `numbers:${WEEK}:m-mrr`])
        );

        expect(conflicts.size).toBe(0);
        expect(missing.size).toBe(0);
    });

    it("asks about missing numbers only for a known week, and nothing without signals", () => {
        expect(metricQuestions(twoConflicts, null, none, none).missing.size).toBe(0);
        const empty = metricQuestions(null, WEEK, none, none);
        expect(empty.conflicts.size).toBe(0);
        expect(empty.missing.size).toBe(0);
    });
});
