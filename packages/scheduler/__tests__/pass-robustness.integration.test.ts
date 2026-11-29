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
 * The tests on a clock they set are in 2003, long before any other suite's
 * jobs are due, because they count what a pass looks at. The tests on the
 * database's clock run at the real time, where anything left in the database
 * is due as well, so they assert only on rows of their own.
 */
import { createDb, type Db } from "@launchstack/store/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { builtinWorkflows } from "../src/builtin";
import type { SchedulerConfigOverrides } from "../src/config";
import { silentLogger, type LoggerPort } from "../src/ports";
import type { SchedulerJob } from "../src/records";
import { createScheduler, type Scheduler } from "../src/service";
import { recordingPublisher } from "../src/testing";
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

/** Another session with a transaction open, and the row locks it took. */
interface Holder {
    /** End the transaction, which lets go of what it held. Safe to call twice. */
    release(): Promise<void>;
    /** Is its transaction still open (so its locks still held), as Postgres reports it? */
    stillHolds(): Promise<boolean>;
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
    }
);
