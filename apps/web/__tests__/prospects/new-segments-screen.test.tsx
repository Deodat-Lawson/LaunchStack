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
const mockCreateOne = jest.fn();
jest.mock("~/app/employer/tools/growth/prospects/api", () => ({
    ProspectsApiError: jest.requireActual("~/app/employer/tools/growth/prospects/api")
        .ProspectsApiError,
    prospectsApi: {
        draftSegments: (...a: unknown[]) => mockDraft(...a),
        checkPlaces: (...a: unknown[]) => mockCheck(...a),
        createSegments: (...a: unknown[]) => mockCreateMany(...a),
        createSegment: (...a: unknown[]) => mockCreateOne(...a),
        segmentSuggestion: () => mockSuggestion(),
        recentChatAnswers: () => Promise.resolve({ answers: [] }),
    },
}));
const mockStartRun = jest.fn();
const mockReload = jest.fn();
const mockSetSegment = jest.fn();
let mockSegments: Array<{ id: string; name: string }> = [];
jest.mock("~/app/employer/tools/growth/prospects/_lib/context", () => ({
    useProspects: () => ({
        segments: mockSegments,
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

import { toast } from "sonner";

import { ProspectsApiError } from "~/app/employer/tools/growth/prospects/api";
import { NewSegmentsScreen } from "~/app/employer/tools/growth/prospects/_screens/NewSegmentsScreen";
import { peekHandoff, putHandoff, type SegmentDraftHandoff } from "~/lib/tool-app/handoff";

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

/** "Fill in the fields yourself", then wait for the form's draft from the company profile. */
async function openFields() {
    fireEvent.click(screen.getByRole("button", { name: "Fill in the fields yourself" }));
    await waitFor(() => expect(screen.getByLabelText("What you sell")).toHaveValue("x"));
}

async function addPlaces(text: string) {
    fireEvent.change(screen.getByLabelText("Where"), { target: { value: text } });
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Check places" }));
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockSearch = new URLSearchParams();
    mockSegments = [];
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

it("leaves What you sell empty when the text only says who uses it, and waits for it", async () => {
    mockDraft.mockResolvedValue({
        draft: draft({ offering: null, offeringSource: null, usedBy: "warehouse managers" }),
    });
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    await addPlaces("Netherlands");
    const sell = screen.getByLabelText("What you sell");
    // Who uses it is not what you sell: the box starts empty and the note names them.
    expect(sell).toHaveValue("");
    expect(
        screen.getByText(
            "The text says it is used by warehouse managers, but not what you sell. Write a sentence or two."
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
            // As typed: no lower-casing ("3PL" stays "3PL").
            { name: "Returns", kinds: ["returns processors", "Reverse Logistics"] },
        ],
    });
    expect(mockReload).toHaveBeenCalled();
    expect(mockSetSegment).toHaveBeenCalledWith("seg-1");
    expect(screen.getByRole("heading", { name: "2 segments ready" })).toBeInTheDocument();
    // Each row reads with the places and kinds just chosen, not the segment's generic partner kinds.
    expect(
        screen.getByText("Netherlands; Tchien, Liberia · returns processors, Reverse Logistics")
    ).toBeInTheDocument();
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
        new ProspectsApiError(
            "The model couldn't read that text into segments. Try again, or fill in the fields yourself.",
            502,
            { code: "model_failed" }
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
    expect(
        screen.getByText(/The text sent here is gone, because the page was reloaded/)
    ).toBeInTheDocument();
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

it("offers no Retry where asking again can't help, and opens the fields instead", async () => {
    const said =
        "No AI model is set up, so the text can't be read. Ask an admin to add one in Models & usage, or fill in the fields yourself.";
    mockDraft.mockRejectedValueOnce(new ProspectsApiError(said, 503, { code: "no_model" }));
    openWith();
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();

    // The message says "fill in the fields yourself", and the screen has the way to.
    await openFields();
    expect(screen.getByRole("heading", { name: "New segment" })).toBeInTheDocument();
    expect(screen.getByLabelText("Who buys from you")).toBeInTheDocument();

    // And back, with the text still there to edit.
    fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
    expect(screen.getByLabelText("Who you sell to")).toHaveValue(ANSWER.text);
});

it.each([
    ["an AI allowance used up", 429, { code: "ai_allowance_reached" }],
    ["a text too long", 400, { field: "text" }],
    // The server says so: asking again can't help an account out of credit.
    ["a provider out of credit", 503, { code: "provider_unavailable", retryable: false }],
])("offers no Retry for %s", async (_what, status, body) => {
    mockDraft.mockRejectedValueOnce(new ProspectsApiError("Not this time.", status, body));
    openWith();
    expect(await screen.findByText("Not this time.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fill in the fields yourself" })).toBeInTheDocument();
});

it("offers the fields when the text names no buyers", async () => {
    mockDraft.mockResolvedValue({ draft: draft({ segments: [] }) });
    openWith();
    expect(await screen.findByText("This text names no kinds of buyer")).toBeInTheDocument();
    await openFields();
    expect(screen.getByRole("heading", { name: "New segment" })).toBeInTheDocument();
});

it("creates one typed segment from the fields and opens it on Home", async () => {
    mockCreateOne.mockResolvedValue({ segment: { id: "seg-9", name: "Vets in Rotterdam" } });
    render(<NewSegmentsScreen />);
    await openFields();
    fireEvent.change(screen.getByLabelText("Who buys from you"), {
        target: { value: "veterinary clinics" },
    });
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Create segment" }));
    });
    expect(mockCreateOne).toHaveBeenCalledWith(
        expect.objectContaining({ industries: ["veterinary clinics"] })
    );
    expect(mockSetSegment).toHaveBeenCalledWith("seg-9");
    expect(mockPush).toHaveBeenCalledWith("/prospects");
});

it("says why Find companies didn't start, in the server's words", async () => {
    mockStartRun.mockRejectedValueOnce(
        new ProspectsApiError("The AI provider's account is out of credit.", 503, {})
    );
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    await addPlaces("Netherlands");
    await act(async () => {
        fireEvent.click(createButton());
    });
    await act(async () => {
        fireEvent.click(screen.getAllByRole("button", { name: "Find companies" })[0]!);
    });
    expect(toast.error).toHaveBeenCalledWith("The AI provider's account is out of credit.");
    // Ready to try again.
    expect(screen.getAllByRole("button", { name: "Find companies" })[0]).toBeEnabled();
});

it("leaves a segment the workspace already has unticked, and says so", async () => {
    mockSegments = [{ id: "seg-old", name: "third-party logistics" }];
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    expect(
        screen.getByRole("checkbox", { name: "Create Third-party logistics" })
    ).not.toBeChecked();
    expect(
        screen.getByText("You already have a segment with this name. Tick it to make another.")
    ).toBeInTheDocument();
    await addPlaces("Netherlands");
    expect(createButton()).toHaveTextContent("Create 2 segments");
});

it("keeps keyboard focus on the places field through Check, Remove and Change", async () => {
    openWith();
    await screen.findByRole("heading", { name: /3 segments drafted/ });
    const where = screen.getByLabelText("Where");
    expect(where).toHaveAccessibleDescription(
        "Separate places with “;”. A comma stays inside one place, as in “Baltimore, MD, USA”."
    );
    where.focus();
    fireEvent.change(where, { target: { value: "Netherlands; fda" } });
    await act(async () => {
        fireEvent.keyDown(where, { key: "Enter" });
    });
    // The box gave way to chips: focus goes to the first flagged place.
    expect(screen.getByRole("button", { name: "Remove fda" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Remove fda" }));
    expect(screen.getByRole("button", { name: "Change" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByLabelText("Where")).toHaveFocus();
});

it("offers Retry when the server says a busy provider can be asked again", async () => {
    mockDraft.mockRejectedValueOnce(
        new ProspectsApiError("The AI service is busy right now. Try again in a moment.", 429, {
            code: "provider_unavailable",
            retryable: true,
        })
    );
    openWith();
    expect(await screen.findByText(/The AI service is busy/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
});

it("reads a Chat answer as a Chat answer again after the fields and back", async () => {
    const fromChat: SegmentDraftHandoff = { ...ANSWER, context: "PickBot sells picking robots." };
    mockDraft.mockRejectedValueOnce(
        new ProspectsApiError("No AI model is set up.", 503, { code: "no_model" })
    );
    openWith(fromChat);
    await screen.findByText("No AI model is set up.");
    await openFields();
    fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
    fireEvent.click(screen.getByRole("button", { name: "Read it" }));
    // The new key carries the answer's question and the chat's other answers, not "pasted text".
    const href = mockReplace.mock.calls.at(-1)![0] as string;
    const key = decodeURIComponent(href.split("h=")[1]!);
    expect(peekHandoff<SegmentDraftHandoff>(key)).toEqual({
        kind: "segment-draft",
        text: ANSWER.text,
        question: "Who buys PickBot?",
        context: "PickBot sells picking robots.",
        from: "chat",
    });
});
