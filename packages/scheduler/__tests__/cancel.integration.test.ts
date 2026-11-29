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
 * The clock is set in 2005, which no other suite uses: one test counts what
 * passes do, and a pass looks at every due job in the database. Runs are
 * started by hand on jobs whose own slot is two centuries away, so no pass of
 * any suite ever touches them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
            models: model.models,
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
        return {
            logger,
            warnings: () =>
                lines.filter(line => line.level === "warn").map(({ obj, msg }) => ({ obj, msg })),
        };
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
});
