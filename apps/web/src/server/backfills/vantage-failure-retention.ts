import type { Backfill } from "@launchstack/store/backfills";
import { sql } from "drizzle-orm";
import { weeklyReviewFailureRecord } from "../vantage/weekly-review-failure-record";

export const vantageFailureRetentionBackfill: Backfill = {
    id: "2026-12-vantage-failure-retention",
    description: "Clear persisted payloads and traces from historical failed reviews",
    requiresEngine: false,
    async step({ db, cursor, batchSize }) {
        const after = typeof cursor === "string" ? cursor : null;
        const failure = JSON.stringify(weeklyReviewFailureRecord("candidate_not_admitted"));
        const result = await db.execute(sql`
            WITH batch AS (
                SELECT id FROM pdr_ai_v2_vantage_weekly_review_runs
                WHERE status = 'failed' AND (${after}::uuid IS NULL OR id > ${after}::uuid)
                ORDER BY id LIMIT ${batchSize}
            ), repaired AS (
                UPDATE pdr_ai_v2_vantage_weekly_review_runs r
                SET failure_record = COALESCE(r.failure_record, ${failure}::jsonb),
                    ciphertext = NULL, key_version = NULL
                FROM batch WHERE r.id = batch.id AND r.status = 'failed'
                RETURNING r.id
            ), cleared AS (
                UPDATE pdr_ai_v2_vantage_weekly_review_run_manifests m SET trace = NULL
                FROM repaired WHERE m.run_id = repaired.id AND m.trace IS NOT NULL
            )
            SELECT id::text FROM batch ORDER BY id
        `);
        const rows = Array.isArray(result) ? result : (result as { rows: { id: string }[] }).rows;
        return { cursor: rows.length ? String(rows[rows.length - 1]!.id) : null, processed: rows.length };
    },
};
