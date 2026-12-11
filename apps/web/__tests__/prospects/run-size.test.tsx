/** @jest-environment jsdom */

/**
 * "Companies per run" on Runs: 25, 50 or 100, remembered per browser the way
 * the Sample switch is, and sent with every run started from anywhere in
 * Prospects.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";

const mockStartRun = jest.fn();
jest.mock("~/app/employer/tools/growth/prospects/api", () => ({
    prospectsApi: {
        segments: jest.fn(async () => ({
            segments: [{ id: "seg-1", name: "Shipping lines", status: "confirmed" }],
        })),
        runs: jest.fn(async () => ({ runs: [], nextMode: "live" })),
        run: jest.fn(async () => ({ run: { id: "run-1", status: "queued", steps: [] } })),
        startRun: (...args: unknown[]) => mockStartRun(...args),
    },
}));

import {
    ProspectsProvider,
    useProspects,
} from "~/app/employer/tools/growth/prospects/_lib/context";
import { RunsScreen } from "~/app/employer/tools/growth/prospects/_screens/RunsScreen";

function Probe() {
    const { runSize, setRunSize, startRun, segmentId } = useProspects();
    return (
        <>
            <p data-testid="size">{runSize}</p>
            <p data-testid="segment">{segmentId ?? ""}</p>
            <button onClick={() => setRunSize(100)}>hundred</button>
            <button onClick={() => void startRun()}>start</button>
            <button onClick={() => void startRun({ segmentId: "seg-new" })}>start new</button>
        </>
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockStartRun.mockResolvedValue({ run: { id: "run-1", status: "queued", steps: [] } });
});

describe("the run size preference", () => {
    it("starts at 25 and sends it with a run", async () => {
        render(
            <ProspectsProvider basePath="/prospects">
                <Probe />
            </ProspectsProvider>
        );
        await waitFor(() => expect(screen.getByTestId("segment")).toHaveTextContent("seg-1"));
        expect(screen.getByTestId("size")).toHaveTextContent("25");
        await act(async () => fireEvent.click(screen.getByText("start")));
        expect(mockStartRun).toHaveBeenCalledWith("seg-1", { size: 25 });
    });

    it("is remembered per browser and used by every run, sample or not, on any segment", async () => {
        const first = render(
            <ProspectsProvider basePath="/prospects">
                <Probe />
            </ProspectsProvider>
        );
        await waitFor(() => expect(screen.getByTestId("segment")).toHaveTextContent("seg-1"));
        await act(async () => fireEvent.click(screen.getByText("hundred")));
        expect(localStorage.getItem("prospects:run-size")).toBe("100");
        first.unmount();

        localStorage.setItem("prospects:sample", "1");
        render(
            <ProspectsProvider basePath="/prospects">
                <Probe />
            </ProspectsProvider>
        );
        await waitFor(() => expect(screen.getByTestId("size")).toHaveTextContent("100"));
        await waitFor(() => expect(screen.getByTestId("segment")).toHaveTextContent("seg-1"));
        await act(async () => fireEvent.click(screen.getByText("start new")));
        expect(mockStartRun).toHaveBeenCalledWith("seg-new", { sample: true, size: 100 });
    });

    it("ignores a stored value that is not a size", async () => {
        localStorage.setItem("prospects:run-size", "70");
        render(
            <ProspectsProvider basePath="/prospects">
                <Probe />
            </ProspectsProvider>
        );
        await waitFor(() => expect(screen.getByTestId("segment")).toHaveTextContent("seg-1"));
        expect(screen.getByTestId("size")).toHaveTextContent("25");
    });
});

describe("Runs' Companies per run control", () => {
    it("offers 25, 50 and 100 beside the Sample switch and changes the preference", async () => {
        render(
            <ProspectsProvider basePath="/prospects">
                <RunsScreen />
                <Probe />
            </ProspectsProvider>
        );
        await waitFor(() => expect(screen.getByTestId("segment")).toHaveTextContent("seg-1"));
        const group = screen.getByRole("radiogroup", { name: "Companies per run" });
        const options = ["25", "50", "100"].map(n => screen.getByRole("radio", { name: n }));
        expect(group).toContainElement(options[0]!);
        expect(options[0]).toHaveAttribute("aria-checked", "true");
        expect(screen.getByLabelText("Use sample data")).toBeInTheDocument();

        await act(async () => fireEvent.click(options[1]!));
        expect(options[1]).toHaveAttribute("aria-checked", "true");
        expect(screen.getByTestId("size")).toHaveTextContent("50");
        expect(localStorage.getItem("prospects:run-size")).toBe("50");

        // Choosing the chosen size again leaves it chosen.
        await act(async () => fireEvent.click(options[1]!));
        expect(screen.getByTestId("size")).toHaveTextContent("50");

        await act(async () =>
            fireEvent.click(screen.getAllByRole("button", { name: "Find companies" })[0]!)
        );
        expect(mockStartRun).toHaveBeenCalledWith("seg-1", { size: 50 });
    });
});
