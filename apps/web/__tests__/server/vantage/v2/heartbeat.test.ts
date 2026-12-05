import { runVantageHeartbeat, VANTAGE_HEARTBEAT_TASK_CAP } from "~/server/vantage/v2/heartbeat";

test("a heartbeat verifies identity and works through ready tasks in queue order", async () => {
    const calls: string[] = [];
    const outcome = await runVantageHeartbeat({
        begin: async () => {
            calls.push("verify");
            return true;
        },
        ready: async () => {
            calls.push("list");
            return ["highest", "oldest", "newer"];
        },
        execute: async id => {
            calls.push(id);
            return { status: id === "oldest" ? "waiting_input" : "submitted" };
        },
    });
    expect(calls).toEqual(["verify", "list", "highest", "oldest", "newer"]);
    expect(outcome.processed).toBe(3);
});

test("the heartbeat cap applies to all executed attempts, including failed ones", async () => {
    const execute = jest.fn(async (id: string) => ({
        status: id === "claimed-elsewhere" ? "skipped" : "failed",
    }));
    const result = await runVantageHeartbeat({
        begin: async () => true,
        ready: async () => ["claimed-elsewhere", "a", "a", "b", "c", "d"],
        execute,
    });
    expect(result.processed).toBe(VANTAGE_HEARTBEAT_TASK_CAP);
    expect(execute.mock.calls.flat()).toEqual(["claimed-elsewhere", "a", "b", "c"]);
});

test("an empty queue cannot reach the task or its model", async () => {
    const execute = jest.fn();
    expect(
        await runVantageHeartbeat({ begin: async () => true, ready: async () => [], execute })
    ).toEqual({ status: "complete", processed: 0 });
    expect(execute).not.toHaveBeenCalled();
});

test.each([
    ["refused", "refused", "refused"],
    ["refused", "submitted", "refused"],
])("refusals and acquisitions share the three-attempt budget (%s, %s, %s)", async (...statuses) => {
    const execute = jest.fn(async (id: string) => ({ status: statuses[Number(id)]! }));
    const result = await runVantageHeartbeat({
        begin: async () => true,
        ready: async () => ["0", "1", "2", "3"],
        execute,
    });
    expect(result.processed).toBe(3);
    expect(execute.mock.calls.flat()).toEqual(["0", "1", "2"]);
});

test("a revoked identity cannot list work or reach the task", async () => {
    const ready = jest.fn();
    const execute = jest.fn();
    expect(await runVantageHeartbeat({ begin: async () => false, ready, execute })).toEqual({
        status: "unavailable",
        processed: 0,
    });
    expect(ready).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
});
