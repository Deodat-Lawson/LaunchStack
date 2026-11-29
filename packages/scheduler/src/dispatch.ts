/**
 * The dispatch outbox: getting a run to Inngest, and only once.
 *
 * A dispatch row is written in the transaction that creates its run. After
 * commit it is delivered: claimed, published, marked sent. When publishing
 * fails the row goes back to pending with a backoff and is sent again with
 * the same event id — Inngest starts no function for an event id it has
 * already seen, so "sent twice" and "the first attempt did arrive after all"
 * both end as one function run. A process that dies between commit and send
 * loses nothing: the row is still pending and the next drain delivers it.
 *
 * A claim does not change the row's status. It pushes `next_attempt_at` out,
 * which hides the row from other dispatchers for a while; a dispatcher that
 * dies mid-send leaves a row that simply becomes due again.
 */
import { and, eq, sql } from "drizzle-orm";
import { toRows } from "@launchstack/store/client";

import { dispatchBackoffMs } from "./config";
import type { DispatchMessage, RunPublisher, SchedulerDeps } from "./ports";
import { loadRunRow } from "./runs";
import { schedulerDispatches } from "./schema";
import { describeError, storableText } from "./text";

export interface ClaimedDispatch extends DispatchMessage {
    id: number;
    /** Sends attempted, counting this one. */
    attempts: number;
}

interface RawDispatch extends Record<string, unknown> {
    id: number | string;
    company_id: number | string | bigint;
    run_id: number | string;
    generation: number | string;
    event_id: string;
    attempts: number | string;
}

function mapDispatch(row: RawDispatch): ClaimedDispatch {
    return {
        id: Number(row.id),
        companyId: BigInt(row.company_id),
        runId: Number(row.run_id),
        generation: Number(row.generation),
        eventId: row.event_id,
        attempts: Number(row.attempts),
    };
}

/**
 * Claim due dispatches. One statement; the pick is a locking CTE so Postgres
 * evaluates it once (written straight into `IN (…)` it can be re-run per
 * candidate row and claim more than the limit), and `SKIP LOCKED` gives two
 * dispatchers different rows.
 */
export async function claimDueDispatches(
    deps: SchedulerDeps,
    options: { limit?: number } = {}
): Promise<ClaimedDispatch[]> {
    const now = deps.clock.now();
    const until = new Date(now.getTime() + deps.config.dispatchClaimMs);
    const rows = await deps.db.execute<RawDispatch>(sql`
        WITH due AS (
            SELECT id FROM ${schedulerDispatches}
            WHERE status = 'pending' AND next_attempt_at <= ${now.toISOString()}::timestamptz
            ORDER BY next_attempt_at ASC, id ASC
            LIMIT ${options.limit ?? deps.config.dispatchBatchSize}
            FOR UPDATE SKIP LOCKED
        )
        UPDATE ${schedulerDispatches} AS d
        SET attempts = d.attempts + 1,
            next_attempt_at = ${until.toISOString()}::timestamptz,
            updated_at = ${now.toISOString()}::timestamptz
        FROM due
        WHERE d.id = due.id
        RETURNING d.id, d.company_id, d.run_id, d.generation, d.event_id, d.attempts
    `);
    return toRows<RawDispatch>(rows)
        .map(mapDispatch)
        .sort((a, b) => a.id - b.id);
}

/** Claim one dispatch by id; null when it is not pending and due (someone else has it). */
export async function claimDispatch(
    deps: SchedulerDeps,
    dispatchId: number
): Promise<ClaimedDispatch | null> {
    const now = deps.clock.now();
    const until = new Date(now.getTime() + deps.config.dispatchClaimMs);
    const rows = await deps.db.execute<RawDispatch>(sql`
        WITH one AS (
            SELECT id FROM ${schedulerDispatches}
            WHERE id = ${dispatchId}
              AND status = 'pending'
              AND next_attempt_at <= ${now.toISOString()}::timestamptz
            FOR UPDATE SKIP LOCKED
        )
        UPDATE ${schedulerDispatches} AS d
        SET attempts = d.attempts + 1,
            next_attempt_at = ${until.toISOString()}::timestamptz,
            updated_at = ${now.toISOString()}::timestamptz
        FROM one
        WHERE d.id = one.id
        RETURNING d.id, d.company_id, d.run_id, d.generation, d.event_id, d.attempts
    `);
    const row = toRows<RawDispatch>(rows)[0];
    return row ? mapDispatch(row) : null;
}

export type DeliveryResult = "sent" | "failed" | "abandoned";

function errorText(error: unknown): string {
    return error instanceof Error && error.message ? error.message : String(error);
}

async function publishWithTimeout(
    publisher: RunPublisher,
    message: DispatchMessage,
    timeoutMs: number
): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = publisher.publish(message);
    // If the timeout wins, the send may still settle later; keep that handled.
    attempt.catch(() => undefined);
    try {
        await Promise.race([
            attempt,
            new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error(`publish timed out after ${timeoutMs} ms`)),
                    timeoutMs
                );
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/** Publish one claimed dispatch and record what happened. Never throws. */
export async function sendClaimedDispatch(
    deps: SchedulerDeps,
    publisher: RunPublisher,
    dispatch: ClaimedDispatch
): Promise<DeliveryResult> {
    const stillPending = and(
        eq(schedulerDispatches.id, dispatch.id),
        eq(schedulerDispatches.status, "pending")
    );
    try {
        const run = await loadRunRow(deps.db, dispatch.runId);
        // A run that has sat queued past its expiry is the reconciler's to
        // fail as never started. Sending it now would race that, and start
        // stale work late on whichever side won.
        const expired =
            run !== null &&
            run.createdAt.getTime() < deps.clock.now().getTime() - deps.config.queuedExpiryMs;
        if (!run || run.status !== "queued" || expired) {
            // Cancelled, expired or already claimed through an earlier event:
            // there is nothing left to deliver.
            await deps.db
                .update(schedulerDispatches)
                .set({ status: "abandoned", updatedAt: deps.clock.now() })
                .where(stillPending);
            deps.emit({ type: "dispatch", result: "abandoned", attempts: dispatch.attempts });
            return "abandoned";
        }
        await publishWithTimeout(
            publisher,
            {
                eventId: dispatch.eventId,
                runId: dispatch.runId,
                companyId: dispatch.companyId,
                generation: dispatch.generation,
            },
            deps.config.dispatchPublishTimeoutMs
        );
        const sentAt = deps.clock.now();
        await deps.db
            .update(schedulerDispatches)
            .set({ status: "sent", sentAt, lastError: null, updatedAt: sentAt })
            .where(stillPending);
        deps.emit({ type: "dispatch", result: "sent", attempts: dispatch.attempts });
        return "sent";
    } catch (error) {
        const now = deps.clock.now();
        const retryAt = new Date(now.getTime() + dispatchBackoffMs(dispatch.attempts, deps.config));
        try {
            await deps.db
                .update(schedulerDispatches)
                .set({
                    nextAttemptAt: retryAt,
                    lastError: storableText(describeError(error)).slice(0, 2000),
                    updatedAt: now,
                })
                .where(stillPending);
        } catch (recordError) {
            // The claim's own not-before time still brings the row back.
            deps.logger.error(
                { dispatchId: dispatch.id, error: errorText(recordError) },
                "scheduler could not record a failed dispatch"
            );
        }
        deps.logger.warn(
            {
                dispatchId: dispatch.id,
                runId: dispatch.runId,
                eventId: dispatch.eventId,
                attempts: dispatch.attempts,
                retryAt: retryAt.toISOString(),
                error: errorText(error),
            },
            "scheduler dispatch failed; it will be retried with the same event id"
        );
        deps.emit({ type: "dispatch", result: "failed", attempts: dispatch.attempts });
        return "failed";
    }
}

/**
 * Deliver one dispatch right after the transaction that wrote it. False when
 * it was not delivered now; the drain picks it up either way.
 */
export async function deliverDispatch(
    deps: SchedulerDeps,
    publisher: RunPublisher,
    dispatchId: number
): Promise<boolean> {
    try {
        const claimed = await claimDispatch(deps, dispatchId);
        if (!claimed) return false;
        return (await sendClaimedDispatch(deps, publisher, claimed)) === "sent";
    } catch (error) {
        deps.logger.warn(
            { dispatchId, error: errorText(error) },
            "scheduler could not deliver a dispatch right away; the drain will"
        );
        return false;
    }
}

export interface DrainResult {
    sent: number;
    failed: number;
    abandoned: number;
}

/** Deliver every dispatch that is due, up to `limit`. */
export async function drainDispatches(
    deps: SchedulerDeps,
    publisher: RunPublisher,
    options: { limit?: number } = {}
): Promise<DrainResult> {
    const result: DrainResult = { sent: 0, failed: 0, abandoned: 0 };
    const claimed = await claimDueDispatches(deps, options);
    // A few at a time: enough to clear a backlog quickly, not enough to
    // open a burst of connections to Inngest after an outage.
    const queue = [...claimed];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
            result[await sendClaimedDispatch(deps, publisher, next)] += 1;
        }
    });
    await Promise.all(workers);
    return result;
}

/** Outbox depth and the age of its oldest pending row. The service's `backlog()` reports the same; this is for tests. */
export async function dispatchBacklog(
    deps: SchedulerDeps
): Promise<{ pending: number; oldestPendingAgeMs: number }> {
    const now = deps.clock.now();
    // Epoch milliseconds, not a timestamp: the driver hands timestamps back
    // as Postgres-formatted text, and parsing that is not this code's job.
    const [row] = toRows<{ pending: number; oldest_ms: number | string | null }>(
        await deps.db.execute(sql`
            SELECT count(*)::int AS pending,
                   (extract(epoch FROM min(created_at)) * 1000)::double precision AS oldest_ms
            FROM ${schedulerDispatches}
            WHERE status = 'pending'
        `)
    );
    const oldest =
        row?.oldest_ms === null || row?.oldest_ms === undefined ? null : Number(row.oldest_ms);
    return {
        pending: Number(row?.pending ?? 0),
        oldestPendingAgeMs: oldest === null ? 0 : Math.max(0, now.getTime() - oldest),
    };
}
