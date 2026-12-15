import {
    TASK_LEDGER_MAX_BYTES,
    TASK_LEDGER_MAX_ENTRIES,
    type WeeklyReviewTaskLedger,
} from "@launchstack/pipelines/vantage/weekly-review-task-ledger";
import type { WeeklyReviewActor, WeeklyReviewQuery } from "../weekly-review-types";

type Entry = WeeklyReviewTaskLedger["entries"][number];
const statusLabel = (row: Record<string, unknown>): Entry["status"] => {
    switch (row.status) {
        case "completed":
            return row.assignee_type === "persona" ? "accepted" : "done";
        case "running":
            return "in_progress";
        case "submitted":
        case "blocked":
        case "failed":
            return row.status;
        default:
            return "to_do";
    }
};

export function packTaskLedger(
    rows: readonly Record<string, unknown>[],
    asOf: string
): WeeklyReviewTaskLedger {
    const ledger: WeeklyReviewTaskLedger = { asOf, entries: [], truncated: true };
    for (const row of rows.slice(0, TASK_LEDGER_MAX_ENTRIES)) {
        const entry = {
            taskId: String(row.id),
            briefId: String(row.brief_id),
            status: statusLabel(row),
        };
        ledger.entries.push(entry);
        if (Buffer.byteLength(JSON.stringify(ledger), "utf8") >= TASK_LEDGER_MAX_BYTES) {
            ledger.entries.pop();
            break;
        }
    }
    ledger.truncated = rows.length > ledger.entries.length;
    return ledger;
}

/** Read in the review's snapshot transaction. Titles, refs and results stay out of this background. */
export async function readTaskLedger(
    query: WeeklyReviewQuery,
    actor: WeeklyReviewActor,
    week: string,
    asOf: string
): Promise<WeeklyReviewTaskLedger> {
    const rows = await query(
        `SELECT t.id::text AS id, COALESCE(t.origin_review_id,p.review_id)::text AS brief_id,
                CASE WHEN t.status='running' AND (t.lease_until IS NULL OR t.lease_until<=$4::timestamptz)
                     THEN 'queued' ELSE t.status END AS status,
                t.assignee_type
         FROM pdr_ai_v2_vantage_v2_plans p
         JOIN pdr_ai_v2_vantage_weekly_review_runs r
             ON r.id=p.review_id AND r.company_id=p.company_id AND r.owner_id=p.owner_id
         JOIN pdr_ai_v2_vantage_v2_tasks t ON t.plan_id=p.id
         WHERE p.company_id=$1::bigint AND p.owner_id=$2 AND r.week_start<$3::date
           AND r.status='accepted' AND t.status<>'cancelled'
         ORDER BY (t.status='completed'),r.week_start DESC,t.id
         LIMIT $5`,
        [actor.companyId, actor.userId, week, asOf, TASK_LEDGER_MAX_ENTRIES + 1]
    );
    return packTaskLedger(rows, asOf);
}
