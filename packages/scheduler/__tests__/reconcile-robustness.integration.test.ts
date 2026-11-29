/**
 * The reconciler when something is in its way, against a real Postgres.
 *
 * `reconcile.integration.test.ts` shows what the pass rescues on a good day.
 * This suite is about the bad ones: a row another session holds, a run the
 * database refuses to end, a step whose statement fails outright, more runs
 * than fit one page. It also covers what the pass and the sender do with a
 * run past its expiry, and the children that will never report.
 *
 * A pass looks at every run in the database, so this suite's clock is in
 * 2004, a year no other suite uses: to its passes, nothing another suite
 * may have left behind is old enough to act on. Counts are still asserted as
 * "at least", as the other suites do, and each test removes its jobs when it
 * ends.
 *
 * Three of the tests are about what the pass got wrong for longest:
 *
 * - it waited for a child row another session holds, and
 * - for an unsent dispatch row another session holds (ending a run writes
 *   both with a plain UPDATE, while it holds the run's and the job's rows;
 *   the wait is now a quarter of a second at most);
 * - a thousand runs it cannot end kept it from every run behind them (each
 *   pass started again from the lowest id and stopped after ten pages; a
 *   pass now carries on from where the last one ran out).
 */
import { createDb, type Db } from "@launchstack/store/client";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { smokeWorkflow } from "../src/builtin";
import { drainDispatches } from "../src/dispatch";
import { createRunExecutor, type RunExecutor } from "../src/executor";
import { createJob, getJob, type CreateJobInput } from "../src/jobs";
import type { SchedulerDeps, SchedulerEvent } from "../src/ports";
import {
    newReconcileState,
    reconcileRuns,
    type ReconcileResult,
    type ReconcileState,
} from "../src/reconcile";
import {
    claimRun,
    createManualRun,
    finishRun,
    getRun,
    insertRunWithDispatch,
    recordChildOutcome,
} from "../src/runs";
import { schedulerJobs } from "../src/schema";
import { recordingPublisher } from "../src/testing";
import { runSchedulerTick } from "../src/tick";
import { createWorkflowRegistry } from "../src/workflow";

import {
    TEST_DATABASE_URL,
    dispatchesOfRun,
    iso,
    ofCompany,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const JOBS = "pdr_ai_v2_scheduler_jobs";
const RUNS = "pdr_ai_v2_scheduler_runs";
const CHILD_TASKS = "pdr_ai_v2_scheduler_child_tasks";
const DISPATCHES = "pdr_ai_v2_scheduler_dispatches";

/** The name the sessions of the work under test carry in pg_stat_activity. */
const PASS_SESSIONS = "reconcile-robustness-pass";
/** What this suite adds to the database to make it refuse something, and removes again. */
const REFUSE_RUN = "reconcile_robustness_refuse_run";
const REFUSE_DISPATCH = "reconcile_robustness_refuse_dispatch";
const UNREADABLE_SCHEMA = "reconcile_robustness_unreadable";

type ReconcileEvent = Extract<SchedulerEvent, { type: "reconcile" }>;
type JobOptions = Partial<
    Pick<
        CreateJobInput,
        "schedule" | "input" | "allowPartialResults" | "runTimeoutSeconds" | "childTimeoutSeconds"
    >
>;

/** Rows another session has locked and is keeping. */
interface Held {
    /** What Postgres says that session is doing: "idle in transaction" for as long as it holds. */
    state(): Promise<string | null>;
    release(): Promise<void>;
}

/** Work that was started and watched instead of awaited: a pass, as a rule. */
interface Watched<T> {
    /** Whether the work came back while it was watched. */
    settled: boolean;
    /** Its sessions that Postgres reported as waiting for a lock, each with its statement. */
    waitingOn: string[];
    /** Settles when the work does. */
    work: Promise<T>;
}

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// On a quiet machine every test here takes milliseconds, a few of them a second or two.
// Nothing asserts on how long anything took, so the limits are wide: a machine that is
// busy with something else must not fail a test for being slow.
const PATIENCE_MS = 120_000;
vi.setConfig({ testTimeout: PATIENCE_MS, hookTimeout: PATIENCE_MS });

/** The claim token of the function that claimed a run in these tests. */
const tokenOf = (runId: number) => `claim-test-run-${runId}`;

describe.skipIf(!TEST_DATABASE_URL)("reconciler robustness (integration)", () => {
    let ctx: TestContext;
    /** The pool the passes under test run on. Its sessions carry a name Postgres reports. */
    let passPool: Db;
    /** The reconciler as a worker has it: the suite's clock, config and event sink, on that pool. */
    let worker: SchedulerDeps;
    /** "Another session": an operator's open transaction, or a worker that hung inside a step. */
    let outsider: Db;
    let executor: RunExecutor;
    // Tests start a week apart, on the suite's own clock.
    let slot = Date.parse("2004-01-01T00:00:00.000Z");

    /** A pool on the test database whose sessions start with these settings. */
    function poolWith(settings: Record<string, string>, maxConnections: number): Db {
        const url = new URL(TEST_DATABASE_URL!);
        for (const [name, value] of Object.entries(settings)) url.searchParams.set(name, value);
        return createDb({ url: url.toString(), maxConnections });
    }

    /** Schema changes in one transaction, without the notices `IF EXISTS` would print. */
    async function ddl(...statements: string[]): Promise<void> {
        await ctx.handle.client.begin(async tx => {
            await tx.unsafe("SET LOCAL client_min_messages = warning");
            for (const statement of statements) await tx.unsafe(statement);
        });
    }

    /**
     * Take out whatever a test of this suite added to the database. When nothing of it is
     * there, which is the usual case, this only reads the catalogue and changes nothing.
     */
    async function removeFaults(): Promise<void> {
        const [present] = await ctx.handle.client`
            SELECT (SELECT count(*) FROM pg_trigger
                     WHERE tgname IN (${REFUSE_RUN}, ${REFUSE_DISPATCH}))
                 + (SELECT count(*) FROM pg_proc
                     WHERE proname IN (${REFUSE_RUN}, ${REFUSE_DISPATCH}))
                 + (SELECT count(*) FROM pg_namespace WHERE nspname = ${UNREADABLE_SCHEMA})
                   AS objects
        `;
        if (Number(present!.objects) === 0) return;
        await ddl(
            `DROP TRIGGER IF EXISTS ${REFUSE_RUN} ON ${RUNS}`,
            `DROP FUNCTION IF EXISTS ${REFUSE_RUN}()`,
            `DROP TRIGGER IF EXISTS ${REFUSE_DISPATCH} ON ${DISPATCHES}`,
            `DROP FUNCTION IF EXISTS ${REFUSE_DISPATCH}()`,
            `DROP SCHEMA IF EXISTS ${UNREADABLE_SCHEMA} CASCADE`
        );
    }

    beforeAll(async () => {
        ctx = await openTestContext("reconcile-robustness", { now: new Date(slot).toISOString() });
        passPool = poolWith({ application_name: PASS_SESSIONS }, 4);
        worker = { ...ctx.deps, db: passPool.db };
        outsider = createDb({ url: TEST_DATABASE_URL!, maxConnections: 2 });
        executor = createRunExecutor(ctx.deps, {
            registry: createWorkflowRegistry([smokeWorkflow]),
        });
        // An earlier run of this suite that was killed may have left its faults in place.
        await removeFaults();
    });
    afterAll(async () => {
        if (ctx) await removeFaults();
        await Promise.all([passPool?.close(), outsider?.close()]);
        await ctx?.close();
    });
    beforeEach(() => {
        slot += 7 * DAY;
        ctx.clock.set(new Date(slot));
    });
    afterEach(async () => {
        // Runs, children and dispatches go with their job.
        await ctx.handle.client`
            DELETE FROM pdr_ai_v2_scheduler_jobs WHERE company_id = ${ctx.companyId.toString()}
        `;
    });

    // ─── Rows to work on ─────────────────────────────────────────────────────

    /**
     * A smoke job with ten minutes for a run. Unless given a schedule it is recurring with
     * its next slot most of a year away, so every run in a test is one the test made.
     */
    async function job(options: JobOptions = {}): Promise<number> {
        const created = await createJob(ctx.deps, {
            companyId: ctx.companyId,
            subapp: "scheduler",
            workflow: "smoke",
            name: "Reconcile robustness test",
            schedule: { kind: "interval", everySeconds: 300 * 86_400 },
            runTimeoutSeconds: 600,
            ...options,
        });
        return created.id;
    }

    /** A queued run with its pending dispatch, as run-now writes it, a second after the last one. */
    async function queued(jobId: number): Promise<number> {
        ctx.clock.advance(SECOND);
        const created = await createManualRun(ctx.deps, { companyId: ctx.companyId, jobId });
        return created.run.id;
    }

    /** A run whose function claimed it and was never heard from again. */
    async function claimed(jobId: number): Promise<number> {
        const runId = await queued(jobId);
        const claim = await claimRun(ctx.deps, { runId, claimToken: tokenOf(runId) });
        if (!claim.claimed) throw new Error(`run ${runId} was not claimed: ${claim.reason}`);
        return runId;
    }

    /**
     * `count` queued runs of one job, each with its pending dispatch, written the way the tick
     * writes them but in one transaction: a thousand run-nows would be the same rows, slower.
     */
    async function manyQueued(jobId: number, count: number): Promise<number[]> {
        const now = ctx.clock.now();
        const [row] = await ctx.deps.db
            .select()
            .from(schedulerJobs)
            .where(eq(schedulerJobs.id, jobId));
        return ctx.deps.db.transaction(async tx => {
            const ids: number[] = [];
            for (let index = 0; index < count; index++) {
                const created = await insertRunWithDispatch(
                    tx,
                    row!,
                    {
                        scheduledInstant: new Date(now.getTime() + index * SECOND),
                        trigger: "manual",
                        missedSlots: 0,
                    },
                    now
                );
                ids.push(created!.run.id);
            }
            return ids;
        });
    }

    /** The tick, until nothing more is due: how a one-time job's slot becomes its run. */
    async function takeDueSlots(): Promise<void> {
        for (let pass = 0; pass < 20; pass++) {
            const result = await runSchedulerTick(ctx.deps);
            if (!result.more) break;
        }
    }

    // ─── Reading what happened ───────────────────────────────────────────────

    /** Each run's `status/error_code`, in the order asked for. */
    async function outcomes(...runIds: number[]): Promise<string[]> {
        const found: string[] = [];
        for (const runId of runIds) {
            const run = await getRun(ctx.deps, ctx.companyId, runId);
            found.push(run ? [run.status, run.errorCode].filter(Boolean).join("/") : "missing");
        }
        return found;
    }

    /** How many runs of a job are in each `status/error_code`. */
    async function tally(jobId: number): Promise<Record<string, number>> {
        const counts: Record<string, number> = {};
        for (const run of await runsOfJob(ctx, jobId)) {
            const key = [run.status, run.error_code].filter(Boolean).join("/");
            counts[key] = (counts[key] ?? 0) + 1;
        }
        return counts;
    }

    /** A run's children in plan order: status, the three times, and the reason on the row. */
    async function childrenOf(runId: number) {
        const run = await getRun(ctx.deps, ctx.companyId, runId);
        return run!.children.map(child => ({
            key: child.childKey,
            status: child.status,
            late: child.late,
            startedAt: iso(child.startedAt),
            timedOutAt: iso(child.timedOutAt),
            finishedAt: iso(child.finishedAt),
            reason: child.errorMessage,
        }));
    }

    const jobStatus = async (jobId: number) =>
        (await getJob(ctx.deps, ctx.companyId, jobId))!.status;

    const dispatchStates = async (runId: number) =>
        (await dispatchesOfRun(ctx, runId)).map(row => [row.generation, row.status]);

    /** An instant the way the row views below give times. */
    const at = (ms: number) => new Date(ms).toISOString();

    /** Set the clock and run a pass. */
    const passAt = (ms: number) => {
        ctx.clock.set(new Date(ms));
        return reconcileRuns(worker);
    };

    /** The "reconcile" events emitted since the suite's first `mark` events. */
    const reconcileEvents = (mark: number): ReconcileEvent[] =>
        ctx.events
            .slice(mark)
            .filter((event): event is ReconcileEvent => event.type === "reconcile");

    // ─── Another session, and a pass that must not wait for it ───────────────

    /**
     * Another session locks rows and keeps them until `release`: what an operator's open
     * transaction does, or a worker whose host vanished in the middle of a step.
     */
    async function holdRows(table: string, ids: number[]): Promise<Held> {
        let pid = 0;
        let letGo = (): void => undefined;
        const until = new Promise<void>(resolve => {
            letGo = resolve;
        });
        let locked = (): void => undefined;
        const holding = new Promise<void>(resolve => {
            locked = resolve;
        });
        const transaction = outsider.client.begin(async tx => {
            const [session] = await tx`SELECT pg_backend_pid() AS pid`;
            pid = Number(session!.pid);
            await tx`SELECT id FROM ${tx(table)} WHERE id IN ${tx(ids)} FOR UPDATE`;
            locked();
            await until;
        });
        // If the locks cannot be taken, say so now instead of waiting for ever.
        await Promise.race([holding, transaction]);
        return {
            async state() {
                const rows = await ctx.handle.client`
                    SELECT state FROM pg_stat_activity WHERE pid = ${pid}
                `;
                return rows[0] ? String(rows[0].state) : null;
            },
            async release() {
                letGo();
                await transaction;
            },
        };
    }

    /** The sessions under test that Postgres reports as waiting for a lock, and on which statement. */
    async function lockWaits(): Promise<string[]> {
        const rows = await ctx.handle.client`
            SELECT wait_event, query
            FROM pg_stat_activity
            WHERE datname = current_database()
              AND application_name = ${PASS_SESSIONS}
              AND wait_event_type = 'Lock'
        `;
        return rows.map(
            row =>
                `${String(row.wait_event)}: ${String(row.query).replace(/\s+/g, " ").slice(0, 110)}`
        );
    }

    /**
     * Watch work that was started while rows are held, instead of awaiting it. The watching
     * ends one of two ways: the work comes back, or Postgres shows one of its sessions waiting
     * for a lock. Which of the two is what the tests assert on, so work that waits fails its
     * test within milliseconds instead of hanging it, and no test depends on how long
     * anything took.
     */
    async function watch<T>(work: Promise<T>): Promise<Watched<T>> {
        const watched: Watched<T> = { settled: false, waitingOn: [], work };
        const mark = () => {
            watched.settled = true;
        };
        // Work that throws is settled too; whoever awaits `work` sees why.
        void work.then(mark, mark);
        // The limit only guards against work that is stuck some other way.
        const giveUpAt = Date.now() + PATIENCE_MS / 2;
        while (!watched.settled && watched.waitingOn.length === 0 && Date.now() < giveUpAt) {
            await pause(10);
            watched.waitingOn = await lockWaits();
        }
        return watched;
    }

    /** A reconciler pass, watched. `state` is what a worker's passes hand on to the next. */
    const watchPass = (deps: SchedulerDeps = worker, state?: ReconcileState) =>
        watch(reconcileRuns(deps, state));

    /** What watched work returned. It must have come back without waiting for any lock. */
    async function cameBack<T>(watched: Watched<T>): Promise<T> {
        // When this fails, the message is the statement the work is waiting on.
        expect(watched.waitingOn).toEqual([]);
        expect(watched.settled, "the work did not come back").toBe(true);
        return watched.work;
    }

    /** Let the rows go and let work that was waiting for them finish, so nothing outlives a test. */
    async function letGo(held: Held, watched?: Watched<unknown>): Promise<void> {
        await held.release();
        await watched?.work.catch(() => undefined);
    }

    describe("rows another session holds", () => {
        it("ending a run without waiting answers `busy` while its job's row, or its own, is held, and writes nothing", async () => {
            const jobId = await job();
            const runId = await queued(jobId);
            const end = () =>
                finishRun(worker, {
                    runId,
                    onlyIfStatus: ["queued"],
                    outcome: { status: "failed", errorCode: "never_started" },
                    skipLocked: true,
                });

            for (const [table, id] of [
                [JOBS, jobId],
                [RUNS, runId],
            ] as const) {
                const held = await holdRows(table, [id]);
                const watched = await watch(end());
                try {
                    expect(await cameBack(watched)).toEqual({ finished: false, reason: "busy" });
                    expect(await held.state()).toBe("idle in transaction");
                } finally {
                    await letGo(held, watched);
                }
                expect(await outcomes(runId)).toEqual(["queued"]);
            }

            // Nothing holds it now.
            expect(await end()).toMatchObject({ finished: true });
            expect(await outcomes(runId)).toEqual(["failed/never_started"]);
        });

        it("steps over the runs of a job whose row is held, ends the others in the same pass, and ends those once the row is let go", async () => {
            const [first, stuck, last] = [await job(), await job(), await job()];
            // In id order the held job's runs are in the middle: the pass has to get past them.
            const expirable = [await queued(first), await queued(stuck), await queued(last)];
            const overdue = [await claimed(first), await claimed(stuck), await claimed(last)];
            // Queued for more than a day; claimed a day ago with ten minutes to run.
            ctx.clock.advance(25 * HOUR);

            const held = await holdRows(JOBS, [stuck]);
            const watched = await watchPass();
            try {
                const result = await cameBack(watched);
                // It came back while the row was still held, and has nothing to complain of.
                expect(await held.state()).toBe("idle in transaction");
                expect(result.errors).toEqual([]);
                expect(result.expired).toBeGreaterThanOrEqual(2);
                expect(result.timedOut).toBeGreaterThanOrEqual(2);
                expect(await outcomes(...expirable)).toEqual([
                    "failed/never_started",
                    "queued",
                    "failed/never_started",
                ]);
                expect(await outcomes(...overdue)).toEqual([
                    "timed_out/deadline_exceeded",
                    "running",
                    "timed_out/deadline_exceeded",
                ]);
            } finally {
                await letGo(held, watched);
            }

            // The pass after the session let go.
            const next = await reconcileRuns(worker);
            expect(next.expired).toBeGreaterThanOrEqual(1);
            expect(next.timedOut).toBeGreaterThanOrEqual(1);
            expect(await outcomes(expirable[1]!, overdue[1]!)).toEqual([
                "failed/never_started",
                "timed_out/deadline_exceeded",
            ]);
        });

        it.each([
            {
                due: "to be expired",
                isClaimed: false,
                untouched: "queued",
                ended: "failed/never_started",
            },
            {
                due: "to be timed out",
                isClaimed: true,
                untouched: "running",
                ended: "timed_out/deadline_exceeded",
            },
        ])(
            "steps over a run due $due whose own row is held, and ends it once the row is let go",
            async ({ isClaimed, untouched, ended }) => {
                const make = isClaimed ? claimed : queued;
                const before = await make(await job());
                const stuck = await make(await job());
                const after = await make(await job());
                ctx.clock.advance(25 * HOUR);

                const held = await holdRows(RUNS, [stuck]);
                const watched = await watchPass();
                try {
                    const result = await cameBack(watched);
                    expect(await held.state()).toBe("idle in transaction");
                    expect(result.errors).toEqual([]);
                    expect(await outcomes(before, stuck, after)).toEqual([ended, untouched, ended]);
                } finally {
                    await letGo(held, watched);
                }

                await reconcileRuns(worker);
                expect(await outcomes(stuck)).toEqual([ended]);
            }
        );

        it("fails nothing when its sessions give up on a lock after 300 ms: a held row is not waited for at all", async () => {
            // The reviewers' third case. The pass used to throw at the held row on every
            // pass, and the run sent long ago and the dead worker's run were never rescued.
            const stuck = await job();
            const expirable = await queued(stuck);
            ctx.clock.advance(DAY - 20 * MINUTE);
            const stalled = await queued(await job());
            await drainDispatches(ctx.deps, recordingPublisher());
            const overdue = await claimed(await job({ runTimeoutSeconds: 60 }));
            ctx.clock.advance(21 * MINUTE);

            const impatient = poolWith({ application_name: PASS_SESSIONS, lock_timeout: "300" }, 2);
            const held = await holdRows(JOBS, [stuck]);
            const watched = await watchPass({ ...ctx.deps, db: impatient.db });
            try {
                const result = await cameBack(watched);
                expect(await held.state()).toBe("idle in transaction");
                expect(result.errors).toEqual([]);
                expect(await outcomes(expirable, stalled, overdue)).toEqual([
                    "queued",
                    "queued",
                    "timed_out/deadline_exceeded",
                ]);
                expect(await dispatchStates(stalled)).toEqual([
                    [0, "sent"],
                    [1, "pending"],
                ]);
            } finally {
                await letGo(held, watched);
                await impatient.close();
            }
        });

        // The other rows that ending a run writes: its children and its unsent dispatch. The
        // pass used to wait for those without limit, holding the run's row and the job's
        // meanwhile. It gives up on them after a quarter of a second and moves on.
        it("does not wait for a child of the run it is ending that another session holds", async () => {
            // A run past its deadline with a child at work, and another overdue run behind it.
            const runId = await claimed(await job({ input: { children: 2 } }));
            const planned = await executor.plan({ runId, claimToken: tokenOf(runId) });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const taskId = planned.children[0]!.taskId;
            await executor.claimChild({ taskId, claimToken: "claim-test-child" });
            const behind = await claimed(await job());
            ctx.clock.advance(25 * HOUR);

            const held = await holdRows(CHILD_TASKS, [taskId]);
            const watched = await watchPass();
            try {
                await cameBack(watched);
                expect(await outcomes(behind)).toEqual(["timed_out/deadline_exceeded"]);
            } finally {
                await letGo(held, watched);
            }
        });

        it("does not wait for the unsent dispatch of the run it is ending that another session holds", async () => {
            // A run queued for more than a day whose dispatch was never sent, and another behind it.
            const runId = await queued(await job());
            const behind = await queued(await job());
            ctx.clock.advance(25 * HOUR);
            const [dispatch] = await dispatchesOfRun(ctx, runId);

            const held = await holdRows(DISPATCHES, [dispatch!.id]);
            const watched = await watchPass();
            try {
                await cameBack(watched);
                expect(await outcomes(behind)).toEqual(["failed/never_started"]);
            } finally {
                await letGo(held, watched);
            }
        });
    });

    describe("something the database refuses", () => {
        /** From now on the database refuses to change the status of these runs, and of no other row. */
        const refuseToEnd = (runIds: number[]) =>
            ddl(
                `CREATE FUNCTION ${REFUSE_RUN}() RETURNS trigger LANGUAGE plpgsql AS $$
                 BEGIN
                     IF NEW.id IN (${runIds.map(Number).join(", ")})
                        AND NEW.status IS DISTINCT FROM OLD.status THEN
                         RAISE EXCEPTION 'this run cannot be written';
                     END IF;
                     RETURN NEW;
                 END $$`,
                `CREATE TRIGGER ${REFUSE_RUN} BEFORE UPDATE ON ${RUNS}
                     FOR EACH ROW EXECUTE FUNCTION ${REFUSE_RUN}()`
            );

        /** From now on the database refuses a new dispatch for this run, and for no other. */
        const refuseDispatchFor = (runId: number) =>
            ddl(
                `CREATE FUNCTION ${REFUSE_DISPATCH}() RETURNS trigger LANGUAGE plpgsql AS $$
                 BEGIN
                     IF NEW.run_id = ${Number(runId)} THEN
                         RAISE EXCEPTION 'no dispatch may be written for this run';
                     END IF;
                     RETURN NEW;
                 END $$`,
                `CREATE TRIGGER ${REFUSE_DISPATCH} BEFORE INSERT ON ${DISPATCHES}
                     FOR EACH ROW EXECUTE FUNCTION ${REFUSE_DISPATCH}()`
            );

        /**
         * Work for each of the pass's four steps, ready a day and a minute after the first of
         * it is created: a run queued for more than a day (to expire), a run sent seventeen
         * minutes ago that nothing picked up (to send again), a run claimed with a minute to
         * run whose worker died (to time out), and a child that started, was given a minute,
         * and never reported after its parent stopped waiting (to close).
         */
        async function workForEveryStep() {
            const start = ctx.clock.now().getTime();
            const parent = await queued(
                await job({
                    input: { children: 2, childTimeoutSeconds: 60 },
                    allowPartialResults: true,
                })
            );
            await executor.claim({ runId: parent, claimToken: tokenOf(parent) });
            const planned = await executor.plan({ runId: parent, claimToken: tokenOf(parent) });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            await executor.claimChild({
                taskId: planned.children[0]!.taskId,
                claimToken: "claim-test-silent-child",
            });
            // The parent's ten minutes are over: it stops waiting and finishes without them.
            ctx.clock.set(new Date(start + 11 * MINUTE));
            const finished = await executor.finish({ runId: parent, claimToken: tokenOf(parent) });
            if (finished.state !== "finished") throw new Error("the parent did not finish");

            const expirable = await queued(await job());
            const createdAt = ctx.clock.now().getTime();
            ctx.clock.set(new Date(createdAt + DAY - 16 * MINUTE));
            const stalled = await queued(await job());
            await drainDispatches(ctx.deps, recordingPublisher());
            const overdue = await claimed(await job({ runTimeoutSeconds: 60 }));
            ctx.clock.set(new Date(createdAt + DAY + MINUTE));
            return { parent, expirable, stalled, overdue };
        }

        /** The child of `workForEveryStep` that the pass has to close: its key, and whether it is closed. */
        const silentChild = async (parent: number) => {
            const [child] = await childrenOf(parent);
            return { key: child!.key, closed: child!.finishedAt !== null };
        };

        it("carries on past a run it cannot end, says which run that was, and counts what it did", async () => {
            const expirable = [
                await queued(await job()),
                await queued(await job()),
                await queued(await job()),
            ];
            const overdue = [
                await claimed(await job()),
                await claimed(await job()),
                await claimed(await job()),
            ];
            ctx.clock.advance(25 * HOUR);
            // The middle one of each three cannot be ended.
            const refused = [expirable[1]!, overdue[1]!];
            const naming = refused.map(
                runId => new RegExp(`^run ${runId}: .*this run cannot be written`)
            );

            await refuseToEnd(refused);
            const mark = ctx.events.length;
            let result: ReconcileResult;
            let again: ReconcileResult;
            try {
                // It comes back: nothing is thrown.
                result = await reconcileRuns(worker);
                // The fault is still there on the next pass, and is reported again.
                again = await reconcileRuns(worker);
            } finally {
                await removeFaults();
            }

            expect(result.errors).toEqual(naming.map(text => expect.stringMatching(text)));
            expect(result.expired).toBeGreaterThanOrEqual(2);
            expect(result.timedOut).toBeGreaterThanOrEqual(2);
            expect(again.errors).toEqual(naming.map(text => expect.stringMatching(text)));
            expect(await outcomes(...expirable)).toEqual([
                "failed/never_started",
                "queued",
                "failed/never_started",
            ]);
            expect(await outcomes(...overdue)).toEqual([
                "timed_out/deadline_exceeded",
                "running",
                "timed_out/deadline_exceeded",
            ]);
            // The event the metrics are fed from carries what was done and how much failed.
            expect(reconcileEvents(mark)[0]).toEqual({
                type: "reconcile",
                expired: result.expired,
                redispatched: result.redispatched,
                timedOut: result.timedOut,
                childrenClosed: result.childrenClosed,
                failed: 2,
                held: 0,
            });
            expect(reconcileEvents(mark)[1]).toMatchObject({ failed: 2 });

            // With the fault gone, the two are ended like any other.
            const healed = await reconcileRuns(worker);
            expect(healed.errors).toEqual([]);
            expect(await outcomes(...refused)).toEqual([
                "failed/never_started",
                "timed_out/deadline_exceeded",
            ]);
        });

        it("goes on to the later steps when a step fails outright, and counts what the others did", async () => {
            const work = await workForEveryStep();
            const child = await silentChild(work.parent);
            expect(child.closed).toBe(false);

            // Sending the stalled run again is the second step, and its insert is refused.
            await refuseDispatchFor(work.stalled);
            const mark = ctx.events.length;
            let result: ReconcileResult;
            try {
                result = await reconcileRuns(worker);
            } finally {
                await removeFaults();
            }

            // Each run is sent again in a transaction of its own, so the one
            // that failed is named and costs no other run its turn.
            expect(result.errors).toEqual([
                expect.stringMatching(
                    new RegExp(`^run ${work.stalled}: .*no dispatch may be written for this run`)
                ),
            ]);
            expect(result.redispatched).toBe(0);
            expect(result.dispatchIds).toEqual([]);
            // The step before it and the two after it did their work.
            expect(result.expired).toBeGreaterThanOrEqual(1);
            expect(result.timedOut).toBeGreaterThanOrEqual(1);
            expect(result.childrenClosed).toBeGreaterThanOrEqual(1);
            expect(await outcomes(work.expirable, work.stalled, work.overdue)).toEqual([
                "failed/never_started",
                "queued",
                "timed_out/deadline_exceeded",
            ]);
            expect((await silentChild(work.parent)).closed).toBe(true);
            expect(reconcileEvents(mark)).toEqual([
                {
                    type: "reconcile",
                    expired: result.expired,
                    redispatched: 0,
                    timedOut: result.timedOut,
                    childrenClosed: result.childrenClosed,
                    failed: 1,
                    held: 0,
                },
            ]);

            // With the fault gone the run is sent again after all.
            const healed = await reconcileRuns(worker);
            expect(healed.errors).toEqual([]);
            expect(healed.redispatched).toBeGreaterThanOrEqual(1);
            expect(await dispatchStates(work.stalled)).toEqual([
                [0, "sent"],
                [1, "pending"],
            ]);
        });

        it("still closes children when every statement on the runs table is refused, and reports each step that failed", async () => {
            const work = await workForEveryStep();

            // This pool looks for its tables in a schema of the suite's own first, and that
            // schema holds a runs table with none of the columns: every statement that names
            // the runs table is refused, as after a column was dropped or a migration missed.
            // The other three tables are the real ones, and the real runs table is untouched.
            await ddl(
                `CREATE SCHEMA ${UNREADABLE_SCHEMA}`,
                `CREATE TABLE ${UNREADABLE_SCHEMA}.${RUNS} (gone boolean)`
            );
            const blind = poolWith({ search_path: `${UNREADABLE_SCHEMA},public` }, 2);
            const mark = ctx.events.length;
            let result: ReconcileResult;
            try {
                result = await reconcileRuns({ ...ctx.deps, db: blind.db });
            } finally {
                await blind.close();
                await removeFaults();
            }

            // The first three steps read the runs table and fail; the fourth does not, and runs.
            expect(result.errors).toEqual([
                expect.stringMatching(/^looking for runs: /),
                expect.stringMatching(/^looking for runs: /),
                expect.stringMatching(/^looking for runs: /),
            ]);
            expect(result).toMatchObject({ expired: 0, redispatched: 0, timedOut: 0 });
            expect(result.childrenClosed).toBeGreaterThanOrEqual(1);
            expect((await silentChild(work.parent)).closed).toBe(true);
            expect(reconcileEvents(mark)).toEqual([
                {
                    type: "reconcile",
                    expired: 0,
                    redispatched: 0,
                    timedOut: 0,
                    childrenClosed: result.childrenClosed,
                    failed: 3,
                    held: 0,
                },
            ]);
            expect(await outcomes(work.expirable, work.stalled, work.overdue)).toEqual([
                "queued",
                "queued",
                "running",
            ]);

            // What it could not do is still due, and a pass that can read the table does it.
            const healed = await reconcileRuns(worker);
            expect(healed.errors).toEqual([]);
            expect(await outcomes(work.expirable, work.stalled, work.overdue)).toEqual([
                "failed/never_started",
                "queued",
                "timed_out/deadline_exceeded",
            ]);
            expect(await dispatchStates(work.stalled)).toEqual([
                [0, "sent"],
                [1, "pending"],
            ]);
        });
    });

    describe("a run past its expiry", () => {
        /**
         * A one-time job whose slot was taken just before the worker stopped: its run is queued
         * and its dispatch was never sent. The reviewers' "stopped on Friday" case.
         */
        async function leftUnsent(): Promise<{ jobId: number; runId: number }> {
            const jobId = await job({ schedule: { kind: "once", at: ctx.clock.now() } });
            await takeDueSlots();
            const [run] = await runsOfJob(ctx, jobId);
            return { jobId, runId: run!.id };
        }

        it("is not sent when the sending pass gets to it before the reconciler, and then ends as never started", async () => {
            const { jobId, runId } = await leftUnsent();
            // The worker is back a day and a minute later; the dispatch is still pending, and due.
            ctx.clock.advance(DAY + MINUTE);
            const publisher = recordingPublisher();

            const sending = await drainDispatches(ctx.deps, publisher);
            expect(ofCompany(ctx, publisher.published)).toEqual([]);
            expect(await dispatchStates(runId)).toEqual([[0, "abandoned"]]);
            expect(sending.abandoned).toBeGreaterThanOrEqual(1);
            // The sender only declines to send; ending the run is the reconciler's.
            expect(await outcomes(runId)).toEqual(["queued"]);

            const result = await reconcileRuns(worker);
            expect(result.expired).toBeGreaterThanOrEqual(1);
            expect(await outcomes(runId)).toEqual(["failed/never_started"]);
            expect(await dispatchStates(runId)).toEqual([[0, "abandoned"]]);
            expect(ofCompany(ctx, publisher.published)).toEqual([]);
            // The one-time job is over, not left active with no slot.
            expect(await jobStatus(jobId)).toBe("completed");
        });

        it("is not sent when the reconciler gets to it first either", async () => {
            const { jobId, runId } = await leftUnsent();
            ctx.clock.advance(DAY + MINUTE);
            const publisher = recordingPublisher();

            const result = await reconcileRuns(worker);
            expect(result.expired).toBeGreaterThanOrEqual(1);
            expect(await outcomes(runId)).toEqual(["failed/never_started"]);
            expect(await dispatchStates(runId)).toEqual([[0, "abandoned"]]);

            await drainDispatches(ctx.deps, publisher);
            expect(ofCompany(ctx, publisher.published)).toEqual([]);
            expect(await jobStatus(jobId)).toBe("completed");
        });

        it("a run queued for 23 hours is left alone by the reconciler and still sent", async () => {
            const { jobId, runId } = await leftUnsent();
            ctx.clock.advance(23 * HOUR);
            const publisher = recordingPublisher();

            await reconcileRuns(worker);
            expect(await outcomes(runId)).toEqual(["queued"]);

            await drainDispatches(ctx.deps, publisher);
            expect(ofCompany(ctx, publisher.published).map(message => message.runId)).toEqual([
                runId,
            ]);
            expect(await dispatchStates(runId)).toEqual([[0, "sent"]]);
            expect(await outcomes(runId)).toEqual(["queued"]);
            expect(await jobStatus(jobId)).toBe("active");
        });

        it("is not sent again when the pass could not end it yet, whatever the pass wrote for it", async () => {
            // Sent once, and Inngest lost it. A day later its job's row is held, so the pass
            // cannot expire the run; it is still a queued run whose last send is long ago.
            const jobId = await job();
            const runId = await queued(jobId);
            const publisher = recordingPublisher();
            await drainDispatches(ctx.deps, publisher);
            ctx.clock.advance(25 * HOUR);

            const held = await holdRows(JOBS, [jobId]);
            const watched = await watchPass();
            try {
                await cameBack(watched);
                expect(await outcomes(runId)).toEqual(["queued"]);
                await drainDispatches(ctx.deps, publisher);
                // Only the first send ever reached the publisher, and nothing is waiting to go.
                expect(
                    ofCompany(ctx, publisher.published).map(message => message.generation)
                ).toEqual([0]);
                const states = await dispatchStates(runId);
                expect(states[0]).toEqual([0, "sent"]);
                expect(states.slice(1).filter(([, status]) => status !== "abandoned")).toEqual([]);
            } finally {
                await letGo(held, watched);
            }

            await reconcileRuns(worker);
            expect(await outcomes(runId)).toEqual(["failed/never_started"]);
            await drainDispatches(ctx.deps, publisher);
            expect(ofCompany(ctx, publisher.published).map(message => message.generation)).toEqual([
                0,
            ]);
        });
    });

    describe("children that will never report", () => {
        /**
         * A run that delegated to four children, each allowed twenty minutes, and stopped
         * waiting a second after its deadline, ten minutes after it was claimed. By then
         * part-1 had delivered, part-2 and part-3 had started (five minutes in) and not
         * reported, and part-4 had not started.
         */
        async function stoppedWaiting() {
            const runId = await queued(
                await job({
                    input: { children: 4, childTimeoutSeconds: 1200 },
                    allowPartialResults: true,
                })
            );
            const claimedAt = ctx.clock.now().getTime();
            await executor.claim({ runId, claimToken: tokenOf(runId) });
            const planned = await executor.plan({ runId, claimToken: tokenOf(runId) });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const tasks = planned.children.map(child => child.taskId);
            await executor.claimChild({ taskId: tasks[0]!, claimToken: "claim-test-part-1" });
            await executor.executeChild({ taskId: tasks[0]!, claimToken: "claim-test-part-1" });

            const startedAt = claimedAt + 5 * MINUTE;
            ctx.clock.set(new Date(startedAt));
            await executor.claimChild({ taskId: tasks[1]!, claimToken: "claim-test-part-2" });
            await executor.claimChild({ taskId: tasks[2]!, claimToken: "claim-test-part-3" });

            const stoppedAt = claimedAt + 10 * MINUTE + SECOND;
            ctx.clock.set(new Date(stoppedAt));
            const finished = await executor.finish({ runId, claimToken: tokenOf(runId) });
            if (finished.state !== "finished" || finished.status !== "partial") {
                throw new Error("the parent did not finish as partial");
            }
            return { runId, tasks, claimedAt, startedAt, stoppedAt };
        }

        const stillOpen = async (runId: number) =>
            (await childrenOf(runId)).filter(child => child.finishedAt === null).map(c => c.key);

        it("closes a child that never started when the parent stops waiting, and leaves open the ones that had", async () => {
            const family = await stoppedWaiting();
            const stopped = at(family.stoppedAt);

            expect(await childrenOf(family.runId)).toEqual([
                {
                    key: "part-1",
                    status: "succeeded",
                    late: false,
                    startedAt: at(family.claimedAt),
                    timedOutAt: null,
                    finishedAt: at(family.claimedAt),
                    reason: null,
                },
                // Started, so it may still report: timed out, and not finished.
                {
                    key: "part-2",
                    status: "timed_out",
                    late: false,
                    startedAt: at(family.startedAt),
                    timedOutAt: stopped,
                    finishedAt: null,
                    reason: "The parent stopped waiting before the child finished",
                },
                {
                    key: "part-3",
                    status: "timed_out",
                    late: false,
                    startedAt: at(family.startedAt),
                    timedOutAt: stopped,
                    finishedAt: null,
                    reason: "The parent stopped waiting before the child finished",
                },
                // Never started, so nothing will come: closed there and then.
                {
                    key: "part-4",
                    status: "timed_out",
                    late: false,
                    startedAt: null,
                    timedOutAt: stopped,
                    finishedAt: stopped,
                    reason: "The parent stopped waiting before the child had started",
                },
            ]);
            // The run's own record tells the two apart as well.
            const run = await getRun(ctx.deps, ctx.companyId, family.runId);
            expect(run!.missing!.map(item => [item.childKey, item.reason])).toEqual([
                ["part-2", "The parent stopped waiting before the child finished"],
                ["part-3", "The parent stopped waiting before the child finished"],
                ["part-4", "The parent stopped waiting before the child had started"],
            ]);
            // When part-4's turn comes at last, it is not started.
            expect(
                await executor.claimChild({
                    taskId: family.tasks[3]!,
                    claimToken: "claim-test-part-4",
                })
            ).toMatchObject({ state: "skipped", reason: "abandoned", status: "timed_out" });
        });

        it("the reconciler closes a child that started and never reported, once it has had its own time and the allowance, and not before", async () => {
            const family = await stoppedWaiting();

            // A quarter of an hour after the parent stopped waiting is not enough: the
            // children started five minutes before that and may work for twenty.
            await passAt(family.stoppedAt + 15 * MINUTE + SECOND);
            expect(await stillOpen(family.runId)).toEqual(["part-2", "part-3"]);

            // Their own twenty minutes, and the fifteen a run gets to write its result.
            const closable = family.startedAt + 20 * MINUTE + 15 * MINUTE;
            await passAt(closable - SECOND);
            expect(await stillOpen(family.runId)).toEqual(["part-2", "part-3"]);

            const mark = ctx.events.length;
            const result = await passAt(closable + SECOND);
            expect(result.errors).toEqual([]);
            expect(result.childrenClosed).toBeGreaterThanOrEqual(2);
            expect(reconcileEvents(mark)).toEqual([
                expect.objectContaining({ childrenClosed: result.childrenClosed, failed: 0 }),
            ]);
            const children = await childrenOf(family.runId);
            for (const child of [children[1]!, children[2]!]) {
                // Still what the parent recorded, now with an end and the reason for it.
                expect(child).toMatchObject({
                    status: "timed_out",
                    late: false,
                    timedOutAt: at(family.stoppedAt),
                    finishedAt: at(closable + SECOND),
                    reason: "The parent stopped waiting, and the child never reported after that",
                });
            }
            // Nothing else of the run is touched, and there is nothing left to close.
            expect(await outcomes(family.runId)).toEqual(["partial"]);
            expect(children[3]!.finishedAt).toBe(at(family.stoppedAt));
            await passAt(closable + HOUR);
            expect((await childrenOf(family.runId))[1]!.finishedAt).toBe(at(closable + SECOND));
        });

        it("a child that reports late, before that, keeps its own outcome", async () => {
            const family = await stoppedWaiting();

            const reportedAt = family.stoppedAt + 20 * MINUTE;
            ctx.clock.set(new Date(reportedAt));
            const report = await executor.executeChild({
                taskId: family.tasks[1]!,
                claimToken: "claim-test-part-2",
            });
            expect(report).toEqual({
                taskId: family.tasks[1]!,
                childKey: "part-2",
                status: "succeeded",
                late: true,
            });

            // Long after every limit: the pass closes part-3 and leaves part-2 as it wrote itself.
            const result = await passAt(reportedAt + DAY);
            const children = await childrenOf(family.runId);
            expect(children[1]).toMatchObject({
                status: "succeeded",
                late: true,
                timedOutAt: at(family.stoppedAt),
                finishedAt: at(reportedAt),
                reason: null,
            });
            expect(children[2]).toMatchObject({
                status: "timed_out",
                finishedAt: at(reportedAt + DAY),
            });
            expect(result.childrenClosed).toBeGreaterThanOrEqual(1);
        });

        it("a child the reconciler closed ignores a report that comes later still", async () => {
            const family = await stoppedWaiting();
            const taskId = family.tasks[2]!;
            await passAt(family.stoppedAt + DAY);
            const closed = (await childrenOf(family.runId))[2]!;
            expect(closed).toMatchObject({
                status: "timed_out",
                finishedAt: at(family.stoppedAt + DAY),
            });

            ctx.clock.advance(HOUR);
            // Its function finishes after all: the step reports what the row says.
            expect(
                await executor.executeChild({ taskId, claimToken: "claim-test-part-3" })
            ).toEqual({ taskId, childKey: "part-3", status: "timed_out", late: false });
            expect(
                await recordChildOutcome(ctx.deps, {
                    taskId,
                    claimToken: "claim-test-part-3",
                    outcome: { status: "succeeded", result: "too late" },
                })
            ).toMatchObject({ recorded: false, reason: "finished" });
            // Its failure handler writes nothing either.
            await executor.failChild({
                taskId,
                claimToken: "claim-test-part-3",
                error: "the function gave up",
            });
            expect((await childrenOf(family.runId))[2]).toEqual(closed);
        });
    });

    describe("a function that gave up, and whose failure could not be recorded", () => {
        it("the run is timed out a quarter of an hour after its deadline, and the child it left at work is closed after that", async () => {
            // A one-time job: claimed, two children planned, the first of them started a minute
            // in with five minutes to work. Then the function gives up, the handler that
            // should record that fails as well, and nothing more is ever written for the run.
            const jobId = await job({
                schedule: { kind: "once", at: ctx.clock.now() },
                input: { children: 2 },
                childTimeoutSeconds: 300,
            });
            await takeDueSlots();
            const [created] = await runsOfJob(ctx, jobId);
            const runId = created!.id;
            const claimedAt = ctx.clock.now().getTime();
            await executor.claim({ runId, claimToken: tokenOf(runId) });
            const planned = await executor.plan({ runId, claimToken: tokenOf(runId) });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            ctx.clock.advance(MINUTE);
            await executor.claimChild({
                taskId: planned.children[0]!.taskId,
                claimToken: "claim-test-part-1",
            });

            // Inside the allowance the run is left alone: a last phase could still be writing.
            const deadline = claimedAt + 10 * MINUTE;
            await passAt(deadline + 15 * MINUTE - SECOND);
            expect(await outcomes(runId)).toEqual(["waiting_for_children"]);
            expect(await jobStatus(jobId)).toBe("active");

            const endedAt = deadline + 15 * MINUTE + SECOND;
            const ending = await passAt(endedAt);
            expect(ending.timedOut).toBeGreaterThanOrEqual(1);
            expect(await outcomes(runId)).toEqual(["timed_out/deadline_exceeded"]);
            // The one-time job is over, not left active with no slot.
            expect(await jobStatus(jobId)).toBe("completed");
            // The child that never started is closed with the run; the one at work may still report.
            expect(await childrenOf(runId)).toMatchObject([
                {
                    key: "part-1",
                    status: "timed_out",
                    startedAt: at(claimedAt + MINUTE),
                    timedOutAt: at(endedAt),
                    finishedAt: null,
                    reason: "The run ended before the child finished",
                },
                {
                    key: "part-2",
                    status: "timed_out",
                    startedAt: null,
                    timedOutAt: at(endedAt),
                    finishedAt: at(endedAt),
                    reason: "The run ended before the child had started",
                },
            ]);

            // It never does. Its own five minutes are long over, so what it waits out is the
            // quarter of an hour after the run ended.
            await passAt(endedAt + 15 * MINUTE - SECOND);
            expect((await childrenOf(runId))[0]!.finishedAt).toBeNull();
            const closing = await passAt(endedAt + 15 * MINUTE + SECOND);
            expect(closing.childrenClosed).toBeGreaterThanOrEqual(1);
            expect((await childrenOf(runId))[0]).toMatchObject({
                status: "timed_out",
                finishedAt: at(endedAt + 15 * MINUTE + SECOND),
                reason: "The parent stopped waiting, and the child never reported after that",
            });

            // If the failure is recorded after all, much later, it changes nothing.
            await executor.failRun({
                runId,
                claimToken: tokenOf(runId),
                error: "connect ECONNREFUSED",
            });
            expect(await outcomes(runId)).toEqual(["timed_out/deadline_exceeded"]);
        });
    });

    describe("more runs than fit one page", () => {
        it("ends every run that is due in one pass, however many pages they fill", async () => {
            const waiting = await job();
            const working = await job();
            await manyQueued(waiting, 230);
            for (const runId of await manyQueued(working, 130)) {
                await claimRun(ctx.deps, { runId, claimToken: tokenOf(runId) });
            }
            ctx.clock.advance(25 * HOUR);

            const result = await reconcileRuns(worker);
            expect(await tally(waiting)).toEqual({ "failed/never_started": 230 });
            expect(await tally(working)).toEqual({ "timed_out/deadline_exceeded": 130 });
            expect(result.expired).toBeGreaterThanOrEqual(230);
            expect(result.timedOut).toBeGreaterThanOrEqual(130);
            expect(result.errors).toEqual([]);
        });

        it("ends the runs behind more than a page of runs another session holds, and those once they are let go", async () => {
            const jobId = await job();
            const runIds = await manyQueued(jobId, 230);
            // The first page of the walk, and a fifth of the second.
            const heldIds = runIds.slice(0, 120);
            ctx.clock.advance(25 * HOUR);

            const held = await holdRows(RUNS, heldIds);
            const watched = await watchPass();
            try {
                const result = await cameBack(watched);
                expect(await held.state()).toBe("idle in transaction");
                expect(result.errors).toEqual([]);
                expect(result.expired).toBeGreaterThanOrEqual(110);
                expect(await tally(jobId)).toEqual({ queued: 120, "failed/never_started": 110 });
                // The ones left are exactly the ones that were held.
                const left = (await runsOfJob(ctx, jobId)).filter(run => run.status === "queued");
                expect(left.map(run => run.id)).toEqual(heldIds);
            } finally {
                await letGo(held, watched);
            }

            const next = await reconcileRuns(worker);
            expect(next.expired).toBeGreaterThanOrEqual(120);
            expect(await tally(jobId)).toEqual({ "failed/never_started": 230 });
        });

        // A pass stops after ten pages of a hundred. Each pass used to start again from the
        // lowest id, so a thousand runs it could not end hid every run behind them for as long
        // as that lasted. A worker's passes now carry on from where the last one ran out.
        it("is not kept from the runs behind by a thousand runs it cannot end", async () => {
            // A thousand expired runs of one job whose row another session holds, and one
            // expired run of another job, created after them.
            const stuck = await job();
            await manyQueued(stuck, 1000);
            const behind = await queued(await job());
            ctx.clock.advance(25 * HOUR);

            const held = await holdRows(JOBS, [stuck]);
            let watched: Watched<ReconcileResult> | undefined;
            const state = newReconcileState();
            try {
                // Two passes of one worker: the first stops at its budget and the second
                // carries on from there.
                for (let pass = 0; pass < 2; pass++) {
                    watched = await watchPass(worker, state);
                    await cameBack(watched);
                }
                expect(await outcomes(behind)).toEqual(["failed/never_started"]);
            } finally {
                await letGo(held, watched);
            }
        });
    });
});
