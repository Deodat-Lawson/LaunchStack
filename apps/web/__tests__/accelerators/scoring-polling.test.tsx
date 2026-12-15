/** @jest-environment jsdom */

import { act, renderHook } from "@testing-library/react";

import {
    AcceleratorsProvider,
    useAccelerators,
} from "~/app/employer/tools/accelerators/_lib/context";
import { acceleratorsApi, type AcceleratorRunView } from "~/app/employer/tools/accelerators/api";

it("keeps Score busy when the tab wakes during a poll and unlocks it once the run settles", async () => {
    const now = "2026-12-08T10:00:00Z";
    const running: AcceleratorRunView = {
        id: "41",
        status: "running",
        programs: 1,
        programProgress: [
            { programId: "a-program", name: "A Program", state: "scoring", score: null },
        ],
        progress: { done: 0, total: 1 },
        summary: null,
        errorCode: null,
        createdAt: now,
        startedAt: now,
        completedAt: null,
    };
    const completed: AcceleratorRunView = {
        ...running,
        status: "completed",
        programProgress: [
            { programId: "a-program", name: "A Program", state: "scored", score: 70 },
        ],
        progress: { done: 1, total: 1 },
        completedAt: now,
    };
    let finishFirstPoll!: (result: { run: AcceleratorRunView }) => void;
    const firstPoll = new Promise<{ run: AcceleratorRunView }>(resolve => {
        finishFirstPoll = resolve;
    });

    jest.useFakeTimers();
    const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(false);
    jest.spyOn(acceleratorsApi, "home").mockResolvedValue({
        programs: [],
        profileReady: true,
        canEdit: true,
        activeRun: null,
        details: {},
    });
    jest.spyOn(acceleratorsApi, "match").mockResolvedValue({ run: running });
    const poll = jest
        .spyOn(acceleratorsApi, "run")
        .mockReturnValueOnce(firstPoll)
        .mockResolvedValue({ run: completed });

    try {
        const { result } = renderHook(useAccelerators, { wrapper: AcceleratorsProvider });
        await act(() => result.current.match(["a-program"], false));
        await act(() => jest.advanceTimersByTimeAsync(800));
        expect(poll).toHaveBeenCalledTimes(1);

        hidden.mockReturnValue(true);
        document.dispatchEvent(new Event("visibilitychange"));
        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event("visibilitychange"));
        await act(() => jest.advanceTimersByTimeAsync(0));
        expect(result.current.runBusy).toBe(true);

        await act(async () => finishFirstPoll({ run: running }));
        await act(() => jest.advanceTimersByTimeAsync(2_000));
        expect(result.current.activeRun?.status).toBe("completed");
        expect(result.current.runBusy).toBe(false);
    } finally {
        jest.useRealTimers();
        jest.restoreAllMocks();
    }
});
