/**
 * Jobs against a real Postgres: what a subapp can create and change, what is
 * refused, and that one workspace never reaches another's jobs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ValidationError } from "@launchstack/runtime";

import { InvalidScheduleError, SchedulerNotFoundError, SchedulerStateError } from "../src/errors";
import {
    archiveJob,
    countJobsByStatus,
    createJob,
    ensureJob,
    getJob,
    getJobByKey,
    listJobs,
    pauseJob,
    resumeJob,
    updateJob,
    type CreateJobInput,
} from "../src/jobs";
import { resolveSchedulerConfig } from "../src/config";
import { runSchedulerTick } from "../src/tick";
import { createWorkflowRegistry } from "../src/workflow";
import { builtinWorkflows } from "../src/builtin";

import {
    TEST_DATABASE_URL,
    createCompany,
    iso,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

describe.skipIf(!TEST_DATABASE_URL)("jobs (integration)", () => {
    let ctx: TestContext;
    const registry = createWorkflowRegistry([...builtinWorkflows]);

    beforeAll(async () => {
        ctx = await openTestContext("jobs", { now: "2026-03-01T10:00:00.000Z" });
    });
    afterAll(async () => {
        await ctx?.close();
    });

    const input = (overrides: Partial<CreateJobInput> = {}): CreateJobInput => ({
        companyId: ctx.companyId,
        subapp: "scheduler",
        workflow: "smoke",
        name: "Weekly check",
        schedule: { kind: "cron", expression: "0 9 * * 1", timezone: "America/New_York" },
        ...overrides,
    });

    it("creates a cron job armed at its first slot, with the defaults the doc implies", async () => {
        const job = await createJob(ctx.deps, input(), registry);
        // 2026-03-01 is a Sunday; the first Monday 09:00 in New York (EST, UTC-5) is the 2nd.
        expect(iso(job.nextRunAt)).toBe("2026-03-02T14:00:00.000Z");
        expect(job).toMatchObject({
            status: "active",
            schedule: { kind: "cron", expression: "0 9 * * 1", timezone: "America/New_York" },
            missedRunPolicy: "catch_up_once",
            misfireGraceSeconds: 60,
            allowPartialResults: false,
            runTimeoutSeconds: 1800,
            childTimeoutSeconds: 600,
            input: {},
            jobKey: null,
            createdBy: null,
        });
        expect(await getJob(ctx.deps, ctx.companyId, job.id)).toEqual(job);
    });

    it("creates one-time and interval jobs", async () => {
        const once = await createJob(
            ctx.deps,
            input({ schedule: { kind: "once", at: new Date("2026-03-05T00:00:00.000Z") } })
        );
        expect(once.schedule).toEqual({ kind: "once", at: new Date("2026-03-05T00:00:00.000Z") });
        expect(iso(once.nextRunAt)).toBe("2026-03-05T00:00:00.000Z");

        const every = await createJob(
            ctx.deps,
            input({ schedule: { kind: "interval", everySeconds: 900 } })
        );
        // No start given: the first slot is one interval from now.
        expect(iso(every.nextRunAt)).toBe("2026-03-01T10:15:00.000Z");
        expect(every.schedule).toEqual({ kind: "interval", everySeconds: 900 });
    });

    it("stores what it was given: input, policy, timeouts, creator", async () => {
        const job = await createJob(
            ctx.deps,
            input({
                input: { goal: "Summarise the week", depth: 2 },
                missedRunPolicy: "skip",
                misfireGraceSeconds: 300,
                allowPartialResults: true,
                runTimeoutSeconds: 3600,
                childTimeoutSeconds: 900,
                createdBy: "user_test_owner",
            })
        );
        expect(job).toMatchObject({
            input: { goal: "Summarise the week", depth: 2 },
            missedRunPolicy: "skip",
            misfireGraceSeconds: 300,
            allowPartialResults: true,
            runTimeoutSeconds: 3600,
            childTimeoutSeconds: 900,
            createdBy: "user_test_owner",
        });
    });

    it.each([
        ["an unknown workflow", { workflow: "does-not-exist" }, ValidationError],
        ["a subapp with capitals", { subapp: "Vantage" }, ValidationError],
        ["an empty name", { name: "   " }, ValidationError],
        [
            "a bad cron expression",
            { schedule: { kind: "cron", expression: "61 * * * *" } },
            InvalidScheduleError,
        ],
        [
            "a cron that never fires",
            { schedule: { kind: "cron", expression: "0 0 31 2 *" } },
            InvalidScheduleError,
        ],
        [
            "an unknown time zone",
            { schedule: { kind: "cron", expression: "0 9 * * *", timezone: "Mars/Olympus" } },
            InvalidScheduleError,
        ],
        [
            "an interval under a minute",
            { schedule: { kind: "interval", everySeconds: 5 } },
            InvalidScheduleError,
        ],
        [
            "an invalid date",
            { schedule: { kind: "once", at: new Date("nope") } },
            InvalidScheduleError,
        ],
        ["an unknown policy", { missedRunPolicy: "whenever" }, ValidationError],
        ["a zero run timeout", { runTimeoutSeconds: 0 }, ValidationError],
        ["an input that is not an object", { input: ["a"] }, ValidationError],
        ["a job key with spaces", { jobKey: "weekly agenda" }, ValidationError],
    ] as const)("refuses %s", async (_label, overrides, errorClass) => {
        await expect(
            createJob(ctx.deps, input(overrides as unknown as Partial<CreateJobInput>), registry)
        ).rejects.toBeInstanceOf(errorClass);
    });

    it("refuses an input over the size limit", async () => {
        await expect(
            createJob(ctx.deps, input({ input: { blob: "x".repeat(70_000) } }))
        ).rejects.toThrow(/larger than/);
    });

    it("ensureJob creates once and then returns the same job, even under a race", async () => {
        const args = { ...input({ name: "Agenda" }), jobKey: "weekly-agenda" };
        const results = await Promise.all(
            Array.from({ length: 6 }, () => ensureJob(ctx.deps, args, registry))
        );
        expect(results.filter(result => result.created)).toHaveLength(1);
        expect(new Set(results.map(result => result.job.id)).size).toBe(1);

        // Later calls change nothing — not even with different settings.
        const again = await ensureJob(
            ctx.deps,
            { ...args, name: "Something else", missedRunPolicy: "skip" },
            registry
        );
        expect(again.created).toBe(false);
        expect(again.job).toMatchObject({ name: "Agenda", missedRunPolicy: "catch_up_once" });
        expect((await getJobByKey(ctx.deps, ctx.companyId, "scheduler", "weekly-agenda"))!.id).toBe(
            again.job.id
        );

        // create with a key in use is an error rather than a silent second job.
        await expect(createJob(ctx.deps, args, registry)).rejects.toBeInstanceOf(
            SchedulerStateError
        );
    });

    it("updates a job; a new schedule takes effect from now", async () => {
        const job = await createJob(ctx.deps, input({ name: "Before" }));
        ctx.clock.set("2026-03-03T10:00:00.000Z");
        const updated = await updateJob(
            ctx.deps,
            ctx.companyId,
            job.id,
            {
                name: "After",
                input: { changed: true },
                missedRunPolicy: "run_late",
                allowPartialResults: true,
                schedule: { kind: "cron", expression: "30 8 * * *", timezone: "UTC" },
            },
            registry
        );
        expect(updated).toMatchObject({
            name: "After",
            input: { changed: true },
            missedRunPolicy: "run_late",
            allowPartialResults: true,
            schedule: { kind: "cron", expression: "30 8 * * *", timezone: "UTC" },
        });
        // 08:30 has passed today, so the first slot of the new schedule is tomorrow.
        expect(iso(updated.nextRunAt)).toBe("2026-03-04T08:30:00.000Z");

        await expect(
            updateJob(ctx.deps, ctx.companyId, job.id, { workflow: "nope" }, registry)
        ).rejects.toBeInstanceOf(ValidationError);
        await expect(
            updateJob(ctx.deps, ctx.companyId, job.id, {
                schedule: { kind: "cron", expression: "bad" },
            })
        ).rejects.toBeInstanceOf(InvalidScheduleError);
        ctx.clock.set("2026-03-01T10:00:00.000Z");
    });

    it("saving the schedule a job already has changes nothing; a different one starts from now", async () => {
        ctx.clock.set("2026-03-05T08:00:00.000Z");
        const cron = await createJob(
            ctx.deps,
            input({
                schedule: { kind: "cron", expression: "0 9 * * *", timezone: "Europe/London" },
            })
        );
        const every = await createJob(
            ctx.deps,
            input({ schedule: { kind: "interval", everySeconds: 3600 } })
        );
        expect(iso(cron.nextRunAt)).toBe("2026-03-05T09:00:00.000Z");
        expect(iso(every.nextRunAt)).toBe("2026-03-05T09:00:00.000Z");

        // 09:00 has come and no pass has taken it yet. The subapp saves the
        // same schedule again, as one that re-registers its jobs at boot does.
        ctx.clock.set("2026-03-05T09:00:03.000Z");
        const cronAgain = await updateJob(ctx.deps, ctx.companyId, cron.id, {
            name: "Renamed",
            // Spelled differently, the same schedule.
            schedule: { kind: "cron", expression: " 0  9 * * * ", timezone: "europe/london" },
        });
        const everyAgain = await updateJob(ctx.deps, ctx.companyId, every.id, {
            schedule: { kind: "interval", everySeconds: 3600 },
        });
        // The due slot is still due, not dropped for tomorrow's or the next hour's.
        expect(cronAgain.name).toBe("Renamed");
        expect(iso(cronAgain.nextRunAt)).toBe("2026-03-05T09:00:00.000Z");
        expect(iso(everyAgain.nextRunAt)).toBe("2026-03-05T09:00:00.000Z");

        // A schedule that really is different takes effect from now.
        const moved = await updateJob(ctx.deps, ctx.companyId, cron.id, {
            schedule: { kind: "cron", expression: "0 9 * * *", timezone: "UTC" },
        });
        expect(iso(moved.nextRunAt)).toBe("2026-03-06T09:00:00.000Z");
        // So does an interval given a start: that moves where its slots fall.
        const rephased = await updateJob(ctx.deps, ctx.companyId, every.id, {
            schedule: {
                kind: "interval",
                everySeconds: 3600,
                startAt: new Date("2026-03-05T09:30:00.000Z"),
            },
        });
        expect(iso(rephased.nextRunAt)).toBe("2026-03-05T09:30:00.000Z");
        ctx.clock.set("2026-03-01T10:00:00.000Z");
    });

    it("pauses and resumes; slots that passed while paused are not made up", async () => {
        ctx.clock.set("2026-03-10T00:00:00.000Z");
        const job = await createJob(
            ctx.deps,
            input({
                schedule: {
                    kind: "interval",
                    everySeconds: 3600,
                    startAt: new Date("2026-03-10T01:00:00.000Z"),
                },
            })
        );
        const paused = await pauseJob(ctx.deps, ctx.companyId, job.id);
        expect(paused.status).toBe("paused");
        // Pausing twice is fine.
        expect((await pauseJob(ctx.deps, ctx.companyId, job.id)).status).toBe("paused");
        // A paused job is not due, however far past its slot the clock is.
        ctx.clock.set("2026-03-10T05:00:00.000Z");
        const whilePaused = await runSchedulerTick(ctx.deps);
        expect(whilePaused.deferredJobIds).not.toContain(job.id);
        expect(await runsOfJob(ctx, job.id)).toEqual([]);

        ctx.clock.set("2026-03-10T05:20:00.000Z");
        const resumed = await resumeJob(ctx.deps, ctx.companyId, job.id);
        expect(resumed.status).toBe("active");
        // Same phase (on the hour), first slot from now on.
        expect(iso(resumed.nextRunAt)).toBe("2026-03-10T06:00:00.000Z");
        expect((await resumeJob(ctx.deps, ctx.companyId, job.id)).status).toBe("active");
        ctx.clock.set("2026-03-01T10:00:00.000Z");
    });

    it("a paused one-time job keeps its instant on resume", async () => {
        const job = await createJob(
            ctx.deps,
            input({
                schedule: { kind: "once", at: new Date("2026-03-01T11:00:00.000Z") },
                paused: true,
            })
        );
        expect(job.status).toBe("paused");
        ctx.clock.set("2026-03-01T15:00:00.000Z");
        const resumed = await resumeJob(ctx.deps, ctx.companyId, job.id);
        // Still its own slot: now overdue, so the missed-run policy decides.
        expect(iso(resumed.nextRunAt)).toBe("2026-03-01T11:00:00.000Z");
        ctx.clock.set("2026-03-01T10:00:00.000Z");
    });

    it("archives a job for good and frees its key", async () => {
        const { job } = await ensureJob(ctx.deps, { ...input(), jobKey: "to-archive" });
        const archived = await archiveJob(ctx.deps, ctx.companyId, job.id);
        expect(archived).toMatchObject({ status: "archived", nextRunAt: null, jobKey: null });
        expect((await archiveJob(ctx.deps, ctx.companyId, job.id)).status).toBe("archived");
        await expect(resumeJob(ctx.deps, ctx.companyId, job.id)).rejects.toBeInstanceOf(
            SchedulerStateError
        );
        await expect(pauseJob(ctx.deps, ctx.companyId, job.id)).rejects.toBeInstanceOf(
            SchedulerStateError
        );
        await expect(
            updateJob(ctx.deps, ctx.companyId, job.id, { name: "x" })
        ).rejects.toBeInstanceOf(SchedulerStateError);
        // The row is kept, and the key can be used for a new job.
        expect((await getJob(ctx.deps, ctx.companyId, job.id))!.status).toBe("archived");
        const fresh = await ensureJob(ctx.deps, { ...input(), jobKey: "to-archive" });
        expect(fresh.created).toBe(true);
        expect(fresh.job.id).not.toBe(job.id);
    });

    it("lists a workspace's jobs by subapp and status, in pages", async () => {
        const all = await listJobs(ctx.deps, { companyId: ctx.companyId, limit: 200 });
        expect(all.length).toBeGreaterThan(5);
        expect(all.map(job => job.id)).toEqual([...all.map(job => job.id)].sort((a, b) => a - b));
        expect(all.every(job => job.companyId === ctx.companyId)).toBe(true);

        const archived = await listJobs(ctx.deps, { companyId: ctx.companyId, status: "archived" });
        expect(archived.length).toBeGreaterThanOrEqual(1);
        expect(archived.every(job => job.status === "archived")).toBe(true);
        expect(await listJobs(ctx.deps, { companyId: ctx.companyId, subapp: "no-such" })).toEqual(
            []
        );

        const firstPage = await listJobs(ctx.deps, { companyId: ctx.companyId, limit: 2 });
        const secondPage = await listJobs(ctx.deps, {
            companyId: ctx.companyId,
            limit: 2,
            afterId: firstPage[1]!.id,
        });
        expect(secondPage[0]!.id).toBeGreaterThan(firstPage[1]!.id);

        const counts = await countJobsByStatus(ctx.deps);
        expect(counts.active).toBeGreaterThanOrEqual(1);
        expect(counts.archived).toBeGreaterThanOrEqual(1);
    });

    it("keeps workspaces apart", async () => {
        const job = await createJob(ctx.deps, input({ jobKey: "tenant-check" }));
        const other = await createCompany(ctx.handle, "jobs-other");
        try {
            expect(await getJob(ctx.deps, other, job.id)).toBeNull();
            expect(await getJobByKey(ctx.deps, other, "scheduler", "tenant-check")).toBeNull();
            expect(await listJobs(ctx.deps, { companyId: other })).toEqual([]);
            for (const attempt of [
                () => updateJob(ctx.deps, other, job.id, { name: "hijacked" }),
                () => pauseJob(ctx.deps, other, job.id),
                () => resumeJob(ctx.deps, other, job.id),
                () => archiveJob(ctx.deps, other, job.id),
            ]) {
                await expect(attempt()).rejects.toBeInstanceOf(SchedulerNotFoundError);
            }
            // The same key is a different job in another workspace.
            const theirs = await ensureJob(ctx.deps, {
                ...input({ companyId: other }),
                jobKey: "tenant-check",
            });
            expect(theirs.created).toBe(true);
            expect(theirs.job.id).not.toBe(job.id);
            // Ours is untouched.
            expect(await getJob(ctx.deps, ctx.companyId, job.id)).toMatchObject({
                name: "Weekly check",
                status: "active",
            });
        } finally {
            await ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE id = ${other.toString()}`;
        }
    });

    it("stops a workspace from piling up jobs without limit", async () => {
        const other = await createCompany(ctx.handle, "jobs-cap");
        const capped = {
            ...ctx.deps,
            config: resolveSchedulerConfig({ limits: { maxJobsPerCompany: 3 } }),
        };
        try {
            for (let i = 0; i < 3; i++) await createJob(capped, input({ companyId: other }));
            await expect(createJob(capped, input({ companyId: other }))).rejects.toBeInstanceOf(
                SchedulerStateError
            );
            // Archived jobs do not count towards the cap.
            const [first] = await listJobs(capped, { companyId: other });
            await archiveJob(capped, other, first!.id);
            await expect(createJob(capped, input({ companyId: other }))).resolves.toBeTruthy();
            // Nor do finished ones: a one-time job that has had its run is
            // history, not a job that can still fire.
            await expect(createJob(capped, input({ companyId: other }))).rejects.toBeInstanceOf(
                SchedulerStateError
            );
            await ctx.handle.client`
                UPDATE pdr_ai_v2_scheduler_jobs
                SET status = 'completed', next_run_at = NULL, completed_at = now()
                WHERE company_id = ${other.toString()} AND status = 'active'`;
            for (let i = 0; i < 3; i++) {
                await expect(createJob(capped, input({ companyId: other }))).resolves.toBeTruthy();
            }
            // Paused jobs can be resumed, so they still count.
            const [toPause] = await listJobs(capped, { companyId: other, status: "active" });
            await pauseJob(capped, other, toPause!.id);
            await expect(createJob(capped, input({ companyId: other }))).rejects.toThrow(
                "This workspace already has 3 active or paused scheduled jobs"
            );
        } finally {
            await ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE id = ${other.toString()}`;
        }
    });
});
