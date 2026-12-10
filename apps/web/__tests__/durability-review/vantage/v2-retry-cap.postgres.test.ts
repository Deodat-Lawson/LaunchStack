/**
 * Review proof (Vantage durability): what happens to a v2 task once the sweep's
 * automatic-dispatch budget (VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches = 5)
 * is spent without a terminal outcome.
 *
 * Runs against a private schema inside the review database only:
 *   LS_VANTAGE_REVIEW_PG_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_vantage_review
 * (falls back to TEST_DATABASE_URL when that points at ls_vantage_review).
 */
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import {
    createTaskExecutionRepository,
    VANTAGE_TASK_SWEEP_LIMITS,
} from "~/server/vantage/v2/execution-repository";
import { createHeartbeatRepository } from "~/server/vantage/v2/heartbeat-repository";
import { sweepVantageTasks } from "~/server/vantage/v2/sweep";
import type { WeeklyReviewDatabase, WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

jest.mock("~/server/vantage/weekly-review-service", () => ({ weeklyReviewDatabase: {} }));
jest.mock("~/server/vantage/v2/authority", () => ({
    assertVantageV2Authority: jest.fn(async () => ({
        report: {},
        evidence: { inputSnapshot: { sources: [] } },
    })),
}));
jest.mock("~/server/vantage/v2/enabled", () => ({ vantageV2Enabled: () => true }));
jest.mock("~/server/vantage/v2/settings", () => ({
    loadSettings: async () => ({ personaIds: ["persona"] }),
    eligiblePersonas: async () => [{ id: "persona" }],
}));
jest.mock("~/lib/require-workspace-context", () => ({
    resolveMemberContext: jest.fn(async () => ({ can: () => true })),
}));
jest.mock("~/server/beta-apps", () => ({ betaAppsOn: jest.fn(async () => true) }));
jest.mock("@launchstack/store/crypto", () => ({
    decryptSecret: (text: string) => text,
    encryptSecret: (text: string) => ({ ciphertext: text }),
}));

const reviewUrl = [process.env.LS_VANTAGE_REVIEW_PG_URL, process.env.TEST_DATABASE_URL].find(
    value => !!value && new URL(value).pathname === "/ls_vantage_review"
);

(reviewUrl ? describe : describe.skip)("Vantage v2 task retry cap (review proof)", () => {
    let sql: ReturnType<typeof postgres>;
    let database: WeeklyReviewDatabase;
    let tasks: ReturnType<typeof createTaskExecutionRepository>;
    const schema = "zz_review_cap_" + randomUUID().replaceAll("-", "");
    const planId = randomUUID();
    const reviewId = randomUUID();
    const taskId = randomUUID();
    const identity = { companyId: "1", ownerId: "owner", personaId: "persona" };

    const row = async () =>
        (
            await sql`SELECT status,reason,automatic_dispatches,attempt,
                    lease_until<=clock_timestamp() AS lease_expired
                FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks WHERE id=${taskId}`
        )[0];
    /** Fast-forward the backoff instead of sleeping through 1+2+4+8 minutes. */
    const skipBackoff = () =>
        sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET next_dispatch_at=clock_timestamp()-interval '1 second' WHERE id=${taskId}`;
    const expireLease = () =>
        sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET lease_until=clock_timestamp()-interval '1 second',
                next_dispatch_at=clock_timestamp()-interval '1 second'
            WHERE id=${taskId}`;

    beforeAll(async () => {
        sql = postgres(reviewUrl!, { max: 4, idle_timeout: 0, onnotice: () => {} });
        await sql`CREATE SCHEMA ${sql(schema)}`;
        database = {
            async transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T> {
                return (await sql.begin(async tx => {
                    await tx.unsafe('SET LOCAL search_path TO "' + schema + '"');
                    const query = (async (text: string, args: unknown[] = []) => [
                        ...(await tx.unsafe(text, args as never[])),
                    ]) as WeeklyReviewQuery;
                    // The heartbeat repository refuses to verify without an executor.
                    (query as { executor?: unknown }).executor = {};
                    return work(query);
                })) as T;
            },
        };
        await database.transaction(async q => {
            await q(`CREATE TABLE pdr_ai_v2_vantage_v2_plans(
                id uuid PRIMARY KEY, review_id uuid, company_id bigint, owner_id text,
                version int,hash text,approved_version int,approved_hash text,ciphertext text)`);
            await q(`CREATE TABLE pdr_ai_v2_vantage_v2_tasks(
                id uuid PRIMARY KEY,plan_id uuid,origin_review_id uuid,status text,
                assignee_type text,assignee_id text,version int,reason text,
                attempt int DEFAULT 0,attempt_id uuid,claim_token uuid,lease_until timestamptz,
                ciphertext text,result_ciphertext text,question_ciphertext text,answer_ciphertext text,
                question_count int DEFAULT 0,question_assignee_id text,outcome_at timestamptz,
                next_dispatch_at timestamptz NOT NULL DEFAULT now(),
                automatic_dispatches int NOT NULL DEFAULT 0)`);
            await q(
                `CREATE TABLE pdr_ai_v2_vantage_weekly_review_runs(id uuid PRIMARY KEY, week_start date)`
            );
            await q(`CREATE TABLE pdr_ai_v2_vantage_v2_heartbeats(company_id bigint, owner_id text,
                persona_id text, last_heartbeat timestamptz, PRIMARY KEY(company_id,owner_id,persona_id))`);
            await q(
                "CREATE TABLE pdr_ai_v2_collab_agent_persona(id text,company_id bigint,archived boolean,role text)"
            );
            await q(
                "INSERT INTO pdr_ai_v2_collab_agent_persona VALUES('persona',1,false,'analyst')"
            );
            await q(
                "INSERT INTO pdr_ai_v2_vantage_weekly_review_runs VALUES($1::uuid,'2026-11-30')",
                [reviewId]
            );
            await q(
                "INSERT INTO pdr_ai_v2_vantage_v2_plans VALUES($1::uuid,$2::uuid,1,'owner',1,'hash',1,'hash')",
                [planId, reviewId]
            );
        });
        tasks = createTaskExecutionRepository(database);
    });
    beforeEach(async () => {
        await sql`DELETE FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks`;
        // Fresh approval: queued, reason NULL, due now, budget 0 (repository.ts:669).
        await sql`INSERT INTO ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            (id,plan_id,status,assignee_type,assignee_id,version,ciphertext)
            VALUES(${taskId},${planId},'queued','persona','persona',1,
                   '{"title":"Compare","description":"Analyze","priority":"high"}')`;
    });
    afterAll(async () => {
        if (sql) {
            await sql`DROP SCHEMA ${sql(schema)} CASCADE`;
            await sql.end();
        }
    });

    test("five lost wakes park the task as 'queued / retrying automatically' with no further automatic wake", async () => {
        const lost = jest.fn(async () => {
            /* inngest.send accepted nothing / the run was dropped: no claim happens */
        });
        const ports = {
            enabled: () => true,
            due: () => tasks.dueAutomaticDispatches(),
            reserve: (id: string) => tasks.reserveAutomaticDispatch(id),
            dispatch: lost,
        };
        for (let cycle = 1; cycle <= VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches; cycle++) {
            expect(await sweepVantageTasks(ports)).toEqual({ examined: 1, dispatched: 1 });
            await skipBackoff();
        }
        // Budget spent: the sweep no longer sees it, ever.
        expect(await sweepVantageTasks(ports)).toEqual({ examined: 0, dispatched: 0 });
        expect(await row()).toMatchObject({
            status: "queued",
            reason: "task_retrying_automatically", // UI text: "Retrying automatically"
            automatic_dispatches: 5,
            attempt: 0,
        });
        // The heartbeat scheduler only considers reason IS NULL, so it never wakes it either.
        const heartbeat = createHeartbeatRepository(database);
        expect(await heartbeat.readyAgents()).toEqual([]);
        expect(await heartbeat.readyTaskIds(identity)).toEqual([]);
        // And the agent status view shows it nowhere (not current, not queue, not outcomes).
        const status = await heartbeat.status(identity);
        expect(status.currentTasks).toEqual([]);
        expect(status.queue).toEqual([]);
        expect(status.recentOutcomes).toEqual([]);
    });

    test("five crashed attempts leave the task 'running' with an expired lease forever", async () => {
        // The approval wake claims it once (no automatic budget used), then the process dies.
        expect(await tasks.claim(taskId)).not.toBeNull();
        await expireLease();
        const crashAfterClaim = jest.fn(async (ids: readonly string[]) => {
            for (const id of ids) expect(await tasks.claim(id)).not.toBeNull();
            // ...worker is OOM-killed / redeployed before commit() or fail().
        });
        const ports = {
            enabled: () => true,
            due: () => tasks.dueAutomaticDispatches(),
            reserve: (id: string) => tasks.reserveAutomaticDispatch(id),
            dispatch: crashAfterClaim,
        };
        for (let cycle = 1; cycle <= VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches; cycle++) {
            expect(await sweepVantageTasks(ports)).toEqual({ examined: 1, dispatched: 1 });
            await expireLease();
        }
        expect(await tasks.dueAutomaticDispatches()).toEqual([]);
        expect(await row()).toMatchObject({
            status: "running",
            reason: null,
            automatic_dispatches: 5,
            attempt: 6,
            lease_expired: true,
        });
        const heartbeat = createHeartbeatRepository(database);
        const status = await heartbeat.status(identity);
        // Not live, not ready, and 'running' is excluded from recent outcomes.
        expect(status.currentTasks).toEqual([]);
        expect(status.queue).toEqual([]);
        expect(status.recentOutcomes).toEqual([]);
        // Nothing in the system ever moves it to 'failed': a later sweep is still a no-op.
        expect(await sweepVantageTasks(ports)).toEqual({ examined: 0, dispatched: 0 });
    });

    test("one throwing dispatch aborts the rest of the sweep batch after its reservation committed", async () => {
        const second = randomUUID();
        await sql`INSERT INTO ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            (id,plan_id,status,assignee_type,assignee_id,version,ciphertext,next_dispatch_at)
            VALUES(${second},${planId},'queued','persona','persona',1,
                   '{"title":"B","description":"B","priority":"low"}',now()+interval '1 millisecond')`;
        await sql`SELECT pg_sleep(0.01)`;
        const dispatch = jest.fn(async () => {
            throw new Error("inngest.send: 502 Bad Gateway");
        });
        await expect(
            sweepVantageTasks({
                enabled: () => true,
                due: () => tasks.dueAutomaticDispatches(),
                reserve: id => tasks.reserveAutomaticDispatch(id),
                dispatch,
            })
        ).rejects.toThrow("502");
        const rows = await sql`SELECT id,automatic_dispatches,reason
            FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks ORDER BY next_dispatch_at`;
        // First task: budget burned and marked retrying, though nothing was sent.
        expect(rows.find(r => r.id === taskId)).toMatchObject({
            automatic_dispatches: 1,
            reason: "task_retrying_automatically",
        });
        // Second task was never reached in this cycle.
        expect(rows.find(r => r.id === second)).toMatchObject({
            automatic_dispatches: 0,
            reason: null,
        });
        expect(dispatch).toHaveBeenCalledTimes(1);
    });
});
