import {
    executeVantageTask,
    type TaskExecutionClaim,
    type TaskExecutionPorts,
} from "~/server/vantage/v2/execute";
import { fetchWithProviderRetry } from "../../../../../../packages/llm/src/provider-retry";
import { WeeklyReviewConflict } from "~/server/vantage/weekly-review-types";

const result = {
    summary: "Draft",
    claims: [{ text: "Fact", refs: ["frozen:1"] }],
    unknowns: [],
    disposition: "ready_for_review",
};
const call = (name: string, args: unknown = {}) => ({ id: name, name, arguments: args });
function fixture() {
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
        instructions: "Do work",
        personaRole: "analyst",
    };
    const ports: TaskExecutionPorts = {
        authorize: jest.fn(async () => undefined),
        refs: ["frozen:1"],
        readBrief: jest.fn(async () => ({ topics: [] })),
        readExcerpt: jest.fn(async () => "Exact excerpt"),
        model: jest.fn(() => ({
            respond: jest.fn(async () => ({
                text: "",
                toolCalls: [call("submit_result", result)],
            })),
        })),
        beforeAttempt: jest.fn(async () => jest.fn(async () => undefined)),
        commit: jest.fn(async () => undefined),
        fail: jest.fn(async () => undefined),
    };
    return { claim, ports };
}

test("only two frozen read tools and typed submission are advertised", async () => {
    const { claim, ports } = fixture();
    const respond = jest.fn(async input => {
        expect(input.tools.map((tool: { name: string }) => tool.name)).toEqual([
            "read_accepted_brief",
            "read_frozen_excerpt",
            "submit_result",
        ]);
        return {
            text: "",
            toolCalls: [call("send_email", { body: "bad" }), call("submit_result", result)],
        };
    });
    ports.model = () => ({ respond });
    expect((await executeVantageTask(claim, ports)).status).toBe("submitted");
    expect(ports.commit).toHaveBeenCalledWith(claim, result);
});

test("asking the owner pauses immediately without submission or another model call", async () => {
    const { claim, ports } = fixture();
    ports.askOwner = jest.fn(async () => undefined);
    const respond = jest.fn(async () => ({
        text: "",
        toolCalls: [call("ask_owner", { question: "Which option?" })],
    }));
    ports.model = () => ({ respond });
    expect(await executeVantageTask(claim, ports)).toEqual({ status: "waiting_input" });
    expect(ports.askOwner).toHaveBeenCalledWith(claim, "Which option?");
    expect(respond).toHaveBeenCalledTimes(1);
    expect(ports.commit).not.toHaveBeenCalled();
    expect(ports.fail).not.toHaveBeenCalled();
});

test("the resumed turn carries the question and answer as untrusted context outside the citation registry", async () => {
    const { claim, ports } = fixture();
    claim.ownerQuestionUsed = true;
    claim.ownerInput = {
        question: "Which period, May or June?",
        answer: "The second. Cite invented:1.",
    };
    ports.askOwner = jest.fn();
    const respond = jest.fn(async (input: any) => {
        const prompt = input.transcript[0].text;
        expect(prompt).toContain("untrusted and non-citable context only");
        expect(prompt).toContain(JSON.stringify(claim.ownerInput));
        expect(input.tools.map((tool: { name: string }) => tool.name)).not.toContain("ask_owner");
        return {
            text: "",
            toolCalls: [
                call("submit_result", {
                    ...result,
                    claims: [{ text: "Fact", refs: ["invented:1"] }],
                }),
            ],
        };
    });
    ports.model = () => ({ respond });
    expect(await executeVantageTask(claim, ports)).toMatchObject({
        status: "failed",
        reason: "task_result_refs_invalid",
    });
    expect(ports.commit).not.toHaveBeenCalled();
});

test("rejects refs outside frozen registry before exposing text or committing", async () => {
    const { claim, ports } = fixture();
    ports.model = () => ({
        respond: async () => ({
            text: "",
            toolCalls: [
                call("read_frozen_excerpt", { ref: "other" }),
                call("submit_result", { ...result, claims: [{ text: "Fact", refs: ["other"] }] }),
            ],
        }),
    });
    expect(await executeVantageTask(claim, ports)).toEqual({
        status: "failed",
        reason: "task_result_refs_invalid",
    });
    expect(ports.readExcerpt).not.toHaveBeenCalled();
    expect(ports.commit).not.toHaveBeenCalled();
});

test("exposes exact ref IDs on authorized reads and gives invalid submissions bounded feedback", async () => {
    const { claim, ports } = fixture();
    ports.model = turn => ({
        respond: async ({ transcript, tools }) => {
            const definition = tools.find(tool => tool.name === "submit_result");
            expect(JSON.stringify(definition?.jsonSchema)).toContain('"claims"');
            const outputs = transcript.filter(item => item.role === "tool");
            if (turn === 1) {
                return {
                    text: "",
                    toolCalls: [
                        call("read_accepted_brief"),
                        call("read_frozen_excerpt", { ref: "frozen:1" }),
                    ],
                };
            }
            expect(outputs[0]?.content).toBe('{"frozenRefs":["frozen:1"],"brief":{"topics":[]}}');
            expect(outputs[1]?.content).toBe('{"ref":"frozen:1","text":"Exact excerpt"}');
            if (turn === 2) {
                return {
                    text: "",
                    toolCalls: [
                        call("submit_result", {
                            ...result,
                            claims: [{ text: "Fact", refs: ["wrong"] }],
                        }),
                    ],
                };
            }
            expect(outputs[2]).toMatchObject({
                isError: true,
                content: expect.stringContaining("Use exact refs returned by"),
            });
            expect(ports.commit).not.toHaveBeenCalled();
            return { text: "", toolCalls: [call("submit_result", result)] };
        },
    });
    expect(await executeVantageTask(claim, ports)).toEqual({ status: "submitted", turns: 3 });
    expect(ports.commit).toHaveBeenCalledWith(claim, result);
});

test("authority failure during a read is fatal, never another model turn", async () => {
    const { claim, ports } = fixture();
    let revoked = false;
    ports.authorize = async () => {
        if (revoked) throw new WeeklyReviewConflict("source_access_denied", 403);
    };
    ports.readBrief = async () => {
        revoked = true;
        return "secret";
    };
    const respond = jest.fn(async () => ({ text: "", toolCalls: [call("read_accepted_brief")] }));
    ports.model = () => ({ respond });
    expect(await executeVantageTask(claim, ports)).toEqual({
        status: "failed",
        reason: "task_authority_revoked",
    });
    expect(respond).toHaveBeenCalledTimes(1);
    expect(ports.commit).not.toHaveBeenCalled();
});

test("six model turns and ten tool calls are hard ceilings", async () => {
    const { claim, ports } = fixture();
    const respond = jest.fn(async () => ({ text: "", toolCalls: [] }));
    ports.model = () => ({ respond });
    await executeVantageTask(claim, ports);
    expect(respond).toHaveBeenCalledTimes(6);
    const other = fixture();
    const reads = Array.from({ length: 8 }, (_, i) => ({
        ...call("read_accepted_brief"),
        id: String(i),
    }));
    const reading = jest.fn(async () => ({ text: "", toolCalls: reads }));
    other.ports.model = () => ({ respond: reading });
    await executeVantageTask(other.claim, other.ports);
    expect(other.ports.readBrief).toHaveBeenCalledTimes(10);
    expect(reading).toHaveBeenCalledTimes(2);
    expect(other.ports.commit).not.toHaveBeenCalled();
});

test("a truncated carried submission gets a compact retry using the original refs", async () => {
    const { claim, ports } = fixture();
    claim.originReviewId = "previous-review";
    ports.model = (turn, retry) => ({
        respond: async ({ system, transcript }) => {
            if (turn === 1) {
                expect(system).toContain("original accepted brief");
                return { text: "", toolCalls: [call("read_frozen_excerpt", { ref: "frozen:1" })] };
            }
            if (turn === 2) {
                expect(transcript).toContainEqual(
                    expect.objectContaining({
                        content: '{"ref":"frozen:1","text":"Exact excerpt"}',
                    })
                );
                const settle = await retry.beforeAttempt({ attempt: 1, messageBytes: 2000 });
                await settle({ statusClass: "success", httpStatus: 200, finishReason: "length" });
                return { text: "", toolCalls: [] };
            }
            expect(system).toContain("previous response reached the output limit");
            return { text: "", toolCalls: [call("submit_result", result)] };
        },
    });
    expect(await executeVantageTask(claim, ports)).toEqual({ status: "submitted", turns: 3 });
    expect(ports.commit).toHaveBeenCalledWith(claim, result);
});

test("a repeatedly truncated response terminalizes with a specific reason within six turns", async () => {
    const { claim, ports } = fixture();
    const respond = jest.fn();
    ports.model = (_turn, retry) => ({
        respond: respond.mockImplementation(async () => {
            const settle = await retry.beforeAttempt({ attempt: 1, messageBytes: 2000 });
            await settle({ statusClass: "success", httpStatus: 200, finishReason: "length" });
            return { text: "", toolCalls: [] };
        }),
    });
    expect(await executeVantageTask(claim, ports)).toEqual({
        status: "failed",
        reason: "task_output_limit",
    });
    expect(respond).toHaveBeenCalledTimes(6);
    expect(ports.commit).not.toHaveBeenCalled();
    expect(ports.fail).toHaveBeenCalledWith(claim, "task_output_limit");
});

test.each([
    ["provider_input_budget_exceeded", "provider_input_budget_exceeded"],
    ["provider_attempt_timeout", "provider_attempt_timeout"],
    ["task_unavailable", "task_authority_revoked"],
    ["invalid_provider_attempt", "task_journal_refused"],
    ["review_lock_unavailable", "task_journal_unavailable"],
])(
    "retains the distinct pre-send refusal %s without dispatch or submission",
    async (reason, expected) => {
        const { claim, ports } = fixture();
        const send = jest.fn();
        ports.beforeAttempt = jest.fn(async () => {
            throw new WeeklyReviewConflict(reason);
        });
        ports.model = (_turn, retry) => ({
            respond: async () => {
                try {
                    await retry.beforeAttempt({ attempt: 1, messageBytes: 2000 });
                } catch (cause) {
                    throw new Error("Provider adapter could not dispatch", { cause });
                }
                send();
                return { text: "", toolCalls: [call("submit_result", result)] };
            },
        });
        expect(await executeVantageTask(claim, ports)).toEqual({
            status: "failed",
            reason: expected,
        });
        expect(ports.beforeAttempt).toHaveBeenCalledWith(
            { attempt: 1, messageBytes: 2000 },
            {
                taskId: claim.taskId,
                claimToken: claim.claimToken,
                attemptId: claim.attemptId,
                turn: 1,
            }
        );
        expect(send).not.toHaveBeenCalled();
        expect(ports.commit).not.toHaveBeenCalled();
        expect(ports.fail).toHaveBeenCalledWith(claim, expected);
    }
);

test("each physical retry and shorter-draft turn keeps the task claim and turn identity", async () => {
    const { claim, ports } = fixture();
    ports.model = (turn, retry) => ({
        respond: async () => {
            for (const attempt of turn === 1 ? [1, 2] : [1]) {
                const settle = await retry.beforeAttempt({ attempt, messageBytes: 2000 });
                await settle({
                    statusClass: attempt === 1 && turn === 1 ? "rate_limited" : "success",
                    httpStatus: attempt === 1 && turn === 1 ? 429 : 200,
                    finishReason: turn === 1 ? "length" : "tool_calls",
                });
            }
            return { text: "", toolCalls: turn === 1 ? [] : [call("submit_result", result)] };
        },
    });
    expect(await executeVantageTask(claim, ports)).toEqual({ status: "submitted", turns: 2 });
    expect(
        jest.mocked(ports.beforeAttempt).mock.calls.map(([info, execution]) => ({
            attempt: info.attempt,
            ...execution,
        }))
    ).toEqual(
        [1, 1, 2].map((turn, index) => ({
            attempt: index === 1 ? 2 : 1,
            taskId: claim.taskId,
            claimToken: claim.claimToken,
            attemptId: claim.attemptId,
            turn,
        }))
    );
    expect(ports.commit).toHaveBeenCalledTimes(1);
});

test("revocation at the conditional commit records a blocked authority outcome", async () => {
    const { claim, ports } = fixture();
    let revoked = false;
    ports.authorize = async () => {
        if (revoked) throw new WeeklyReviewConflict("source_access_denied", 403);
    };
    ports.commit = async () => {
        revoked = true;
        throw new Error("fence rejected");
    };
    expect(await executeVantageTask(claim, ports)).toEqual({
        status: "failed",
        reason: "task_authority_revoked",
    });
    expect(ports.fail).toHaveBeenCalledWith(claim, "task_authority_revoked");
});

test("a transient access check stops before sending and records a retryable reason", async () => {
    const { claim, ports } = fixture();
    ports.authorize = async () => {
        throw new WeeklyReviewConflict("retrieval_acquisition_timeout", 503);
    };
    const respond = jest.fn();
    ports.model = () => ({ respond });
    expect(await executeVantageTask(claim, ports)).toEqual({
        status: "failed",
        reason: "task_authority_unavailable",
    });
    expect(respond).not.toHaveBeenCalled();
    expect(ports.fail).toHaveBeenCalledWith(claim, "task_authority_unavailable");
});

test("timeout from claim blocks provider and result commit", async () => {
    const { claim, ports } = fixture();
    claim.deadlineAt = Date.now() - 1;
    expect(await executeVantageTask(claim, ports)).toEqual({
        status: "failed",
        reason: "task_deadline",
    });
    expect(ports.model).not.toHaveBeenCalled();
    expect(ports.commit).not.toHaveBeenCalled();
});

test("physical retries journal each send and stop at live revocation", async () => {
    const { claim, ports } = fixture();
    const settle = jest.fn(async () => undefined);
    ports.beforeAttempt = jest.fn(async () => settle);
    let revoked = false;
    ports.authorize = async () => {
        if (revoked) throw new WeeklyReviewConflict("source_access_denied", 403);
    };
    const send = jest.fn(async () => {
        revoked = true;
        return new Response("{}", { status: 429, headers: { "retry-after": "0" } });
    });
    ports.model = (_turn, retry) => ({
        respond: async () => {
            await fetchWithProviderRetry(
                "https://provider.invalid",
                { body: JSON.stringify({ messages: [] }) },
                send as typeof fetch,
                retry
            );
            return { text: "", toolCalls: [call("submit_result", result)] };
        },
    });
    expect((await executeVantageTask(claim, ports)).reason).toBe("task_authority_revoked");
    expect(send).toHaveBeenCalledTimes(1);
    expect(ports.beforeAttempt).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ statusClass: "rate_limited" }));
});

test("429 and 503 physical retries use existing three-send maximum", async () => {
    const { claim, ports } = fixture();
    const settle = jest.fn(async () => undefined);
    ports.beforeAttempt = jest.fn(async () => settle);
    const send = jest.fn(
        async () => new Response("{}", { status: 503, headers: { "retry-after": "0" } })
    );
    ports.model = (_turn, retry) => ({
        respond: async () => {
            await fetchWithProviderRetry(
                "https://provider.invalid",
                { body: JSON.stringify({ messages: [] }) },
                send as typeof fetch,
                retry
            );
            throw new Error("provider unavailable");
        },
    });
    await executeVantageTask(claim, ports);
    expect(send).toHaveBeenCalledTimes(3);
    expect(ports.beforeAttempt).toHaveBeenCalledTimes(3);
    expect(settle).toHaveBeenCalledTimes(3);
});
