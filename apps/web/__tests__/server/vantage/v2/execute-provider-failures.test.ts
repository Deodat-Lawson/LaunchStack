/**
 * Durability review X3: a transient provider failure (HTTP 500, a hung request,
 * 429s that outlast the physical retries) must come back from the agent as the
 * retryable `task_provider_unavailable`, not the terminal `task_execution_failed`.
 * Runs the real task model (LangChain port -> OpenAI-compatible transport ->
 * provider retry) over HTTP against a local fake provider, as the review's
 * harness/vantage-agent.ts does.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createChatModelsConfig, resolveChatModel, resolveChatRoute } from "@launchstack/llm";
import { resolveConfiguredChatModel, resolveConfiguredChatRoute } from "~/lib/models";
import {
    executeVantageTask,
    VANTAGE_TASK_LIMITS,
    vantageTaskStopAt,
    type TaskExecutionClaim,
    type TaskExecutionPorts,
} from "~/server/vantage/v2/execute";
import { createVantageTaskModel } from "~/server/vantage/v2/task-model";

jest.mock("~/lib/models", () => ({
    resolveConfiguredChatModel: jest.fn(),
    resolveConfiguredChatRoute: jest.fn(),
}));
jest.mock("~/server/vantage/v2/model-journal", () => ({ VANTAGE_V2_MODEL_ROUTE: "default" }));

type Reply = "ok" | "500" | "429" | "hang";
let script: Reply[] = [];
let requests = 0;
let server: Server;

const submit = {
    summary: "Customers find Pro expensive.",
    claims: [{ text: "Three customers said Pro is too expensive.", refs: ["frozen:1"] }],
    unknowns: [],
    disposition: "ready_for_review",
};

beforeAll(async () => {
    server = createServer((request, response) => {
        request.resume();
        request.on("end", () => {
            const reply = script[Math.min(requests, script.length - 1)] ?? "ok";
            requests++;
            if (reply === "hang") return; // never answers; the client must give up
            if (reply !== "ok") {
                response.writeHead(Number(reply), {
                    "content-type": "application/json",
                    ...(reply === "429" ? { "retry-after": "0" } : {}),
                });
                response.end(JSON.stringify({ error: { message: "synthetic " + reply } }));
                return;
            }
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
                JSON.stringify({
                    id: "turn",
                    model: "fake-model",
                    choices: [
                        {
                            index: 0,
                            message: {
                                role: "assistant",
                                content: null,
                                tool_calls: [
                                    {
                                        id: "submit",
                                        type: "function",
                                        function: {
                                            name: "submit_result",
                                            arguments: JSON.stringify(submit),
                                        },
                                    },
                                ],
                            },
                            finish_reason: "tool_calls",
                        },
                    ],
                    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
                })
            );
        });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const config = createChatModelsConfig({
        yaml: `
version: 1
models:
  primary:
    id: fake-model
    behavior:
      input: [text]
      reasoning: { mode: none }
      nativeStructuredOutput: []
      parameters:
        temperature: supported
        systemMessages: supported
        streaming: supported
        maxOutputTokens: supported
routes:
  default: primary
`,
        endpoint: {
            baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
            apiKey: "placeholder",
        },
        sourceLabel: "fake provider",
    });
    jest.mocked(resolveConfiguredChatRoute).mockImplementation((route = "default") =>
        resolveChatRoute(route, config)
    );
    jest.mocked(resolveConfiguredChatModel).mockImplementation(options =>
        resolveChatModel({ ...options, config })
    );
});
afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});
beforeEach(() => {
    requests = 0;
});

function run(replies: Reply[], options: { attemptTimeoutMs?: number } = {}) {
    script = replies;
    const claim: TaskExecutionClaim = {
        taskId: "task",
        planId: "plan",
        reviewId: "review",
        companyId: "1",
        ownerId: "owner",
        claimToken: "fence",
        attemptId: "attempt",
        planVersion: 1,
        planHash: "hash",
        deadlineAt: Date.now() + 180_000,
        instructions: "Summarise what customers said about pricing.",
        personaRole: "analyst",
    };
    const ports: TaskExecutionPorts = {
        authorize: async () => undefined,
        refs: ["frozen:1"],
        readBrief: async () => ({ findings: [] }),
        readExcerpt: async () => "Excerpt",
        // The worker's model: the per-attempt timeout is min(45 s, time left). A
        // nearer deadline here stands in for the 45 s cap without waiting for it.
        model: (_turn, retry) =>
            createVantageTaskModel(
                options.attemptTimeoutMs ? Date.now() + options.attemptTimeoutMs : retry.deadlineAt,
                retry
            ),
        beforeAttempt: async () => async () => undefined,
        commit: jest.fn(async () => undefined),
        fail: jest.fn(async () => undefined),
    };
    return { claim, ports, outcome: executeVantageTask(claim, ports) };
}

test("HTTP 500 fails the attempt as retryable task_provider_unavailable", async () => {
    const { claim, ports, outcome } = run(["500"]);
    expect(await outcome).toEqual({ status: "failed", reason: "task_provider_unavailable" });
    expect(ports.fail).toHaveBeenCalledWith(claim, "task_provider_unavailable");
    expect(ports.commit).not.toHaveBeenCalled();
    expect(requests).toBe(1);
});

test("a hung request that hits the per-attempt timeout is retryable", async () => {
    const { claim, ports, outcome } = run(["hang"], { attemptTimeoutMs: 300 });
    expect(await outcome).toEqual({ status: "failed", reason: "task_provider_unavailable" });
    expect(ports.fail).toHaveBeenCalledWith(claim, "task_provider_unavailable");
});

test("429s that outlast the three physical sends are retryable", async () => {
    const { ports, outcome } = run(["429", "429", "429"]);
    expect(await outcome).toEqual({ status: "failed", reason: "task_provider_unavailable" });
    expect(requests).toBe(3);
    expect(ports.commit).not.toHaveBeenCalled();
});

test("two 429s then success still submit within the attempt", async () => {
    const { ports, outcome } = run(["429", "429", "ok"]);
    expect(await outcome).toMatchObject({ status: "submitted" });
    expect(ports.commit).toHaveBeenCalledTimes(1);
    expect(ports.fail).not.toHaveBeenCalled();
});

test("a 4xx rejection is the request's fault and stays terminal", async () => {
    const { outcome } = run(["400" as Reply]);
    expect(await outcome).toEqual({ status: "failed", reason: "task_execution_failed" });
});

test("the agent stops before the claim lease ends (V8)", () => {
    const now = 1_000_000;
    expect(vantageTaskStopAt({ deadlineAt: now + 180_000 }, now)).toBe(
        now + 180_000 - VANTAGE_TASK_LIMITS.leaseMarginMs
    );
    expect(VANTAGE_TASK_LIMITS.leaseMarginMs).toBeGreaterThanOrEqual(15_000);
});
