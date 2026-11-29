/**
 * Cancelling a run, and what becomes of its children when a run ends — on a
 * real Postgres, driven the way a subapp and the Inngest functions drive it.
 *
 * Each test replays a scenario in which the service once went wrong:
 *
 * - A cancel that named another workspace's run took that workspace's row
 *   locks on its way to "not found", and kept its job from firing.
 * - A cancel that arrived during a run's last phase, or after the run had
 *   ended, did not stop a child the parent had stopped waiting for.
 * - A cancel waited on Inngest for as long as Inngest stayed silent, and a
 *   repeated cancel sent no notice at all.
 * - A child whose function gave up was recorded as one the parent had
 *   merely stopped waiting for.
 *
 * And what the fixes for those left, closed since:
 *
 * - A child recorded as given up while it was in fact still at work could be
 *   neither stopped nor heard: it worked on to its own limit, and what it
 *   handed in was refused.
 * - "Gave up" was told from "still at work" by the run's deadline to the
 *   millisecond, read off a clock; how near the deadline it is still
 *   believed is now a setting.
 * - A publisher that threw on the spot, or answered with something other
 *   than a promise, failed a cancel that had already happened.
 * - A cancel that named no workspace was looked up in none: by id alone.
 *
 * The clock is set in 2005, which no other suite uses: one test counts what
 * passes do, and a pass looks at every due job in the database. Runs are
 * started by hand on jobs whose own slot is two centuries away, so no pass of
 * any suite ever touches them.
 */
import type { AgentModelPort } from "@launchstack/llm";
import { ValidationError } from "@launchstack/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ModelPortFactory } from "../src/agent";
import { smokeWorkflow } from "../src/builtin";
import type { SchedulerConfigOverrides } from "../src/config";
import { SchedulerNotFoundError } from "../src/errors";
import type { DelegatedChild } from "../src/executor";
import type { LoggerPort, RunPublisher, SchedulerDeps } from "../src/ports";
import { createScheduler, type Scheduler } from "../src/service";
import { recordingPublisher, scriptedModel, submits, type ScriptedTurn } from "../src/testing";
import { runSchedulerTick } from "../src/tick";
import type { JsonObject, JsonValue } from "../src/types";
import {
    createWorkflowRegistry,
    defineWorkflow,
    type ChildOutcomeView,
    type WorkflowDefinition,
} from "../src/workflow";

import {
    TEST_DATABASE_URL,
    createCompany,
    iso,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** The promise's value, or a failure once `ms` have passed: a call that hangs fails its test instead. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
        promise,
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`still pending after ${ms} ms`)), ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

/** Rejects when the phase is told to stop; never settles on its own. */
const untilStopped = (signal: AbortSignal) =>
    new Promise<never>((_, reject) => {
        const stop = () => reject(new Error("stopped"));
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
    });

/**
 * A run with two children, one of which takes real time: `fast` answers at
 * once, `slow` does a unit of work every few milliseconds until its signal
 * says stop (or the test lets it end). The last phase can be made to wait, so
 * that a cancel can arrive while it is under way.
 */
function straggling(options: { lastPhaseWaits: boolean }) {
    let started!: () => void;
    let entered!: () => void;
    let letGo!: () => void;
    const whenReleased = new Promise<void>(resolve => (letGo = resolve));
    /** Who is waiting for the slow child to have done how much. */
    const waiting: { units: number; wake: () => void }[] = [];
    const probe = {
        /** Settles when the slow child has begun its work. */
        childStarted: new Promise<void>(resolve => (started = resolve)),
        /** Settles when the last phase has begun. */
        lastPhaseStarted: new Promise<void>(resolve => (entered = resolve)),
        /** Units of work the slow child has done. */
        units: 0,
        /** The slow child left its work because its signal fired. */
        stoppedBySignal: false,
        released: false,
        /** Let the slow child, and a waiting last phase, end on their own. */
        release() {
            probe.released = true;
            letGo();
        },
        /** Settles once the slow child has done this many more units of work than it has now. */
        moreUnits(count: number): Promise<void> {
            const units = probe.units + count;
            return new Promise<void>(wake => void waiting.push({ units, wake }));
        },
    };
    const workflow = defineWorkflow({
        subapp: "vantage",
        name: "straggling",
        version: "1",
        plan: async () => ({
            kind: "delegate",
            tasks: [
                { id: "fast", title: "Fast", instructions: "Answers at once." },
                { id: "slow", title: "Slow", instructions: "Works until it is stopped." },
            ],
        }),
        async runChild(context, task): Promise<JsonValue> {
            if (task.id !== "slow") return { part: task.id };
            started();
            while (!context.signal.aborted && !probe.released) {
                probe.units += 1;
                for (const waiter of waiting) if (probe.units >= waiter.units) waiter.wake();
                await pause(5);
            }
            if (context.signal.aborted) {
                probe.stoppedBySignal = true;
                throw new Error("stopped by the signal");
            }
            return { units: probe.units };
        },
        async synthesize(context, outcomes) {
            entered();
            if (options.lastPhaseWaits) {
                await Promise.race([untilStopped(context.signal), whenReleased]);
            }
            return {
                delivered: outcomes
                    .filter(outcome => outcome.status === "succeeded")
                    .map(outcome => outcome.id),
            };
        },
    });
    return { workflow, probe };
}

/** A run with two children whose last phase, in code, keeps what it was told about them. */
function reporting() {
    const told: ChildOutcomeView[][] = [];
    const workflow = defineWorkflow({
        subapp: "vantage",
        name: "reporting",
        version: "1",
        plan: async () => ({
            kind: "delegate",
            tasks: ["part-1", "part-2"].map(id => ({
                id,
                title: `Report ${id}`,
                instructions: `Report back as ${id}.`,
            })),
        }),
        runChild: async (_context, task) => ({ part: task.id }),
        async synthesize(_context, outcomes) {
            told.push(outcomes);
            return {
                delivered: outcomes
                    .filter(outcome => outcome.status === "succeeded")
                    .map(outcome => outcome.id),
            };
        },
    });
    return { workflow, told };
}

/** The same shape with every phase left to the agent. */
const agendaWorkflow = defineWorkflow({
    subapp: "vantage",
    name: "agenda",
    version: "1",
    agent: {
        model: { route: "reasoning", maxTurns: 3 },
        prompts: { system: "You prepare the weekly agenda." },
    },
});

/**
 * How long a step that should take milliseconds may take before its test
 * fails instead of hanging. Nothing here waits longer than a fraction of a
 * second when it works; this limit and the suite's own are generous so that
 * a busy machine does not turn a slow query into a failure.
 */
const STEP_LIMIT_MS = 10_000;

describe.skipIf(!TEST_DATABASE_URL)("cancelling a run (integration)", { timeout: 60_000 }, () => {
    let ctx: TestContext;
    /** A second workspace: the one whose runs are named by a caller that does not own them. */
    let victim: bigint;
    let slot = Date.parse("2005-01-01T00:00:00.000Z");
    /** Every job's own slot: later than any suite sets its clock, so the job is never due. */
    const parked = new Date("2199-01-01T00:00:00.000Z");
    let tokens = 0;
    const token = () => `inngest-run-test-cancel-${String(++tokens).padStart(4, "0")}`;
    /** Phases look for a cancellation every 50 ms here (5 s in a deployment). */
    const quick: SchedulerConfigOverrides = { cancelCheckMs: 50 };

    beforeAll(async () => {
        ctx = await openTestContext("cancel", { now: "2005-01-01T00:00:00.000Z" });
        await ctx.handle.client`
            DELETE FROM pdr_ai_v2_company WHERE name = ${"scheduler-test-cancel-victim"}`;
        victim = await createCompany(ctx.handle, "cancel-victim");
    });
    afterAll(async () => {
        if (!ctx) return;
        await ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE id = ${victim.toString()}`;
        await ctx.close();
    });

    function build(
        publisher: RunPublisher,
        options: {
            workflows?: WorkflowDefinition[];
            config?: SchedulerConfigOverrides;
            turns?: ScriptedTurn[];
            /** A model of the test's own making, instead of one that plays `turns`. */
            models?: ModelPortFactory;
            logger?: LoggerPort;
            /** Another connection pool than the suite's own. */
            db?: SchedulerDeps["db"];
        } = {}
    ) {
        const model = scriptedModel(options.turns ?? []);
        const scheduler = createScheduler({
            db: options.db ?? ctx.handle.db,
            clock: ctx.clock,
            registry: createWorkflowRegistry([
                smokeWorkflow,
                agendaWorkflow,
                ...(options.workflows ?? []),
            ]),
            publisher,
            models: options.models ?? model.models,
            config: options.config,
            logger: options.logger,
            onEvent: event => void ctx.events.push(event),
        });
        return { scheduler, model };
    }

    /** A scheduler whose publisher records what it was asked to send. */
    function service(options: Parameters<typeof build>[1] = {}) {
        const publisher = recordingPublisher();
        return { ...build(publisher, options), publisher };
    }

    /** A logger that keeps what it was given. */
    function capturingLogger() {
        const lines: { level: string; obj: unknown; msg: string | undefined }[] = [];
        const write =
            (level: string) =>
            (obj: Record<string, unknown> | string, msg?: string): void =>
                void lines.push({ level, obj, msg });
        const logger: LoggerPort = {
            debug: write("debug"),
            info: write("info"),
            warn: write("warn"),
            error: write("error"),
        };
        /** What was logged at a level, in order. */
        const said = (level: string) =>
            lines.filter(line => line.level === level).map(({ obj, msg }) => ({ obj, msg }));
        return { logger, warnings: () => said("warn"), said };
    }

    interface RunOptions {
        companyId?: bigint;
        subapp?: string;
        workflow?: string;
        input?: JsonObject;
        allowPartialResults?: boolean;
        runTimeoutSeconds?: number;
    }

    /** A queued run on a day of its own: started by hand, not yet sent to anyone. */
    async function queuedRun(
        scheduler: Scheduler,
        options: RunOptions = {}
    ): Promise<{ jobId: number; runId: number }> {
        slot += 86_400_000;
        ctx.clock.set(new Date(slot));
        const companyId = options.companyId ?? ctx.companyId;
        const job = await scheduler.jobs.create({
            companyId,
            subapp: options.subapp ?? "scheduler",
            workflow: options.workflow ?? "smoke",
            name: "Cancel test",
            schedule: { kind: "once", at: parked },
            input: options.input,
            allowPartialResults: options.allowPartialResults,
            runTimeoutSeconds: options.runTimeoutSeconds,
        });
        const { run } = await scheduler.jobs.runNow(companyId, job.id, { deliver: false });
        return { jobId: job.id, runId: run.id };
    }

    /** A run whose parent has claimed it, planned, and is waiting for its children. */
    async function delegated(
        scheduler: Scheduler,
        options: RunOptions
    ): Promise<{ jobId: number; runId: number; parent: string; children: DelegatedChild[] }> {
        const { jobId, runId } = await queuedRun(scheduler, options);
        const parent = token();
        await scheduler.executor.claim({ runId, claimToken: parent });
        const planned = await scheduler.executor.plan({ runId, claimToken: parent });
        if (planned.state !== "delegated") throw new Error(`expected a plan, got ${planned.state}`);
        return { jobId, runId, parent, children: planned.children };
    }

    /** One child from claim to its own outcome, as its function would run it. */
    async function runChildToItsEnd(scheduler: Scheduler, taskId: number) {
        const worker = token();
        await scheduler.executor.claimChild({ taskId, claimToken: worker });
        return scheduler.executor.executeChild({ taskId, claimToken: worker });
    }

    const stored = async (scheduler: Scheduler, runId: number, companyId = ctx.companyId) => {
        const run = await scheduler.runs.get(companyId, runId);
        if (!run) throw new Error(`run ${runId} is not in workspace ${companyId}`);
        return run;
    };

    /** A run and its children exactly as the tables hold them, to show that nothing was written. */
    async function rowsOfRun(runId: number) {
        const runs = await ctx.handle.client`
            SELECT id, status, error_code, error_message, finished_at, updated_at
            FROM pdr_ai_v2_scheduler_runs WHERE id = ${runId}`;
        const children = await ctx.handle.client`
            SELECT id, status, error_code, error_message, late, timed_out_at, finished_at, updated_at
            FROM pdr_ai_v2_scheduler_child_tasks WHERE run_id = ${runId} ORDER BY position`;
        return { run: { ...runs[0] }, children: children.map(child => ({ ...child })) };
    }

    describe("a cancel that names another workspace's run", () => {
        const TABLES = {
            job: "pdr_ai_v2_scheduler_jobs",
            run: "pdr_ai_v2_scheduler_runs",
        } as const;

        /** Hold one row's lock in a session of its own until `release` is called. */
        async function holdRow(
            table: keyof typeof TABLES,
            id: number
        ): Promise<{ release(): Promise<void> }> {
            let letGo!: () => void;
            const held = new Promise<void>(resolve => (letGo = resolve));
            let taken!: () => void;
            const locked = new Promise<void>(resolve => (taken = resolve));
            const session = ctx.handle.client.begin(async tx => {
                await tx`SELECT id FROM ${tx(TABLES[table])} WHERE id = ${id} FOR UPDATE`;
                taken();
                await held;
            });
            await Promise.race([locked, session]);
            return {
                async release() {
                    letGo();
                    await session;
                },
            };
        }

        /** Could another session lock this row right now? False when something holds it. */
        async function lockable(table: keyof typeof TABLES, id: number): Promise<boolean> {
            try {
                await ctx.handle.client.begin(async tx => {
                    await tx`
                        SELECT id FROM ${tx(TABLES[table])} WHERE id = ${id} FOR UPDATE NOWAIT`;
                });
                return true;
            } catch (error) {
                // 55P03: lock_not_available.
                if ((error as { code?: string }).code === "55P03") return false;
                throw error;
            }
        }

        /** Sessions of this database that are waiting for a lock, as Postgres reports them. */
        async function sessionsWaitingForALock(): Promise<number> {
            const [row] = await ctx.handle.client`
                SELECT count(*)::int AS waiting
                FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            return Number(row!.waiting);
        }

        /**
         * Other sessions that have locked rows of the job or run table and not
         * yet let go: a `SELECT … FOR UPDATE` leaves this mark on the table
         * until its transaction ends.
         */
        async function sessionsHoldingJobOrRunRows(): Promise<number> {
            const [row] = await ctx.handle.client`
                SELECT count(DISTINCT pid)::int AS holding
                FROM pg_locks
                WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
                  AND relation IN (${TABLES.job}::regclass, ${TABLES.run}::regclass)
                  AND mode = 'RowShareLock'
                  AND pid <> pg_backend_pid()`;
            return Number(row!.holding);
        }

        /**
         * Do `work` while six callers of this suite's own workspace cancel
         * the victim's run over and over, back to back, from a connection
         * pool of their own (a web app, next to the worker).
         */
        async function duringRefusedCancels<T>(
            runId: number,
            work: () => Promise<T>
        ): Promise<{ result: T; refused: number; otherOutcomes: number }> {
            const web = await ctx.otherWorker();
            const { scheduler: app } = service({ db: web.deps.db });
            let stop = false;
            let refused = 0;
            let otherOutcomes = 0;
            const callers = Array.from({ length: 6 }, async () => {
                while (!stop) {
                    await app.runs.cancel(ctx.companyId, runId).then(
                        () => void (otherOutcomes += 1),
                        (error: unknown) =>
                            void (error instanceof SchedulerNotFoundError
                                ? (refused += 1)
                                : (otherOutcomes += 1))
                    );
                }
            });
            try {
                const result = await work();
                return { result, refused, otherOutcomes };
            } finally {
                stop = true;
                await Promise.all(callers);
                await web.close();
            }
        }

        it("is refused at once, though another session holds that workspace's job row or run row", async () => {
            const { scheduler, publisher } = service();
            const { jobId, runId } = await queuedRun(scheduler, { companyId: victim });

            for (const [table, id] of [
                ["job", jobId],
                ["run", runId],
            ] as const) {
                const holder = await holdRow(table, id);
                try {
                    let settled = false;
                    const answer = scheduler.runs
                        .cancel(ctx.companyId, runId)
                        .then(
                            () => "cancelled",
                            (error: unknown) => error
                        )
                        .finally(() => (settled = true));
                    // Look until the call has answered or Postgres shows a
                    // session waiting for a lock, whichever comes first.
                    let waiting = 0;
                    for (let look = 0; look < 200 && !settled && waiting === 0; look++) {
                        waiting = await sessionsWaitingForALock();
                        if (!settled && waiting === 0) await pause(10);
                    }
                    expect(waiting, `sessions waiting for a lock, ${table} row held`).toBe(0);
                    expect(settled, `the call has answered, ${table} row held`).toBe(true);
                    expect(await answer).toBeInstanceOf(SchedulerNotFoundError);
                } finally {
                    await holder.release();
                }
            }
            // The owner's run is as it was, and nobody told Inngest anything.
            expect((await stored(scheduler, runId, victim)).status).toBe("queued");
            expect(publisher.cancelled).toEqual([]);
        });

        it("takes no lock on that workspace's rows, however many such calls are in flight", async () => {
            const { scheduler } = service();
            const { jobId, runId } = await queuedRun(scheduler, { companyId: victim });
            const before = await rowsOfRun(runId);

            const { result, refused, otherOutcomes } = await duringRefusedCancels(
                runId,
                async () => {
                    const seen = { holding: 0, jobRowHeld: 0, runRowHeld: 0 };
                    for (let probe = 0; probe < 40; probe++) {
                        if ((await sessionsHoldingJobOrRunRows()) > 0) seen.holding += 1;
                        if (!(await lockable("job", jobId))) seen.jobRowHeld += 1;
                        if (!(await lockable("run", runId))) seen.runRowHeld += 1;
                    }
                    return seen;
                }
            );

            // Every one of them was told the run does not exist…
            expect(otherOutcomes).toBe(0);
            expect(refused).toBeGreaterThan(0);
            // …and at none of the forty looks did any of them hold a row.
            expect(result).toEqual({ holding: 0, jobRowHeld: 0, runRowHeld: 0 });
            expect(await rowsOfRun(runId)).toEqual(before);
        });

        it("does not make a pass step round that workspace's due job", async () => {
            const { scheduler } = service();
            slot += 86_400_000;
            ctx.clock.set(new Date(slot));
            // The victim's job fires every minute; the run the callers name is one of its own.
            const job = await scheduler.jobs.create({
                companyId: victim,
                subapp: "scheduler",
                workflow: "smoke",
                name: "Victim, every minute",
                schedule: { kind: "interval", everySeconds: 60 },
            });
            const { run } = await scheduler.jobs.runNow(victim, job.id, { deliver: false });
            const first = job.nextRunAt!.getTime();
            const minutes = 30;

            try {
                const { result, refused, otherOutcomes } = await duringRefusedCancels(
                    run.id,
                    async () => {
                        let steppedRound = 0;
                        // Thirty passes, a minute apart, each with one slot of the job just due.
                        for (let minute = 0; minute < minutes; minute++) {
                            ctx.clock.set(new Date(first + minute * 60_000));
                            const pass = await runSchedulerTick(ctx.deps);
                            if (pass.deferredJobIds.includes(job.id)) steppedRound += 1;
                        }
                        return { steppedRound };
                    }
                );

                expect(otherOutcomes).toBe(0);
                expect(refused).toBeGreaterThan(0);
                expect(result).toEqual({ steppedRound: 0 });
                // Every slot was taken by the pass that found it due, as an ordinary run.
                const slots = (await runsOfJob(ctx, job.id)).filter(row => row.id !== run.id);
                expect(
                    slots.map(row => [iso(row.scheduled_instant), row.trigger, row.status])
                ).toEqual(
                    Array.from({ length: minutes }, (_, minute) => [
                        new Date(first + minute * 60_000).toISOString(),
                        "schedule",
                        "queued",
                    ])
                );
                expect((await stored(scheduler, run.id, victim)).status).toBe("queued");
            } finally {
                // Later tests set the clock days on; this job must not be due then.
                await scheduler.jobs.archive(victim, job.id);
            }
        });

        it("cannot read, list or cancel that workspace's runs at any stage, nor stop their children", async () => {
            const { scheduler, publisher } = service();
            // Three runs of the victim: queued; waiting for its children; and
            // ended, with a child it stopped waiting for that has not reported.
            const queued = await queuedRun(scheduler, { companyId: victim });
            const waiting = await delegated(scheduler, {
                companyId: victim,
                input: { children: 2 },
            });
            await scheduler.executor.claimChild({
                taskId: waiting.children[0]!.taskId,
                claimToken: token(),
            });
            const ended = await delegated(scheduler, {
                companyId: victim,
                input: { children: 2 },
                allowPartialResults: true,
                runTimeoutSeconds: 60,
            });
            await runChildToItsEnd(scheduler, ended.children[0]!.taskId);
            await scheduler.executor.claimChild({
                taskId: ended.children[1]!.taskId,
                claimToken: token(),
            });
            ctx.clock.advance(61_000);
            expect(
                await scheduler.executor.finish({ runId: ended.runId, claimToken: ended.parent })
            ).toEqual({ state: "finished", runId: ended.runId, status: "partial" });
            ctx.clock.advance(1000);

            for (const { jobId, runId } of [queued, waiting, ended]) {
                const before = await rowsOfRun(runId);
                expect(await scheduler.runs.get(ctx.companyId, runId)).toBeNull();
                expect(await scheduler.runs.list({ companyId: ctx.companyId, jobId })).toEqual([]);
                await expect(
                    scheduler.runs.cancel(ctx.companyId, runId, "not mine to cancel")
                ).rejects.toBeInstanceOf(SchedulerNotFoundError);
                expect(await rowsOfRun(runId)).toEqual(before);
            }
            // The same answer a run that does not exist at all gets.
            await expect(
                scheduler.runs.cancel(ctx.companyId, 2_000_000_000)
            ).rejects.toBeInstanceOf(SchedulerNotFoundError);
            const mine = await scheduler.runs.list({ companyId: ctx.companyId, limit: 200 });
            expect(mine.every(run => run.companyId === ctx.companyId)).toBe(true);
            expect(publisher.cancelled).toEqual([]);

            // The owner sees them as they are…
            const statuses = async (runId: number) =>
                (await stored(scheduler, runId, victim)).children.map(child => child.status);
            expect((await stored(scheduler, queued.runId, victim)).status).toBe("queued");
            expect(await statuses(waiting.runId)).toEqual(["running", "pending"]);
            expect(await statuses(ended.runId)).toEqual(["succeeded", "timed_out"]);
            // …and its own cancels do reach the children: the one left at
            // work by the run that ended, and both of the run that waits.
            const afterTheEnd = await scheduler.runs.cancel(victim, ended.runId);
            expect(await statuses(ended.runId)).toEqual(["succeeded", "cancelled"]);
            expect(afterTheEnd).toMatchObject({ cancelled: false, childrenStopped: 1 });
            expect(await scheduler.runs.cancel(victim, waiting.runId)).toMatchObject({
                cancelled: true,
                childrenStopped: 2,
            });
            expect(await statuses(waiting.runId)).toEqual(["cancelled", "cancelled"]);
            expect(publisher.cancelled).toEqual([ended.runId, waiting.runId]);
        });

        // A cancel finds its run by id and workspace. Handed no workspace at
        // all it used to look by id alone, and cancelled whatever run had it,
        // whoever's; handed the owner's id as a number or as text, it took
        // that for the workspace.
        it("is refused by name when it names no workspace at all, and the run is left alone", async () => {
            const { scheduler, publisher } = service();
            const { runId } = await queuedRun(scheduler, { companyId: victim });
            const before = await rowsOfRun(runId);

            for (const [label, companyId] of [
                ["nothing", undefined],
                ["null", null],
                ["0n", 0n],
                ["-1n", -1n],
                ["the owner's id as a plain number", Number(victim)],
                ["the owner's id as text", victim.toString()],
            ] as const) {
                const attempt = scheduler.runs.cancel(
                    companyId as unknown as bigint,
                    runId,
                    "whose run is this?"
                );
                await expect(attempt, label).rejects.toBeInstanceOf(ValidationError);
                await expect(attempt, label).rejects.toMatchObject({
                    field: "companyId",
                    message: "companyId must be a positive bigint",
                });
            }
            expect(await rowsOfRun(runId)).toEqual(before);
            expect((await stored(scheduler, runId, victim)).status).toBe("queued");
            expect(publisher.cancelled).toEqual([]);
        });
    });

    describe("a child at work when its run is cancelled", () => {
        it("is cancelled and stopped while the parent still waits for it, along with one that has not started", async () => {
            const { workflow, probe } = straggling({ lastPhaseWaits: false });
            const { scheduler, publisher } = service({ workflows: [workflow], config: quick });
            const { runId, parent, children } = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "straggling",
                allowPartialResults: true,
            });
            // `slow` is at work; `fast` is still waiting for its turn.
            const [fast, slow] = children;
            const worker = token();
            await scheduler.executor.claimChild({ taskId: slow!.taskId, claimToken: worker });
            const working = scheduler.executor.executeChild({
                taskId: slow!.taskId,
                claimToken: worker,
            });
            try {
                await probe.childStarted;
                expect((await stored(scheduler, runId)).status).toBe("waiting_for_children");

                const result = await scheduler.runs.cancel(ctx.companyId, runId, "not needed");
                expect(result.cancelled).toBe(true);
                expect(
                    (await stored(scheduler, runId)).children.map(child => [
                        child.childKey,
                        child.status,
                    ])
                ).toEqual([
                    ["fast", "cancelled"],
                    ["slow", "cancelled"],
                ]);

                expect(await within(working, STEP_LIMIT_MS)).toEqual({
                    taskId: slow!.taskId,
                    childKey: "slow",
                    status: "cancelled",
                    late: false,
                });
                expect(probe.stoppedBySignal).toBe(true);
                expect((await stored(scheduler, runId)).children[1]).toMatchObject({
                    status: "cancelled",
                    errorCode: "run_cancelled",
                    result: null,
                    late: false,
                });
                expect(publisher.cancelled).toEqual([runId]);
                // The child that had not started is not started by a late delivery…
                expect(
                    await scheduler.executor.claimChild({
                        taskId: fast!.taskId,
                        claimToken: token(),
                    })
                ).toMatchObject({ state: "skipped", reason: "finished", status: "cancelled" });
                // …and the parent's last step, arriving afterwards, finds the run ended.
                expect(await scheduler.executor.finish({ runId, claimToken: parent })).toEqual({
                    state: "finished",
                    runId,
                    status: "cancelled",
                });
            } finally {
                probe.release();
                await working.catch(() => undefined);
            }
        });

        it("is cancelled at once and stopped when the cancel arrives during the last phase", async () => {
            const { workflow, probe } = straggling({ lastPhaseWaits: true });
            const { scheduler, publisher } = service({ workflows: [workflow], config: quick });
            const { runId, parent, children } = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "straggling",
                allowPartialResults: true,
                runTimeoutSeconds: 60,
            });
            const [fast, slow] = children;
            await runChildToItsEnd(scheduler, fast!.taskId);
            const worker = token();
            await scheduler.executor.claimChild({ taskId: slow!.taskId, claimToken: worker });
            const working = scheduler.executor.executeChild({
                taskId: slow!.taskId,
                claimToken: worker,
            });
            let finishing: ReturnType<Scheduler["executor"]["finish"]> | undefined;
            try {
                await probe.childStarted;
                // The run's deadline passes with the child still at work: the
                // parent's wait is over and its last step begins.
                ctx.clock.advance(61_000);
                finishing = scheduler.executor.finish({ runId, claimToken: parent });
                await probe.lastPhaseStarted;
                const overrun = await stored(scheduler, runId);
                expect(overrun.status).toBe("waiting_for_children");
                expect(overrun.children[1]).toMatchObject({
                    childKey: "slow",
                    status: "timed_out",
                    errorMessage: "The parent stopped waiting before the child finished",
                    finishedAt: null,
                });

                ctx.clock.advance(2000);
                const cancelledAt = ctx.clock.now();
                const result = await scheduler.runs.cancel(ctx.companyId, runId, "it has overrun");
                expect(result.cancelled).toBe(true);
                expect(result.run).toMatchObject({
                    status: "cancelled",
                    errorMessage: "it has overrun",
                });
                // At once: the row says so before the child's phase has looked.
                const cancelled = await stored(scheduler, runId);
                expect(cancelled.children.map(child => [child.childKey, child.status])).toEqual([
                    ["fast", "succeeded"],
                    ["slow", "cancelled"],
                ]);
                expect(cancelled.children[1]).toMatchObject({
                    errorCode: "run_cancelled",
                    errorMessage: "The run was cancelled",
                    result: null,
                    late: false,
                });
                expect(iso(cancelled.children[1]!.finishedAt)).toBe(iso(cancelledAt));
                expect(result.childrenStopped).toBe(1);

                // The child's phase sees it at its next look, and stops working.
                expect(await within(working, STEP_LIMIT_MS)).toEqual({
                    taskId: slow!.taskId,
                    childKey: "slow",
                    status: "cancelled",
                    late: false,
                });
                expect(probe.stoppedBySignal).toBe(true);
                // So does the last phase.
                expect(await within(finishing, STEP_LIMIT_MS)).toEqual({
                    state: "finished",
                    runId,
                    status: "cancelled",
                });
                // Nothing the child did was written over the cancellation.
                const end = await stored(scheduler, runId);
                expect(end.children).toEqual(cancelled.children);
                expect(end).toMatchObject({ status: "cancelled", result: null });
                expect(publisher.cancelled).toEqual([runId]);
            } finally {
                probe.release();
                await Promise.allSettled([working, finishing]);
            }
        });

        it("cannot write its outcome over such a cancel when it ends its work on its own", async () => {
            const { workflow, probe } = straggling({ lastPhaseWaits: true });
            // No look for a cancellation happens within this test: the child
            // is not stopped, it finishes by itself after the cancel.
            const { scheduler } = service({
                workflows: [workflow],
                config: { cancelCheckMs: 600_000 },
            });
            const { runId, parent, children } = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "straggling",
                allowPartialResults: true,
                runTimeoutSeconds: 60,
            });
            const slow = children[1]!;
            const worker = token();
            await scheduler.executor.claimChild({ taskId: slow.taskId, claimToken: worker });
            const working = scheduler.executor.executeChild({
                taskId: slow.taskId,
                claimToken: worker,
            });
            let finishing: ReturnType<Scheduler["executor"]["finish"]> | undefined;
            try {
                await probe.childStarted;
                ctx.clock.advance(61_000);
                finishing = scheduler.executor.finish({ runId, claimToken: parent });
                await probe.lastPhaseStarted;

                expect((await scheduler.runs.cancel(ctx.companyId, runId)).cancelled).toBe(true);
                const cancelled = (await stored(scheduler, runId)).children[1]!;
                expect(cancelled.status).toBe("cancelled");

                // The child hands in its result a moment later.
                ctx.clock.advance(5000);
                probe.release();
                expect(await within(working, STEP_LIMIT_MS)).toEqual({
                    taskId: slow.taskId,
                    childKey: "slow",
                    status: "cancelled",
                    late: false,
                });
                expect(probe.stoppedBySignal).toBe(false);
                // Neither it nor the last phase, which also ran to its end, wrote anything.
                expect(await within(finishing, STEP_LIMIT_MS)).toEqual({
                    state: "finished",
                    runId,
                    status: "cancelled",
                });
                const end = await stored(scheduler, runId);
                expect(end.children[1]).toEqual(cancelled);
                expect(end).toMatchObject({ status: "cancelled", result: null });
            } finally {
                probe.release();
                await Promise.allSettled([working, finishing]);
            }
        });

        it("is called off by a cancel after the run has ended, which touches nothing else", async () => {
            const { workflow, probe } = straggling({ lastPhaseWaits: false });
            const { scheduler, publisher } = service({ workflows: [workflow], config: quick });
            const { jobId, runId, parent, children } = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "straggling",
                allowPartialResults: true,
                runTimeoutSeconds: 60,
            });
            const [fast, slow] = children;
            await runChildToItsEnd(scheduler, fast!.taskId);
            const worker = token();
            await scheduler.executor.claimChild({ taskId: slow!.taskId, claimToken: worker });
            const working = scheduler.executor.executeChild({
                taskId: slow!.taskId,
                claimToken: worker,
            });
            try {
                await probe.childStarted;
                // The parent gives up on the child and finishes without it.
                ctx.clock.advance(61_000);
                expect(await scheduler.executor.finish({ runId, claimToken: parent })).toEqual({
                    state: "finished",
                    runId,
                    status: "partial",
                });
                const ended = await stored(scheduler, runId);
                expect(ended.children[1]).toMatchObject({ status: "timed_out", finishedAt: null });

                ctx.clock.advance(30_000);
                const cancelledAt = ctx.clock.now();
                const result = await scheduler.runs.cancel(ctx.companyId, runId, "stop the rest");
                // The run had ended: it is not cancelled, and is returned as it stands.
                expect(result.cancelled).toBe(false);
                expect(result.run.status).toBe("partial");
                const after = await stored(scheduler, runId);
                expect(after.children[1]).toMatchObject({
                    childKey: "slow",
                    status: "cancelled",
                    errorCode: "run_cancelled",
                    errorMessage: "Cancelled after the run had ended",
                    result: null,
                    late: false,
                });
                expect(iso(after.children[1]!.finishedAt)).toBe(iso(cancelledAt));
                expect(result.childrenStopped).toBe(1);

                // The child stops, and stays cancelled.
                expect(await within(working, STEP_LIMIT_MS)).toEqual({
                    taskId: slow!.taskId,
                    childKey: "slow",
                    status: "cancelled",
                    late: false,
                });
                expect(probe.stoppedBySignal).toBe(true);
                const end = await stored(scheduler, runId);
                expect(end.children[1]).toEqual(after.children[1]);
                // The child that had delivered, and the run's own record, are as they were.
                expect(end.children[0]).toEqual(ended.children[0]);
                expect({ ...end, children: [] }).toEqual({ ...ended, children: [] });
                expect(end.missing?.map(item => [item.childKey, item.status])).toEqual([
                    ["slow", "timed_out"],
                ]);
                expect((await scheduler.jobs.get(ctx.companyId, jobId))!.status).toBe("active");
                // Inngest is told, once. A second cancel finds nothing to stop and says nothing.
                expect(publisher.cancelled).toEqual([runId]);
                expect(await scheduler.runs.cancel(ctx.companyId, runId)).toMatchObject({
                    cancelled: false,
                    childrenStopped: 0,
                });
                expect(publisher.cancelled).toEqual([runId]);
            } finally {
                probe.release();
                await working.catch(() => undefined);
            }
        });

        // The runbook sends an operator to the worker's log after a cancel,
        // and quotes the line for a child. A run's own phase has another.
        it("says in the worker's log what it stopped: a child by one line, the run's own phase by another", async () => {
            const { workflow, probe } = straggling({ lastPhaseWaits: true });
            const { logger, said } = capturingLogger();
            const { scheduler } = service({ workflows: [workflow], config: quick, logger });
            const { runId, parent, children } = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "straggling",
                allowPartialResults: true,
                runTimeoutSeconds: 60,
            });
            const [fast, slow] = children;
            await runChildToItsEnd(scheduler, fast!.taskId);
            const worker = token();
            await scheduler.executor.claimChild({ taskId: slow!.taskId, claimToken: worker });
            const working = scheduler.executor.executeChild({
                taskId: slow!.taskId,
                claimToken: worker,
            });
            let finishing: ReturnType<Scheduler["executor"]["finish"]> | undefined;
            try {
                await probe.childStarted;
                ctx.clock.advance(61_000);
                finishing = scheduler.executor.finish({ runId, claimToken: parent });
                await probe.lastPhaseStarted;
                await scheduler.runs.cancel(ctx.companyId, runId, "it has overrun");
                await within(Promise.all([working, finishing]), STEP_LIMIT_MS);

                const { traceId } = await stored(scheduler, runId);
                const stopped = said("info").filter(line =>
                    line.msg?.startsWith("scheduler stopped")
                );
                expect(stopped).toHaveLength(2);
                expect(stopped).toEqual(
                    expect.arrayContaining([
                        {
                            obj: {
                                traceId,
                                runId,
                                taskId: slow!.taskId,
                                childKey: "slow",
                                status: "cancelled",
                                errorCode: "run_cancelled",
                            },
                            msg: "scheduler stopped a child: its outcome was no longer wanted",
                        },
                        {
                            obj: { traceId, runId, phase: "finish", status: "cancelled" },
                            msg: "scheduler stopped a phase: its run had ended",
                        },
                    ])
                );
            } finally {
                probe.release();
                await Promise.allSettled([working, finishing]);
            }
        });
    });

    describe("the notice to Inngest", () => {
        it("does not hold the caller when Inngest takes the notice and never answers", async () => {
            const { logger, warnings } = capturingLogger();
            let noticed!: (status: string) => void;
            const statusWhenNoticed = new Promise<string>(resolve => (noticed = resolve));
            const asked: number[] = [];
            const { scheduler } = build(
                {
                    publish: async () => undefined,
                    async cancel({ runId }) {
                        asked.push(runId);
                        const [row] = await ctx.handle.client`
                            SELECT status FROM pdr_ai_v2_scheduler_runs WHERE id = ${runId}`;
                        noticed(String(row?.status));
                        await new Promise<never>(() => undefined);
                    },
                },
                { logger, config: { cancelNotifyTimeoutMs: 200 } }
            );
            const { runId } = await queuedRun(scheduler);

            const started = performance.now();
            const result = await within(
                scheduler.runs.cancel(ctx.companyId, runId, "user pressed cancel"),
                STEP_LIMIT_MS
            );
            const took = performance.now() - started;

            expect(result).toMatchObject({
                cancelled: true,
                run: { status: "cancelled", errorMessage: "user pressed cancel" },
            });
            // It waited for the notice as long as it is allowed to, and no longer.
            expect(took).toBeGreaterThanOrEqual(190);
            expect(asked).toEqual([runId]);
            // The run was cancelled before Inngest was asked: the wait was only for the notice.
            expect(await within(statusWhenNoticed, STEP_LIMIT_MS)).toBe("cancelled");
            expect((await stored(scheduler, runId)).status).toBe("cancelled");
            expect(warnings()).toEqual([
                {
                    obj: { runId, error: "no answer after 200 ms" },
                    msg: "scheduler could not notify Inngest of a cancelled run",
                },
            ]);
        });

        it("does not fail the call when Inngest refuses the notice", async () => {
            const { logger, warnings } = capturingLogger();
            const { scheduler } = build(
                {
                    publish: async () => undefined,
                    cancel: async () => {
                        throw new Error("inngest answered 500");
                    },
                },
                { logger }
            );
            const { runId } = await queuedRun(scheduler);

            const result = await scheduler.runs.cancel(ctx.companyId, runId);
            expect(result).toMatchObject({ cancelled: true, run: { status: "cancelled" } });
            expect((await stored(scheduler, runId)).status).toBe("cancelled");
            expect(warnings()).toEqual([
                {
                    obj: { runId, error: "inngest answered 500" },
                    msg: "scheduler could not notify Inngest of a cancelled run",
                },
            ]);
        });

        it("is sent again when a run that is already cancelled is cancelled again", async () => {
            const { scheduler, publisher } = service();
            const { runId } = await queuedRun(scheduler);

            expect((await scheduler.runs.cancel(ctx.companyId, runId, "first")).cancelled).toBe(
                true
            );
            expect(publisher.cancelled).toEqual([runId]);

            // The caller did not hear the answer, or the notice did not arrive, and asks again.
            ctx.clock.advance(5000);
            const again = await scheduler.runs.cancel(ctx.companyId, runId, "second");
            // Nothing was left to cancel, and the run keeps its first reason…
            expect(again.cancelled).toBe(false);
            expect(again.run).toMatchObject({ status: "cancelled", errorMessage: "first" });
            // …but Inngest is told once more.
            expect(publisher.cancelled).toEqual([runId, runId]);
            expect(again.childrenStopped).toBe(0);
        });

        it("is not sent for a run that ended by itself with nothing left to stop", async () => {
            const { scheduler, publisher } = service();
            const { runId } = await queuedRun(scheduler, { input: { children: 0 } });
            const parent = token();
            await scheduler.executor.claim({ runId, claimToken: parent });
            expect(await scheduler.executor.plan({ runId, claimToken: parent })).toEqual({
                state: "finished",
                runId,
                status: "succeeded",
            });

            expect(await scheduler.runs.cancel(ctx.companyId, runId)).toMatchObject({
                cancelled: false,
                run: { status: "succeeded" },
            });
            expect(publisher.cancelled).toEqual([]);
        });

        // The notice is best effort in every way a publisher can fail, not
        // only by a promise that rejects. One that threw before it had
        // returned a promise used to fail the call, after the run had
        // already been cancelled.
        it.each<[string, unknown, string]>([
            [
                "an error",
                new Error("no Inngest client is configured"),
                "no Inngest client is configured",
            ],
            ["something that is not an error", "inngest is not set up", "inngest is not set up"],
        ])(
            "does not fail the call when the publisher throws %s on the spot",
            async (_label, thrown, text) => {
                const { logger, warnings } = capturingLogger();
                const asked: number[] = [];
                const { scheduler } = build(
                    {
                        publish: async () => undefined,
                        // Not an async function: it throws before there is any promise.
                        cancel({ runId }): Promise<void> {
                            asked.push(runId);
                            throw thrown;
                        },
                    },
                    { logger }
                );
                const { runId } = await queuedRun(scheduler);

                const result = await within(
                    scheduler.runs.cancel(ctx.companyId, runId, "user pressed cancel"),
                    STEP_LIMIT_MS
                );
                expect(result).toMatchObject({
                    cancelled: true,
                    childrenStopped: 0,
                    run: { status: "cancelled", errorMessage: "user pressed cancel" },
                });
                expect((await stored(scheduler, runId)).status).toBe("cancelled");
                expect(asked).toEqual([runId]);
                expect(warnings()).toEqual([
                    {
                        obj: { runId, error: text },
                        msg: "scheduler could not notify Inngest of a cancelled run",
                    },
                ]);
            }
        );

        // A publisher written as a plain function may answer with anything.
        // Whatever it is, it has answered: that is not a failure to report,
        // and it used to be a TypeError thrown out of the cancel.
        it.each<[string, unknown]>([
            ["nothing", undefined],
            ["a word", "queued"],
            ["a number", 202],
        ])(
            "takes a publisher that answers with %s, and not with a promise, as told",
            async (_label, answer) => {
                const { logger, warnings } = capturingLogger();
                const asked: number[] = [];
                const { scheduler } = build(
                    {
                        publish: async () => undefined,
                        cancel({ runId }) {
                            asked.push(runId);
                            return answer as Promise<void>;
                        },
                    },
                    { logger }
                );
                const { runId } = await queuedRun(scheduler);

                const result = await within(
                    scheduler.runs.cancel(ctx.companyId, runId),
                    STEP_LIMIT_MS
                );
                expect(result).toMatchObject({
                    cancelled: true,
                    run: { status: "cancelled", errorMessage: "Cancelled" },
                });
                expect((await stored(scheduler, runId)).status).toBe("cancelled");
                expect(asked).toEqual([runId]);
                expect(warnings()).toEqual([]);
            }
        );
    });

    describe("a child whose function gave up", () => {
        const failure = "worker restarted: socket hang up";

        /** part-1 has delivered; part-2 was started by a function that then failed on every attempt. */
        async function withOneGivenUp(
            scheduler: Scheduler,
            options: { allowPartialResults?: boolean; runTimeoutSeconds?: number } = {}
        ) {
            const run = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "reporting",
                allowPartialResults: options.allowPartialResults ?? true,
                runTimeoutSeconds: options.runTimeoutSeconds ?? 600,
            });
            const [one, two] = run.children;
            await runChildToItsEnd(scheduler, one!.taskId);
            const worker = token();
            await scheduler.executor.claimChild({ taskId: two!.taskId, claimToken: worker });
            return { ...run, taskId: two!.taskId, worker };
        }

        it("is recorded failed with the function's error when the parent is woken before its deadline, and its failure handler changes nothing afterwards", async () => {
            const { workflow, told } = reporting();
            const { scheduler } = service({ workflows: [workflow] });
            const { runId, parent, taskId, worker } = await withOneGivenUp(scheduler);

            // Its invoke rejects half a minute in, nine and a half before the deadline.
            ctx.clock.advance(30_000);
            const wokenAt = ctx.clock.now();
            ctx.events.length = 0;
            expect(
                await scheduler.executor.finish({
                    runId,
                    claimToken: parent,
                    gaveUp: [{ childKey: "part-2", error: failure }],
                })
            ).toEqual({ state: "finished", runId, status: "partial" });

            const run = await stored(scheduler, runId);
            const child = run.children[1]!;
            expect(child).toMatchObject({
                childKey: "part-2",
                status: "failed",
                errorCode: "child_failed",
                errorMessage: failure,
                timedOutAt: null,
                late: false,
                result: null,
            });
            expect(iso(child.finishedAt)).toBe(iso(wokenAt));
            expect(ctx.events.filter(event => event.type === "child.finished")).toEqual([
                { type: "child.finished", subapp: "vantage", status: "failed", late: false },
            ]);
            // The run's own record and the last phase were told what really happened.
            expect(run.missing).toEqual([
                { childKey: "part-2", title: "Report part-2", status: "failed", reason: failure },
            ]);
            expect(told).toEqual([
                [
                    {
                        id: "part-1",
                        title: "Report part-1",
                        status: "succeeded",
                        result: { part: "part-1" },
                        error: null,
                    },
                    {
                        id: "part-2",
                        title: "Report part-2",
                        status: "failed",
                        result: null,
                        error: failure,
                    },
                ],
            ]);

            // The child's own failure handler arrives second.
            ctx.clock.advance(5000);
            await scheduler.executor.failChild({
                taskId,
                claimToken: worker,
                error: "the handler's wording of the same failure",
            });
            expect((await stored(scheduler, runId)).children[1]).toEqual(child);
        });

        it("stays timed out and open when the parent's wait ran out: it may still be at work, and may still report", async () => {
            const { workflow, told } = reporting();
            const { scheduler } = service({ workflows: [workflow] });
            const { runId, parent, taskId, worker } = await withOneGivenUp(scheduler);

            // The same child, named the same way, but the parent was woken by its deadline.
            ctx.clock.advance(601_000);
            const stoppedAt = ctx.clock.now();
            expect(
                await scheduler.executor.finish({
                    runId,
                    claimToken: parent,
                    gaveUp: [{ childKey: "part-2", error: failure }],
                })
            ).toEqual({ state: "finished", runId, status: "partial" });

            const run = await stored(scheduler, runId);
            const child = run.children[1]!;
            expect(child).toMatchObject({
                childKey: "part-2",
                status: "timed_out",
                errorCode: "timeout",
                errorMessage: "The parent stopped waiting before the child finished",
                finishedAt: null,
                late: false,
            });
            expect(iso(child.timedOutAt)).toBe(iso(stoppedAt));
            expect(run.missing?.map(item => [item.childKey, item.status])).toEqual([
                ["part-2", "timed_out"],
            ]);
            expect(told[0]![1]).toMatchObject({ id: "part-2", status: "timed_out" });

            // Whatever ends it later is still recorded, as late.
            ctx.clock.advance(5000);
            await scheduler.executor.failChild({ taskId, claimToken: worker, error: failure });
            const reported = (await stored(scheduler, runId)).children[1]!;
            expect(reported).toMatchObject({
                status: "failed",
                errorCode: "child_failed",
                errorMessage: failure,
                late: true,
            });
            expect(iso(reported.timedOutAt)).toBe(iso(stoppedAt));
            expect(iso(reported.finishedAt)).toBe(iso(ctx.clock.now()));
        });

        it("is told apart by the run's deadline, less the few seconds two clocks may differ by", async () => {
            const { workflow } = reporting();
            const { scheduler } = service({ workflows: [workflow] });
            const outcome = async (msAfterClaim: number) => {
                const { runId, parent } = await withOneGivenUp(scheduler, {
                    runTimeoutSeconds: 600,
                });
                ctx.clock.advance(msAfterClaim);
                await scheduler.executor.finish({
                    runId,
                    claimToken: parent,
                    gaveUp: [{ childKey: "part-2", error: failure }],
                });
                const child = (await stored(scheduler, runId)).children[1]!;
                return [child.status, child.finishedAt === null ? "open" : "closed"];
            };
            // More than the margin (five seconds) of the ten minutes left:
            // woken early, so the child's function gave up.
            expect(await outcome(594_999)).toEqual(["failed", "closed"]);
            // Inside the margin the wait may simply have run out, read on a
            // clock a moment behind: the child is taken to be still at work.
            expect(await outcome(595_000)).toEqual(["timed_out", "open"]);
            expect(await outcome(599_999)).toEqual(["timed_out", "open"]);
            // At the deadline itself the wait is over.
            expect(await outcome(600_000)).toEqual(["timed_out", "open"]);
        });

        // How near the deadline "gave up" is still believed is a setting
        // (`gaveUpMarginMs`), and nothing else decides it. A run of ten
        // minutes, its parent woken so far into them:
        it.each([
            // No margin: the deadline itself is the line, to the millisecond.
            [0, 599_999, "failed", "closed"],
            [0, 600_000, "timed_out", "open"],
            // A minute's margin: believed until a minute before the deadline…
            [60_000, 539_999, "failed", "closed"],
            // …and from then on the child is taken to be still at work: at
            // the minute itself, and 59 seconds before the deadline.
            [60_000, 540_000, "timed_out", "open"],
            [60_000, 541_000, "timed_out", "open"],
        ] as const)(
            "with a margin of %i ms, a parent woken %i ms into its ten minutes leaves the child %s and %s",
            async (gaveUpMarginMs, msAfterClaim, status, row) => {
                const { workflow } = reporting();
                const { scheduler } = service({
                    workflows: [workflow],
                    config: { gaveUpMarginMs },
                });
                const { runId, parent } = await withOneGivenUp(scheduler, {
                    runTimeoutSeconds: 600,
                });
                ctx.clock.advance(msAfterClaim);
                await scheduler.executor.finish({
                    runId,
                    claimToken: parent,
                    gaveUp: [{ childKey: "part-2", error: failure }],
                });
                const child = (await stored(scheduler, runId)).children[1]!;
                expect([child.status, child.finishedAt === null ? "open" : "closed"]).toEqual([
                    status,
                    row,
                ]);
            }
        );

        it("keeps its failure handler's error when the handler came first", async () => {
            const { workflow, told } = reporting();
            const { scheduler } = service({ workflows: [workflow] });
            const { runId, parent, taskId, worker } = await withOneGivenUp(scheduler);

            ctx.clock.advance(20_000);
            await scheduler.executor.failChild({
                taskId,
                claimToken: worker,
                error: "the handler's wording",
            });
            const recorded = (await stored(scheduler, runId)).children[1]!;
            expect(recorded).toMatchObject({
                status: "failed",
                errorCode: "child_failed",
                errorMessage: "the handler's wording",
                late: false,
            });

            ctx.clock.advance(10_000);
            expect(
                await scheduler.executor.finish({
                    runId,
                    claimToken: parent,
                    gaveUp: [{ childKey: "part-2", error: "what the invoke rejected with" }],
                })
            ).toEqual({ state: "finished", runId, status: "partial" });
            const run = await stored(scheduler, runId);
            expect(run.children[1]).toEqual(recorded);
            expect(run.missing?.map(item => item.reason)).toEqual(["the handler's wording"]);
            expect(told[0]![1]).toMatchObject({
                id: "part-2",
                status: "failed",
                error: "the handler's wording",
            });
        });

        it("is closed as failed when it never started, and a late delivery cannot start it", async () => {
            const { workflow, told } = reporting();
            const { scheduler } = service({ workflows: [workflow] });
            const { runId, parent, children } = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "reporting",
                allowPartialResults: true,
                runTimeoutSeconds: 600,
            });
            await runChildToItsEnd(scheduler, children[0]!.taskId);

            // part-2's function gave up before it could claim the child, and
            // Inngest passed no error on. A key no child has is ignored.
            ctx.clock.advance(15_000);
            expect(
                await scheduler.executor.finish({
                    runId,
                    claimToken: parent,
                    gaveUp: [
                        { childKey: "part-2" },
                        { childKey: "part-1" },
                        { childKey: "nobody" },
                    ],
                })
            ).toEqual({ state: "finished", runId, status: "partial" });

            const run = await stored(scheduler, runId);
            expect(run.children.map(child => [child.childKey, child.status])).toEqual([
                // Named, but it had already delivered: left as it was.
                ["part-1", "succeeded"],
                ["part-2", "failed"],
            ]);
            expect(run.children[1]).toMatchObject({
                errorCode: "child_failed",
                errorMessage: "The child's function gave up before it recorded an outcome",
                startedAt: null,
                timedOutAt: null,
            });
            expect(run.children[1]!.finishedAt).not.toBeNull();
            expect(told[0]!.map(outcome => [outcome.id, outcome.status])).toEqual([
                ["part-1", "succeeded"],
                ["part-2", "failed"],
            ]);
            expect(
                await scheduler.executor.claimChild({
                    taskId: children[1]!.taskId,
                    claimToken: token(),
                })
            ).toMatchObject({ state: "skipped", reason: "finished", status: "failed" });
        });

        it("fails a run that does not allow partial results, with the real reason on its record", async () => {
            const { workflow, told } = reporting();
            const { scheduler } = service({ workflows: [workflow] });
            const { runId, parent } = await withOneGivenUp(scheduler, {
                allowPartialResults: false,
            });

            ctx.clock.advance(30_000);
            expect(
                await scheduler.executor.finish({
                    runId,
                    claimToken: parent,
                    gaveUp: [{ childKey: "part-2", error: failure }],
                })
            ).toEqual({ state: "finished", runId, status: "failed" });
            const run = await stored(scheduler, runId);
            expect(run).toMatchObject({ status: "failed", errorCode: "children_failed" });
            expect(run.missing).toEqual([
                { childKey: "part-2", title: "Report part-2", status: "failed", reason: failure },
            ]);
            expect(run.children[1]).toMatchObject({ status: "failed", errorMessage: failure });
            expect(told).toEqual([]);
        });

        it("is described to the last agent phase as failed, with the function's error", async () => {
            const { scheduler, model } = service({
                turns: [
                    submits({
                        decision: "delegate",
                        tasks: [
                            { id: "a", title: "Alpha", instructions: "Do alpha." },
                            { id: "b", title: "Beta", instructions: "Do beta." },
                        ],
                    }),
                    submits({ summary: "Alpha is done." }),
                    submits({ summary: "Agenda from alpha only; beta failed." }),
                ],
            });
            const { runId, parent, children } = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "agenda",
                input: { goal: "Prepare Thursday" },
                allowPartialResults: true,
                runTimeoutSeconds: 600,
            });
            await runChildToItsEnd(scheduler, children[0]!.taskId);
            await scheduler.executor.claimChild({
                taskId: children[1]!.taskId,
                claimToken: token(),
            });

            ctx.clock.advance(30_000);
            expect(
                await scheduler.executor.finish({
                    runId,
                    claimToken: parent,
                    gaveUp: [{ childKey: "b", error: failure }],
                })
            ).toEqual({ state: "finished", runId, status: "partial" });

            expect(model.calls).toHaveLength(3);
            const shown = model.calls[2]!.transcript[0]!;
            const text = shown.role === "user" ? shown.text : "";
            expect(text).toContain(
                `<task id="b" status="failed">\nTitle: Beta\nNo result. ${failure}\n</task>`
            );
            expect(text).toContain("These tasks did not deliver: b.");
            expect(text).not.toContain("stopped waiting");
            expect((await stored(scheduler, runId)).result).toEqual({
                summary: "Agenda from alpha only; beta failed.",
            });
        });
    });

    // Which children "gave up" is what Inngest reports and a clock reading
    // confirms, and either can be wrong: Inngest reports a function as failed
    // while a worker is still inside its step, or the invokes timed out at
    // the deadline and this process read the clock as just before it. The
    // child is then recorded failed while it works. It used to work on to
    // its own limit, unreachable by a cancel, for a result nothing would take.
    describe("a child recorded as given up that is in fact still at work", () => {
        const failure = "function failed: connection reset";
        const STOPPED = "scheduler stopped a child: its outcome was no longer wanted";

        /** `fast` has delivered and `slow` is at work, its phase looking at its row every 50 ms. */
        async function withOneAtWork(
            scheduler: Scheduler,
            probe: ReturnType<typeof straggling>["probe"],
            options: { runTimeoutSeconds: number }
        ) {
            const run = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "straggling",
                allowPartialResults: true,
                runTimeoutSeconds: options.runTimeoutSeconds,
            });
            const [fast, slow] = run.children;
            await runChildToItsEnd(scheduler, fast!.taskId);
            const worker = token();
            await scheduler.executor.claimChild({ taskId: slow!.taskId, claimToken: worker });
            const working = scheduler.executor.executeChild({
                taskId: slow!.taskId,
                claimToken: worker,
            });
            await Promise.race([probe.childStarted, working]);
            return { ...run, taskId: slow!.taskId, worker, working };
        }

        it("is stopped at its next look, and its step returns the row as the parent recorded it", async () => {
            const { workflow, probe } = straggling({ lastPhaseWaits: false });
            const { logger, said } = capturingLogger();
            const { scheduler, publisher } = service({
                workflows: [workflow],
                config: quick,
                logger,
            });
            const { runId, parent, taskId, worker, working } = await withOneAtWork(
                scheduler,
                probe,
                { runTimeoutSeconds: 600 }
            );
            try {
                // Half a minute in, with nine and a half to go, the parent is
                // woken and told the child's function has failed.
                ctx.clock.advance(30_000);
                const wokenAt = ctx.clock.now();
                ctx.events.length = 0;
                expect(
                    await scheduler.executor.finish({
                        runId,
                        claimToken: parent,
                        gaveUp: [{ childKey: "slow", error: failure }],
                    })
                ).toEqual({ state: "finished", runId, status: "partial" });
                const recorded = (await stored(scheduler, runId)).children[1]!;
                expect(recorded).toMatchObject({
                    childKey: "slow",
                    status: "failed",
                    errorCode: "child_failed",
                    errorMessage: failure,
                    result: null,
                    late: false,
                });
                expect(iso(recorded.finishedAt)).toBe(iso(wokenAt));

                // Nothing it could hand in would be taken now, so it stops.
                expect(await within(working, STEP_LIMIT_MS)).toEqual({
                    taskId,
                    childKey: "slow",
                    status: "failed",
                    late: false,
                });
                expect(probe.stoppedBySignal).toBe(true);
                const run = await stored(scheduler, runId);
                expect(run.children[1]).toEqual(recorded);
                expect(run.children[0]).toMatchObject({ childKey: "fast", status: "succeeded" });
                expect(said("info").filter(line => line.msg === STOPPED)).toEqual([
                    {
                        obj: {
                            traceId: run.traceId,
                            runId,
                            taskId,
                            childKey: "slow",
                            status: "failed",
                            errorCode: "child_failed",
                        },
                        msg: STOPPED,
                    },
                ]);
                // It was counted once, as failed, when the parent recorded it.
                expect(ctx.events.filter(event => event.type === "child.finished")).toEqual([
                    { type: "child.finished", subapp: "vantage", status: "failed", late: false },
                ]);

                // The step run again (Inngest had not recorded its answer)
                // starts no work, and a cancel finds nothing left to stop.
                const units = probe.units;
                expect(
                    await scheduler.executor.executeChild({ taskId, claimToken: worker })
                ).toEqual({ taskId, childKey: "slow", status: "failed", late: false });
                expect(probe.units).toBe(units);
                expect(await scheduler.runs.cancel(ctx.companyId, runId)).toMatchObject({
                    cancelled: false,
                    childrenStopped: 0,
                });
                expect(publisher.cancelled).toEqual([]);
            } finally {
                probe.release();
                await working.catch(() => undefined);
            }
        });

        it("has the model request it had in flight dropped, and asks the model nothing more", async () => {
            // The model answers by what it is asked. Task "b" gets one answer
            // that settles nothing; its second request stays in flight until
            // its signal stops it. It has a third turn it must never use.
            const asked = { plan: 0, alpha: 0, beta: 0, lastPhase: 0 };
            let inFlight!: (signal: AbortSignal) => void;
            const betaInFlight = new Promise<AbortSignal>(resolve => (inFlight = resolve));
            let letGo!: () => void;
            const released = new Promise<void>(resolve => (letGo = resolve));
            const port: AgentModelPort = {
                async respond({ transcript, signal }) {
                    const first = transcript[0];
                    const brief = first?.role === "user" ? first.text : "";
                    if (brief.includes("# Your task: Beta")) {
                        asked.beta += 1;
                        if (asked.beta === 1) return { text: "Still reading.", toolCalls: [] };
                        if (!signal) throw new Error("the request was handed no signal");
                        inFlight(signal);
                        await Promise.race([untilStopped(signal), released]);
                        return submits({ summary: "Beta is done after all." });
                    }
                    if (brief.includes("# Your task: Alpha")) {
                        asked.alpha += 1;
                        return submits({ summary: "Alpha is done." });
                    }
                    if (brief.includes("# Outcomes of the delegated tasks")) {
                        asked.lastPhase += 1;
                        return submits({ summary: "Agenda from alpha only; beta failed." });
                    }
                    asked.plan += 1;
                    return submits({
                        decision: "delegate",
                        tasks: [
                            { id: "a", title: "Alpha", instructions: "Do alpha." },
                            { id: "b", title: "Beta", instructions: "Do beta." },
                        ],
                    });
                },
            };
            const { logger, said } = capturingLogger();
            const { scheduler } = service({
                config: quick,
                logger,
                models: () => ({ port, modelId: "scripted-model" }),
            });
            const { runId, parent, children } = await delegated(scheduler, {
                subapp: "vantage",
                workflow: "agenda",
                input: { goal: "Prepare Thursday" },
                allowPartialResults: true,
                runTimeoutSeconds: 600,
            });
            const [alpha, beta] = children;
            await runChildToItsEnd(scheduler, alpha!.taskId);
            const worker = token();
            await scheduler.executor.claimChild({ taskId: beta!.taskId, claimToken: worker });
            const working = scheduler.executor.executeChild({
                taskId: beta!.taskId,
                claimToken: worker,
            });
            try {
                const signal = await within(
                    Promise.race([betaInFlight, working.then(() => null)]),
                    STEP_LIMIT_MS
                );
                expect(signal).toBeInstanceOf(AbortSignal);
                expect(asked).toEqual({ plan: 1, alpha: 1, beta: 2, lastPhase: 0 });

                ctx.clock.advance(30_000);
                expect(
                    await scheduler.executor.finish({
                        runId,
                        claimToken: parent,
                        gaveUp: [{ childKey: "b", error: failure }],
                    })
                ).toEqual({ state: "finished", runId, status: "partial" });
                const recorded = (await stored(scheduler, runId)).children[1]!;
                expect(recorded).toMatchObject({
                    childKey: "b",
                    status: "failed",
                    errorCode: "child_failed",
                    errorMessage: failure,
                    result: null,
                });

                expect(await within(working, STEP_LIMIT_MS)).toEqual({
                    taskId: beta!.taskId,
                    childKey: "b",
                    status: "failed",
                    late: false,
                });
                // The request in flight was dropped with the phase, the turn
                // the child had left was not used, and its row is as it was.
                expect(signal?.aborted).toBe(true);
                expect(asked).toEqual({ plan: 1, alpha: 1, beta: 2, lastPhase: 1 });
                expect((await stored(scheduler, runId)).children[1]).toEqual(recorded);
                expect(
                    said("info")
                        .filter(line => line.msg === STOPPED)
                        .map(line => line.obj)
                ).toMatchObject([{ runId, childKey: "b", status: "failed" }]);
            } finally {
                letGo();
                await working.catch(() => undefined);
            }
        });

        // What must not change beside it: the deadline is when the parent
        // stops waiting, not when a child has to stop.
        it("is another thing from a child the parent merely stopped waiting for: that one works on, and records its own outcome late", async () => {
            const { workflow, probe } = straggling({ lastPhaseWaits: false });
            const { logger, said } = capturingLogger();
            const { scheduler } = service({ workflows: [workflow], config: quick, logger });
            const { runId, parent, taskId, working } = await withOneAtWork(scheduler, probe, {
                runTimeoutSeconds: 60,
            });
            try {
                // The run's minute is over. The child is named as given up
                // all the same (its invoke timed out), and is not believed to have.
                ctx.clock.advance(61_000);
                const stoppedWaitingAt = ctx.clock.now();
                expect(
                    await scheduler.executor.finish({
                        runId,
                        claimToken: parent,
                        gaveUp: [{ childKey: "slow", error: "the invoke timed out" }],
                    })
                ).toEqual({ state: "finished", runId, status: "partial" });
                expect((await stored(scheduler, runId)).children[1]).toMatchObject({
                    childKey: "slow",
                    status: "timed_out",
                    errorCode: "timeout",
                    finishedAt: null,
                });

                // Forty more units of its work, at least five milliseconds
                // each: several looks at its row have come and gone.
                await within(Promise.race([probe.moreUnits(40), working]), STEP_LIMIT_MS);
                expect(probe.stoppedBySignal).toBe(false);

                // It ends by itself, five seconds on.
                ctx.clock.advance(5000);
                probe.release();
                expect(await within(working, STEP_LIMIT_MS)).toEqual({
                    taskId,
                    childKey: "slow",
                    status: "succeeded",
                    late: true,
                });
                expect(probe.stoppedBySignal).toBe(false);
                const reported = (await stored(scheduler, runId)).children[1]!;
                expect(reported).toMatchObject({
                    status: "succeeded",
                    result: { units: probe.units },
                    errorCode: null,
                    errorMessage: null,
                    late: true,
                });
                expect(iso(reported.timedOutAt)).toBe(iso(stoppedWaitingAt));
                expect(iso(reported.finishedAt)).toBe(iso(ctx.clock.now()));
                expect(said("info").filter(line => line.msg === STOPPED)).toEqual([]);
            } finally {
                probe.release();
                await working.catch(() => undefined);
            }
        });

        // A third way a row is closed under a phase: the reconciler gives a
        // child up as silent once its own limit ran out a quarter of an hour
        // ago. A phase still under way then has outlived its own timer.
        it("is also what happens to a child the reconciler closes as silent while its phase is still under way", async () => {
            const { workflow, probe } = straggling({ lastPhaseWaits: false });
            const { logger, said } = capturingLogger();
            const { scheduler } = service({ workflows: [workflow], config: quick, logger });
            const { runId, parent, taskId, working } = await withOneAtWork(scheduler, probe, {
                runTimeoutSeconds: 60,
            });
            try {
                ctx.clock.advance(61_000);
                expect(await scheduler.executor.finish({ runId, claimToken: parent })).toEqual({
                    state: "finished",
                    runId,
                    status: "partial",
                });
                expect((await stored(scheduler, runId)).children[1]).toMatchObject({
                    status: "timed_out",
                    finishedAt: null,
                });

                // By the service's clock the child's ten minutes run out and
                // fifteen more go by with nothing from it.
                ctx.clock.advance(600_000 + 15 * 60_000);
                const closedAt = ctx.clock.now();
                const pass = await scheduler.reconcile({ drain: false });
                expect(pass.errors).toEqual([]);
                expect(pass.childrenClosed).toBeGreaterThanOrEqual(1);
                const closed = (await stored(scheduler, runId)).children[1]!;
                expect(closed).toMatchObject({
                    childKey: "slow",
                    status: "timed_out",
                    errorCode: "timeout",
                    errorMessage:
                        "The parent stopped waiting, and the child never reported after that",
                    result: null,
                    late: false,
                });
                expect(iso(closed.finishedAt)).toBe(iso(closedAt));

                expect(await within(working, STEP_LIMIT_MS)).toEqual({
                    taskId,
                    childKey: "slow",
                    status: "timed_out",
                    late: false,
                });
                expect(probe.stoppedBySignal).toBe(true);
                expect((await stored(scheduler, runId)).children[1]).toEqual(closed);
                expect(
                    said("info")
                        .filter(line => line.msg === STOPPED)
                        .map(line => line.obj)
                ).toMatchObject([
                    { runId, taskId, childKey: "slow", status: "timed_out", errorCode: "timeout" },
                ]);
            } finally {
                probe.release();
                await working.catch(() => undefined);
            }
        });
    });
});
