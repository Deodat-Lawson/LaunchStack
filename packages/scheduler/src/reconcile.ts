/**
 * The reconciler: nothing stays stuck.
 *
 * The tick and the outbox make the normal path safe. This pass covers what
 * is left — a run that was handed to Inngest and never picked up, and a run
 * whose worker died after claiming it — so every run reaches a terminal
 * outcome without anyone having to notice:
 *
 * 1. A run still queued long after its dispatch was sent gets a new dispatch
 *    under a new event id (Inngest ignores a repeated id, so resending the
 *    old one would do nothing). A late first delivery cannot double-run it:
 *    the claim is queued → running, once.
 * 2. A run still queued after the expiry fails as never started.
 * 3. A run past its deadline plus the finish allowance is timed out.
 *
 * Every step locks the rows it acts on with SKIP LOCKED and re-checks the
 * state it expects, so several workers can reconcile at once.
 */
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { toRows } from "@launchstack/store/client";

import type { SchedulerDeps } from "./ports";
import { finishRun, newDispatchEventId } from "./runs";
import { schedulerDispatches, schedulerRuns } from "./schema";

export interface ReconcileResult {
    /** Queued runs failed as never started. */
    expired: number;
    /** Queued runs given a new dispatch. */
    redispatched: number;
    /** Claimed runs timed out past their deadline. */
    timedOut: number;
    /** New dispatch rows, to deliver after this pass. */
    dispatchIds: number[];
}

const BATCH = 100;

async function expireQueuedRuns(deps: SchedulerDeps, now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - deps.config.queuedExpiryMs);
    const stale = await deps.db
        .select({ id: schedulerRuns.id })
        .from(schedulerRuns)
        .where(and(eq(schedulerRuns.status, "queued"), lt(schedulerRuns.createdAt, cutoff)))
        .orderBy(asc(schedulerRuns.createdAt))
        .limit(BATCH);
    let expired = 0;
    for (const { id } of stale) {
        const result = await finishRun(deps, {
            runId: id,
            onlyIfStatus: ["queued"],
            outcome: {
                status: "failed",
                errorCode: "never_started",
                errorMessage:
                    "No worker picked this run up before it expired. Check that the worker is running and registered with Inngest.",
            },
        });
        if (result.finished) expired += 1;
    }
    return expired;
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

async function timeOutOverdueRuns(deps: SchedulerDeps, now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - deps.config.finishAllowanceMs);
    const active = ["running", "waiting_for_children"] as const;
    const overdue = await deps.db
        .select({ id: schedulerRuns.id })
        .from(schedulerRuns)
        .where(
            and(inArray(schedulerRuns.status, [...active]), lt(schedulerRuns.deadlineAt, cutoff))
        )
        .orderBy(asc(schedulerRuns.deadlineAt))
        .limit(BATCH);
    let timedOut = 0;
    for (const { id } of overdue) {
        const result = await finishRun(deps, {
            runId: id,
            onlyIfStatus: active,
            outcome: {
                status: "timed_out",
                errorCode: "deadline_exceeded",
                errorMessage:
                    "The run passed its deadline without recording a result; its worker most likely stopped mid-run.",
            },
        });
        if (result.finished) timedOut += 1;
    }
    return timedOut;
}

export async function reconcileRuns(deps: SchedulerDeps): Promise<ReconcileResult> {
    const now = deps.clock.now();
    // Expire first: a run past its expiry must not get one more dispatch.
    const expired = await expireQueuedRuns(deps, now);
    const { redispatched, dispatchIds } = await redispatchStalledRuns(deps, now);
    const timedOut = await timeOutOverdueRuns(deps, now);
    deps.emit({ type: "reconcile", expired, redispatched, timedOut });
    return { expired, redispatched, timedOut, dispatchIds };
}
