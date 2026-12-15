/**
 * The scheduler tick against a real Postgres (ADR-017, "Schedule and dispatch").
 *
 * What is proven here: a due job gets exactly one run for its slot, together
 * with its pending dispatch and the schedule's advance, in one transaction;
 * concurrent ticks and separate workers still produce one run; and the three
 * missed-run policies do what they say after a gap.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createJob, getJob, pauseJob, archiveJob, updateJob } from "../src/jobs";
import { createManualRun, finishRun, claimRun } from "../src/runs";
import { runSchedulerTick } from "../src/tick";

import {
    TEST_DATABASE_URL,
    dispatchesOfRun,
    iso,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

const HOUR = 3_600_000;

describe.skipIf(!TEST_DATABASE_URL)("scheduler tick (integration)", () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await openTestContext("tick");
    });
    afterAll(async () => {
        await ctx?.close();
    });

    /** Tick until no job of any suite is due, so a full batch of leftovers cannot hide ours. */
    async function tick(deps = ctx.deps) {
        let last = await runSchedulerTick(deps);
        for (let i = 0; i < 20 && last.due >= deps.config.tickBatchSize; i++) {
            last = await runSchedulerTick(deps);
        }
        return last;
    }

    const base = () => ({
        companyId: ctx.companyId,
        subapp: "scheduler",
        workflow: "smoke",
        name: "Tick test",
    });

    it("a recurring job whose start is long past begins at its next slot, with nothing to catch up", async () => {
        ctx.clock.set("2026-06-01T12:20:00.000Z");
        // Hourly since New Year 2025: about 12,400 slots lie before today.
        const jobs = await Promise.all(
            (["run_late", "catch_up_once", "skip"] as const).map(missedRunPolicy =>
                createJob(ctx.deps, {
                    ...base(),
                    name: `Past start, ${missedRunPolicy}`,
                    missedRunPolicy,
                    schedule: {
                        kind: "interval",
                        everySeconds: 3600,
                        startAt: new Date("2025-01-01T00:00:00.000Z"),
                    },
                })
            )
        );
        for (const job of jobs) expect(iso(job.nextRunAt)).toBe("2026-06-01T13:00:00.000Z");

        // Not due yet: the tick creates nothing for any of them.
        await tick();
        for (const job of jobs) expect(await runsOfJob(ctx, job.id)).toHaveLength(0);

        // At its slot each runs once, on time, and moves on an hour.
        ctx.clock.set("2026-06-01T13:00:02.000Z");
        await tick();
        for (const job of jobs) {
            const runs = await runsOfJob(ctx, job.id);
            expect(runs).toHaveLength(1);
            expect(runs[0]).toMatchObject({
                status: "queued",
                trigger: "schedule",
                missed_slots: 0,
            });
            expect(iso(runs[0]!.scheduled_instant)).toBe("2026-06-01T13:00:00.000Z");
            expect(iso((await getJob(ctx.deps, ctx.companyId, job.id))!.nextRunAt)).toBe(
                "2026-06-01T14:00:00.000Z"
            );
            // Keep these out of the ticks of the tests that follow.
            await archiveJob(ctx.deps, ctx.companyId, job.id);
        }
    });

    it("creates one run and its pending dispatch for a due recurring job, and advances it", async () => {
        ctx.clock.set("2026-06-01T12:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: {
                kind: "interval",
                everySeconds: 3600,
                startAt: new Date("2026-06-01T12:00:00.000Z"),
            },
        });
        expect(iso(job.nextRunAt)).toBe("2026-06-01T12:00:00.000Z");

        await tick();

        const runs = await runsOfJob(ctx, job.id);
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({ status: "queued", trigger: "schedule", missed_slots: 0 });
        expect(iso(runs[0]!.scheduled_instant)).toBe("2026-06-01T12:00:00.000Z");

        const dispatches = await dispatchesOfRun(ctx, runs[0]!.id);
        expect(dispatches).toHaveLength(1);
        expect(dispatches[0]).toMatchObject({ generation: 0, status: "pending", attempts: 0 });
        expect(dispatches[0]!.event_id).toMatch(
            new RegExp(`^scheduler\\.run\\.${runs[0]!.id}\\.0\\.[0-9a-f-]{36}$`)
        );

        // Recurring: advanced to the next occurrence.
        expect(iso((await getJob(ctx.deps, ctx.companyId, job.id))!.nextRunAt)).toBe(
            "2026-06-01T13:00:00.000Z"
        );

        // The same instant again: nothing is due, nothing is created.
        await tick();
        expect(await runsOfJob(ctx, job.id)).toHaveLength(1);
    });

    it("disarms a one-time job when its slot is taken, and completes it on a terminal outcome", async () => {
        ctx.clock.set("2026-06-02T09:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: { kind: "once", at: new Date("2026-06-02T09:00:00.000Z") },
        });
        await tick();

        const [run] = await runsOfJob(ctx, job.id);
        expect(run).toMatchObject({ status: "queued", trigger: "schedule" });
        const disarmed = (await getJob(ctx.deps, ctx.companyId, job.id))!;
        // Disarmed, but not complete: its run has not finished yet.
        expect(disarmed.nextRunAt).toBeNull();
        expect(disarmed.status).toBe("active");

        // A day later the job is still not due again.
        ctx.clock.advance(24 * HOUR);
        await tick();
        expect(await runsOfJob(ctx, job.id)).toHaveLength(1);

        const claim = await claimRun(ctx.deps, {
            runId: run!.id,
            claimToken: "inngest-run-test-once",
        });
        expect(claim.claimed).toBe(true);
        await finishRun(ctx.deps, {
            runId: run!.id,
            claimToken: "inngest-run-test-once",
            outcome: { status: "succeeded", result: { ok: true } },
        });
        const completed = (await getJob(ctx.deps, ctx.companyId, job.id))!;
        expect(completed.status).toBe("completed");
        expect(completed.completedAt).not.toBeNull();
        // The run history stays available.
        expect((await runsOfJob(ctx, job.id)).map(r => r.status)).toEqual(["succeeded"]);
    });

    it("completes a one-time job that was paused while its run was under way", async () => {
        ctx.clock.set("2026-06-09T12:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: { kind: "once", at: new Date("2026-06-09T12:00:00.000Z") },
        });
        await tick();
        const [run] = await runsOfJob(ctx, job.id);
        await claimRun(ctx.deps, { runId: run!.id, claimToken: "inngest-run-test-paused-once" });
        // Pausing stops a job from firing. It does not undo the run under way.
        expect((await pauseJob(ctx.deps, ctx.companyId, job.id)).status).toBe("paused");
        await finishRun(ctx.deps, {
            runId: run!.id,
            claimToken: "inngest-run-test-paused-once",
            outcome: { status: "succeeded", result: { ok: true } },
        });
        const after = (await getJob(ctx.deps, ctx.companyId, job.id))!;
        expect(after.status).toBe("completed");
        expect(after.completedAt).not.toBeNull();
        expect(after.nextRunAt).toBeNull();
    });

    it("leaves a one-time job armed when it was given a new instant while its run was under way", async () => {
        ctx.clock.set("2026-06-10T12:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: { kind: "once", at: new Date("2026-06-10T12:00:00.000Z") },
        });
        await tick();
        const [first] = await runsOfJob(ctx, job.id);
        await claimRun(ctx.deps, { runId: first!.id, claimToken: "inngest-run-test-moved-1" });
        // While that run works, the job is pointed at tomorrow morning.
        const moved = await updateJob(ctx.deps, ctx.companyId, job.id, {
            schedule: { kind: "once", at: new Date("2026-06-11T09:00:00.000Z") },
        });
        expect(iso(moved.nextRunAt)).toBe("2026-06-11T09:00:00.000Z");
        await finishRun(ctx.deps, {
            runId: first!.id,
            claimToken: "inngest-run-test-moved-1",
            outcome: { status: "succeeded", result: { ok: true } },
        });
        // The first run's outcome does not close a job that is armed again.
        const armed = (await getJob(ctx.deps, ctx.companyId, job.id))!;
        expect(armed.status).toBe("active");
        expect(iso(armed.nextRunAt)).toBe("2026-06-11T09:00:00.000Z");

        // It fires at its new instant, and that run's outcome completes it.
        ctx.clock.set("2026-06-11T09:00:02.000Z");
        await tick();
        const runs = await runsOfJob(ctx, job.id);
        expect(runs.map(r => [iso(r.scheduled_instant), r.status])).toEqual([
            ["2026-06-10T12:00:00.000Z", "succeeded"],
            ["2026-06-11T09:00:00.000Z", "queued"],
        ]);
        await claimRun(ctx.deps, { runId: runs[1]!.id, claimToken: "inngest-run-test-moved-2" });
        await finishRun(ctx.deps, {
            runId: runs[1]!.id,
            claimToken: "inngest-run-test-moved-2",
            outcome: { status: "succeeded", result: { ok: true } },
        });
        expect((await getJob(ctx.deps, ctx.companyId, job.id))!.status).toBe("completed");
    });

    it("completes a one-time job on a failed outcome too", async () => {
        ctx.clock.set("2026-06-02T10:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: { kind: "once", at: new Date("2026-06-02T10:00:00.000Z") },
        });
        await tick();
        const [run] = await runsOfJob(ctx, job.id);
        await claimRun(ctx.deps, { runId: run!.id, claimToken: "inngest-run-test-fail" });
        await finishRun(ctx.deps, {
            runId: run!.id,
            claimToken: "inngest-run-test-fail",
            outcome: { status: "failed", errorCode: "boom", errorMessage: "it broke" },
        });
        expect((await getJob(ctx.deps, ctx.companyId, job.id))!.status).toBe("completed");
    });

    it("leaves a recurring job's next run alone when an outcome is recorded", async () => {
        ctx.clock.set("2026-06-03T00:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: { kind: "cron", expression: "0 * * * *", timezone: "UTC" },
        });
        ctx.clock.set("2026-06-03T01:00:00.000Z");
        await tick();
        const [run] = await runsOfJob(ctx, job.id);
        const before = (await getJob(ctx.deps, ctx.companyId, job.id))!;
        expect(iso(before.nextRunAt)).toBe("2026-06-03T02:00:00.000Z");

        // The run finishes well after the following slot would be due.
        ctx.clock.set("2026-06-03T01:40:00.000Z");
        await claimRun(ctx.deps, { runId: run!.id, claimToken: "inngest-run-test-recurring" });
        await finishRun(ctx.deps, {
            runId: run!.id,
            claimToken: "inngest-run-test-recurring",
            outcome: { status: "succeeded", result: { ok: true } },
        });
        const after = (await getJob(ctx.deps, ctx.companyId, job.id))!;
        expect(iso(after.nextRunAt)).toBe("2026-06-03T02:00:00.000Z");
        expect(after.status).toBe("active");
    });

    it("commits the run, the dispatch and the schedule together or not at all", async () => {
        ctx.clock.set("2026-06-04T12:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: {
                kind: "interval",
                everySeconds: 3600,
                startAt: new Date("2026-06-04T12:00:00.000Z"),
            },
        });
        // Make the LAST write of the tick's transaction fail for this company:
        // the run is inserted first, then the dispatch insert raises.
        const trigger = `scheduler_test_fail_dispatch_${ctx.companyId}`;
        await ctx.handle.client.unsafe(`
            CREATE OR REPLACE FUNCTION ${trigger}() RETURNS trigger AS $$
            BEGIN
                IF NEW.company_id = ${ctx.companyId} THEN
                    RAISE EXCEPTION 'forced failure after the run insert';
                END IF;
                RETURN NEW;
            END $$ LANGUAGE plpgsql;
            CREATE TRIGGER ${trigger} BEFORE INSERT ON pdr_ai_v2_scheduler_dispatches
                FOR EACH ROW EXECUTE FUNCTION ${trigger}();
        `);
        try {
            const result = await runSchedulerTick(ctx.deps);
            expect(result.dispatchIds).toEqual([]);
            // Nothing of the half-done tick survives: no run, and the job is still due.
            expect(await runsOfJob(ctx, job.id)).toEqual([]);
            expect(iso((await getJob(ctx.deps, ctx.companyId, job.id))!.nextRunAt)).toBe(
                "2026-06-04T12:00:00.000Z"
            );
        } finally {
            await ctx.handle.client.unsafe(`
                DROP TRIGGER IF EXISTS ${trigger} ON pdr_ai_v2_scheduler_dispatches;
                DROP FUNCTION IF EXISTS ${trigger}();
            `);
        }

        // With the fault gone the same slot is picked up, once.
        await tick();
        const runs = await runsOfJob(ctx, job.id);
        expect(runs).toHaveLength(1);
        expect(iso(runs[0]!.scheduled_instant)).toBe("2026-06-04T12:00:00.000Z");
        expect(await dispatchesOfRun(ctx, runs[0]!.id)).toHaveLength(1);
    });

    it("creates one run per slot when eight ticks race, across two connection pools", async () => {
        ctx.clock.set("2026-06-05T12:00:00.000Z");
        const jobs = await Promise.all(
            Array.from({ length: 12 }, (_, index) =>
                createJob(ctx.deps, {
                    ...base(),
                    name: `Race ${index}`,
                    schedule: {
                        kind: "interval",
                        everySeconds: 3600,
                        startAt: new Date("2026-06-05T12:00:00.000Z"),
                    },
                })
            )
        );
        const second = await ctx.otherWorker();
        try {
            await Promise.all(
                Array.from({ length: 8 }, (_, index) =>
                    runSchedulerTick(index % 2 === 0 ? ctx.deps : second.deps)
                )
            );
            // Whatever was left for a later pass is picked up now.
            await tick();

            for (const job of jobs) {
                const runs = await runsOfJob(ctx, job.id);
                expect(runs).toHaveLength(1);
                expect(await dispatchesOfRun(ctx, runs[0]!.id)).toHaveLength(1);
                expect(iso((await getJob(ctx.deps, ctx.companyId, job.id))!.nextRunAt)).toBe(
                    "2026-06-05T13:00:00.000Z"
                );
            }
        } finally {
            await second.close();
        }
    });

    it("refuses a second run for a slot at the database, whoever asks", async () => {
        ctx.clock.set("2026-06-06T12:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: { kind: "once", at: new Date("2026-06-06T12:00:00.000Z") },
        });
        await tick();
        const [run] = await runsOfJob(ctx, job.id);
        await expect(
            ctx.handle.client`
                INSERT INTO pdr_ai_v2_scheduler_runs
                    (company_id, job_id, scheduled_instant, subapp, workflow,
                     run_timeout_seconds, child_timeout_seconds, trace_id)
                VALUES (${ctx.companyId.toString()}, ${job.id},
                        ${run!.scheduled_instant.toISOString()}::timestamptz,
                        'scheduler', 'smoke', 60, 60, 'trace-test-duplicate')
            `
        ).rejects.toMatchObject({ code: "23505" });
    });

    it("treats a slot a run-now already took as taken, and still advances", async () => {
        ctx.clock.set("2026-06-07T12:00:00.000Z");
        const job = await createJob(ctx.deps, {
            ...base(),
            schedule: {
                kind: "interval",
                everySeconds: 3600,
                startAt: new Date("2026-06-07T13:00:00.000Z"),
            },
        });
        const manual = await createManualRun(ctx.deps, {
            companyId: ctx.companyId,
            jobId: job.id,
            at: new Date("2026-06-07T13:00:00.000Z"),
        });
        expect(manual.created).toBe(true);
        // The same `at` again is the same run, not a second one.
        const again = await createManualRun(ctx.deps, {
            companyId: ctx.companyId,
            jobId: job.id,
            at: new Date("2026-06-07T13:00:00.000Z"),
        });
        expect(again).toMatchObject({ created: false, dispatchId: null });
        expect(again.run.id).toBe(manual.run.id);

        ctx.clock.set("2026-06-07T13:00:00.000Z");
        await tick();
        const runs = await runsOfJob(ctx, job.id);
        expect(runs).toHaveLength(1);
        expect(runs[0]!.trigger).toBe("manual");
        expect(iso((await getJob(ctx.deps, ctx.companyId, job.id))!.nextRunAt)).toBe(
            "2026-06-07T14:00:00.000Z"
        );
    });

    describe("a one-time job whose slot is taken by a run the tick did not create", () => {
        // The job is done when two things have happened, in either order: its
        // slot was taken, and the run in that slot has ended.
        const end = (runId: number, claimToken: string) =>
            finishRun(ctx.deps, {
                runId,
                claimToken,
                outcome: { status: "succeeded", result: { ok: true } },
            });
        const job = async (id: number) => (await getJob(ctx.deps, ctx.companyId, id))!;

        it("a run-now for the job's own instant that has ended: the tick closes the job", async () => {
            ctx.clock.set("2026-08-01T12:00:00.000Z");
            const at = new Date("2026-08-01T12:10:00.000Z");
            const created = await createJob(ctx.deps, {
                ...base(),
                schedule: { kind: "once", at },
            });
            const manual = await createManualRun(ctx.deps, {
                companyId: ctx.companyId,
                jobId: created.id,
                at,
            });
            await claimRun(ctx.deps, {
                runId: manual.run.id,
                claimToken: "inngest-run-test-own-1",
            });
            await end(manual.run.id, "inngest-run-test-own-1");
            // The run is over, but the job's instant has not come: it is still armed.
            expect(await job(created.id)).toMatchObject({ status: "active", nextRunAt: at });

            ctx.clock.set("2026-08-01T12:10:01.000Z");
            await tick();
            // The slot is taken and its run has ended: nothing is left to wait for.
            const after = await job(created.id);
            expect(after.status).toBe("completed");
            expect(after.nextRunAt).toBeNull();
            expect(after.completedAt).not.toBeNull();
            expect((await runsOfJob(ctx, created.id)).map(r => [r.trigger, r.status])).toEqual([
                ["manual", "succeeded"],
            ]);
        });

        it("a run-now for the job's own instant still under way: the run closes the job when it ends", async () => {
            ctx.clock.set("2026-08-02T12:00:00.000Z");
            const at = new Date("2026-08-02T12:10:00.000Z");
            const created = await createJob(ctx.deps, {
                ...base(),
                schedule: { kind: "once", at },
            });
            const manual = await createManualRun(ctx.deps, {
                companyId: ctx.companyId,
                jobId: created.id,
                at,
            });
            await claimRun(ctx.deps, {
                runId: manual.run.id,
                claimToken: "inngest-run-test-own-2",
            });

            ctx.clock.set("2026-08-02T12:10:01.000Z");
            await tick();
            // Disarmed, and not complete: the run in its slot is still going.
            expect(await job(created.id)).toMatchObject({ status: "active", nextRunAt: null });
            expect(await runsOfJob(ctx, created.id)).toHaveLength(1);

            await end(manual.run.id, "inngest-run-test-own-2");
            expect((await job(created.id)).status).toBe("completed");
        });

        it("a job moved away and then back to an instant whose run has ended: the tick closes it", async () => {
            ctx.clock.set("2026-08-03T12:00:00.000Z");
            const at = new Date("2026-08-03T12:00:00.000Z");
            const created = await createJob(ctx.deps, {
                ...base(),
                schedule: { kind: "once", at },
            });
            await tick();
            const [first] = await runsOfJob(ctx, created.id);
            await claimRun(ctx.deps, { runId: first!.id, claimToken: "inngest-run-test-back-1" });
            await updateJob(ctx.deps, ctx.companyId, created.id, {
                schedule: { kind: "once", at: new Date("2026-08-03T18:00:00.000Z") },
            });
            await end(first!.id, "inngest-run-test-back-1");
            expect((await job(created.id)).status).toBe("active");

            // Back to the instant that has already had its run.
            await updateJob(ctx.deps, ctx.companyId, created.id, {
                schedule: { kind: "once", at },
            });
            expect(await job(created.id)).toMatchObject({ status: "active", nextRunAt: at });
            ctx.clock.advance(5000);
            await tick();
            expect((await job(created.id)).status).toBe("completed");
            expect(await runsOfJob(ctx, created.id)).toHaveLength(1);
        });

        it("the run of an instant the job has left does not close a job that is waiting on another", async () => {
            ctx.clock.set("2026-08-04T12:00:00.000Z");
            const created = await createJob(ctx.deps, {
                ...base(),
                schedule: { kind: "once", at: new Date("2026-08-04T12:00:00.000Z") },
            });
            await tick();
            const [first] = await runsOfJob(ctx, created.id);
            await claimRun(ctx.deps, { runId: first!.id, claimToken: "inngest-run-test-left-1" });
            // Pointed at a new instant, which then comes round while the first run still works.
            await updateJob(ctx.deps, ctx.companyId, created.id, {
                schedule: { kind: "once", at: new Date("2026-08-04T12:30:00.000Z") },
            });
            ctx.clock.set("2026-08-04T12:30:01.000Z");
            await tick();
            const runs = await runsOfJob(ctx, created.id);
            expect(runs.map(r => r.status)).toEqual(["running", "queued"]);
            expect(await job(created.id)).toMatchObject({ status: "active", nextRunAt: null });

            // The first run ends. It is not the run in the job's slot any more.
            await end(first!.id, "inngest-run-test-left-1");
            expect((await job(created.id)).status).toBe("active");
            // The run in its slot ends: now the job is done.
            await claimRun(ctx.deps, { runId: runs[1]!.id, claimToken: "inngest-run-test-left-2" });
            await end(runs[1]!.id, "inngest-run-test-left-2");
            expect((await job(created.id)).status).toBe("completed");
        });

        it("a skipped slot that a run-now already holds waits for that run", async () => {
            ctx.clock.set("2026-08-05T12:00:00.000Z");
            const at = new Date("2026-08-05T12:10:00.000Z");
            const created = await createJob(ctx.deps, {
                ...base(),
                missedRunPolicy: "skip",
                schedule: { kind: "once", at },
            });
            const manual = await createManualRun(ctx.deps, {
                companyId: ctx.companyId,
                jobId: created.id,
                at,
            });
            await claimRun(ctx.deps, {
                runId: manual.run.id,
                claimToken: "inngest-run-test-skip-1",
            });
            // Found two hours late, the policy is to skip; but the slot has a run already.
            ctx.clock.set("2026-08-05T14:10:00.000Z");
            await tick();
            expect(await job(created.id)).toMatchObject({ status: "active", nextRunAt: null });
            expect((await runsOfJob(ctx, created.id)).map(r => r.status)).toEqual(["running"]);
            await end(manual.run.id, "inngest-run-test-skip-1");
            expect((await job(created.id)).status).toBe("completed");
        });

        it("saving the same instant again while its run works changes nothing, with or without a pause", async () => {
            ctx.clock.set("2026-08-06T12:00:00.000Z");
            const at = new Date("2026-08-06T12:00:00.000Z");
            const created = await createJob(ctx.deps, {
                ...base(),
                schedule: { kind: "once", at },
            });
            await tick();
            const [run] = await runsOfJob(ctx, created.id);
            await claimRun(ctx.deps, { runId: run!.id, claimToken: "inngest-run-test-same-1" });
            await pauseJob(ctx.deps, ctx.companyId, created.id);
            const saved = await updateJob(ctx.deps, ctx.companyId, created.id, {
                schedule: { kind: "once", at },
                input: { note: "edited" },
            });
            // The input is saved; the job is not armed again for a slot it has had.
            expect(saved).toMatchObject({
                status: "paused",
                nextRunAt: null,
                input: { note: "edited" },
            });
            await end(run!.id, "inngest-run-test-same-1");
            expect((await job(created.id)).status).toBe("completed");
            expect(await runsOfJob(ctx, created.id)).toHaveLength(1);
        });
    });

    it("never fires a paused or an archived job", async () => {
        ctx.clock.set("2026-06-08T12:00:00.000Z");
        const start = new Date("2026-06-08T12:00:00.000Z");
        const paused = await createJob(ctx.deps, {
            ...base(),
            schedule: { kind: "interval", everySeconds: 3600, startAt: start },
        });
        const archived = await createJob(ctx.deps, {
            ...base(),
            schedule: { kind: "interval", everySeconds: 3600, startAt: start },
        });
        await pauseJob(ctx.deps, ctx.companyId, paused.id);
        await archiveJob(ctx.deps, ctx.companyId, archived.id);
        ctx.clock.advance(5 * HOUR);
        await tick();
        expect(await runsOfJob(ctx, paused.id)).toEqual([]);
        expect(await runsOfJob(ctx, archived.id)).toEqual([]);
    });

    it("pauses a job whose stored schedule cannot be evaluated, and carries on with the rest", async () => {
        ctx.clock.set("2026-06-09T12:00:00.000Z");
        const start = new Date("2026-06-09T12:00:00.000Z");
        const broken = await createJob(ctx.deps, {
            ...base(),
            name: "Broken",
            schedule: { kind: "cron", expression: "0 * * * *" },
        });
        const healthy = await createJob(ctx.deps, {
            ...base(),
            name: "Healthy",
            schedule: { kind: "interval", everySeconds: 3600, startAt: start },
        });
        // Someone edited the row by hand.
        await ctx.handle.client`
            UPDATE pdr_ai_v2_scheduler_jobs
            SET cron_expression = 'every now and then',
                next_run_at = ${start.toISOString()}::timestamptz
            WHERE id = ${broken.id}
        `;
        const result = await tick();
        expect(result.jobsPaused).toBeGreaterThanOrEqual(1);

        const quarantined = (await getJob(ctx.deps, ctx.companyId, broken.id))!;
        expect(quarantined.status).toBe("paused");
        expect(quarantined.lastError).toContain("could not evaluate");
        expect(await runsOfJob(ctx, broken.id)).toEqual([]);
        // The other job in the same batch ran.
        expect(await runsOfJob(ctx, healthy.id)).toHaveLength(1);
        expect(ctx.events.some(event => event.type === "job.paused")).toBe(true);
    });

    describe("missed-run policy after a gap", () => {
        // The worker was down from just after 12:00 until 17:30: the slots at
        // 13:00, 14:00, 15:00, 16:00 and 17:00 were missed.
        const firstMissed = "2026-07-01T13:00:00.000Z";
        const backAt = "2026-07-01T17:30:00.000Z";

        async function hourly(
            policy: "run_late" | "catch_up_once" | "skip",
            kind: "interval" | "cron"
        ) {
            ctx.clock.set("2026-07-01T12:10:00.000Z");
            return createJob(ctx.deps, {
                ...base(),
                name: `${policy} ${kind}`,
                missedRunPolicy: policy,
                misfireGraceSeconds: 60,
                schedule:
                    kind === "interval"
                        ? { kind: "interval", everySeconds: 3600, startAt: new Date(firstMissed) }
                        : { kind: "cron", expression: "0 * * * *", timezone: "UTC" },
            });
        }

        it.each(["interval", "cron"] as const)(
            "run_late runs every missed slot late, in order (%s)",
            async kind => {
                const job = await hourly("run_late", kind);
                ctx.clock.set(backAt);
                // One slot per tick: the backlog drains run by run.
                for (let i = 0; i < 6; i++) await tick();

                const runs = await runsOfJob(ctx, job.id);
                expect(runs.map(run => iso(run.scheduled_instant))).toEqual([
                    "2026-07-01T13:00:00.000Z",
                    "2026-07-01T14:00:00.000Z",
                    "2026-07-01T15:00:00.000Z",
                    "2026-07-01T16:00:00.000Z",
                    "2026-07-01T17:00:00.000Z",
                ]);
                expect(new Set(runs.map(run => run.trigger))).toEqual(new Set(["catch_up"]));
                expect(runs.every(run => run.status === "queued")).toBe(true);
                expect(iso((await getJob(ctx.deps, ctx.companyId, job.id))!.nextRunAt)).toBe(
                    "2026-07-01T18:00:00.000Z"
                );
            }
        );

        it.each(["interval", "cron"] as const)(
            "catch_up_once runs the latest missed slot once (%s)",
            async kind => {
                const job = await hourly("catch_up_once", kind);
                ctx.clock.set(backAt);
                for (let i = 0; i < 3; i++) await tick();

                const runs = await runsOfJob(ctx, job.id);
                expect(runs).toHaveLength(1);
                expect(runs[0]).toMatchObject({
                    status: "queued",
                    trigger: "catch_up",
                    missed_slots: 4,
                });
                expect(iso(runs[0]!.scheduled_instant)).toBe("2026-07-01T17:00:00.000Z");
                expect(iso((await getJob(ctx.deps, ctx.companyId, job.id))!.nextRunAt)).toBe(
                    "2026-07-01T18:00:00.000Z"
                );
            }
        );

        it.each(["interval", "cron"] as const)(
            "skip records the gap as one skipped run and executes nothing (%s)",
            async kind => {
                const job = await hourly("skip", kind);
                ctx.clock.set(backAt);
                for (let i = 0; i < 3; i++) await tick();

                const runs = await runsOfJob(ctx, job.id);
                expect(runs).toHaveLength(1);
                expect(runs[0]).toMatchObject({
                    status: "skipped",
                    missed_slots: 4,
                    error_code: "missed",
                });
                expect(iso(runs[0]!.scheduled_instant)).toBe(firstMissed);
                // Nothing to deliver for a skipped slot.
                expect(await dispatchesOfRun(ctx, runs[0]!.id)).toEqual([]);
                const after = (await getJob(ctx.deps, ctx.companyId, job.id))!;
                expect(iso(after.nextRunAt)).toBe("2026-07-01T18:00:00.000Z");
                expect(after.status).toBe("active");
            }
        );

        it("skip still runs a slot that is inside the grace when the worker comes back", async () => {
            const job = await hourly("skip", "interval");
            // Back at 17:00:30 with a 60 s grace: 17:00 is on time, the four before it are not.
            ctx.clock.set("2026-07-01T17:00:30.000Z");
            for (let i = 0; i < 3; i++) await tick();
            const runs = await runsOfJob(ctx, job.id);
            expect(
                runs.map(run => [iso(run.scheduled_instant), run.status, run.missed_slots])
            ).toEqual([
                ["2026-07-01T13:00:00.000Z", "skipped", 3],
                ["2026-07-01T17:00:00.000Z", "queued", 0],
            ]);
        });

        it.each([
            ["run_late", "queued", "catch_up"],
            ["catch_up_once", "queued", "catch_up"],
            ["skip", "skipped", "schedule"],
        ] as const)("one-time job found late under %s", async (policy, status, trigger) => {
            ctx.clock.set("2026-07-02T08:00:00.000Z");
            const job = await createJob(ctx.deps, {
                ...base(),
                name: `once ${policy}`,
                missedRunPolicy: policy,
                schedule: { kind: "once", at: new Date("2026-07-02T09:00:00.000Z") },
            });
            ctx.clock.set("2026-07-02T11:00:00.000Z");
            await tick();
            const runs = await runsOfJob(ctx, job.id);
            expect(runs).toHaveLength(1);
            expect(runs[0]).toMatchObject({ status, trigger });
            expect(iso(runs[0]!.scheduled_instant)).toBe("2026-07-02T09:00:00.000Z");
            const after = (await getJob(ctx.deps, ctx.companyId, job.id))!;
            expect(after.nextRunAt).toBeNull();
            // A skipped slot is a terminal outcome, so the one-time job is complete at once.
            expect(after.status).toBe(policy === "skip" ? "completed" : "active");
        });

        it("a slot found within the grace is simply on time", async () => {
            const job = await hourly("skip", "interval");
            ctx.clock.set("2026-07-01T13:00:45.000Z");
            await tick();
            const runs = await runsOfJob(ctx, job.id);
            expect(runs).toHaveLength(1);
            expect(runs[0]).toMatchObject({
                status: "queued",
                trigger: "schedule",
                missed_slots: 0,
            });
        });
    });
});
