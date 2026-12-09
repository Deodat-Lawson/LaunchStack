jest.mock("~/server/vantage/v2/access", () => ({
    vantageV2Actor: jest.fn(),
    vantageV2Error: () => Response.json({ error: "failed" }, { status: 503 }),
}));
jest.mock("~/server/vantage/v2/heartbeat-repository", () => ({
    createHeartbeatRepository: jest.fn(() => ({ verifyIdentity: mockVerify })),
}));
jest.mock("~/server/vantage/v2/service", () => ({ vantageV2Repository: { answer: jest.fn() } }));
jest.mock("~/server/vantage/v2/worker", () => ({ wakeVantageAgent: jest.fn() }));
import { vantageV2Actor } from "~/server/vantage/v2/access";
import { vantageV2Repository } from "~/server/vantage/v2/service";
import { wakeVantageAgent } from "~/server/vantage/v2/worker";
import { POST as invoke } from "~/app/api/vantage/planning/agents/[id]/heartbeat/route";
import { POST as answer } from "~/app/api/vantage/planning/tasks/[id]/question/route";
const mockVerify = jest.fn();
const identity = { companyId: "1", ownerId: "owner", personaId: "analyst" };
const id = "12345678-1234-4234-8234-123456789012";
beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(vantageV2Actor).mockResolvedValue({
        ok: true,
        actor: { companyId: "1", userId: "owner" },
    } as any);
    mockVerify.mockResolvedValue(true);
    jest.mocked(wakeVantageAgent).mockResolvedValue(undefined);
});
test("manual invocation verifies current identity and sends the manual wake", async () => {
    const result = await invoke(new Request("http://localhost"), {
        params: Promise.resolve({ id: "analyst" }),
    });
    expect(result.status).toBe(200);
    expect(mockVerify).toHaveBeenCalledWith(identity);
    expect(wakeVantageAgent).toHaveBeenCalledWith(identity, "manual");
    expect(await result.json()).toEqual({ queued: true });
});
test("denied identity and failed wake never report successful manual invocation", async () => {
    mockVerify.mockResolvedValueOnce(false);
    expect(
        (
            await invoke(new Request("http://localhost"), {
                params: Promise.resolve({ id: "analyst" }),
            })
        ).status
    ).toBe(403);
    expect(wakeVantageAgent).not.toHaveBeenCalled();
    jest.mocked(wakeVantageAgent).mockRejectedValueOnce(new Error("transport"));
    const result = await invoke(new Request("http://localhost"), {
        params: Promise.resolve({ id: "analyst" }),
    });
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ error: "failed" });
});
test("saved owner answer wakes the current assigned persona through approval resolution", async () => {
    jest.mocked(vantageV2Repository.answer).mockResolvedValue({
        plan: { tasks: [{ id, assigneeType: "persona", assigneeId: "analyst", status: "queued" }] },
    } as any);
    const result = await answer(
        new Request("http://localhost", {
            method: "POST",
            body: JSON.stringify({ answer: "Owner context", expectedVersion: 2 }),
        }),
        { params: Promise.resolve({ id }) }
    );
    expect(result.status).toBe(200);
    expect(vantageV2Repository.answer).toHaveBeenCalledWith(
        { companyId: "1", userId: "owner" },
        id,
        { answer: "Owner context", expectedVersion: 2 }
    );
    expect(wakeVantageAgent).toHaveBeenCalledWith(identity, "approval_resolution");
});
test("an answer rejected by repository never wakes the agent", async () => {
    jest.mocked(vantageV2Repository.answer).mockRejectedValueOnce(new Error("stale"));
    const result = await answer(new Request("http://localhost", { method: "POST", body: "{}" }), {
        params: Promise.resolve({ id }),
    });
    expect(result.status).toBe(503);
    expect(wakeVantageAgent).not.toHaveBeenCalled();
});
