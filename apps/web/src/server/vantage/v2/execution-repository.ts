import { randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret } from "@launchstack/store/crypto";
import { z } from "zod";
import { weeklyReviewDatabase } from "../weekly-review-service";
import { inspectFrozenEvidence } from "../weekly-review-evidence-inspection";
import {
    WeeklyReviewConflict,
    type WeeklyReviewDatabase,
    type WeeklyReviewQuery,
} from "../weekly-review-types";
import { assertVantageV2Authority } from "./authority";
import { isTransientTaskAuthorityFailure, TASK_AUTHORITY_UNAVAILABLE } from "./authority-failure";
import { vantageV2Enabled } from "./enabled";
import {
    TASK_PROVIDER_UNAVAILABLE,
    TaskResultSchema,
    type TaskExecutionClaim,
    type VantageTaskResult,
} from "./execute";
import { loadSettings } from "./settings";

const SourcesSchema = z
    .object({
        inputSnapshot: z
            .object({
                sources: z.array(z.object({ ref: z.string(), text: z.string() }).passthrough()),
            })
            .passthrough(),
    })
    .passthrough();
const unavailable = () => new WeeklyReviewConflict("task_unavailable", 409);
export class TaskClaimRefused extends Error {
    constructor(readonly reason: string) {
        super(reason);
    }
}
export class TaskClaimDeferred extends Error {
    constructor() {
        super(TASK_AUTHORITY_UNAVAILABLE);
    }
}
const identity = (row: Record<string, unknown>) => ({
    companyId: String(row.company_id),
    userId: String(row.owner_id),
});
const evidenceReviewId = (row: Record<string, unknown>) =>
    typeof row.origin_review_id === "string" ? row.origin_review_id : String(row.review_id);
function ownerInput(row: Record<string, unknown>): TaskExecutionClaim["ownerInput"] {
    if (row.answer_ciphertext == null) return undefined;
    if (row.question_assignee_id !== row.assignee_id || Number(row.question_count) !== 1)
        throw unavailable();
    const aad = `vantage-v2-task:${String(row.company_id)}:${String(row.owner_id)}:${String(row.id)}`;
    // Older answered tasks cleared the encrypted question when they were queued.
    const question =
        row.question_ciphertext == null
            ? null
            : z
                  .string()
                  .trim()
                  .min(1)
                  .max(500)
                  .parse(
                      decryptSecret(z.string().parse(row.question_ciphertext), aad + ":question")
                  );
    const answer = z
        .string()
        .trim()
        .min(1)
        .max(2000)
        .parse(decryptSecret(z.string().parse(row.answer_ciphertext), aad + ":answer"));
    return { question, answer };
}

async function assertTaskEvidenceAuthority(query: WeeklyReviewQuery, row: Record<string, unknown>) {
    const actor = identity(row);
    const current = await assertVantageV2Authority(query, actor, String(row.review_id));
    if (row.origin_review_id === null || row.origin_review_id === undefined) return current;
    if (
        typeof row.origin_review_id !== "string" ||
        !z.string().uuid().safeParse(row.origin_review_id).success
    )
        throw unavailable();
    return assertVantageV2Authority(query, actor, row.origin_review_id);
}
export const VANTAGE_TASK_SWEEP_LIMITS = Object.freeze({
    batch: 20,
    automaticDispatches: 5,
    initialBackoffMs: 60_000,
    maximumBackoffMs: 16 * 60_000,
    deniedBackoffMs: 5 * 60_000,
    /** A fresh task's own wake (approval or heartbeat) gets this long before the sweep steps in. */
    firstWakeGraceMs: 5 * 60_000,
});
export const VANTAGE_TASK_AUTOMATIC_RETRY = "task_retrying_automatically";
export const VANTAGE_TASK_RETRY_EXHAUSTED = "task_retry_exhausted";

/**
 * Due for an automatic wake: queued, or running on an expired lease. A task that
 * has never been woken automatically waits out the first-wake grace, so the
 * sweep does not spend budget racing the approval's own wake. $1 is the grace.
 */
const dueForSweep = (t: string) => `(
    (${t}status='queued' AND ${t}next_dispatch_at<=clock_timestamp()-(CASE
        WHEN ${t}automatic_dispatches=0 AND ${t}reason IS NULL
        THEN $1::int ELSE 0 END*interval '1 millisecond'))
    OR (${t}status='running' AND ${t}lease_until<=clock_timestamp()
        AND ${t}next_dispatch_at<=clock_timestamp()))`;

export function automaticTaskDispatchBackoff(dispatches: number) {
    return Math.min(
        VANTAGE_TASK_SWEEP_LIMITS.maximumBackoffMs,
        VANTAGE_TASK_SWEEP_LIMITS.initialBackoffMs * 2 ** Math.max(0, dispatches)
    );
}

export function createTaskExecutionRepository(
    database: WeeklyReviewDatabase = weeklyReviewDatabase
) {
    const select =
        "SELECT t.*,p.review_id,p.company_id,p.owner_id,p.version AS plan_version,p.hash AS plan_hash,p.approved_version,p.approved_hash FROM pdr_ai_v2_vantage_v2_tasks t JOIN pdr_ai_v2_vantage_v2_plans p ON p.id=t.plan_id WHERE t.id=$1::uuid";
    async function locked(
        query: WeeklyReviewQuery,
        taskId: string,
        initial?: Record<string, unknown>
    ) {
        const observed = initial ?? (await query(select, [taskId]))[0];
        if (!observed || !vantageV2Enabled()) throw unavailable();
        // Match owner mutation order: V1 epoch/source guard before plan/task locks.
        await assertTaskEvidenceAuthority(query, observed);
        const rows = await query(select + " FOR UPDATE OF p,t", [taskId]);
        const row = rows[0];
        if (!row || !vantageV2Enabled()) throw unavailable();
        return row;
    }
    async function authorize(
        query: WeeklyReviewQuery,
        row: Record<string, unknown>,
        claim?: TaskExecutionClaim
    ) {
        if (
            row.approved_version === null ||
            Number(row.approved_version) !== Number(row.plan_version) ||
            row.approved_hash !== row.plan_hash
        )
            throw unavailable();
        if (row.assignee_type !== "persona") throw unavailable();
        const settings = await loadSettings(query, identity(row));
        if (!settings.personaIds.includes(String(row.assignee_id)))
            throw new WeeklyReviewConflict("task_assignee_invalid", 403);
        const persona = (
            await query(
                "SELECT role FROM pdr_ai_v2_collab_agent_persona WHERE id=$1 AND company_id=$2::bigint AND archived=false",
                [row.assignee_id, row.company_id]
            )
        )[0];
        if (!persona) throw new WeeklyReviewConflict("task_assignee_invalid", 403);
        if (claim) {
            if (
                row.status !== "running" ||
                row.plan_id !== claim.planId ||
                row.review_id !== claim.reviewId ||
                evidenceReviewId(row) !== (claim.originReviewId ?? claim.reviewId) ||
                row.claim_token !== claim.claimToken ||
                row.attempt_id !== claim.attemptId ||
                Number(row.plan_version) !== claim.planVersion ||
                row.plan_hash !== claim.planHash
            )
                throw unavailable();
            const live = await query("SELECT 1 WHERE $1::timestamptz>clock_timestamp()", [
                row.lease_until,
            ]);
            if (!live.length) throw unavailable();
        }
        const review = await assertTaskEvidenceAuthority(query, row);
        return { review, persona };
    }
    return {
        async dueAutomaticDispatches(): Promise<string[]> {
            if (!vantageV2Enabled()) return [];
            return database.transaction(async query => {
                const rows = await query(
                    `SELECT t.id FROM pdr_ai_v2_vantage_v2_tasks t
                     JOIN pdr_ai_v2_vantage_v2_plans p ON p.id=t.plan_id
                     WHERE t.assignee_type='persona'
                       AND p.approved_version=p.version AND p.approved_hash=p.hash
                       AND t.automatic_dispatches<$2
                       AND ${dueForSweep("t.")}
                     ORDER BY t.next_dispatch_at,t.id LIMIT $3`,
                    [
                        VANTAGE_TASK_SWEEP_LIMITS.firstWakeGraceMs,
                        VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches,
                        VANTAGE_TASK_SWEEP_LIMITS.batch,
                    ]
                );
                return rows.map(row => String(row.id));
            });
        },
        /**
         * Fail tasks whose automatic budget is spent and whose last automatic wake
         * never produced an outcome: still queued after its backoff (the wake was
         * lost), or running on an expired lease (the worker died). Without this they
         * stay non-terminal forever, since neither the sweep nor the heartbeat
         * picks them up again. A queued task with no reason is heartbeat-ready and
         * is left alone.
         */
        async exhaustAutomaticDispatches(): Promise<string[]> {
            if (!vantageV2Enabled()) return [];
            return database.transaction(async query => {
                const rows = await query(
                    `UPDATE pdr_ai_v2_vantage_v2_tasks t
                     SET status='failed',reason=$2,claim_token=NULL,lease_until=NULL,
                         result_ciphertext=NULL,version=t.version+1
                     FROM pdr_ai_v2_vantage_v2_plans p
                     WHERE p.id=t.plan_id AND t.assignee_type='persona'
                       AND p.approved_version=p.version AND p.approved_hash=p.hash
                       AND t.automatic_dispatches>=$1
                       AND t.next_dispatch_at<=clock_timestamp()
                       AND ((t.status='queued' AND t.reason IS NOT NULL) OR
                           (t.status='running' AND t.lease_until<=clock_timestamp()))
                     RETURNING t.id`,
                    [VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches, VANTAGE_TASK_RETRY_EXHAUSTED]
                );
                return rows.map(row => String(row.id));
            });
        },
        async reserveAutomaticDispatch(taskId: string): Promise<boolean> {
            if (!vantageV2Enabled()) return false;
            let observed: Record<string, unknown> | undefined;
            try {
                return await database.transaction(async query => {
                    await query("SET LOCAL lock_timeout='1000ms'");
                    await query("SET LOCAL statement_timeout='5000ms'");
                    observed = (await query(select, [taskId]))[0];
                    if (!observed) return false;
                    const row = await locked(query, taskId, observed);
                    if (!["queued", "running"].includes(String(row.status))) return false;
                    await authorize(query, row);
                    const backoffMs = automaticTaskDispatchBackoff(
                        Number(row.automatic_dispatches ?? 0)
                    );
                    const changed = await query(
                        `UPDATE pdr_ai_v2_vantage_v2_tasks
                         SET status='queued',reason=$3,claim_token=NULL,attempt_id=NULL,
                             lease_until=NULL,result_ciphertext=NULL,version=version+1,
                             automatic_dispatches=automatic_dispatches+1,
                             next_dispatch_at=clock_timestamp()+($4::int*interval '1 millisecond')
                         WHERE id=$2::uuid AND automatic_dispatches<$5
                           AND ${dueForSweep("")}
                         RETURNING id`,
                        [
                            VANTAGE_TASK_SWEEP_LIMITS.firstWakeGraceMs,
                            taskId,
                            VANTAGE_TASK_AUTOMATIC_RETRY,
                            backoffMs,
                            VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches,
                        ]
                    );
                    return changed.length === 1;
                });
            } catch (error) {
                if (error instanceof WeeklyReviewConflict) {
                    // Move denied candidates behind other due work. Match the
                    // observation so a concurrent owner action or claim wins.
                    const denied = observed;
                    if (denied)
                        await database.transaction(query =>
                            query(
                                `UPDATE pdr_ai_v2_vantage_v2_tasks
                                 SET next_dispatch_at=clock_timestamp()+($5::int*interval '1 millisecond')
                                 WHERE id=$1::uuid AND plan_id=$2::uuid AND version=$3
                                   AND automatic_dispatches=$4 AND next_dispatch_at<=clock_timestamp()
                                   AND (status='queued' OR
                                       (status='running' AND lease_until<=clock_timestamp()))`,
                                [
                                    taskId,
                                    denied.plan_id,
                                    denied.version,
                                    denied.automatic_dispatches ?? 0,
                                    VANTAGE_TASK_SWEEP_LIMITS.deniedBackoffMs,
                                ]
                            ).then(() => undefined)
                        );
                    return false;
                }
                throw error;
            }
        },
        async assertInTransaction(query: WeeklyReviewQuery, claim: TaskExecutionClaim) {
            const row = await locked(query, claim.taskId);
            await authorize(query, row, claim);
        },
        async claim(
            taskId: string,
            expected?: { companyId: string; ownerId: string; personaId: string }
        ): Promise<TaskExecutionClaim | null> {
            let observed: Record<string, unknown> | undefined;
            try {
                return await database.transaction(async query => {
                    observed = (await query(select, [taskId]))[0];
                    if (!observed) return null;
                    const matches = (candidate: Record<string, unknown>) =>
                        !expected ||
                        (String(candidate.company_id) === expected.companyId &&
                            String(candidate.owner_id) === expected.ownerId &&
                            String(candidate.assignee_id) === expected.personaId);
                    if (!matches(observed)) return null;
                    const row = await locked(query, taskId, observed);
                    if (!matches(row)) {
                        observed = undefined;
                        return null;
                    }
                    // Expired attempts re-enter this path only after a guarded manual or sweep wake.
                    if (row.status !== "queued") return null;
                    const { persona } = await authorize(query, row);
                    const task = z
                        .object({ title: z.string(), description: z.string() })
                        .passthrough()
                        .parse(
                            JSON.parse(
                                decryptSecret(
                                    String(row.ciphertext),
                                    `vantage-v2-task:${String(row.company_id)}:${String(row.owner_id)}:${taskId}`
                                )
                            )
                        );
                    delete task.question;
                    const claimToken = randomUUID();
                    const attemptId = randomUUID();
                    const updated = await query(
                        "UPDATE pdr_ai_v2_vantage_v2_tasks SET status='running',reason=NULL,claim_token=$2::uuid,attempt_id=$3::uuid,lease_until=clock_timestamp()+interval '3 minutes',next_dispatch_at=clock_timestamp()+interval '3 minutes',attempt=attempt+1,version=version+1 WHERE id=$1::uuid AND status='queued' RETURNING lease_until",
                        [taskId, claimToken, attemptId]
                    );
                    if (!updated[0]) return null;
                    return {
                        taskId,
                        planId: String(row.plan_id),
                        reviewId: String(row.review_id),
                        ...(typeof row.origin_review_id === "string"
                            ? { originReviewId: row.origin_review_id }
                            : {}),
                        companyId: String(row.company_id),
                        ownerId: String(row.owner_id),
                        claimToken,
                        attemptId,
                        planVersion: Number(row.plan_version),
                        planHash: String(row.plan_hash),
                        deadlineAt: new Date(String(updated[0].lease_until)).getTime(),
                        instructions: JSON.stringify(task),
                        personaRole: String(persona.role),
                        ...(Number(row.question_count) > 0 ? { ownerQuestionUsed: true } : {}),
                        ownerInput: ownerInput(row),
                    };
                });
            } catch (error) {
                if (isTransientTaskAuthorityFailure(error)) {
                    if (observed?.status === "queued" && observed.assignee_type === "persona") {
                        await database.transaction(query =>
                            query(
                                `UPDATE pdr_ai_v2_vantage_v2_tasks
                                 SET next_dispatch_at=GREATEST(next_dispatch_at,clock_timestamp()+interval '1 minute')
                                 WHERE id=$1::uuid AND version=$2 AND status='queued'`,
                                [taskId, observed!.version]
                            )
                        );
                    }
                    throw new TaskClaimDeferred();
                }
                if (!(error instanceof WeeklyReviewConflict)) throw error;
                if (observed?.status !== "queued" || observed.assignee_type !== "persona")
                    return null;
                const {
                    plan_id,
                    plan_version,
                    plan_hash,
                    approved_version,
                    approved_hash,
                    version,
                } = observed;
                // Lock the observed approval before the task update, in owner-edit order.
                const receipt = await database.transaction(query =>
                    query(
                        `WITH refused AS (
                         UPDATE pdr_ai_v2_vantage_v2_tasks
                         SET status='blocked',reason='task_authority_revoked',attempt=attempt+1,
                             attempt_id=$2::uuid,claim_token=NULL,lease_until=NULL,version=version+1
                         WHERE id=$1::uuid AND version=$3 AND status='queued' AND assignee_type='persona'
                           AND plan_id IN (
                               SELECT id FROM pdr_ai_v2_vantage_v2_plans
                               WHERE id=$4::uuid AND version=$5 AND hash=$6
                                 AND approved_version IS NOT DISTINCT FROM $7::int
                                 AND approved_hash IS NOT DISTINCT FROM $8::text
                               FOR UPDATE
                           )
                         RETURNING id,attempt_id
                         )
                         INSERT INTO pdr_ai_v2_vantage_v2_task_claim_refusals(task_id,attempt_id,reason)
                         SELECT id,attempt_id,$9 FROM refused RETURNING attempt_id`,
                        [
                            taskId,
                            randomUUID(),
                            version,
                            plan_id,
                            plan_version,
                            plan_hash,
                            approved_version,
                            approved_hash,
                            error.code,
                        ]
                    )
                );
                if (receipt.length) throw new TaskClaimRefused(error.code);
                return null;
            }
        },
        async pauseForInput(claim: TaskExecutionClaim, question: string) {
            const parsed = z.string().trim().min(1).max(500).parse(question);
            await database.transaction(async query => {
                const row = await locked(query, claim.taskId);
                await authorize(query, row, claim);
                const ciphertext = encryptSecret(
                    parsed,
                    `vantage-v2-task:${claim.companyId}:${claim.ownerId}:${claim.taskId}:question`
                ).ciphertext;
                const updated = await query(
                    `UPDATE pdr_ai_v2_vantage_v2_tasks SET status='waiting_input',question_ciphertext=$3,question_count=question_count+1,question_assignee_id=assignee_id,answer_ciphertext=NULL,claim_token=NULL,lease_until=NULL,version=version+1
                     WHERE id=$1::uuid AND claim_token=$2::uuid AND attempt_id=$4::uuid AND lease_until>clock_timestamp() AND question_count<1 RETURNING id`,
                    [claim.taskId, claim.claimToken, ciphertext, claim.attemptId]
                );
                if (!updated.length) throw unavailable();
            });
        },
        async inspect(claim: TaskExecutionClaim) {
            return database.transaction(async query => {
                const row = await locked(query, claim.taskId);
                const { review } = await authorize(query, row, claim);
                const sources = SourcesSchema.parse(review.evidence).inputSnapshot.sources.map(
                    source => inspectFrozenEvidence(review.evidence, source.ref)
                );
                return { brief: review.report, sources };
            });
        },
        async commit(claim: TaskExecutionClaim, result: VantageTaskResult) {
            return database.transaction(async query => {
                const row = await locked(query, claim.taskId);
                const { review } = await authorize(query, row, claim);
                const parsed = TaskResultSchema.parse(result);
                const refs = new Set(
                    SourcesSchema.parse(review.evidence).inputSnapshot.sources.map(
                        source => source.ref
                    )
                );
                if (parsed.claims.some(item => item.refs.some(ref => !refs.has(ref))))
                    throw unavailable();
                const ciphertext = encryptSecret(
                    JSON.stringify(parsed),
                    `vantage-v2-task:${claim.companyId}:${claim.ownerId}:${claim.taskId}:result`
                ).ciphertext;
                const updated = await query(
                    "UPDATE pdr_ai_v2_vantage_v2_tasks SET status='submitted',result_ciphertext=$3,claim_token=NULL,lease_until=NULL,version=version+1 WHERE id=$1::uuid AND claim_token=$2::uuid AND attempt_id=$4::uuid AND lease_until>clock_timestamp() RETURNING id",
                    [claim.taskId, claim.claimToken, ciphertext, claim.attemptId]
                );
                if (!updated.length) throw unavailable();
            });
        },
        async fail(claim: TaskExecutionClaim, reason: string) {
            if (reason === TASK_AUTHORITY_UNAVAILABLE) {
                await database.transaction(query =>
                    query(
                        `UPDATE pdr_ai_v2_vantage_v2_tasks
                         SET status=CASE WHEN automatic_dispatches<$4 THEN 'queued' ELSE 'failed' END,
                             reason=CASE WHEN automatic_dispatches<$4 THEN NULL ELSE $5 END,
                             claim_token=NULL,lease_until=NULL,version=version+1,
                             next_dispatch_at=clock_timestamp()+interval '1 minute',
                             automatic_dispatches=LEAST(automatic_dispatches+1,$4::int)
                         WHERE id=$1::uuid AND claim_token=$2::uuid AND attempt_id=$3::uuid`,
                        [
                            claim.taskId,
                            claim.claimToken,
                            claim.attemptId,
                            VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches,
                            reason,
                        ]
                    )
                );
                return;
            }
            if (reason === TASK_PROVIDER_UNAVAILABLE) {
                // Transient provider failure: queue for the sweep, which spends one
                // automatic dispatch per re-wake. A non-null reason keeps the
                // heartbeat off it so the budget is the only path back. At the cap it
                // is final.
                await database.transaction(query =>
                    query(
                        `UPDATE pdr_ai_v2_vantage_v2_tasks
                         SET status=CASE WHEN automatic_dispatches<$4 THEN 'queued' ELSE 'failed' END,
                             reason=$5,claim_token=NULL,lease_until=NULL,version=version+1,
                             next_dispatch_at=clock_timestamp()+($6::int*interval '1 millisecond')
                         WHERE id=$1::uuid AND claim_token=$2::uuid AND attempt_id=$3::uuid`,
                        [
                            claim.taskId,
                            claim.claimToken,
                            claim.attemptId,
                            VANTAGE_TASK_SWEEP_LIMITS.automaticDispatches,
                            reason,
                            VANTAGE_TASK_SWEEP_LIMITS.initialBackoffMs,
                        ]
                    )
                );
                return;
            }
            await database.transaction(query =>
                query(
                    "UPDATE pdr_ai_v2_vantage_v2_tasks SET status=$5,reason=$3,claim_token=NULL,lease_until=NULL,version=version+1 WHERE id=$1::uuid AND claim_token=$2::uuid AND attempt_id=$4::uuid",
                    [
                        claim.taskId,
                        claim.claimToken,
                        reason,
                        claim.attemptId,
                        reason === "task_authority_revoked" ? "blocked" : "failed",
                    ]
                ).then(() => undefined)
            );
        },
    };
}
