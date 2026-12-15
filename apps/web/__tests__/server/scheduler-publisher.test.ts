/**
 * What the scheduler sends Inngest (ADR-017). The event names and payload
 * shapes are a contract with the two functions in
 * `~/server/inngest/functions/schedulerRun`: `scheduler-run` is triggered by
 * the first, and both functions are cancelled by the second through
 * `cancelOn … match: "data.runId"`. The end-to-end harness
 * (scripts/run-scheduler-e2e.ts) sends these same shapes to a real Inngest.
 */
const mockSend = jest.fn();
jest.mock("~/server/inngest/client", () => ({
    inngest: { send: (...args: unknown[]) => mockSend(...args) as unknown },
}));

import {
    SCHEDULER_CHILD_TASK_EVENT,
    SCHEDULER_RUN_CANCELLED_EVENT,
    SCHEDULER_RUN_EVENT,
} from "~/server/scheduler/events";
import { inngestRunPublisher } from "~/server/scheduler/publisher";

beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue({ ids: ["01TESTEVENTID"] });
});

describe("the scheduler's Inngest publisher", () => {
    it("sends a run under the dispatch row's event id, with the workspace as text", async () => {
        await inngestRunPublisher.publish({
            eventId: "scheduler.run.41.0.test-event-id",
            runId: 41,
            companyId: BigInt("9007199254740993"),
            generation: 0,
        });
        expect(mockSend).toHaveBeenCalledTimes(1);
        expect(mockSend).toHaveBeenCalledWith({
            id: "scheduler.run.41.0.test-event-id",
            name: "scheduler/run.requested",
            // A bigint does not survive JSON; a number would lose digits.
            data: { runId: 41, companyId: "9007199254740993", generation: 0 },
        });
    });

    it("lets a failed send reach the caller, which retries it under the same id", async () => {
        mockSend.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
        await expect(
            inngestRunPublisher.publish({
                eventId: "scheduler.run.42.1.test-event-id",
                runId: 42,
                companyId: BigInt(7),
                generation: 1,
            })
        ).rejects.toThrow("ECONNREFUSED");
    });

    it("tells Inngest of a cancelled run by its run id, which is what cancelOn matches", async () => {
        await inngestRunPublisher.cancel!({ runId: 41, companyId: BigInt(7) });
        expect(mockSend).toHaveBeenCalledTimes(1);
        expect(mockSend).toHaveBeenCalledWith({
            name: "scheduler/run.cancelled",
            data: { runId: 41, companyId: "7" },
        });
    });

    it("keeps the event names the functions are registered for", () => {
        expect(SCHEDULER_RUN_EVENT).toBe("scheduler/run.requested");
        expect(SCHEDULER_RUN_CANCELLED_EVENT).toBe("scheduler/run.cancelled");
        expect(SCHEDULER_CHILD_TASK_EVENT).toBe("scheduler/child-task.requested");
    });
});
