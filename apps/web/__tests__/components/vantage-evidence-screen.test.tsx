/** @jest-environment jsdom */

/**
 * Evidence as a log by week and day: a kind filter and a search over it,
 * each piece opening in place with its text, the day it was added and its
 * link, and the … menu (edit, share or make private, open the link, remove)
 * only on pieces the viewer created. "Nothing logged for over a week" sits
 * on top with Log a conversation and Ignore.
 */
import "@testing-library/jest-dom";
import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";

import type * as VantageApi from "~/app/employer/tools/vantage/api";
import type { EvidenceDto } from "~/app/employer/tools/vantage/api";

jest.mock("sonner", () => ({ toast: Object.assign(jest.fn(), { error: jest.fn() }) }));

const mockApi = {
    evidence: jest.fn(),
    overview: jest.fn(),
    deleteEvidence: jest.fn(),
    patchEvidence: jest.fn(),
    addEvidence: jest.fn(),
};
jest.mock("~/app/employer/tools/vantage/api", () => ({
    ...jest.requireActual<typeof VantageApi>("~/app/employer/tools/vantage/api"),
    vantageApi: new Proxy(
        {},
        { get: (_target, name: string) => mockApi[name as keyof typeof mockApi] }
    ),
}));
let mockCanEdit = true;
jest.mock("~/lib/use-permissions", () => ({
    usePermissions: () => ({
        can: (permission: string) => mockCanEdit && permission === "documents.edit",
    }),
}));

import { EvidenceScreen } from "~/app/employer/tools/vantage/_screens/EvidenceScreen";

import { daysFromToday, evidence, noonOn, TODAY } from "../vantage/capture-factories";
import { overview } from "../vantage/factories";

const mockToast = jest.mocked(toast);

const yesterday = daysFromToday(-1);
const northwind = evidence({
    id: "e-northwind",
    kind: "interview",
    title: "Northwind: approvals sit in email",
    body: "Asked twice about NetSuite.\nWants approvals in Slack.",
    source: "Call with Dana",
    sourceUrl: "https://example.com/northwind-notes",
    observedAt: yesterday,
    createdAt: `${yesterday}T09:00:00`,
});
const pricing = evidence({
    id: "e-pricing",
    kind: "note",
    title: "Pricing page feedback",
    body: "Too many plans on one page.",
    observedAt: yesterday,
    createdAt: `${yesterday}T15:00:00`,
    visibility: "shared",
});
const deck = evidence({
    id: "e-deck",
    kind: "claim",
    title: "Deck says 40% activation",
    body: "Slide 6.",
    source: "Seed deck v3",
    observedAt: daysFromToday(-9),
    createdAt: noonOn(daysFromToday(-9)),
    visibility: "shared",
    canEdit: false,
});

let onFile: EvidenceDto[];

beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    mockCanEdit = true;
    onFile = [northwind, pricing, deck];
    mockApi.evidence.mockImplementation(() => Promise.resolve({ evidence: onFile }));
    mockApi.overview.mockResolvedValue(overview({ today: TODAY, daysSinceLastEntry: 2 }));
    mockApi.deleteEvidence.mockResolvedValue({ ok: true });
    mockApi.patchEvidence.mockImplementation((id: string, patch: Partial<EvidenceDto>) =>
        Promise.resolve({ evidence: { ...onFile.find(e => e.id === id)!, ...patch } })
    );
});

beforeAll(() => {
    Element.prototype.scrollIntoView ??= () => undefined;
});

async function renderScreen() {
    render(<EvidenceScreen />);
    await screen.findByText(northwind.title);
}

const titleButton = (title: string) =>
    screen.getByRole("button", { name: new RegExp(`^${title}`) });

describe("the log", () => {
    it("groups the pieces by week and day, newest first", async () => {
        await renderScreen();

        expect(screen.getByRole("heading", { level: 1, name: "Evidence" })).toBeInTheDocument();
        expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(2);
        const days = screen.getAllByRole("heading", { level: 3 });
        expect(days).toHaveLength(2);
        const titles = screen
            .getAllByRole("button", { expanded: false })
            .map(b => b.textContent ?? "")
            .filter(text => /Northwind|Pricing|Deck/.test(text));
        expect(titles.map(text => text.split(/(?<=email|feedback|activation)/)[0])).toEqual([
            pricing.title,
            northwind.title,
            deck.title,
        ]);
        expect(screen.getAllByText("1 item")).toHaveLength(1);
        expect(screen.getAllByText("2 items")).toHaveLength(1);
    });

    it("filters by kind and by a search over title, text and source", async () => {
        await renderScreen();
        const kinds = screen.getByRole("radiogroup", { name: "Kind" });

        fireEvent.click(within(kinds).getByRole("radio", { name: "Interviews 1" }));
        expect(screen.getByText(northwind.title)).toBeInTheDocument();
        expect(screen.queryByText(pricing.title)).toBeNull();
        expect(screen.queryByText(deck.title)).toBeNull();

        fireEvent.click(within(kinds).getByRole("radio", { name: "All 3" }));
        fireEvent.change(screen.getByRole("searchbox", { name: "Search evidence" }), {
            target: { value: "SEED DECK" },
        });
        expect(screen.getByText(deck.title)).toBeInTheDocument();
        expect(screen.queryByText(northwind.title)).toBeNull();

        fireEvent.change(screen.getByRole("searchbox", { name: "Search evidence" }), {
            target: { value: "nothing like this" },
        });
        expect(screen.getByText("Nothing matches that filter.")).toBeInTheDocument();
    });

    it("opens a piece in place with its text, the day it was added and its link", async () => {
        await renderScreen();

        const button = titleButton(northwind.title);
        expect(button).toHaveAttribute("aria-expanded", "false");
        fireEvent.click(button);
        expect(button).toHaveAttribute("aria-expanded", "true");
        expect(screen.getByText(/Asked twice about NetSuite\./)).toBeInTheDocument();
        expect(screen.getByText(/^Added /)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: /example\.com\/northwind-notes/ })).toHaveAttribute(
            "href",
            northwind.sourceUrl
        );

        fireEvent.click(button);
        expect(screen.queryByText(/Asked twice about NetSuite\./)).toBeNull();
    });
});

describe("the … menu", () => {
    it("is only on the pieces the viewer created", async () => {
        await renderScreen();

        expect(
            screen.getByRole("button", { name: `Actions for ${northwind.title}` })
        ).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: `Actions for ${deck.title}` })).toBeNull();
    });

    it("makes a shared piece private, and removes a piece", async () => {
        const user = userEvent.setup();
        await renderScreen();

        await user.click(screen.getByRole("button", { name: `Actions for ${pricing.title}` }));
        const menu = await screen.findByRole("menu");
        expect(within(menu).getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
        await user.click(within(menu).getByRole("menuitem", { name: "Make private" }));
        expect(mockApi.patchEvidence).toHaveBeenCalledWith(pricing.id, { visibility: "private" });

        await user.click(screen.getByRole("button", { name: `Actions for ${northwind.title}` }));
        const second = await screen.findByRole("menu");
        expect(within(second).getByRole("menuitem", { name: "Open link" })).toBeInTheDocument();
        await user.click(within(second).getByRole("menuitem", { name: "Remove" }));

        expect(mockApi.deleteEvidence).toHaveBeenCalledWith(northwind.id);
        await waitFor(() => expect(screen.queryByText(northwind.title)).toBeNull());
        expect(mockToast).toHaveBeenCalledWith("Removed");
    });
});

describe("Vantage's nudge", () => {
    it("asks for a conversation after a quiet week: Log a conversation opens the form, Ignore sets it aside", async () => {
        mockApi.overview.mockResolvedValue(overview({ today: TODAY, daysSinceLastEntry: 9 }));
        await renderScreen();

        const nudge = await screen.findByRole("article", { name: "Log a conversation" });
        expect(nudge).toHaveTextContent("Nothing logged for 9 days.");
        fireEvent.click(within(nudge).getByRole("button", { name: "Log a conversation" }));
        expect(await screen.findByRole("dialog", { name: "Add evidence" })).toBeInTheDocument();
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

        await act(async () => {
            fireEvent.click(within(nudge).getByRole("button", { name: "Ignore" }));
        });
        expect(screen.queryByRole("article", { name: "Log a conversation" })).toBeNull();
        expect(Object.keys(JSON.parse(window.localStorage.getItem("vantage:hidden:v1")!))).toEqual([
            expect.stringMatching(/^quiet:/),
        ]);
    });
});

describe("empty and read-only", () => {
    it("says what to add when nothing is logged yet", async () => {
        onFile = [];
        render(<EvidenceScreen />);

        expect(await screen.findByText("Nothing here yet")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Add evidence" }));
        expect(await screen.findByRole("dialog", { name: "Add evidence" })).toBeInTheDocument();
    });

    it("shows a member the log without the add button or any menu", async () => {
        mockCanEdit = false;
        await renderScreen();

        expect(screen.queryByRole("button", { name: "Add evidence" })).toBeNull();
        expect(screen.queryByRole("button", { name: /^Actions for / })).toBeNull();
    });
});
