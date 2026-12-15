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
 *   both are now taken at once or the run is left);
 * - a thousand runs it cannot end kept it from every run behind them (each
 *   pass started again from the lowest id and stopped after ten pages; a
 *   pass now carries on from where the last one ran out).
 *
 * And what the pass was given when those were put right, each with its own
 * tests: a run past its expiry gets no more dispatches whether or not it
 * could be ended; a run is sent again in a transaction of its own that takes
 * the workspace's row first; each walk carries its place from one pass of a
 * worker to the next and comes round; a run found held pass after pass is
 * counted and, after a minute, named.
 *
 * Three of the tests were written while the pass did not yet do what they
 * state, and each says what it did instead.
 */
import { createDb, toRows, type Db } from "@launchstack/store/client";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { redispatchRun } from "../src/admin";
import { smokeWorkflow } from "../src/builtin";
import { drainDispatches } from "../src/dispatch";
import { createRunExecutor, type RunExecutor } from "../src/executor";
import { createJob, getJob, type CreateJobInput } from "../src/jobs";
import type { LoggerPort, SchedulerDeps, SchedulerEvent } from "../src/ports";
import {
    newReconcileState,
    reconcileRuns,
    type ReconcileResult,
    type ReconcileState,
} from "../src/reconcile";
import {
    cancelRun,
    claimRun,
    createManualRun,
    finishRun,
    getRun,
    insertRunWithDispatch,
    recordChildOutcome,
    settleChildren,
} from "../src/runs";
import { schedulerJobs } from "../src/schema";
import { createScheduler } from "../src/service";
import { recordingPublisher } from "../src/testing";
import { runSchedulerTick } from "../src/tick";
import { createWorkflowRegistry } from "../src/workflow";

import {
    COMPANY_PREFIX,
    TEST_DATABASE_URL,
    createCompany,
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

const COMPANIES = "pdr_ai_v2_company";
const JOBS = "pdr_ai_v2_scheduler_jobs";
const RUNS = "pdr_ai_v2_scheduler_runs";
const CHILD_TASKS = "pdr_ai_v2_scheduler_child_tasks";
const DISPATCHES = "pdr_ai_v2_scheduler_dispatches";

const SUITE = "reconcile-robustness";
/** The workspaces a test of this suite adds beside the suite's own, by name. */
const OTHER_WORKSPACES = `${COMPANY_PREFIX}${SUITE}-%`;

/** What the pass logs: for a run it sent again, for a run it ended, and for runs it keeps finding held. */
const SENT_AGAIN = "scheduler re-dispatched a run nothing picked up";
const RUN_FINISHED = "scheduler run finished";
const STILL_HELD =
    "scheduler reconciler cannot get at runs: another session has held a row of theirs for some time; it will keep trying";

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

/** A logger that keeps what it was given, for the lines a test reads back. */
function recordingLogger() {
    const lines: { level: string; fields: Record<string, unknown>; message: string }[] = [];
    const write =
        (level: string) =>
        (fields: Record<string, unknown> | string, message?: string): void =>
            void lines.push(
                typeof fields === "string"
                    ? { level, fields: {}, message: fields }
                    : { level, fields, message: message ?? "" }
            );
    const logger: LoggerPort = {
        debug: write("debug"),
        info: write("info"),
        warn: write("warn"),
        error: write("error"),
    };
    /** The fields of every line with this message, in the order logged. */
    const said = (message: string) =>
        lines.filter(line => line.message === message).map(line => line.fields);
    return {
        logger,
        said,
        /** The runs that were ended, in the order they were. */
        ended: () => said(RUN_FINISHED).map(fields => Number(fields.runId)),
        /** The runs that were given a new dispatch, in the order they were. */
        sentAgain: () => said(SENT_AGAIN).map(fields => Number(fields.runId)),
    };
}

describe.skipIf(!TEST_DATABASE_URL)("reconciler robustness (integration)", () => {
    let ctx: TestContext;
    /** The pool the passes under test run on. Its sessions carry a name Postgres reports. */
    let passPool: Db;
    /** The reconciler as a worker has it: the suite's clock, config and event sink, on that pool. */
    let worker: SchedulerDeps;
    /** "Another session": an operator's open transaction, or a worker that hung inside a step. */
    let outsider: Db;
    let executor: RunExecutor;
    // Tests start five days apart, on the suite's own clock, and all of them within 2004.
    let slot = Date.parse("2004-01-01T00:00:00.000Z");
    /** How many workspaces the test under way has added beside the suite's own. */
    let otherWorkspaces = 0;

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

    /** From now on the database refuses to change the status of these runs, and of no other row. */
    const refuseToEnd = (runIds: number[]) =>
        ddl(
            // The message carries the lock timeout in force where the write was refused:
            // inside the transaction that tried to end the run.
            `CREATE FUNCTION ${REFUSE_RUN}() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN
                 IF NEW.id IN (${runIds.map(Number).join(", ")})
                    AND NEW.status IS DISTINCT FROM OLD.status THEN
                     RAISE EXCEPTION 'this run cannot be written (lock_timeout %)',
                         current_setting('lock_timeout');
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
                     RAISE EXCEPTION 'no dispatch may be written for this run (lock_timeout %)',
                         current_setting('lock_timeout');
                 END IF;
                 RETURN NEW;
             END $$`,
            `CREATE TRIGGER ${REFUSE_DISPATCH} BEFORE INSERT ON ${DISPATCHES}
                 FOR EACH ROW EXECUTE FUNCTION ${REFUSE_DISPATCH}()`
        );

    /** The workspaces tests added beside the suite's own. Their jobs and runs go with them. */
    const removeOtherWorkspaces = () =>
        ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE name LIKE ${OTHER_WORKSPACES}`;

    beforeAll(async () => {
        ctx = await openTestContext(SUITE, { now: new Date(slot).toISOString() });
        passPool = poolWith({ application_name: PASS_SESSIONS }, 4);
        worker = { ...ctx.deps, db: passPool.db };
        outsider = createDb({ url: TEST_DATABASE_URL!, maxConnections: 2 });
        executor = createRunExecutor(ctx.deps, {
            registry: createWorkflowRegistry([smokeWorkflow]),
        });
        // An earlier run of this suite that was killed may have left its faults in place,
        // and a workspace of its own with runs that are due.
        await removeFaults();
        await removeOtherWorkspaces();
    });
    afterAll(async () => {
        if (ctx) {
            await removeFaults();
            await removeOtherWorkspaces();
        }
        await Promise.all([passPool?.close(), outsider?.close()]);
        await ctx?.close();
    });
    beforeEach(() => {
        slot += 5 * DAY;
        ctx.clock.set(new Date(slot));
    });
    afterEach(async () => {
        // Runs, children and dispatches go with their job.
        await ctx.handle.client`
            DELETE FROM pdr_ai_v2_scheduler_jobs WHERE company_id = ${ctx.companyId.toString()}
        `;
        if (otherWorkspaces > 0) await removeOtherWorkspaces();
        otherWorkspaces = 0;
    });

    // ─── Rows to work on ─────────────────────────────────────────────────────

    /** Another workspace, for the tests where whose run it is matters. Gone when the test ends. */
    async function workspace(): Promise<bigint> {
        otherWorkspaces += 1;
        return createCompany(ctx.handle, `${SUITE}-other-${otherWorkspaces}`);
    }

    /**
     * A smoke job with ten minutes for a run. Unless given a schedule it is recurring with
     * its next slot most of a year away, so every run in a test is one the test made.
     */
    async function job(options: JobOptions = {}, companyId = ctx.companyId): Promise<number> {
        const created = await createJob(ctx.deps, {
            companyId,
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
    async function queued(jobId: number, companyId = ctx.companyId): Promise<number> {
        ctx.clock.advance(SECOND);
        const created = await createManualRun(ctx.deps, { companyId, jobId });
        return created.run.id;
    }

    /** A run whose function claimed it and was never heard from again. */
    async function claimed(jobId: number, companyId = ctx.companyId): Promise<number> {
        const runId = await queued(jobId, companyId);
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

    /** `count` runs of one job that were claimed, eight at a time, and never heard from again. */
    async function manyClaimed(jobId: number, count: number): Promise<number[]> {
        const runIds = await manyQueued(jobId, count);
        const waiting = [...runIds];
        const claimNext = async (): Promise<void> => {
            for (let runId = waiting.shift(); runId !== undefined; runId = waiting.shift()) {
                await claimRun(ctx.deps, { runId, claimToken: tokenOf(runId) });
            }
        };
        await Promise.all(Array.from({ length: 8 }, claimNext));
        return runIds;
    }

    /** The sending pass, until every dispatch that is due has been dealt with. */
    async function sendWhatIsDue(): Promise<void> {
        for (let pass = 0; pass < 40; pass++) {
            const { sent, failed, abandoned } = await drainDispatches(
                ctx.deps,
                recordingPublisher(),
                { limit: 500 }
            );
            if (sent + failed + abandoned === 0) break;
        }
    }

    /** The tick, until nothing more is due: how a one-time job's slot becomes its run. */
    async function takeDueSlots(): Promise<void> {
        for (let pass = 0; pass < 20; pass++) {
            const result = await runSchedulerTick(ctx.deps);
            if (!result.more) break;
        }
    }

    // ─── Reading what happened ───────────────────────────────────────────────

    /** Each run's `status/error_code`, in the order asked for; a run of `companyId`. */
    async function outcomesIn(companyId: bigint, ...runIds: number[]): Promise<string[]> {
        const found: string[] = [];
        for (const runId of runIds) {
            const run = await getRun(ctx.deps, companyId, runId);
            found.push(run ? [run.status, run.errorCode].filter(Boolean).join("/") : "missing");
        }
        return found;
    }

    /** The same for runs of the suite's own workspace, which is nearly all of them. */
    const outcomes = (...runIds: number[]) => outcomesIn(ctx.companyId, ...runIds);

    /** How many of these runs have not ended. */
    async function stillActive(runIds: number[]): Promise<number> {
        const [row] = await ctx.handle.client`
            SELECT count(*)::int AS runs FROM ${ctx.handle.client(RUNS)}
            WHERE id IN ${ctx.handle.client(runIds)}
              AND status IN ('queued', 'running', 'waiting_for_children')
        `;
        return Number(row!.runs);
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

    /** Whether a third session can lock this row here and now: nothing has it. */
    async function freeToLock(table: string, id: number): Promise<boolean> {
        try {
            await ctx.handle.client.begin(
                tx => tx`SELECT id FROM ${tx(table)} WHERE id = ${id} FOR UPDATE NOWAIT`
            );
            return true;
        } catch (error) {
            // 55P03: the lock is not available.
            if ((error as { code?: unknown }).code === "55P03") return false;
            throw error;
        }
    }

    /**
     * The worker's database with one thing added: right after the pass has read a page that
     * has `runId` on it, `then` happens. That is the moment between the pass seeing a run
     * and opening the transaction in which it deals with it.
     */
    function afterTheRunIsRead(runId: number, then: () => Promise<unknown>) {
        let happened = false;
        const db = new Proxy(passPool.db, {
            get(target, property) {
                const value: unknown = Reflect.get(target, property, target);
                if (typeof value !== "function") return value;
                const method = value as (...args: unknown[]) => unknown;
                if (property !== "execute") return method.bind(target);
                return async (...args: unknown[]) => {
                    const rows = await method.apply(target, args);
                    const onThePage = toRows<{ id?: unknown }>(rows).some(
                        row => Number(row.id) === runId
                    );
                    if (onThePage && !happened) {
                        happened = true;
                        await then();
                    }
                    return rows;
                };
            },
        });
        return { deps: { ...worker, db }, happened: () => happened };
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

            for (const [table, id, heldRow] of [
                [JOBS, jobId, "job"],
                [RUNS, runId, "run"],
            ] as const) {
                const held = await holdRows(table, [id]);
                const watched = await watch(end());
                try {
                    // It says which row it could not have, and whose job the run is.
                    expect(await cameBack(watched)).toEqual({
                        finished: false,
                        reason: "busy",
                        heldRow,
                        jobId,
                    });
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
        // meanwhile. It takes them at once or not at all: a held one costs it no wait, the
        // run is left as it was and counted as busy, and nothing of the run stays locked.
        it("does not wait for a child of the run it is ending that another session holds, and keeps nothing of that run", async () => {
            // A run past its deadline with a child at work, and another overdue run behind it.
            const jobId = await job({ input: { children: 2 } });
            const runId = await claimed(jobId);
            const planned = await executor.plan({ runId, claimToken: tokenOf(runId) });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const taskId = planned.children[0]!.taskId;
            await executor.claimChild({ taskId, claimToken: "claim-test-child" });
            const behind = await claimed(await job());
            ctx.clock.advance(25 * HOUR);
            const state = newReconcileState();

            const held = await holdRows(CHILD_TASKS, [taskId]);
            let watched = await watchPass(worker, state);
            try {
                const result = await cameBack(watched);
                expect(await held.state()).toBe("idle in transaction");
                expect(result).toMatchObject({ busy: 1, heldRunIds: [], errors: [] });
                expect(await outcomes(runId, behind)).toEqual([
                    "waiting_for_children",
                    "timed_out/deadline_exceeded",
                ]);
                expect((await childrenOf(runId)).map(child => child.status)).toEqual([
                    "running",
                    "pending",
                ]);
                // The slot of that job, a run-now and a cancel need these two rows.
                expect(await freeToLock(JOBS, jobId)).toBe(true);
                expect(await freeToLock(RUNS, runId)).toBe(true);

                // Still held a minute later: now the pass names the run.
                ctx.clock.advance(worker.config.heldRowReportMs);
                watched = await watchPass(worker, state);
                expect(await cameBack(watched)).toMatchObject({ busy: 1, heldRunIds: [runId] });
            } finally {
                await letGo(held, watched);
            }

            expect(await reconcileRuns(worker, state)).toMatchObject({ busy: 0, heldRunIds: [] });
            expect(await outcomes(runId)).toEqual(["timed_out/deadline_exceeded"]);
        });

        it("does not wait for the unsent dispatch of the run it is ending that another session holds, and keeps nothing of that run", async () => {
            // A run queued for more than a day whose dispatch was never sent, and another behind it.
            const jobId = await job();
            const runId = await queued(jobId);
            const behind = await queued(await job());
            ctx.clock.advance(25 * HOUR);
            const [dispatch] = await dispatchesOfRun(ctx, runId);
            const state = newReconcileState();

            const held = await holdRows(DISPATCHES, [dispatch!.id]);
            let watched = await watchPass(worker, state);
            try {
                const result = await cameBack(watched);
                expect(await held.state()).toBe("idle in transaction");
                expect(result).toMatchObject({ busy: 1, heldRunIds: [], errors: [] });
                expect(await outcomes(runId, behind)).toEqual(["queued", "failed/never_started"]);
                expect(await dispatchStates(runId)).toEqual([[0, "pending"]]);
                expect(await freeToLock(JOBS, jobId)).toBe(true);
                expect(await freeToLock(RUNS, runId)).toBe(true);

                ctx.clock.advance(worker.config.heldRowReportMs);
                watched = await watchPass(worker, state);
                expect(await cameBack(watched)).toMatchObject({ busy: 1, heldRunIds: [runId] });
            } finally {
                await letGo(held, watched);
            }

            expect(await reconcileRuns(worker, state)).toMatchObject({ busy: 0, heldRunIds: [] });
            expect(await outcomes(runId)).toEqual(["failed/never_started"]);
            expect(await dispatchStates(runId)).toEqual([[0, "abandoned"]]);
        });

        it("waits by a limit of its own inside each of its transactions, and leaves the session's own as it found it", async () => {
            // One session, so that what is read afterwards is the session the pass used; and
            // with a lock timeout of its own, as a deployment's pool may have.
            const single = poolWith({ application_name: PASS_SESSIONS, lock_timeout: "4321" }, 1);
            const session = async () => {
                const [row] = await single.client`
                    SELECT pg_backend_pid() AS pid, current_setting('lock_timeout') AS lock_timeout
                `;
                return { pid: Number(row!.pid), lockTimeout: String(row!.lock_timeout) };
            };
            // What the pass asks for in a transaction, as Postgres words it.
            const ownLimit = `${worker.config.reconcileLockWaitMs}ms`;

            // Work that leaves its transaction every way there is. To end: one run that is
            // ended (committed), one the database refuses (rolled back), one whose job's row
            // is held (given up, nothing written) and one with a child's row held (rolled
            // back at the first row it could not take). To send again: one that is, and one
            // the database refuses.
            const start = ctx.clock.now().getTime();
            const ended = await queued(await job());
            const refused = await queued(await job());
            const steppedOverJob = await job();
            const steppedOver = await queued(steppedOverJob);
            ctx.clock.set(new Date(start + DAY - 16 * MINUTE));
            const sentAgain = await queued(await job());
            const unsendable = await queued(await job());
            await drainDispatches(ctx.deps, recordingPublisher());
            const parent = await claimed(
                await job({ runTimeoutSeconds: 60, input: { children: 2 } })
            );
            const planned = await executor.plan({ runId: parent, claimToken: tokenOf(parent) });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const taskId = planned.children[0]!.taskId;
            await executor.claimChild({ taskId, claimToken: "claim-test-child" });
            ctx.clock.set(new Date(start + DAY + MINUTE));

            await refuseToEnd([refused]);
            await refuseDispatchFor(unsendable);
            const jobHeld = await holdRows(JOBS, [steppedOverJob]);
            const childHeld = await holdRows(CHILD_TASKS, [taskId]);
            let watched: Watched<ReconcileResult> | undefined;
            try {
                const before = await session();
                expect(before.lockTimeout).toBe("4321ms");

                watched = await watchPass({ ...ctx.deps, db: single.db });
                const result = await cameBack(watched);

                // Where the two writes were refused, the limit in force was the pass's own.
                expect(result.errors).toEqual([
                    expect.stringContaining(
                        `run ${refused}: The database refused a statement: this run cannot be written (lock_timeout ${ownLimit})`
                    ),
                    expect.stringContaining(
                        `run ${unsendable}: The database refused a statement: no dispatch may be written for this run (lock_timeout ${ownLimit})`
                    ),
                ]);
                expect(result.busy).toBe(2);
                expect(await outcomes(ended, refused, steppedOver, parent)).toEqual([
                    "failed/never_started",
                    "queued",
                    "queued",
                    "waiting_for_children",
                ]);
                expect(await dispatchStates(sentAgain)).toEqual([
                    [0, "sent"],
                    [1, "pending"],
                ]);
                expect(await dispatchStates(unsendable)).toEqual([[0, "sent"]]);

                // The same session, and its own limit again.
                expect(await session()).toEqual(before);
            } finally {
                await removeFaults();
                await jobHeld.release();
                await letGo(childHeld, watched);
                await single.close();
            }
        });
    });

    describe("something the database refuses", () => {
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

        // The step that sends runs again used to look only at when a run was last sent. A
        // run past its expiry that the step before could not end was a queued run sent long
        // ago, so it was given one more dispatch, counted and logged as sent again, and left
        // for the sender to throw away. Now its age alone rules it out.
        it.each([
            { inTheWay: "another session holds its job's row", obstacle: "job row" as const },
            { inTheWay: "another session holds its own row", obstacle: "run row" as const },
            { inTheWay: "the database refuses to end it", obstacle: "refusal" as const },
        ])(
            "is given no new dispatch while $inTheWay, and ends as never started once that is over",
            async ({ obstacle }) => {
                // Sent once, and Inngest lost it. A day and an hour later it is past its
                // expiry, and still a queued run whose last send is long ago.
                const jobId = await job();
                const runId = await queued(jobId);
                const publisher = recordingPublisher();
                await drainDispatches(ctx.deps, publisher);
                ctx.clock.advance(25 * HOUR);
                const log = recordingLogger();

                let held: Held | undefined;
                if (obstacle === "job row") held = await holdRows(JOBS, [jobId]);
                if (obstacle === "run row") held = await holdRows(RUNS, [runId]);
                if (obstacle === "refusal") await refuseToEnd([runId]);
                const watched = await watchPass({ ...worker, logger: log.logger });
                try {
                    const result = await cameBack(watched);
                    expect(await outcomes(runId)).toEqual(["queued"]);
                    // Nothing was written for it, counted for it or said about it.
                    expect(await dispatchStates(runId)).toEqual([[0, "sent"]]);
                    expect(result.redispatched).toBe(0);
                    expect(result.dispatchIds).toEqual([]);
                    expect(log.sentAgain()).toEqual([]);
                    // That the pass could not end it, it says in the way that fits.
                    if (held) expect(result).toMatchObject({ busy: 1, errors: [] });
                    else expect(result.errors).toEqual([expect.stringContaining(`run ${runId}:`)]);
                } finally {
                    await removeFaults();
                    await held?.release();
                    await watched.work.catch(() => undefined);
                }

                const next = await reconcileRuns(worker);
                expect(next.expired).toBeGreaterThanOrEqual(1);
                expect(await outcomes(runId)).toEqual(["failed/never_started"]);
                expect(await dispatchStates(runId)).toEqual([[0, "sent"]]);
                await drainDispatches(ctx.deps, publisher);
                expect(
                    ofCompany(ctx, publisher.published).map(message => message.generation)
                ).toEqual([0]);
            }
        );

        it("a run exactly a day old is still sent again and still delivered; a millisecond later it is ended instead", async () => {
            // Two runs a second apart, both sent once and never picked up.
            const older = await queued(await job());
            const younger = await queued(await job());
            const youngerCreatedAt = ctx.clock.now().getTime();
            const publisher = recordingPublisher();
            await drainDispatches(ctx.deps, publisher);

            // The younger one is a day old to the millisecond, the older a day and a second.
            const first = await passAt(youngerCreatedAt + DAY);
            expect(first.errors).toEqual([]);
            expect(await outcomes(older, younger)).toEqual(["failed/never_started", "queued"]);
            expect(await dispatchStates(older)).toEqual([[0, "sent"]]);
            expect(await dispatchStates(younger)).toEqual([
                [0, "sent"],
                [1, "pending"],
            ]);
            // The sender goes by the same instant: what the pass wrote is delivered.
            await drainDispatches(ctx.deps, publisher);
            expect(
                ofCompany(ctx, publisher.published)
                    .map(message => `run ${message.runId}, dispatch ${message.generation}`)
                    .sort()
            ).toEqual(
                [
                    `run ${older}, dispatch 0`,
                    `run ${younger}, dispatch 0`,
                    `run ${younger}, dispatch 1`,
                ].sort()
            );

            await passAt(youngerCreatedAt + DAY + 1);
            expect(await outcomes(younger)).toEqual(["failed/never_started"]);
            expect(await dispatchStates(younger)).toEqual([
                [0, "sent"],
                [1, "sent"],
            ]);
        });
    });

    // A run sent long ago that nothing picked up is sent again under a new event id. That
    // used to be one transaction for a whole page of such runs: one of them that could not
    // be written (its workspace's row held by a delete under way, its insert refused) cost
    // the whole page its turn, or kept the pass waiting. Each run now has a transaction of
    // its own, which takes the workspace's row first and steps over it when it is held.
    describe("a run nothing picked up", () => {
        const sentOnceAndNowAgain = [
            [0, "sent"],
            [1, "pending"],
        ];

        it("is stepped over without waiting while another session holds its workspace's row; the others are sent again in the same pass", async () => {
            const elsewhere = await workspace();
            // Three runs sent seventeen minutes ago; in id order the other workspace's is
            // in the middle. That workspace also has a run whose worker died.
            const before = await queued(await job());
            const theirs = await queued(await job({}, elsewhere), elsewhere);
            const after = await queued(await job());
            await drainDispatches(ctx.deps, recordingPublisher());
            const overdue = await claimed(
                await job({ runTimeoutSeconds: 60 }, elsewhere),
                elsewhere
            );
            ctx.clock.advance(17 * MINUTE);
            const log = recordingLogger();
            const deps = { ...worker, logger: log.logger };
            const state = newReconcileState();

            // What a delete of the workspace takes first, and holds until it is done.
            const held = await holdRows(COMPANIES, [Number(elsewhere)]);
            let watched = await watchPass(deps, state);
            try {
                const result = await cameBack(watched);
                expect(await held.state()).toBe("idle in transaction");
                expect(result).toMatchObject({ busy: 1, heldRunIds: [], errors: [] });
                expect(await dispatchStates(before)).toEqual(sentOnceAndNowAgain);
                expect(await dispatchStates(theirs)).toEqual([[0, "sent"]]);
                expect(await dispatchStates(after)).toEqual(sentOnceAndNowAgain);
                expect(log.sentAgain()).toEqual([before, after]);
                expect(result.redispatched).toBeGreaterThanOrEqual(2);
                // Ending a run needs nothing of the workspace's row: that one is timed out.
                expect(await outcomesIn(elsewhere, overdue)).toEqual([
                    "timed_out/deadline_exceeded",
                ]);

                // Still held a minute later: the run that cannot be sent is named.
                ctx.clock.advance(worker.config.heldRowReportMs);
                watched = await watchPass(deps, state);
                expect(await cameBack(watched)).toMatchObject({
                    busy: 1,
                    heldRunIds: [theirs],
                    redispatched: 0,
                });
            } finally {
                await letGo(held, watched);
            }

            const next = await reconcileRuns(deps, state);
            expect(next).toMatchObject({ busy: 0, heldRunIds: [], errors: [] });
            expect(await dispatchStates(theirs)).toEqual(sentOnceAndNowAgain);
            expect(log.sentAgain()).toEqual([before, after, theirs]);
        });

        it("is named when the database refuses its new dispatch; the others are sent again in the same pass", async () => {
            const before = await queued(await job());
            const refused = await queued(await job());
            const after = await queued(await job());
            await drainDispatches(ctx.deps, recordingPublisher());
            ctx.clock.advance(11 * MINUTE);
            const log = recordingLogger();

            await refuseDispatchFor(refused);
            let result: ReconcileResult;
            try {
                result = await reconcileRuns({ ...worker, logger: log.logger });
            } finally {
                await removeFaults();
            }

            expect(result.errors).toEqual([
                expect.stringMatching(
                    new RegExp(`^run ${refused}: .*no dispatch may be written for this run`)
                ),
            ]);
            expect(await dispatchStates(before)).toEqual(sentOnceAndNowAgain);
            expect(await dispatchStates(refused)).toEqual([[0, "sent"]]);
            expect(await dispatchStates(after)).toEqual(sentOnceAndNowAgain);
            expect(log.sentAgain()).toEqual([before, after]);
            // What it hands the sender are the two rows it wrote, and it counts those.
            const written = [
                ...(await dispatchesOfRun(ctx, before)),
                ...(await dispatchesOfRun(ctx, after)),
            ].filter(dispatch => dispatch.generation === 1);
            expect(result.dispatchIds).toEqual(written.map(dispatch => dispatch.id));
            expect(result.redispatched).toBe(2);

            // With the fault gone the third is sent again as well.
            const healed = await reconcileRuns(worker);
            expect(healed.errors).toEqual([]);
            expect(await dispatchStates(refused)).toEqual(sentOnceAndNowAgain);
        });

        // The pass reads a page of such runs and then opens a transaction for each. In
        // between, anything may happen to a run; it is looked at again under its lock.
        it.each([
            {
                meanwhile: "its function claimed it after all",
                happens: (runId: number) =>
                    claimRun(ctx.deps, { runId, claimToken: "claim-test-late-delivery" }),
                then: { status: "running", dispatches: [[0, "sent"]] },
            },
            {
                meanwhile: "it was cancelled",
                happens: (runId: number) =>
                    cancelRun(ctx.deps, { companyId: ctx.companyId, runId }),
                then: { status: "cancelled/cancelled", dispatches: [[0, "sent"]] },
            },
            {
                meanwhile: "an operator sent it again",
                happens: (runId: number) => redispatchRun(ctx.deps, runId),
                then: { status: "queued", dispatches: sentOnceAndNowAgain },
            },
        ])(
            "is given no dispatch by the pass when $meanwhile between the pass reading it and writing for it",
            async ({ happens, then }) => {
                const before = await queued(await job());
                const overtaken = await queued(await job());
                const after = await queued(await job());
                await drainDispatches(ctx.deps, recordingPublisher());
                ctx.clock.advance(11 * MINUTE);
                const log = recordingLogger();

                const inBetween = afterTheRunIsRead(overtaken, () => happens(overtaken));
                const result = await reconcileRuns({ ...inBetween.deps, logger: log.logger });

                expect(inBetween.happened()).toBe(true);
                expect(result).toMatchObject({ busy: 0, errors: [] });
                expect(await outcomes(overtaken)).toEqual([then.status]);
                expect(await dispatchStates(overtaken)).toEqual(then.dispatches);
                // The pass wrote for the two beside it, and for those only.
                expect(log.sentAgain()).toEqual([before, after]);
                expect(result.redispatched).toBe(2);
                expect(await dispatchStates(before)).toEqual(sentOnceAndNowAgain);
                expect(await dispatchStates(after)).toEqual(sentOnceAndNowAgain);
            }
        );

        // The pass takes the workspace's row before the run's, as a delete of the workspace
        // does, so neither can be left waiting for the other. The delete is sent at a
        // different point of the pass in each trial: among the runs it ends, and among the
        // ones it sends again.
        it("a workspace deleted in the middle of a pass over its runs is deleted, and neither the delete nor the pass is the victim of a deadlock", async () => {
            const TRIALS = 6;
            const deadlocksCounted = async () => {
                const [row] = await ctx.handle.client`
                    SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()
                `;
                return Number(row!.deadlocks);
            };
            const deadlocksBefore = await deadlocksCounted();
            const trials: {
                deleteError: string | null;
                workspaceGone: boolean;
                passErrors: string[];
            }[] = [];

            for (let trial = 0; trial < TRIALS; trial++) {
                const doomed = await workspace();
                // Eight runs queued for more than a day, eight whose worker died, and
                // twelve sent seventeen minutes ago that nothing picked up.
                const start = slot + trial * HOUR;
                ctx.clock.set(new Date(start));
                await manyQueued(await job({}, doomed), 8);
                ctx.clock.set(new Date(start + DAY - 16 * MINUTE));
                await manyQueued(await job({}, doomed), 12);
                await sendWhatIsDue();
                await manyClaimed(await job({ runTimeoutSeconds: 60 }, doomed), 8);
                ctx.clock.set(new Date(start + DAY + MINUTE));

                // The delete goes out when the pass has dealt with this many of the runs.
                const sendAfter = 1 + ((trial * 5) % 26);
                let dealtWith = 0;
                let deletion: Promise<string | null> | undefined;
                const onEachRun = (message: string | undefined) => {
                    if (message !== RUN_FINISHED && message !== SENT_AGAIN) return;
                    dealtWith += 1;
                    if (dealtWith !== sendAfter) return;
                    deletion = outsider.client`
                        DELETE FROM pdr_ai_v2_company WHERE id = ${doomed.toString()}
                    `.then(
                        () => null,
                        (error: unknown) => (error instanceof Error ? error.message : String(error))
                    );
                };
                const logger: LoggerPort = {
                    ...worker.logger,
                    info: (_fields, message) => onEachRun(message),
                    warn: (_fields, message) => onEachRun(message),
                };

                const result = await reconcileRuns({ ...worker, logger });
                expect(deletion, "the delete was never sent").toBeDefined();
                const deleteError = await deletion!;
                const [left] = await ctx.handle.client`
                    SELECT count(*)::int AS workspaces FROM pdr_ai_v2_company
                    WHERE id = ${doomed.toString()}
                `;
                trials.push({
                    deleteError,
                    workspaceGone: Number(left!.workspaces) === 0,
                    passErrors: result.errors,
                });
            }

            expect(trials).toEqual(
                Array.from({ length: TRIALS }, () => ({
                    deleteError: null,
                    workspaceGone: true,
                    passErrors: [],
                }))
            );
            // Postgres counted none either. (A backend reports its count a moment after
            // the fact, so this alone would not be proof; the two sides' own answers are.)
            expect((await deadlocksCounted()) - deadlocksBefore).toBe(0);
        });

        // A run to send again whose own row is held is stepped over like the others. The
        // pass used not to tell that from a run that needs nothing any more (claimed,
        // ended or sent again meanwhile): both came back as "no such row" from the look
        // under the lock, so it was counted nowhere and never named.
        it("counts a run it could not send again because another session holds the run's own row, and names it after a minute", async () => {
            const runId = await queued(await job());
            await drainDispatches(ctx.deps, recordingPublisher());
            ctx.clock.advance(11 * MINUTE);
            const state = newReconcileState();

            const held = await holdRows(RUNS, [runId]);
            let watched = await watchPass(worker, state);
            try {
                const result = await cameBack(watched);
                expect(await dispatchStates(runId)).toEqual([[0, "sent"]]);
                expect(result.busy).toBe(1);

                ctx.clock.advance(worker.config.heldRowReportMs);
                watched = await watchPass(worker, state);
                expect((await cameBack(watched)).heldRunIds).toEqual([runId]);
            } finally {
                await letGo(held, watched);
            }
        });
    });

    describe("a last phase that began after the run's deadline", () => {
        // A run's last phase starts when its parent stops waiting, which is at
        // its deadline at the latest. But the step that runs it waits its turn
        // like any other (four phases at a time in a workspace), and may start
        // minutes later. The reconciler gives a run its finish allowance from
        // the later of its deadline and that start; it used to count from the
        // deadline alone, and time a run out under a last phase at work.
        async function lastPhaseStartedLate(lateByMs: number) {
            const runId = await queued(await job({ input: { children: 1 } }));
            await executor.claim({ runId, claimToken: tokenOf(runId) });
            const planned = await executor.plan({ runId, claimToken: tokenOf(runId) });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const deadline = (await getRun(ctx.deps, ctx.companyId, runId))!.deadlineAt!;
            // The step that runs the last phase starts this long after the deadline.
            ctx.clock.set(new Date(deadline.getTime() + lateByMs));
            const settled = await settleChildren(ctx.deps, { runId, claimToken: tokenOf(runId) });
            if (!settled.settled) throw new Error("the parent did not stop waiting");
            return { runId, startedAt: ctx.clock.now().getTime() };
        }

        it("is given its own allowance, counted from when it started, and no more", async () => {
            const allowance = worker.config.finishAllowanceMs;
            const { runId, startedAt } = await lastPhaseStartedLate(5 * MINUTE);

            // Fifteen minutes and a second after the deadline the phase is ten
            // minutes in, inside its allowance: the run is left alone.
            ctx.clock.set(new Date(startedAt - 5 * MINUTE + allowance + SECOND));
            expect(await reconcileRuns(worker)).toMatchObject({ timedOut: 0, errors: [] });
            expect(await outcomes(runId)).toEqual(["waiting_for_children"]);

            // Its allowance over, and nothing recorded: its worker stopped.
            ctx.clock.set(new Date(startedAt + allowance + SECOND));
            expect(await reconcileRuns(worker)).toMatchObject({ timedOut: 1, errors: [] });
            expect(await outcomes(runId)).toEqual(["timed_out/deadline_exceeded"]);
        });

        it("a run whose parent never woke is still timed out its allowance after its deadline", async () => {
            const runId = await claimed(await job({ input: { children: 1 } }));
            const planned = await executor.plan({ runId, claimToken: tokenOf(runId) });
            if (planned.state !== "delegated") throw new Error("expected a plan");
            const deadline = (await getRun(ctx.deps, ctx.companyId, runId))!.deadlineAt!;
            ctx.clock.set(new Date(deadline.getTime() + worker.config.finishAllowanceMs - SECOND));
            expect(await reconcileRuns(worker)).toMatchObject({ timedOut: 0 });
            ctx.clock.advance(2 * SECOND);
            expect(await reconcileRuns(worker)).toMatchObject({ timedOut: 1 });
        });
    });

    describe("children that will never report", () => {
        /**
         * A run that delegated to four children, each allowed twenty minutes, and stopped
         * waiting a second after its deadline, ten minutes after it was claimed. By then
         * part-1 had delivered, part-2 and part-3 had started (five minutes in) and not
         * reported, and part-4 had not started. The children's limit and when the two
         * started can be set.
         */
        async function stoppedWaiting(
            options: { childTimeoutSeconds?: number; startedAfterMs?: number } = {}
        ) {
            const { childTimeoutSeconds = 1200, startedAfterMs = 5 * MINUTE } = options;
            const runId = await queued(
                await job({
                    input: { children: 4, childTimeoutSeconds },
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

            const startedAt = claimedAt + startedAfterMs;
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

        // Two moments decide, and the later of the two: a quarter of an hour after the
        // parent stopped waiting, and a quarter of an hour after the child's own limit ran
        // out. Either can be the later one.
        it.each([
            {
                order: "the parent stopped waiting after the child's own time had run out",
                // A minute each, started a minute in: over two minutes after the claim,
                // eight minutes before the parent stopped waiting.
                limits: { childTimeoutSeconds: 60, startedAfterMs: MINUTE },
            },
            {
                order: "the child's own time ran out after the parent had stopped waiting",
                // Twenty minutes each, started five minutes in: over twenty-five minutes
                // after the claim, a quarter of an hour after the parent stopped waiting.
                limits: { childTimeoutSeconds: 1200, startedAfterMs: 5 * MINUTE },
            },
        ])(
            "a child that never reports is closed a quarter of an hour after the later of two moments: $order",
            async ({ limits }) => {
                const family = await stoppedWaiting(limits);
                const allowance = worker.config.finishAllowanceMs;
                const afterTheParentStopped = family.stoppedAt + allowance;
                const afterItsOwnLimit =
                    family.startedAt + limits.childTimeoutSeconds * SECOND + allowance;
                const earlier = Math.min(afterTheParentStopped, afterItsOwnLimit);
                const later = Math.max(afterTheParentStopped, afterItsOwnLimit);
                // The two bounds are a good way apart, so "a minute after the earlier" is
                // well before the later.
                expect(later - earlier).toBeGreaterThan(5 * MINUTE);

                // A minute either side of the earlier bound, and a minute short of the later.
                for (const moment of [earlier - MINUTE, earlier + MINUTE, later - MINUTE]) {
                    await passAt(moment);
                    expect(await stillOpen(family.runId)).toEqual(["part-2", "part-3"]);
                }

                const result = await passAt(later + MINUTE);
                expect(result.errors).toEqual([]);
                expect(result.childrenClosed).toBeGreaterThanOrEqual(2);
                expect(await stillOpen(family.runId)).toEqual([]);
                for (const child of (await childrenOf(family.runId)).slice(1, 3)) {
                    expect(child).toMatchObject({
                        status: "timed_out",
                        late: false,
                        timedOutAt: at(family.stoppedAt),
                        finishedAt: at(later + MINUTE),
                        reason: "The parent stopped waiting, and the child never reported after that",
                    });
                }
            }
        );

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

        // Each of the pass's three walks over runs stops after ten pages of a hundred. Each
        // pass used to start again from the lowest id, so a thousand runs a walk could not
        // deal with hid every run behind them for as long as that lasted. A worker's passes
        // now carry on from where the last one ran out; a caller that hands a pass nothing to
        // carry its place in still starts from the top every time.
        it.each([
            {
                cannot: "end as never started",
                /** A thousand runs queued for more than a day whose job's row is held, and one more of another job. */
                scene: async () => {
                    const stuck = await job();
                    await manyQueued(stuck, 1000);
                    const behind = await queued(await job());
                    ctx.clock.advance(25 * HOUR);
                    return {
                        hold: () => holdRows(JOBS, [stuck]),
                        reached: async () => (await outcomes(behind))[0] === "failed/never_started",
                    };
                },
            },
            {
                cannot: "time out",
                /** A thousand runs whose worker died, of a job whose row is held, and one more of another job. */
                scene: async () => {
                    const stuck = await job();
                    await manyClaimed(stuck, 1000);
                    const behind = await claimed(await job());
                    ctx.clock.advance(25 * HOUR);
                    return {
                        hold: () => holdRows(JOBS, [stuck]),
                        reached: async () =>
                            (await outcomes(behind))[0] === "timed_out/deadline_exceeded",
                    };
                },
            },
            {
                cannot: "send again",
                /** A thousand runs nothing picked up, of a workspace whose row is held, and one more of another workspace. */
                scene: async () => {
                    const elsewhere = await workspace();
                    await manyQueued(await job({}, elsewhere), 1000);
                    const behind = await queued(await job());
                    await sendWhatIsDue();
                    ctx.clock.advance(11 * MINUTE);
                    return {
                        hold: () => holdRows(COMPANIES, [Number(elsewhere)]),
                        reached: async () => (await dispatchStates(behind)).length === 2,
                    };
                },
            },
        ])(
            "is not kept from the run behind by a thousand runs it cannot $cannot, once its passes carry their place",
            async ({ scene }) => {
                const { hold, reached } = await scene();

                const held = await hold();
                let watched: Watched<ReconcileResult> | undefined;
                try {
                    // Handed nothing to carry its place in, every pass starts from the
                    // top and spends its ten pages on the same thousand.
                    for (let pass = 0; pass < 2; pass++) {
                        watched = await watchPass();
                        expect((await cameBack(watched)).errors).toEqual([]);
                        expect(await reached()).toBe(false);
                    }

                    // Two passes of one worker: the first stops at its budget and the
                    // second carries on from there.
                    const state = newReconcileState();
                    for (let pass = 0; pass < 2; pass++) {
                        watched = await watchPass(worker, state);
                        await cameBack(watched);
                    }
                    expect(await reached()).toBe(true);
                } finally {
                    await letGo(held, watched);
                }
            }
        );

        it("a pass that starts part-way goes on to the end and comes round to the runs before where it started", async () => {
            // In id order: one expired run, a thousand of a job whose row is held, and
            // one more. The first run's own row is held as well, for now.
            const first = await queued(await job());
            const stuck = await job();
            await manyQueued(stuck, 1000);
            const last = await queued(await job());
            ctx.clock.advance(25 * HOUR);
            const log = recordingLogger();
            const deps = { ...worker, logger: log.logger };
            const state = newReconcileState();

            const firstHeld = await holdRows(RUNS, [first]);
            const stuckHeld = await holdRows(JOBS, [stuck]);
            let watched: Watched<ReconcileResult> | undefined;
            try {
                // The first pass can end nothing it meets, and its pages run out one short
                // of the last of the thousand.
                watched = await watchPass(deps, state);
                const stopped = await cameBack(watched);
                expect(stopped).toMatchObject({ expired: 0, errors: [] });
                expect(log.ended()).toEqual([]);

                // The first run is let go. The second pass starts where the first one
                // stopped: it reaches the run at the end, goes back to the top and ends
                // the first run too, before its pages run out again among the thousand.
                await firstHeld.release();
                watched = await watchPass(deps, state);
                const cameRound = await cameBack(watched);
                expect(log.ended()).toEqual([last, first]);
                expect(cameRound).toMatchObject({ expired: 2, errors: [] });
                expect(await outcomes(first, last)).toEqual([
                    "failed/never_started",
                    "failed/never_started",
                ]);
                // What each stepped over: its whole ten pages; then the last of the
                // thousand, and nine pages less one run from the top.
                expect([stopped.busy, cameRound.busy]).toEqual([1000, 900]);
            } finally {
                await firstHeld.release();
                await letGo(stuckHeld, watched);
            }
        });

        it("after it has been all the way round, the next pass starts from the top again", async () => {
            // In id order: one expired run, a thousand of one job, and one more. The first
            // and the last are held until the walk has been all the way round; the
            // thousand only during the first pass.
            const first = await queued(await job());
            const stuck = await job();
            await manyQueued(stuck, 1000);
            const last = await queued(await job());
            ctx.clock.advance(25 * HOUR);
            const log = recordingLogger();
            const deps = { ...worker, logger: log.logger };
            const state = newReconcileState();

            const endsHeld = await holdRows(RUNS, [first, last]);
            const stuckHeld = await holdRows(JOBS, [stuck]);
            let watched: Watched<ReconcileResult> | undefined;
            try {
                const passes: ReconcileResult[] = [];
                const pass = async () => {
                    watched = await watchPass(deps, state);
                    passes.push(await cameBack(watched));
                    return passes[passes.length - 1]!.expired;
                };

                // One: nothing can be ended, and the pages run out among the thousand.
                expect(await pass()).toBe(0);

                // Two, with the thousand let go: from there to the end, round to the
                // top, and on until the pages run out again, a hundred short.
                await stuckHeld.release();
                expect(await pass()).toBe(900);

                // Three: the last hundred, the end, the top, and round to where this
                // pass began. Nothing is left but the two that are held.
                expect(await pass()).toBe(100);
                expect(await tally(stuck)).toEqual({ "failed/never_started": 1000 });
                expect(await outcomes(first, last)).toEqual(["queued", "queued"]);

                // Four, with those two let go: had it started where the third began, it
                // would meet the last run first. It starts from the top.
                await endsHeld.release();
                expect(await pass()).toBe(2);
                expect(log.ended().slice(-2)).toEqual([first, last]);
                // What each pass stepped over: a thousand, then the two at the ends.
                expect(passes.map(result => result.busy)).toEqual([1000, 2, 2, 0]);
                expect(passes.flatMap(result => result.errors)).toEqual([]);
            } finally {
                await endsHeld.release();
                await letGo(stuckHeld, watched);
            }
        });
    });

    // A run the pass steps over once was most likely being written by its own worker at
    // that moment. One it steps over pass after pass is stuck behind some other session,
    // and until the pass said so nothing did: the run was not ended, not sent again, and
    // nowhere counted.
    describe("a run it keeps finding held", () => {
        it.each([
            {
                row: "its job's row",
                howLong: "a minute",
                // The default.
                heldRowReportMs: undefined,
            },
            {
                row: "its own row",
                howLong: "the five minutes its worker is set to",
                heldRowReportMs: 5 * MINUTE,
            },
        ])(
            "is counted while another session holds $row, named once that has lasted $howLong, and ended when it is let go",
            async ({ row, heldRowReportMs }) => {
                const jobId = await job();
                const runId = await queued(jobId);
                ctx.clock.advance(25 * HOUR);
                const firstSeen = ctx.clock.now().getTime();
                const log = recordingLogger();
                const config = {
                    ...worker.config,
                    heldRowReportMs: heldRowReportMs ?? worker.config.heldRowReportMs,
                };
                const deps = { ...worker, config, logger: log.logger };
                const state = newReconcileState();

                const held =
                    row === "its job's row"
                        ? await holdRows(JOBS, [jobId])
                        : await holdRows(RUNS, [runId]);
                let watched: Watched<ReconcileResult> | undefined;
                /** A pass of this worker at a moment, and the event it emitted. */
                const passOfTheWorkerAt = async (ms: number) => {
                    ctx.clock.set(new Date(ms));
                    const mark = ctx.events.length;
                    watched = await watchPass(deps, state);
                    const result = await cameBack(watched);
                    return { result, events: reconcileEvents(mark) };
                };
                try {
                    // Stepped over once: counted, and not yet anything to report.
                    const once = await passOfTheWorkerAt(firstSeen);
                    expect(once.result).toMatchObject({ busy: 1, heldRunIds: [], errors: [] });
                    expect(once.events).toEqual([expect.objectContaining({ held: 0, failed: 0 })]);

                    // A millisecond short of the time: the same.
                    const almost = await passOfTheWorkerAt(firstSeen + config.heldRowReportMs - 1);
                    expect(almost.result).toMatchObject({ busy: 1, heldRunIds: [] });
                    expect(log.said(STILL_HELD)).toEqual([]);

                    // The time is up: named in what the pass returns, in one line of the
                    // log, and counted in the event the gauge is fed from.
                    const named = await passOfTheWorkerAt(firstSeen + config.heldRowReportMs);
                    expect(named.result).toMatchObject({
                        busy: 1,
                        heldRunIds: [runId],
                        errors: [],
                    });
                    expect(log.said(STILL_HELD)).toEqual([{ runIds: [runId], count: 1 }]);
                    expect(named.events).toEqual([expect.objectContaining({ held: 1, failed: 0 })]);
                    // Nothing was done about it but to say so.
                    expect(await outcomes(runId)).toEqual(["queued"]);
                } finally {
                    await letGo(held, watched);
                }

                const freed = await passOfTheWorkerAt(ctx.clock.now().getTime() + SECOND);
                expect(freed.result).toMatchObject({ busy: 0, heldRunIds: [], errors: [] });
                expect(freed.result.expired).toBeGreaterThanOrEqual(1);
                expect(freed.events).toEqual([expect.objectContaining({ held: 0 })]);
                expect(await outcomes(runId)).toEqual(["failed/never_started"]);
                // The one line from before, and no other.
                expect(log.said(STILL_HELD)).toHaveLength(1);
            }
        );

        it("is forgotten when someone else ends it: the next pass has nothing to name", async () => {
            const jobId = await job();
            const runId = await queued(jobId);
            ctx.clock.advance(25 * HOUR);
            const log = recordingLogger();
            const deps = { ...worker, logger: log.logger };
            const state = newReconcileState();

            const held = await holdRows(JOBS, [jobId]);
            const watched = await watchPass(deps, state);
            try {
                expect(await cameBack(watched)).toMatchObject({ busy: 1, heldRunIds: [] });
            } finally {
                await letGo(held, watched);
            }

            // The session lets go, and before the next pass an operator cancels the run.
            await cancelRun(ctx.deps, { companyId: ctx.companyId, runId, reason: "Not wanted" });
            ctx.clock.advance(worker.config.heldRowReportMs);
            const mark = ctx.events.length;
            const next = await reconcileRuns(deps, state);

            expect(next).toMatchObject({ busy: 0, heldRunIds: [], errors: [] });
            expect(log.said(STILL_HELD)).toEqual([]);
            expect(reconcileEvents(mark)).toEqual([expect.objectContaining({ held: 0 })]);
            expect(await outcomes(runId)).toEqual(["cancelled/cancelled"]);
        });

        it("is named by the service's own second pass, a minute on: a scheduler carries what its reconciler saw from one pass to the next", async () => {
            const jobId = await job();
            const runId = await queued(jobId);
            ctx.clock.advance(25 * HOUR);
            const build = () =>
                createScheduler({
                    db: passPool.db,
                    clock: ctx.clock,
                    registry: createWorkflowRegistry([smokeWorkflow]),
                    publisher: recordingPublisher(),
                });
            const scheduler = build();

            const held = await holdRows(JOBS, [jobId]);
            let watched = await watch(scheduler.reconcile({ drain: false }));
            try {
                expect(await cameBack(watched)).toMatchObject({ busy: 1, heldRunIds: [] });

                ctx.clock.advance(scheduler.config.heldRowReportMs);
                watched = await watch(scheduler.reconcile({ drain: false }));
                expect(await cameBack(watched)).toMatchObject({ busy: 1, heldRunIds: [runId] });

                // Another process has seen it once only, however long it has been held.
                watched = await watch(build().reconcile({ drain: false }));
                expect(await cameBack(watched)).toMatchObject({ busy: 1, heldRunIds: [] });
            } finally {
                await letGo(held, watched);
            }
        });

        // The pass remembers a held run by the time on the clock when it first saw it, and
        // the service's clock is the database's, which can be put back (the server's clock
        // is corrected, a standby with a slower one takes over). A sighting from before
        // then lies in the future: the pass counts afresh from now, as the loop that takes
        // slots does. It used not to, and named the run only once the clock had caught up.
        it("is named a minute after the clock was put back, when it was first found held before that", async () => {
            const jobId = await job();
            const runId = await queued(jobId);
            ctx.clock.advance(25 * HOUR);
            const firstSeen = ctx.clock.now().getTime();
            const state = newReconcileState();

            const held = await holdRows(JOBS, [jobId]);
            let watched: Watched<ReconcileResult> | undefined;
            const passOfTheWorkerAt = async (ms: number) => {
                ctx.clock.set(new Date(ms));
                watched = await watchPass(worker, state);
                return cameBack(watched);
            };
            try {
                expect(await passOfTheWorkerAt(firstSeen)).toMatchObject({ busy: 1 });
                // The clock is put back ten minutes. The run is still more than a day old.
                const putBack = firstSeen - 10 * MINUTE;
                expect(await passOfTheWorkerAt(putBack)).toMatchObject({ busy: 1 });
                // A minute on by the clock as it now stands, and the third pass in a
                // row to find the run held.
                const later = await passOfTheWorkerAt(putBack + worker.config.heldRowReportMs);
                expect(later.heldRunIds).toEqual([runId]);
            } finally {
                await letGo(held, watched);
            }
        });

        // A pass used to forget every held run it did not look at, and with more than a
        // thousand held it does not get to all of them in one pass. The run in this test
        // is looked at by the first pass and the third and found held both times, two
        // minutes apart; the second pass ran out of pages before it. A held run is now
        // forgotten only once its walk has gone all the way round without meeting it.
        it("is named when two passes two minutes apart find it held, though the pass in between ran out of pages before it", async () => {
            const stuck = await job();
            const runIds = await manyQueued(stuck, 1100);
            ctx.clock.advance(25 * HOUR);
            const state = newReconcileState();

            const held = await holdRows(JOBS, [stuck]);
            let watched: Watched<ReconcileResult> | undefined;
            try {
                const passes: ReconcileResult[] = [];
                for (let pass = 0; pass < 3; pass++) {
                    watched = await watchPass(worker, state);
                    passes.push(await cameBack(watched));
                    ctx.clock.advance(worker.config.heldRowReportMs);
                }
                // The first pass looked at the first thousand; the second at the
                // last hundred and the first eight hundred; the third at the last
                // three hundred and the first six hundred.
                expect(passes.map(pass => pass.busy)).toEqual([1000, 900, 900]);
                expect(passes[2]!.heldRunIds).toContain(runIds[899]);
            } finally {
                await letGo(held, watched);
            }
        });
    });

    describe("two workers at the same moment", () => {
        it("do not report each other as holding rows while they end the many runs of one job, a minute apart", async () => {
            // The situation that raised the alarm: two hundred runs of one job
            // past their expiry, and two workers ending them pass after pass.
            // Each finds the job's row taken now and then, by the other, and
            // found the same run so two passes running, a minute apart.
            const jobId = await job();
            await manyQueued(jobId, 200);
            ctx.clock.advance(25 * HOUR);
            const other = await ctx.otherWorker();
            const states = [newReconcileState(), newReconcileState()];
            const workers = [worker, other.deps];
            const rounds: ReconcileResult[][] = [];
            try {
                await Promise.all(workers.map(deps => deps.db.execute(sql`SELECT 1`)));
                while (rounds.length < 15) {
                    rounds.push(
                        await Promise.all(workers.map((deps, n) => reconcileRuns(deps, states[n])))
                    );
                    if ((await tally(jobId)).queued === undefined) break;
                    ctx.clock.advance(MINUTE + SECOND);
                }
            } finally {
                await other.close();
            }
            expect(await tally(jobId)).toEqual({ "failed/never_started": 200 });
            const passes = rounds.flat();
            expect(passes.flatMap(pass => pass.heldRunIds)).toEqual([]);
            expect(passes.flatMap(pass => pass.errors)).toEqual([]);
        });

        it("end every overdue run once between them and send every stalled run again once, in a few rounds, and neither reports an error", async () => {
            // Three jobs with sixty runs each queued for more than a day, two with fifty
            // each whose worker died, and two with forty each that nothing picked up.
            const toEnd: number[] = [];
            for (let n = 0; n < 3; n++) toEnd.push(...(await manyQueued(await job(), 60)));
            for (let n = 0; n < 2; n++) toEnd.push(...(await manyClaimed(await job(), 50)));
            ctx.clock.advance(25 * HOUR - 11 * MINUTE);
            const toSendAgain: number[] = [];
            for (let n = 0; n < 2; n++) {
                toSendAgain.push(...(await manyQueued(await job(), 40)));
            }
            await sendWhatIsDue();
            ctx.clock.advance(11 * MINUTE);

            // Two worker processes, as far as Postgres can tell, each with its own
            // place in the walks and its own log.
            const other = await ctx.otherWorker();
            const logs = [recordingLogger(), recordingLogger()];
            const workers = [
                { ...worker, logger: logs[0]!.logger },
                { ...other.deps, logger: logs[1]!.logger },
            ];
            const states = [newReconcileState(), newReconcileState()];
            const rounds: ReconcileResult[][] = [];
            try {
                // Both have a session open, so neither pass starts behind the other.
                await Promise.all(workers.map(deps => deps.db.execute(sql`SELECT 1`)));
                while (rounds.length < 20) {
                    rounds.push(
                        await Promise.all(workers.map((deps, n) => reconcileRuns(deps, states[n])))
                    );
                    if ((await stillActive(toEnd)) === 0) break;
                }
            } finally {
                await other.close();
            }
            const passes = rounds.flat();

            // They did work at once, not one after the other: in the first round each
            // ended some of the runs and neither ended them all. Getting in each other's
            // way costs rounds, and nothing else; it is not counted as a row being held.
            const endedBy = (pass: ReconcileResult) => pass.expired + pass.timedOut;
            expect(rounds[0]!.every(pass => endedBy(pass) > 0)).toBe(true);
            expect(rounds[0]!.every(pass => endedBy(pass) < toEnd.length)).toBe(true);
            expect(passes.flatMap(pass => pass.errors)).toEqual([]);
            expect(await stillActive(toEnd)).toBe(0);
            expect(rounds.length).toBeLessThan(20);

            // Every run was ended by one of the two, once; and what the two say they
            // ended is what was ended.
            const ended = logs.flatMap(log => log.ended());
            expect([...ended].sort((a, b) => a - b)).toEqual(toEnd);
            expect(passes.reduce((sum, pass) => sum + pass.expired + pass.timedOut, 0)).toBe(
                toEnd.length
            );

            // Every stalled run got one new dispatch from one of the two.
            const sentAgain = logs.flatMap(log => log.sentAgain());
            expect([...sentAgain].sort((a, b) => a - b)).toEqual(toSendAgain);
            expect(passes.reduce((sum, pass) => sum + pass.redispatched, 0)).toBe(
                toSendAgain.length
            );
            for (const runId of [toSendAgain[0]!, toSendAgain[toSendAgain.length - 1]!]) {
                expect(await dispatchStates(runId)).toEqual([
                    [0, "sent"],
                    [1, "pending"],
                ]);
            }
            expect(await stillActive(toSendAgain)).toBe(toSendAgain.length);
        });
    });
});
