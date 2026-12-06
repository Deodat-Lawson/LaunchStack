/** @jest-environment jsdom */

/**
 * The New segments review: text handed over from Chat's "Make segments" or
 * the paste box is drafted once into one segment per kind of buyer; places
 * are checked once for all of them; Create waits until every ticked row has
 * a kind and every place is settled, then makes them together.
 */
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";

import type { CheckedPlace, SegmentDraft } from "~/app/employer/tools/growth/prospects/api";

const mockDraft = jest.fn();
const mockCheck = jest.fn();
const mockCreateMany = jest.fn();
const mockSuggestion = jest.fn();
jest.mock("~/app/employer/tools/growth/prospects/api", () => ({
    prospectsApi: {
        draftSegments: (...a: unknown[]) => mockDraft(...a),
        checkPlaces: (...a: unknown[]) => mockCheck(...a),
        createSegments: (...a: unknown[]) => mockCreateMany(...a),
        segmentSuggestion: () => mockSuggestion(),
        recentChatAnswers: () => Promise.resolve({ answers: [] }),
    },
}));
const mockStartRun = jest.fn();
const mockReload = jest.fn();
const mockSetSegment = jest.fn();
jest.mock("~/app/employer/tools/growth/prospects/_lib/context", () => ({
    useProspects: () => ({
        startRun: (...a: unknown[]) => mockStartRun(...a),
        reloadSegments: () => mockReload(),
        setSegmentId: (...a: unknown[]) => mockSetSegment(...a),
    }),
}));
let mockSearch = new URLSearchParams();
const mockReplace = jest.fn();
const mockPush = jest.fn();
jest.mock("~/components/tool-app/nav", () => ({
    useToolSearchParams: () => mockSearch,
    useToolRouter: () => ({
        push: mockPush,
        replace: mockReplace,
        back: jest.fn(),
        forward: jest.fn(),
    }),
}));
jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

import { NewSegmentsScreen } from "~/app/employer/tools/growth/prospects/_screens/NewSegmentsScreen";
import { putHandoff, type SegmentDraftHandoff } from "~/lib/tool-app/handoff";

const ANSWER: SegmentDraftHandoff = {
    kind: "segment-draft",
    text: "PickBot sells to third-party logistics providers, e-commerce fulfilment centres and returns processors.",
    question: "Who buys PickBot?",
    from: "chat",
};

function draft(over: Partial<SegmentDraft> = {}): SegmentDraft {
    return {
        segments: [
            { name: "Third-party logistics", kinds: ["third-party logistics providers"] },
            { name: "E-commerce fulfilment", kinds: ["e-commerce fulfilment centres"] },
            { name: "Returns processing", kinds: ["returns processors"] },
        ],
        offering: "PickBot: picking robots that work alongside warehouse staff.",
        offeringSource: "profile",
        usedBy: "warehouse managers",
        notFit: "Warehouses with fewer than 50 staff.",
        places: [],
        notKept: ["where the pilots ran"],
        ...over,
    };
}

const PLACES: Record<string, Omit<CheckedPlace, "input">> = {
    netherlands: { status: "ok", label: "Netherlands", territory: { country: "NL" } },
    germany: { status: "ok", label: "Germany", territory: { country: "DE" } },
    fda: {
        status: "weak",
        label: "Tchien, Liberia",
        territory: { country: "LR", region: "Tchien" },
    },
};

/** Open the screen the way Chat and the paste box do: a key in the location. */
function openWith(handoff: SegmentDraftHandoff = ANSWER) {
    mockSearch = new URLSearchParams({ h: putHandoff({ ...handoff }) });
    return render(<NewSegmentsScreen />);
}

const createButton = () => screen.getByRole("button", { name: /^Create/ });

async function addPlaces(text: string) {
    fireEvent.change(screen.getByLabelText("Where"), { target: { value: text } });
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Check places" }));
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockSearch = new URLSearchParams();
    mockDraft.mockResolvedValue({ draft: draft() });
    mockCheck.mockImplementation(({ places }: { places: string[] }) =>
        Promise.resolve({
            places: places.map(input => ({
                input,
                ...(PLACES[input.toLowerCase()] ?? {
                    status: "notFound",
                    label: null,
                    territory: null,
                }),
            })),
        })
    );
    mockSuggestion.mockResolvedValue({
        suggestion: {
            offering: "x",
            place: "Rotterdam, Netherlands",
            basis: { profile: true, headquarters: true },
        },
    });
    mockCreateMany.mockImplementation(({ segments }: { segments: Array<{ name: string }> }) =>
        Promise.resolve({
            segments: segments.map((s, i) => ({
                id: `seg-${i + 1}`,
                name: s.name,
                subtitle: "NL, LR · Distributors, Retailers, Wholesalers",
                words: { kinds: [], countries: ["NL", "LR"] },
            })),
        })
    );
    mockReload.mockResolvedValue(undefined);
    mockStartRun.mockResolvedValue(undefined);
});

it("drafts the handed answer once and shows one row per kind with the shared fields", async () => {
    openWith();
    expect(mockDraft).toHaveBeenCalledWith({ text: ANSWER.text, context: undefined });
    expect(
        await screen.findByRole("heading", { name: "3 segments drafted from your Chat answer" })
    ).toBeInTheDocument();
    expect(
        screen.getByText(
            "Answer to “Who buys PickBot?”. Untick any you don't want; nothing is searched yet."
        )
    ).toBeInTheDocument();
    const rows = within(screen.getByRole("region", { name: "Segments to create" })).getAllByRole(
        "listitem"
    );
    expect(rows.map(r => r.textContent)).toEqual([
        expect.stringContaining("Third-party logistics"),
        expect.stringContaining("E-commerce fulfilment"),
        expect.stringContaining("Returns processing"),
    ]);
    expect(screen.getByLabelText("What you sell")).toHaveValue(
        "PickBot: picking robots that work alongside warehouse staff. Used by warehouse managers."
    );
    expect(screen.getByText("From your company profile.")).toBeInTheDocument();
    expect(screen.getByLabelText("Not a fit")).toHaveValue("Warehouses with fewer than 50 staff.");
    expect(
        screen.getByText("Not kept: where the pilots ran. Segments have nowhere to keep this yet.")
    ).toBeInTheDocument();
    expect(
        screen.getByText("The text doesn't say where. Add places for all 3.")
    ).toBeInTheDocument();
    expect(mockDraft).toHaveBeenCalledTimes(1);
});

it("asks the model once even when React renders it twice", async () => {
    mockSearch = new URLSearchParams({ h: putHandoff({ ...ANSWER }) });
    render(
        <StrictMode>
            <NewSegmentsScreen />
        </StrictMode>
    );
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    expect(mockDraft).toHaveBeenCalledTimes(1);
});

it("holds Create until places are added, checked and settled", async () => {
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    expect(createButton()).toBeDisabled();
    expect(screen.getByText("Add where to look first.")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Where"), { target: { value: "Netherlands; fda" } });
    expect(screen.getByText("Check the places first.")).toBeInTheDocument();
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Check places" }));
    });
    expect(mockCheck).toHaveBeenCalledWith({ places: ["Netherlands", "fda"] });

    // "fda" matched somewhere that shares no word with it: flagged, not used.
    expect(screen.getByText("fda → Tchien, Liberia?")).toBeInTheDocument();
    expect(screen.getByText("Use or remove the flagged places first.")).toBeInTheDocument();
    expect(createButton()).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Remove fda" }));
    expect(createButton()).toBeEnabled();
    expect(createButton()).toHaveTextContent("Create 3 segments");
});

it("checks the places the text names on its own, once", async () => {
    mockDraft.mockResolvedValue({ draft: draft({ places: ["Netherlands", "Germany"] }) });
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    await waitFor(() => expect(screen.getByText("Germany")).toBeInTheDocument());
    expect(mockCheck).toHaveBeenCalledTimes(1);
    expect(createButton()).toBeEnabled();
});

it("needs a kind on every ticked row, and at least one row", async () => {
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    await addPlaces("Netherlands");
    expect(createButton()).toBeEnabled();

    // Take the only kind off the first row: it can't be made as it is.
    fireEvent.click(screen.getByRole("button", { name: "Edit Third-party logistics" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove third-party logistics providers" }));
    expect(screen.getByText("No kind of buyer. Add one, or untick it.")).toBeInTheDocument();
    expect(
        screen.getByText("Give each ticked segment a name and a kind of buyer, or untick it.")
    ).toBeInTheDocument();
    expect(createButton()).toBeDisabled();

    // Unticking it is enough.
    fireEvent.click(screen.getByRole("checkbox", { name: "Create Third-party logistics" }));
    expect(createButton()).toHaveTextContent("Create 2 segments");
    expect(createButton()).toBeEnabled();

    for (const name of ["E-commerce fulfilment", "Returns processing"]) {
        fireEvent.click(screen.getByRole("checkbox", { name: `Create ${name}` }));
    }
    expect(screen.getByText("Tick at least one segment.")).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
});

it("keeps who uses it when nothing says what you sell, but waits for what you sell", async () => {
    mockDraft.mockResolvedValue({
        draft: draft({ offering: null, offeringSource: null, usedBy: "warehouse managers" }),
    });
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    await addPlaces("Netherlands");
    const sell = screen.getByLabelText("What you sell");
    expect(sell).toHaveValue("Used by warehouse managers.");
    expect(
        screen.getByText(
            "Neither the text nor your company profile says what you sell. Write a sentence or two."
        )
    ).toBeInTheDocument();
    expect(screen.getByText("Say what you sell.")).toBeInTheDocument();
    expect(createButton()).toBeDisabled();

    fireEvent.change(sell, {
        target: { value: "PickBot picking robots. Used by warehouse managers." },
    });
    expect(createButton()).toBeEnabled();
});

it("creates the ticked segments together with what was edited, then offers Find companies", async () => {
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    await addPlaces("Netherlands; fda");
    fireEvent.click(screen.getByRole("button", { name: "Use Tchien, Liberia" }));

    fireEvent.click(screen.getByRole("button", { name: "Edit Returns processing" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Returns" } });
    const add = screen.getByRole("textbox", { name: "Add a kind of buyer" });
    fireEvent.change(add, { target: { value: "Reverse Logistics" } });
    fireEvent.keyDown(add, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Create E-commerce fulfilment" }));

    await act(async () => {
        fireEvent.click(createButton());
    });
    expect(mockCreateMany).toHaveBeenCalledWith({
        offering:
            "PickBot: picking robots that work alongside warehouse staff. Used by warehouse managers.",
        notFit: "Warehouses with fewer than 50 staff.",
        territories: [{ country: "NL" }, { country: "LR", region: "Tchien" }],
        segments: [
            { name: "Third-party logistics", kinds: ["third-party logistics providers"] },
            { name: "Returns", kinds: ["returns processors", "reverse logistics"] },
        ],
    });
    expect(mockReload).toHaveBeenCalled();
    expect(mockSetSegment).toHaveBeenCalledWith("seg-1");
    expect(screen.getByRole("heading", { name: "2 segments ready" })).toBeInTheDocument();
    // Each row reads with the kinds just chosen, not the segment's generic partner kinds.
    expect(screen.getByText("NL, LR · returns processors, reverse logistics")).toBeInTheDocument();
    expect(screen.queryByText(/Distributors, Retailers, Wholesalers/)).not.toBeInTheDocument();

    const finds = screen.getAllByRole("button", { name: "Find companies" });
    expect(finds).toHaveLength(2);
    await act(async () => {
        fireEvent.click(finds[1]!);
    });
    expect(mockSetSegment).toHaveBeenLastCalledWith("seg-2");
    expect(mockStartRun).toHaveBeenCalledWith({ segmentId: "seg-2" });
});

it("says the text names no buyers, and lets you paste something else", async () => {
    mockDraft.mockResolvedValue({ draft: draft({ segments: [] }) });
    openWith();
    expect(await screen.findByText("This text names no kinds of buyer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Paste different text" }));
    expect(screen.getByLabelText("Who you sell to")).toBeInTheDocument();
    expect(mockReplace).toHaveBeenCalledWith("/prospects/new");
});

it("says what failed and reads again on Retry", async () => {
    mockDraft.mockRejectedValueOnce(
        new Error(
            "The model couldn't read that text into segments. Try again, or fill in the fields yourself."
        )
    );
    openWith();
    expect(
        await screen.findByText(
            "The model couldn't read that text into segments. Try again, or fill in the fields yourself."
        )
    ).toBeInTheDocument();
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(await screen.findByRole("heading", { name: /3 segments drafted/ })).toBeInTheDocument();
    expect(mockDraft).toHaveBeenCalledTimes(2);
});

it("asks for the text again when the handed answer is gone (the page was reloaded)", () => {
    mockSearch = new URLSearchParams({ h: "no-longer-here" });
    render(<NewSegmentsScreen />);
    expect(screen.getByText(/no longer here, because the page was reloaded/)).toBeInTheDocument();
    expect(screen.getByLabelText("Who you sell to")).toBeInTheDocument();
    expect(mockDraft).not.toHaveBeenCalled();
});

it("sends pasted text through the same handoff, so only a key goes in the location", () => {
    render(<NewSegmentsScreen />);
    fireEvent.change(screen.getByLabelText("Who you sell to"), {
        target: { value: "We sell to vets." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Read it" }));
    expect(mockReplace).toHaveBeenCalledWith(expect.stringMatching(/^\/prospects\/new\?h=[^&]+$/));
    expect(mockReplace.mock.calls[0]![0]).not.toContain("vets");
});
