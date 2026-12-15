/**
 * @jest-environment jsdom
 *
 * Starting a run asks first only when something is ambiguous: no questions
 * starts the run at once; questions open with the suggested answers picked,
 * and the run starts with what was chosen — or with nothing, when skipped.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

const mockClarify = jest.fn();
const mockStartRun = jest.fn();
jest.mock("~/app/employer/tools/growth/prospects/api", () => ({
    prospectsApi: {
        segments: async () => ({
            segments: [{ id: "seg-1", name: "Big LA tech", status: "active" }],
        }),
        runs: async () => ({ runs: [] }),
        run: async (id: string) => ({ run: { id, status: "queued", steps: [] } }),
        clarify: (...a: unknown[]) => mockClarify(...a),
        startRun: (...a: unknown[]) => mockStartRun(...a),
    },
}));

import { ClarifyDialog } from "~/app/employer/tools/growth/prospects/_components/ClarifyDialog";
import {
    ProspectsProvider,
    useProspects,
} from "~/app/employer/tools/growth/prospects/_lib/context";

function FindButton() {
    const { startRun } = useProspects();
    return (
        <button type="button" onClick={() => void startRun({ segmentId: "seg-1" })}>
            find
        </button>
    );
}

const mount = () =>
    render(
        <ProspectsProvider basePath="/prospects">
            <FindButton />
            <ClarifyDialog />
        </ProspectsProvider>
    );

const question = {
    id: "q1",
    question: "Based in LA, or any office there?",
    options: ["Headquartered in LA", "Any LA office"],
    suggested: "Headquartered in LA",
};

beforeEach(() => {
    mockClarify.mockReset();
    mockStartRun.mockReset().mockResolvedValue({ run: { id: "run-1", status: "queued" } });
});

it("starts the run at once when there is nothing to ask", async () => {
    mockClarify.mockResolvedValue({ questions: [] });
    mount();
    await act(async () => fireEvent.click(screen.getByText("find")));
    await waitFor(() => expect(mockStartRun).toHaveBeenCalledWith("seg-1", {}));
    expect(screen.queryByText(question.question)).not.toBeInTheDocument();
});

it("asks first, with the suggested answer picked, and runs with what was chosen", async () => {
    mockClarify.mockResolvedValue({ questions: [question] });
    mount();
    await act(async () => fireEvent.click(screen.getByText("find")));
    expect(await screen.findByText(question.question)).toBeInTheDocument();
    expect(mockStartRun).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("Any LA office"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Find companies" })));
    await waitFor(() =>
        expect(mockStartRun).toHaveBeenCalledWith("seg-1", {
            clarifications: [{ question: question.question, answer: "Any LA office" }],
        })
    );
});

it("runs without answers when the questions are skipped", async () => {
    mockClarify.mockResolvedValue({ questions: [question] });
    mount();
    await act(async () => fireEvent.click(screen.getByText("find")));
    await screen.findByText(question.question);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Skip" })));
    await waitFor(() => expect(mockStartRun).toHaveBeenCalledWith("seg-1", {}));
});

it("never lets a failed ask stop the run", async () => {
    mockClarify.mockRejectedValue(new Error("model down"));
    mount();
    await act(async () => fireEvent.click(screen.getByText("find")));
    await waitFor(() => expect(mockStartRun).toHaveBeenCalledWith("seg-1", {}));
});
