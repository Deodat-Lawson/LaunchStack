import { NextRequest, NextResponse } from "next/server";
import { makeWorkspaceContext } from "../../../../__tests__/helpers/workspace-context";
import { requireWorkspaceContext } from "~/lib/require-workspace-context";
import { bridge } from "~/app/api/proposals/_bridge";

jest.mock("~/lib/require-workspace-context", () => ({ requireWorkspaceContext: jest.fn() }));
jest.mock("~/server/proposals/credential", () => ({
    grantsCredential: () => Promise.resolve("private-token"),
}));
jest.mock("~/lib/rate-limit-middleware", () => ({
    withRateLimit: (_r: Request, _c: unknown, handler: () => Promise<Response>) => handler(),
}));

const rpc = jest.fn();
const original = global.fetch;
beforeEach(() => {
    global.fetch = rpc;
    jest.clearAllMocks();
    jest.mocked(requireWorkspaceContext).mockResolvedValue({
        success: true,
        data: makeWorkspaceContext({ role: "member", authUserId: "writer", companyId: 9n }),
    });
});
afterAll(() => {
    global.fetch = original;
});

it("delegates the verified actor independently of user input", async () => {
    rpc.mockResolvedValue(NextResponse.json({ applications: [] }));
    const response = await bridge(
        new NextRequest("http://local/api/proposals/applications", {
            method: "POST",
            headers: { "idempotency-key": "accepted-once" },
            body: JSON.stringify({ actor: { orgId: "2", role: "owner" } }),
        })
    );
    expect(response.status).toBe(200);
    const opts = rpc.mock.calls[0]![1] as RequestInit;
    if (typeof opts.body !== "string") throw new Error("Expected JSON request body");
    expect(JSON.parse(opts.body)).toMatchObject({
        actor: { orgId: "9", userId: "writer", role: "member", submissionKey: "accepted-once" },
        path: "/applications",
    });
    expect(opts.headers).toMatchObject({ authorization: "Bearer private-token" });
});

it.each([
    [400, "titleOrRequest", "请为申请填写标题，或粘贴资助方的征集要求"],
    [404, "applicationNotFound", "找不到这个申请"],
    [402, "notEnoughCredits", "额度不足，无法开始这次运行"],
])("localizes the Python service's %s refusal", async (status, key, expected) => {
    rpc.mockResolvedValue(
        NextResponse.json(
            { error: "English", errorKey: key, code: "stable" },
            { status: Number(status) }
        )
    );
    const res = await bridge(
        new NextRequest("http://local/api/proposals/applications", {
            headers: { cookie: "ls-locale=zh-CN.1" },
        })
    );
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: expected, code: "stable" });
});

it("requires a session before calling Python", async () => {
    jest.mocked(requireWorkspaceContext).mockResolvedValue({
        success: false,
        response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await bridge(new NextRequest("http://local/api/proposals/runs"))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
});
