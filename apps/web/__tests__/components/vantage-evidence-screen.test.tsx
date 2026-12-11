/** @jest-environment jsdom */

/**
 * Evidence as a log by week and day: a kind filter and a search over it,
 * each piece opening in place with its text, the day it was added and its
 * link, and the … menu (edit, share or make private, open the link, remove)
 * only on pieces the viewer created. Only an http(s) link is linked or
 * opened; any other address is plain text, and the dialog refuses one before
 * it is saved. "Nothing logged for over a week"
 * sits on top with Log a conversation and Ignore, and Add evidence is there
 * before the log is read.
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
import { evidenceHref } from "~/app/employer/tools/vantage/_lib/evidenceLog";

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
        // V2's brief does not read the log, so the nudge promises no draft.
        expect(nudge).not.toHaveTextContent(/draft/);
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
        // What V2 keeps for each piece, with no promise that the brief cites it.
        expect(
            screen.getByText(
                "Paste a customer conversation, drop in a note from a call, keep a link, or write down a claim from a deck. Each item keeps the day it is about and where it came from."
            )
        ).toBeInTheDocument();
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

describe("adding before the log is read", () => {
    it("offers Add evidence while the log is still being read", async () => {
        mockApi.evidence.mockReturnValue(new Promise(() => undefined));
        render(<EvidenceScreen />);

        fireEvent.click(screen.getByRole("button", { name: "Add evidence" }));
        expect(await screen.findByRole("dialog", { name: "Add evidence" })).toBeInTheDocument();
    });

    it("still offers it when the log cannot be read", async () => {
        mockApi.evidence.mockRejectedValue(new Error("Network down"));
        render(<EvidenceScreen />);

        expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Add evidence" })).toBeInTheDocument();
    });

    it("never offers it to a member without edit rights", async () => {
        mockCanEdit = false;
        mockApi.evidence.mockRejectedValue(new Error("Network down"));
        render(<EvidenceScreen />);

        expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Add evidence" })).toBeNull();
    });
});

describe("a link that is not a web address", () => {
    // Stored as given: the server takes any URL, and a script URL is a URL.
    const scriptUrl = ["javascript", ":alert(document.domain)"].join("");
    const pasted = evidence({
        id: "e-pasted",
        kind: "link",
        title: "Pasted from the chat",
        body: "The link from the call.",
        sourceUrl: scriptUrl,
        observedAt: yesterday,
        createdAt: `${yesterday}T11:00:00`,
    });

    it("is shown as plain text, never linked, and the menu offers no Open link", async () => {
        const user = userEvent.setup();
        onFile = [pasted, northwind];
        await renderScreen();

        fireEvent.click(titleButton(pasted.title));
        expect(screen.getByText(scriptUrl)).toBeInTheDocument();
        expect(screen.getByText(scriptUrl).closest("a")).toBeNull();
        expect(screen.queryByRole("link", { name: new RegExp(scriptUrl.slice(0, 10)) })).toBeNull();

        await user.click(screen.getByRole("button", { name: `Actions for ${pasted.title}` }));
        const menu = await screen.findByRole("menu");
        expect(within(menu).getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
        expect(within(menu).queryByRole("menuitem", { name: "Open link" })).toBeNull();
    });

    it("opens an http(s) link from the menu, and nothing else", async () => {
        const user = userEvent.setup();
        const open = jest.spyOn(window, "open").mockReturnValue(null);
        await renderScreen();

        await user.click(screen.getByRole("button", { name: `Actions for ${northwind.title}` }));
        await user.click(await screen.findByRole("menuitem", { name: "Open link" }));
        expect(open).toHaveBeenCalledWith(northwind.sourceUrl, "_blank", "noopener,noreferrer");
        open.mockRestore();
    });

    it("is refused in the dialog before it is saved, which stays open with what was typed", async () => {
        const user = userEvent.setup();
        mockApi.addEvidence.mockImplementation((input: Partial<EvidenceDto>) =>
            Promise.resolve({ evidence: evidence({ ...input, id: "e-new" }) })
        );
        const refused =
            "That link is not a web address. Use one that starts with https:// or http://.";
        await renderScreen();

        await user.click(screen.getByRole("button", { name: "Add evidence" }));
        const dialog = await screen.findByRole("dialog", { name: "Add evidence" });
        await user.type(within(dialog).getByLabelText("Title"), "Link from the call");
        await user.type(within(dialog).getByLabelText("What happened"), "Dana sent it after.");
        const link = within(dialog).getByLabelText("Link");
        await user.type(link, "javascript:alert(1)");
        await user.click(within(dialog).getByRole("button", { name: "Add evidence" }));

        expect(mockApi.addEvidence).not.toHaveBeenCalled();
        expect(within(dialog).getByRole("alert")).toHaveTextContent(refused);
        expect(link).toHaveAttribute("aria-invalid", "true");
        expect(link).toHaveAccessibleDescription(refused);
        expect(link).toHaveFocus();
        expect(screen.getByRole("dialog", { name: "Add evidence" })).toBe(dialog);
        expect(within(dialog).getByLabelText("Title")).toHaveValue("Link from the call");
        expect(within(dialog).getByLabelText("What happened")).toHaveValue("Dana sent it after.");
        expect(link).toHaveValue("javascript:alert(1)");

        // Changing the link takes the message away; a web address is saved.
        await user.clear(link);
        expect(within(dialog).queryByRole("alert")).toBeNull();
        expect(link).not.toHaveAttribute("aria-invalid");
        await user.type(link, "https://example.com/call-notes");
        await user.click(within(dialog).getByRole("button", { name: "Add evidence" }));
        expect(mockApi.addEvidence).toHaveBeenCalledTimes(1);
        expect(mockApi.addEvidence).toHaveBeenCalledWith(
            expect.objectContaining({
                title: "Link from the call",
                sourceUrl: "https://example.com/call-notes",
            })
        );
    });

    it("holds an edit until a stored script link is fixed or cleared", async () => {
        const user = userEvent.setup();
        onFile = [pasted, northwind];
        await renderScreen();

        await user.click(screen.getByRole("button", { name: `Actions for ${pasted.title}` }));
        await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
        const dialog = await screen.findByRole("dialog", { name: "Edit evidence" });
        const link = within(dialog).getByLabelText("Link");
        expect(link).toHaveValue(scriptUrl);

        await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
        expect(mockApi.patchEvidence).not.toHaveBeenCalled();
        expect(within(dialog).getByRole("alert")).toHaveTextContent(
            /^That link is not a web address\./
        );

        await user.clear(link);
        await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
        expect(mockApi.patchEvidence).toHaveBeenCalledWith(
            pasted.id,
            expect.objectContaining({ title: pasted.title, sourceUrl: null })
        );
    });

    it("lets only http and https through", () => {
        expect(evidenceHref("https://example.com/notes")).toBe("https://example.com/notes");
        expect(evidenceHref("HTTP://example.com")).toBe("http://example.com/");
        for (const url of [
            scriptUrl,
            ` ${scriptUrl.toUpperCase()}`,
            "data:text/html,hello",
            "vbscript:msgbox",
            "file:///etc/hosts",
            "ftp://example.com/file",
            "example.com/no-scheme",
            "",
            null,
            undefined,
        ]) {
            expect(evidenceHref(url)).toBeNull();
        }
    });
});
