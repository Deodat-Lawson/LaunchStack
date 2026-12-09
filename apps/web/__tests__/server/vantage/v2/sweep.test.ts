jest.mock("~/server/vantage/weekly-review-service", () => ({ weeklyReviewDatabase: {} }));
jest.mock("~/server/vantage/v2/authority", () => ({ assertVantageV2Authority: jest.fn() }));
jest.mock("~/server/vantage/v2/enabled", () => ({ vantageV2Enabled: () => true }));

import { sweepVantageTasks, type VantageTaskSweepPorts } from "~/server/vantage/v2/sweep";
import {
    automaticTaskDispatchBackoff,
    VANTAGE_TASK_SWEEP_LIMITS,
} from "~/server/vantage/v2/execution-repository";

function fixture() {
    const ports: VantageTaskSweepPorts = {
        enabled: () => true,
        due: jest.fn(async () => ["lost", "expired"]),
        reserve: jest.fn(async () => true),
        dispatch: jest.fn(async () => undefined),
    };
    return ports;
}

test("lost and expired task wakes use the same event dispatcher", async () => {
    const ports = fixture();
    await expect(sweepVantageTasks(ports)).resolves.toEqual({ examined: 2, dispatched: 2 });
    expect(ports.reserve).toHaveBeenNthCalledWith(1, "lost");
    expect(ports.reserve).toHaveBeenNthCalledWith(2, "expired");
    expect(ports.dispatch).toHaveBeenNthCalledWith(1, ["lost"]);
    expect(ports.dispatch).toHaveBeenNthCalledWith(2, ["expired"]);
});

test("nothing due or V2 off makes no dispatch or execution calls", async () => {
    const ports = fixture();
    ports.due = jest.fn(async () => []);
    await expect(sweepVantageTasks(ports)).resolves.toEqual({ examined: 0, dispatched: 0 });
    expect(ports.reserve).not.toHaveBeenCalled();
    expect(ports.dispatch).not.toHaveBeenCalled();
    ports.enabled = () => false;
    await sweepVantageTasks(ports);
    expect(ports.due).toHaveBeenCalledTimes(1);
});

test("a concurrent claim that makes a candidate live prevents its sweep wake", async () => {
    const ports = fixture();
    ports.reserve = jest.fn(async () => false);
    await expect(sweepVantageTasks(ports)).resolves.toEqual({ examined: 2, dispatched: 0 });
    expect(ports.dispatch).not.toHaveBeenCalled();
});

test("each sweep is bounded and duplicate candidate IDs dispatch once", async () => {
    const ports = fixture();
    ports.due = async () => Array.from({ length: 60 }, (_, i) => String(Math.floor(i / 2)));
    const result = await sweepVantageTasks(ports);
    expect(result).toEqual({
        examined: VANTAGE_TASK_SWEEP_LIMITS.batch,
        dispatched: VANTAGE_TASK_SWEEP_LIMITS.batch,
    });
    expect(ports.dispatch).toHaveBeenCalledTimes(20);
});

test("backoff grows from one minute to sixteen minutes and remains bounded", () => {
    expect([0, 1, 2, 3, 4, 5, 100].map(automaticTaskDispatchBackoff)).toEqual(
        [1, 2, 4, 8, 16, 16, 16].map(minutes => minutes * 60_000)
    );
});

test("failed event delivery leaves the reservation for a later sweep", async () => {
    const ports = fixture();
    ports.dispatch = jest.fn(async () => {
        throw new Error("delivery unavailable");
    });
    await expect(sweepVantageTasks(ports)).rejects.toThrow("delivery unavailable");
    expect(ports.reserve).toHaveBeenCalledTimes(1);
    expect(ports.dispatch).toHaveBeenCalledTimes(1);
});
