import { assertDisposableAttemptFixture } from "../../../helpers/vantage-postgres";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { assertVantageV2Authority } from "~/server/vantage/v2/authority";
import { createTaskExecutionRepository } from "~/server/vantage/v2/execution-repository";
import { runVantageHeartbeat } from "~/server/vantage/v2/heartbeat";
import { createHeartbeatRepository } from "~/server/vantage/v2/heartbeat-repository";
import { runVantageTask } from "~/server/vantage/v2/worker";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";
import {
    WeeklyReviewConflict,
    type WeeklyReviewDatabase,
    type WeeklyReviewQuery,
} from "~/server/vantage/weekly-review-types";

jest.mock("~/server/vantage/weekly-review-service", () => ({ weeklyReviewDatabase: {} }));
jest.mock("~/server/vantage/v2/authority", () => ({ assertVantageV2Authority: jest.fn() }));
jest.mock("~/server/vantage/v2/enabled", () => ({ vantageV2Enabled: () => true }));
jest.mock("~/lib/require-workspace-context", () => ({
    resolveMemberContext: async () => ({ can: () => true }),
}));
jest.mock("~/server/beta-apps", () => ({ betaAppsOn: async () => true }));
jest.mock("~/server/vantage/v2/settings", () => ({
    loadSettings: async () => ({ personaIds: ["persona"] }),
    eligiblePersonas: async () => [{ id: "persona" }],
}));
jest.mock("@launchstack/store/crypto", () => ({ decryptSecret: (text: string) => text }));
jest.mock("~/server/inngest/client", () => ({ inngest: { createFunction: jest.fn() } }));
jest.mock("~/server/workspace-models/scope", () => ({ withWorkspaceChatModels: jest.fn() }));
jest.mock("~/server/vantage/v2/task-model", () => ({}));
jest.mock("~/server/vantage/v2/model-journal", () => ({}));
jest.mock("~/server/vantage/v2/execution-repository", () => {
    const actual = jest.requireActual("~/server/vantage/v2/execution-repository");
    return {
        ...actual,
        createTaskExecutionRepository: jest.fn(actual.createTaskExecutionRepository),
    };
});

const fixtureUrl = process.env.VANTAGE_ATTEMPT_PG_URL;
(fixtureUrl ? describe : describe.skip)("PostgreSQL refused claim", () => {
    let sql: ReturnType<typeof postgres>;

    beforeAll(async () => {
        assertDisposableAttemptFixture(fixtureUrl!);
        // Every transaction uses this session's temporary tables, including the intervening edit.
        sql = postgres(fixtureUrl!, { max: 1 });
        await sql`SET search_path TO pg_temp`;
        await sql`CREATE TEMP TABLE pdr_ai_v2_vantage_v2_plans (
            id uuid PRIMARY KEY, review_id uuid, company_id bigint, owner_id text,
            version int, hash text, approved_version int, approved_hash text)`;
        await sql`CREATE TEMP TABLE pdr_ai_v2_vantage_v2_tasks (
            id uuid PRIMARY KEY, plan_id uuid, status text, assignee_type text, version int,
            origin_review_id uuid, assignee_id text, ciphertext text,
            next_dispatch_at timestamptz NOT NULL DEFAULT now(),
            reason text, attempt int DEFAULT 0, attempt_id uuid, claim_token uuid, lease_until timestamptz)`;
        await sql`CREATE TEMP TABLE pdr_ai_v2_vantage_weekly_review_runs (id uuid PRIMARY KEY, week_start date)`;
        const migration = readFileSync(
            join(
                process.cwd(),
                "drizzle",
                "20261206000019_vantage_task_outcomes_and_claim_refusals.sql"
            ),
            "utf8"
        );
        for (const statement of migration.split("--> statement-breakpoint")) {
            await sql.unsafe(
                statement
                    .replace('"public".', "pg_temp.")
                    .replaceAll(
                        "vantage_v2_stamp_task_outcome()",
                        "pg_temp.vantage_v2_stamp_task_outcome()"
                    )
            );
        }
    });

    afterAll(async () => {
        if (sql) await sql.end();
    });

    function fixtureDatabase(): WeeklyReviewDatabase {
        return {
            async transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T> {
                return (await sql.begin(tx => {
                    const query: WeeklyReviewQuery = async (text, args = []) => [
                        ...(await tx.unsafe(text, args as never[])),
                    ];
                    return work(Object.assign(query, { executor: {} }));
                })) as T;
            },
        };
    }

    test("blocked, waiting and delayed tasks cannot wake the agent on successive schedule ticks", async () => {
        const repo = createHeartbeatRepository(fixtureDatabase());
        const plan = randomUUID();
        const review = randomUUID();
        await sql`INSERT INTO pdr_ai_v2_vantage_weekly_review_runs VALUES (${review},current_date)`;
        await sql`INSERT INTO pdr_ai_v2_vantage_v2_plans VALUES
            (${plan}, ${review}, 1, 'owner', 1, 'hash', 1, 'hash')`;
        for (const [status, reason, delay] of [
            ["blocked", null, 0],
            ["waiting_input", null, 0],
            ["queued", "task_retrying_automatically", 0],
            ["queued", null, 600],
        ] as const) {
            await sql`INSERT INTO pdr_ai_v2_vantage_v2_tasks
                (id,plan_id,status,assignee_type,assignee_id,version,reason,next_dispatch_at,ciphertext)
                VALUES (${randomUUID()},${plan},${status},'persona','persona',1,${reason},
                    now()+${delay}::int * interval '1 second','{"title":"Check","priority":"high"}')`;
        }
        expect(await repo.readyAgents()).toEqual([]);
        expect(await repo.readyAgents()).toEqual([]);
        expect(assertVantageV2Authority).not.toHaveBeenCalled();
        await sql`UPDATE pdr_ai_v2_vantage_v2_tasks SET next_dispatch_at=now() WHERE plan_id=${plan} AND status='queued' AND reason IS NULL`;
        expect(await repo.readyAgents()).toEqual([
            { companyId: "1", ownerId: "owner", personaId: "persona" },
        ]);
        expect(assertVantageV2Authority).toHaveBeenCalledWith(
            expect.any(Function),
            { companyId: "1", userId: "owner" },
            review,
            "decision"
        );
    });

    test("outcome time tracks the transition, survives edits and clears for a new queue cycle", async () => {
        const task = randomUUID();
        await sql`INSERT INTO pdr_ai_v2_vantage_v2_tasks(id,status) VALUES (${task},'queued')`;
        const stamp = async () =>
            (
                await sql`SELECT outcome_at::text AS stamp
            FROM pdr_ai_v2_vantage_v2_tasks WHERE id=${task}`
            )[0]!.stamp;
        expect(await stamp()).toBeNull();
        for (const status of [
            "waiting_input",
            "failed",
            "blocked",
            "submitted",
            "completed",
            "cancelled",
        ]) {
            const old = await stamp();
            await sql`UPDATE pdr_ai_v2_vantage_v2_tasks SET status=${status} WHERE id=${task}`;
            const next = await stamp();
            expect(next).toEqual(expect.any(String));
            expect(next).not.toBe(old);
            await sql`UPDATE pdr_ai_v2_vantage_v2_tasks SET status=${status}, version=2 WHERE id=${task}`;
            expect(await stamp()).toEqual(next);
        }
        await sql`UPDATE pdr_ai_v2_vantage_v2_tasks SET status='queued' WHERE id=${task}`;
        expect(await stamp()).toBeNull();
    });

    test("authority loss after listing eight queued tasks records exactly three refusal receipts", async () => {
        const plan = randomUUID();
        const ids = Array.from({ length: 8 }, () => randomUUID());
        await sql`INSERT INTO pdr_ai_v2_vantage_v2_plans VALUES
            (${plan}, ${randomUUID()}, 1, 'owner', 1, 'hash', 1, 'hash')`;
        for (const id of ids)
            await sql`INSERT INTO pdr_ai_v2_vantage_v2_tasks (id,plan_id,status,assignee_type,version)
                VALUES (${id},${plan},'queued','persona',1)`;
        const repo = createTaskExecutionRepository(fixtureDatabase());
        const check = jest.mocked(assertVantageV2Authority);
        for (let i = 0; i < 3; i++) {
            jest.mocked(createTaskExecutionRepository).mockReturnValueOnce(repo);
            check.mockRejectedValueOnce(new WeeklyReviewConflict("source_access_denied", 403));
        }
        const result = await runVantageHeartbeat({
            begin: async () => true,
            ready: async () => ids,
            execute: async id => {
                const result = await runVantageTask(id);
                expect(result).toEqual({ status: "refused", reason: "source_access_denied" });
                return result;
            },
        });
        expect(result.processed).toBe(3);
        expect(withWorkspaceChatModels).not.toHaveBeenCalled();
        const receipts =
            await sql`SELECT task_id,reason FROM pdr_ai_v2_vantage_v2_task_claim_refusals
            WHERE task_id IN ${sql(ids)} ORDER BY refused_at`;
        expect([...receipts]).toEqual(
            ids.slice(0, 3).map(task_id => ({ task_id, reason: "source_access_denied" }))
        );
        const queued =
            await sql`SELECT id FROM pdr_ai_v2_vantage_v2_tasks WHERE plan_id=${plan} AND status='queued'`;
        expect(queued).toHaveLength(5);
    });

    test.each([
        {
            change: "edit and reapprove",
            taskVersion: 5,
            planVersion: 2,
            approved: true,
            status: "queued",
        },
        {
            change: "replace approval without changing this task",
            taskVersion: 3,
            planVersion: 2,
            approved: true,
            status: "queued",
        },
        {
            change: "requeue only",
            taskVersion: 4,
            planVersion: 1,
            approved: true,
            status: "queued",
        },
        {
            change: "withdraw approval only",
            taskVersion: 3,
            planVersion: 1,
            approved: false,
            status: "queued",
        },
        { change: "unchanged", taskVersion: 3, planVersion: 1, approved: true, status: "blocked" },
    ])(
        "refusal after $change leaves the task $status",
        async ({ taskVersion, planVersion, approved, status }) => {
            const planId = randomUUID();
            const taskId = randomUUID();
            await sql`INSERT INTO pdr_ai_v2_vantage_v2_plans VALUES
            (${planId}, ${randomUUID()}, 1, 'owner', 1, 'hash-1', 1, 'hash-1')`;
            await sql`INSERT INTO pdr_ai_v2_vantage_v2_tasks (id,plan_id,status,assignee_type,version)
            VALUES (${taskId}, ${planId}, 'queued', 'persona', 3)`;

            const denial = new WeeklyReviewConflict("review_access_denied", 403);
            jest.mocked(assertVantageV2Authority).mockRejectedValueOnce(denial);
            const db: WeeklyReviewDatabase = {
                async transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T> {
                    try {
                        return (await sql.begin(tx =>
                            work(async (text, args = []) => [
                                ...(await tx.unsafe(text, args as never[])),
                            ])
                        )) as T;
                    } catch (error) {
                        if (error !== denial) throw error;
                        // The first attempt has rolled back. Commit the owner's state before the refusal writes.
                        const hash = "hash-" + planVersion;
                        await sql.begin(async tx => {
                            await tx`UPDATE pdr_ai_v2_vantage_v2_plans SET version=${planVersion},
                            hash=${hash}, approved_version=${approved ? planVersion : null},
                            approved_hash=${approved ? hash : null} WHERE id=${planId}`;
                            await tx`UPDATE pdr_ai_v2_vantage_v2_tasks SET version=${taskVersion} WHERE id=${taskId}`;
                        });
                        throw error;
                    }
                },
            };
            const attempt = createTaskExecutionRepository(db).claim(taskId);
            if (status === "blocked")
                await expect(attempt).rejects.toMatchObject({ reason: "review_access_denied" });
            else await expect(attempt).resolves.toBeNull();
            const [task] =
                await sql`SELECT status,attempt,version FROM pdr_ai_v2_vantage_v2_tasks WHERE id=${taskId}`;
            const attempted = status === "blocked" ? 1 : 0;
            expect(task).toEqual({ status, attempt: attempted, version: taskVersion + attempted });
            const receipts = await sql`SELECT r.reason,t.attempt_id=r.attempt_id AS matches
                FROM pdr_ai_v2_vantage_v2_task_claim_refusals r
                JOIN pdr_ai_v2_vantage_v2_tasks t ON r.task_id=t.id WHERE t.id=${taskId}`;
            expect([...receipts]).toEqual(
                attempted ? [{ reason: "review_access_denied", matches: true }] : []
            );
        }
    );
});
