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
import type { SchedulerJob } from "../src/records";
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

    it("walks past jobs it cannot process to the jobs behind them, and leaves the failing ones alone for a growing wait", async () => {
        ctx.clock.set("2001-05-01T12:00:00.000Z");
        // A page is three jobs. The three oldest due jobs cannot be processed.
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
        const sorted = (ids: number[]) => [...ids].sort((one, other) => one - other);

        await withFailingWrites(async () => {
            ctx.clock.set("2001-05-01T12:00:10.000Z");
            const first = await scheduler.tick({ drain: false });
            // A whole page failed, and the same pass still reached the two
            // jobs behind it.
            expect(first).toMatchObject({ due: 5, advanced: 2, runsCreated: 2, more: false });
            expect(sorted(first.failedJobIds)).toEqual(brokenIds);
            expect(first.databaseFaultJobIds).toEqual([]);
            for (const job of behind) expect(await runsOfJob(ctx, job.id)).toHaveLength(1);

            // One second on: the three are looked at and left alone.
            ctx.clock.advance(1000);
            const second = await scheduler.tick({ drain: false });
            expect(second).toMatchObject({ due: 3, advanced: 0, failedJobIds: [] });

            // Five seconds after they failed they are tried again, and fail again.
            ctx.clock.advance(4500);
            const third = await scheduler.tick({ drain: false });
            expect(third).toMatchObject({ due: 3, advanced: 0 });
            expect(third.failedJobIds).toHaveLength(3);

            // The second wait is twice the first: not at 5 s, not at 9 s…
            ctx.clock.advance(5000);
            expect((await scheduler.tick({ drain: false })).failedJobIds).toEqual([]);
            ctx.clock.advance(4000);
            expect((await scheduler.tick({ drain: false })).failedJobIds).toEqual([]);
            // …but at 10 s.
            ctx.clock.advance(1500);
            expect((await scheduler.tick({ drain: false })).failedJobIds).toHaveLength(3);
        });

        // The fault is gone. Once their wait (now 20 s) is over they are taken, once each.
        ctx.clock.advance(19_000);
        expect(await scheduler.tick({ drain: false })).toMatchObject({ due: 3, advanced: 0 });
        ctx.clock.advance(2000);
        const recovered = await scheduler.tick({ drain: false });
        expect(recovered).toMatchObject({ due: 3, advanced: 3, runsCreated: 3, failedJobIds: [] });
        for (const job of broken) expect(await runsOfJob(ctx, job.id)).toHaveLength(1);
    });

    it("keeps a failing job's count however many others fail around it", async () => {
        ctx.clock.set("2001-05-10T12:00:00.000Z");
        // More failing jobs than a page holds: every one must still climb the
        // same ladder (5 s, 10 s, 20 s), not start over each time it is tried.
        const { scheduler } = service({ tickBatchSize: 2 });
        const broken: SchedulerJob[] = [];
        for (const name of ["a", "b", "c", "d", "e"]) {
            broken.push(
                await oneTime(
                    scheduler,
                    ctx.companyId,
                    `ladder ${name}`,
                    "2001-05-10T12:00:01.000Z"
                )
            );
        }
        const tried: number[] = [];
        await withFailingWrites(async () => {
            const start = Date.parse("2001-05-10T12:00:10.000Z");
            // A pass every second for a minute.
            for (let second = 0; second <= 60; second++) {
                ctx.clock.set(new Date(start + second * 1000));
                const pass = await scheduler.tick({ drain: false });
                if (pass.failedJobIds.includes(broken[4]!.id)) tried.push(second);
            }
        });
        // The last of the five, like the first: tried at 0, then after 5, 10 and 20 seconds.
        expect(tried).toEqual([0, 5, 15, 35]);
        for (const job of broken) await scheduler.jobs.archive(ctx.companyId, job.id);
    });

    it("does not count a fault of the database as a whole against a job", async () => {
        ctx.clock.set("2001-05-20T12:00:00.000Z");
        const { scheduler } = service();
        const job = await oneTime(
            scheduler,
            ctx.companyId,
            "read-only",
            "2001-05-20T12:00:01.000Z"
        );
        // The database refuses this workspace's writes the way a read-only
        // standby refuses every write: SQLSTATE 25006.
        const trigger = `scheduler_test_service_ro_${ctx.companyId}`;
        await ctx.handle.client.unsafe(`
            CREATE OR REPLACE FUNCTION ${trigger}() RETURNS trigger AS $$
            BEGIN
                IF NEW.company_id = ${ctx.companyId} THEN
                    RAISE EXCEPTION 'cannot execute INSERT in a read-only transaction'
                        USING ERRCODE = '25006';
                END IF;
                RETURN NEW;
            END $$ LANGUAGE plpgsql;
            CREATE TRIGGER ${trigger} BEFORE INSERT ON pdr_ai_v2_scheduler_runs
                FOR EACH ROW EXECUTE FUNCTION ${trigger}();
        `);
        try {
            // Forty seconds of it, a pass every five.
            for (let second = 5; second <= 40; second += 5) {
                ctx.clock.set(new Date(Date.parse("2001-05-20T12:00:00.000Z") + second * 1000));
                const pass = await scheduler.tick({ drain: false });
                // Tried on every pass: nothing is held against the job.
                expect(pass.failedJobIds).toEqual([job.id]);
                expect(pass.databaseFaultJobIds).toEqual([job.id]);
            }
        } finally {
            await ctx.handle.client.unsafe(`
                DROP TRIGGER IF EXISTS ${trigger} ON pdr_ai_v2_scheduler_runs;
                DROP FUNCTION IF EXISTS ${trigger}();
            `);
        }
        // Writes work again: the very next pass takes the slot, on time.
        ctx.clock.advance(5000);
        expect(await scheduler.tick({ drain: false })).toMatchObject({ runsCreated: 1 });
        expect((await runsOfJob(ctx, job.id)).map(run => [run.status, run.trigger])).toEqual([
            ["queued", "schedule"],
        ]);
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
        expect(await first.tick({ drain: false })).toMatchObject({ due: 1, runsCreated: 0 });
        expect(await second.tick({ drain: false })).toMatchObject({ due: 1, runsCreated: 1 });
        expect(await runsOfJob(ctx, job.id)).toHaveLength(1);
    });

    it("a pass that runs out of its budget says so, and the next carries on where it stopped", async () => {
        ctx.clock.set("2001-06-10T12:00:00.000Z");
        const { scheduler } = service({ tickBatchSize: 2, tickPassMaxJobs: 2 });
        const jobs: SchedulerJob[] = [];
        for (const name of ["a", "b", "c", "d", "e"]) {
            jobs.push(
                await oneTime(
                    scheduler,
                    ctx.companyId,
                    `budget ${name}`,
                    "2001-06-10T12:00:01.000Z"
                )
            );
        }
        ctx.clock.set("2001-06-10T12:00:05.000Z");
        const first = await scheduler.tick({ drain: false });
        expect(first).toMatchObject({ due: 2, runsCreated: 2, more: true });
        expect(first.cursor).not.toBeNull();
        const second = await scheduler.tick({ drain: false });
        expect(second).toMatchObject({ due: 2, runsCreated: 2, more: true });
        const third = await scheduler.tick({ drain: false });
        expect(third).toMatchObject({ due: 1, runsCreated: 1, more: false, cursor: null });
        for (const job of jobs) expect(await runsOfJob(ctx, job.id)).toHaveLength(1);
    });

    it("does not call a slot missed that came due while the loop was working through others", async () => {
        // Grace of one second, and a policy that skips what is found late.
        const config = { tickBatchSize: 1, tickPassMaxJobs: 1, minMisfireGraceMs: 1000 };
        const herd = async (scheduler: Scheduler, at: string) => {
            const jobs: SchedulerJob[] = [];
            for (const name of ["a", "b", "c", "d"]) {
                jobs.push(
                    await scheduler.jobs.create({
                        companyId: ctx.companyId,
                        subapp: "scheduler",
                        workflow: "smoke",
                        name: `herd ${name}`,
                        schedule: { kind: "once", at: new Date(at) },
                        missedRunPolicy: "skip",
                        misfireGraceSeconds: 0,
                        input: { children: 0 },
                    })
                );
            }
            return jobs;
        };

        // Four jobs for one instant, one job per pass, a second per pass:
        // the last is reached 3.5 s after its slot. The loop never paused.
        ctx.clock.set("2001-06-20T12:00:00.000Z");
        const { scheduler } = service(config);
        const together = await herd(scheduler, "2001-06-20T12:00:10.000Z");
        ctx.clock.set("2001-06-20T12:00:10.500Z");
        for (let pass = 0; pass < 4; pass++) {
            await scheduler.tick({ drain: false });
            ctx.clock.advance(1000);
        }
        for (const job of together) {
            expect((await runsOfJob(ctx, job.id)).map(run => run.status)).toEqual(["queued"]);
        }

        // The same lateness after the loop had stopped for five seconds is a
        // missed slot: the first job found is 5.5 s late, and is skipped.
        ctx.clock.set("2001-06-21T12:00:00.000Z");
        const { scheduler: stalled } = service(config);
        const late = await herd(stalled, "2001-06-21T12:00:10.000Z");
        ctx.clock.set("2001-06-21T12:00:15.500Z");
        await stalled.tick({ drain: false });
        expect((await runsOfJob(ctx, late[0]!.id)).map(run => run.status)).toEqual(["skipped"]);
        for (const job of late.slice(1)) await stalled.jobs.archive(ctx.companyId, job.id);
    });

    it("takes every slot that has passed, pass after pass, when the loop looks less often than the job fires", async () => {
        // A loop that looks once a minute (so a grace floor of three minutes),
        // a job that fires every minute and skips what it missed.
        const config = { minMisfireGraceMs: 180_000 };
        ctx.clock.set("2001-06-25T12:00:00.000Z");
        const { scheduler } = service(config);
        const job = await scheduler.jobs.create({
            companyId: ctx.companyId,
            subapp: "scheduler",
            workflow: "smoke",
            name: "every minute",
            schedule: { kind: "interval", everySeconds: 60 },
            missedRunPolicy: "skip",
            misfireGraceSeconds: 0,
            input: { children: 0 },
        });
        // Its first slot is 12:01. The worker is down until 12:11.
        ctx.clock.set("2001-06-25T12:11:00.000Z");
        const back = await scheduler.tick({ drain: false });
        // One entry for the stretch that was missed, and in the same visit
        // the first slot that was not.
        expect(back).toMatchObject({ slotsSkipped: 1, runsCreated: 1, more: true });
        // The loop comes straight back for the slots still within the grace.
        for (let guard = 0; guard < 10; guard++) {
            if (!(await scheduler.tick({ drain: false })).more) break;
        }
        const afterOutage = await runsOfJob(ctx, job.id);
        expect(afterOutage.map(run => run.status)).toEqual([
            "skipped",
            "queued",
            "queued",
            "queued",
            "queued",
        ]);
        expect(afterOutage[0]).toMatchObject({ missed_slots: 6 });
        // From then on, a pass a minute: every slot runs and none is skipped.
        for (let minute = 12; minute <= 16; minute++) {
            ctx.clock.set(`2001-06-25T12:${minute}:00.000Z`);
            expect(await scheduler.tick({ drain: false })).toMatchObject({
                runsCreated: 1,
                slotsSkipped: 0,
            });
        }
        await scheduler.jobs.archive(ctx.companyId, job.id);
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
