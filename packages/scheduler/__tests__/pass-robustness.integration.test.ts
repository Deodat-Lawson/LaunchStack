/**
 * What the pass over due jobs is not put off by, and whose clock the service
 * goes by.
 *
 * A pass has to get to every due job whatever it meets on the way: rows
 * another session holds (a job's, or its workspace's), a workspace deleted
 * under it, another workspace's backlog, a clock that was put back. And every
 * decision about time is made on the database's clock, so a host whose own
 * clock is wrong changes nothing.
 *
 * A pass is also fair and says what it could not do. A round over the due
 * jobs takes one slot from each, however the budget splits the round into
 * passes. When the database refuses job after job the pass stops and says
 * why, and holds it against no job. A row that stays held is named after a
 * while. And what the database really throws, through the real driver, is
 * sorted the way the pass relies on: the database's fault, or the row's.
 *
 * The tests on a clock they set are in 2003, long before any other suite's
 * jobs are due, because they count what a pass looks at. The tests on the
 * database's clock run at the real time, where anything left in the database
 * is due as well, so they assert only on rows of their own.
 */
import { createDb, type Db } from "@launchstack/store/client";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { builtinWorkflows } from "../src/builtin";
import type { SchedulerConfigOverrides } from "../src/config";
import { silentLogger, type LoggerPort } from "../src/ports";
import type { SchedulerJob } from "../src/records";
import { schedulerJobs } from "../src/schema";
import { createScheduler, type Scheduler } from "../src/service";
import { recordingPublisher } from "../src/testing";
import { isDatabaseWideFault, isLockTimeout } from "../src/text";
import { runSchedulerTick, type TickCursor, type TickResult } from "../src/tick";
import { createWorkflowRegistry } from "../src/workflow";

import {
    COMPANY_PREFIX,
    TEST_DATABASE_URL,
    createCompany,
    dispatchesOfRun,
    iso,
    openTestContext,
    runsOfJob,
    type RunRowView,
    type TestContext,
} from "./helpers";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SUITE = "pass-robustness";

const JOBS = "pdr_ai_v2_scheduler_jobs";
const RUNS = "pdr_ai_v2_scheduler_runs";
/**
 * A schema of this suite's own. A pool that looks there first for its tables
 * finds whatever the suite put there under a table's name, in place of the
 * real one: a schema that is not the one the code expects.
 */
const OUT_OF_STEP = "pass_robustness_out_of_step";

/** Another session with a transaction open, and the row locks it took. */
interface Holder {
    /** End the transaction, which lets go of what it held. Safe to call twice. */
    release(): Promise<void>;
    /** Is its transaction still open (so its locks still held), as Postgres reports it? */
    stillHolds(): Promise<boolean>;
}

/** A line a scheduler logged as a warning or an error. */
interface Said {
    level: "warn" | "error";
    fields: Record<string, unknown>;
    message: string;
}

describe.skipIf(!TEST_DATABASE_URL)(
    "scheduler passes: what they step over, and whose clock they go by (integration)",
    () => {
        let ctx: TestContext;
        /** A second workspace, whose jobs must not wait for the first one's troubles. */
        let bystander: bigint;
        /** A pool of its own, for the sessions that hold rows, delete workspaces and watch for waits. */
        let outside: Db;

        const leftovers = `${COMPANY_PREFIX}${SUITE}-%`;

        beforeAll(async () => {
            ctx = await openTestContext(SUITE, { now: "2003-01-01T12:00:00.000Z" });
            await ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE name LIKE ${leftovers}`;
            bystander = await createCompany(ctx.handle, `${SUITE}-bystander`);
            outside = createDb({ url: TEST_DATABASE_URL!, maxConnections: 4 });
            // An earlier run of this suite that was killed may have left its schema behind.
            await dropOutOfStepSchema();
        });
        afterEach(async () => {
            // Nothing of one test is due in the next. This matters most for the
            // tests on the database's clock, to which every slot of 2003 is long past.
            await ctx.handle.client`
                DELETE FROM pdr_ai_v2_scheduler_jobs
                WHERE company_id IN (${ctx.companyId.toString()}, ${bystander.toString()})`;
        });
        afterAll(async () => {
            await outside?.close();
            if (!ctx) return;
            await dropOutOfStepSchema();
            await ctx.handle.client`DELETE FROM pdr_ai_v2_company WHERE name LIKE ${leftovers}`;
            await ctx.close();
        });

        const registry = () => createWorkflowRegistry([...builtinWorkflows]);

        /** A scheduler on the clock this suite sets (`ctx.clock`, in 2003). */
        function onSetClock(config: SchedulerConfigOverrides = {}, logger?: LoggerPort) {
            const publisher = recordingPublisher();
            const scheduler = createScheduler({
                db: ctx.handle.db,
                clock: ctx.clock,
                registry: registry(),
                publisher,
                logger,
                config,
            });
            return { scheduler, publisher };
        }

        /** A scheduler as a deployment builds it: given no clock, so on the database's. */
        function onDatabaseClock(config: SchedulerConfigOverrides = {}, logger?: LoggerPort) {
            const publisher = recordingPublisher();
            const scheduler = createScheduler({
                db: ctx.handle.db,
                registry: registry(),
                publisher,
                logger,
                config,
            });
            return { scheduler, publisher };
        }

        const oneTime = (
            scheduler: Scheduler,
            companyId: bigint,
            name: string,
            at: Date,
            policy: { missedRunPolicy?: "run_late" | "catch_up_once" | "skip"; grace?: number } = {}
        ) =>
            scheduler.jobs.create({
                companyId,
                subapp: "scheduler",
                workflow: "smoke",
                name,
                schedule: { kind: "once", at },
                missedRunPolicy: policy.missedRunPolicy,
                misfireGraceSeconds: policy.grace,
                input: { children: 0 },
            });

        const statusAndTrigger = (runs: RunRowView[]) => runs.map(run => [run.status, run.trigger]);
        const sorted = (ids: number[]) => [...ids].sort((one, other) => one - other);

        /** Passes one after another, as the worker's loop makes them while there is more to do. */
        async function passesUntilQuiet(scheduler: Scheduler): Promise<void> {
            for (let pass = 0; pass < 25; pass++) {
                if (!(await scheduler.tick({ drain: false })).more) return;
            }
            throw new Error(
                "25 passes and still more to do: something else in this database is due at the real time"
            );
        }

        /**
         * A scheduler on the set clock that is listened to: what it logs as a
         * warning or an error, and each count of held jobs it sends.
         */
        function listenedTo(config: SchedulerConfigOverrides = {}, db: Db["db"] = ctx.handle.db) {
            const said: Said[] = [];
            const heldCounts: number[] = [];
            const keep =
                (level: Said["level"]): LoggerPort["warn"] =>
                (fields, message) =>
                    void said.push({
                        level,
                        fields: typeof fields === "string" ? {} : fields,
                        message: message ?? (typeof fields === "string" ? fields : ""),
                    });
            const scheduler = createScheduler({
                db,
                clock: ctx.clock,
                registry: registry(),
                publisher: recordingPublisher(),
                logger: { ...silentLogger, warn: keep("warn"), error: keep("error") },
                config,
                onEvent: event => {
                    if (event.type === "jobs.held") heldCounts.push(event.count);
                },
            });
            return {
                scheduler,
                heldCounts,
                warnings: () => said.filter(line => line.level === "warn"),
                errors: () => said.filter(line => line.level === "error"),
            };
        }

        /**
         * One-time jobs of this suite's workspace, due a second after one
         * another from `first`: a pass meets them in the order of `names`.
         */
        async function dueOneAfterAnother(
            scheduler: Scheduler,
            names: string[],
            first: string
        ): Promise<SchedulerJob[]> {
            const jobs: SchedulerJob[] = [];
            for (const [index, name] of names.entries()) {
                const at = new Date(Date.parse(first) + index * 1000);
                jobs.push(await oneTime(scheduler, ctx.companyId, name, at));
            }
            return jobs;
        }

        /** This suite's runs in the order they were created, each as "<job's name> <its slot, hh:mm:ss>". */
        async function runsInOrderCreated(): Promise<string[]> {
            // Runs are numbered in the order they were created.
            const rows = await ctx.handle.client`
                SELECT j.name, r.scheduled_instant
                FROM pdr_ai_v2_scheduler_runs r
                JOIN pdr_ai_v2_scheduler_jobs j ON j.id = r.job_id
                WHERE r.company_id IN (${ctx.companyId.toString()}, ${bystander.toString()})
                ORDER BY r.id`;
            return rows.map(row => {
                const slot = new Date(row.scheduled_instant as string).toISOString();
                return `${String(row.name)} ${slot.slice(11, 19)}`;
            });
        }

        /** Passes one after another until one ends its round over the due jobs: it returns no cursor. */
        async function aRoundOf(nextPass: () => Promise<TickResult>): Promise<TickResult[]> {
            const passes: TickResult[] = [];
            for (let pass = 0; pass < 12; pass++) {
                const result = await nextPass();
                passes.push(result);
                if (result.cursor === null) return passes;
            }
            throw new Error("twelve passes and the round over the due jobs has not ended");
        }

        /** Whatever `work` throws, as it was thrown. */
        async function thrownBy(work: () => Promise<unknown>): Promise<unknown> {
            try {
                await work();
            } catch (error) {
                return error;
            }
            throw new Error("nothing was thrown");
        }

        // ─── The schema ──────────────────────────────────────────────────────

        /** Schema changes in one transaction, without the notices a cascade would print. */
        async function ddl(...statements: string[]): Promise<void> {
            await ctx.handle.client.begin(async tx => {
                await tx.unsafe("SET LOCAL client_min_messages = warning");
                for (const statement of statements) await tx.unsafe(statement);
            });
        }

        /** Remove this suite's schema. When it is not there, which is the usual case, nothing is changed. */
        async function dropOutOfStepSchema(): Promise<void> {
            const [found] = await ctx.handle.client`
                SELECT count(*)::int AS schemas FROM pg_namespace WHERE nspname = ${OUT_OF_STEP}`;
            if (Number(found!.schemas) > 0) await ddl(`DROP SCHEMA ${OUT_OF_STEP} CASCADE`);
        }

        /** A pool whose sessions look for their tables in this suite's schema before the real one. */
        function poolLookingInTheSuitesSchemaFirst(maxConnections: number): Db {
            const url = new URL(TEST_DATABASE_URL!);
            url.searchParams.set("search_path", `${OUT_OF_STEP},public`);
            return createDb({ url: url.toString(), maxConnections });
        }

        // ─── The host's clock ────────────────────────────────────────────────

        /**
         * Run `body` on a host whose wall clock is `aheadMs` ahead of the true
         * time: `Date.now()` and `new Date()` alike, and still ticking. Timers
         * and the monotonic clock are untouched, as they are on such a host.
         */
        async function withHostClockAhead<T>(aheadMs: number, body: () => Promise<T>): Promise<T> {
            vi.useFakeTimers({
                toFake: ["Date"],
                now: Date.now() + aheadMs,
                shouldAdvanceTime: true,
            });
            try {
                return await body();
            } finally {
                vi.useRealTimers();
            }
        }

        /** The database's own clock, in epoch milliseconds. */
        async function databaseClock(): Promise<number> {
            const [row] = await ctx.handle
                .client`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`;
            return Number(row!.ms);
        }

        /**
         * `seconds` is how long ago, by the database's own clock, something was
         * stamped. Stamped just now on the database's clock it is close to
         * zero; stamped by a host hours ahead it would be hours below zero.
         */
        function expectStampedJustNow(seconds: unknown): void {
            expect(Number(seconds)).toBeGreaterThan(-2);
            expect(Number(seconds)).toBeLessThan(60);
        }

        /** Seconds until a dispatch is due, by the database's own clock. Zero or less: due. */
        async function secondsUntilDue(dispatchId: number): Promise<number> {
            const [row] = await ctx.handle.client`
                SELECT extract(epoch FROM next_attempt_at - clock_timestamp())::float8 AS seconds
                FROM pdr_ai_v2_scheduler_dispatches WHERE id = ${dispatchId}`;
            return Number(row!.seconds);
        }

        // ─── Other sessions ──────────────────────────────────────────────────

        /**
         * Open a transaction in another session, take row locks in it, and keep
         * them: what an operator's unfinished statement or a stuck process leaves.
         */
        async function hold(
            take: (session: Awaited<ReturnType<Db["client"]["reserve"]>>) => Promise<unknown>
        ): Promise<Holder> {
            const session = await outside.client.reserve();
            let open = false;
            const release = async () => {
                if (!open) return;
                open = false;
                await session`ROLLBACK`;
            };
            try {
                await session`BEGIN`;
                open = true;
                await take(session);
                const [backend] = await session`SELECT pg_backend_pid() AS pid`;
                const pid = Number(backend!.pid);
                return {
                    async release() {
                        if (!open) return;
                        await release();
                        session.release();
                    },
                    async stillHolds() {
                        const [row] = await outside.client`
                            SELECT state FROM pg_stat_activity WHERE pid = ${pid}`;
                        return row?.state === "idle in transaction";
                    },
                };
            } catch (error) {
                await release().catch(() => undefined);
                session.release();
                throw error;
            }
        }

        /** Sessions of this database that are waiting for a lock right now, as Postgres reports them. */
        async function sessionsWaitingForALock(): Promise<{ pid: number; query: string }[]> {
            const rows = await outside.client`
                SELECT pid, left(query, 160) AS query
                FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            return rows.map(row => ({ pid: Number(row.pid), query: String(row.query) }));
        }

        /**
         * Await a pass made while `holder` holds rows. A pass steps over what is
         * held; it must never queue behind it. So the moment Postgres shows a
         * session of this database waiting for a lock, the holder is made to
         * let go (the pass could not end otherwise) and the test fails with
         * what was waiting. A pass that steps over is back in milliseconds.
         */
        async function withoutWaiting<T>(pass: Promise<T>, holder: Holder): Promise<T> {
            let settled = false;
            const outcome = pass.finally(() => {
                settled = true;
            });
            outcome.catch(() => undefined);
            for (let look = 0; !settled; look++) {
                const waiting = await sessionsWaitingForALock();
                if (waiting.length > 0 || look >= 80) {
                    await holder.release();
                    await outcome.catch(() => undefined);
                    throw new Error(
                        waiting.length > 0
                            ? `the pass waited for a lock another session held: ${JSON.stringify(waiting)}`
                            : "the pass did not come back while another session held its rows"
                    );
                }
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            return outcome;
        }

        /** Deadlocks Postgres has broken in this database since its statistics began. */
        async function deadlocksCounted(): Promise<number> {
            const [row] = await outside.client`
                SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()`;
            return Number(row!.deadlocks);
        }

        /** Make every dispatch insert of this suite's own workspace fail, as a broken write path would. */
        async function withFailingWrites<T>(body: () => Promise<T>): Promise<T> {
            const trigger = `scheduler_test_pass_robustness_fail_${ctx.companyId}`;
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

        describe("on the database's clock, when the host's own clock is wrong", () => {
            it("takes no slot before its time on a host whose clock is eight hours ahead, and stamps its rows with the database's time", async () => {
                const warnings: { fields: unknown; message: unknown }[] = [];
                await withHostClockAhead(8 * HOUR, async () => {
                    const { scheduler } = onDatabaseClock(
                        {},
                        {
                            ...silentLogger,
                            warn: (fields, message) => void warnings.push({ fields, message }),
                        }
                    );
                    const database = await databaseClock();
                    // The host is hours ahead of the database, whichever way it is asked.
                    expect(Date.now() - database).toBeGreaterThan(7 * HOUR);
                    expect(new Date().getTime() - database).toBeGreaterThan(7 * HOUR);

                    // One slot that came round a second ago by the database's
                    // clock, and one an hour off. By the host's clock both are
                    // hours past.
                    const due = await oneTime(
                        scheduler,
                        ctx.companyId,
                        "due",
                        new Date(database - 1000)
                    );
                    const ahead = await oneTime(
                        scheduler,
                        ctx.companyId,
                        "an hour ahead",
                        new Date(database + HOUR)
                    );
                    await passesUntilQuiet(scheduler);

                    // The slot that is due was taken, as on time. The other was left alone.
                    expect(statusAndTrigger(await runsOfJob(ctx, due.id))).toEqual([
                        ["queued", "schedule"],
                    ]);
                    expect(await runsOfJob(ctx, ahead.id)).toEqual([]);
                    const waiting = await scheduler.jobs.get(ctx.companyId, ahead.id);
                    expect(waiting).toMatchObject({ status: "active" });
                    expect(iso(waiting!.nextRunAt)).toBe(iso(new Date(database + HOUR)));

                    // What the service says the time is, is the database's time.
                    const now = await scheduler.now();
                    expect(Math.abs(now.getTime() - (await databaseClock()))).toBeLessThan(5000);

                    // And that is the time on what it wrote.
                    const [written] = await ctx.handle.client`
                        SELECT extract(epoch FROM clock_timestamp() - j.created_at)::float8 AS job_created,
                               extract(epoch FROM clock_timestamp() - j.updated_at)::float8 AS job_updated,
                               extract(epoch FROM clock_timestamp() - r.created_at)::float8 AS run_created,
                               extract(epoch FROM clock_timestamp() - d.created_at)::float8 AS dispatch_created,
                               extract(epoch FROM clock_timestamp() - d.next_attempt_at)::float8 AS dispatch_due
                        FROM pdr_ai_v2_scheduler_jobs j
                        JOIN pdr_ai_v2_scheduler_runs r ON r.job_id = j.id
                        JOIN pdr_ai_v2_scheduler_dispatches d ON d.run_id = r.id
                        WHERE j.id = ${due.id}`;
                    expect(Object.keys(written!)).toHaveLength(5);
                    for (const seconds of Object.values(written!)) expectStampedJustNow(seconds);
                });

                // It said so, once: this host is about eight hours ahead.
                expect(warnings).toHaveLength(1);
                expect(warnings[0]!.message).toBe(
                    "this host's clock differs from the database's; the scheduler goes by the database's"
                );
                const { hostAheadMs } = warnings[0]!.fields as { hostAheadMs: number };
                expect(hostAheadMs).toBeGreaterThan(7 * HOUR);
                expect(hostAheadMs).toBeLessThan(9 * HOUR);
            });

            it("a worker that starts with its clock eight hours ahead leaves runs under way alone, and the run it claims gets its deadline by the database's clock", async () => {
                // A worker whose clock is right has two runs out: one its
                // function has claimed (thirty minutes to its deadline), one
                // sent to Inngest a moment ago and not picked up yet.
                const healthy = onDatabaseClock();
                const database = await databaseClock();
                const job = await oneTime(
                    healthy.scheduler,
                    ctx.companyId,
                    "under way",
                    new Date(database + DAY)
                );
                // (`at` names a manual run's slot; each run here is given its own.)
                const underWay = await healthy.scheduler.jobs.runNow(ctx.companyId, job.id, {
                    at: new Date(database - 30_000),
                    deliver: false,
                });
                expect(
                    await healthy.scheduler.executor.claim({
                        runId: underWay.run.id,
                        claimToken: "claim-test-a",
                    })
                ).toMatchObject({ state: "claimed" });
                const sent = await healthy.scheduler.jobs.runNow(ctx.companyId, job.id, {
                    at: new Date(database - 20_000),
                });
                expect(healthy.publisher.published.map(message => message.runId)).toEqual([
                    sent.run.id,
                ]);

                await withHostClockAhead(8 * HOUR, async () => {
                    // A second worker starts, and does what a worker does.
                    const { scheduler } = onDatabaseClock();
                    await passesUntilQuiet(scheduler);
                    const reconciled = await scheduler.reconcile({ drain: false });

                    // The claimed run is not timed out: its deadline is half an hour off.
                    expect(await scheduler.runs.get(ctx.companyId, underWay.run.id)).toMatchObject({
                        status: "running",
                        errorCode: null,
                        finishedAt: null,
                    });
                    expect(reconciled.errors).toEqual([]);
                    // The run that was just sent is not sent again: ten minutes have not passed.
                    expect(await scheduler.runs.get(ctx.companyId, sent.run.id)).toMatchObject({
                        status: "queued",
                    });
                    expect(
                        (await dispatchesOfRun(ctx, sent.run.id)).map(dispatch => [
                            dispatch.generation,
                            dispatch.status,
                        ])
                    ).toEqual([[0, "sent"]]);

                    // A run claimed through this worker starts now, and its
                    // thirty minutes end thirty minutes from now, by the
                    // database's clock.
                    const here = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                        deliver: false,
                    });
                    expect(
                        await scheduler.executor.claim({
                            runId: here.run.id,
                            claimToken: "claim-test-b",
                        })
                    ).toMatchObject({ state: "claimed" });
                    const [claimed] = await ctx.handle.client`
                        SELECT extract(epoch FROM clock_timestamp() - started_at)::float8 AS started,
                               extract(epoch FROM deadline_at - clock_timestamp())::float8 AS left,
                               run_timeout_seconds
                        FROM pdr_ai_v2_scheduler_runs WHERE id = ${here.run.id}`;
                    expectStampedJustNow(claimed!.started);
                    expect(Number(claimed!.run_timeout_seconds)).toBe(1800);
                    expect(Number(claimed!.left)).toBeGreaterThan(1800 - 60);
                    expect(Number(claimed!.left)).toBeLessThan(1800 + 2);

                    // And a reconciler pass leaves that one alone as well.
                    await scheduler.reconcile({ drain: false });
                    expect(await scheduler.runs.get(ctx.companyId, here.run.id)).toMatchObject({
                        status: "running",
                    });
                });
            });

            it("what an operator's machine writes is due by the database's clock, however fast its own: a run queued by hand and a send brought forward both go out on the worker's next pass", async () => {
                // The worker's clock is right. Its first try at sending a run
                // failed, and the send is due again in a minute.
                const worker = onDatabaseClock({ dispatchBackoffBaseMs: MINUTE });
                const database = await databaseClock();
                const job = await oneTime(
                    worker.scheduler,
                    ctx.companyId,
                    "run by hand",
                    new Date(database + DAY)
                );
                worker.publisher.failing = "inngest is not answering";
                const failed = await worker.scheduler.jobs.runNow(ctx.companyId, job.id, {
                    at: new Date(database - 30_000),
                });
                worker.publisher.failing = null;
                const [backedOff] = await dispatchesOfRun(ctx, failed.run.id);
                expect(backedOff).toMatchObject({ status: "pending", attempts: 1 });
                expect(await secondsUntilDue(backedOff!.id)).toBeGreaterThan(30);

                // The operator's machine is five minutes fast. Its scheduler is
                // built as the CLI builds it (apps/web/scripts/scheduler.ts): no
                // clock, and a publisher that refuses.
                const byHand = await withHostClockAhead(5 * MINUTE, async () => {
                    const cli = createScheduler({
                        db: ctx.handle.db,
                        registry: registry(),
                        publisher: {
                            publish: () =>
                                Promise.reject(
                                    new Error("the operator CLI does not deliver to Inngest")
                                ),
                        },
                    });
                    // `dispatches retry`: the send is due now, not five minutes on.
                    expect(await cli.admin.retryDispatchNow(backedOff!.id)).toBe(true);
                    expect(await secondsUntilDue(backedOff!.id)).toBeLessThan(1);

                    // `jobs run-now`: the run is for now, and its dispatch is due now.
                    const queued = await cli.jobs.runNow(ctx.companyId, job.id, { deliver: false });
                    const [dispatch] = await dispatchesOfRun(ctx, queued.run.id);
                    expect(dispatch).toMatchObject({ status: "pending", attempts: 0 });
                    expect(await secondsUntilDue(dispatch!.id)).toBeLessThan(1);
                    const [stamped] = await ctx.handle.client`
                        SELECT extract(epoch FROM clock_timestamp() - scheduled_instant)::float8 AS slot,
                               extract(epoch FROM clock_timestamp() - created_at)::float8 AS created
                        FROM pdr_ai_v2_scheduler_runs WHERE id = ${queued.run.id}`;
                    expectStampedJustNow(stamped!.slot);
                    expectStampedJustNow(stamped!.created);
                    return queued.run.id;
                });

                // The worker's sending pass delivers both, without waiting for
                // the operator's five minutes.
                const delivered = () => worker.publisher.published.map(message => message.runId);
                for (let pass = 0; pass < 40; pass++) {
                    await worker.scheduler.drain();
                    if ([failed.run.id, byHand].every(runId => delivered().includes(runId))) break;
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
                expect(delivered()).toEqual(expect.arrayContaining([failed.run.id, byHand]));
            });
        });

        describe("rows a pass cannot have", () => {
            it("steps over a whole page of job rows another session holds, takes the job behind them in the same pass, and takes the held ones as soon as they are let go", async () => {
                ctx.clock.set("2003-02-01T12:00:00.000Z");
                // A page is three jobs, and the three oldest due jobs are held.
                const { scheduler } = onSetClock({ tickBatchSize: 3 });
                const held: SchedulerJob[] = [];
                for (const name of ["a", "b", "c"]) {
                    held.push(
                        await oneTime(
                            scheduler,
                            ctx.companyId,
                            `held ${name}`,
                            new Date("2003-02-01T12:00:01.000Z")
                        )
                    );
                }
                const behind = await oneTime(
                    scheduler,
                    bystander,
                    "behind them",
                    new Date("2003-02-01T12:00:02.000Z")
                );
                ctx.clock.set("2003-02-01T12:00:05.000Z");

                const holder = await hold(
                    session => session`
                        SELECT id FROM pdr_ai_v2_scheduler_jobs
                        WHERE company_id = ${ctx.companyId.toString()} FOR UPDATE`
                );
                try {
                    const pass = await withoutWaiting(scheduler.tick({ drain: false }), holder);
                    // All four were looked at; the three held ones were stepped
                    // over and the one behind them was taken.
                    expect(pass).toMatchObject({
                        due: 4,
                        advanced: 1,
                        runsCreated: 1,
                        failedJobIds: [],
                    });
                    expect(sorted(pass.deferredJobIds)).toEqual(sorted(held.map(job => job.id)));
                    expect(statusAndTrigger(await runsOfJob(ctx, behind.id))).toEqual([
                        ["queued", "schedule"],
                    ]);
                    for (const job of held) expect(await runsOfJob(ctx, job.id)).toEqual([]);
                    // The other session was not disturbed: it still has its rows.
                    expect(await holder.stillHolds()).toBe(true);
                } finally {
                    await holder.release();
                }

                // Let go: the very next pass takes all three. A row that was
                // held earns the job no wait of its own.
                const next = await scheduler.tick({ drain: false });
                expect(next).toMatchObject({
                    due: 3,
                    advanced: 3,
                    runsCreated: 3,
                    deferredJobIds: [],
                });
                for (const job of held) {
                    expect(statusAndTrigger(await runsOfJob(ctx, job.id))).toEqual([
                        ["queued", "schedule"],
                    ]);
                }
            });

            it("steps over a job whose workspace's row another session holds, without waiting for it, and takes the job once the row is let go", async () => {
                ctx.clock.set("2003-02-10T12:00:00.000Z");
                const { scheduler } = onSetClock();
                const held = await oneTime(
                    scheduler,
                    ctx.companyId,
                    "its workspace is held",
                    new Date("2003-02-10T12:00:01.000Z")
                );
                const behind = await oneTime(
                    scheduler,
                    bystander,
                    "another workspace's",
                    new Date("2003-02-10T12:00:02.000Z")
                );
                ctx.clock.set("2003-02-10T12:00:05.000Z");

                const holder = await hold(
                    session => session`
                        SELECT id FROM pdr_ai_v2_company
                        WHERE id = ${ctx.companyId.toString()} FOR UPDATE`
                );
                try {
                    const pass = await withoutWaiting(scheduler.tick({ drain: false }), holder);
                    expect(pass).toMatchObject({
                        due: 2,
                        advanced: 1,
                        runsCreated: 1,
                        failedJobIds: [],
                        deferredJobIds: [held.id],
                    });
                    // Nothing of the held workspace was written, and the other
                    // workspace's job did not wait for it.
                    expect(await runsOfJob(ctx, held.id)).toEqual([]);
                    expect(statusAndTrigger(await runsOfJob(ctx, behind.id))).toEqual([
                        ["queued", "schedule"],
                    ]);
                    expect(await holder.stillHolds()).toBe(true);
                } finally {
                    await holder.release();
                }

                const next = await scheduler.tick({ drain: false });
                expect(next).toMatchObject({ due: 1, runsCreated: 1, deferredJobIds: [] });
                expect(statusAndTrigger(await runsOfJob(ctx, held.id))).toEqual([
                    ["queued", "schedule"],
                ]);
            });

            it("is not put off by an ordinary update of the workspace's row that is still under way", async () => {
                ctx.clock.set("2003-02-20T12:00:00.000Z");
                const { scheduler } = onSetClock();
                const job = await oneTime(
                    scheduler,
                    ctx.companyId,
                    "its workspace is being edited",
                    new Date("2003-02-20T12:00:01.000Z")
                );
                ctx.clock.set("2003-02-20T12:00:05.000Z");

                // A change to the workspace that touches no key, not yet
                // committed: the lock every settings save takes.
                const holder = await hold(
                    session => session`
                        UPDATE pdr_ai_v2_company SET "numberOfEmployees" = '2'
                        WHERE id = ${ctx.companyId.toString()}`
                );
                try {
                    const pass = await withoutWaiting(scheduler.tick({ drain: false }), holder);
                    expect(pass).toMatchObject({ due: 1, runsCreated: 1, deferredJobIds: [] });
                    expect(await holder.stillHolds()).toBe(true);
                } finally {
                    await holder.release();
                }
                expect(await runsOfJob(ctx, job.id)).toHaveLength(1);
            });

            it("a workspace deleted while a pass is taking its due slots makes neither the delete nor the pass the victim of a deadlock", async () => {
                const TRIALS = 8;
                const JOBS = 20;
                const doomedOnes = `${COMPANY_PREFIX}${SUITE}-doomed-%`;
                const deadlocksBefore = await deadlocksCounted();
                const outcomes: {
                    deleteError: string | null;
                    workspaceGone: boolean;
                    jobsFailed: number;
                    errorsLogged: string[];
                }[] = [];
                try {
                    for (let trial = 0; trial < TRIALS; trial++) {
                        const doomed = await createCompany(ctx.handle, `${SUITE}-doomed-${trial}`);
                        const slot = Date.parse("2003-03-01T12:00:00.000Z") + trial * HOUR;
                        ctx.clock.set(new Date(slot - MINUTE));

                        // The delete is sent the moment the pass has taken a few
                        // of the workspace's slots (a different number each
                        // trial), so that it lands among the transactions that
                        // take the rest.
                        const sendAfter = 1 + ((trial * 5) % (JOBS - 2));
                        const errorsLogged: string[] = [];
                        let taken = 0;
                        let deletion: Promise<string | null> | undefined;
                        const logger: LoggerPort = {
                            ...silentLogger,
                            info: (_fields, message) => {
                                if (message !== "scheduler created a run") return;
                                taken += 1;
                                if (taken !== sendAfter) return;
                                deletion = outside.client`
                                    DELETE FROM pdr_ai_v2_company WHERE id = ${doomed.toString()}
                                `.then(
                                    () => null,
                                    (error: unknown) =>
                                        error instanceof Error ? error.message : String(error)
                                );
                            },
                            error: (fields, message) =>
                                void errorsLogged.push(`${message}: ${JSON.stringify(fields)}`),
                        };
                        const { scheduler } = onSetClock({}, logger);
                        for (let n = 0; n < JOBS; n++) {
                            await oneTime(scheduler, doomed, `doomed ${n}`, new Date(slot));
                        }
                        ctx.clock.set(new Date(slot + 1000));

                        const pass = await scheduler.tick({ drain: false });
                        expect(deletion).toBeDefined();
                        const deleteError = await deletion!;
                        const [left] = await ctx.handle.client`
                            SELECT count(*)::int AS workspaces FROM pdr_ai_v2_company
                            WHERE id = ${doomed.toString()}`;
                        outcomes.push({
                            deleteError,
                            workspaceGone: Number(left!.workspaces) === 0,
                            jobsFailed: pass.failedJobIds.length,
                            errorsLogged,
                        });
                    }
                } finally {
                    await ctx.handle
                        .client`DELETE FROM pdr_ai_v2_company WHERE name LIKE ${doomedOnes}`;
                }

                // Every delete went through, and no job's transaction failed:
                // neither side was told "deadlock detected".
                expect(outcomes).toEqual(
                    Array.from({ length: TRIALS }, () => ({
                        deleteError: null,
                        workspaceGone: true,
                        jobsFailed: 0,
                        errorsLogged: [],
                    }))
                );
                // Postgres counted none either. (A backend reports its count a
                // moment after the fact, so this alone would not be proof; the
                // two sides' own answers above are.)
                expect((await deadlocksCounted()) - deadlocksBefore).toBe(0);
            }, 30_000);
        });

        describe("another workspace's backlog", () => {
            /**
             * One workspace has twenty-five jobs (a full page of the walk) that
             * fire every minute and run every slot they missed; the worker was
             * down for four of their slots. Another workspace's job comes due
             * as the worker is back. One pass.
             */
            async function onePassOverABacklog(day: string) {
                const at = (time: string) => new Date(`${day}T${time}.000Z`);
                ctx.clock.set(at("12:00:00"));
                const { scheduler } = onSetClock();
                const backlog: SchedulerJob[] = [];
                for (let n = 0; n < 25; n++) {
                    backlog.push(
                        await scheduler.jobs.create({
                            companyId: ctx.companyId,
                            subapp: "scheduler",
                            workflow: "smoke",
                            name: `behind ${n}`,
                            schedule: { kind: "interval", everySeconds: 60 },
                            missedRunPolicy: "run_late",
                            input: { children: 0 },
                        })
                    );
                }
                ctx.clock.set(at("12:04:00"));
                const theirs = await oneTime(scheduler, bystander, "on time", at("12:04:30"));
                ctx.clock.set(at("12:04:30"));

                await scheduler.tick({ drain: false });
                const [run] = await runsOfJob(ctx, theirs.id);
                // Runs are numbered in the order they were created.
                const [counted] = await ctx.handle.client`
                    SELECT count(*) FILTER (WHERE id < ${run?.id ?? 0})::int AS before_theirs
                    FROM pdr_ai_v2_scheduler_runs WHERE company_id = ${ctx.companyId.toString()}`;
                return {
                    run,
                    backlogJobs: backlog.length,
                    backlogSlotsTakenFirst: Number(counted!.before_theirs),
                };
            }

            it("gets to another workspace's due slot in the same pass as a page-full of jobs that are behind", async () => {
                const { run } = await onePassOverABacklog("2003-04-01");
                expect(run).toMatchObject({ status: "queued", trigger: "schedule" });
            });

            // The walk is in slot order from where the last page ended, and a
            // job the pass has just moved on one slot is still due and now
            // lies ahead of that point. A round steps over such a job, so a
            // page-full of them gives up one slot each and the pass reaches
            // the slot that is only just due. It used to take their whole
            // backlog first: 100 slots of the first workspace, not 25.
            it("takes one slot from each job in a round, so another workspace's due slot does not wait for a whole backlog", async () => {
                const { run, backlogJobs, backlogSlotsTakenFirst } =
                    await onePassOverABacklog("2003-04-02");
                expect(run).toBeDefined();
                expect(backlogSlotsTakenFirst).toBeLessThanOrEqual(backlogJobs);
            });

            // What the old order cost. Waiting behind others is forgiven for
            // five minutes, which a round of twenty-five jobs never comes
            // near. A whole backlog can take longer, and the slot that waited
            // behind it was then "missed" after all, and skipped.
            it("runs a slot that came due behind twenty-five jobs' backlog, however long the whole backlog takes", async () => {
                // Every run a pass creates moves the clock on five seconds,
                // so the backlog's hundred slots are more than eight minutes
                // of work: what two hundred thousand are at 2.5 ms each.
                let atWork = false;
                const { scheduler } = onSetClock(
                    {},
                    {
                        ...silentLogger,
                        info: (_fields, message) => {
                            if (atWork && message === "scheduler created a run") {
                                ctx.clock.advance(5000);
                            }
                        },
                    }
                );
                // Twenty-five hourly jobs; the worker is down from noon for
                // four of their slots.
                ctx.clock.set("2003-04-20T12:00:00.000Z");
                for (let n = 0; n < 25; n++) {
                    await scheduler.jobs.create({
                        companyId: ctx.companyId,
                        subapp: "scheduler",
                        workflow: "smoke",
                        name: `behind ${n}`,
                        schedule: { kind: "interval", everySeconds: 3600 },
                        missedRunPolicy: "run_late",
                        input: { children: 0 },
                    });
                }
                ctx.clock.set("2003-04-20T16:00:00.000Z");
                // Another workspace's job: the default grace of a minute,
                // and a policy that skips what is found late.
                const theirs = await oneTime(
                    scheduler,
                    bystander,
                    "due as the worker is back",
                    new Date("2003-04-20T16:00:31.000Z"),
                    { missedRunPolicy: "skip" }
                );

                // The worker is back at 16:00:30, a second before that slot,
                // and its loop does not pause.
                ctx.clock.set("2003-04-20T16:00:30.000Z");
                atWork = true;
                for (let pass = 0; pass < 8; pass++) {
                    if ((await runsOfJob(ctx, theirs.id)).length > 0) break;
                    await scheduler.tick({ drain: false });
                }
                atWork = false;
                expect(statusAndTrigger(await runsOfJob(ctx, theirs.id))).toEqual([
                    ["queued", "schedule"],
                ]);
            });

            it("does not call a slot missed that came due while the loop was working through another workspace's backlog", async () => {
                // A pass deals with two jobs and takes a second. Grace of one
                // second, and a policy that skips what is found late.
                const { scheduler } = onSetClock({
                    tickBatchSize: 2,
                    tickPassMaxJobs: 2,
                    minMisfireGraceMs: 1000,
                });
                ctx.clock.set("2003-04-10T12:00:00.000Z");
                for (const name of ["a", "b"]) {
                    await scheduler.jobs.create({
                        companyId: ctx.companyId,
                        subapp: "scheduler",
                        workflow: "smoke",
                        name: `behind ${name}`,
                        schedule: { kind: "interval", everySeconds: 60 },
                        missedRunPolicy: "run_late",
                        input: { children: 0 },
                    });
                }
                ctx.clock.set("2003-04-10T12:05:29.000Z");
                const theirs = await oneTime(
                    scheduler,
                    bystander,
                    "due as the worker is back",
                    new Date("2003-04-10T12:05:30.500Z"),
                    { missedRunPolicy: "skip", grace: 0 }
                );

                // The worker is back at 12:05:30, with ten slots of the first
                // workspace to make up. The other workspace's slot comes round
                // half a second later, and the loop does not pause.
                ctx.clock.set("2003-04-10T12:05:30.000Z");
                for (let pass = 0; pass < 12; pass++) {
                    if ((await runsOfJob(ctx, theirs.id)).length > 0) break;
                    await scheduler.tick({ drain: false });
                    ctx.clock.advance(1000);
                }
                // It was waiting its turn, not missed: it runs.
                expect(statusAndTrigger(await runsOfJob(ctx, theirs.id))).toEqual([
                    ["queued", "schedule"],
                ]);
            });
        });

        describe("a clock that was put back", () => {
            it("a clock put back an hour does not keep a job that is backing off out for the hour", async () => {
                ctx.clock.set("2003-05-01T12:00:00.000Z");
                const { scheduler } = onSetClock();
                // Due under either clock, and run however late it is found.
                const job = await oneTime(
                    scheduler,
                    ctx.companyId,
                    "failed once",
                    new Date("2003-05-01T10:00:00.000Z"),
                    { missedRunPolicy: "run_late" }
                );
                await withFailingWrites(async () => {
                    const failed = await scheduler.tick({ drain: false });
                    expect(failed.failedJobIds).toEqual([job.id]);
                });
                // The fault is gone. A second later the job is still sitting
                // out its five seconds.
                ctx.clock.advance(1000);
                expect(await scheduler.tick({ drain: false })).toMatchObject({
                    due: 1,
                    advanced: 0,
                    failedJobIds: [],
                });

                // The clock is put right: it had been an hour fast. The wait
                // that was to end at 12:00:05 does not become an hour long.
                ctx.clock.set("2003-05-01T11:00:10.000Z");
                expect(await scheduler.tick({ drain: false })).toMatchObject({
                    due: 1,
                    advanced: 1,
                    runsCreated: 1,
                    failedJobIds: [],
                });
                expect(await runsOfJob(ctx, job.id)).toHaveLength(1);
            });
        });

        describe("a round the budget splits over several passes", () => {
            // A round is one walk over the due jobs, and it takes one slot
            // from each. A job that is several slots behind is due again the
            // moment it is moved on and lies further on in the walk, so the
            // round has to remember it; and when the budget ends a pass in
            // mid-round, what the round remembers has to reach the next pass,
            // or that pass takes second slots in front of a first one.

            /** A page is two jobs and a pass may try two: a round over more due jobs than that takes several passes. */
            const TWO_A_PASS = { tickBatchSize: 2, tickPassMaxJobs: 2 };

            /**
             * One workspace has `count` jobs that fire every minute and run
             * every slot they missed; the worker was down for four of their
             * slots, 12:01 to 12:04, and is back at 12:04:30.
             */
            async function aBacklog(day: string, count: number) {
                const at = (time: string) => new Date(`${day}T${time}.000Z`);
                ctx.clock.set(at("12:00:00"));
                const { scheduler } = onSetClock();
                const backlog: SchedulerJob[] = [];
                for (let n = 0; n < count; n++) {
                    backlog.push(
                        await scheduler.jobs.create({
                            companyId: ctx.companyId,
                            subapp: "scheduler",
                            workflow: "smoke",
                            name: `behind ${n}`,
                            schedule: { kind: "interval", everySeconds: 60 },
                            missedRunPolicy: "run_late",
                            input: { children: 0 },
                        })
                    );
                }
                ctx.clock.set(at("12:04:30"));
                return { backlog, at, scheduler };
            }

            /** As `aBacklog`, with another workspace's one-time job that comes due as the worker is back. */
            async function aBacklogAndASlotJustDue(day: string, count: number) {
                const made = await aBacklog(day, count);
                const theirs = await oneTime(
                    made.scheduler,
                    bystander,
                    "theirs",
                    made.at("12:04:30")
                );
                return { ...made, theirs };
            }

            /** The slots of the minutes named, one of each backlog job per minute, as `runsInOrderCreated` gives them. */
            const aSlotEach = (count: number, minutes: number[]) =>
                minutes.flatMap(minute =>
                    Array.from({ length: count }, (_, n) => `behind ${n} 12:0${minute}:00`)
                );

            /** The passes of a round can be made two ways, and what the round has taken must survive both. */
            const waysToMakeThePasses: [string, () => () => Promise<TickResult>][] = [
                [
                    "the service keeping the round's place from one pass to the next",
                    () => {
                        const { scheduler } = onSetClock(TWO_A_PASS);
                        return () => scheduler.tick({ drain: false });
                    },
                ],
                [
                    "each pass handed the cursor the one before returned",
                    () => {
                        let after: TickCursor | null = null;
                        return async () => {
                            const pass = await runSchedulerTick(ctx.deps, {
                                batchSize: 2,
                                maxJobs: 2,
                                after,
                            });
                            after = pass.cursor;
                            return pass;
                        };
                    },
                ],
            ];

            it.each(waysToMakeThePasses)(
                "takes every due job's first slot, another workspace's among them, before any job's second (%s)",
                async (_how, passes) => {
                    const { backlog, theirs } = await aBacklogAndASlotJustDue("2003-06-01", 5);
                    const ids = backlog.map(job => job.id);
                    const nextPass = passes();

                    // The first round is three passes: two jobs, two jobs,
                    // then the fifth and the other workspace's. Six due jobs,
                    // each counted once.
                    const first = await aRoundOf(nextPass);
                    expect(first.map(pass => [pass.due, pass.runsCreated])).toEqual([
                        [2, 2],
                        [2, 2],
                        [2, 2],
                    ]);
                    // A pass that stops at its budget says where, and what the
                    // round has taken a slot from so far.
                    expect(
                        first.map(
                            pass =>
                                pass.cursor && {
                                    lastLookedAt: pass.cursor.jobId,
                                    taken: sorted([...(pass.cursor.taken ?? [])]),
                                }
                        )
                    ).toEqual([
                        { lastLookedAt: ids[1], taken: ids.slice(0, 2) },
                        { lastLookedAt: ids[3], taken: ids.slice(0, 4) },
                        null,
                    ]);
                    // So the third pass, which met the first four jobs again
                    // with their 12:02 slots due, stepped over them and got
                    // to the slot that had only just come due.
                    expect(await runsInOrderCreated()).toEqual([
                        ...aSlotEach(5, [1]),
                        "theirs 12:04:30",
                    ]);
                    expect(statusAndTrigger(await runsOfJob(ctx, theirs.id))).toEqual([
                        ["queued", "schedule"],
                    ]);

                    // The rounds that follow take the second, third and
                    // fourth slots, a round each: five due jobs a round.
                    const later = [
                        await aRoundOf(nextPass),
                        await aRoundOf(nextPass),
                        await aRoundOf(nextPass),
                    ];
                    for (const round of later) {
                        expect(round.map(pass => [pass.due, pass.runsCreated])).toEqual([
                            [2, 2],
                            [2, 2],
                            [1, 1],
                        ]);
                    }
                    expect(await runsInOrderCreated()).toEqual([
                        ...aSlotEach(5, [1]),
                        "theirs 12:04:30",
                        ...aSlotEach(5, [2, 3, 4]),
                    ]);
                    // Every pass but the last asked to be followed at once;
                    // the last took the last due slot and says the loop may rest.
                    const all = [first, ...later].flat();
                    expect(all.map(pass => pass.more)).toEqual([
                        ...Array.from({ length: 11 }, () => true),
                        false,
                    ]);
                    expect(all.at(-1)).toMatchObject({ cursor: null });
                }
            );

            it("a pass steps over a job its cursor names as taken, though the job is due, and does not count it", async () => {
                const { backlog } = await aBacklogAndASlotJustDue("2003-06-02", 3);
                // A place before every due job, and word that the round has
                // had the second job's slot.
                const after: TickCursor = {
                    nextRunAt: "2003-01-01 00:00:00+00",
                    jobId: 0,
                    taken: new Set([backlog[1]!.id]),
                };
                const pass = await runSchedulerTick(ctx.deps, { after });
                expect(pass).toMatchObject({
                    due: 3,
                    advanced: 3,
                    runsCreated: 3,
                    deferredJobIds: [],
                    failedJobIds: [],
                    cursor: null,
                });
                expect(await runsInOrderCreated()).toEqual([
                    "behind 0 12:01:00",
                    "behind 2 12:01:00",
                    "theirs 12:04:30",
                ]);

                // It is stepped over for the round, not for good: the next
                // round, which starts with no cursor, takes its slot.
                expect(await runSchedulerTick(ctx.deps)).toMatchObject({ due: 3, runsCreated: 3 });
                expect(await runsInOrderCreated()).toEqual([
                    "behind 0 12:01:00",
                    "behind 2 12:01:00",
                    "theirs 12:04:30",
                    "behind 1 12:01:00",
                    "behind 0 12:02:00",
                    "behind 2 12:02:00",
                ]);
            });

            it("does not remember a job that is not due again after its slot: when its next slot comes round while the round is under way, that is taken too", async () => {
                const at = (time: string) => new Date(`2003-06-03T${time}Z`);
                ctx.clock.set(at("12:03:00.000"));
                // A page is one job and a pass may try one.
                const { scheduler } = onSetClock({ tickBatchSize: 1, tickPassMaxJobs: 1 });
                const everyMinute = await scheduler.jobs.create({
                    companyId: ctx.companyId,
                    subapp: "scheduler",
                    workflow: "smoke",
                    name: "every minute",
                    schedule: { kind: "interval", everySeconds: 60 },
                    missedRunPolicy: "run_late",
                    input: { children: 0 },
                });
                await oneTime(scheduler, bystander, "theirs a", at("12:04:10.000"));
                await oneTime(scheduler, bystander, "theirs b", at("12:04:20.000"));

                // Half a second before 12:05 the first pass takes the job's
                // 12:04 slot. Its next slot is not due, so the round has
                // nothing to remember it by.
                ctx.clock.set(at("12:04:59.500"));
                const first = await scheduler.tick({ drain: false });
                expect(first).toMatchObject({ due: 1, runsCreated: 1, more: true });
                expect(first.cursor).toMatchObject({ jobId: everyMinute.id });
                expect(first.cursor?.taken).toEqual(new Set());

                // A second later 12:05 has come round and the round is still
                // under way. It gets to that slot in its turn, after the two
                // that were due before it.
                ctx.clock.advance(1000);
                await aRoundOf(() => scheduler.tick({ drain: false }));
                expect(await runsInOrderCreated()).toEqual([
                    "every minute 12:04:00",
                    "theirs a 12:04:10",
                    "theirs b 12:04:20",
                    "every minute 12:05:00",
                ]);
            });

            it("a job that comes due behind the walk's place while a round is under way is taken by the next round", async () => {
                const { backlog, at } = await aBacklogAndASlotJustDue("2003-06-04", 5);
                const { scheduler } = onSetClock(TWO_A_PASS);
                const first = await scheduler.tick({ drain: false });
                expect(first.cursor).toMatchObject({ jobId: backlog[1]!.id });

                // The walk has passed 12:01:00 for the first two jobs when a
                // one-time job turns up whose instant, 12:00:30, is behind
                // that place.
                const late = await oneTime(
                    scheduler,
                    bystander,
                    "behind the walk",
                    at("12:00:30"),
                    { missedRunPolicy: "run_late" }
                );
                // The rest of the round does not go back for it...
                const rest = await aRoundOf(() => scheduler.tick({ drain: false }));
                expect(rest.map(pass => pass.due)).toEqual([2, 2]);
                expect(await runsOfJob(ctx, late.id)).toEqual([]);
                // ...and the next round, which starts from the top, takes it first.
                await scheduler.tick({ drain: false });
                expect(await runsInOrderCreated()).toEqual([
                    ...aSlotEach(5, [1]),
                    "theirs 12:04:30",
                    "behind the walk 12:00:30",
                    "behind 0 12:02:00",
                ]);
            });

            /**
             * Four jobs four slots behind, and nothing else due. The budget
             * ends the second pass exactly where the jobs that have not yet
             * given a slot run out, so the third pass meets only jobs the
             * round has taken from. Returns the round's passes and how many
             * jobs are due when it is over.
             */
            async function aRoundWhoseLastPassOnlyStepsOver(day: string) {
                await aBacklog(day, 4);
                const { scheduler } = onSetClock(TWO_A_PASS);
                const passes = await aRoundOf(() => scheduler.tick({ drain: false }));
                return { passes, stillDue: (await scheduler.backlog()).dueJobs };
            }

            it("the pass that ends a round may meet nothing but jobs the round has taken from: it takes nothing from them and counts none", async () => {
                const { passes, stillDue } = await aRoundWhoseLastPassOnlyStepsOver("2003-06-05");
                expect(passes.map(pass => [pass.due, pass.runsCreated])).toEqual([
                    [2, 2],
                    [2, 2],
                    [0, 0],
                ]);
                expect(await runsInOrderCreated()).toEqual(aSlotEach(4, [1]));
                // All four are due again, with their 12:02 slots.
                expect(stillDue).toBe(4);
            });

            // That pass used to return `more: false`: `more` looked only at the
            // jobs the pass itself moved on, and this pass moved none on. The
            // worker's loop then waited out its interval (5 seconds by default,
            // up to a minute) before every round, and with a minute between
            // passes a backlog of every-minute jobs never caught up.
            it("the pass that ends a round asks to be followed at once while jobs it stepped over are still due", async () => {
                const { passes } = await aRoundWhoseLastPassOnlyStepsOver("2003-06-06");
                expect(passes.at(-1)!.more).toBe(true);
            });
        });

        describe("a database that refuses job after job", () => {
            // When the database is read-only, or its schema is not the one
            // this build expects, every due job fails the same way. A pass
            // still tries every job it comes to: what it meets may be one
            // workspace's alone, and a pass that stopped for it would keep
            // every other workspace's jobs waiting. What it does not do is
            // log every failure (three one by one, then one line for the
            // rest), come straight back to the jobs the database refused, or
            // hold the refusal against them.

            const FAILED = "scheduler tick failed for a job; it stays due";
            const MORE = "scheduler tick failed for more jobs; they stay due";
            const READ_ONLY =
                "The database refused a statement: cannot execute INSERT in a read-only transaction";
            const NOT_PERMITTED =
                'The database refused a statement: new row violates row-level security policy for table "pdr_ai_v2_scheduler_runs"';

            /**
             * For as long as `body` takes, the database refuses the runs of
             * the jobs named: `asReadOnly` the way a database that has gone
             * read-only refuses a write (SQLSTATE 25006, a fault of the
             * database's), `asTheirOwn` with an error that is no such thing, and
             * `asNotPermitted` the way a row-level policy refuses one workspace's
             * rows (SQLSTATE 42501, which a missing grant raises too: taken for
             * the database's).
             */
            async function whileRunsAreRefused<T>(
                refused: {
                    asReadOnly?: SchedulerJob[];
                    asTheirOwn?: SchedulerJob[];
                    asNotPermitted?: SchedulerJob[];
                },
                body: () => Promise<T>
            ): Promise<T> {
                const trigger = `scheduler_test_pass_robustness_refuse_${ctx.companyId}`;
                const ids = (jobs: SchedulerJob[] = []) =>
                    `ARRAY[${jobs.map(job => job.id).join(", ")}]::bigint[]`;
                await ctx.handle.client.unsafe(`
                    CREATE OR REPLACE FUNCTION ${trigger}() RETURNS trigger AS $$
                    BEGIN
                        IF NEW.job_id = ANY (${ids(refused.asReadOnly)}) THEN
                            RAISE EXCEPTION 'cannot execute INSERT in a read-only transaction'
                                USING ERRCODE = '25006';
                        END IF;
                        IF NEW.job_id = ANY (${ids(refused.asTheirOwn)}) THEN
                            RAISE EXCEPTION 'forced failure: this job''s runs are refused';
                        END IF;
                        IF NEW.job_id = ANY (${ids(refused.asNotPermitted)}) THEN
                            RAISE EXCEPTION 'new row violates row-level security policy for table "pdr_ai_v2_scheduler_runs"'
                                USING ERRCODE = '42501';
                        END IF;
                        RETURN NEW;
                    END $$ LANGUAGE plpgsql;
                    CREATE TRIGGER ${trigger} BEFORE INSERT ON ${RUNS}
                        FOR EACH ROW EXECUTE FUNCTION ${trigger}();
                `);
                try {
                    return await body();
                } finally {
                    await ctx.handle.client.unsafe(`
                        DROP TRIGGER IF EXISTS ${trigger} ON ${RUNS};
                        DROP FUNCTION IF EXISTS ${trigger}();
                    `);
                }
            }

            const idsOf = (jobs: SchedulerJob[]) => jobs.map(job => job.id);

            it("tries every job the database refuses, logs three and one line for the rest, says why, and holds nothing against them", async () => {
                ctx.clock.set("2003-07-01T12:00:00.000Z");
                // A page is two jobs, so the walk goes on over several pages.
                const { scheduler, errors } = listenedTo({ tickBatchSize: 2 });
                const jobs = await dueOneAfterAnother(
                    scheduler,
                    ["a", "b", "c", "d", "e", "f"],
                    "2003-07-01T12:00:01.000Z"
                );
                ctx.clock.set("2003-07-01T12:00:10.000Z");

                await whileRunsAreRefused({ asReadOnly: jobs }, async () => {
                    expect(await scheduler.tick({ drain: false })).toMatchObject({
                        due: 6,
                        advanced: 0,
                        runsCreated: 0,
                        failedJobIds: idsOf(jobs),
                        databaseFaultJobIds: idsOf(jobs),
                        // Every job it tried was refused for that reason.
                        databaseFault: READ_ONLY,
                        more: false,
                        cursor: null,
                    });
                    expect(errors().map(line => line.message)).toEqual([
                        FAILED,
                        FAILED,
                        FAILED,
                        MORE,
                    ]);
                    expect(errors().map(line => line.fields)).toEqual([
                        ...idsOf(jobs.slice(0, 3)).map(jobId => ({ jobId, error: READ_ONLY })),
                        { jobs: 3, jobIds: idsOf(jobs.slice(3)), error: READ_ONLY },
                    ]);

                    // A second later the next pass leaves them alone: a pass
                    // that comes straight back does not try them again.
                    ctx.clock.advance(1000);
                    expect(await scheduler.tick({ drain: false })).toMatchObject({
                        due: 6,
                        failedJobIds: [],
                        databaseFault: null,
                    });
                    // After the shortest wait they are tried again, and the
                    // wait after a second refusal is no longer: the fault is
                    // not theirs, so nothing is counted against them.
                    ctx.clock.advance(4000);
                    expect(await scheduler.tick({ drain: false })).toMatchObject({
                        failedJobIds: idsOf(jobs),
                        databaseFault: READ_ONLY,
                    });
                });
                for (const job of jobs) expect(await runsOfJob(ctx, job.id)).toEqual([]);

                // The database takes writes again. The first pass after the
                // shortest wait takes all six, and none of them counts as late.
                ctx.clock.advance(5000);
                expect(await scheduler.tick({ drain: false })).toMatchObject({
                    due: 6,
                    advanced: 6,
                    runsCreated: 6,
                    failedJobIds: [],
                    databaseFault: null,
                });
                for (const job of jobs) {
                    expect(statusAndTrigger(await runsOfJob(ctx, job.id))).toEqual([
                        ["queued", "schedule"],
                    ]);
                }
            });

            it("is not kept from another workspace's job by one workspace's jobs that the database refuses, however many", async () => {
                ctx.clock.set("2003-07-05T12:00:00.000Z");
                const { scheduler, errors } = listenedTo({ tickBatchSize: 3 });
                // Five of this workspace's jobs whose runs a row-level policy
                // refuses, then another workspace's, a second after them.
                const refused = await dueOneAfterAnother(
                    scheduler,
                    ["p1", "p2", "p3", "p4", "p5"],
                    "2003-07-05T12:00:01.000Z"
                );
                const theirs = await oneTime(
                    scheduler,
                    bystander,
                    "another workspace's",
                    new Date("2003-07-05T12:00:07.000Z")
                );
                ctx.clock.set("2003-07-05T12:00:10.000Z");

                await whileRunsAreRefused({ asNotPermitted: refused }, async () => {
                    expect(await scheduler.tick({ drain: false })).toMatchObject({
                        due: 6,
                        advanced: 1,
                        runsCreated: 1,
                        failedJobIds: idsOf(refused),
                        databaseFaultJobIds: idsOf(refused),
                        // Not every job it tried: the other workspace's went through.
                        databaseFault: null,
                    });
                    // The other workspace's job ran, on time, in the same pass.
                    expect(statusAndTrigger(await runsOfJob(ctx, theirs.id))).toEqual([
                        ["queued", "schedule"],
                    ]);
                    // Five seconds on, the refused jobs are tried again, and
                    // nothing else waits for them.
                    ctx.clock.advance(5000);
                    expect(await scheduler.tick({ drain: false })).toMatchObject({
                        failedJobIds: idsOf(refused),
                    });
                });
                expect(errors().map(line => line.message)).toEqual([
                    FAILED,
                    FAILED,
                    FAILED,
                    MORE,
                    FAILED,
                    FAILED,
                    FAILED,
                    MORE,
                ]);
                expect(errors()[0]!.fields).toEqual({
                    jobId: refused[0]!.id,
                    error: NOT_PERMITTED,
                });
            });

            it("a job that failed for a reason of its own is left alone as before, and the rest of the pass goes on", async () => {
                ctx.clock.set("2003-07-08T12:00:00.000Z");
                const { scheduler } = listenedTo();
                const [own, fine] = await dueOneAfterAnother(
                    scheduler,
                    ["its own", "fine"],
                    "2003-07-08T12:00:01.000Z"
                );
                ctx.clock.set("2003-07-08T12:00:10.000Z");
                await whileRunsAreRefused({ asTheirOwn: [own!] }, async () => {
                    expect(await scheduler.tick({ drain: false })).toMatchObject({
                        due: 2,
                        runsCreated: 1,
                        failedJobIds: [own!.id],
                        databaseFaultJobIds: [],
                        databaseFault: null,
                    });
                });
                expect(await runsOfJob(ctx, fine!.id)).toHaveLength(1);
                // The fault is gone, but the job waits out its five seconds.
                ctx.clock.advance(1000);
                expect(await scheduler.tick({ drain: false })).toMatchObject({
                    due: 1,
                    runsCreated: 0,
                    failedJobIds: [],
                });
                ctx.clock.advance(4000);
                expect(await scheduler.tick({ drain: false })).toMatchObject({
                    due: 1,
                    runsCreated: 1,
                });
            });

            it("does not come straight back to jobs the database refused, though a job elsewhere has more slots due", async () => {
                ctx.clock.set("2003-07-15T12:00:00.000Z");
                const { scheduler } = listenedTo();
                // Another workspace's job, every minute and three slots
                // behind: the oldest due slot, so the pass meets it first.
                const behind = await scheduler.jobs.create({
                    companyId: bystander,
                    subapp: "scheduler",
                    workflow: "smoke",
                    name: "three slots behind",
                    schedule: { kind: "interval", everySeconds: 60 },
                    missedRunPolicy: "run_late",
                    input: { children: 0 },
                });
                const refused = await dueOneAfterAnother(
                    scheduler,
                    ["a", "b", "c"],
                    "2003-07-15T12:02:01.000Z"
                );
                ctx.clock.set("2003-07-15T12:03:30.000Z");

                const passes: TickResult[] = [];
                await whileRunsAreRefused({ asReadOnly: refused }, async () => {
                    // The loop comes straight back while the job behind has
                    // slots due. Those passes take its slots and leave the
                    // three refused jobs alone: a fault must not become a spin.
                    for (let pass = 0; pass < 5; pass++) {
                        const result = await scheduler.tick({ drain: false });
                        passes.push(result);
                        if (!result.more) break;
                    }
                });
                expect(passes.map(pass => [pass.runsCreated, pass.failedJobIds.length])).toEqual([
                    [1, 3],
                    [1, 0],
                    [1, 0],
                ]);
                expect(passes.at(-1)!.more).toBe(false);
                expect(await runsOfJob(ctx, behind.id)).toHaveLength(3);
                // The fault is gone. The pass after the usual wait takes the three.
                ctx.clock.advance(5000);
                expect(await scheduler.tick({ drain: false })).toMatchObject({
                    runsCreated: 3,
                    failedJobIds: [],
                });
            });

            it("a schema that is not the one this build expects is the database's fault as well: every job is tried, and all are taken on time when the deploy is done", async () => {
                ctx.clock.set("2003-07-20T12:00:00.000Z");
                // This worker's sessions look for their tables in a schema
                // of the suite's own before the real one. Nothing is there
                // yet, so they find the real tables.
                await ddl(`CREATE SCHEMA ${OUT_OF_STEP}`);
                const workersPool = poolLookingInTheSuitesSchemaFirst(2);
                try {
                    const { scheduler, errors } = listenedTo({ tickBatchSize: 2 }, workersPool.db);
                    const jobs = await dueOneAfterAnother(
                        scheduler,
                        ["a", "b", "c", "d", "e"],
                        "2003-07-20T12:00:01.000Z"
                    );
                    ctx.clock.set("2003-07-20T12:00:10.000Z");

                    // A deploy is under way: the runs table this worker
                    // writes to no longer has the columns its build names.
                    await ddl(`CREATE TABLE ${OUT_OF_STEP}.${RUNS} (gone boolean)`);
                    const refused = await scheduler.tick({ drain: false });
                    expect(refused).toMatchObject({
                        due: 5,
                        runsCreated: 0,
                        failedJobIds: idsOf(jobs),
                        databaseFaultJobIds: idsOf(jobs),
                        more: false,
                        cursor: null,
                    });
                    expect(refused.databaseFault).toMatch(
                        /^The database refused a statement: column "\w+" of relation "pdr_ai_v2_scheduler_runs" does not exist$/
                    );
                    expect(errors().map(line => line.message)).toEqual([
                        FAILED,
                        FAILED,
                        FAILED,
                        MORE,
                    ]);

                    // The deploy is done: schema and build agree again. The
                    // first pass after the shortest wait takes all five, none
                    // of them late.
                    await ddl(`DROP TABLE ${OUT_OF_STEP}.${RUNS}`);
                    ctx.clock.advance(5000);
                    expect(await scheduler.tick({ drain: false })).toMatchObject({
                        due: 5,
                        runsCreated: 5,
                        failedJobIds: [],
                        databaseFault: null,
                    });
                    for (const job of jobs) {
                        expect(statusAndTrigger(await runsOfJob(ctx, job.id))).toEqual([
                            ["queued", "schedule"],
                        ]);
                    }
                } finally {
                    await workersPool.close();
                    await dropOutOfStepSchema();
                }
            });
        });

        describe("a row that stays held", () => {
            // A held row is stepped over, which is right and used to be all:
            // a job whose row something sat on for an hour left no trace
            // anywhere. Two workers meeting on a row for a moment must not
            // raise an alarm, so what is reported is the same slot of the
            // same job, found held pass after pass for the time set.

            const CANNOT_TAKE =
                "scheduler cannot take a due job: another session has held its row, or its workspace's, for some time; it will be taken when the row is let go";
            /** Twenty seconds here; a minute as deployed. */
            const AFTER_TWENTY_SECONDS = { heldRowReportMs: 20_000 };

            const holdJobRow = (job: SchedulerJob) =>
                hold(
                    session =>
                        session`SELECT id FROM pdr_ai_v2_scheduler_jobs WHERE id = ${job.id} FOR UPDATE`
                );

            /** A job's due slot as a pass reads it: the text the warning carries. */
            async function slotAsRead(job: SchedulerJob): Promise<string> {
                const [row] = await ctx.handle.db
                    .select({ slot: sql<string>`${schedulerJobs.nextRunAt}::text` })
                    .from(schedulerJobs)
                    .where(eq(schedulerJobs.id, job.id));
                return row!.slot;
            }

            /** The clock is set to each time in turn and a pass made, while `holder` holds its rows. */
            function passesWhileHeld(scheduler: Scheduler, holder: Holder) {
                return (time: string) => {
                    ctx.clock.set(time);
                    return withoutWaiting(scheduler.tick({ drain: false }), holder);
                };
            }

            it("names a job once its row has been held for the time set and not sooner, warns once and again after ten minutes, and takes the job when the row is let go", async () => {
                ctx.clock.set("2003-08-01T12:00:00.000Z");
                const { scheduler, warnings, heldCounts } = listenedTo(AFTER_TWENTY_SECONDS);
                const held = await oneTime(
                    scheduler,
                    ctx.companyId,
                    "its row is held",
                    new Date("2003-08-01T12:00:01.000Z"),
                    { missedRunPolicy: "run_late" }
                );
                const free = await oneTime(
                    scheduler,
                    bystander,
                    "nobody holds it",
                    new Date("2003-08-01T12:00:02.000Z")
                );
                const slot = await slotAsRead(held);

                const holder = await holdJobRow(held);
                try {
                    const passAt = passesWhileHeld(scheduler, holder);
                    // Found held for the first time at 12:00:05.
                    expect(await passAt("2003-08-01T12:00:05.000Z")).toMatchObject({
                        deferredJobIds: [held.id],
                        heldJobIds: [],
                        runsCreated: 1,
                    });
                    expect(await runsOfJob(ctx, free.id)).toHaveLength(1);
                    // Nineteen seconds of it is not yet a row something is sitting on.
                    expect(await passAt("2003-08-01T12:00:24.000Z")).toMatchObject({
                        deferredJobIds: [held.id],
                        heldJobIds: [],
                    });
                    expect(warnings()).toEqual([]);
                    expect(heldCounts).toEqual([]);

                    // Twenty is: the job is named, logged and counted.
                    expect(await passAt("2003-08-01T12:00:25.000Z")).toMatchObject({
                        deferredJobIds: [held.id],
                        heldJobIds: [held.id],
                    });
                    expect(warnings()).toEqual([
                        {
                            level: "warn",
                            fields: { jobId: held.id, slot, heldForMs: 20_000 },
                            message: CANNOT_TAKE,
                        },
                    ]);
                    expect(heldCounts).toEqual([1]);

                    // It stays held. Every pass names it; the log and the
                    // count say nothing new...
                    expect(await passAt("2003-08-01T12:00:30.000Z")).toMatchObject({
                        heldJobIds: [held.id],
                    });
                    expect(await passAt("2003-08-01T12:10:24.000Z")).toMatchObject({
                        heldJobIds: [held.id],
                    });
                    expect(warnings()).toHaveLength(1);
                    // ...until ten minutes after the warning, when it is given again.
                    expect(await passAt("2003-08-01T12:10:25.000Z")).toMatchObject({
                        heldJobIds: [held.id],
                    });
                    expect(warnings().map(line => line.fields)).toEqual([
                        { jobId: held.id, slot, heldForMs: 20_000 },
                        { jobId: held.id, slot, heldForMs: 620_000 },
                    ]);
                    expect(heldCounts).toEqual([1]);
                    // Nothing was done to the session that holds the row.
                    expect(await holder.stillHolds()).toBe(true);
                } finally {
                    await holder.release();
                }

                // Let go: the next pass takes the job, and the count goes back to none.
                expect(await scheduler.tick({ drain: false })).toMatchObject({
                    due: 1,
                    runsCreated: 1,
                    deferredJobIds: [],
                    heldJobIds: [],
                });
                expect(await runsOfJob(ctx, held.id)).toHaveLength(1);
                expect(heldCounts).toEqual([1, 0]);
                // And that is the end of it.
                ctx.clock.advance(MINUTE);
                expect(await scheduler.tick({ drain: false })).toMatchObject({ heldJobIds: [] });
                expect(heldCounts).toEqual([1, 0]);
                expect(warnings()).toHaveLength(2);
            });

            it("names a job whose workspace's row is the one that is held, in the same way, and no other workspace's", async () => {
                ctx.clock.set("2003-08-05T12:00:00.000Z");
                const { scheduler, warnings, heldCounts } = listenedTo(AFTER_TWENTY_SECONDS);
                const held = await oneTime(
                    scheduler,
                    ctx.companyId,
                    "its workspace is held",
                    new Date("2003-08-05T12:00:01.000Z"),
                    { missedRunPolicy: "run_late" }
                );
                const slot = await slotAsRead(held);

                const holder = await hold(
                    session => session`
                        SELECT id FROM pdr_ai_v2_company
                        WHERE id = ${ctx.companyId.toString()} FOR UPDATE`
                );
                try {
                    const passAt = passesWhileHeld(scheduler, holder);
                    expect(await passAt("2003-08-05T12:00:05.000Z")).toMatchObject({
                        deferredJobIds: [held.id],
                        heldJobIds: [],
                    });
                    expect(await passAt("2003-08-05T12:00:24.000Z")).toMatchObject({
                        heldJobIds: [],
                    });
                    expect(warnings()).toEqual([]);

                    // Another workspace's job comes due meanwhile. It is
                    // taken, and nothing is said of it.
                    const theirs = await oneTime(
                        scheduler,
                        bystander,
                        "another workspace's",
                        new Date("2003-08-05T12:00:25.000Z")
                    );
                    expect(await passAt("2003-08-05T12:00:25.000Z")).toMatchObject({
                        due: 2,
                        runsCreated: 1,
                        deferredJobIds: [held.id],
                        heldJobIds: [held.id],
                    });
                    expect(await runsOfJob(ctx, theirs.id)).toHaveLength(1);
                    expect(warnings()).toEqual([
                        {
                            level: "warn",
                            fields: { jobId: held.id, slot, heldForMs: 20_000 },
                            message: CANNOT_TAKE,
                        },
                    ]);
                    expect(heldCounts).toEqual([1]);
                } finally {
                    await holder.release();
                }

                expect(await scheduler.tick({ drain: false })).toMatchObject({
                    runsCreated: 1,
                    heldJobIds: [],
                });
                expect(await runsOfJob(ctx, held.id)).toHaveLength(1);
                expect(heldCounts).toEqual([1, 0]);
            });

            it("says nothing of a job that was held for a moment and then taken by another worker", async () => {
                ctx.clock.set("2003-08-10T12:00:00.000Z");
                const mine = listenedTo(AFTER_TWENTY_SECONDS);
                const { scheduler: theOther } = onSetClock();
                const job = await oneTime(
                    mine.scheduler,
                    ctx.companyId,
                    "taken elsewhere",
                    new Date("2003-08-10T12:00:01.000Z")
                );
                ctx.clock.set("2003-08-10T12:00:05.000Z");
                const holder = await holdJobRow(job);
                try {
                    expect(
                        await withoutWaiting(mine.scheduler.tick({ drain: false }), holder)
                    ).toMatchObject({ deferredJobIds: [job.id], heldJobIds: [] });
                } finally {
                    await holder.release();
                }
                // The other worker gets to the job first.
                expect(await theOther.tick({ drain: false })).toMatchObject({ runsCreated: 1 });

                // Twenty seconds after this worker found the row held, and
                // long after: the job is not due any more, and not held.
                for (const seconds of [20, 40, 700]) {
                    ctx.clock.set(
                        new Date(Date.parse("2003-08-10T12:00:05.000Z") + seconds * 1000)
                    );
                    expect(await mine.scheduler.tick({ drain: false })).toMatchObject({
                        due: 0,
                        deferredJobIds: [],
                        heldJobIds: [],
                    });
                }
                expect(mine.warnings()).toEqual([]);
                expect(mine.heldCounts).toEqual([]);
            });

            it("says nothing of a job it finds held on a different slot each time: two workers getting in each other's way", async () => {
                ctx.clock.set("2003-08-15T12:00:00.000Z");
                const mine = listenedTo(AFTER_TWENTY_SECONDS);
                const { scheduler: theOther } = onSetClock();
                // Every minute, and every missed slot is run: ten slots
                // behind, it stays due whoever takes one.
                const job = await mine.scheduler.jobs.create({
                    companyId: ctx.companyId,
                    subapp: "scheduler",
                    workflow: "smoke",
                    name: "wanted by two",
                    schedule: { kind: "interval", everySeconds: 60 },
                    missedRunPolicy: "run_late",
                    input: { children: 0 },
                });
                ctx.clock.set("2003-08-15T12:10:00.000Z");

                const slotsFoundHeld: string[] = [];
                for (let look = 0; look < 6; look++) {
                    // The other worker has the row at the moment this one looks...
                    const holder = await holdJobRow(job);
                    try {
                        const pass = await withoutWaiting(
                            mine.scheduler.tick({ drain: false }),
                            holder
                        );
                        expect(pass).toMatchObject({ deferredJobIds: [job.id], heldJobIds: [] });
                        slotsFoundHeld.push(...pass.deferredSlots);
                    } finally {
                        await holder.release();
                    }
                    // ...and has taken that slot before the next look, ten seconds on.
                    expect(await theOther.tick({ drain: false })).toMatchObject({ runsCreated: 1 });
                    ctx.clock.advance(10_000);
                }
                // Held at every look for fifty seconds, and never the same
                // slot twice: nothing is sitting on that row.
                expect(new Set(slotsFoundHeld).size).toBe(6);
                expect(mine.warnings()).toEqual([]);
                expect(mine.heldCounts).toEqual([]);
            });

            it("counts from nothing again when the clock is put back, not from sightings at a time that has not come", async () => {
                ctx.clock.set("2003-08-20T12:00:00.000Z");
                const { scheduler, warnings, heldCounts } = listenedTo(AFTER_TWENTY_SECONDS);
                // Due under every clock this test sets.
                const job = await oneTime(
                    scheduler,
                    ctx.companyId,
                    "held while the clock is put right",
                    new Date("2003-08-20T10:00:00.000Z"),
                    { missedRunPolicy: "run_late" }
                );
                const holder = await holdJobRow(job);
                try {
                    const passAt = passesWhileHeld(scheduler, holder);
                    expect(await passAt("2003-08-20T12:00:05.000Z")).toMatchObject({
                        deferredJobIds: [job.id],
                        heldJobIds: [],
                    });
                    expect(await passAt("2003-08-20T12:00:24.000Z")).toMatchObject({
                        heldJobIds: [],
                    });

                    // The clock had been an hour fast and is put right. What
                    // was seen at 12:00 says nothing now about how long the
                    // row has been held: the job is not named...
                    expect(await passAt("2003-08-20T11:00:25.000Z")).toMatchObject({
                        deferredJobIds: [job.id],
                        heldJobIds: [],
                    });
                    expect(await passAt("2003-08-20T11:00:44.000Z")).toMatchObject({
                        heldJobIds: [],
                    });
                    expect(warnings()).toEqual([]);
                    // ...until it has been found held for twenty seconds of
                    // the clock as it is now. Not for the hour it would take
                    // that clock to reach the old sightings.
                    expect(await passAt("2003-08-20T11:00:45.000Z")).toMatchObject({
                        heldJobIds: [job.id],
                    });
                    expect(warnings().map(line => line.fields.heldForMs)).toEqual([20_000]);
                    expect(heldCounts).toEqual([1]);

                    // Put back again, ten minutes this time, with the job
                    // already named: it is dropped and counted again from there.
                    expect(await passAt("2003-08-20T10:50:45.000Z")).toMatchObject({
                        deferredJobIds: [job.id],
                        heldJobIds: [],
                    });
                    expect(heldCounts).toEqual([1, 0]);
                    expect(await passAt("2003-08-20T10:51:05.000Z")).toMatchObject({
                        heldJobIds: [job.id],
                    });
                    expect(heldCounts).toEqual([1, 0, 1]);
                    expect(warnings().map(line => line.fields.heldForMs)).toEqual([20_000, 20_000]);
                } finally {
                    await holder.release();
                }
            });

            it("in a round the budget splits, the pass that meets the held job names it and so does every pass after it; the count is sent when the round has ended, and once", async () => {
                ctx.clock.set("2003-08-25T12:00:00.000Z");
                // A page is one job and a pass may try one.
                const { scheduler, warnings, heldCounts } = listenedTo({
                    ...AFTER_TWENTY_SECONDS,
                    tickBatchSize: 1,
                    tickPassMaxJobs: 1,
                });
                // Another workspace's job, every minute and far behind: each
                // round takes one slot from it before it comes to the held job.
                await scheduler.jobs.create({
                    companyId: bystander,
                    subapp: "scheduler",
                    workflow: "smoke",
                    name: "far behind",
                    schedule: { kind: "interval", everySeconds: 60 },
                    missedRunPolicy: "run_late",
                    input: { children: 0 },
                });
                const held = await oneTime(
                    scheduler,
                    ctx.companyId,
                    "held, further on in the walk",
                    new Date("2003-08-25T12:30:00.000Z"),
                    { missedRunPolicy: "run_late" }
                );

                const holder = await holdJobRow(held);
                try {
                    const roundAt = async (time: string) => {
                        ctx.clock.set(time);
                        const passes: Awaited<ReturnType<Scheduler["tick"]>>[] = [];
                        for (let pass = 0; pass < 6; pass++) {
                            const result = await withoutWaiting(
                                scheduler.tick({ drain: false }),
                                holder
                            );
                            passes.push(result);
                            if (result.cursor === null) return passes;
                        }
                        throw new Error("six passes and the round has not ended");
                    };
                    const whoMetIt = (passes: { deferredJobIds: number[] }[]) =>
                        passes.findIndex(pass => pass.deferredJobIds.includes(held.id));

                    // 13:00:00: the round is three passes, and the second
                    // is the one that finds the job held, for the first time.
                    const first = await roundAt("2003-08-25T13:00:00.000Z");
                    expect(first).toHaveLength(3);
                    expect(whoMetIt(first)).toBe(1);
                    expect(first.map(pass => pass.heldJobIds)).toEqual([[], [], []]);
                    expect(heldCounts).toEqual([]);

                    // Twenty seconds on, the same: now it has been held long enough.
                    const second = await roundAt("2003-08-25T13:00:20.000Z");
                    expect(whoMetIt(second)).toBe(1);
                    expect(second.slice(1).map(pass => pass.heldJobIds)).toEqual([
                        [held.id],
                        [held.id],
                    ]);
                    expect(warnings()).toHaveLength(1);
                    expect(heldCounts).toEqual([1]);

                    // The rounds that follow change nothing: the count is
                    // not sent again, and it does not drop to none while a
                    // round is on its way to the job.
                    const third = await roundAt("2003-08-25T13:00:21.000Z");
                    expect(third.at(-1)).toMatchObject({ heldJobIds: [held.id], cursor: null });
                    await roundAt("2003-08-25T13:00:22.000Z");
                    expect(heldCounts).toEqual([1]);
                    expect(warnings()).toHaveLength(1);
                } finally {
                    await holder.release();
                }
            });
        });

        describe("what the database really throws, and whose fault the pass takes it to be", () => {
            // The pass sorts a failure by its SQLSTATE: the database's fault
            // (every job would fail alike, so nothing is held against this
            // one and three in a row end the pass) or the row's own (this
            // job is left alone for a while). The unit tests feed that
            // sorting errors made by hand. These are the errors themselves,
            // from Postgres through the driver and the query builder, which
            // wraps the driver's error and carries the code one level down.

            /** A one-time job a day off, for statements to be refused on. */
            async function aJob(): Promise<SchedulerJob> {
                ctx.clock.set("2003-09-01T12:00:00.000Z");
                const { scheduler } = onSetClock();
                return oneTime(
                    scheduler,
                    ctx.companyId,
                    "refused",
                    new Date("2003-09-02T12:00:00.000Z")
                );
            }

            const refusals: {
                what: string;
                code: string;
                databaseWide: boolean;
                lockTimeout: boolean;
                produce: () => Promise<unknown>;
            }[] = [
                {
                    what: "a write in a read-only transaction is the database's fault",
                    code: "25006",
                    databaseWide: true,
                    lockTimeout: false,
                    produce: async () => {
                        const job = await aJob();
                        return thrownBy(() =>
                            ctx.handle.db.transaction(async tx => {
                                await tx.execute(sql`SET TRANSACTION READ ONLY`);
                                await tx
                                    .update(schedulerJobs)
                                    .set({ name: "renamed" })
                                    .where(eq(schedulerJobs.id, job.id));
                            })
                        );
                    },
                },
                {
                    what: "a column the statement names that is not there, the schema and the build being out of step, is the database's fault",
                    code: "42703",
                    databaseWide: true,
                    lockTimeout: false,
                    produce: async () => {
                        // Sessions that look in the suite's own schema first
                        // find a jobs table there with none of the columns.
                        await ddl(
                            `CREATE SCHEMA ${OUT_OF_STEP}`,
                            `CREATE TABLE ${OUT_OF_STEP}.${JOBS} (gone boolean)`
                        );
                        const outOfStep = poolLookingInTheSuitesSchemaFirst(1);
                        try {
                            return await thrownBy(() =>
                                outOfStep.db
                                    .select({ id: schedulerJobs.id })
                                    .from(schedulerJobs)
                                    .limit(1)
                            );
                        } finally {
                            await outOfStep.close();
                            await dropOutOfStepSchema();
                        }
                    },
                },
                {
                    what: "a row lock that could not be had at once (NOWAIT) is a lock that was not to be had, and no fault of the row's",
                    code: "55P03",
                    databaseWide: true,
                    lockTimeout: true,
                    produce: async () => {
                        const job = await aJob();
                        const holder = await hold(
                            session =>
                                session`SELECT id FROM pdr_ai_v2_scheduler_jobs WHERE id = ${job.id} FOR UPDATE`
                        );
                        try {
                            return await thrownBy(() =>
                                ctx.handle.db.transaction(tx =>
                                    tx
                                        .select({ id: schedulerJobs.id })
                                        .from(schedulerJobs)
                                        .where(eq(schedulerJobs.id, job.id))
                                        .for("update", { noWait: true })
                                )
                            );
                        } finally {
                            await holder.release();
                        }
                    },
                },
                {
                    what: "a row lock given up on after the wait allowed (lock_timeout) is the same",
                    code: "55P03",
                    databaseWide: true,
                    lockTimeout: true,
                    produce: async () => {
                        const job = await aJob();
                        const holder = await hold(
                            session =>
                                session`SELECT id FROM pdr_ai_v2_scheduler_jobs WHERE id = ${job.id} FOR UPDATE`
                        );
                        try {
                            return await thrownBy(() =>
                                ctx.handle.db.transaction(async tx => {
                                    await tx.execute(sql`SET LOCAL lock_timeout = '20ms'`);
                                    await tx
                                        .update(schedulerJobs)
                                        .set({ name: "renamed" })
                                        .where(eq(schedulerJobs.id, job.id));
                                })
                            );
                        } finally {
                            await holder.release();
                        }
                    },
                },
                {
                    what: "a second run for a slot that has one is that row's own fault",
                    code: "23505",
                    databaseWide: false,
                    lockTimeout: false,
                    produce: async () => {
                        const job = await aJob();
                        const { scheduler } = onSetClock();
                        const { run } = await scheduler.jobs.runNow(ctx.companyId, job.id, {
                            deliver: false,
                        });
                        return thrownBy(() =>
                            ctx.handle.db.execute(sql`
                                INSERT INTO pdr_ai_v2_scheduler_runs
                                    (company_id, job_id, scheduled_instant, subapp, workflow,
                                     run_timeout_seconds, child_timeout_seconds, trace_id)
                                SELECT company_id, job_id, scheduled_instant, subapp, workflow,
                                       run_timeout_seconds, child_timeout_seconds, 'trace-test-duplicate'
                                FROM pdr_ai_v2_scheduler_runs WHERE id = ${run.id}`)
                        );
                    },
                },
                {
                    what: "an error raised by a trigger or a function is the row's own fault",
                    code: "P0001",
                    databaseWide: false,
                    lockTimeout: false,
                    produce: () =>
                        thrownBy(() =>
                            ctx.handle.db.execute(
                                sql`DO $$ BEGIN RAISE EXCEPTION 'forced failure: raised by hand'; END $$`
                            )
                        ),
                },
                {
                    what: "a statement on a pool that has been closed is the database's fault: the driver's own code for it",
                    code: "CONNECTION_ENDED",
                    databaseWide: true,
                    lockTimeout: false,
                    produce: async () => {
                        const closed = createDb({ url: TEST_DATABASE_URL!, maxConnections: 1 });
                        await closed.db.execute(sql`SELECT 1`);
                        await closed.close();
                        return thrownBy(() => closed.db.execute(sql`SELECT 1`));
                    },
                },
            ];

            const named = refusals.map(refusal => [refusal.what, refusal.code, refusal] as const);
            it.each(named)("%s (%s)", async (_what, _code, refusal) => {
                const error = await refusal.produce();
                // As the query builder hands it on: an error of its own, about
                // the statement, with no code; the driver's is its cause.
                expect(error).toBeInstanceOf(Error);
                expect((error as Error).message).toMatch(/^Failed query: /);
                expect((error as { code?: unknown }).code).toBeUndefined();
                expect((error as Error).cause).toMatchObject({ code: refusal.code });

                expect(isDatabaseWideFault(error)).toBe(refusal.databaseWide);
                expect(isLockTimeout(error)).toBe(refusal.lockTimeout);
            });
        });
    }
);
