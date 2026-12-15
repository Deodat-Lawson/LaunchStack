import { decryptSecret } from "@launchstack/store/crypto";
import { resolveMemberContext } from "~/lib/require-workspace-context";
import { betaAppsOn } from "~/server/beta-apps";
import { weeklyReviewDatabase } from "../weekly-review-service";
import {
    WeeklyReviewConflict,
    type WeeklyReviewDatabase,
    type WeeklyReviewQuery,
} from "../weekly-review-types";
import { assertVantageV2Authority } from "./authority";
import { vantageV2Enabled } from "./enabled";
import { loadSettings, eligiblePersonas } from "./settings";
import { taskAAD } from "./repository";

export interface VantageAgentIdentity {
    companyId: string;
    ownerId: string;
    personaId: string;
}
export interface VantageAgentStatus {
    lastHeartbeat: string | null;
    currentTask: { id: string; title: string; status: string } | null;
    currentTasks: { id: string; title: string; status: string }[];
    queue: { id: string; title: string; status: string }[];
    recentOutcomes: { id: string; title: string; status: string }[];
}

const readyTask =
    "t.status='queued' AND t.reason IS NULL AND t.next_dispatch_at<=clock_timestamp()";

export function createHeartbeatRepository(database: WeeklyReviewDatabase = weeklyReviewDatabase) {
    async function verify(query: WeeklyReviewQuery, identity: VantageAgentIdentity) {
        if (!vantageV2Enabled() || !query.executor) return false;
        const company = BigInt(identity.companyId);
        const context = await resolveMemberContext(identity.ownerId, company, query.executor);
        if (
            !context?.can("documents.read") ||
            !context.can("documents.edit") ||
            !(await betaAppsOn(company, query.executor))
        )
            return false;
        const actor = { companyId: identity.companyId, userId: identity.ownerId };
        const settings = await loadSettings(query, actor);
        return (
            settings.personaIds.includes(identity.personaId) &&
            (await eligiblePersonas(query, actor)).some(
                persona => String(persona.id) === identity.personaId
            )
        );
    }
    async function tasks(
        query: WeeklyReviewQuery,
        identity: VantageAgentIdentity,
        purpose: "schedule" | "execute" | "status"
    ) {
        if (!(await verify(query, identity))) {
            if (purpose === "schedule") return [];
            throw new WeeklyReviewConflict("task_assignee_invalid", 403);
        }
        const rows = await query(
            `SELECT t.id,t.status,t.ciphertext,t.origin_review_id,t.lease_until,p.review_id,
                    r.week_start::text AS task_age,EXTRACT(EPOCH FROM t.outcome_at) AS outcome_epoch,
                    (${readyTask}) AS ready
             FROM pdr_ai_v2_vantage_v2_tasks t
             JOIN pdr_ai_v2_vantage_v2_plans p ON p.id=t.plan_id
             JOIN pdr_ai_v2_vantage_weekly_review_runs r ON r.id=p.review_id
             WHERE p.company_id=$1::bigint AND p.owner_id=$2 AND t.assignee_id=$3 AND t.assignee_type='persona'
               AND p.approved_version=p.version AND p.approved_hash=p.hash
               ${purpose === "status" ? "" : `AND ${readyTask}`}
             ORDER BY r.week_start DESC,t.id`,
            [identity.companyId, identity.ownerId, identity.personaId]
        );
        const visible = [];
        const actor = { companyId: identity.companyId, userId: identity.ownerId };
        const reviewGrants = new Map<string, boolean>();
        async function canAccessReview(reviewId: string) {
            const cached = reviewGrants.get(reviewId);
            if (cached !== undefined) return cached;
            let allowed = true;
            try {
                await assertVantageV2Authority(
                    query,
                    actor,
                    reviewId,
                    purpose === "status" ? "read" : "decision"
                );
            } catch (error) {
                if (!(error instanceof WeeklyReviewConflict)) throw error;
                allowed = false;
            }
            reviewGrants.set(reviewId, allowed);
            return allowed;
        }
        for (const row of rows) {
            if (!(await canAccessReview(String(row.review_id)))) continue;
            if (
                row.origin_review_id != null &&
                (typeof row.origin_review_id !== "string" ||
                    !(await canAccessReview(row.origin_review_id)))
            )
                continue;
            const payload = JSON.parse(
                decryptSecret(String(row.ciphertext), taskAAD(actor, String(row.id)))
            ) as { title?: unknown; priority?: unknown };
            if (
                typeof payload.title !== "string" ||
                !["high", "medium", "low"].includes(String(payload.priority))
            )
                continue;
            visible.push({
                id: String(row.id),
                title: payload.title,
                status: String(row.status),
                priority: String(payload.priority),
                age: String(row.task_age),
                outcomeAt: row.outcome_epoch == null ? -Infinity : Number(row.outcome_epoch),
                ready: row.ready === true,
                live:
                    (row.lease_until instanceof Date
                        ? row.lease_until.getTime()
                        : typeof row.lease_until === "string"
                          ? Date.parse(row.lease_until)
                          : 0) > Date.now(),
            });
            if (purpose === "schedule") break;
        }
        const priorities: Record<string, number> = { high: 0, medium: 1, low: 2 };
        return visible.sort(
            (a, b) =>
                priorities[a.priority]! - priorities[b.priority]! ||
                a.age.localeCompare(b.age) ||
                a.id.localeCompare(b.id)
        );
    }
    return {
        verifyIdentity: (identity: VantageAgentIdentity) =>
            database.transaction(query => verify(query, identity)),
        readyTaskIds: (identity: VantageAgentIdentity) =>
            database.transaction(async query =>
                (await tasks(query, identity, "execute")).map(task => task.id)
            ),
        async readyAgents(): Promise<VantageAgentIdentity[]> {
            if (!vantageV2Enabled()) return [];
            const candidates = await database.transaction(async query =>
                (
                    await query(
                        `SELECT DISTINCT p.company_id,p.owner_id,t.assignee_id FROM pdr_ai_v2_vantage_v2_tasks t
                 JOIN pdr_ai_v2_vantage_v2_plans p ON p.id=t.plan_id
                 WHERE ${readyTask} AND t.assignee_type='persona'
                   AND p.approved_version=p.version AND p.approved_hash=p.hash`
                    )
                ).map(row => ({
                    companyId: String(row.company_id),
                    ownerId: String(row.owner_id),
                    personaId: String(row.assignee_id),
                }))
            );
            const eligible = [];
            for (const identity of candidates) {
                if (
                    await database.transaction(
                        async q => (await tasks(q, identity, "schedule")).length > 0
                    )
                )
                    eligible.push(identity);
            }
            return eligible;
        },
        recordHeartbeat: (identity: VantageAgentIdentity) =>
            database.transaction(async query => {
                if (!(await verify(query, identity)))
                    throw new WeeklyReviewConflict("task_assignee_invalid", 403);
                await query(
                    `INSERT INTO pdr_ai_v2_vantage_v2_heartbeats(company_id,owner_id,persona_id,last_heartbeat) VALUES($1::bigint,$2,$3,clock_timestamp()) ON CONFLICT(company_id,owner_id,persona_id) DO UPDATE SET last_heartbeat=EXCLUDED.last_heartbeat`,
                    [identity.companyId, identity.ownerId, identity.personaId]
                );
            }),
        status: (identity: VantageAgentIdentity): Promise<VantageAgentStatus> =>
            database.transaction(async query => {
                const visible = await tasks(query, identity, "status");
                const row = (
                    await query(
                        `SELECT last_heartbeat FROM pdr_ai_v2_vantage_v2_heartbeats WHERE company_id=$1::bigint AND owner_id=$2 AND persona_id=$3`,
                        [identity.companyId, identity.ownerId, identity.personaId]
                    )
                )[0];
                const project = ({ id, title, status }: (typeof visible)[number]) => ({
                    id,
                    title,
                    status,
                });
                const running = visible
                    .filter(task => task.status === "running" && task.live)
                    .map(project);
                return {
                    lastHeartbeat: row ? new Date(String(row.last_heartbeat)).toISOString() : null,
                    currentTask: running[0] ?? null,
                    currentTasks: running,
                    queue: visible.filter(task => task.ready).map(project),
                    recentOutcomes: [...visible]
                        .sort((a, b) => b.outcomeAt - a.outcomeAt || a.id.localeCompare(b.id))
                        .filter(task =>
                            [
                                "submitted",
                                "completed",
                                "cancelled",
                                "failed",
                                "blocked",
                                "waiting_input",
                            ].includes(task.status)
                        )
                        .slice(0, 10)
                        .map(project),
                };
            }),
    };
}
