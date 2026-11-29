/**
 * The service's passes as a host drives them: what a pass does with jobs it
 * cannot process, creating runs without sending them, and the least grace a
 * slot gets.
 *
 * These tests set their clock in 2001, long before any other suite's jobs
 * are due, because they count what a pass looks at.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { builtinWorkflows } from "../src/builtin";
import type { SchedulerConfigOverrides } from "../src/config";
import { createScheduler, type Scheduler } from "../src/service";
import { recordingPublisher } from "../src/testing";
import { createWorkflowRegistry } from "../src/workflow";

import {
    TEST_DATABASE_URL,
    createCompany,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

describe.skipIf(!TEST_DATABASE_URL)("scheduler service passes (integration)", () => {
    let ctx: TestContext;
    let healthy: bigint;

    beforeAll(async () => {
        ctx = await openTestContext("service", { now: "2001-05-01T12:00:00.000Z" });
        await ctx.handle.client`
            DELETE FROM pdr_ai_v2_company WHERE name = ${"scheduler-test-service-healthy"}`;
        healthy = await createCompany(ctx.handle, "service-healthy");
    });
    afterAll(async () => {
        await ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE id = ${healthy.toString()}`;
        await ctx?.close();
    });

    function service(config: SchedulerConfigOverrides = {}) {
        const publisher = recordingPublisher();
        const scheduler = createScheduler({
            db: ctx.handle.db,
            clock: ctx.clock,
            registry: createWorkflowRegistry([...builtinWorkflows]),
            publisher,
            config,
        });
        return { scheduler, publisher };
    }

    const oneTime = (scheduler: Scheduler, companyId: bigint, name: string, at: string) =>
        scheduler.jobs.create({
            companyId,
            subapp: "scheduler",
            workflow: "smoke",
            name,
            schedule: { kind: "once", at: new Date(at) },
            input: { children: 0 },
        });

    /** Make every dispatch insert of this suite's own company fail, as a broken write path would. */
    async function withFailingWrites<T>(body: () => Promise<T>): Promise<T> {
        const trigger = `scheduler_test_service_fail_${ctx.companyId}`;
        await ctx.handle.client.unsafe(`
            CREATE OR REPLACE FUNCTION ${trigger}() RETURNS trigger AS $$
            BEGIN
                IF NEW.company_id = ${ctx.companyId} THEN
                    RAISE EXCEPTION 'forced failure: this workspace''s writes are failing';
                END IF;
                RETURN NEW;
            END $$ LANGUAGE plpgsql;
            CREATE TRIGGER ${trigger} BEFORE INSERT ON pdr_ai_v2_scheduler_dispatches
                FOR EACH ROW EXECUTE FUNCTION ${trigger}();
        `);
        try {
            return await body();
        } finally {
            await ctx.handle.client.unsafe(`
                DROP TRIGGER IF EXISTS ${trigger} ON pdr_ai_v2_scheduler_dispatches;
                DROP FUNCTION IF EXISTS ${trigger}();
            `);
        }
    }

    it("backs off from jobs it cannot process, and gets to the jobs behind them", async () => {
        ctx.clock.set("2001-05-01T12:00:00.000Z");
        // A batch is three jobs. The three oldest due jobs cannot be processed.
        const { scheduler } = service({ tickBatchSize: 3 });
        const broken = await Promise.all(
            ["a", "b", "c"].map(name =>
                oneTime(scheduler, ctx.companyId, `broken ${name}`, "2001-05-01T12:00:01.000Z")
            )
        );
        const behind = await Promise.all(
            ["d", "e"].map(name =>
                oneTime(scheduler, healthy, `behind ${name}`, "2001-05-01T12:00:02.000Z")
            )
        );
        const brokenIds = broken.map(job => job.id).sort((one, other) => one - other);

        await withFailingWrites(async () => {
            ctx.clock.set("2001-05-01T12:00:10.000Z");
            const first = await scheduler.tick({ drain: false });
            // A full batch, and none of it could be dealt with.
            expect(first).toMatchObject({ due: 3, advanced: 0, runsCreated: 0 });
            expect([...first.failedJobIds].sort((one, other) => one - other)).toEqual(brokenIds);

            // One second on: the three sit out their wait, so the pass reaches
            // the two jobs that were stuck behind them.
            ctx.clock.advance(1000);
            const second = await scheduler.tick({ drain: false });
            expect(second).toMatchObject({ due: 2, advanced: 2, runsCreated: 2, failedJobIds: [] });
            for (const job of behind) expect(await runsOfJob(ctx, job.id)).toHaveLength(1);

            // Five seconds after they failed they are tried again, and fail again.
            ctx.clock.advance(4500);
            const third = await scheduler.tick({ drain: false });
            expect(third).toMatchObject({ due: 3, advanced: 0 });
            expect(third.failedJobIds).toHaveLength(3);

            // The second wait is twice the first: not at 5 s, not at 9 s…
            ctx.clock.advance(5000);
            expect(await scheduler.tick({ drain: false })).toMatchObject({ due: 0 });
            ctx.clock.advance(4000);
            expect(await scheduler.tick({ drain: false })).toMatchObject({ due: 0 });
            // …but at 10 s.
            ctx.clock.advance(1500);
            expect(await scheduler.tick({ drain: false })).toMatchObject({ due: 3, advanced: 0 });
        });

        // The fault is gone. Once their wait (now 20 s) is over they are taken, once each.
        ctx.clock.advance(19_000);
        expect(await scheduler.tick({ drain: false })).toMatchObject({ due: 0 });
        ctx.clock.advance(2000);
        const recovered = await scheduler.tick({ drain: false });
        expect(recovered).toMatchObject({ due: 3, advanced: 3, runsCreated: 3, failedJobIds: [] });
        for (const job of broken) expect(await runsOfJob(ctx, job.id)).toHaveLength(1);
    });

    it("another process is not held back by this one's waits", async () => {
        ctx.clock.set("2001-06-01T12:00:00.000Z");
        const { scheduler: first } = service();
        const { scheduler: second } = service();
        const job = await oneTime(first, ctx.companyId, "seen by two", "2001-06-01T12:00:01.000Z");
        await withFailingWrites(async () => {
            ctx.clock.set("2001-06-01T12:00:05.000Z");
            expect((await first.tick({ drain: false })).failedJobIds).toEqual([job.id]);
        });
        // The first process is backing off. The second never failed on it.
        ctx.clock.advance(1000);
        expect(await first.tick({ drain: false })).toMatchObject({ due: 0 });
        expect(await second.tick({ drain: false })).toMatchObject({ due: 1, runsCreated: 1 });
        expect(await runsOfJob(ctx, job.id)).toHaveLength(1);
    });

    it("creates runs without sending them when asked to, and sends them on a drain", async () => {
        ctx.clock.set("2001-07-01T12:00:00.000Z");
        const { scheduler, publisher } = service();
        const job = await oneTime(scheduler, ctx.companyId, "unsent", "2001-07-01T12:00:00.000Z");
        const pass = await scheduler.tick({ drain: false });
        expect(pass).toMatchObject({
            runsCreated: 1,
            delivered: { sent: 0, failed: 0, abandoned: 0 },
        });
        expect(publisher.published).toEqual([]);
        const [run] = await runsOfJob(ctx, job.id);
        expect(run).toMatchObject({ status: "queued" });
        expect((await scheduler.backlog()).pendingDispatches).toBeGreaterThanOrEqual(1);

        // The drain sends whatever is pending, this run among it.
        const drained = await scheduler.drain();
        expect(drained.failed).toBe(0);
        expect(drained.sent).toBeGreaterThanOrEqual(1);
        expect(publisher.published.map(message => message.runId)).toContain(run!.id);
        const [dispatch] = await scheduler.admin.listDispatches({ runId: run!.id });
        expect(dispatch).toMatchObject({ status: "sent", attempts: 1 });
    });

    it("gives every slot at least the grace the loop can keep, whatever the job asks for", async () => {
        ctx.clock.set("2001-08-01T12:00:00.000Z");
        // No grace at all, and a policy that skips what is found late.
        const strict = (scheduler: Scheduler, name: string) =>
            scheduler.jobs.create({
                companyId: ctx.companyId,
                subapp: "scheduler",
                workflow: "smoke",
                name,
                schedule: { kind: "interval", everySeconds: 60 },
                missedRunPolicy: "skip",
                misfireGraceSeconds: 0,
                input: { children: 0 },
            });
        const { scheduler } = service();
        const job = await strict(scheduler, "strict");
        // The loop reaches each slot four seconds after it comes round.
        for (let slot = 0; slot < 3; slot++) {
            ctx.clock.set(new Date(Date.parse("2001-08-01T12:01:04.000Z") + slot * 60_000));
            await scheduler.tick({ drain: false });
        }
        const runs = await runsOfJob(ctx, job.id);
        // Four seconds is how a working loop finds a slot, not a missed run.
        expect(runs.map(run => [run.status, run.trigger])).toEqual([
            ["queued", "schedule"],
            ["queued", "schedule"],
            ["queued", "schedule"],
        ]);
        await scheduler.jobs.archive(ctx.companyId, job.id);

        // The floor is the host's to set: with none, the job's own zero stands
        // and every slot is skipped.
        const { scheduler: noFloor } = service({ minMisfireGraceMs: 0 });
        const skipped = await strict(noFloor, "strict, no floor");
        const first = skipped.nextRunAt!.getTime();
        ctx.clock.set(new Date(first + 4000));
        await noFloor.tick({ drain: false });
        expect((await runsOfJob(ctx, skipped.id)).map(run => run.status)).toEqual(["skipped"]);
        await noFloor.jobs.archive(ctx.companyId, skipped.id);
    });
});
