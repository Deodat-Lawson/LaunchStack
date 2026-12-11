/** @jest-environment jsdom */

/**
 * Metrics as lines by week with the weekly briefs marked: a card per metric
 * with its key, its latest number, the change and the period it is for, a +
 * that records a number for it, the … menu (edit the definition, remove the
 * metric after a confirm saying its numbers go too), the questions Vantage
 * asks on the card, the briefs card with a link to each brief, and the
 * recorded-numbers table one click away. A card too narrow for the weeks its
 * numbers are in says so instead of drawing an empty chart, and Import,
 * Define and Record are there before the metrics are read. A viewer without
 * edit rights reads all of it with no way to write: the server refuses every
 * metric write without `documents.edit`.
 */
import "@testing-library/jest-dom";
import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";

import type * as VantageApi from "~/app/employer/tools/vantage/api";
import type { MetricDefinitionDto, MetricObservationDto } from "~/app/employer/tools/vantage/api";

jest.mock("sonner", () => ({ toast: Object.assign(jest.fn(), { error: jest.fn() }) }));

const mockApi = {
    metrics: jest.fn(),
    overview: jest.fn(),
    deleteMetric: jest.fn(),
    deleteObservation: jest.fn(),
    addObservation: jest.fn(),
};
const mockList = jest.fn();
jest.mock("~/app/employer/tools/vantage/api", () => ({
    ...jest.requireActual<typeof VantageApi>("~/app/employer/tools/vantage/api"),
    vantageApi: new Proxy(
        {},
        { get: (_target, name: string) => mockApi[name as keyof typeof mockApi] }
    ),
    weeklyReviewApi: new Proxy({}, { get: () => mockList }),
}));
let mockCanEdit = true;
jest.mock("~/lib/use-permissions", () => ({
    usePermissions: () => ({
        can: (permission: string) => mockCanEdit && permission === "documents.edit",
    }),
}));

import { MetricsScreen } from "~/app/employer/tools/vantage/_screens/MetricsScreen";

import {
    briefList,
    definition,
    mondaysAgo,
    observation,
    THIS_MONDAY,
    TODAY,
} from "../vantage/capture-factories";
import { overview, signals } from "../vantage/factories";

const mockToast = jest.mocked(toast);

const signups = definition();
const mrr = definition({ id: "m-mrr", key: "mrr", name: "MRR", definition: "", unit: "usd" });
const twoWeeksAgo = mondaysAgo(2);
const lastWeek = mondaysAgo(1);
const stripe = observation({ id: "o-stripe", value: 162, source: "Stripe" });
const posthog = observation({ id: "o-posthog", value: 149, source: "PostHog" });

let definitions: MetricDefinitionDto[];
let numbers: MetricObservationDto[];

beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    mockCanEdit = true;
    definitions = [signups, mrr];
    numbers = [
        stripe,
        posthog,
        observation({ id: "o-older", value: 126, periodStart: twoWeeksAgo, source: "Stripe" }),
        observation({
            id: "o-mrr",
            metricId: "m-mrr",
            metricKey: "mrr",
            metricName: "MRR",
            value: 11240,
            source: "Stripe",
        }),
    ];
    mockApi.metrics.mockImplementation(() =>
        Promise.resolve({ definitions, observations: numbers })
    );
    mockApi.overview.mockResolvedValue(
        overview({
            today: TODAY,
            agendaWeek: THIS_MONDAY,
            signals: signals({
                weekStart: THIS_MONDAY,
                metricConflicts: [
                    {
                        metricId: signups.id,
                        key: signups.key,
                        name: signups.name,
                        a: {
                            observationId: stripe.id,
                            value: 162,
                            periodStart: stripe.periodStart,
                            periodEnd: stripe.periodEnd,
                            source: "Stripe",
                        },
                        b: {
                            observationId: posthog.id,
                            value: 149,
                            periodStart: posthog.periodStart,
                            periodEnd: posthog.periodEnd,
                            source: "PostHog",
                        },
                    },
                ],
                metricsWithoutData: [{ metricId: mrr.id, key: mrr.key, name: mrr.name }],
            }),
        })
    );
    mockApi.deleteMetric.mockImplementation((id: string) => {
        definitions = definitions.filter(d => d.id !== id);
        numbers = numbers.filter(o => o.metricId !== id);
        return Promise.resolve({ ok: true });
    });
    mockApi.deleteObservation.mockImplementation((id: string) => {
        numbers = numbers.filter(o => o.id !== id);
        return Promise.resolve({ ok: true });
    });
    mockList.mockResolvedValue(briefList([twoWeeksAgo, lastWeek]));
});

beforeAll(() => {
    Element.prototype.scrollIntoView ??= () => undefined;
});

async function renderScreen() {
    render(<MetricsScreen />);
    return screen.findByRole("region", { name: "Signups" });
}

describe("the cards", () => {
    it("show each metric's latest number with its change, its definition, and its line", async () => {
        const card = await renderScreen();

        expect(screen.getByRole("heading", { level: 1, name: "Metrics" })).toBeInTheDocument();
        expect(
            screen.getByText(
                "Two numbers by week. Dashed lines mark each weekly brief, so you can see what followed a decision."
            )
        ).toBeInTheDocument();
        // The latest number, its change on the week before it, and the period it is for.
        expect(within(card).getByText("+29%").parentElement).toHaveTextContent(
            /^162\s*\+29%\s*for \S/
        );
        expect(within(card).getByText(signups.definition)).toBeInTheDocument();
        expect(within(card).getByRole("img", { name: "Signups by week" })).toBeInTheDocument();
        const mrrCard = screen.getByRole("region", { name: "MRR" });
        expect(
            within(mrrCard).getByText("No definition yet — say what counts and what does not.")
        ).toBeInTheDocument();
        expect(within(card).queryByText(/No definition yet/)).toBeNull();
    });

    it("name each metric's key, and the period its latest number is for", async () => {
        const card = await renderScreen();

        // The key a CSV's metric column can use, beside the name.
        expect(within(card).getByText("signups")).toHaveClass("font-mono");
        expect(
            within(screen.getByRole("region", { name: "MRR" })).getByText("mrr")
        ).toBeInTheDocument();
        // Stripe's 162 is for last week, Monday to Sunday.
        const [, month, day] = /^\d{4}-(\d{2})-(\d{2})$/.exec(stripe.periodStart)!;
        const start = new Date(2000, Number(month) - 1, Number(day)).toLocaleDateString("en", {
            month: "short",
        });
        expect(within(card).getByText(/^for /)).toHaveTextContent(
            new RegExp(`^for ${start} ${Number(day)}\\b`)
        );
    });

    it("mark the weekly briefs on the lines and list them with a link to each", async () => {
        await renderScreen();

        const briefs = await screen.findByRole("region", {
            name: "The weekly briefs on these lines",
        });
        const links = await within(briefs).findAllByRole("link", { name: /^Weekly brief, / });
        expect(links).toHaveLength(2);
        expect(decodeURIComponent(links[1]!.getAttribute("href") ?? "")).toContain(
            `/weekly-brief?week=${lastWeek}&report=run-${lastWeek}`
        );
        expect(within(briefs).getByText("4 numbers recorded.")).toBeInTheDocument();
    });

    it("record a number for the card's own metric from its +", async () => {
        await renderScreen();

        fireEvent.click(screen.getByRole("button", { name: "Record a number for MRR" }));
        const dialog = await screen.findByRole("dialog", { name: "Record a number" });
        expect(within(dialog).getByRole("combobox", { name: "Metric" })).toHaveTextContent("MRR");
    });

    it("ask on the card which of two numbers counts, and which week has none", async () => {
        const card = await renderScreen();

        const conflict = await within(card).findByRole("group", {
            name: /^Two numbers for .*: Stripe says 162, PostHog says 149\.$/,
        });
        expect(within(conflict).getByRole("button", { name: "Keep 162 · Stripe" })).toBeVisible();
        expect(within(conflict).getByRole("button", { name: "Keep 149 · PostHog" })).toBeVisible();
        const mrrCard = screen.getByRole("region", { name: "MRR" });
        expect(
            within(mrrCard).getByRole("group", { name: "No number yet this week for MRR." })
        ).toBeInTheDocument();
    });

    it("Keep removes the other number, and Undo puts it back", async () => {
        const card = await renderScreen();
        mockApi.addObservation.mockImplementation((input: Partial<MetricObservationDto>) => {
            const back = observation({ ...input, id: "o-posthog-again" });
            numbers = [...numbers, back];
            return Promise.resolve({ observations: [back] });
        });

        const conflict = await within(card).findByRole("group", { name: /^Two numbers for / });
        await act(async () => {
            fireEvent.click(within(conflict).getByRole("button", { name: "Keep 162 · Stripe" }));
        });
        expect(mockApi.deleteObservation).toHaveBeenCalledWith(posthog.id);
        const [message, options] = mockToast.mock.calls.at(-1) as unknown as [
            string,
            { action: { label: string; onClick: () => void } },
        ];
        expect(message).toBe("Kept 162 for Signups");
        expect(options.action.label).toBe("Undo");
        await act(async () => options.action.onClick());
        expect(mockApi.addObservation).toHaveBeenCalledWith(
            expect.objectContaining({ metricId: signups.id, value: 149, source: "PostHog" })
        );
    });
});

describe("removing a metric", () => {
    it("asks first, saying every number recorded against it goes too", async () => {
        const user = userEvent.setup();
        await renderScreen();

        await user.click(
            screen.getByRole("button", {
                name: "Actions for MRR",
            })
        );
        await user.click(await screen.findByRole("menuitem", { name: "Remove the metric" }));
        const confirm = await screen.findByRole("dialog", { name: "Remove “MRR”?" });
        expect(confirm).toHaveTextContent(
            "Every number recorded against it goes too. This cannot be undone."
        );
        expect(mockApi.deleteMetric).not.toHaveBeenCalled();

        await user.click(within(confirm).getByRole("button", { name: "Remove metric" }));
        expect(mockApi.deleteMetric).toHaveBeenCalledWith(mrr.id);
        expect(mockToast).toHaveBeenCalledWith("Metric removed");
        await waitFor(() => expect(screen.queryByRole("region", { name: "MRR" })).toBeNull());
    });
});

describe("the recorded numbers", () => {
    it("open from the briefs card as a table, each number with Remove", async () => {
        await renderScreen();

        const toggle = screen.getByRole("button", { name: "Open the table" });
        expect(toggle).toHaveAttribute("aria-expanded", "false");
        fireEvent.click(toggle);
        expect(screen.getByRole("button", { name: "Hide the table" })).toHaveAttribute(
            "aria-expanded",
            "true"
        );
        const table = screen.getByRole("table");
        expect(within(table).getAllByRole("row")).toHaveLength(numbers.length + 1);
        // Metric, value, period, source, note, and the column Remove sits in.
        expect(within(table).getAllByRole("columnheader")).toHaveLength(6);

        await act(async () => {
            fireEvent.click(within(table).getByRole("button", { name: /^Remove Signups 149, / }));
        });
        expect(mockApi.deleteObservation).toHaveBeenCalledWith(posthog.id);
        await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(4));
    });
});

describe("with nothing defined", () => {
    it("says what to define, with Define a metric and Import a CSV", async () => {
        definitions = [];
        numbers = [];
        render(<MetricsScreen />);

        expect(await screen.findByText("No metrics yet")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Define a metric" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Import a CSV" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Record a number" })).toBeNull();
    });
});

describe("before the metrics are read", () => {
    it("offers Import, Define and Record while they are read, Record waiting for a metric", async () => {
        mockApi.metrics.mockReturnValue(new Promise(() => undefined));
        render(<MetricsScreen />);

        expect(screen.getByRole("button", { name: "Import a CSV" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Record a number" })).toBeDisabled();
        fireEvent.click(screen.getByRole("button", { name: "Define a metric" }));
        expect(await screen.findByRole("dialog", { name: "Define a metric" })).toBeInTheDocument();
    });

    it("still offers Import and Define when the metrics cannot be read", async () => {
        mockApi.metrics.mockRejectedValue(new Error("Network down"));
        render(<MetricsScreen />);

        expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Import a CSV" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "Define a metric" })).toBeEnabled();
    });
});

describe("a card narrower than the weeks its numbers are in", () => {
    const churn = definition({
        id: "m-churn",
        key: "churned_accounts",
        name: "Churned accounts",
        definition: "Accounts that cancelled that week",
    });
    let measured: jest.SpyInstance | null = null;

    beforeEach(() => {
        definitions = [signups, churn];
        numbers = [
            stripe,
            // Seven weeks ago: on the axis, but not in the latest four weeks a narrow card shows.
            observation({
                id: "o-churn",
                metricId: churn.id,
                metricKey: churn.key,
                metricName: churn.name,
                value: 3,
                periodStart: mondaysAgo(7),
            }),
        ];
    });

    afterEach(() => {
        measured?.mockRestore();
        measured = null;
    });

    /** Every chart measures 330px wide: the latest four weeks fit. */
    const narrow = () =>
        jest.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
            width: 330,
            height: 190,
            top: 0,
            left: 0,
            right: 330,
            bottom: 190,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });

    it("says its weeks have no numbers, and what the latest is for, instead of an empty chart", async () => {
        measured = narrow();
        await renderScreen();

        const card = screen.getByRole("region", { name: "Churned accounts" });
        expect(within(card).queryByRole("img")).toBeNull();
        expect(
            within(card).getByText(/^No numbers in these weeks; the latest is for .+\.$/)
        ).toBeInTheDocument();
        expect(within(card).getByRole("button", { name: "Record a number" })).toBeInTheDocument();
        // Signups' number is in the weeks shown, so its line is drawn.
        const signupsCard = screen.getByRole("region", { name: "Signups" });
        expect(
            within(signupsCard).getByRole("img", { name: "Signups by week" })
        ).toBeInTheDocument();
    });

    it("draws the number when the card is wide enough for its week", async () => {
        // jsdom measures nothing, so the chart keeps its 600px: all seven weeks.
        await renderScreen();

        const card = screen.getByRole("region", { name: "Churned accounts" });
        expect(
            within(card).getByRole("img", { name: "Churned accounts by week" })
        ).toBeInTheDocument();
        expect(within(card).queryByText(/^No numbers in these weeks/)).toBeNull();
    });

    it("says the same to a viewer, with no Record a number", async () => {
        mockCanEdit = false;
        measured = narrow();
        await renderScreen();

        const card = screen.getByRole("region", { name: "Churned accounts" });
        expect(
            within(card).getByText(/^No numbers in these weeks; the latest is for .+\.$/)
        ).toBeInTheDocument();
        expect(within(card).queryByRole("button")).toBeNull();
    });
});

describe("a viewer without edit rights", () => {
    beforeEach(() => {
        mockCanEdit = false;
    });

    it("reads the cards, which sources disagree, and the table, with no way to write", async () => {
        const card = await renderScreen();

        for (const name of ["Import a CSV", "Define a metric", "Record a number"]) {
            expect(screen.queryByRole("button", { name })).toBeNull();
        }
        expect(screen.queryByRole("button", { name: /^Record a number for / })).toBeNull();
        expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
        // The two sources are still named, since the chart draws both; there is nothing to answer.
        expect(
            within(card).getByText(/^Two numbers for .*: Stripe says 162, PostHog says 149\.$/)
        ).toBeInTheDocument();
        expect(within(card).queryByRole("group")).toBeNull();
        expect(screen.queryByRole("button", { name: /^Keep / })).toBeNull();
        expect(screen.queryByRole("button", { name: "Ignore" })).toBeNull();
        // "No number yet this week" asks for a number the viewer cannot record.
        expect(screen.queryByText("No number yet this week for MRR.")).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Open the table" }));
        const table = screen.getByRole("table");
        expect(within(table).getAllByRole("row")).toHaveLength(numbers.length + 1);
        expect(within(table).getAllByRole("columnheader")).toHaveLength(5);
        expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("gets no Define or Import with nothing defined, nor when the metrics cannot be read", async () => {
        definitions = [];
        numbers = [];
        const first = render(<MetricsScreen />);

        expect(await screen.findByText("No metrics yet")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Define a metric" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Import a CSV" })).toBeNull();
        first.unmount();

        mockApi.metrics.mockRejectedValue(new Error("Network down"));
        render(<MetricsScreen />);

        expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Import a CSV" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Define a metric" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Record a number" })).toBeNull();
    });
});
