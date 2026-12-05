jest.mock("~/server/vantage/v2/authority", () => ({
    assertVantageV2Authority: jest.fn(async () => ({})),
}));
jest.mock("~/server/vantage/v2/settings", () => ({
    loadSettings: jest.fn(async () => ({ personaIds: ["agent"] })),
    eligiblePersonas: jest.fn(async () => [{ id: "agent" }]),
}));
jest.mock("@launchstack/store/crypto", () => ({
    encryptSecret: (text: string, aad: string) => ({ ciphertext: JSON.stringify([aad, text]) }),
    decryptSecret: (ciphertext: string, aad: string) => {
        const [stored, text] = JSON.parse(ciphertext);
        if (stored !== aad) throw Error("aad mismatch");
        return text;
    },
}));
import { encryptSecret } from "@launchstack/store/crypto";
import {
    createVantageV2Repository,
    planAAD,
    planHash,
    taskAAD,
} from "~/server/vantage/v2/repository";
import { assertVantageV2Authority } from "~/server/vantage/v2/authority";
import type { VantagePlan, VantageTask } from "~/server/vantage/v2/contracts";
import type { WeeklyReviewDatabase, WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

const actor = { companyId: "1", userId: "owner" };
const ids = {
    oldReview: "10000000-0000-4000-8000-000000000001",
    newReview: "10000000-0000-4000-8000-000000000002",
    oldPlan: "10000000-0000-4000-8000-000000000003",
    newPlan: "10000000-0000-4000-8000-000000000004",
    task: "10000000-0000-4000-8000-000000000005",
};
function fixture() {
    const task: VantageTask = {
        id: ids.task,
        topicId: "old-topic",
        parentId: null,
        title: "Compare last week's evidence",
        description: "Draft a comparison.",
        acceptanceCriterion: "A cited draft.",
        workType: "comparison",
        priority: "medium",
        assigneeType: "persona",
        assigneeId: "agent",
        refs: ["frozen:previous"],
        provenance: "grounded",
        status: "running",
        version: 7,
    };
    const plans = new Map<string, Record<string, unknown>>();
    for (const [reviewId, id, tasks] of [
        [ids.oldReview, ids.oldPlan, [task]],
        [ids.newReview, ids.newPlan, []],
    ] as const) {
        const plan: VantagePlan = {
            id,
            reviewId,
            version: 1,
            hash: planHash([...tasks]),
            approvedVersion: reviewId === ids.oldReview ? 1 : null,
            approvedHash: reviewId === ids.oldReview ? planHash([...tasks]) : null,
            tasks: [],
            discarded: [],
        };
        plans.set(reviewId, {
            id,
            review_id: reviewId,
            company_id: actor.companyId,
            owner_id: actor.userId,
            version: plan.version,
            hash: plan.hash,
            approved_version: plan.approvedVersion,
            approved_hash: plan.approvedHash,
            ciphertext: encryptSecret(JSON.stringify(plan), planAAD(actor, id)).ciphertext,
        });
    }
    const taskRow: Record<string, unknown> = {
        id: task.id,
        plan_id: ids.oldPlan,
        assignee_type: "persona",
        assignee_id: "agent",
        status: task.status,
        version: task.version,
        ciphertext: encryptSecret(JSON.stringify(task), taskAAD(actor, task.id)).ciphertext,
        claim_token: "previous-worker",
        attempt_id: "old-attempt",
        lease_until: new Date(Date.now() + 180_000).toISOString(),
        attempt: 2,
    };
    const calls: { sql: string; args: unknown[] }[] = [];
    const query: WeeklyReviewQuery = async (sql, args = []) => {
        calls.push({ sql, args });
        if (sql.startsWith("SET ")) return [];
        if (sql.startsWith("SELECT p.review_id FROM"))
            return args[0] === taskRow.id && args[1] === actor.companyId && args[2] === actor.userId
                ? [{ review_id: taskRow.plan_id === ids.newPlan ? ids.newReview : ids.oldReview }]
                : [];
        if (sql.startsWith("DELETE FROM pdr_ai_v2_vantage_v2_tasks WHERE id=")) {
            if (taskRow.id === args[0]) taskRow.plan_id = null;
            return [];
        }
        if (sql.includes("SET claim_token=NULL") && sql.includes("status='proposed'")) return [];
        if (sql.includes("SET answer_ciphertext=$3")) {
            if (
                taskRow.id !== args[0] ||
                taskRow.version !== args[1] ||
                taskRow.status !== "waiting_input" ||
                taskRow.question_assignee_id !== taskRow.assignee_id
            )
                return [];
            Object.assign(taskRow, {
                status: "queued",
                answer_ciphertext: args[2],
                next_dispatch_at: new Date(),
                automatic_dispatches: 0,
                version: Number(taskRow.version) + 1,
            });
            return [{ id: taskRow.id }];
        }
        if (sql.includes("AS origin_week")) {
            if (args[1] !== actor.companyId || args[2] !== actor.userId) return [];
            return [{ id: ids.oldReview, origin_week: "2026-11-23" }];
        }
        if (sql.includes("AS source_week")) {
            if (args[1] !== actor.companyId || args[2] !== actor.userId) return [];
            return [{ review_id: ids.oldReview, source_week: "2026-11-23" }];
        }
        if (sql.startsWith("SELECT * FROM pdr_ai_v2_vantage_v2_plans")) {
            const row = plans.get(String(args[0]));
            return row && args[1] === row.company_id && args[2] === row.owner_id ? [row] : [];
        }
        if (sql.startsWith("SELECT * FROM pdr_ai_v2_vantage_v2_tasks"))
            return taskRow.plan_id === args[0] ? [{ ...taskRow }] : [];
        if (sql.startsWith("UPDATE pdr_ai_v2_vantage_v2_plans SET version")) {
            const row = [...plans.values()].find(plan => plan.id === args[0])!;
            Object.assign(row, {
                version: args[1],
                hash: args[2],
                approved_version: args[3],
                approved_hash: args[4],
                ciphertext: args[5],
            });
            return [];
        }
        if (sql.includes("SET plan_id=$2")) {
            if (taskRow.plan_id !== args[6] || taskRow.version !== args[7]) return [];
            Object.assign(taskRow, {
                plan_id: args[1],
                origin_review_id: args[2],
                status: args[3],
                version: args[4],
                ciphertext: args[5],
                claim_token: null,
                attempt_id: null,
                lease_until: null,
                result_ciphertext: null,
                reason: null,
            });
            return [{ id: task.id }];
        }
        if (sql.includes("SET approved_version=version")) {
            const row = [...plans.values()].find(plan => plan.id === args[0])!;
            row.approved_version = row.version;
            row.approved_hash = row.hash;
            return [];
        }
        throw Error("Unexpected query in carryover test");
    };
    const db: WeeklyReviewDatabase = { transaction: async work => work(query) };
    return { repo: createVantageV2Repository(db), taskRow, plans, calls };
}
beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(assertVantageV2Authority).mockResolvedValue({} as never);
});

test("an owner answer resumes exactly the displayed waiting version and preserves approval", async () => {
    const f = fixture();
    Object.assign(f.taskRow, {
        status: "waiting_input",
        question_assignee_id: "agent",
        question_count: 1,
        question_ciphertext: encryptSecret("Which week?", taskAAD(actor, ids.task) + ":question")
            .ciphertext,
    });
    const before = f.plans.get(ids.oldReview)!;
    const hash = before.hash;
    const output = await f.repo.answer(actor, ids.task, {
        expectedVersion: 7,
        answer: "This week",
    });
    expect(output.plan.tasks[0]).toMatchObject({ status: "queued", version: 8 });
    expect(output.plan.hash).toBe(hash);
    expect(output.plan.approvedHash).toBe(hash);
    expect(f.taskRow.answer_ciphertext).toBeTruthy();
    await expect(
        f.repo.answer(actor, ids.task, { expectedVersion: 7, answer: "Again" })
    ).rejects.toThrow("task_version_conflict");
});

test("a changed assignee or revoked source refuses an owner answer", async () => {
    const f = fixture();
    Object.assign(f.taskRow, { status: "waiting_input", question_assignee_id: "old-agent" });
    await expect(
        f.repo.answer(actor, ids.task, { expectedVersion: 7, answer: "This week" })
    ).rejects.toThrow("task_version_conflict");
    expect(f.taskRow.status).toBe("waiting_input");
    jest.mocked(assertVantageV2Authority).mockRejectedValue(new Error("revoked"));
    await expect(
        f.repo.answer(actor, ids.task, { expectedVersion: 7, answer: "This week" })
    ).rejects.toThrow("revoked");
});

test("unfinished owner tasks are read-only candidates and inclusion keeps their stable IDs", async () => {
    const f = fixture();
    jest.mocked(assertVantageV2Authority).mockImplementation(
        async (_q, _a, id) =>
            (id === ids.oldReview
                ? { report: { topics: [{ id: "old-topic", title: "Customer retention" }] } }
                : {}) as never
    );
    const before = await f.repo.get(actor, ids.newReview);
    expect(before.carryover).toEqual([
        expect.objectContaining({
            task: expect.objectContaining({ id: ids.task, status: "running" }),
            sourceReviewId: ids.oldReview,
            topicTitle: "Customer retention",
            included: false,
        }),
    ]);
    const selected = await f.repo.includeCarryover(actor, ids.newReview, {
        expectedVersion: 1,
        taskIds: [ids.task],
    });
    expect(selected.plan.tasks).toHaveLength(0);
    expect(selected.plan.includedCarryover?.[0]?.taskId).toBe(ids.task);
    expect(f.taskRow.plan_id).toBe(ids.oldPlan);
    expect(f.taskRow.claim_token).toBe("previous-worker");
    expect(f.calls.some(call => call.sql.startsWith("INSERT INTO"))).toBe(false);
});

test("a carried task moves only on exact approval and clears the old attempt fence", async () => {
    const f = fixture();
    const sourceApproval = { ...f.plans.get(ids.oldReview) };
    const { plan } = await f.repo.includeCarryover(actor, ids.newReview, {
        expectedVersion: 1,
        taskIds: [ids.task],
    });
    const result = await f.repo.approve(actor, ids.newReview, plan.version, plan.hash);
    expect(result.plan.tasks).toEqual([
        expect.objectContaining({
            id: ids.task,
            refs: ["frozen:previous"],
            originReviewId: ids.oldReview,
            status: "queued",
        }),
    ]);
    expect(f.taskRow).toMatchObject({
        id: ids.task,
        plan_id: ids.newPlan,
        origin_review_id: ids.oldReview,
        claim_token: null,
        attempt_id: null,
        lease_until: null,
    });
    expect(f.plans.get(ids.oldReview)).toEqual(sourceApproval);
    expect((await f.repo.get(actor, ids.oldReview)).plan?.tasks).toHaveLength(0);
    jest.mocked(assertVantageV2Authority).mockImplementation(
        async (_q, _a, reviewId) =>
            ({
                report: {
                    topics: [
                        {
                            id: "old-topic",
                            title:
                                reviewId === ids.oldReview
                                    ? "Prior customer renewal"
                                    : "Unrelated current topic",
                        },
                    ],
                },
            }) as never
    );
    const after = await f.repo.get(actor, ids.newReview);
    expect(after.carryover).toHaveLength(0);
    expect(after.plan?.tasks[0]).toMatchObject({
        originWeek: "2026-11-23",
        originTopicTitle: "Prior customer renewal",
    });
    expect(JSON.parse(String(f.taskRow.ciphertext))[1]).not.toContain("originWeek");
    expect(f.calls.filter(call => call.sql.startsWith("INSERT INTO"))).toHaveLength(0);
    const repeated = await f.repo.approve(actor, ids.newReview, plan.version, plan.hash);
    expect(repeated.plan.tasks).toHaveLength(1);
    expect(f.calls.filter(call => call.sql.includes("SET plan_id=$2"))).toHaveLength(1);
});

test("moving from an unapproved draft changes the source version and hash", async () => {
    const f = fixture();
    const source = f.plans.get(ids.oldReview)!;
    source.approved_version = null;
    source.approved_hash = null;
    const { plan } = await f.repo.includeCarryover(actor, ids.newReview, {
        expectedVersion: 1,
        taskIds: [ids.task],
    });
    await f.repo.approve(actor, ids.newReview, plan.version, plan.hash);
    expect(source).toMatchObject({ version: 2, hash: planHash([]), approved_version: null });
});

test("duplicate task IDs and a task changed since inclusion cannot be approved", async () => {
    const f = fixture();
    expect(() =>
        f.repo.includeCarryover(actor, ids.newReview, {
            expectedVersion: 1,
            taskIds: [ids.task, ids.task],
        })
    ).toThrow("task_duplicate");
    const { plan } = await f.repo.includeCarryover(actor, ids.newReview, {
        expectedVersion: 1,
        taskIds: [ids.task],
    });
    f.taskRow.version = 8;
    await expect(f.repo.approve(actor, ids.newReview, plan.version, plan.hash)).rejects.toThrow(
        "carryover_task_changed"
    );
    expect(f.taskRow.plan_id).toBe(ids.oldPlan);
    expect(f.taskRow.claim_token).toBe("previous-worker");
});

test("carryover candidate query scopes both reviews to the current owner and earlier week", async () => {
    const f = fixture();
    const other = { ...actor, userId: "someone-else" };
    const response = await f.repo.get(other, ids.newReview);
    expect(response.carryover).toHaveLength(0);
    const scan = f.calls.find(call => call.sql.includes("AS source_week"))!;
    expect(scan.args).toEqual([ids.newReview, actor.companyId, other.userId]);
    expect(scan.sql).toContain("current.owner_id=p.owner_id");
    expect(scan.sql).toContain("r.week_start<current.week_start");
    expect(scan.sql).toContain("p.owner_id=$3");
});

test("revoked original evidence withholds carryover candidates", async () => {
    const f = fixture();
    jest.mocked(assertVantageV2Authority).mockImplementation(async (_q, _a, reviewId) => {
        if (reviewId === ids.oldReview) {
            const { WeeklyReviewConflict } = await import("~/server/vantage/weekly-review-types");
            throw new WeeklyReviewConflict("review_access_denied", 403);
        }
        return {} as never;
    });
    expect((await f.repo.get(actor, ids.newReview)).carryover).toHaveLength(0);
});

test("revocation after selection refuses approval before moving the original task", async () => {
    const f = fixture();
    const { plan } = await f.repo.includeCarryover(actor, ids.newReview, {
        expectedVersion: 1,
        taskIds: [ids.task],
    });
    jest.mocked(assertVantageV2Authority).mockRejectedValueOnce(new Error("revoked"));
    await expect(f.repo.approve(actor, ids.newReview, plan.version, plan.hash)).rejects.toThrow(
        "revoked"
    );
    expect(f.taskRow.plan_id).toBe(ids.oldPlan);
    expect(f.taskRow.claim_token).toBe("previous-worker");
    expect(f.calls.filter(call => call.sql.includes("SET plan_id=$2"))).toHaveLength(0);
});

test("a revoked selected snapshot is withheld on reload and the owner can clear it", async () => {
    const f = fixture();
    const { plan } = await f.repo.includeCarryover(actor, ids.newReview, {
        expectedVersion: 1,
        taskIds: [ids.task],
    });
    const { WeeklyReviewConflict } = await import("~/server/vantage/weekly-review-types");
    jest.mocked(assertVantageV2Authority).mockImplementation(async (_q, _a, reviewId) => {
        if (reviewId === ids.oldReview) throw new WeeklyReviewConflict("review_access_denied", 403);
        return {} as never;
    });
    const reloaded = await f.repo.get(actor, ids.newReview);
    expect(reloaded).toMatchObject({
        plan: {
            version: plan.version,
            hash: plan.hash,
            includedCarryover: [],
        },
        carryover: [],
        unavailableCarryoverCount: 1,
    });
    expect(JSON.stringify(reloaded)).not.toContain("Compare last week's evidence");
    expect(JSON.stringify(reloaded)).not.toContain("frozen:previous");
    await expect(f.repo.approve(actor, ids.newReview, plan.version, plan.hash)).rejects.toThrow(
        "review_access_denied"
    );
    const cleared = await f.repo.includeCarryover(actor, ids.newReview, {
        expectedVersion: plan.version,
        clearUnavailable: true,
    });
    expect(cleared.plan.includedCarryover).toEqual([]);
    expect((await f.repo.get(actor, ids.newReview)).unavailableCarryoverCount).toBe(0);
});

test.each(["remove carryover", "legacy selection", "remove proposal"])(
    "%s keeps the hidden selection without returning its identity",
    async action => {
        const f = fixture();
        const { plan } = await f.repo.includeCarryover(actor, ids.newReview, {
            expectedVersion: 1,
            taskId: ids.task,
            included: true,
        });
        const row = f.plans.get(ids.newReview)!;
        const original = plan.includedCarryover[0];
        if (!original) throw new Error("Expected one selected task");
        const hidden = {
            ...original,
            taskId: "10000000-0000-4000-8000-000000000099",
            sourceReviewId: "revoked",
        };
        hidden.task = { ...hidden.task, id: hidden.taskId, title: "Hidden title" };
        const selections = [...plan.includedCarryover, hidden];
        const hash = planHash(plan.tasks, selections);
        row.hash = hash;
        row.ciphertext = encryptSecret(
            JSON.stringify({ ...plan, hash, includedCarryover: selections }),
            planAAD(actor, plan.id)
        ).ciphertext;
        const { WeeklyReviewConflict } = await import("~/server/vantage/weekly-review-types");
        jest.mocked(assertVantageV2Authority).mockImplementation(async (_q, _a, id) => {
            if (id === hidden.sourceReviewId)
                throw new WeeklyReviewConflict("review_access_denied", 403);
            return {} as never;
        });
        if (action === "remove proposal") {
            // Put the visible proposal in the draft, with a distinct selected carryover snapshot.
            const snapshot = { ...plan, hash, includedCarryover: [hidden] };
            row.ciphertext = encryptSecret(
                JSON.stringify(snapshot),
                planAAD(actor, plan.id)
            ).ciphertext;
            f.taskRow.plan_id = ids.newPlan;
            f.taskRow.status = "proposed";
        }
        const result =
            action === "remove proposal"
                ? await f.repo.remove(actor, ids.task, Number(f.taskRow.version))
                : await f.repo.includeCarryover(
                      actor,
                      ids.newReview,
                      action === "legacy selection"
                          ? { expectedVersion: plan.version, taskIds: [] }
                          : { expectedVersion: plan.version, taskId: ids.task, included: false }
                  );
        expect(result.plan.includedCarryover).toEqual([]);
        expect((await f.repo.get(actor, ids.newReview)).unavailableCarryoverCount).toBe(1);
        expect(JSON.stringify(result)).not.toContain("Hidden title");
        expect(JSON.stringify(result)).not.toContain(hidden.taskId);
        jest.mocked(assertVantageV2Authority).mockResolvedValue({} as never);
        expect((await f.repo.get(actor, ids.newReview)).plan?.includedCarryover).toEqual([hidden]);
    }
);
