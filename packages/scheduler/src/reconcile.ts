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
 *    the claim is queued → running, once.
 * 3. A run past its deadline plus the finish allowance is timed out.
 * 4. A child its parent stopped waiting for, and that has had its own whole
 *    time limit and more without reporting, is closed: it never will.
 *
 * The pass never waits and never gives up half way. A row something else
 * holds is left for the next pass (`SKIP LOCKED`), a run that cannot be ended
 * is logged and the rest carry on, and a step that fails does not stop the
 * steps after it. What was done is counted even when something failed, and
 * what failed is returned so the host can show it.
 */
import { and, asc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { toRows } from "@launchstack/store/client";

import type { SchedulerDeps } from "./ports";
import { finishRun, newDispatchEventId, type RunOutcome } from "./runs";
import { schedulerChildTasks, schedulerDispatches, schedulerRuns, type RunStatus } from "./schema";
import { describeError } from "./text";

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
}

const BATCH = 100;
/** Pages of runs one step ends in one pass; the rest wait for the next pass. */
const MAX_PAGES = 10;

/**
 * End every run a query finds, a page at a time, walking forward by id so
 * that runs which could not be ended (held by another session, or failing)
 * do not keep the pass from the ones behind them.
 */
async function endRuns(
    deps: SchedulerDeps,
    find: (afterId: number) => Promise<{ id: number }[]>,
    onlyIfStatus: readonly RunStatus[],
    outcome: RunOutcome,
    errors: string[]
): Promise<number> {
    let ended = 0;
    let afterId = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
        let found: { id: number }[];
        try {
            found = await find(afterId);
        } catch (error) {
            // What was ended so far still counts; the rest waits for the next pass.
            const text = describeError(error);
            errors.push(`looking for runs: ${text}`);
            deps.logger.error({ error: text }, "scheduler reconciler could not look for runs");
            break;
        }
        for (const { id } of found) {
            afterId = id;
            try {
                const result = await finishRun(deps, {
                    runId: id,
                    onlyIfStatus,
                    outcome,
                    skipLocked: true,
                });
                if (result.finished) ended += 1;
            } catch (error) {
                const text = describeError(error);
                errors.push(`run ${id}: ${text}`);
                deps.logger.error(
                    { runId: id, error: text },
                    "scheduler reconciler could not end a run; it will try again"
                );
            }
        }
        if (found.length < BATCH) break;
    }
    return ended;
}

function expireQueuedRuns(deps: SchedulerDeps, now: Date, errors: string[]): Promise<number> {
    const cutoff = new Date(now.getTime() - deps.config.queuedExpiryMs);
    return endRuns(
        deps,
        afterId =>
            deps.db
                .select({ id: schedulerRuns.id })
                .from(schedulerRuns)
                .where(
                    and(
                        eq(schedulerRuns.status, "queued"),
                        lt(schedulerRuns.createdAt, cutoff),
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
        errors
    );
}

interface StalledRun extends Record<string, unknown> {
    id: number | string;
    company_id: number | string | bigint;
    generation: number | string | null;
}

async function redispatchStalledRuns(
    deps: SchedulerDeps,
    now: Date
): Promise<{ redispatched: number; dispatchIds: number[] }> {
    const cutoff = new Date(now.getTime() - deps.config.redispatchAfterMs);
    return deps.db.transaction(async tx => {
        // Queued runs whose latest dispatch was sent long enough ago (or that
        // have no dispatch at all), and that still have re-dispatches left.
        const stalled = toRows<StalledRun>(
            await tx.execute(sql`
                SELECT r.id, r.company_id, latest.generation
                FROM ${schedulerRuns} AS r
                LEFT JOIN LATERAL (
                    SELECT d.generation, d.status, d.sent_at
                    FROM ${schedulerDispatches} AS d
                    WHERE d.run_id = r.id
                    ORDER BY d.generation DESC
                    LIMIT 1
                ) AS latest ON true
                WHERE r.status = 'queued'
                  AND (
                        latest.generation IS NULL
                     OR (latest.status = 'sent'
                         AND latest.sent_at < ${cutoff.toISOString()}::timestamptz
                         AND latest.generation < ${deps.config.maxRedispatches})
                  )
                ORDER BY r.id ASC
                LIMIT ${BATCH}
                FOR UPDATE OF r SKIP LOCKED
            `)
        );
        const dispatchIds: number[] = [];
        for (const row of stalled) {
            const runId = Number(row.id);
            const generation = row.generation === null ? 0 : Number(row.generation) + 1;
            const [inserted] = await tx
                .insert(schedulerDispatches)
                .values({
                    companyId: BigInt(row.company_id),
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
            if (inserted) {
                dispatchIds.push(inserted.id);
                deps.logger.warn(
                    { runId, generation },
                    "scheduler re-dispatched a run nothing picked up"
                );
            }
        }
        return { redispatched: dispatchIds.length, dispatchIds };
    });
}

function timeOutOverdueRuns(deps: SchedulerDeps, now: Date, errors: string[]): Promise<number> {
    const cutoff = new Date(now.getTime() - deps.config.finishAllowanceMs);
    const active = ["running", "waiting_for_children"] as const;
    return endRuns(
        deps,
        afterId =>
            deps.db
                .select({ id: schedulerRuns.id })
                .from(schedulerRuns)
                .where(
                    and(
                        inArray(schedulerRuns.status, [...active]),
                        lt(schedulerRuns.deadlineAt, cutoff),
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
        errors
    );
}

/**
 * Close children that will never report. A child its parent stopped waiting
 * for stays open (`timed_out`, no `finished_at`) so that it can record what
 * it did when it ends. If its worker died, or its function gave up and that
 * could not be recorded, nothing ever comes. Once the child has had its own
 * whole limit, counted from its start, plus the finish allowance, it is over.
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

export async function reconcileRuns(deps: SchedulerDeps): Promise<ReconcileResult> {
    const now = deps.clock.now();
    const result: ReconcileResult = {
        expired: 0,
        redispatched: 0,
        timedOut: 0,
        childrenClosed: 0,
        dispatchIds: [],
        errors: [],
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
    // Expire first: a run past its expiry must not get one more dispatch.
    await step("expire", async () => {
        result.expired = await expireQueuedRuns(deps, now, result.errors);
    });
    await step("redispatch", async () => {
        const { redispatched, dispatchIds } = await redispatchStalledRuns(deps, now);
        result.redispatched = redispatched;
        result.dispatchIds = dispatchIds;
    });
    await step("time out", async () => {
        result.timedOut = await timeOutOverdueRuns(deps, now, result.errors);
    });
    await step("close children", async () => {
        result.childrenClosed = await closeSilentChildren(deps, now);
    });
    deps.emit({
        type: "reconcile",
        expired: result.expired,
        redispatched: result.redispatched,
        timedOut: result.timedOut,
        childrenClosed: result.childrenClosed,
        failed: result.errors.length,
    });
    return result;
}
