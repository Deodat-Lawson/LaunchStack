/** @jest-environment jsdom */

/**
 * Metrics as lines by week with the weekly briefs marked: a card per metric
 * with its latest number and change, a + that records a number for it, the
 * … menu (edit the definition, remove the metric after a confirm saying its
 * numbers go too), the questions Vantage asks on the card, the briefs card
 * with a link to each brief, and the recorded-numbers table one click away.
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
        // The latest number, and its change on the week before it.
        expect(within(card).getByText("+29%").parentElement).toHaveTextContent(/^162\s*\+29%$/);
        expect(within(card).getByText(signups.definition)).toBeInTheDocument();
        expect(within(card).getByRole("img", { name: "Signups by week" })).toBeInTheDocument();
        const mrrCard = screen.getByRole("region", { name: "MRR" });
        expect(
            within(mrrCard).getByText("No definition yet — say what counts and what does not.")
        ).toBeInTheDocument();
        expect(within(card).queryByText(/No definition yet/)).toBeNull();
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
