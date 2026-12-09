jest.mock("~/server/vantage/weekly-review-service", () => ({ weeklyReviewDatabase: {} }));
jest.mock("~/server/vantage/v2/authority", () => ({
    assertVantageV2Authority: jest.fn(async () => ({
        report: {},
        evidence: { inputSnapshot: { sources: [{ ref: "frozen:1", text: "source" }] } },
    })),
}));
jest.mock("~/server/vantage/v2/enabled", () => ({ vantageV2Enabled: () => true }));
jest.mock("~/server/vantage/v2/settings", () => ({
    loadSettings: async () => ({ personaIds: ["persona"] }),
}));
jest.mock("@launchstack/store/crypto", () => ({
    encryptSecret: (text: string) => ({ ciphertext: text }),
    decryptSecret: (text: string) => text,
}));

import { createTaskExecutionRepository } from "~/server/vantage/v2/execution-repository";
import type { TaskExecutionClaim } from "~/server/vantage/v2/execute";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";
import { WeeklyReviewConflict } from "~/server/vantage/weekly-review-types";
import { assertVantageV2Authority } from "~/server/vantage/v2/authority";
import { createHash } from "node:crypto";

function authorizedReview(report: object = {}, evidence: object = {}) {
    return {
        id: "review",
        companyId: "1",
        ownerId: "owner",
        schema: "vantage-weekly-review/v2.1",
        report,
        evidence,
    } as unknown as Awaited<ReturnType<typeof assertVantageV2Authority>>;
}

beforeEach(() => {
    jest.mocked(assertVantageV2Authority).mockImplementation(async () =>
        authorizedReview({}, { inputSnapshot: { sources: [{ ref: "frozen:1", text: "source" }] } })
    );
});

const claim: TaskExecutionClaim = {
    taskId: "task",
    planId: "plan",
    reviewId: "review",
    companyId: "1",
    ownerId: "owner",
    claimToken: "token",
    attemptId: "attempt",
    planVersion: 1,
    planHash: "hash",
    deadlineAt: Date.now() + 180_000,
    instructions: "work",
    personaRole: "analyst",
};
function fixture(patch: Record<string, unknown> = {}) {
    const row = {
        id: "task",
        plan_id: "plan",
        review_id: "review",
        company_id: "1",
        owner_id: "owner",
        plan_version: 1,
        plan_hash: "hash",
        approved_version: 1,
        approved_hash: "hash",
        version: 3,
        expires_at: "future",
        status: "running",
        assignee_type: "persona",
        assignee_id: "persona",
        claim_token: "token",
        attempt_id: "attempt",
        question_count: 0,
        lease_until: "future",
        ciphertext: JSON.stringify({ title: "task", description: "work" }),
        ...patch,
    };
    const query = jest.fn(
        async (sql: string, parameters: unknown[] = []): Promise<Record<string, unknown>[]> => {
            if (sql.startsWith("SELECT t.*")) return [{ ...row }];
            if (sql.includes("collab_agent_persona")) return [{ role: "analyst" }];
            if (sql.startsWith("SELECT 1"))
                return parameters[0] === "expired" ? [] : [{ "?column?": 1 }];
            if (sql.includes("INSERT INTO pdr_ai_v2_vantage_v2_task_claim_refusals")) {
                if (parameters[2] !== row.version || parameters[4] !== row.plan_version) return [];
                return [{ attempt_id: parameters[1] }];
            }
            if (sql.startsWith("UPDATE") && sql.includes("RETURNING lease_until")) {
                row.status = "running";
                return [{ lease_until: new Date(Date.now() + 180_000).toISOString() }];
            }
            if (sql.startsWith("UPDATE") && sql.includes("result_ciphertext=$3"))
                return [{ id: row.id }];
            if (sql.startsWith("UPDATE") && sql.includes("question_count=question_count+1")) {
                if (row.status !== "running" || Number(row.question_count ?? 0) >= 1) return [];
                Object.assign(row, {
                    status: "waiting_input",
                    question_count: 1,
                    claim_token: null,
                    lease_until: null,
                });
                return [{ id: row.id }];
            }
            return [];
        }
    );
    const repository = createTaskExecutionRepository({
        transaction: work => work(query as WeeklyReviewQuery),
    });
    return { repository, query, row };
}

test("an existing live attempt cannot be claimed by a duplicate delivery", async () => {
    const { repository, query } = fixture();
    expect(await repository.claim("task")).toBeNull();
    expect(query.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(false);
});

test("a heartbeat cannot claim a different persona's task", async () => {
    const { repository, query } = fixture({ status: "queued" });
    expect(
        await repository.claim("task", { companyId: "1", ownerId: "owner", personaId: "other" })
    ).toBeNull();
    expect(query.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(false);
});

test("a question pauses exactly one live claim and consumes the per-task cap", async () => {
    const { repository, row } = fixture();
    await repository.pauseForInput(claim, "Which period?");
    expect(row.status).toBe("waiting_input");
    expect(row.claim_token).toBeNull();
    await expect(repository.pauseForInput(claim, "Another question?")).rejects.toThrow(
        "task_unavailable"
    );
    const capped = fixture({ question_count: 1 });
    await expect(capped.repository.pauseForInput(claim, "Another question?")).rejects.toThrow(
        "task_unavailable"
    );
});
test("already-queued answers from before question retention keep an explicit missing question", async () => {
    const { repository } = fixture({
        status: "queued",
        question_count: 1,
        question_assignee_id: "persona",
        question_ciphertext: null,
        answer_ciphertext: "Use the second option",
    });
    expect(await repository.claim("task")).toMatchObject({
        ownerQuestionUsed: true,
        ownerInput: { question: null, answer: "Use the second option" },
    });
});

test("a claim is locked and receives an expiring distinct attempt and fence", async () => {
    const { repository, query } = fixture({ status: "queued" });
    const first = await repository.claim("task");
    expect(first?.claimToken).toBeTruthy();
    expect(first?.attemptId).not.toBe(first?.claimToken);
    expect(query.mock.calls.some(([sql]) => sql.includes("FOR UPDATE OF p,t"))).toBe(true);
    expect(await repository.claim("task")).toBeNull();
});
test.each([
    { claim_token: "newer" },
    { attempt_id: "newer" },
    { lease_until: "expired" },
    { approved_hash: "changed" },
    { plan_id: "moved-plan" },
    { review_id: "moved-review" },
])("stale or revoked completion is fenced %j", async patch => {
    const { repository, query } = fixture(patch);
    await expect(
        repository.commit(claim, {
            summary: "draft",
            claims: [],
            unknowns: [],
            disposition: "ready_for_review",
        })
    ).rejects.toThrow("task_unavailable");
    expect(query.mock.calls.some(([sql]) => sql.includes("result_ciphertext="))).toBe(false);
});

test.each([{ claim_token: "newer" }, { lease_until: "expired" }, { approved_hash: "changed" }])(
    "a question cannot release a stale or revoked lease %j",
    async patch => {
        const { repository, query } = fixture(patch);
        await expect(repository.pauseForInput(claim, "Which period?")).rejects.toThrow(
            "task_unavailable"
        );
        expect(
            query.mock.calls.some(([sql]) => sql.includes("question_count=question_count+1"))
        ).toBe(false);
    }
);

test("carried execution reads original frozen evidence and rechecks both reviews", async () => {
    const origin = "d9f132e1-0b80-4b7f-85c0-a9797659c4d7";
    const { repository } = fixture({ origin_review_id: origin });
    const original = authorizedReview(
        { headline: "Previous brief" },
        {
            inputSnapshot: {
                sources: [
                    {
                        ref: "frozen:1",
                        text: "source",
                        hash: createHash("sha256").update("source").digest("hex"),
                    },
                ],
            },
        }
    );
    const current = authorizedReview(
        { headline: "Current brief" },
        { inputSnapshot: { sources: [{ ref: "current:1", text: "current source" }] } }
    );
    jest.mocked(assertVantageV2Authority).mockImplementation(async (_query, _actor, id) =>
        id === origin ? original : current
    );
    const carriedClaim = { ...claim, originReviewId: origin };
    const result = await repository.inspect(carriedClaim);
    expect(result.brief).toEqual(original.report);
    expect(result.sources.map(source => source.ref)).toEqual(["frozen:1"]);
    expect(assertVantageV2Authority).toHaveBeenCalledWith(
        expect.any(Function),
        { companyId: "1", userId: "owner" },
        "review"
    );
    expect(assertVantageV2Authority).toHaveBeenCalledWith(
        expect.any(Function),
        { companyId: "1", userId: "owner" },
        origin
    );
    const submission = (ref: string) =>
        repository.commit(carriedClaim, {
            summary: "draft",
            claims: [{ text: "finding", refs: [ref] }],
            unknowns: [],
            disposition: "ready_for_review",
        });
    await expect(submission("frozen:1")).resolves.toBeUndefined();
    await expect(submission("current:1")).rejects.toThrow("task_unavailable");
});

test("carried execution fails closed on origin revocation or malformed origin", async () => {
    const origin = "d9f132e1-0b80-4b7f-85c0-a9797659c4d7";
    const { repository } = fixture({ origin_review_id: origin });
    jest.mocked(assertVantageV2Authority).mockImplementation(async (_query, _actor, id) => {
        if (id === origin) throw new WeeklyReviewConflict("review_access_denied", 403);
        return authorizedReview();
    });
    await expect(repository.inspect({ ...claim, originReviewId: origin })).rejects.toThrow(
        "review_access_denied"
    );
    const malformed = fixture({ origin_review_id: "untrusted" });
    await expect(malformed.repository.inspect(claim)).rejects.toThrow("task_unavailable");
});
test("blocked terminal update is conditional on both current attempt and token", async () => {
    const { repository, query } = fixture();
    await repository.fail(claim, "task_authority_revoked");
    expect(query).toHaveBeenCalledWith(
        expect.stringContaining("claim_token=$2::uuid AND attempt_id=$4::uuid"),
        ["task", "token", "task_authority_revoked", "attempt", "blocked"]
    );
});

test("revoked authority before claim records a blocked attempt without model dispatch", async () => {
    const { repository, query } = fixture({ status: "queued" });
    jest.mocked(assertVantageV2Authority).mockRejectedValueOnce(
        new WeeklyReviewConflict("review_access_denied", 403)
    );
    await expect(repository.claim("task")).rejects.toMatchObject({
        reason: "review_access_denied",
    });
    expect(query).toHaveBeenCalledWith(
        expect.stringContaining("status='blocked',reason='task_authority_revoked'"),
        ["task", expect.any(String), 3, "plan", 1, "hash", 1, "hash", "review_access_denied"]
    );
    expect(query.mock.calls.some(([sql]) => sql.includes("status='running'"))).toBe(false);
});

test("a transient authority timeout defers the queued claim without a refusal", async () => {
    const { repository, query } = fixture({ status: "queued" });
    jest.mocked(assertVantageV2Authority).mockRejectedValueOnce(
        new WeeklyReviewConflict("retrieval_acquisition_timeout", 503)
    );
    await expect(repository.claim("task")).rejects.toThrow("task_authority_unavailable");
    expect(query).toHaveBeenCalledWith(expect.stringContaining("SET next_dispatch_at=GREATEST"), [
        "task",
        3,
    ]);
    expect(query.mock.calls.some(([sql]) => sql.includes("status='blocked'"))).toBe(false);
});

test("a running transient authority failure schedules a bounded retry for the same claim", async () => {
    const { repository, query } = fixture();
    await repository.fail(claim, "task_authority_unavailable");
    expect(query).toHaveBeenCalledWith(
        expect.stringContaining("WHEN automatic_dispatches<$4 THEN 'queued' ELSE 'failed'"),
        ["task", "token", "attempt", 5, "task_authority_unavailable"]
    );
});

test("a refusal keeps the approval observed before the authority check", async () => {
    const { repository, query, row } = fixture({ status: "queued" });
    jest.mocked(assertVantageV2Authority).mockImplementationOnce(async () => {
        Object.assign(row, {
            version: 5,
            plan_version: 2,
            plan_hash: "new",
            approved_version: 2,
            approved_hash: "new",
        });
        throw new WeeklyReviewConflict("review_access_denied", 403);
    });
    expect(await repository.claim("task")).toBeNull();
    expect(query).toHaveBeenCalledWith(
        expect.stringContaining("status='blocked',reason='task_authority_revoked'"),
        ["task", expect.any(String), 3, "plan", 1, "hash", 1, "hash", "review_access_denied"]
    );
});
