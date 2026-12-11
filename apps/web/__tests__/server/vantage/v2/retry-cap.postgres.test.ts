/**
 * Regression tests for the Vantage v2 automatic-dispatch budget
 * (VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches = 5). From the December 2026
 * durability review, finding V3 (spent budget left tasks non-terminal forever,
 * one failed send aborted the sweep batch) and X3 (transient provider failures
 * ended the task without using the budget). The review's proofs asserted the old
 * behaviour; these assert the fix.
 */
import { assertDisposableAttemptFixture } from "../../../helpers/vantage-postgres";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import {
    createTaskExecutionRepository,
    VANTAGE_TASK_RETRY_EXHAUSTED,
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

const fixtureUrl = process.env.VANTAGE_ATTEMPT_PG_URL;

(fixtureUrl ? describe : describe.skip)("PostgreSQL Vantage v2 task retry cap", () => {
    let sql: ReturnType<typeof postgres>;
    let database: WeeklyReviewDatabase;
    let tasks: ReturnType<typeof createTaskExecutionRepository>;
    const schema = "task_retry_cap_" + randomUUID().replaceAll("-", "");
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
        assertDisposableAttemptFixture(fixtureUrl!);
        sql = postgres(fixtureUrl!, { max: 4, idle_timeout: 0, onnotice: () => {} });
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
        // Approved long enough ago that its own wake is presumed lost: queued,
        // reason NULL, budget 0, past the first-wake grace.
        await sql`INSERT INTO ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            (id,plan_id,status,assignee_type,assignee_id,version,ciphertext,next_dispatch_at)
            VALUES(${taskId},${planId},'queued','persona','persona',1,
                   '{"title":"Compare","description":"Analyze","priority":"high"}',
                   now()-interval '10 minutes')`;
    });
    afterAll(async () => {
        if (sql) {
            await sql`DROP SCHEMA ${sql(schema)} CASCADE`;
            await sql.end();
        }
    });

    const ports = (dispatch: (ids: readonly string[]) => Promise<void>) => ({
        enabled: () => true,
        exhaust: () => tasks.exhaustAutomaticDispatches(),
        due: () => tasks.dueAutomaticDispatches(),
        reserve: (id: string) => tasks.reserveAutomaticDispatch(id),
        dispatch,
    });
    const swept = (examined: number, dispatched: number, extra = {}) => ({
        examined,
        dispatched,
        undelivered: 0,
        exhausted: 0,
        ...extra,
    });
    const failedOutcome = { id: taskId, title: "Compare", status: "failed" };

    test("five lost wakes end the task as failed / task_retry_exhausted", async () => {
        const lost = ports(async () => {
            /* inngest.send accepted nothing / the run was dropped: no claim happens */
        });
        for (let cycle = 1; cycle <= VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches; cycle++) {
            expect(await sweepVantageTasks(lost)).toEqual(swept(1, 1));
            await skipBackoff();
        }
        // Budget spent and the last wake never claimed: the next sweep ends it.
        expect(await sweepVantageTasks(lost)).toEqual(swept(0, 0, { exhausted: 1 }));
        expect(await row()).toMatchObject({
            status: "failed",
            reason: VANTAGE_TASK_RETRY_EXHAUSTED,
            automatic_dispatches: 5,
            attempt: 0,
        });
        expect(await sweepVantageTasks(lost)).toEqual(swept(0, 0));
        const heartbeat = createHeartbeatRepository(database);
        expect(await heartbeat.readyTaskIds(identity)).toEqual([]);
        // The owner sees a final outcome they can act on.
        expect((await heartbeat.status(identity)).recentOutcomes).toEqual([failedOutcome]);
    });

    test("the last reserved wake is not failed before its backoff has passed", async () => {
        const lost = ports(async () => undefined);
        for (let cycle = 1; cycle <= VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches; cycle++) {
            expect(await sweepVantageTasks(lost)).toEqual(swept(1, 1));
            if (cycle < VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches) await skipBackoff();
        }
        // The fifth wake may still be in flight.
        expect(await tasks.exhaustAutomaticDispatches()).toEqual([]);
        expect(await row()).toMatchObject({ status: "queued", automatic_dispatches: 5 });
        // ...and when it lands, the claim still works.
        expect(await tasks.claim(taskId)).not.toBeNull();
    });

    test("five crashed attempts end the task as failed and fence out the last claim", async () => {
        // The approval wake claims it once (no automatic budget used), then the process dies.
        expect(await tasks.claim(taskId)).not.toBeNull();
        await expireLease();
        let last: Awaited<ReturnType<typeof tasks.claim>> = null;
        const crashAfterClaim = ports(async (ids: readonly string[]) => {
            for (const id of ids) expect((last = await tasks.claim(id))).not.toBeNull();
            // ...worker is OOM-killed / redeployed before commit() or fail().
        });
        for (let cycle = 1; cycle <= VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches; cycle++) {
            expect(await sweepVantageTasks(crashAfterClaim)).toEqual(swept(1, 1));
            await expireLease();
        }
        expect(await sweepVantageTasks(crashAfterClaim)).toEqual(swept(0, 0, { exhausted: 1 }));
        expect(await row()).toMatchObject({
            status: "failed",
            reason: VANTAGE_TASK_RETRY_EXHAUSTED,
            automatic_dispatches: 5,
            attempt: 6,
        });
        // A zombie worker from the last attempt cannot overwrite the final state.
        await expect(
            tasks.commit(last!, {
                summary: "Late",
                claims: [],
                unknowns: [],
                disposition: "ready_for_review",
            })
        ).rejects.toThrow("task_unavailable");
        const status = await createHeartbeatRepository(database).status(identity);
        expect(status.currentTasks).toEqual([]);
        expect(status.recentOutcomes).toEqual([failedOutcome]);
    });

    test("a live attempt at the cap is left alone", async () => {
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET automatic_dispatches=5 WHERE id=${taskId}`;
        expect(await tasks.claim(taskId)).not.toBeNull();
        expect(await tasks.exhaustAutomaticDispatches()).toEqual([]);
        expect(await row()).toMatchObject({ status: "running", reason: null });
    });

    test("throwing dispatches do not abort the rest of the sweep batch", async () => {
        const second = randomUUID();
        await sql`INSERT INTO ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            (id,plan_id,status,assignee_type,assignee_id,version,ciphertext,next_dispatch_at)
            VALUES(${second},${planId},'queued','persona','persona',1,
                   '{"title":"B","description":"B","priority":"low"}',now()-interval '9 minutes')`;
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const dispatch = jest.fn(async () => {
            throw new Error("inngest.send: 502 Bad Gateway");
        });
        expect(await sweepVantageTasks(ports(dispatch))).toEqual(swept(2, 0, { undelivered: 2 }));
        warn.mockRestore();
        expect(dispatch).toHaveBeenCalledTimes(2);
        // Both reservations stand, so both come due again after their backoff.
        const rows = await sql`SELECT id,automatic_dispatches,reason
            FROM ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks`;
        for (const id of [taskId, second])
            expect(rows.find(r => r.id === id)).toMatchObject({
                automatic_dispatches: 1,
                reason: "task_retrying_automatically",
            });
    });

    test("a fresh task's own wake gets a grace period before the sweep spends budget", async () => {
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET next_dispatch_at=clock_timestamp() WHERE id=${taskId}`;
        expect(await tasks.dueAutomaticDispatches()).toEqual([]);
        expect(await tasks.reserveAutomaticDispatch(taskId)).toBe(false);
        // The heartbeat can still pick it up right away.
        expect(await createHeartbeatRepository(database).readyTaskIds(identity)).toEqual([taskId]);
        // Retries (budget already in use) get no grace.
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET automatic_dispatches=1,reason='task_retrying_automatically' WHERE id=${taskId}`;
        expect(await tasks.dueAutomaticDispatches()).toEqual([taskId]);
        await sql`UPDATE ${sql(schema)}.pdr_ai_v2_vantage_v2_tasks
            SET automatic_dispatches=0,reason=NULL,
                next_dispatch_at=clock_timestamp()-(${VANTAGE_TASK_SWEEP_LIMITS.firstWakeGraceMs}::int*interval '1 millisecond')
            WHERE id=${taskId}`;
        expect(await tasks.dueAutomaticDispatches()).toEqual([taskId]);
    });

    test("provider failures re-queue the task within its five automatic dispatches", async () => {
        const heartbeat = createHeartbeatRepository(database);
        // The approval wake's attempt plus one per automatic dispatch.
        let claims = 0;
        const providerDown = async (id: string) => {
            const claim = await tasks.claim(id);
            expect(claim).not.toBeNull();
            claims++;
            await tasks.fail(claim!, "task_provider_unavailable");
        };
        await providerDown(taskId);
        for (let cycle = 1; cycle <= VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches; cycle++) {
            expect(await row()).toMatchObject({
                status: "queued",
                reason: "task_provider_unavailable",
                automatic_dispatches: cycle - 1,
            });
            // Only the budgeted sweep brings it back, not the heartbeat.
            expect(await heartbeat.readyTaskIds(identity)).toEqual([]);
            expect(await tasks.dueAutomaticDispatches()).toEqual([]);
            await skipBackoff();
            expect(
                await sweepVantageTasks(
                    ports(async ids => {
                        for (const id of ids) await providerDown(id);
                    })
                )
            ).toEqual(swept(1, 1));
        }
        expect(claims).toBe(1 + VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches);
        expect(await row()).toMatchObject({
            status: "failed",
            reason: "task_provider_unavailable",
            automatic_dispatches: 5,
            attempt: 6,
        });
        await skipBackoff();
        expect(await tasks.dueAutomaticDispatches()).toEqual([]);
        expect(await tasks.exhaustAutomaticDispatches()).toEqual([]);
    });

    test("a provider recovery inside the budget submits normally", async () => {
        const first = await tasks.claim(taskId);
        await tasks.fail(first!, "task_provider_unavailable");
        await skipBackoff();
        let submitted = false;
        expect(
            await sweepVantageTasks(
                ports(async ids => {
                    const claim = await tasks.claim(ids[0]!);
                    await tasks.commit(claim!, {
                        summary: "Done",
                        claims: [],
                        unknowns: [],
                        disposition: "ready_for_review",
                    });
                    submitted = true;
                })
            )
        ).toEqual(swept(1, 1));
        expect(submitted).toBe(true);
        expect(await row()).toMatchObject({ status: "submitted", automatic_dispatches: 1 });
    });
});
