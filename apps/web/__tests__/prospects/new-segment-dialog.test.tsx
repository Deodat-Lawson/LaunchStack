/** @jest-environment jsdom */

/**
 * New segment, from the switcher: it opens on the paste box, "Read it" goes
 * to the New segments review (and closes the dialog), and "Fill in the
 * fields yourself" is today's form for one segment.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

const mockCreate = jest.fn();
jest.mock("~/app/employer/tools/growth/prospects/api", () => ({
    prospectsApi: {
        createSegment: (...a: unknown[]) => mockCreate(...a),
        segmentSuggestion: () =>
            Promise.resolve({
                suggestion: {
                    offering: "Picking robots",
                    place: "Rotterdam, Netherlands",
                    basis: { profile: true, headquarters: true },
                },
            }),
        recentChatAnswers: () => Promise.resolve({ answers: [] }),
    },
}));
const mockReload = jest.fn();
const mockSetSegment = jest.fn();
jest.mock("~/app/employer/tools/growth/prospects/_lib/context", () => ({
    useProspects: () => ({
        reloadSegments: () => mockReload(),
        setSegmentId: (...a: unknown[]) => mockSetSegment(...a),
    }),
}));
const mockPush = jest.fn();
jest.mock("~/components/tool-app/nav", () => ({
    useToolRouter: () => ({
        push: mockPush,
        replace: jest.fn(),
        back: jest.fn(),
        forward: jest.fn(),
    }),
}));
jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));

import { NewSegmentDialog } from "~/app/employer/tools/growth/prospects/_components/NewSegmentDialog";

beforeEach(() => {
    jest.clearAllMocks();
    mockCreate.mockResolvedValue({ segment: { id: "seg-9", name: "Vets" } });
    mockReload.mockResolvedValue(undefined);
});

it("opens on the paste box and sends the text to the review, closing itself", () => {
    const onOpenChange = jest.fn();
    render(<NewSegmentDialog open onOpenChange={onOpenChange} />);
    expect(screen.getByRole("dialog", { name: "New segments" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Who you sell to"), {
        target: { value: "We sell to vets and dental clinics." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Read it" }));
    expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(/^\/prospects\/new\?h=/));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mockCreate).not.toHaveBeenCalled();
});

it("keeps today's form one click away, and opens on the paste box again next time", async () => {
    const { rerender } = render(<NewSegmentDialog open onOpenChange={jest.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Fill in the fields yourself" }));
    expect(screen.getByRole("dialog", { name: "New segment" })).toBeInTheDocument();
    await waitFor(() =>
        expect(screen.getByLabelText("What you sell")).toHaveValue("Picking robots")
    );
    fireEvent.change(screen.getByLabelText("Who buys from you"), { target: { value: "vets" } });
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Create segment" }));
    });
    expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ industries: ["vets"], offering: "Picking robots" })
    );
    expect(mockSetSegment).toHaveBeenCalledWith("seg-9");

    rerender(<NewSegmentDialog open={false} onOpenChange={jest.fn()} />);
    rerender(<NewSegmentDialog open onOpenChange={jest.fn()} />);
    expect(screen.getByLabelText("Who you sell to")).toBeInTheDocument();
});

it("keeps what was in the box through the form and back, and starts empty next time", async () => {
    const { rerender } = render(<NewSegmentDialog open onOpenChange={jest.fn()} />);
    fireEvent.change(screen.getByLabelText("Who you sell to"), {
        target: { value: "We sell to vets in Rotterdam." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Fill in the fields yourself" }));
    await waitFor(() =>
        expect(screen.getByLabelText("What you sell")).toHaveValue("Picking robots")
    );
    fireEvent.click(screen.getByRole("button", { name: "Paste text instead" }));
    expect(screen.getByLabelText("Who you sell to")).toHaveValue("We sell to vets in Rotterdam.");

    rerender(<NewSegmentDialog open={false} onOpenChange={jest.fn()} />);
    rerender(<NewSegmentDialog open onOpenChange={jest.fn()} />);
    expect(screen.getByLabelText("Who you sell to")).toHaveValue("");
});
