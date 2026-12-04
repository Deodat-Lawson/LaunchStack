jest.mock("~/server/inngest/client", () => ({
    inngest: { send: jest.fn(), createFunction: jest.fn(() => ({})) },
}));
jest.mock("~/server/workspace-models/scope", () => ({ withWorkspaceChatModels: jest.fn() }));
jest.mock("~/server/vantage/v2/enabled", () => ({ vantageV2Enabled: jest.fn(() => true) }));
jest.mock("~/server/vantage/v2/execute", () => ({ executeVantageTask: jest.fn() }));
jest.mock("~/server/vantage/v2/execution-repository", () => ({
    createTaskExecutionRepository: jest.fn(),
}));
jest.mock("~/server/vantage/v2/model-journal", () => ({ vantageV2RetryPolicy: jest.fn() }));
jest.mock("~/server/vantage/v2/task-model", () => ({ createVantageTaskModel: jest.fn() }));
jest.mock("~/server/vantage/v2/sweep", () => ({
    defaultVantageTaskSweepPorts: jest.fn(),
    sweepVantageTasks: jest.fn(),
}));
jest.mock("~/server/vantage/v2/heartbeat-repository", () => ({
    createHeartbeatRepository: () => ({ readyAgents: mockReadyAgents }),
}));
import { inngest } from "~/server/inngest/client";
import { scheduleVantageHeartbeats } from "~/server/vantage/v2/worker";
import { createVantageTaskModel } from "~/server/vantage/v2/task-model";
const mockReadyAgents = jest.fn();
beforeEach(() => jest.clearAllMocks());
test("periodic wake sends schedule reason only for agents with ready work", async () => {
    const identity = { companyId: "1", ownerId: "owner", personaId: "analyst" };
    mockReadyAgents.mockResolvedValue([identity]);
    expect(await scheduleVantageHeartbeats()).toEqual({ agents: 1 });
    expect(inngest.send).toHaveBeenCalledWith([
        {
            name: "vantage/agent.heartbeat",
            data: {
                ...identity,
                key: JSON.stringify(["1", "owner", "analyst"]),
                reason: "schedule",
            },
        },
    ]);
    expect(createVantageTaskModel).not.toHaveBeenCalled();
});
test("empty periodic queue sends no event and makes no model call", async () => {
    mockReadyAgents.mockResolvedValue([]);
    expect(await scheduleVantageHeartbeats()).toEqual({ agents: 0 });
    expect(inngest.send).not.toHaveBeenCalled();
    expect(createVantageTaskModel).not.toHaveBeenCalled();
});
