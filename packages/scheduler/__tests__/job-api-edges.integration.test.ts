/**
 * The jobs and run-now API at its edges, against a real Postgres.
 *
 * Each block is something an adversarial review of the service found a subapp
 * or an operator could ask of a job and get the wrong thing back. The
 * review's ids for the findings are in brackets.
 *
 * - A one-time job that has completed can be run again by hand, and stays
 *   completed [life02, cont02].
 * - Run-now checks its input and its instant, the run listing checks its
 *   arguments, and a NUL character is taken out of what is stored instead of
 *   failing the write [life08, exec06, cont07].
 * - Saving an interval job with the start it already has drops no slot
 *   [life06, cont09].
 * - `ensure` returns a job that exists even when the workspace is at its job
 *   limit [life07, cont08], and the limit holds when creations race [life12].
 * - A job row this build cannot read can still be shown, listed, paused,
 *   archived and given a new schedule [cont05].
 *
 * Six of the tests are gaps the first round of fixes left open, closed since:
 * an input that is an object only in JavaScript, a null cancel reason, a key
 * named `__proto__`, a NUL in a job's owner, the job listing's `afterId`, and
 * two overlapping `ensure` calls with one place left.
 *
 * The last blocks hold the service to how those gaps were closed, call by
 * call: an id or a workspace that could not name a row is refused by name
 * before the database is asked; a cancel reason is text or nothing; a lookup
 * that could never match is answered "no such job"; an input is judged as the
 * JSON it would be stored as, wherever it comes in; `ensure` meets an archive
 * of its key; and a job's owner is cleaned like any other text. Three tests
 * that were written while a gap was still open say what used to happen.
 *
 * The clock is in 2007, which no other suite uses, and every test's jobs are
 * deleted when it ends: the tick and the reconciler look at every row in the
 * database, so a job left due by one test would be taken by the next one's
 * pass.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ValidationError } from "@launchstack/runtime";

import { findJob, listAllJobs } from "../src/admin";
import { builtinWorkflows } from "../src/builtin";
import type { SchedulerLimits } from "../src/config";
import { InvalidScheduleError, SchedulerNotFoundError, SchedulerStateError } from "../src/errors";
import {
    archiveJob,
    getJob,
    listJobs,
    pauseJob,
    resumeJob,
    updateJob,
    type CreateJobInput,
} from "../src/jobs";
import type { SchedulerDeps } from "../src/ports";
import type { SchedulerJob } from "../src/records";
import { listRuns, type ListRunsInput } from "../src/runs";
import type { ScheduleSpec } from "../src/schedule";
import { createScheduler, type Scheduler } from "../src/service";
import { recordingPublisher } from "../src/testing";
import { runSchedulerTick } from "../src/tick";
import type { JsonObject, JsonValue } from "../src/types";
import { createWorkflowRegistry, defineWorkflow } from "../src/workflow";

import {
    COMPANY_PREFIX,
    TEST_DATABASE_URL,
    createCompany,
    dispatchesOfRun,
    iso,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

// An idle run of this file takes about two seconds. With the database busy
// under other suites it has taken a hundred times that, and a test that runs
// out of time carries on behind the next one, creating jobs among that one's.
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LIVE = ["queued", "running", "waiting_for_children"];
const NUL = String.fromCharCode(0);

/** What `edges/echo` was handed as its input, run by run. */
const handed: unknown[] = [];

/**
 * A workflow with no input schema and no model: whatever a run carries as its
 * input is what its first phase sees, and what it hands back as the result.
 */
const echoWorkflow = defineWorkflow({
    subapp: "edges",
    name: "echo",
    version: "1",
    async plan(context) {
        handed.push(context.input);
        return { kind: "result", result: { input: context.input } };
    },
    async runChild() {
        return null;
    },
    async synthesize() {
        return null;
    },
});

/**
 * JSON with a key named `__proto__`: an ordinary key once parsed, and the one
 * a copy made by assigning key after key loses.
 */
const withProtoKey = () => JSON.parse('{"keep": 1, "__proto__": {"limit": 9999}}') as JsonObject;
/** That value as Postgres writes a jsonb out. */
const PROTO_KEY_AS_STORED = '{"keep": 1, "__proto__": {"limit": 9999}}';

/** What `edges/odd-keys` handed its child as that task's own input, run by run. */
const handedToChild: JsonObject[] = [];

/**
 * A workflow whose plan gives its one child an input with such a key, and
 * whose child hands the same back as its result.
 */
const oddKeysWorkflow = defineWorkflow({
    subapp: "edges",
    name: "odd-keys",
    version: "1",
    plan: async () => ({
        kind: "delegate",
        tasks: [
            { id: "only", title: "Only", instructions: "Hand it back.", input: withProtoKey() },
        ],
    }),
    async runChild(_context, task) {
        handedToChild.push(task.input);
        return withProtoKey();
    },
    synthesize: async (_context, outcomes) => ({ from: outcomes.map(outcome => outcome.result) }),
});

/** An object in JavaScript with more to it than JSON writes out. */
class Brief {
    goal = "Prepare Thursday";
    parts = 2;
    #draft = "kept to itself";

    get title(): string {
        return `${this.goal} (${this.#draft})`;
    }
}

/**
 * A value nested `levels` deep, lists and objects by turns: what a parse tree
 * or a linked structure looks like as JSON.
 */
function nested(levels: number, leaf: string): JsonValue {
    let value: JsonValue = leaf;
    for (let level = 0; level < levels; level++) value = level % 2 === 0 ? [value] : { in: value };
    return value;
}

/** A value's size as the service measures it: bytes of its JSON text. */
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** A promise's outcome as a value, so that one left pending for a while never rejects unheard. */
const settled = <T>(promise: Promise<T>): Promise<Settled<T>> =>
    promise.then(
        value => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error })
    );

describe.skipIf(!TEST_DATABASE_URL)("the jobs and run-now API at its edges (integration)", () => {
    let ctx: TestContext;
    let scheduler: Scheduler;
    let publisher: ReturnType<typeof recordingPublisher>;
    let tokens = 0;
    const registry = createWorkflowRegistry([...builtinWorkflows, echoWorkflow, oddKeysWorkflow]);

    beforeAll(async () => {
        ctx = await openTestContext("job-api-edges", { now: "2007-01-01T00:00:00.000Z" });
        publisher = recordingPublisher();
        scheduler = createScheduler({ db: ctx.handle.db, clock: ctx.clock, registry, publisher });
    });
    afterEach(async () => {
        if (!ctx) return;
        await ctx.handle.client`
            DELETE FROM pdr_ai_v2_scheduler_jobs WHERE company_id = ${ctx.companyId.toString()}`;
    });
    afterAll(async () => {
        await ctx?.close();
    });

    /** The same service under other limits, as a deployment that set them would run it. */
    const withLimits = (limits: Partial<SchedulerLimits>) =>
        createScheduler({
            db: ctx.handle.db,
            clock: ctx.clock,
            registry,
            publisher: recordingPublisher(),
            config: { limits },
        });

    /** A job on the built-in no-model workflow; with no children it finishes in its first phase. */
    const smoke = (overrides: Partial<CreateJobInput> = {}): CreateJobInput => ({
        companyId: ctx.companyId,
        subapp: "scheduler",
        workflow: "smoke",
        name: "Edge case",
        schedule: { kind: "interval", everySeconds: 3600 },
        input: { children: 0 },
        ...overrides,
    });

    /** Carry a queued run to its end, as the Inngest functions would. */
    async function carryOut(runId: number): Promise<void> {
        const claimToken = `edges-claim-${++tokens}`;
        const claim = await scheduler.executor.claim({ runId, claimToken });
        if (claim.state !== "claimed") return;
        const plan = await scheduler.executor.plan({ runId, claimToken });
        if (plan.state !== "delegated") return;
        for (const child of plan.children) {
            const childToken = `${claimToken}-child-${child.taskId}`;
            const claimed = await scheduler.executor.claimChild({
                taskId: child.taskId,
                claimToken: childToken,
            });
            if (claimed.state === "claimed") {
                await scheduler.executor.executeChild({
                    taskId: child.taskId,
                    claimToken: childToken,
                });
            }
        }
        await scheduler.executor.finish({ runId, claimToken });
    }

    /** A job, and a run with its children, as they stand. */
    const theJob = async (jobId: number) => (await scheduler.jobs.get(ctx.companyId, jobId))!;
    const theRun = async (runId: number) => (await scheduler.runs.get(ctx.companyId, runId))!;
    const slotsOf = async (jobId: number) =>
        (await runsOfJob(ctx, jobId)).map(run => [
            iso(run.scheduled_instant),
            run.status,
            run.trigger,
        ]);

    /** A second workspace, for a test that needs one. The test deletes it. */
    async function secondWorkspace(): Promise<bigint> {
        const label = "job-api-edges-other";
        await ctx.handle.client`
            DELETE FROM pdr_ai_v2_company WHERE name = ${COMPANY_PREFIX + label}`;
        return createCompany(ctx.handle, label);
    }
    const dropWorkspace = (companyId: bigint) =>
        ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE id = ${companyId.toString()}`;

    /**
     * How many of this database's sessions are waiting for a lock, as Postgres
     * reports it: for the lock that lets one creation at a time into a
     * workspace, and for anything else (here, a row).
     */
    async function waitingSessions(): Promise<{ onCreationLock: number; onRows: number }> {
        const [row] = await ctx.handle.client`
            SELECT count(*) FILTER (WHERE wait_event = 'advisory')::int AS advisory,
                   count(*) FILTER (WHERE wait_event <> 'advisory')::int AS other
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND backend_type = 'client backend'
              AND wait_event_type = 'Lock'`;
        return { onCreationLock: Number(row!.advisory), onRows: Number(row!.other) };
    }

    /**
     * Look, a couple of hundred times at most (two seconds, on an idle
     * machine), until exactly these sessions are waiting; fail with what was
     * seen instead.
     */
    async function untilWaiting(expected: { onCreationLock: number; onRows: number }) {
        let seen = await waitingSessions();
        for (let tries = 0; tries < 200; tries++) {
            if (
                seen.onCreationLock === expected.onCreationLock &&
                seen.onRows === expected.onRows
            ) {
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 10));
            seen = await waitingSessions();
        }
        expect(seen).toEqual(expected);
    }

    /**
     * Another session takes the workspace's row and keeps it until `release`.
     * A creation in that workspace then gets as far as inserting its job,
     * whose foreign key needs the row, and waits there: a creation caught in
     * the middle for as long as a test needs it to be.
     */
    async function holdWorkspaceRow(companyId: bigint): Promise<{ release(): Promise<void> }> {
        let letGo!: () => void;
        const untilReleased = new Promise<void>(resolve => {
            letGo = resolve;
        });
        let taken!: () => void;
        const holding = new Promise<void>(resolve => {
            taken = resolve;
        });
        const session = ctx.handle.client.begin(async tx => {
            await tx`
                SELECT id FROM pdr_ai_v2_company WHERE id = ${companyId.toString()} FOR UPDATE`;
            taken();
            await untilReleased;
        });
        await Promise.race([holding, session]);
        return {
            async release() {
                letGo();
                await session;
            },
        };
    }

    /**
     * Another session takes a job's row and keeps it until `release`: whatever
     * else needs to change that job waits for as long as a test needs it to.
     */
    async function holdJobRow(jobId: number): Promise<{ release(): Promise<void> }> {
        let letGo!: () => void;
        const untilReleased = new Promise<void>(resolve => {
            letGo = resolve;
        });
        let taken!: () => void;
        const holding = new Promise<void>(resolve => {
            taken = resolve;
        });
        const session = ctx.handle.client.begin(async tx => {
            await tx`SELECT id FROM pdr_ai_v2_scheduler_jobs WHERE id = ${jobId} FOR UPDATE`;
            taken();
            await untilReleased;
        });
        await Promise.race([holding, session]);
        return {
            async release() {
                letGo();
                await session;
            },
        };
    }

    // ── Run-now on a job that has completed [life02, cont02] ────────────────────

    describe("running a completed one-time job again", () => {
        /**
         * Three ways a one-time job comes to be completed without its work
         * done. Each leaves the clock just after the job completed.
         */
        const completedOneTimeJob = {
            "whose run failed": async (slot: Date) => {
                ctx.clock.set(new Date(slot.getTime() - 60_000));
                // The workflow takes eight children at most, so this run fails on its input.
                const job = await scheduler.jobs.create(
                    smoke({ schedule: { kind: "once", at: slot }, input: { children: 99 } })
                );
                ctx.clock.set(new Date(slot.getTime() + 1000));
                await scheduler.tick({ drain: false });
                const [run] = await runsOfJob(ctx, job.id);
                await carryOut(run!.id);
                return job;
            },
            "whose slot was skipped": async (slot: Date) => {
                ctx.clock.set(new Date(slot.getTime() - 60_000));
                const job = await scheduler.jobs.create(
                    smoke({ schedule: { kind: "once", at: slot }, missedRunPolicy: "skip" })
                );
                // The worker was down across the instant and is back five minutes late.
                ctx.clock.set(new Date(slot.getTime() + 300_000));
                await scheduler.tick({ drain: false });
                return job;
            },
            "whose run nobody picked up": async (slot: Date) => {
                ctx.clock.set(new Date(slot.getTime() - 60_000));
                const job = await scheduler.jobs.create(
                    smoke({ schedule: { kind: "once", at: slot } })
                );
                ctx.clock.set(new Date(slot.getTime() + 1000));
                await scheduler.tick({ drain: false });
                // A day goes by with no worker to take the run; the reconciler gives it up.
                ctx.clock.advance(DAY + 60_000);
                await scheduler.reconcile({ drain: false });
                return job;
            },
        };

        it.each([
            ["whose run failed", "failed", "invalid_input"],
            ["whose slot was skipped", "skipped", "missed"],
            ["whose run nobody picked up", "failed", "never_started"],
        ] as const)(
            "a one-time job %s can be run again by hand, and stays completed",
            async (way, slotStatus, slotError) => {
                const slot = new Date("2007-02-05T09:00:00.000Z");
                const job = await completedOneTimeJob[way](slot);
                const completed = await theJob(job.id);
                expect(completed).toMatchObject({ status: "completed", nextRunAt: null });
                expect(completed.completedAt).toBeInstanceOf(Date);
                const [slotRun] = await runsOfJob(ctx, job.id);
                expect(slotRun).toMatchObject({
                    status: slotStatus,
                    error_code: slotError,
                    trigger: "schedule",
                });

                // The runbook's remedy, called as the operator CLI calls it: the
                // run is queued here and the worker's next pass sends it.
                ctx.clock.advance(600_000);
                const again = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                });
                expect(again.created).toBe(true);
                expect(again.run).toMatchObject({
                    jobId: job.id,
                    status: "queued",
                    trigger: "manual",
                    scheduledInstant: ctx.clock.now(),
                });
                expect(
                    (await dispatchesOfRun(ctx, again.run.id)).map(dispatch => dispatch.status)
                ).toEqual(["pending"]);
                // The job is not armed again by it: its row is exactly as it was.
                expect(await theJob(job.id)).toEqual(completed);

                // A run started by hand that fails leaves the job completed…
                ctx.clock.advance(1000);
                const failing = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                    input: { children: 99 },
                });
                await carryOut(failing.run.id);
                expect(await theRun(failing.run.id)).toMatchObject({
                    status: "failed",
                    errorCode: "invalid_input",
                });
                expect(await theJob(job.id)).toEqual(completed);
                // …and so does one that succeeds, which is the job's work done after all.
                ctx.clock.advance(1000);
                const passing = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                    input: { children: 0, note: "by hand" },
                });
                await carryOut(passing.run.id);
                expect(await theRun(passing.run.id)).toMatchObject({
                    status: "succeeded",
                    result: { ok: true, note: "by hand" },
                });
                expect(await theJob(job.id)).toEqual(completed);

                // Run-now for the job's own instant names a slot that has its
                // run: that run comes back, and no second one is made.
                const own = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                    at: slot,
                    deliver: false,
                });
                expect(own.created).toBe(false);
                expect(own.run).toMatchObject({
                    id: slotRun!.id,
                    status: slotStatus,
                    trigger: "schedule",
                });
                expect((await runsOfJob(ctx, job.id)).map(run => run.trigger)).toEqual([
                    "schedule",
                    "manual",
                    "manual",
                    "manual",
                ]);

                // It is still a finished job: it cannot be resumed or moved.
                await expect(scheduler.jobs.resume(ctx.companyId, job.id)).rejects.toBeInstanceOf(
                    SchedulerStateError
                );
                await expect(
                    scheduler.jobs.update(ctx.companyId, job.id, {
                        schedule: { kind: "once", at: new Date(slot.getTime() + DAY) },
                    })
                ).rejects.toBeInstanceOf(SchedulerStateError);
            }
        );

        it("sends the run to Inngest at once unless told not to", async () => {
            const job = await completedOneTimeJob["whose slot was skipped"](
                new Date("2007-02-06T09:00:00.000Z")
            );
            ctx.clock.advance(60_000);
            const again = await scheduler.jobs.runNow(ctx.companyId, job.id);
            expect(again.created).toBe(true);
            expect(publisher.published.filter(message => message.runId === again.run.id)).toEqual([
                expect.objectContaining({ companyId: ctx.companyId, generation: 0 }),
            ]);
            expect(
                (await dispatchesOfRun(ctx, again.run.id)).map(dispatch => dispatch.status)
            ).toEqual(["sent"]);
            expect((await theJob(job.id)).status).toBe("completed");
        });

        it("refuses an archived job, whether or not it had completed first", async () => {
            ctx.clock.set("2007-02-07T08:00:00.000Z");
            const never = await scheduler.jobs.create(
                smoke({ schedule: { kind: "once", at: new Date("2007-02-08T09:00:00.000Z") } })
            );
            await scheduler.jobs.archive(ctx.companyId, never.id);
            const done = await completedOneTimeJob["whose run failed"](
                new Date("2007-02-07T09:00:00.000Z")
            );
            await scheduler.jobs.archive(ctx.companyId, done.id);

            for (const job of [never, done]) {
                const attempt = scheduler.jobs.runNow(ctx.companyId, job.id, { deliver: false });
                await expect(attempt).rejects.toBeInstanceOf(SchedulerStateError);
                await expect(attempt).rejects.toThrow(/archived job cannot be run/);
            }
            expect(await runsOfJob(ctx, never.id)).toEqual([]);
            expect((await runsOfJob(ctx, done.id)).map(run => run.trigger)).toEqual(["schedule"]);
        });

        /**
         * The rules lifecycle-sweep.integration.test.ts holds every sequence
         * to, asked of one job: what its end state breaks, in that suite's words.
         */
        async function brokenRules(jobId: number): Promise<string[]> {
            const job = await theJob(jobId);
            const runs = await scheduler.runs.list({
                companyId: ctx.companyId,
                jobId,
                limit: 200,
            });
            const broken: string[] = [];
            const alive = runs.filter(run => LIVE.includes(run.status));
            if (alive.length > 0) {
                broken.push(`a run is still ${alive.map(run => run.status).join(", ")}`);
            }
            const [left] = await ctx.handle.client`
                SELECT
                    (SELECT count(*)::int FROM pdr_ai_v2_scheduler_child_tasks c
                       JOIN pdr_ai_v2_scheduler_runs r ON r.id = c.run_id
                      WHERE r.job_id = ${jobId} AND c.status IN ('pending', 'running')) AS children,
                    (SELECT count(*)::int FROM pdr_ai_v2_scheduler_dispatches d
                       JOIN pdr_ai_v2_scheduler_runs r ON r.id = d.run_id
                      WHERE r.job_id = ${jobId} AND d.status = 'pending') AS dispatches`;
            if (Number(left!.children) > 0) broken.push("a child task is still pending or running");
            if (Number(left!.dispatches) > 0) broken.push("a dispatch is still pending");
            const slots = runs.map(run => run.scheduledInstant.getTime());
            if (new Set(slots).size !== slots.length) broken.push("a slot has two runs");
            if (job.status === "completed" && job.nextRunAt !== null) {
                broken.push("a completed job still has a next slot");
            }
            if (job.schedule.kind === "once") {
                const at = job.schedule.at.getTime();
                if ((job.status === "active" || job.status === "paused") && !job.nextRunAt) {
                    broken.push(`a one-time job is left ${job.status} with no next slot`);
                }
                if (
                    job.status === "completed" &&
                    !runs.some(
                        run => run.scheduledInstant.getTime() === at && !LIVE.includes(run.status)
                    )
                ) {
                    broken.push("a one-time job is completed with no finished run in its slot");
                }
            }
            return broken;
        }

        it("keeps the rules of the lifecycle sweep: nothing left alive, one run a slot, the job as it was", async () => {
            const failed = await completedOneTimeJob["whose run failed"](
                new Date("2007-02-12T09:00:00.000Z")
            );
            const skipped = await completedOneTimeJob["whose slot was skipped"](
                new Date("2007-02-12T10:00:00.000Z")
            );
            const lost = await completedOneTimeJob["whose run nobody picked up"](
                new Date("2007-02-12T11:00:00.000Z")
            );
            const jobs = [failed, skipped, lost];
            const before = await Promise.all(jobs.map(job => theJob(job.id)));
            expect(before.map(job => job.status)).toEqual(["completed", "completed", "completed"]);

            // Each is run again by hand. One run delegates and its children do
            // their work; one is never picked up by any worker; one is
            // cancelled while it waits for its children.
            ctx.clock.advance(60_000);
            const worked = await scheduler.jobs.runNow(ctx.companyId, failed.id, {
                input: { children: 2 },
            });
            const ignored = await scheduler.jobs.runNow(ctx.companyId, skipped.id);
            const calledOff = await scheduler.jobs.runNow(ctx.companyId, lost.id, {
                input: { children: 2 },
            });
            await carryOut(worked.run.id);
            const claimToken = "edges-claim-called-off";
            await scheduler.executor.claim({ runId: calledOff.run.id, claimToken });
            const plan = await scheduler.executor.plan({ runId: calledOff.run.id, claimToken });
            expect(plan.state).toBe("delegated");
            await scheduler.runs.cancel(ctx.companyId, calledOff.run.id, "not needed after all");

            // Five days of the loop's passes: slots, sends, rescues.
            for (const step of [5000, 600_000, HOUR, DAY, 4 * DAY]) {
                ctx.clock.advance(step);
                await scheduler.tick();
                await scheduler.reconcile();
            }

            const workedRun = await theRun(worked.run.id);
            expect(workedRun.status).toBe("succeeded");
            expect(workedRun.children.map(child => child.status)).toEqual([
                "succeeded",
                "succeeded",
            ]);
            // The run nobody picked up was given up after a day, as any run is.
            expect(await theRun(ignored.run.id)).toMatchObject({
                status: "failed",
                errorCode: "never_started",
            });
            const cancelledRun = await theRun(calledOff.run.id);
            expect(cancelledRun.status).toBe("cancelled");
            expect(cancelledRun.children.map(child => child.status)).toEqual([
                "cancelled",
                "cancelled",
            ]);

            for (const [index, job] of jobs.entries()) {
                expect(await brokenRules(job.id)).toEqual([]);
                expect(await theJob(job.id)).toEqual(before[index]);
            }
        });
    });

    // ── What run-now and the run listing accept [life08, exec06, cont07] ────────

    describe("what run-now is given", () => {
        const echoJob = (overrides: Partial<CreateJobInput> = {}) =>
            scheduler.jobs.create(
                smoke({
                    subapp: "edges",
                    workflow: "echo",
                    input: { from: "the job" },
                    ...overrides,
                })
            );

        it.each([
            ["an array", ["a", "b"]],
            ["a bare string", "tomorrow's agenda"],
            ["a number", 7],
            ["true", true],
            ["null", null],
        ])("refuses an input that is %s, and creates no run", async (_label, input) => {
            ctx.clock.set("2007-03-01T12:00:00.000Z");
            const job = await echoJob();
            const attempt = scheduler.jobs.runNow(ctx.companyId, job.id, {
                deliver: false,
                input: input as unknown as JsonObject,
            });
            await expect(attempt).rejects.toBeInstanceOf(ValidationError);
            await expect(attempt).rejects.toMatchObject({
                field: "input",
                message: "input must be a JSON object",
            });
            expect(await runsOfJob(ctx, job.id)).toEqual([]);
        });

        it("refuses an input that is not JSON at all", async () => {
            ctx.clock.set("2007-03-01T13:00:00.000Z");
            const job = await echoJob();
            const circular: Record<string, unknown> = { name: "loop" };
            circular.self = circular;
            for (const input of [circular, { count: 1n }]) {
                await expect(
                    scheduler.jobs.runNow(ctx.companyId, job.id, {
                        deliver: false,
                        input: input as unknown as JsonObject,
                    })
                ).rejects.toMatchObject({ name: "ValidationError", field: "input" });
            }
            expect(await runsOfJob(ctx, job.id)).toEqual([]);
        });

        it("holds a run's input to the size a job's input is held to, counted in bytes", async () => {
            ctx.clock.set("2007-03-02T12:00:00.000Z");
            const limit = scheduler.config.limits.maxInputBytes;
            const job = await echoJob();
            // `{"blob":"…"}` is eleven bytes around the text.
            const atLimit = { blob: "x".repeat(limit - 11) };
            const oneOver = { blob: "x".repeat(limit - 10) };
            // Fewer characters than the limit, more bytes: each é is two.
            const wideOver = { blob: "é".repeat((limit - 10) / 2) };
            const wideAtLimit = { blob: "é".repeat((limit - 12) / 2) + "x" };
            expect([atLimit, oneOver, wideOver, wideAtLimit].map(jsonBytes)).toEqual([
                limit,
                limit + 1,
                limit + 1,
                limit,
            ]);
            expect(wideOver.blob.length).toBeLessThan(limit / 2);

            for (const tooBig of [oneOver, wideOver, { blob: "x".repeat(2_000_000) }]) {
                const attempt = scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                    input: tooBig,
                });
                await expect(attempt).rejects.toBeInstanceOf(ValidationError);
                await expect(attempt).rejects.toMatchObject({ field: "input" });
                await expect(attempt).rejects.toThrow(`input is larger than ${limit} bytes`);
                // The same answer a job's own input gets.
                await expect(
                    scheduler.jobs.update(ctx.companyId, job.id, { input: tooBig })
                ).rejects.toBeInstanceOf(ValidationError);
            }
            expect(await runsOfJob(ctx, job.id)).toEqual([]);

            for (const fits of [atLimit, wideAtLimit]) {
                ctx.clock.advance(1000);
                const started = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                    input: fits,
                });
                expect(started.created).toBe(true);
                expect(started.run.input).toEqual(fits);
                await expect(
                    scheduler.jobs.update(ctx.companyId, job.id, { input: fits })
                ).resolves.toMatchObject({ input: fits });
            }
        });

        it("stores a valid input on the run, which is what the workflow is handed; the job keeps its own", async () => {
            ctx.clock.set("2007-03-03T12:00:00.000Z");
            const job = await echoJob();
            const forThisRun = { goal: "this run only", depth: 2, parts: [1, "two", null] };
            const started = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                deliver: false,
                input: forThisRun,
            });
            expect(started.created).toBe(true);
            expect(started.run.input).toEqual(forThisRun);
            const [stored] = await ctx.handle.client`
                SELECT jsonb_typeof(input) AS kind, input
                FROM pdr_ai_v2_scheduler_runs WHERE id = ${started.run.id}`;
            expect(stored).toMatchObject({ kind: "object", input: forThisRun });

            await carryOut(started.run.id);
            expect(handed.at(-1)).toEqual(forThisRun);
            expect(await theRun(started.run.id)).toMatchObject({
                status: "succeeded",
                input: forThisRun,
                result: { input: forThisRun },
            });

            // The job's own input is untouched, and is what a run started
            // without one carries.
            expect((await theJob(job.id)).input).toEqual({ from: "the job" });
            ctx.clock.advance(1000);
            const plain = await scheduler.jobs.runNow(ctx.companyId, job.id, { deliver: false });
            expect(plain.run.input).toEqual({ from: "the job" });
        });

        it.each([
            ["a string", "2007-03-04T12:00:00.000Z", "at must be a valid date"],
            ["a number of milliseconds", Date.UTC(2007, 2, 4, 12), "at must be a valid date"],
            ["an invalid date", new Date("tomorrow"), "at must be a valid date"],
            [
                "the last millisecond of 1999",
                new Date(Date.UTC(2000, 0, 1) - 1),
                "at must be between 2000 and 2200",
            ],
            [
                "a millisecond into 2200",
                new Date(Date.UTC(2200, 0, 1) + 1),
                "at must be between 2000 and 2200",
            ],
            [
                "a year Postgres cannot keep with a time zone",
                new Date(Date.UTC(-4800, 0, 1)),
                "at must be between 2000 and 2200",
            ],
        ])("refuses an instant that is %s, and creates no run", async (_label, at, message) => {
            ctx.clock.set("2007-03-04T12:00:00.000Z");
            const job = await echoJob();
            const attempt = scheduler.jobs.runNow(ctx.companyId, job.id, {
                deliver: false,
                at: at as unknown as Date,
            });
            await expect(attempt).rejects.toBeInstanceOf(ValidationError);
            await expect(attempt).rejects.toMatchObject({ field: "at", message });
            expect(await runsOfJob(ctx, job.id)).toEqual([]);
        });

        it("takes the first and the last instant a one-time job may have", async () => {
            ctx.clock.set("2007-03-05T12:00:00.000Z");
            const job = await echoJob();
            for (const at of [new Date(Date.UTC(2000, 0, 1)), new Date(Date.UTC(2200, 0, 1))]) {
                const started = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                    at,
                });
                expect(started.created).toBe(true);
                expect(started.run.scheduledInstant).toEqual(at);
                // The instant names the slot: the same call again is the same run.
                const repeated = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                    at,
                });
                expect(repeated).toMatchObject({ created: false, run: { id: started.run.id } });
                // A one-time schedule is held to the same two bounds.
                await expect(
                    scheduler.jobs.create(smoke({ schedule: { kind: "once", at }, paused: true }))
                ).resolves.toMatchObject({ nextRunAt: at });
            }
            expect(await slotsOf(job.id)).toEqual([
                ["2000-01-01T00:00:00.000Z", "queued", "manual"],
                ["2200-01-01T00:00:00.000Z", "queued", "manual"],
            ]);
        });

        it("the run listing checks its limit, status and ids, and says which was wrong", async () => {
            ctx.clock.set("2007-03-06T12:00:00.000Z");
            const job = await echoJob();
            const runIds: number[] = [];
            for (let i = 0; i < 3; i++) {
                ctx.clock.advance(1000);
                const started = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                });
                runIds.push(started.run.id);
            }
            const list = (input: Record<string, unknown>) =>
                scheduler.runs.list({ companyId: ctx.companyId, ...input } as ListRunsInput);
            const newestFirst = [...runIds].reverse();

            // A limit of NaN used to read every row of the workspace.
            for (const limit of [Number.NaN, 0, 201, 1.5, -1, Number.POSITIVE_INFINITY, "10"]) {
                const attempt = list({ limit });
                await expect(attempt).rejects.toBeInstanceOf(ValidationError);
                await expect(attempt).rejects.toMatchObject({
                    field: "limit",
                    message: "limit must be a whole number between 1 and 200",
                });
            }
            expect((await list({ limit: 1 })).map(run => run.id)).toEqual([newestFirst[0]]);
            expect((await list({ limit: 200 })).map(run => run.id)).toEqual(newestFirst);
            expect((await list({})).map(run => run.id)).toEqual(newestFirst);

            const badStatus = list({ status: "done" });
            await expect(badStatus).rejects.toBeInstanceOf(ValidationError);
            await expect(badStatus).rejects.toMatchObject({ field: "status" });
            expect(await list({ status: "succeeded" })).toEqual([]);
            expect((await list({ status: "queued" })).map(run => run.id)).toEqual(newestFirst);

            for (const field of ["jobId", "beforeId"]) {
                for (const value of [Number.NaN, 1.5, Number.POSITIVE_INFINITY, 2 ** 53, "7"]) {
                    const attempt = list({ [field]: value });
                    await expect(attempt).rejects.toBeInstanceOf(ValidationError);
                    await expect(attempt).rejects.toMatchObject({
                        field,
                        message: `${field} must be a whole number`,
                    });
                }
            }
            expect((await list({ jobId: job.id })).map(run => run.id)).toEqual(newestFirst);
            expect((await list({ beforeId: runIds[2] })).map(run => run.id)).toEqual([
                runIds[1],
                runIds[0],
            ]);
            expect(await list({ beforeId: runIds[0] })).toEqual([]);
        });

        it("takes a NUL character, or half a surrogate pair, out of an input rather than failing the write", async () => {
            ctx.clock.set("2007-03-07T12:00:00.000Z");
            const job = await echoJob();
            const started = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                deliver: false,
                input: {
                    text: `lifted${NUL} from a PDF`,
                    [`key${NUL}name`]: [`a${NUL}`, { deep: `${NUL}x` }],
                    cut: "half \ud83d of a pair",
                },
            });
            const cleaned = {
                text: "lifted from a PDF",
                keyname: ["a", { deep: "x" }],
                cut: "half \ufffd of a pair",
            };
            expect(started.created).toBe(true);
            expect(started.run.input).toEqual(cleaned);
            const [stored] = await ctx.handle.client`
                SELECT input FROM pdr_ai_v2_scheduler_runs WHERE id = ${started.run.id}`;
            expect(stored!.input).toEqual(cleaned);

            // The same for a job's own input, when it is created and when it is changed.
            const created = await echoJob({ input: { note: `a${NUL}b` } });
            expect(created.input).toEqual({ note: "ab" });
            const changed = await scheduler.jobs.update(ctx.companyId, created.id, {
                input: { note: `c${NUL}d` },
            });
            expect(changed.input).toEqual({ note: "cd" });
        });

        it("takes a NUL character out of a job's name", async () => {
            ctx.clock.set("2007-03-08T12:00:00.000Z");
            const job = await echoJob({ name: `Weekly${NUL} check` });
            expect(job.name).toBe("Weekly check");
            const renamed = await scheduler.jobs.update(ctx.companyId, job.id, {
                name: `Monthly${NUL} check`,
            });
            expect(renamed.name).toBe("Monthly check");
            expect((await theJob(job.id)).name).toBe("Monthly check");
            // A name of nothing else is no name.
            await expect(echoJob({ name: `${NUL}${NUL}` })).rejects.toBeInstanceOf(ValidationError);
        });

        it("takes a NUL character out of a cancel reason, and the run is cancelled", async () => {
            ctx.clock.set("2007-03-09T12:00:00.000Z");
            const job = await echoJob();
            const started = await scheduler.jobs.runNow(ctx.companyId, job.id, { deliver: false });
            // This used to fail in the database and leave the run queued.
            const result = await scheduler.runs.cancel(
                ctx.companyId,
                started.run.id,
                `no longer${NUL} needed`
            );
            expect(result.cancelled).toBe(true);
            expect(result.run).toMatchObject({
                status: "cancelled",
                errorMessage: "no longer needed",
            });
            expect(await theRun(started.run.id)).toMatchObject({
                status: "cancelled",
                errorMessage: "no longer needed",
            });

            // A reason of nothing else is no reason: the default stands.
            ctx.clock.advance(1000);
            const second = await scheduler.jobs.runNow(ctx.companyId, job.id, { deliver: false });
            const bare = await scheduler.runs.cancel(ctx.companyId, second.run.id, NUL);
            expect(bare.run).toMatchObject({ status: "cancelled", errorMessage: "Cancelled" });
        });

        // [life08, exec06, cont07] The check has to look at what the value is
        // as JSON, not only at the value it was given. A Date is an object in
        // JavaScript and a string in JSON, and so is anything else with a
        // `toJSON` of its own (a URL; an object whose `toJSON` returns an
        // array). Such an input used to be stored as a jsonb string or array,
        // and a workflow with no input schema was handed it.
        it("refuses an input that is an object in JavaScript and not one as JSON", async () => {
            ctx.clock.set("2007-03-10T12:00:00.000Z");
            const job = await echoJob();
            await expect(
                scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                    input: new Date("2007-03-10T00:00:00.000Z") as unknown as JsonObject,
                })
            ).rejects.toBeInstanceOf(ValidationError);
        });

        // A null reason (a JSON body that leaves it empty) is no reason. For a
        // while it was turned into text like any other value and recorded as
        // the word "null".
        it("takes a reason of null as no reason, or refuses it by name", async () => {
            ctx.clock.set("2007-03-09T18:00:00.000Z");
            const job = await echoJob();
            const started = await scheduler.jobs.runNow(ctx.companyId, job.id, { deliver: false });
            const outcome = await settled(
                scheduler.runs.cancel(ctx.companyId, started.run.id, null as unknown as string)
            );
            if (outcome.ok) expect(outcome.value.run.errorMessage).toBe("Cancelled");
            else expect(outcome.error).toBeInstanceOf(ValidationError);
        });

        // The cleaned copy of an input must not be built by assigning each key
        // in turn: assigning the key `__proto__` sets an object's prototype
        // instead of adding a key, and the key would silently be left out of
        // what is stored. It is stored like any other key.
        it("keeps an input key named __proto__, or refuses it by name", async () => {
            ctx.clock.set("2007-03-10T18:00:00.000Z");
            const job = await echoJob();
            const outcome = await settled(
                scheduler.jobs.runNow(ctx.companyId, job.id, {
                    deliver: false,
                    input: JSON.parse('{"keep": 1, "__proto__": {"limit": 9999}}') as JsonObject,
                })
            );
            if (!outcome.ok) {
                expect(outcome.error).toBeInstanceOf(ValidationError);
                return;
            }
            const [stored] = await ctx.handle.client`
                SELECT input::text AS text
                FROM pdr_ai_v2_scheduler_runs WHERE id = ${outcome.value.run.id}`;
            expect(String(stored!.text)).toContain("__proto__");
        });

        // `createdBy` is cleaned like every other piece of text a job stores;
        // a NUL in it used to fail the insert with the database's own error.
        it("takes a NUL character out of a job's owner, or refuses it by name", async () => {
            ctx.clock.set("2007-03-11T12:00:00.000Z");
            const outcome = await settled(echoJob({ createdBy: `user_test${NUL}_owner` }));
            if (outcome.ok) expect(outcome.value.createdBy).toBe("user_test_owner");
            else expect(outcome.error).toBeInstanceOf(ValidationError);
        });

        // The job listing's `afterId` is checked like the run listing's ids: a
        // value that is not a whole number never reaches the database.
        it("the job listing checks its afterId as the run listing checks its ids", async () => {
            await expect(
                scheduler.jobs.list({ companyId: ctx.companyId, afterId: Number.NaN })
            ).rejects.toBeInstanceOf(ValidationError);
        });
    });

    // ── Saving a schedule again [life06, cont09] ────────────────────────────────

    describe("saving the schedule a job already has", () => {
        const sinceJanuary: ScheduleSpec = {
            kind: "interval",
            everySeconds: 3600,
            startAt: new Date("2007-01-01T00:00:00.000Z"),
        };

        it("an hourly job saved again with the start it was given keeps a slot that is due, and the slot runs", async () => {
            ctx.clock.set("2007-04-02T08:30:00.000Z");
            const saved = await scheduler.jobs.create(smoke({ schedule: sinceJanuary }));
            const leftAlone = await scheduler.jobs.create(smoke({ schedule: sinceJanuary }));
            expect(iso(saved.nextRunAt)).toBe("2007-04-02T09:00:00.000Z");

            // 09:00 has come and the loop's next pass is three seconds off. The
            // subapp saves the job exactly as it created it, as a settings form
            // or a sync at boot does.
            ctx.clock.set("2007-04-02T09:00:02.000Z");
            const again = await scheduler.jobs.update(ctx.companyId, saved.id, {
                schedule: sinceJanuary,
            });
            expect(iso(again.nextRunAt)).toBe("2007-04-02T09:00:00.000Z");

            ctx.clock.set("2007-04-02T09:00:05.000Z");
            await scheduler.tick({ drain: false });
            for (const job of [saved, leftAlone]) {
                expect(await slotsOf(job.id)).toEqual([
                    ["2007-04-02T09:00:00.000Z", "queued", "schedule"],
                ]);
                expect(iso((await theJob(job.id)).nextRunAt)).toBe("2007-04-02T10:00:00.000Z");
            }
        });

        it("the same save while the worker is behind leaves the missed slots to the missed-run policy", async () => {
            ctx.clock.set("2007-04-03T12:30:00.000Z");
            const job = await scheduler.jobs.create(smoke({ schedule: sinceJanuary }));
            expect(iso(job.nextRunAt)).toBe("2007-04-03T13:00:00.000Z");
            // The worker is down from 12:30; 13:00, 14:00 and 15:00 pass.
            ctx.clock.set("2007-04-03T15:30:00.000Z");
            const again = await scheduler.jobs.update(ctx.companyId, job.id, {
                schedule: sinceJanuary,
            });
            expect(iso(again.nextRunAt)).toBe("2007-04-03T13:00:00.000Z");

            ctx.clock.set("2007-04-03T15:30:05.000Z");
            await scheduler.tick({ drain: false });
            // The default policy: the latest missed slot runs and stands for the two before it.
            expect(await runsOfJob(ctx, job.id)).toMatchObject([
                {
                    scheduled_instant: new Date("2007-04-03T15:00:00.000Z"),
                    status: "queued",
                    trigger: "catch_up",
                    missed_slots: 2,
                },
            ]);
            expect(iso((await theJob(job.id)).nextRunAt)).toBe("2007-04-03T16:00:00.000Z");
        });

        // Each row: what is saved over "hourly since January" at 09:00:02,
        // with the 09:00 slot due and not yet taken; where the next slot is
        // afterwards; and whether 09:00 still runs.
        it.each<[string, ScheduleSpec, string, boolean]>([
            ["the same start", sinceJanuary, "2007-04-04T09:00:00.000Z", true],
            [
                "a later start on the same grid, before the slot that is due",
                {
                    kind: "interval",
                    everySeconds: 3600,
                    startAt: new Date("2007-04-04T03:00:00.000Z"),
                },
                "2007-04-04T09:00:00.000Z",
                true,
            ],
            [
                "the slot that is due as the start",
                {
                    kind: "interval",
                    everySeconds: 3600,
                    startAt: new Date("2007-04-04T09:00:00.000Z"),
                },
                "2007-04-04T09:00:00.000Z",
                true,
            ],
            [
                "the same interval with no start",
                { kind: "interval", everySeconds: 3600 },
                "2007-04-04T09:00:00.000Z",
                true,
            ],
            [
                "a start on the same grid that is after the slot that is due",
                {
                    kind: "interval",
                    everySeconds: 3600,
                    startAt: new Date("2007-04-04T11:00:00.000Z"),
                },
                "2007-04-04T11:00:00.000Z",
                false,
            ],
            [
                "a start off the grid",
                {
                    kind: "interval",
                    everySeconds: 3600,
                    startAt: new Date("2007-04-04T08:15:00.000Z"),
                },
                "2007-04-04T09:15:00.000Z",
                false,
            ],
            [
                "a start one millisecond off the grid",
                {
                    kind: "interval",
                    everySeconds: 3600,
                    startAt: new Date("2007-01-01T00:00:00.001Z"),
                },
                "2007-04-04T10:00:00.001Z",
                false,
            ],
            [
                "another interval from the same start",
                {
                    kind: "interval",
                    everySeconds: 1800,
                    startAt: new Date("2007-01-01T00:00:00.000Z"),
                },
                "2007-04-04T09:30:00.000Z",
                false,
            ],
        ])("saving %s over an hourly job", async (_label, schedule, nextSlot, sameSchedule) => {
            ctx.clock.set("2007-04-04T08:30:00.000Z");
            const job = await scheduler.jobs.create(smoke({ schedule: sinceJanuary }));
            expect(iso(job.nextRunAt)).toBe("2007-04-04T09:00:00.000Z");

            ctx.clock.set("2007-04-04T09:00:02.000Z");
            const saved = await scheduler.jobs.update(ctx.companyId, job.id, { schedule });
            expect(iso(saved.nextRunAt)).toBe(nextSlot);

            ctx.clock.set("2007-04-04T09:00:05.000Z");
            await scheduler.tick({ drain: false });
            // The schedule the job already has keeps the due slot; a new one
            // starts from the moment it was saved, and the old slot is gone.
            expect(await slotsOf(job.id)).toEqual(
                sameSchedule ? [["2007-04-04T09:00:00.000Z", "queued", "schedule"]] : []
            );
        });

        it("a cron job, a one-time job and an interval job with no start still keep a due slot when saved again", async () => {
            ctx.clock.set("2007-04-05T08:00:00.000Z");
            const schedules: ScheduleSpec[] = [
                { kind: "cron", expression: "0 * * * *", timezone: "Europe/London" },
                { kind: "once", at: new Date("2007-04-05T09:00:00.000Z") },
                // No start: the first slot is one interval from now, 09:00.
                { kind: "interval", everySeconds: 3600 },
            ];
            const jobs: SchedulerJob[] = [];
            for (const schedule of schedules) {
                jobs.push(await scheduler.jobs.create(smoke({ schedule })));
            }
            expect(jobs.map(job => iso(job.nextRunAt))).toEqual([
                "2007-04-05T09:00:00.000Z",
                "2007-04-05T09:00:00.000Z",
                "2007-04-05T09:00:00.000Z",
            ]);

            ctx.clock.set("2007-04-05T09:00:02.000Z");
            for (const [index, job] of jobs.entries()) {
                const again = await scheduler.jobs.update(ctx.companyId, job.id, {
                    schedule: schedules[index]!,
                });
                expect(iso(again.nextRunAt)).toBe("2007-04-05T09:00:00.000Z");
            }
            ctx.clock.set("2007-04-05T09:00:05.000Z");
            await scheduler.tick({ drain: false });
            for (const job of jobs) {
                expect(await slotsOf(job.id)).toEqual([
                    ["2007-04-05T09:00:00.000Z", "queued", "schedule"],
                ]);
            }
        });

        it("a different cron expression, instant or interval is a new schedule and starts from now", async () => {
            ctx.clock.set("2007-04-06T08:00:00.000Z");
            const cron = await scheduler.jobs.create(
                smoke({ schedule: { kind: "cron", expression: "0 * * * *" } })
            );
            const once = await scheduler.jobs.create(
                smoke({ schedule: { kind: "once", at: new Date("2007-04-06T09:00:00.000Z") } })
            );
            const every = await scheduler.jobs.create(
                smoke({ schedule: { kind: "interval", everySeconds: 3600 } })
            );

            ctx.clock.set("2007-04-06T09:00:02.000Z");
            const moved = await Promise.all([
                scheduler.jobs.update(ctx.companyId, cron.id, {
                    schedule: { kind: "cron", expression: "30 * * * *" },
                }),
                scheduler.jobs.update(ctx.companyId, once.id, {
                    schedule: { kind: "once", at: new Date("2007-04-06T10:00:00.000Z") },
                }),
                scheduler.jobs.update(ctx.companyId, every.id, {
                    schedule: { kind: "interval", everySeconds: 7200 },
                }),
            ]);
            expect(moved.map(job => iso(job.nextRunAt))).toEqual([
                "2007-04-06T09:30:00.000Z",
                "2007-04-06T10:00:00.000Z",
                "2007-04-06T11:00:02.000Z",
            ]);
            ctx.clock.set("2007-04-06T09:00:05.000Z");
            await scheduler.tick({ drain: false });
            for (const job of [cron, once, every]) expect(await slotsOf(job.id)).toEqual([]);
        });

        it("saving a one-time job's instant again after its slot was taken does not arm it a second time", async () => {
            ctx.clock.set("2007-04-07T08:00:00.000Z");
            const at = new Date("2007-04-07T09:00:00.000Z");
            const job = await scheduler.jobs.create(smoke({ schedule: { kind: "once", at } }));
            ctx.clock.set("2007-04-07T09:00:01.000Z");
            await scheduler.tick({ drain: false });
            expect(await theJob(job.id)).toMatchObject({ status: "active", nextRunAt: null });

            const again = await scheduler.jobs.update(ctx.companyId, job.id, {
                schedule: { kind: "once", at },
            });
            expect(again).toMatchObject({ status: "active", nextRunAt: null });
            ctx.clock.advance(5000);
            await scheduler.tick({ drain: false });
            const runs = await runsOfJob(ctx, job.id);
            expect(runs.map(run => run.trigger)).toEqual(["schedule"]);
            await carryOut(runs[0]!.id);
            expect(await theJob(job.id)).toMatchObject({ status: "completed", nextRunAt: null });
        });
    });

    // ── The job limit [life07, cont08, life12] ──────────────────────────────────

    describe("the job limit", () => {
        const keyed = (jobKey: string, overrides: Partial<CreateJobInput> = {}) => ({
            ...smoke({ name: jobKey, ...overrides }),
            jobKey,
        });
        const liveJobs = async (companyId: bigint) => {
            const [row] = await ctx.handle.client`
                SELECT count(*)::int AS jobs FROM pdr_ai_v2_scheduler_jobs
                WHERE company_id = ${companyId.toString()} AND status IN ('active', 'paused')`;
            return Number(row!.jobs);
        };
        const refusedAtLimit = (limit: number) =>
            `This workspace already has ${limit} active or paused scheduled jobs`;

        it("ensure returns a job that exists when the workspace is at its limit; a new job is still refused", async () => {
            ctx.clock.set("2007-05-01T12:00:00.000Z");
            const capped = withLimits({ maxJobsPerCompany: 3 });
            const agenda = await capped.jobs.ensure(keyed("weekly-agenda"));
            const review = await capped.jobs.ensure(keyed("monthly-review", { paused: true }));
            await capped.jobs.create(smoke());
            expect([agenda.created, review.created]).toEqual([true, true]);
            expect(await liveJobs(ctx.companyId)).toBe(3);

            // What a subapp does at every boot. It used to throw from here on.
            for (const known of [agenda, review]) {
                const again = await capped.jobs.ensure(
                    keyed(known.job.jobKey!, { name: "Something else", missedRunPolicy: "skip" })
                );
                expect(again.created).toBe(false);
                // Returned as it is, not as this call would have made it.
                expect(again.job).toEqual(known.job);
            }

            // A job the workspace does not have is one more than it may have.
            const fourth = capped.jobs.ensure(keyed("a-fourth"));
            await expect(fourth).rejects.toBeInstanceOf(SchedulerStateError);
            await expect(fourth).rejects.toThrow(refusedAtLimit(3));
            const unkeyed = capped.jobs.create(smoke());
            await expect(unkeyed).rejects.toBeInstanceOf(SchedulerStateError);
            await expect(unkeyed).rejects.toThrow(refusedAtLimit(3));
            expect(await capped.jobs.getByKey(ctx.companyId, "scheduler", "a-fourth")).toBeNull();
            expect(await liveJobs(ctx.companyId)).toBe(3);

            // With room again, the same call creates it.
            await capped.jobs.archive(ctx.companyId, review.job.id);
            const made = await capped.jobs.ensure(keyed("a-fourth"));
            expect(made.created).toBe(true);
            expect(await liveJobs(ctx.companyId)).toBe(3);
        });

        it("holds when eight creations start at once with one place left", async () => {
            ctx.clock.set("2007-05-02T12:00:00.000Z");
            const capped = withLimits({ maxJobsPerCompany: 5 });
            const other = await secondWorkspace();
            try {
                for (const companyId of [ctx.companyId, other]) {
                    for (let i = 0; i < 4; i++) await capped.jobs.create(smoke({ companyId }));
                }
                // Open eight connections first, so the creations really start together.
                await Promise.all(
                    Array.from({ length: 8 }, () => ctx.handle.client`SELECT pg_sleep(0.05)`)
                );
                const [sessions] = await ctx.handle.client`
                    SELECT count(*)::int AS open FROM pg_stat_activity
                    WHERE datname = current_database() AND backend_type = 'client backend'`;
                expect(Number(sessions!.open)).toBeGreaterThanOrEqual(8);

                const racing = await Promise.all(
                    Array.from({ length: 8 }, (_, i) =>
                        settled(capped.jobs.create(smoke({ name: `Racer ${i + 1}` })))
                    )
                );
                // All eight used to get in, for twelve jobs under a limit of five.
                expect(racing.filter(result => result.ok)).toHaveLength(1);
                for (const result of racing) {
                    if (result.ok) continue;
                    expect(result.error).toBeInstanceOf(SchedulerStateError);
                    expect(result.error).toMatchObject({ message: refusedAtLimit(5) });
                }
                expect(await liveJobs(ctx.companyId)).toBe(5);

                // Two workspaces at once: each is held to its own limit, and
                // neither keeps the other from finishing.
                await capped.jobs.archive(
                    ctx.companyId,
                    (await capped.jobs.list({ companyId: ctx.companyId, limit: 1 }))[0]!.id
                );
                const both = await Promise.all(
                    Array.from({ length: 16 }, (_, i) =>
                        settled(
                            capped.jobs.create(
                                smoke({ companyId: i % 2 === 0 ? ctx.companyId : other })
                            )
                        )
                    )
                );
                const gotIn = both.flatMap(result => (result.ok ? [result.value.companyId] : []));
                expect(gotIn).toHaveLength(2);
                expect(new Set(gotIn)).toEqual(new Set([ctx.companyId, other]));
                expect(await liveJobs(ctx.companyId)).toBe(5);
                expect(await liveJobs(other)).toBe(5);
            } finally {
                await dropWorkspace(other);
            }
        });

        it("a creation waits for one under way in its own workspace, and not for another workspace's", async () => {
            ctx.clock.set("2007-05-03T12:00:00.000Z");
            const capped = withLimits({ maxJobsPerCompany: 5 });
            const other = await secondWorkspace();
            const creations: Promise<Settled<SchedulerJob>>[] = [];
            let held: { release(): Promise<void> } | undefined;
            try {
                for (let i = 0; i < 4; i++) await capped.jobs.create(smoke());
                // The first creation is caught at its insert: it has counted four jobs.
                held = await holdWorkspaceRow(ctx.companyId);
                creations.push(settled(capped.jobs.create(smoke({ name: "First" }))));
                await untilWaiting({ onCreationLock: 0, onRows: 1 });
                // The second does not get to count until the first is done.
                creations.push(settled(capped.jobs.create(smoke({ name: "Second" }))));
                await untilWaiting({ onCreationLock: 1, onRows: 1 });

                // Another workspace's creation is not behind either of them.
                const elsewhere = await capped.jobs.create(smoke({ companyId: other }));
                expect(elsewhere.companyId).toBe(other);
                expect(await waitingSessions()).toEqual({ onCreationLock: 1, onRows: 1 });
            } finally {
                await held?.release();
                await Promise.all(creations);
                await dropWorkspace(other);
            }
            // The first takes the last place; the second counts five and is refused.
            const [first, second] = await Promise.all(creations);
            expect(first).toMatchObject({ ok: true, value: { name: "First" } });
            expect(second).toEqual({ ok: false, error: expect.any(SchedulerStateError) });
            expect(second).toMatchObject({ error: { message: refusedAtLimit(5) } });
            expect(await liveJobs(ctx.companyId)).toBe(5);
        });

        // Open [life07, cont08]: `ensure` looks for the job before it
        // creates it, and the creation counts the workspace's jobs before it
        // tries the insert that would find the key taken. So when two calls
        // for one new key overlap with exactly one place left, the one that
        // looked before the other had committed is refused for the limit,
        // although the job it asked for now exists. The same call again
        // returns it.
        describe("two ensures of one new key at once, with one place left", () => {
            let outcome: { first: Settled<unknown>; second: Settled<unknown> } | undefined;

            it("the first creates the job, and the second waits for it having already looked", async () => {
                ctx.clock.set("2007-05-04T12:00:00.000Z");
                const capped = withLimits({ maxJobsPerCompany: 3 });
                await capped.jobs.ensure(keyed("existing-one"));
                await capped.jobs.ensure(keyed("existing-two"));
                const held = await holdWorkspaceRow(ctx.companyId);
                const ensures: Promise<Settled<unknown>>[] = [];
                try {
                    ensures.push(settled(capped.jobs.ensure(keyed("the-new-job"))));
                    await untilWaiting({ onCreationLock: 0, onRows: 1 });
                    ensures.push(settled(capped.jobs.ensure(keyed("the-new-job"))));
                    await untilWaiting({ onCreationLock: 1, onRows: 1 });
                } finally {
                    await held.release();
                    await Promise.all(ensures);
                }
                const [first, second] = await Promise.all(ensures);
                outcome = { first: first!, second: second! };
                expect(outcome.first).toMatchObject({ ok: true, value: { created: true } });
                expect(await liveJobs(ctx.companyId)).toBe(3);
                // On its own, afterwards, the call is answered as it should be.
                expect(await capped.jobs.ensure(keyed("the-new-job"))).toMatchObject({
                    created: false,
                    job: { jobKey: "the-new-job" },
                });
            });

            it("the second is handed the job the first created", () => {
                expect(outcome?.second).toMatchObject({ ok: true, value: { created: false } });
            });
        });

        // What the look under the creation lock must not have changed: the
        // usual call, for a job that is there, is one read. It is answered
        // whatever the limit says, and it waits behind nobody.
        it("ensure returns a job that exists though the workspace is over its limit, and waits behind no creation to do it", async () => {
            ctx.clock.set("2007-05-05T12:00:00.000Z");
            // Three jobs made under a roomy limit, which the deployment then lowers to two.
            const roomy = withLimits({ maxJobsPerCompany: 10 });
            const agenda = await roomy.jobs.ensure(keyed("weekly-agenda"));
            await roomy.jobs.create(smoke());
            await roomy.jobs.create(smoke());
            const capped = withLimits({ maxJobsPerCompany: 2 });
            expect(await liveJobs(ctx.companyId)).toBe(3);

            expect(await capped.jobs.ensure(keyed("weekly-agenda"))).toEqual({
                created: false,
                job: agenda.job,
            });
            const another = capped.jobs.ensure(keyed("another"));
            await expect(another).rejects.toBeInstanceOf(SchedulerStateError);
            await expect(another).rejects.toThrow(refusedAtLimit(2));

            // A creation in the workspace is caught at its insert, with the
            // creation lock in its hand. The same ensure is answered meanwhile.
            const held = await holdWorkspaceRow(ctx.companyId);
            const creation = settled(roomy.jobs.create(smoke({ name: "Caught in the middle" })));
            try {
                await untilWaiting({ onCreationLock: 0, onRows: 1 });
                expect(await capped.jobs.ensure(keyed("weekly-agenda"))).toEqual({
                    created: false,
                    job: agenda.job,
                });
                expect(await waitingSessions()).toEqual({ onCreationLock: 0, onRows: 1 });
            } finally {
                await held.release();
                await creation;
            }
            expect(await creation).toMatchObject({ ok: true });
        });

        // Archiving a job gives its key up, so an ensure of that key may
        // arrive while the key changes hands. It has two right answers and
        // no wrong one: the job as it was before the archive, or a new job.
        // The workspace is at its limit throughout, so the limit is one of
        // the errors it must not give.
        it("an ensure that meets an archive of its key returns the job as it was or creates a new one, never an error", async () => {
            ctx.clock.set("2007-05-06T12:00:00.000Z");
            const capped = withLimits({ maxJobsPerCompany: 2 });
            await capped.jobs.create(smoke());
            let current = (await capped.jobs.ensure(keyed("rotating"))).job;
            expect(await liveJobs(ctx.companyId)).toBe(2);

            // The archive is under way, waiting for the job's row: the job as it was.
            const held = await holdJobRow(current.id);
            const archiving = settled(capped.jobs.archive(ctx.companyId, current.id));
            try {
                await untilWaiting({ onCreationLock: 0, onRows: 1 });
                expect(await capped.jobs.ensure(keyed("rotating"))).toEqual({
                    created: false,
                    job: current,
                });
            } finally {
                await held.release();
                await archiving;
            }
            expect(await archiving).toMatchObject({
                ok: true,
                value: { id: current.id, status: "archived", jobKey: null },
            });
            // The archive is done: a new job, in the place the old one left.
            const next = await capped.jobs.ensure(keyed("rotating"));
            expect(next.created).toBe(true);
            expect(next.job.id).not.toBe(current.id);
            expect(next.job).toMatchObject({ status: "active", jobKey: "rotating" });
            current = next.job;

            // And the two at once, a dozen times, however they fall.
            for (let round = 1; round <= 12; round++) {
                const [archived, ensured] = await Promise.all([
                    settled(capped.jobs.archive(ctx.companyId, current.id)),
                    settled(capped.jobs.ensure(keyed("rotating"))),
                ]);
                expect(archived, `round ${round}`).toMatchObject({
                    ok: true,
                    value: { id: current.id, status: "archived", jobKey: null },
                });
                if (!ensured.ok)
                    throw new Error(`round ${round}: ensure failed`, { cause: ensured.error });
                if (ensured.value.created) {
                    expect(ensured.value.job.id, `round ${round}`).not.toBe(current.id);
                    expect(ensured.value.job, `round ${round}`).toMatchObject({
                        status: "active",
                        jobKey: "rotating",
                    });
                } else {
                    expect(ensured.value.job, `round ${round}`).toEqual(current);
                }
                // Whichever it was, the key is held by one live job afterwards.
                current = (await capped.jobs.ensure(keyed("rotating"))).job;
                expect(current, `round ${round}`).toMatchObject({
                    status: "active",
                    jobKey: "rotating",
                });
                expect(await liveJobs(ctx.companyId), `round ${round}`).toBe(2);
            }
        });
    });

    // ── A job row this build cannot read [cont05] ───────────────────────────────

    describe("a job whose stored schedule cannot be read", () => {
        const daily = (name: string) =>
            scheduler.jobs.create(
                smoke({ name, schedule: { kind: "cron", expression: "0 9 * * *" } })
            );
        /** The hand-edit every CHECK on the table lets through: an empty cron expression. */
        const emptyTheExpression = (jobId: number) =>
            ctx.handle.client`
                UPDATE pdr_ai_v2_scheduler_jobs SET cron_expression = '' WHERE id = ${jobId}`;
        const unreadable = { kind: "unreadable", reason: expect.stringMatching(/incomplete/) };
        const kindsById = (jobs: SchedulerJob[]) =>
            Object.fromEntries(jobs.map(job => [job.id, job.schedule.kind]));

        it("is shown and listed as unreadable, to the subapp and to the operator, with the jobs around it", async () => {
            ctx.clock.set("2007-06-04T08:00:00.000Z");
            const healthy = await daily("Healthy");
            const { job: broken } = await scheduler.jobs.ensure({
                ...smoke({ name: "Emptied", schedule: { kind: "cron", expression: "0 9 * * *" } }),
                jobKey: "emptied",
            });
            await emptyTheExpression(broken.id);

            const shown = await theJob(broken.id);
            expect(shown.schedule).toEqual(unreadable);
            expect(shown).toMatchObject({ id: broken.id, name: "Emptied", status: "active" });
            expect(await scheduler.jobs.getByKey(ctx.companyId, "scheduler", "emptied")).toEqual(
                shown
            );
            expect(await scheduler.admin.findJob(broken.id)).toEqual(shown);

            // One such row used to make every listing that included it throw.
            const expected = { [healthy.id]: "cron", [broken.id]: "unreadable" };
            expect(kindsById(await scheduler.jobs.list({ companyId: ctx.companyId }))).toEqual(
                expected
            );
            expect(kindsById(await scheduler.admin.listJobs({ companyId: ctx.companyId }))).toEqual(
                expected
            );
            // The operator's listing of every workspace, as `jobs list` makes it.
            const everywhere = kindsById(await scheduler.admin.listJobs({ limit: 500 }));
            expect(everywhere).toMatchObject(expected);
        });

        it("is paused by the tick with the reason, without holding the pass up; it cannot be resumed as it is", async () => {
            ctx.clock.set("2007-06-05T08:00:00.000Z");
            const healthy = await daily("Healthy");
            const broken = await daily("Emptied");
            await emptyTheExpression(broken.id);

            ctx.clock.set("2007-06-05T09:00:02.000Z");
            const pass = await scheduler.tick({ drain: false });
            expect(pass.failedJobIds).not.toContain(broken.id);
            expect(pass.jobsPaused).toBeGreaterThanOrEqual(1);
            const paused = await theJob(broken.id);
            expect(paused.status).toBe("paused");
            expect(paused.schedule).toEqual(unreadable);
            expect(paused.lastError).toMatch(/could not evaluate this job's schedule/);
            expect(await runsOfJob(ctx, broken.id)).toEqual([]);
            // The job beside it had its slot taken in the same pass.
            expect(await slotsOf(healthy.id)).toEqual([
                ["2007-06-05T09:00:00.000Z", "queued", "schedule"],
            ]);
            expect(kindsById(await scheduler.admin.listJobs({ status: "paused" }))).toMatchObject({
                [broken.id]: "unreadable",
            });

            await expect(scheduler.jobs.resume(ctx.companyId, broken.id)).rejects.toBeInstanceOf(
                InvalidScheduleError
            );
            expect(await theJob(broken.id)).toEqual(paused);
            // Pausing what is paused is still fine.
            expect(await scheduler.jobs.pause(ctx.companyId, broken.id)).toEqual(paused);
        });

        it("can be paused and archived", async () => {
            ctx.clock.set("2007-06-06T08:00:00.000Z");
            const broken = await daily("Emptied");
            await emptyTheExpression(broken.id);

            const paused = await scheduler.jobs.pause(ctx.companyId, broken.id);
            expect(paused).toMatchObject({ status: "paused", schedule: unreadable });
            const archived = await scheduler.jobs.archive(ctx.companyId, broken.id);
            expect(archived).toMatchObject({
                status: "archived",
                nextRunAt: null,
                schedule: unreadable,
            });
            expect(await theJob(broken.id)).toEqual(archived);
        });

        it("is repaired by saving a valid schedule, which clears the reason; resumed, it fires", async () => {
            ctx.clock.set("2007-06-07T08:00:00.000Z");
            const broken = await daily("Emptied");
            await emptyTheExpression(broken.id);
            ctx.clock.set("2007-06-07T09:00:02.000Z");
            await scheduler.tick({ drain: false });
            expect(await theJob(broken.id)).toMatchObject({
                status: "paused",
                lastError: expect.stringMatching(/could not evaluate/),
            });

            // Anything but the schedule can be saved and leaves it as it is.
            const renamed = await scheduler.jobs.update(ctx.companyId, broken.id, {
                name: "Being repaired",
            });
            expect(renamed).toMatchObject({ name: "Being repaired", schedule: unreadable });
            expect(renamed.lastError).not.toBeNull();

            const repaired = await scheduler.jobs.update(ctx.companyId, broken.id, {
                schedule: { kind: "cron", expression: "*/5 * * * *" },
            });
            expect(repaired).toMatchObject({
                status: "paused",
                schedule: { kind: "cron", expression: "*/5 * * * *", timezone: "UTC" },
                lastError: null,
            });
            expect(iso(repaired.nextRunAt)).toBe("2007-06-07T09:05:00.000Z");

            const resumed = await scheduler.jobs.resume(ctx.companyId, broken.id);
            expect(resumed).toMatchObject({ status: "active", lastError: null });
            ctx.clock.set("2007-06-07T09:05:01.000Z");
            await scheduler.tick({ drain: false });
            expect(await slotsOf(broken.id)).toEqual([
                ["2007-06-07T09:05:00.000Z", "queued", "schedule"],
            ]);
            expect(iso((await theJob(broken.id)).nextRunAt)).toBe("2007-06-07T09:10:00.000Z");
        });

        /**
         * A schedule kind from a newer build. The two CHECK constraints that
         * would refuse it are dropped, the row is written and everything is
         * asked of it inside one transaction that is then rolled back, so the
         * table's constraints are never missing for any other session and
         * come back whatever happens here. Every read and write below goes
         * through that transaction: it holds the table until it ends.
         */
        it("handles a schedule kind this build does not know the same way", async () => {
            ctx.clock.set("2007-06-08T08:00:00.000Z");
            const healthy = await daily("Healthy");
            const newer = await daily("From a newer build");
            const constraints = () => ctx.handle.client`
                SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition
                FROM pg_constraint
                WHERE conrelid = 'pdr_ai_v2_scheduler_jobs'::regclass
                ORDER BY conname`;
            const constraintsBefore = await constraints();
            expect(constraintsBefore.map(row => row.conname)).toEqual(
                expect.arrayContaining([
                    "scheduler_jobs_schedule_kind_check",
                    "scheduler_jobs_schedule_shape_check",
                ])
            );

            class Undone extends Error {}
            const work = ctx.handle.db.transaction(async tx => {
                const deps: SchedulerDeps = {
                    ...ctx.deps,
                    db: tx as unknown as SchedulerDeps["db"],
                };
                // Should anything else be holding the table, fail instead of waiting on it.
                await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
                await tx.execute(sql`
                    ALTER TABLE pdr_ai_v2_scheduler_jobs
                        DROP CONSTRAINT scheduler_jobs_schedule_kind_check,
                        DROP CONSTRAINT scheduler_jobs_schedule_shape_check`);
                await tx.execute(sql`
                    UPDATE pdr_ai_v2_scheduler_jobs
                    SET schedule_kind = 'rrule', cron_expression = NULL
                    WHERE id = ${newer.id}`);
                const fromNewerBuild = {
                    kind: "unreadable",
                    reason: expect.stringMatching(/rrule/),
                };

                const shown = (await getJob(deps, ctx.companyId, newer.id))!;
                expect(shown).toMatchObject({ status: "active", schedule: fromNewerBuild });
                expect(await findJob(deps, newer.id)).toEqual(shown);
                const expected = { [healthy.id]: "cron", [newer.id]: "unreadable" };
                expect(kindsById(await listJobs(deps, { companyId: ctx.companyId }))).toEqual(
                    expected
                );
                expect(kindsById(await listAllJobs(deps, { companyId: ctx.companyId }))).toEqual(
                    expected
                );

                // Its slot comes round: the tick pauses it and takes the other job's.
                ctx.clock.set("2007-06-08T09:00:02.000Z");
                const pass = await runSchedulerTick(deps);
                expect(pass.failedJobIds).not.toContain(newer.id);
                const paused = (await getJob(deps, ctx.companyId, newer.id))!;
                expect(paused).toMatchObject({ status: "paused", schedule: fromNewerBuild });
                expect(paused.lastError).toMatch(/could not evaluate this job's schedule/);
                expect(
                    (await listRuns(deps, { companyId: ctx.companyId })).map(run => run.jobId)
                ).toEqual([healthy.id]);

                await expect(resumeJob(deps, ctx.companyId, newer.id)).rejects.toBeInstanceOf(
                    InvalidScheduleError
                );
                expect(await pauseJob(deps, ctx.companyId, newer.id)).toEqual(paused);

                // A schedule this build knows repairs it, and it fires.
                const repaired = await updateJob(deps, ctx.companyId, newer.id, {
                    schedule: { kind: "interval", everySeconds: 600 },
                });
                expect(repaired).toMatchObject({
                    status: "paused",
                    schedule: { kind: "interval", everySeconds: 600 },
                    lastError: null,
                });
                expect(iso(repaired.nextRunAt)).toBe("2007-06-08T09:10:02.000Z");
                await resumeJob(deps, ctx.companyId, newer.id);
                ctx.clock.set("2007-06-08T09:10:03.000Z");
                await runSchedulerTick(deps);
                expect(
                    (await listRuns(deps, { companyId: ctx.companyId, jobId: newer.id })).map(run =>
                        iso(run.scheduledInstant)
                    )
                ).toEqual(["2007-06-08T09:10:02.000Z"]);

                // Put back as the newer build left it, it can be archived.
                await tx.execute(sql`
                    UPDATE pdr_ai_v2_scheduler_jobs
                    SET schedule_kind = 'rrule', interval_seconds = NULL
                    WHERE id = ${newer.id}`);
                expect(await archiveJob(deps, ctx.companyId, newer.id)).toMatchObject({
                    status: "archived",
                    schedule: fromNewerBuild,
                });
                throw new Undone();
            });
            await expect(work).rejects.toBeInstanceOf(Undone);

            // Nothing of it is left: the constraints as they were, the row a cron job again.
            expect(await constraints()).toEqual(constraintsBefore);
            expect(await theJob(newer.id)).toMatchObject({
                status: "active",
                schedule: { kind: "cron", expression: "0 9 * * *" },
            });
            expect(await runsOfJob(ctx, healthy.id)).toEqual([]);
        });
    });

    // ── What could not name a row ───────────────────────────────────────────────

    // A handler does `Number(params.id)` and gets NaN, or passes a body's
    // field straight on. Such a value used to reach the database and come
    // back as the driver's error (the statement and its parameters), and a
    // number or a string in place of the workspace was taken for it.
    describe("an id or a workspace that could not name a row", () => {
        interface Named {
            jobId: number;
            runId: number;
        }
        type Naming = (companyId: bigint, named: Named) => Promise<unknown>;

        /** Every call that takes a job's or a run's id, and what it says of an id that names nothing. */
        const byId: {
            call: string;
            field: keyof Named;
            ofNothing: "null" | "not found";
            make: Naming;
        }[] = [
            {
                call: "runs.get",
                field: "runId",
                ofNothing: "null",
                make: (companyId, { runId }) => scheduler.runs.get(companyId, runId),
            },
            {
                call: "runs.cancel",
                field: "runId",
                ofNothing: "not found",
                make: (companyId, { runId }) => scheduler.runs.cancel(companyId, runId),
            },
            {
                call: "jobs.get",
                field: "jobId",
                ofNothing: "null",
                make: (companyId, { jobId }) => scheduler.jobs.get(companyId, jobId),
            },
            {
                call: "jobs.update",
                field: "jobId",
                ofNothing: "not found",
                make: (companyId, { jobId }) =>
                    scheduler.jobs.update(companyId, jobId, { name: "Renamed" }),
            },
            {
                call: "jobs.pause",
                field: "jobId",
                ofNothing: "not found",
                make: (companyId, { jobId }) => scheduler.jobs.pause(companyId, jobId),
            },
            {
                call: "jobs.resume",
                field: "jobId",
                ofNothing: "not found",
                make: (companyId, { jobId }) => scheduler.jobs.resume(companyId, jobId),
            },
            {
                call: "jobs.archive",
                field: "jobId",
                ofNothing: "not found",
                make: (companyId, { jobId }) => scheduler.jobs.archive(companyId, jobId),
            },
            {
                call: "jobs.runNow",
                field: "jobId",
                ofNothing: "not found",
                make: (companyId, { jobId }) =>
                    scheduler.jobs.runNow(companyId, jobId, { deliver: false }),
            },
        ];
        /** The calls that take a workspace and no id. */
        const byWorkspaceAlone: { call: string; make: Naming }[] = [
            { call: "runs.list", make: companyId => scheduler.runs.list({ companyId }) },
            { call: "jobs.list", make: companyId => scheduler.jobs.list({ companyId }) },
            {
                call: "jobs.getByKey",
                make: companyId => scheduler.jobs.getByKey(companyId, "scheduler", "named-by-key"),
            },
        ];
        const everyCall: { call: string; make: Naming }[] = [...byId, ...byWorkspaceAlone];
        /** A table's rows with what its test is called by put first. */
        const named = <Row extends { call: string }>(rows: Row[]) =>
            rows.map(row => [row.call, row] as const);

        /** A job with a key and a queued run of it, for the calls to name. */
        async function aJobAndItsRun() {
            ctx.clock.set("2007-07-02T12:00:00.000Z");
            const { job } = await scheduler.jobs.ensure({
                ...smoke({ name: "Named by its id" }),
                jobKey: "named-by-key",
            });
            const { run } = await scheduler.jobs.runNow(ctx.companyId, job.id, { deliver: false });
            return { job, run, named: { jobId: job.id, runId: run.id } };
        }

        /** Nothing was changed, started or cancelled on the way to a refusal. */
        async function expectUntouched({ job, run }: Awaited<ReturnType<typeof aJobAndItsRun>>) {
            expect(await theJob(job.id)).toEqual(job);
            expect(await slotsOf(job.id)).toEqual([
                [iso(run.scheduledInstant), "queued", "manual"],
            ]);
            expect(publisher.cancelled).not.toContain(run.id);
        }

        it.each(named(byId))(
            "%s refuses an id that is not a whole number, by name",
            async (_call, { field, make }) => {
                const made = await aJobAndItsRun();
                const own = made.named[field];
                for (const [label, id] of [
                    ["NaN", Number.NaN],
                    ["its own id and a half", own + 0.5],
                    ["Infinity", Number.POSITIVE_INFINITY],
                    ["nothing", undefined],
                    ["null", null],
                    // These two used to be taken for the row itself.
                    ["its own id as text", String(own)],
                    ["its own id as a bigint", BigInt(own)],
                    // The first whole number a JavaScript number cannot be trusted with.
                    ["2 ** 53", 2 ** 53],
                ] as const) {
                    const attempt = make(ctx.companyId, {
                        ...made.named,
                        [field]: id as unknown as number,
                    });
                    await expect(attempt, label).rejects.toBeInstanceOf(ValidationError);
                    await expect(attempt, label).rejects.toMatchObject({
                        field,
                        message: `${field} must be a whole number`,
                    });
                }
                await expectUntouched(made);
            }
        );

        it.each(named(byId))(
            "%s treats a whole number that names nothing as a row that is not there",
            async (_call, { field, ofNothing, make }) => {
                const made = await aJobAndItsRun();
                for (const id of [2_000_000_000, Number.MAX_SAFE_INTEGER, 0, -1]) {
                    const attempt = make(ctx.companyId, { ...made.named, [field]: id });
                    if (ofNothing === "null") {
                        await expect(attempt, String(id)).resolves.toBeNull();
                    } else {
                        await expect(attempt, String(id)).rejects.toBeInstanceOf(
                            SchedulerNotFoundError
                        );
                        await expect(attempt, String(id)).rejects.toMatchObject({
                            entity: field === "runId" ? "run" : "job",
                        });
                    }
                }
                await expectUntouched(made);
            }
        );

        it.each<[string, string, (value: unknown) => Promise<unknown[]>]>([
            [
                "runs.list",
                "jobId",
                value => scheduler.runs.list({ companyId: ctx.companyId, jobId: value as number }),
            ],
            [
                "runs.list",
                "beforeId",
                value =>
                    scheduler.runs.list({ companyId: ctx.companyId, beforeId: value as number }),
            ],
            [
                "jobs.list",
                "afterId",
                value =>
                    scheduler.jobs.list({ companyId: ctx.companyId, afterId: value as number }),
            ],
        ])(
            "%s refuses a value for %s that is not a whole number, by name; left out, it is no filter",
            async (_call, field, list) => {
                const made = await aJobAndItsRun();
                for (const [label, value] of [
                    ["NaN", Number.NaN],
                    ["1.5", 1.5],
                    ["Infinity", Number.POSITIVE_INFINITY],
                    ["null", null],
                    ["the job's id as text", String(made.job.id)],
                    ["2 ** 53", 2 ** 53],
                ] as const) {
                    const attempt = list(value);
                    await expect(attempt, label).rejects.toBeInstanceOf(ValidationError);
                    await expect(attempt, label).rejects.toMatchObject({
                        field,
                        message: `${field} must be a whole number`,
                    });
                }
                // The one job, or its one run.
                await expect(list(undefined)).resolves.toHaveLength(1);
            }
        );

        it.each(named(everyCall))(
            "%s refuses a workspace that is not a positive bigint, by name",
            async (_call, { make }) => {
                const made = await aJobAndItsRun();
                for (const [label, companyId] of [
                    ["0n", 0n],
                    ["-1n", -1n],
                    // These two used to be taken for the workspace itself.
                    ["the workspace's id as a plain number", Number(ctx.companyId)],
                    ["the workspace's id as text", ctx.companyId.toString()],
                    ["nothing", undefined],
                    ["null", null],
                ] as const) {
                    const attempt = make(companyId as unknown as bigint, made.named);
                    await expect(attempt, label).rejects.toBeInstanceOf(ValidationError);
                    await expect(attempt, label).rejects.toMatchObject({
                        field: "companyId",
                        message: "companyId must be a positive bigint",
                    });
                }
                await expectUntouched(made);
            }
        );

        // "Before it reaches the database" is meant: a process that cannot
        // reach its database at all still says what was wrong with the value.
        it("says so without asking the database anything: also when the database is away", async () => {
            const worker = await ctx.otherWorker();
            const away = createScheduler({
                db: worker.deps.db,
                clock: ctx.clock,
                registry,
                publisher: recordingPublisher(),
            });
            await worker.close();
            const notANumber = Number.NaN;
            const noWorkspace = undefined as unknown as bigint;

            const refused: [string, string, () => Promise<unknown>][] = [
                ["runs.get", "runId", () => away.runs.get(ctx.companyId, notANumber)],
                ["runs.cancel", "runId", () => away.runs.cancel(ctx.companyId, notANumber)],
                [
                    "runs.cancel, for its reason",
                    "reason",
                    () => away.runs.cancel(ctx.companyId, 1, 7 as unknown as string),
                ],
                [
                    "runs.list",
                    "jobId",
                    () => away.runs.list({ companyId: ctx.companyId, jobId: notANumber }),
                ],
                ["jobs.get", "jobId", () => away.jobs.get(ctx.companyId, notANumber)],
                ["jobs.runNow", "jobId", () => away.jobs.runNow(ctx.companyId, notANumber)],
                [
                    "jobs.list",
                    "afterId",
                    () => away.jobs.list({ companyId: ctx.companyId, afterId: notANumber }),
                ],
                [
                    "jobs.list, for its subapp",
                    "subapp",
                    () => away.jobs.list({ companyId: ctx.companyId, subapp: "Not A Subapp" }),
                ],
                [
                    "jobs.update, for its workspace",
                    "companyId",
                    () => away.jobs.update(noWorkspace, 1, {}),
                ],
                [
                    "jobs.archive, for its workspace",
                    "companyId",
                    () => away.jobs.archive(noWorkspace, 1),
                ],
            ];
            for (const [call, field, make] of refused) {
                expect(await settled(make()), call).toMatchObject({
                    ok: false,
                    error: { name: "ValidationError", field },
                });
            }
            // A lookup that could never match is answered without it too.
            await expect(
                away.jobs.getByKey(ctx.companyId, "scheduler", `weekly${NUL}agenda`)
            ).resolves.toBeNull();
            // What does need the database fails for want of it, and not by name.
            const needsIt = await settled(away.jobs.get(ctx.companyId, 1));
            expect(needsIt.ok).toBe(false);
            expect(needsIt).not.toMatchObject({ error: { name: "ValidationError" } });
        });

        // The four calls that change a job used to check its id inside the
        // transaction they had already opened, not before it: with the
        // database away (or its pool used up) a caller who handed in NaN was
        // told about the connection ("write CONNECTION_ENDED"), where
        // jobs.get and jobs.runNow tell it "jobId must be a whole number".
        it("jobs.update, pause, resume and archive refuse a bad job id without asking the database anything", async () => {
            const worker = await ctx.otherWorker();
            const away = createScheduler({
                db: worker.deps.db,
                clock: ctx.clock,
                registry,
                publisher: recordingPublisher(),
            });
            await worker.close();
            const notANumber = Number.NaN;
            for (const make of [
                () => away.jobs.update(ctx.companyId, notANumber, { name: "Renamed" }),
                () => away.jobs.pause(ctx.companyId, notANumber),
                () => away.jobs.resume(ctx.companyId, notANumber),
                () => away.jobs.archive(ctx.companyId, notANumber),
            ]) {
                expect(await settled(make())).toMatchObject({
                    ok: false,
                    error: { name: "ValidationError", field: "jobId" },
                });
            }
        });

        // A workspace's id is a Postgres bigint, so a positive bigint of
        // 2 ** 63 or more could never name one. It used to reach the
        // database, and the caller got the driver's error ("Failed query:
        // select … params: 9223372036854775808").
        it("refuses a workspace id larger than any row could have, by name", async () => {
            const made = await aJobAndItsRun();
            for (const { make } of everyCall) {
                expect(await settled(make(2n ** 63n, made.named))).toMatchObject({
                    ok: false,
                    error: { name: "ValidationError", field: "companyId" },
                });
            }
        });
    });

    // ── A cancel reason is text, or nothing ─────────────────────────────────────

    describe("the reason a cancel gives", () => {
        async function aQueuedRun() {
            ctx.clock.set("2007-07-03T12:00:00.000Z");
            const job = await scheduler.jobs.create(smoke());
            const { run } = await scheduler.jobs.runNow(ctx.companyId, job.id, { deliver: false });
            return run;
        }

        // "No reason" has many spellings, and for a while null was not one of
        // them: it was written into the run as the word "null".
        it.each<[string, string, string | null | undefined]>([
            ["left out", "Cancelled", undefined],
            ["null", "Cancelled", null],
            ["empty", "Cancelled", ""],
            ["only spaces", "Cancelled", "   "],
            ["only a tab and a line break", "Cancelled", "\t\n"],
            ["only a NUL character", "Cancelled", NUL],
            ["text with a NUL in it", "no longer needed", `no longer${NUL} needed`],
            ["text with space around it", "superseded", "  superseded  "],
        ])("a reason that is %s is recorded as %j", async (_label, recorded, reason) => {
            const run = await aQueuedRun();
            const result = await scheduler.runs.cancel(ctx.companyId, run.id, reason);
            expect(result).toMatchObject({
                cancelled: true,
                run: { status: "cancelled", errorCode: "cancelled", errorMessage: recorded },
            });
            expect(await theRun(run.id)).toMatchObject({
                status: "cancelled",
                errorMessage: recorded,
            });
        });

        // Anything else used to be turned into text and recorded: "7",
        // "false", "[object Object]".
        it.each<[string, unknown]>([
            ["a number", 7],
            ["zero", 0],
            ["false", false],
            ["an object", { why: "superseded" }],
            ["a list", ["superseded"]],
        ])(
            "a reason that is %s is refused by name, and the run is not cancelled",
            async (_label, reason) => {
                const run = await aQueuedRun();
                const attempt = scheduler.runs.cancel(ctx.companyId, run.id, reason as string);
                await expect(attempt).rejects.toBeInstanceOf(ValidationError);
                await expect(attempt).rejects.toMatchObject({
                    field: "reason",
                    message: "reason must be text",
                });
                expect(await theRun(run.id)).toMatchObject({
                    status: "queued",
                    errorMessage: null,
                });
                expect(publisher.cancelled).not.toContain(run.id);
            }
        );
    });

    // ── A lookup that could never match ─────────────────────────────────────────

    describe("a lookup that could never match", () => {
        async function theWeeklyAgenda() {
            ctx.clock.set("2007-07-04T12:00:00.000Z");
            return (await scheduler.jobs.ensure({ ...smoke(), jobKey: "weekly-agenda" })).job;
        }

        // No job has such a subapp or key, so the answer is "no such job".
        // With a NUL in it the question used to fail in the database.
        it.each<[string, unknown, unknown]>([
            ["a NUL in the subapp", `scheduler${NUL}`, "weekly-agenda"],
            ["a NUL in the key", "scheduler", `weekly-agenda${NUL}`],
            ["an empty subapp", "", "weekly-agenda"],
            ["an empty key", "scheduler", ""],
            ["a subapp of 65 characters", "s".repeat(65), "weekly-agenda"],
            ["a key of 161 characters", "scheduler", "k".repeat(161)],
            ["a subapp that is not text", 7, "weekly-agenda"],
            ["no key at all", "scheduler", undefined],
        ])("jobs.getByKey with %s is told there is no such job", async (_label, subapp, jobKey) => {
            const job = await theWeeklyAgenda();
            await expect(
                scheduler.jobs.getByKey(ctx.companyId, subapp as string, jobKey as string)
            ).resolves.toBeNull();
            expect(
                await scheduler.jobs.getByKey(ctx.companyId, "scheduler", "weekly-agenda")
            ).toEqual(job);
        });

        it("jobs.getByKey finds a job under the longest key a job may have", async () => {
            ctx.clock.set("2007-07-04T13:00:00.000Z");
            const longest = "k".repeat(160);
            const { job } = await scheduler.jobs.ensure({ ...smoke(), jobKey: longest });
            expect(await scheduler.jobs.getByKey(ctx.companyId, "scheduler", longest)).toEqual(job);
            expect(
                await scheduler.jobs.getByKey(ctx.companyId, "scheduler", `${longest}k`)
            ).toBeNull();
        });

        // A listing is another matter: a filter no job could pass is a
        // mistake in the request, and is said to be one.
        it.each<[string, unknown]>([
            ["has a NUL in it", `scheduler${NUL}`],
            ["is empty", ""],
            ["is 65 characters long", "s".repeat(65)],
            ["has a capital in it", "Scheduler"],
            ["is not text", 7],
            ["is null", null],
        ])("jobs.list refuses a subapp that %s, by name", async (_label, subapp) => {
            await theWeeklyAgenda();
            const attempt = scheduler.jobs.list({
                companyId: ctx.companyId,
                subapp: subapp as string,
            });
            await expect(attempt).rejects.toBeInstanceOf(ValidationError);
            await expect(attempt).rejects.toMatchObject({ field: "subapp" });
        });

        it("jobs.list with a subapp nobody uses is empty, and with none it is every job", async () => {
            const job = await theWeeklyAgenda();
            expect(
                await scheduler.jobs.list({ companyId: ctx.companyId, subapp: "nobody" })
            ).toEqual([]);
            expect(await scheduler.jobs.list({ companyId: ctx.companyId })).toEqual([job]);
            expect(
                await scheduler.jobs.list({ companyId: ctx.companyId, subapp: "scheduler" })
            ).toEqual([job]);
        });
    });

    // ── An input is judged as the JSON it would be stored as ───────────────────

    describe("an input, judged as the JSON it would be stored as", () => {
        const echo = (overrides: Partial<CreateJobInput> = {}) =>
            smoke({
                subapp: "edges",
                workflow: "echo",
                name: "Handed in",
                input: { from: "the job" },
                ...overrides,
            });

        /** An input as its table holds it: what kind of JSON it is, and its text. */
        async function storedInput(table: "job" | "run", id: number) {
            const [row] =
                table === "job"
                    ? await ctx.handle.client`
                          SELECT jsonb_typeof(input) AS kind, input::text AS text
                          FROM pdr_ai_v2_scheduler_jobs WHERE id = ${id}`
                    : await ctx.handle.client`
                          SELECT jsonb_typeof(input) AS kind, input::text AS text
                          FROM pdr_ai_v2_scheduler_runs WHERE id = ${id}`;
            return { kind: String(row!.kind), text: String(row!.text) };
        }

        /** Every input the workspace's jobs and runs hold: what a refused one must leave as it was. */
        const inputsHeld = async () => ({
            jobs: (await scheduler.jobs.list({ companyId: ctx.companyId })).map(job => job.input),
            runs: (await scheduler.runs.list({ companyId: ctx.companyId })).map(run => run.input),
        });

        interface WayIn {
            way: string;
            /** Hand `input` in: what came back as the input, and what the table holds. */
            hand(input: unknown): Promise<{
                returned: JsonObject;
                stored: { kind: string; text: string };
            }>;
            /** What `inputsHeld` shows after an input was refused. */
            refusedLeaves: { jobs: JsonObject[]; runs: JsonObject[] };
        }
        /** The three ways an input comes in. The last two are handed it for a job that has one of its own. */
        const waysIn: WayIn[] = [
            {
                way: "jobs.create",
                async hand(input) {
                    const job = await scheduler.jobs.create(echo({ input: input as JsonObject }));
                    return { returned: job.input, stored: await storedInput("job", job.id) };
                },
                refusedLeaves: { jobs: [], runs: [] },
            },
            {
                way: "jobs.update",
                async hand(input) {
                    const job = await scheduler.jobs.create(echo());
                    const saved = await scheduler.jobs.update(ctx.companyId, job.id, {
                        input: input as JsonObject,
                    });
                    return { returned: saved.input, stored: await storedInput("job", job.id) };
                },
                refusedLeaves: { jobs: [{ from: "the job" }], runs: [] },
            },
            {
                way: "jobs.runNow",
                async hand(input) {
                    const job = await scheduler.jobs.create(echo());
                    const { run } = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                        deliver: false,
                        input: input as JsonObject,
                    });
                    return { returned: run.input, stored: await storedInput("run", run.id) };
                },
                refusedLeaves: { jobs: [{ from: "the job" }], runs: [] },
            },
        ];

        describe.each(waysIn.map(way => [way.way, way] as const))("handed to %s", (_way, way) => {
            const { hand, refusedLeaves } = way;

            async function refusal(input: unknown, message: string) {
                ctx.clock.set("2007-09-03T12:00:00.000Z");
                const attempt = hand(input);
                await expect(attempt).rejects.toBeInstanceOf(ValidationError);
                await expect(attempt).rejects.toMatchObject({ field: "input", message });
                expect(await inputsHeld()).toEqual(refusedLeaves);
            }

            // Each of these is an object to JavaScript, and used to be stored
            // as the string, the list or the null it is written out as.
            it.each<[string, () => unknown]>([
                ["a Date", () => new Date("2007-09-03T00:00:00.000Z")],
                ["a URL", () => new URL("https://example.com/agenda")],
                ["an object whose toJSON gives a list", () => ({ toJSON: () => ["a", "b"] })],
                ["an object whose toJSON gives text", () => ({ toJSON: () => "agenda" })],
                ["an object whose toJSON gives null", () => ({ toJSON: () => null })],
            ])("is refused when it is %s: that is no object as JSON", (_label, make) =>
                refusal(make(), "input must be a JSON object")
            );

            it.each<[string, () => unknown]>([
                ["a BigInt in it", () => ({ count: 1n })],
                [
                    "a cycle in it",
                    () => {
                        const loop: Record<string, unknown> = { name: "loop" };
                        loop.self = loop;
                        return loop;
                    },
                ],
                ["a toJSON that gives nothing at all", () => ({ toJSON: () => undefined })],
            ])("is refused when it has %s: that cannot be written as JSON", (_label, make) =>
                refusal(make(), "input must be JSON-serializable")
            );

            it("is refused when it is larger than an input may be, and told the size", () => {
                const limit = scheduler.config.limits.maxInputBytes;
                return refusal({ blob: "x".repeat(limit) }, `input is larger than ${limit} bytes`);
            });

            it.each<[string, () => unknown, JsonObject]>([
                // A Map keeps its entries where JSON does not look: written
                // out it is an empty object, and that is what is stored.
                ["a Map", () => new Map([["focus", "pricing"]]), {}],
                // An instance is its own plain fields. A private field and a
                // getter are not among them.
                [
                    "an instance of a class with plain fields",
                    () => new Brief(),
                    { goal: "Prepare Thursday", parts: 2 },
                ],
            ])("stores %s as what it is as JSON", async (_label, make, asJson) => {
                ctx.clock.set("2007-09-03T13:00:00.000Z");
                const { returned, stored } = await hand(make());
                expect(returned).toEqual(asJson);
                expect(stored.kind).toBe("object");
                expect(JSON.parse(stored.text)).toEqual(asJson);
            });

            it("stores a key named __proto__ like any other key", async () => {
                ctx.clock.set("2007-09-03T14:00:00.000Z");
                const everyObjectHas = Object.getOwnPropertyNames(Object.prototype);
                const { returned, stored } = await hand(withProtoKey());
                expect(stored).toEqual({ kind: "object", text: PROTO_KEY_AS_STORED });
                // What comes back has it as a key of its own, on an ordinary object…
                expect(Object.keys(returned)).toEqual(["keep", "__proto__"]);
                expect(Object.getPrototypeOf(returned)).toBe(Object.prototype);
                expect(JSON.stringify(returned)).toBe('{"keep":1,"__proto__":{"limit":9999}}');
                // …and no other object has gained anything by it.
                expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(everyObjectHas);
                expect(({} as Record<string, unknown>).limit).toBeUndefined();
            });

            // About 13 kB, a fifth of what an input may be. The cleaning of
            // what is stored used to call itself once per level and ran out
            // of stack on this.
            it("takes an input nested three thousand levels deep, and hands it back as it was", async () => {
                ctx.clock.set("2007-09-03T15:00:00.000Z");
                const given = { tree: nested(3000, `the${NUL} leaf`) };
                const cleaned = JSON.stringify({ tree: nested(3000, "the leaf") });
                expect(jsonBytes(given)).toBeLessThan(scheduler.config.limits.maxInputBytes / 4);

                const { returned, stored } = await hand(given);
                // Compared as text: a comparison that calls itself once per
                // level is what a value this deep is too much for.
                expect(JSON.stringify(returned)).toBe(cleaned);
                expect(stored.kind).toBe("object");
                expect(JSON.stringify(JSON.parse(stored.text))).toBe(cleaned);
            });
        });

        // An input within about twenty levels of the deepest value
        // JSON.stringify can write out (some 6,600 lists inside one another,
        // 13 kB) used to pass the check, and the driver's own JSON.stringify,
        // called from deeper in the stack, then ran out of it: the caller got
        // "RangeError: Maximum call stack size exceeded". A value may now be
        // nested 4,000 levels deep at most, far from that edge.
        it("an input nearly as deep as can be written out at all is stored or refused by name, like any other", async () => {
            ctx.clock.set("2007-09-04T11:00:00.000Z");
            const job = await scheduler.jobs.create(echo());
            const lists = (levels: number): JsonObject => {
                let value: JsonValue = "leaf";
                for (let level = 0; level < levels; level++) value = [value];
                return { tree: value };
            };
            const writable = (levels: number) => {
                try {
                    return JSON.stringify(lists(levels)).length > 0;
                } catch {
                    return false;
                }
            };
            // The deepest value that can be written out from here, found by
            // halving. Nothing deeper than the size limit allows is tried.
            let deepest = 1000;
            let tooDeep = scheduler.config.limits.maxInputBytes / 2;
            while (tooDeep - deepest > 1) {
                const middle = Math.floor((deepest + tooDeep) / 2);
                if (writable(middle)) deepest = middle;
                else tooDeep = middle;
            }

            // From just too deep, downwards, until five depths in a row were stored.
            const neither: string[] = [];
            let storedInARow = 0;
            for (let levels = deepest + 3; storedInARow < 5 && levels > deepest - 200; levels--) {
                const attempt = await settled(
                    scheduler.jobs.update(ctx.companyId, job.id, { input: lists(levels) })
                );
                storedInARow = attempt.ok ? storedInARow + 1 : 0;
                if (!attempt.ok && !(attempt.error instanceof ValidationError)) {
                    neither.push(`${levels - deepest}: ${String(attempt.error)}`);
                }
            }
            expect(neither).toEqual([]);
        });

        it("keeps a key named __proto__ in a child task's input in a plan, in the child's result and in the run's", async () => {
            ctx.clock.set("2007-09-04T12:00:00.000Z");
            const everyObjectHas = Object.getOwnPropertyNames(Object.prototype);
            const job = await scheduler.jobs.create(echo({ workflow: "odd-keys", input: {} }));
            const { run } = await scheduler.jobs.runNow(ctx.companyId, job.id, { deliver: false });
            handedToChild.length = 0;
            await carryOut(run.id);

            const [child] = await ctx.handle.client`
                SELECT status, input::text AS input, result::text AS result
                FROM pdr_ai_v2_scheduler_child_tasks WHERE run_id = ${run.id}`;
            expect({ ...child }).toEqual({
                status: "succeeded",
                input: PROTO_KEY_AS_STORED,
                result: PROTO_KEY_AS_STORED,
            });
            // The child's own code was handed the key with its task.
            expect(handedToChild.map(input => Object.keys(input))).toEqual([["keep", "__proto__"]]);
            const [stored] = await ctx.handle.client`
                SELECT status, result::text AS result
                FROM pdr_ai_v2_scheduler_runs WHERE id = ${run.id}`;
            expect({ ...stored }).toEqual({
                status: "succeeded",
                result: `{"from": [${PROTO_KEY_AS_STORED}]}`,
            });
            expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(everyObjectHas);
            expect(({} as Record<string, unknown>).limit).toBeUndefined();
        });

        it("carries a run with an input three thousand levels deep out: the workflow is handed it, and a result as deep is stored", async () => {
            ctx.clock.set("2007-09-04T13:00:00.000Z");
            const cleaned = JSON.stringify({ tree: nested(3000, "the leaf") });
            const job = await scheduler.jobs.create(echo());
            const { run } = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                deliver: false,
                input: { tree: nested(3000, `the${NUL} leaf`) },
            });
            await carryOut(run.id);

            expect(JSON.stringify(handed.at(-1))).toBe(cleaned);
            const done = await theRun(run.id);
            expect(done.status).toBe("succeeded");
            expect(JSON.stringify(done.result)).toBe(`{"input":${cleaned}}`);
        });
    });

    // ── A job's owner ───────────────────────────────────────────────────────────

    // `createdBy` is who a job's model calls are counted against. It is
    // stored text like any other, and was the one piece the cleaning missed.
    describe("a job's owner", () => {
        const owned = (createdBy: unknown) =>
            scheduler.jobs.create(smoke({ createdBy: createdBy as string }));

        it("has a NUL character dropped and half a surrogate pair replaced, whichever call creates the job; its runs carry it as stored", async () => {
            ctx.clock.set("2007-07-06T12:00:00.000Z");
            const created = await owned(`user_test${NUL}_owner`);
            expect(created.createdBy).toBe("user_test_owner");
            expect((await theJob(created.id)).createdBy).toBe("user_test_owner");
            const ensured = await scheduler.jobs.ensure({
                ...smoke({ createdBy: `${NUL}user_test_\ud83d${NUL}` }),
                jobKey: "owned",
            });
            expect(ensured).toMatchObject({ created: true, job: { createdBy: "user_test_�" } });

            const { run } = await scheduler.jobs.runNow(ctx.companyId, created.id, {
                deliver: false,
            });
            expect(run.createdBy).toBe("user_test_owner");
        });

        it.each<[string, unknown]>([
            ["a number", 7],
            ["an object", { id: "user_test_owner" }],
            ["a list", ["user_test_owner"]],
            ["true", true],
        ])("is refused by name when it is %s: an owner is text", async (_label, createdBy) => {
            ctx.clock.set("2007-07-06T13:00:00.000Z");
            const attempt = owned(createdBy);
            await expect(attempt).rejects.toBeInstanceOf(ValidationError);
            await expect(attempt).rejects.toMatchObject({
                field: "createdBy",
                message: "createdBy must be text",
            });
            expect(await scheduler.jobs.list({ companyId: ctx.companyId })).toEqual([]);
        });

        it("may be 256 characters long once it is cleaned, and no longer", async () => {
            ctx.clock.set("2007-07-06T14:00:00.000Z");
            const longest = "u".repeat(256);
            expect((await owned(longest)).createdBy).toBe(longest);
            // 259 characters as handed in, 256 as stored.
            const padded = `${NUL}${"u".repeat(128)}${NUL}${"u".repeat(128)}${NUL}`;
            expect((await owned(padded)).createdBy).toBe(longest);

            // One more is too long, and a NUL in it makes no room.
            for (const tooLong of [`${longest}u`, `${longest}u${NUL}`]) {
                const attempt = owned(tooLong);
                await expect(attempt).rejects.toBeInstanceOf(ValidationError);
                await expect(attempt).rejects.toMatchObject({
                    field: "createdBy",
                    message: "createdBy must be at most 256 characters",
                });
            }
            // Nobody is still nobody.
            expect((await owned(null)).createdBy).toBeNull();
            expect((await owned(undefined)).createdBy).toBeNull();
            expect(await scheduler.jobs.list({ companyId: ctx.companyId })).toHaveLength(4);
        });
    });
});
