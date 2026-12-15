import { assertDisposableAttemptFixture } from "../../../helpers/vantage-postgres";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import {
    createTaskExecutionRepository,
    VANTAGE_TASK_SWEEP_LIMITS,
} from "~/server/vantage/v2/execution-repository";
import { createVantageV2Repository } from "~/server/vantage/v2/repository";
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
jest.mock("@launchstack/store/crypto", () => ({
    decryptSecret: (text: string) => text,
    encryptSecret: (text: string) => ({ ciphertext: text }),
}));

const fixtureUrl = process.env.VANTAGE_ATTEMPT_PG_URL;
import { assertVantageV2Authority } from "~/server/vantage/v2/authority";
import { WeeklyReviewConflict } from "~/server/vantage/weekly-review-types";
(fixtureUrl ? describe : describe.skip)("PostgreSQL Vantage task sweep", () => {
    let sql: ReturnType<typeof postgres>;
    let database: WeeklyReviewDatabase;
    let repository: ReturnType<typeof createTaskExecutionRepository>;
    const schema = "task_sweep_" + randomUUID().replaceAll("-", "");
    const planId = randomUUID();
    const taskId = randomUUID();
    beforeAll(async () => {
        assertDisposableAttemptFixture(fixtureUrl!);
        sql = postgres(fixtureUrl!, { max: 4, idle_timeout: 0 });
        await sql`CREATE SCHEMA ${sql(schema)}`;
        database = {
            async transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T> {
                return (await sql.begin(async tx => {
                    await tx.unsafe('SET LOCAL search_path TO "' + schema + '"');
                    return work(async (text, args = []) => [
                        ...(await tx.unsafe(text, args as never[])),
                    ]);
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
                question_count int DEFAULT 0,question_assignee_id text,
                next_dispatch_at timestamptz NOT NULL DEFAULT now(),
                automatic_dispatches int NOT NULL DEFAULT 0)`);
            await q(
                "CREATE TABLE pdr_ai_v2_collab_agent_persona(id text,company_id bigint,archived boolean,role text)"
            );
            await q(
                "INSERT INTO pdr_ai_v2_collab_agent_persona VALUES('persona',1,false,'analyst')"
            );
            await q(
                "INSERT INTO pdr_ai_v2_vantage_v2_plans VALUES($1::uuid,$2::uuid,1,'owner',1,'hash',1,'hash')",
                [planId, randomUUID()]
            );
        });
        repository = createTaskExecutionRepository(database);
    });
    beforeEach(async () => {
        jest.mocked(assertVantageV2Authority).mockReset();
        jest.mocked(assertVantageV2Authority).mockImplementation(
            async () =>
                ({
                    report: {},
                    evidence: { inputSnapshot: { sources: [] } },
                }) as never
        );
        await sql`DELETE FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks`;
        await sql`INSERT INTO ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            (id,plan_id,status,assignee_type,assignee_id,version,ciphertext,next_dispatch_at)
            VALUES(${taskId},${planId},'queued','persona','persona',1,'{"title":"Compare","description":"Analyze"}',
                   now()-interval '10 minutes')`;
    });
    afterAll(async () => {
        if (sql) {
            await sql`DROP SCHEMA ${sql(schema)} CASCADE`;
            await sql.end();
        }
    });

    test("a lost event reserves a wake with backoff, then the normal claim runs once", async () => {
        const dispatch = jest.fn(async (ids: readonly string[]) => {
            for (const id of ids) expect(await repository.claim(id)).not.toBeNull();
        });
        await expect(
            sweepVantageTasks({
                enabled: () => true,
                exhaust: () => repository.exhaustAutomaticDispatches(),
                due: () => repository.dueAutomaticDispatches(),
                reserve: id => repository.reserveAutomaticDispatch(id),
                dispatch,
            })
        ).resolves.toEqual({ examined: 1, dispatched: 1, undelivered: 0, exhausted: 0 });
        expect(dispatch).toHaveBeenCalledWith([taskId]);
        expect(await repository.claim(taskId)).toBeNull();
        const [row] = await sql`SELECT status,attempt,automatic_dispatches,reason
            FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks WHERE id=${taskId}`;
        expect(row).toEqual({
            status: "running",
            attempt: 1,
            automatic_dispatches: 1,
            reason: null,
        });
    });

    test("the sweep delivers a committed owner answer when its immediate wake is lost", async () => {
        const plan = { id: planId, tasks: [], discarded: [] };
        const task = {
            id: taskId,
            title: "Compare quarters",
            description: "Compare the reports",
            workType: "comparison",
            assigneeType: "persona",
            assigneeId: "persona",
        };
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_plans SET ciphertext=${JSON.stringify(plan)} WHERE id=${planId}`;
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks SET status='waiting_input', ciphertext=${JSON.stringify(task)},
          question_ciphertext='Which quarter, Q1 or Q2?', question_count=1, question_assignee_id='persona',
          automatic_dispatches=5, next_dispatch_at=now()+interval '1 day' WHERE id=${taskId}`;
        const plans = createVantageV2Repository(database);
        expect(await repository.dueAutomaticDispatches()).toEqual([]);
        await plans.answer({ companyId: "1", userId: "owner" }, taskId, {
            expectedVersion: 1,
            answer: "The second one.",
        });
        // No immediate event is sent. The committed due time alone drives recovery
        // (after the first-wake grace, in which the heartbeat may claim it first).
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET next_dispatch_at=now()-(${VANTAGE_TASK_SWEEP_LIMITS.firstWakeGraceMs}::int*interval '1 millisecond')
            WHERE id=${taskId}`;
        const dispatch = jest.fn(async (ids: readonly string[]) => {
            expect(ids).toEqual([taskId]);
            const claim = await repository.claim(taskId);
            expect(claim?.ownerInput).toEqual({
                question: "Which quarter, Q1 or Q2?",
                answer: "The second one.",
            });
            expect(claim?.ownerQuestionUsed).toBe(true);
        });
        const ports = {
            enabled: () => true,
            exhaust: () => repository.exhaustAutomaticDispatches(),
            due: () => repository.dueAutomaticDispatches(),
            reserve: (id: string) => repository.reserveAutomaticDispatch(id),
            dispatch,
        };
        expect(await sweepVantageTasks(ports)).toEqual({
            examined: 1,
            dispatched: 1,
            undelivered: 0,
            exhausted: 0,
        });
        expect(await sweepVantageTasks(ports)).toEqual({
            examined: 0,
            dispatched: 0,
            undelivered: 0,
            exhausted: 0,
        });
        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    test("denied candidates receive cooldown so later authorized tasks can run", async () => {
        const revokedReview = randomUUID();
        const revokedPlan = randomUUID();
        await sql`INSERT INTO ${sql(schema)}.pdr_ai_v2_vantage_v2_plans
            VALUES(${revokedPlan},${revokedReview},1,'owner',1,'revoked',1,'revoked')`;
        const denied = Array.from({ length: VANTAGE_TASK_SWEEP_LIMITS.batch }, () => randomUUID());
        for (const id of denied)
            await sql`INSERT INTO ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
                (id,plan_id,status,assignee_type,assignee_id,version,ciphertext,next_dispatch_at)
                VALUES(${id},${revokedPlan},'queued','persona','persona',1,'{}',now()-interval '1 hour')`;
        jest.mocked(assertVantageV2Authority).mockImplementation(
            async (_query, _actor, reviewId) => {
                if (reviewId === revokedReview)
                    throw new WeeklyReviewConflict("review_access_denied", 403);
                return { report: {}, evidence: { inputSnapshot: { sources: [] } } } as never;
            }
        );
        const dispatch = jest.fn(async (ids: readonly string[]) => {
            for (const id of ids) expect(await repository.claim(id)).not.toBeNull();
        });
        const ports = {
            enabled: () => true,
            exhaust: () => repository.exhaustAutomaticDispatches(),
            due: () => repository.dueAutomaticDispatches(),
            reserve: (id: string) => repository.reserveAutomaticDispatch(id),
            dispatch,
        };
        expect(await sweepVantageTasks(ports)).toEqual({
            examined: 20,
            dispatched: 0,
            undelivered: 0,
            exhausted: 0,
        });
        expect(await repository.dueAutomaticDispatches()).toEqual([taskId]);
        expect(await sweepVantageTasks(ports)).toEqual({
            examined: 1,
            dispatched: 1,
            undelivered: 0,
            exhausted: 0,
        });
        const [uncharged] = await sql`SELECT count(*)::int AS count
            FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            WHERE plan_id=${revokedPlan} AND automatic_dispatches=0 AND claim_token IS NULL
              AND next_dispatch_at>clock_timestamp()`;
        expect(uncharged).toMatchObject({ count: 20 });
    });

    test("denial cooldown cannot change a concurrent live claim", async () => {
        const liveToken = randomUUID();
        jest.mocked(assertVantageV2Authority).mockImplementationOnce(async () => {
            await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
                SET version=version+1,status='running',claim_token=${liveToken},
                    lease_until=now()+interval '3 minutes',
                    next_dispatch_at=now()+interval '3 minutes'
                WHERE id=${taskId}`;
            throw new WeeklyReviewConflict("review_access_denied", 403);
        });
        expect(await repository.reserveAutomaticDispatch(taskId)).toBe(false);
        const [row] = await sql`SELECT status,claim_token,automatic_dispatches,
                next_dispatch_at=lease_until AS deadline_preserved
            FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks WHERE id=${taskId}`;
        expect(row).toEqual({
            status: "running",
            claim_token: liveToken,
            automatic_dispatches: 0,
            deadline_preserved: true,
        });
    });

    test("expired lease recovery replaces the fence and rejects old attempt completion", async () => {
        const old = await repository.claim(taskId);
        expect(old).not.toBeNull();
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET lease_until=now()-interval '1 minute',next_dispatch_at=now()-interval '1 minute'
            WHERE id=${taskId}`;
        expect(await repository.reserveAutomaticDispatch(taskId)).toBe(true);
        const next = await repository.claim(taskId);
        expect(next?.claimToken).not.toBe(old?.claimToken);
        await expect(
            repository.commit(old!, {
                summary: "Stale result",
                claims: [],
                unknowns: [],
                disposition: "ready_for_review",
            })
        ).rejects.toThrow("task_unavailable");
        await repository.fail(old!, "task_execution_failed");
        const [row] = await sql`SELECT status,attempt FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            WHERE id=${taskId}`;
        expect(row).toEqual({ status: "running", attempt: 2 });
    });

    test("concurrent persona wakes and sweep deliveries claim a single live attempt", async () => {
        const identity = { companyId: "1", ownerId: "owner", personaId: "persona" };
        const claims = await Promise.all([
            repository.claim(taskId, identity),
            repository.claim(taskId, identity),
            (async () =>
                (await repository.reserveAutomaticDispatch(taskId))
                    ? repository.claim(taskId)
                    : null)(),
        ]);
        expect(claims.filter(Boolean)).toHaveLength(1);
        const [row] = await sql`SELECT status,attempt FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            WHERE id=${taskId}`;
        expect(row).toEqual({ status: "running", attempt: 1 });
    });

    test("backoff and retry cap withhold work and a live lease is never reset", async () => {
        expect(await repository.reserveAutomaticDispatch(taskId)).toBe(true);
        expect(await repository.reserveAutomaticDispatch(taskId)).toBe(false);
        expect(await repository.dueAutomaticDispatches()).toEqual([]);
        const live = await repository.claim(taskId);
        expect(live).not.toBeNull();
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET next_dispatch_at=now()-interval '1 minute' WHERE id=${taskId}`;
        expect(await repository.reserveAutomaticDispatch(taskId)).toBe(false);
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET status='queued',automatic_dispatches=${VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches}
            WHERE id=${taskId}`;
        expect(await repository.dueAutomaticDispatches()).toEqual([]);
        expect(await repository.reserveAutomaticDispatch(taskId)).toBe(false);
    });
});
