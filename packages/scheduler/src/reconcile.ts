/**
 * The reconciler: nothing stays stuck.
 *
 * The tick and the outbox make the normal path safe. This pass covers what
 * is left, so every run and every child reaches an end without anyone having
 * to notice:
 *
 * 1. A run still queued after the expiry fails as never started.
 * 2. A run still queued long after its dispatch was sent gets a new dispatch
 *    under a new event id (Inngest ignores a repeated id, so resending the
 *    old one would do nothing). A late first delivery cannot double-run it:
 *    the claim is queued → running, once. A run past its expiry gets none,
 *    whether or not step 1 could end it this time.
 * 3. A run past its deadline plus the finish allowance is timed out. A run
 *    whose last phase started after its deadline (it waited its turn behind
 *    others of its workspace) has the allowance from when that phase began.
 * 4. A child its parent stopped waiting for, and that has had its own whole
 *    time limit and more without reporting, is closed: it never will.
 *
 * The pass never waits for a row and never gives up half way. A row
 * something else holds is left for the next pass: the job's row, the run's,
 * the workspace's, the run's children and its unsent dispatch are taken at
 * once or not at all, and anything else a write needs is waited for a
 * quarter of a second at most. (A table something has locked whole, as a
 * migration does, is waited for like by any other query.) A run that cannot be
 * ended is logged and the rest carry on, and a step that fails does not stop
 * the steps after it. Each walk over runs carries on, next pass, from where
 * this one ran out of its budget, so runs it cannot deal with never hide the
 * ones behind them. What was done is counted even when something failed,
 * what failed is returned so the host can show it, and a run found held pass
 * after pass is named.
 */
import { asc, and, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { toRows } from "@launchstack/store/client";
import { company } from "@launchstack/store/schema";

import type { SchedulerDeps } from "./ports";
import { finishRun, newDispatchEventId, type HeldRow, type RunOutcome } from "./runs";
import { schedulerChildTasks, schedulerDispatches, schedulerRuns, type RunStatus } from "./schema";
import { describeError, isLockTimeout } from "./text";

export interface ReconcileResult {
    /** Queued runs failed as never started. */
    expired: number;
    /** Queued runs given a new dispatch. */
    redispatched: number;
    /** Claimed runs timed out past their deadline. */
    timedOut: number;
    /** Children closed because they never reported after their parent stopped waiting. */
    childrenClosed: number;
    /** New dispatch rows, to deliver after this pass. */
    dispatchIds: number[];
    /** What went wrong in this pass, one line each. Empty when all of it worked. */
    errors: string[];
    /**
     * Runs this pass stepped over because another session held a row it
     * needed. Usual in passing (the run was being written by its own worker
     * at that moment); see `heldRunIds` for the ones that are not passing.
     * Not counted: a run whose job's row another worker had for a moment
     * while it ended a run of the same job, which it did in this pass too.
     */
    busy: number;
    /** Runs found held, pass after pass, for `heldRowReportMs` or longer. */
    heldRunIds: number[];
}

type Walk = "expire" | "redispatch" | "timeOut";

/**
 * What the reconciler carries from one pass to the next. The service keeps
 * one for its passes; a caller without one starts every pass afresh.
 */
export interface ReconcileState {
    /** Where each walk stopped when a pass ran out of its pages; 0 when it got to the end. */
    resumeAfter: Record<Walk, number>;
    /** How many times each walk has gone all the way round. */
    rounds: Record<Walk, number>;
    /**
     * Runs found held by another session: since when, and in which walk and
     * round they were last seen. A run is forgotten when it is next met and
     * not held, or when its walk has gone round without meeting it.
     */
    held: Map<number, { since: number; walk: Walk; round: number }>;
}

export function newReconcileState(): ReconcileState {
    return {
        resumeAfter: { expire: 0, redispatch: 0, timeOut: 0 },
        rounds: { expire: 0, redispatch: 0, timeOut: 0 },
        held: new Map(),
    };
}

/** Which row kept the pass from a run: `workspace` is the run's workspace's. */
type Holding = HeldRow | "workspace";

/** What one pass learns, for the held-run bookkeeping at its end. */
interface PassBook {
    /** Runs found held, and by which row. */
    sightings: { runId: number; walk: Walk; heldRow: Holding; jobId: number | null }[];
    /** Runs met that were not held: dealt with, or no longer needing anything. */
    cleared: Set<number>;
    /** Jobs a run of which this pass ended. */
    endedJobs: Set<number>;
    /** Walks that went all the way round in this pass. */
    completed: Set<Walk>;
}

const BATCH = 100;
/** Pages of runs one walk looks at in one pass; the rest wait for the next pass. */
const MAX_PAGES = 10;

/**
 * Visit every run a query finds, a page at a time, in id order.
 *
 * The walk starts where the last pass's walk ran out of pages, goes to the
 * end, and comes round to the runs before its starting point. So a thousand
 * runs that cannot be dealt with (their rows are held, their writes fail)
 * cost one pass its budget and no more: the next pass starts behind them.
 * `visit` deals with its own errors. A walk that gets all the way round in
 * this pass is noted in `book.completed`.
 */
async function walkRuns<Row extends { id: number }>(
    deps: SchedulerDeps,
    state: ReconcileState,
    walk: Walk,
    find: (afterId: number) => Promise<Row[]>,
    visit: (row: Row) => Promise<void>,
    errors: string[],
    book: PassBook
): Promise<void> {
    const start = state.resumeAfter[walk];
    let afterId = start;
    let wrapped = start === 0;
    // Where the next pass starts: the top, unless this one runs out of pages.
    let next = 0;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) {
            next = afterId;
            break;
        }
        let found: Row[];
        try {
            found = await find(afterId);
        } catch (error) {
            // What was done so far still counts; the rest waits for the next pass.
            const text = describeError(error);
            errors.push(`looking for runs: ${text}`);
            deps.logger.error({ error: text }, "scheduler reconciler could not look for runs");
            next = afterId;
            break;
        }
        let cameRound = false;
        for (const row of found) {
            if (wrapped && start > 0 && row.id > start) {
                cameRound = true;
                break;
            }
            afterId = row.id;
            await visit(row);
        }
        if (cameRound) {
            book.completed.add(walk);
            break;
        }
        if (found.length < BATCH) {
            if (wrapped) {
                book.completed.add(walk);
                break;
            }
            // The end. Now the runs before where this pass began.
            wrapped = true;
            afterId = 0;
        }
    }
    state.resumeAfter[walk] = next;
}

/** End every run a query finds. Ones another session holds are noted in `book`. */
async function endRuns(
    deps: SchedulerDeps,
    state: ReconcileState,
    walk: Walk,
    find: (afterId: number) => Promise<{ id: number }[]>,
    onlyIfStatus: readonly RunStatus[],
    outcome: RunOutcome,
    errors: string[],
    book: PassBook
): Promise<number> {
    let ended = 0;
    await walkRuns(
        deps,
        state,
        walk,
        find,
        async ({ id }) => {
            try {
                const result = await finishRun(deps, {
                    runId: id,
                    onlyIfStatus,
                    outcome,
                    skipLocked: true,
                });
                if (result.finished) {
                    ended += 1;
                    book.endedJobs.add(result.run.jobId);
                    book.cleared.add(id);
                } else if (result.reason === "busy") {
                    book.sightings.push({
                        runId: id,
                        walk,
                        heldRow: result.heldRow,
                        jobId: result.jobId,
                    });
                } else {
                    book.cleared.add(id);
                }
            } catch (error) {
                book.cleared.add(id);
                const text = describeError(error);
                errors.push(`run ${id}: ${text}`);
                deps.logger.error(
                    { runId: id, error: text },
                    "scheduler reconciler could not end a run; it will try again"
                );
            }
        },
        errors,
        book
    );
    return ended;
}

/** A workflow whose runs expire sooner than the service's `queuedExpiryMs`. */
export interface QueuedExpiry {
    subapp: string;
    workflow: string;
    ms: number;
}

/** Workflows of the registry that declare a queued expiry shorter than the service's. */
export function queuedExpiriesOf(
    workflows: readonly { subapp: string; name: string; queuedExpiryMs?: number }[],
    serviceMs: number
): QueuedExpiry[] {
    return workflows.flatMap(workflow =>
        workflow.queuedExpiryMs !== undefined && workflow.queuedExpiryMs < serviceMs
            ? [{ subapp: workflow.subapp, workflow: workflow.name, ms: workflow.queuedExpiryMs }]
            : []
    );
}

/** Created before its expiry: the service's, or its workflow's when that is shorter. */
function createdBeforeExpiry(deps: SchedulerDeps, now: Date, shorter: readonly QueuedExpiry[]) {
    const before = (ms: number) => lt(schedulerRuns.createdAt, new Date(now.getTime() - ms));
    const conditions: SQL[] = [before(deps.config.queuedExpiryMs)];
    for (const expiry of shorter) {
        conditions.push(
            and(
                eq(schedulerRuns.subapp, expiry.subapp),
                eq(schedulerRuns.workflow, expiry.workflow),
                before(expiry.ms)
            )!
        );
    }
    return conditions.length === 1 ? conditions[0]! : or(...conditions)!;
}

function expireQueuedRuns(
    deps: SchedulerDeps,
    state: ReconcileState,
    now: Date,
    errors: string[],
    book: PassBook,
    shorter: readonly QueuedExpiry[]
): Promise<number> {
    return endRuns(
        deps,
        state,
        "expire",
        afterId =>
            deps.db
                .select({ id: schedulerRuns.id })
                .from(schedulerRuns)
                .where(
                    and(
                        eq(schedulerRuns.status, "queued"),
                        createdBeforeExpiry(deps, now, shorter),
                        gt(schedulerRuns.id, afterId)
                    )
                )
                .orderBy(asc(schedulerRuns.id))
                .limit(BATCH),
        ["queued"],
        {
            status: "failed",
            errorCode: "never_started",
            errorMessage:
                "No worker picked this run up before it expired. Check that the worker is running and registered with Inngest.",
        },
        errors,
        book
    );
}

interface StalledRun extends Record<string, unknown> {
    id: number | string;
    company_id: number | string | bigint;
    generation: number | string | null;
}

/**
 * Give a new dispatch to every queued run whose latest one was sent long
 * enough ago (or that has none at all), that has re-dispatches left, and
 * that is not past its expiry — a run that is gets no more dispatches,
 * whether or not the pass could end it this time.
 *
 * One short transaction per run, taking the workspace's row and then the
 * run's and stepping over either when it is held: the same order as a delete
 * of the workspace, so the two cannot deadlock, and one run that cannot be
 * written does not cost the others their turn.
 */
async function redispatchStalledRuns(
    deps: SchedulerDeps,
    state: ReconcileState,
    now: Date,
    errors: string[],
    book: PassBook
): Promise<{ redispatched: number; dispatchIds: number[] }> {
    const sentBefore = new Date(now.getTime() - deps.config.redispatchAfterMs).toISOString();
    const notExpired = new Date(now.getTime() - deps.config.queuedExpiryMs).toISOString();
    const stalled = sql`
        FROM ${schedulerRuns} AS r
        LEFT JOIN LATERAL (
            SELECT d.generation, d.status, d.sent_at
            FROM ${schedulerDispatches} AS d
            WHERE d.run_id = r.id
            ORDER BY d.generation DESC
            LIMIT 1
        ) AS latest ON true
        WHERE r.status = 'queued'
          AND r.created_at >= ${notExpired}::timestamptz
          AND (
                latest.generation IS NULL
             OR (latest.status = 'sent'
                 AND latest.sent_at < ${sentBefore}::timestamptz
                 AND latest.generation < ${deps.config.maxRedispatches})
          )`;
    const lockWait = `${Math.max(1, Math.trunc(deps.config.reconcileLockWaitMs))}ms`;
    const dispatchIds: number[] = [];

    await walkRuns(
        deps,
        state,
        "redispatch",
        async afterId =>
            toRows<StalledRun>(
                await deps.db.execute(
                    sql`SELECT r.id, r.company_id, latest.generation ${stalled}
                        AND r.id > ${afterId} ORDER BY r.id ASC LIMIT ${BATCH}`
                )
            ).map(row => ({ id: Number(row.id), companyId: BigInt(row.company_id) })),
        async ({ id: runId, companyId }) => {
            try {
                const written = await deps.db.transaction(async tx => {
                    await tx.execute(sql`SELECT set_config('lock_timeout', ${lockWait}, true)`);
                    const [workspace] = await tx
                        .select({ id: company.id })
                        .from(company)
                        .where(eq(company.id, Number(companyId)))
                        .for("key share", { skipLocked: true });
                    if (!workspace) return { held: "workspace" } as const;
                    const [mine] = await tx
                        .select({ id: schedulerRuns.id })
                        .from(schedulerRuns)
                        .where(eq(schedulerRuns.id, runId))
                        .for("update", { skipLocked: true });
                    if (!mine) {
                        // Held by another session, or gone: only the first is worth a word.
                        const [there] = await tx
                            .select({ id: schedulerRuns.id })
                            .from(schedulerRuns)
                            .where(eq(schedulerRuns.id, runId))
                            .limit(1);
                        return there ? ({ held: "run" } as const) : null;
                    }
                    // Looked at again under the lock: it may have been
                    // claimed, ended or re-dispatched since the page was read.
                    const [row] = toRows<StalledRun>(
                        await tx.execute(
                            sql`SELECT r.id, r.company_id, latest.generation ${stalled}
                                AND r.id = ${runId}`
                        )
                    );
                    if (!row) return null;
                    const generation = row.generation === null ? 0 : Number(row.generation) + 1;
                    const [inserted] = await tx
                        .insert(schedulerDispatches)
                        .values({
                            companyId,
                            runId,
                            generation,
                            eventId: newDispatchEventId(runId, generation),
                            status: "pending",
                            nextAttemptAt: now,
                            createdAt: now,
                            updatedAt: now,
                        })
                        .onConflictDoNothing({
                            target: [schedulerDispatches.runId, schedulerDispatches.generation],
                        })
                        .returning({ id: schedulerDispatches.id });
                    return inserted ? { dispatchId: inserted.id, generation } : null;
                });
                if (written && "held" in written && written.held !== undefined) {
                    book.sightings.push({
                        runId,
                        walk: "redispatch",
                        heldRow: written.held,
                        jobId: null,
                    });
                    return;
                }
                book.cleared.add(runId);
                if (written) {
                    dispatchIds.push(written.dispatchId);
                    deps.logger.warn(
                        { runId, generation: written.generation },
                        "scheduler re-dispatched a run nothing picked up"
                    );
                }
            } catch (error) {
                if (isLockTimeout(error)) {
                    book.sightings.push({
                        runId,
                        walk: "redispatch",
                        heldRow: "other",
                        jobId: null,
                    });
                    return;
                }
                book.cleared.add(runId);
                const text = describeError(error);
                errors.push(`run ${runId}: ${text}`);
                deps.logger.error(
                    { runId, error: text },
                    "scheduler reconciler could not re-dispatch a run; it will try again"
                );
            }
        },
        errors,
        book
    );
    return { redispatched: dispatchIds.length, dispatchIds };
}

function timeOutOverdueRuns(
    deps: SchedulerDeps,
    state: ReconcileState,
    now: Date,
    errors: string[],
    book: PassBook
): Promise<number> {
    const cutoff = new Date(now.getTime() - deps.config.finishAllowanceMs);
    const active = ["running", "waiting_for_children"] as const;
    // The allowance counts from the later of the run's deadline and the last
    // write to it. Nothing writes to a run after its deadline but the start
    // of its last phase (see `settleChildren`) and the end of the run, so a
    // last phase that began late keeps the time it was given.
    return endRuns(
        deps,
        state,
        "timeOut",
        afterId =>
            deps.db
                .select({ id: schedulerRuns.id })
                .from(schedulerRuns)
                .where(
                    and(
                        inArray(schedulerRuns.status, [...active]),
                        lt(schedulerRuns.deadlineAt, cutoff),
                        lt(schedulerRuns.updatedAt, cutoff),
                        gt(schedulerRuns.id, afterId)
                    )
                )
                .orderBy(asc(schedulerRuns.id))
                .limit(BATCH),
        active,
        {
            status: "timed_out",
            errorCode: "deadline_exceeded",
            errorMessage:
                "The run passed its deadline without recording a result; its worker most likely stopped mid-run.",
        },
        errors,
        book
    );
}

/**
 * Close children that will never report. A child its parent stopped waiting
 * for stays open (`timed_out`, no `finished_at`) so that it can record what
 * it did when it ends. If its worker died, or its function gave up and that
 * could not be recorded, nothing ever comes. It is over once both of these
 * are true: the finish allowance has passed since the parent stopped waiting,
 * and the child's own whole limit, counted from its start, ran out at least
 * the finish allowance ago. The later of the two decides.
 */
async function closeSilentChildren(deps: SchedulerDeps, now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - deps.config.finishAllowanceMs).toISOString();
    const closed = await deps.db.execute(sql`
        WITH silent AS (
            SELECT id FROM ${schedulerChildTasks}
            WHERE status = 'timed_out'
              AND finished_at IS NULL
              AND timed_out_at < ${cutoff}::timestamptz
              AND (
                    started_at IS NULL
                 OR started_at + make_interval(secs => timeout_seconds) < ${cutoff}::timestamptz
              )
            ORDER BY timed_out_at ASC
            LIMIT ${BATCH * MAX_PAGES}
            FOR UPDATE SKIP LOCKED
        )
        UPDATE ${schedulerChildTasks} AS c
        SET finished_at = ${now.toISOString()}::timestamptz,
            updated_at = ${now.toISOString()}::timestamptz,
            error_message = 'The parent stopped waiting, and the child never reported after that'
        FROM silent
        WHERE c.id = silent.id
        RETURNING c.id
    `);
    return toRows<{ id: number | string }>(closed).length;
}

export async function reconcileRuns(
    deps: SchedulerDeps,
    state: ReconcileState = newReconcileState(),
    /** Workflows whose runs expire sooner than `config.queuedExpiryMs`. */
    shorterExpiries: readonly QueuedExpiry[] = []
): Promise<ReconcileResult> {
    const now = deps.clock.now();
    const result: ReconcileResult = {
        expired: 0,
        redispatched: 0,
        timedOut: 0,
        childrenClosed: 0,
        dispatchIds: [],
        errors: [],
        busy: 0,
        heldRunIds: [],
    };
    const book: PassBook = {
        sightings: [],
        cleared: new Set(),
        endedJobs: new Set(),
        completed: new Set(),
    };
    const step = async (name: string, work: () => Promise<void>) => {
        try {
            await work();
        } catch (error) {
            const text = describeError(error);
            result.errors.push(`${name}: ${text}`);
            deps.logger.error({ step: name, error: text }, "scheduler reconciler step failed");
        }
    };
    await step("expire", async () => {
        result.expired = await expireQueuedRuns(
            deps,
            state,
            now,
            result.errors,
            book,
            shorterExpiries
        );
    });
    await step("redispatch", async () => {
        const { redispatched, dispatchIds } = await redispatchStalledRuns(
            deps,
            state,
            now,
            result.errors,
            book
        );
        result.redispatched = redispatched;
        result.dispatchIds = dispatchIds;
    });
    await step("time out", async () => {
        result.timedOut = await timeOutOverdueRuns(deps, state, now, result.errors, book);
    });
    await step("close children", async () => {
        result.childrenClosed = await closeSilentChildren(deps, now);
    });

    // A run found held once was most likely being written by its own worker
    // at that moment. One found held again and again is stuck behind some
    // other session, and nothing else would ever say so.
    const at = now.getTime();
    for (const runId of book.cleared) state.held.delete(runId);
    for (const sighting of book.sightings) {
        // Two workers ending runs of one job at the same moment each find
        // the job's row taken now and then. If a run of that job was ended
        // in this pass, that is what this was: nothing to report.
        if (
            sighting.heldRow === "job" &&
            sighting.jobId !== null &&
            book.endedJobs.has(sighting.jobId)
        ) {
            state.held.delete(sighting.runId);
            continue;
        }
        result.busy += 1;
        const known = state.held.get(sighting.runId);
        // A sighting "from the future" was made before the clock was put
        // back: count afresh from now.
        const since = known && known.since <= at ? known.since : at;
        state.held.set(sighting.runId, {
            since,
            walk: sighting.walk,
            round: state.rounds[sighting.walk],
        });
    }
    // A walk that has gone all the way round has met every run it could:
    // one it did not meet is no longer for it (ended, claimed, sent again).
    for (const walk of book.completed) {
        for (const [runId, entry] of state.held) {
            if (entry.walk === walk && entry.round < state.rounds[walk]) state.held.delete(runId);
        }
        state.rounds[walk] += 1;
    }
    for (const [runId, entry] of state.held) {
        if (at - entry.since >= deps.config.heldRowReportMs) result.heldRunIds.push(runId);
    }
    if (result.heldRunIds.length > 0) {
        deps.logger.warn(
            { runIds: result.heldRunIds.slice(0, 20), count: result.heldRunIds.length },
            "scheduler reconciler cannot get at runs: another session has held a row of theirs for some time; it will keep trying"
        );
    }

    deps.emit({
        type: "reconcile",
        expired: result.expired,
        redispatched: result.redispatched,
        timedOut: result.timedOut,
        childrenClosed: result.childrenClosed,
        failed: result.errors.length,
        held: result.heldRunIds.length,
    });
    return result;
}
