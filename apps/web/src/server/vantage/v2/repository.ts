import { z } from "zod";
import { TaskResultSchema } from "./execute";
import { createHash, randomUUID } from "node:crypto";
import { encryptSecret, decryptSecret } from "@launchstack/store/crypto";
import {
    WeeklyReviewConflict,
    type WeeklyReviewActor,
    type WeeklyReviewQuery,
    type WeeklyReviewDatabase,
} from "../weekly-review-types";
import {
    type VantagePlan,
    type VantageTask,
    type VantageCarryover,
    type VantageCarryoverSelection,
    TaskPatch,
    ActionInput,
    CarryoverInput,
} from "./contracts";
import { assertVantageV2Authority } from "./authority";
import { eligiblePersonas, loadSettings } from "./settings";
export const planAAD = (a: WeeklyReviewActor, id: string) =>
    "vantage-v2-plan:" + a.companyId + ":" + a.userId + ":" + id;
export const taskAAD = (a: WeeklyReviewActor, id: string) =>
    "vantage-v2-task:" + a.companyId + ":" + a.userId + ":" + id;
export const planHash = (
    tasks: VantageTask[],
    includedCarryover: VantageCarryoverSelection[] = []
) =>
    createHash("sha256")
        .update(
            JSON.stringify(
                [...tasks, ...includedCarryover.map(item => item.task)]
                    .sort((a, b) => a.id.localeCompare(b.id))
                    .map(
                        ({
                            id,
                            topicId,
                            parentId,
                            title,
                            description,
                            acceptanceCriterion,
                            workType,
                            priority,
                            assigneeType,
                            assigneeId,
                            refs,
                            provenance,
                            originReviewId,
                            originPlanId,
                        }) => ({
                            id,
                            topicId,
                            parentId,
                            title,
                            description,
                            acceptanceCriterion,
                            workType,
                            priority,
                            assigneeType,
                            assigneeId,
                            refs,
                            provenance,
                            ...(originReviewId ? { originReviewId } : {}),
                            ...(originPlanId ? { originPlanId } : {}),
                        })
                    )
            )
        )
        .digest("hex");
function resultProjection(ciphertext: string, aad: string) {
    const text = decryptSecret(ciphertext, aad);
    try {
        const parsed = TaskResultSchema.safeParse(JSON.parse(text));
        return parsed.success
            ? { result: parsed.data.summary, structuredResult: parsed.data }
            : { result: text };
    } catch {
        return { result: text };
    }
}
function isPlanApproved(plan: VantagePlan) {
    return plan.approvedVersion === plan.version && plan.approvedHash === plan.hash;
}
export function createVantageV2Repository(db: WeeklyReviewDatabase) {
    async function planFor(
        q: WeeklyReviewQuery,
        a: WeeklyReviewActor,
        reviewId: string,
        lock = false,
        authorizeSelections = true,
        authorizedReviews?: Map<string, Awaited<ReturnType<typeof assertVantageV2Authority>>>
    ): Promise<VantagePlan | null> {
        const rows = await q(
            "SELECT * FROM pdr_ai_v2_vantage_v2_plans WHERE review_id=$1::uuid AND company_id=$2::bigint AND owner_id=$3" +
                (lock ? " FOR UPDATE" : ""),
            [reviewId, a.companyId, a.userId]
        );
        if (!rows[0]) return null;
        const r = rows[0];
        const p: VantagePlan = {
            ...(JSON.parse(
                decryptSecret(String(r.ciphertext), planAAD(a, String(r.id)))
            ) as VantagePlan),
            version: Number(r.version),
            hash: String(r.hash),
            approvedVersion: r.approved_version === null ? null : Number(r.approved_version),
            approvedHash: r.approved_hash === null ? null : z.string().parse(r.approved_hash),
        };
        const ts = await q(
            "SELECT * FROM pdr_ai_v2_vantage_v2_tasks WHERE plan_id=$1::uuid ORDER BY id",
            [r.id]
        );
        p.tasks = ts.map(t => ({
            ...(JSON.parse(
                decryptSecret(String(t.ciphertext), taskAAD(a, String(t.id)))
            ) as VantageTask),
            // Old approvals left owner work proposed. Preserve the original task
            // version and ciphertext until the owner takes an action.
            status:
                t.status === "proposed" &&
                t.assignee_type === "owner" &&
                t.assignee_id === a.userId &&
                isPlanApproved(p)
                    ? "todo"
                    : (t.status as VantageTask["status"]),
            version: Number(t.version),
            ...(t.attempt_id
                ? {
                      latestAttempt: {
                          id: z.string().parse(t.attempt_id),
                          number: Number(t.attempt),
                          status: t.status as VantageTask["status"],
                          reason: typeof t.reason === "string" ? t.reason : undefined,
                          leaseUntil: t.lease_until
                              ? new Date(t.lease_until as string).toISOString()
                              : null,
                      },
                  }
                : {}),
            ...(t.reason ? { reason: z.string().parse(t.reason) } : {}),
            question: undefined,
            ...(t.status === "waiting_input" && t.question_ciphertext
                ? {
                      question: decryptSecret(
                          z.string().parse(t.question_ciphertext),
                          taskAAD(a, String(t.id)) + ":question"
                      ),
                  }
                : {}),
            ...(t.result_ciphertext
                ? resultProjection(
                      z.string().parse(t.result_ciphertext),
                      taskAAD(a, String(t.id)) + ":result"
                  )
                : {}),
        }));
        for (const origin of new Set(p.tasks.map(task => task.originReviewId).filter(Boolean))) {
            if (origin !== reviewId) {
                const review = await assertVantageV2Authority(q, a, origin!, "read");
                authorizedReviews?.set(origin!, review);
            }
        }
        if (authorizeSelections)
            for (const item of p.includedCarryover ?? [])
                await authorizeCarryoverSelection(q, a, item);
        return p;
    }
    async function authorizeCarryoverSelection(
        q: WeeklyReviewQuery,
        a: WeeklyReviewActor,
        item: VantageCarryoverSelection
    ) {
        for (const reviewId of new Set([
            item.sourceReviewId,
            item.task.originReviewId ?? item.sourceReviewId,
        ]))
            await assertVantageV2Authority(q, a, reviewId, "read");
    }
    async function partitionSelections(q: WeeklyReviewQuery, a: WeeklyReviewActor, p: VantagePlan) {
        const visible: VantageCarryoverSelection[] = [];
        const hidden: VantageCarryoverSelection[] = [];
        for (const item of p.includedCarryover ?? []) {
            try {
                await authorizeCarryoverSelection(q, a, item);
                visible.push(item);
            } catch (error) {
                if (!(error instanceof WeeklyReviewConflict) || error.status >= 500) throw error;
                hidden.push(item);
            }
        }
        return { visible, hidden };
    }
    async function saveTask(
        q: WeeklyReviewQuery,
        a: WeeklyReviewActor,
        p: VantagePlan,
        t: VantageTask
    ) {
        await q(
            "INSERT INTO pdr_ai_v2_vantage_v2_tasks(id,plan_id,topic_id,parent_id,assignee_type,assignee_id,status,version,ciphertext) VALUES($1::uuid,$2::uuid,$3,$4::uuid,$5,$6,$7,$8,$9) ON CONFLICT(id) DO UPDATE SET assignee_type=EXCLUDED.assignee_type,assignee_id=EXCLUDED.assignee_id,status=EXCLUDED.status,version=EXCLUDED.version,ciphertext=EXCLUDED.ciphertext",
            [
                t.id,
                p.id,
                t.topicId,
                t.parentId,
                t.assigneeType,
                t.assigneeId,
                t.status,
                t.version,
                encryptSecret(JSON.stringify({ ...t, question: undefined }), taskAAD(a, t.id))
                    .ciphertext,
            ]
        );
    }
    async function selected(q: WeeklyReviewQuery, a: WeeklyReviewActor, tasks: VantageTask[]) {
        const settings = await loadSettings(q, a);
        const personas = await eligiblePersonas(q, a);
        for (const t of tasks) {
            if (
                t.assigneeType === "persona" &&
                !["analysis", "comparison", "draft"].includes(t.workType ?? "")
            )
                throw new WeeklyReviewConflict("task_read_only_work_required", 400);
            if (
                t.assigneeType === "owner"
                    ? t.assigneeId !== a.userId
                    : !settings.personaIds.includes(t.assigneeId) ||
                      !personas.some(p => p.id === t.assigneeId)
            )
                throw new WeeklyReviewConflict("task_assignee_invalid", 400);
        }
    }
    async function carryoverFor(
        q: WeeklyReviewQuery,
        a: WeeklyReviewActor,
        reviewId: string,
        included: VantageCarryoverSelection[] = []
    ): Promise<(VantageCarryover & { topicTitle?: string })[]> {
        const rows = await q(
            `SELECT p.review_id,r.week_start::text AS source_week
             FROM pdr_ai_v2_vantage_v2_plans p
             JOIN pdr_ai_v2_vantage_weekly_review_runs r ON r.id=p.review_id
             JOIN pdr_ai_v2_vantage_weekly_review_runs current ON current.id=$1::uuid
             WHERE p.company_id=$2::bigint AND p.owner_id=$3
               AND current.company_id=p.company_id AND current.owner_id=p.owner_id
               AND r.week_start<current.week_start
               AND EXISTS (SELECT 1 FROM pdr_ai_v2_vantage_v2_tasks t
                           WHERE t.plan_id=p.id AND t.status NOT IN ('completed','cancelled'))
             ORDER BY r.week_start DESC,p.id LIMIT 24`,
            [reviewId, a.companyId, a.userId]
        );
        const items: (VantageCarryover & { topicTitle?: string })[] = [];
        for (const row of rows) {
            const sourceReviewId = String(row.review_id);
            const authorizedReviews = new Map<
                string,
                Awaited<ReturnType<typeof assertVantageV2Authority>>
            >();
            try {
                const review = await assertVantageV2Authority(q, a, sourceReviewId, "read");
                authorizedReviews.set(sourceReviewId, review);
            } catch (error) {
                if (error instanceof WeeklyReviewConflict) continue;
                throw error;
            }
            let source: VantagePlan | null;
            try {
                source = await planFor(q, a, sourceReviewId, false, true, authorizedReviews);
            } catch (error) {
                if (error instanceof WeeklyReviewConflict) continue;
                throw error;
            }
            if (!source) continue;
            for (const task of source.tasks) {
                if (["completed", "cancelled"].includes(task.status)) continue;
                const review = authorizedReviews.get(task.originReviewId ?? sourceReviewId);
                const title = review?.report?.topics?.find(
                    topic => topic.id === task.topicId
                )?.title;
                items.push({
                    task,
                    sourcePlanId: source.id,
                    sourceReviewId,
                    sourceWeek: String(row.source_week),
                    ...(typeof title === "string" ? { topicTitle: title } : {}),
                    included: included.some(item => item.taskId === task.id),
                });
                if (items.length >= 40) return items;
            }
        }
        return items;
    }
    async function savePlan(q: WeeklyReviewQuery, a: WeeklyReviewActor, p: VantagePlan) {
        await q(
            "UPDATE pdr_ai_v2_vantage_v2_plans SET version=$2,hash=$3,approved_version=$4,approved_hash=$5,ciphertext=$6 WHERE id=$1::uuid",
            [
                p.id,
                p.version,
                p.hash,
                p.approvedVersion,
                p.approvedHash,
                encryptSecret(JSON.stringify({ ...p, tasks: [] }), planAAD(a, p.id)).ciphertext,
            ]
        );
    }
    async function mutate(
        a: WeeklyReviewActor,
        id: string,
        expected: number,
        work: (q: WeeklyReviewQuery, p: VantagePlan, t: VantageTask) => Promise<boolean>,
        preserveUnavailableSelections = false
    ) {
        return db.transaction(async q => {
            await q("SET LOCAL lock_timeout='1000ms'");
            await q("SET LOCAL statement_timeout='5000ms'");
            const rows = await q(
                "SELECT p.review_id FROM pdr_ai_v2_vantage_v2_tasks t JOIN pdr_ai_v2_vantage_v2_plans p ON p.id=t.plan_id WHERE t.id=$1::uuid AND p.company_id=$2::bigint AND p.owner_id=$3",
                [id, a.companyId, a.userId]
            );
            if (!rows[0]) throw new WeeklyReviewConflict("task_unavailable", 404);
            const reviewId = String(rows[0].review_id);
            await assertVantageV2Authority(q, a, reviewId);
            const p = await planFor(q, a, reviewId, true, !preserveUnavailableSelections);
            const selections =
                p && preserveUnavailableSelections ? await partitionSelections(q, a, p) : null;
            if (p && isPlanApproved(p) && selections?.hidden.length)
                throw new WeeklyReviewConflict("task_unavailable", 403);
            const t = p?.tasks.find(t => t.id === id);
            if (!p || !t) throw new WeeklyReviewConflict("task_unavailable", 404);
            if (t.version !== expected) throw new WeeklyReviewConflict("task_version_conflict");
            const edited = await work(q, p, t);
            if (edited) {
                p.version++;
                p.hash = planHash(p.tasks, p.includedCarryover);
                p.approvedVersion = null;
                p.approvedHash = null;
                for (const active of p.tasks)
                    if (["todo", "queued", "running", "waiting_input"].includes(active.status)) {
                        active.status = "proposed";
                        active.version++;
                        delete active.question;
                        delete active.result;
                        delete active.structuredResult;
                        delete active.reason;
                        delete active.latestAttempt;
                        await saveTask(q, a, p, active);
                    }
                await q(
                    "UPDATE pdr_ai_v2_vantage_v2_tasks SET claim_token=NULL,lease_until=NULL,attempt_id=NULL,result_ciphertext=NULL,reason=NULL,question_ciphertext=NULL,answer_ciphertext=NULL,question_assignee_id=NULL WHERE plan_id=$1::uuid AND status='proposed'",
                    [p.id]
                );
                await savePlan(q, a, p);
            }
            return { plan: selections ? { ...p, includedCarryover: selections.visible } : p };
        });
    }
    return {
        get(a: WeeklyReviewActor, id: string) {
            return db.transaction(async q => {
                await assertVantageV2Authority(q, a, id, "read");
                const authorizedReviews = new Map<
                    string,
                    Awaited<ReturnType<typeof assertVantageV2Authority>>
                >();
                const plan = await planFor(q, a, id, false, false, authorizedReviews);
                let unavailableCarryoverCount = 0;
                if (plan?.includedCarryover) {
                    const { visible, hidden } = await partitionSelections(q, a, plan);
                    unavailableCarryoverCount = hidden.length;
                    plan.includedCarryover = visible;
                }
                const origins = [
                    ...new Set(
                        plan?.tasks.flatMap(task =>
                            task.originReviewId ? [task.originReviewId] : []
                        ) ?? []
                    ),
                ];
                let projectedPlan = plan;
                if (plan && origins.length) {
                    const weeks = await q(
                        `SELECT id, week_start::text AS origin_week
                         FROM pdr_ai_v2_vantage_weekly_review_runs
                         WHERE id=ANY($1::uuid[]) AND company_id=$2::bigint AND owner_id=$3`,
                        [origins, a.companyId, a.userId]
                    );
                    const byId = new Map(
                        weeks.map(row => [String(row.id), String(row.origin_week)])
                    );
                    projectedPlan = {
                        ...plan,
                        tasks: plan.tasks.map(task => ({
                            ...task,
                            ...(task.originReviewId && byId.has(task.originReviewId)
                                ? { originWeek: byId.get(task.originReviewId) }
                                : {}),
                            ...(task.originReviewId
                                ? {
                                      originTopicTitle: authorizedReviews
                                          .get(task.originReviewId)
                                          ?.report?.topics?.find(topic => topic.id === task.topicId)
                                          ?.title,
                                  }
                                : {}),
                        })),
                    };
                }
                return {
                    plan: projectedPlan,
                    carryover: await carryoverFor(q, a, id, plan?.includedCarryover),
                    unavailableCarryoverCount,
                };
            });
        },
        includeCarryover(a: WeeklyReviewActor, reviewId: string, input: unknown) {
            const change = CarryoverInput.parse(input);
            if ("taskIds" in change && new Set(change.taskIds).size !== change.taskIds.length)
                throw new WeeklyReviewConflict("task_duplicate", 400);
            return db.transaction(async q => {
                await assertVantageV2Authority(q, a, reviewId);
                const p = await planFor(q, a, reviewId, true, false);
                if (!p) throw new WeeklyReviewConflict("plan_unavailable", 404);
                if (p.version !== change.expectedVersion)
                    throw new WeeklyReviewConflict("plan_version_conflict");
                if (isPlanApproved(p)) throw new WeeklyReviewConflict("plan_already_approved");
                const available = await carryoverFor(q, a, reviewId);
                const { visible, hidden } = await partitionSelections(q, a, p);
                const selected = new Map(visible.map(item => [item.taskId, item]));
                const include = (taskId: string): VantageCarryoverSelection => {
                    const item = available.find(candidate => candidate.task.id === taskId);
                    if (
                        !item ||
                        hidden.some(selection => selection.taskId === taskId) ||
                        p.tasks.some(task => task.id === taskId)
                    )
                        throw new WeeklyReviewConflict("task_unavailable", 404);
                    return {
                        taskId,
                        taskVersion: item.task.version,
                        sourcePlanId: item.sourcePlanId,
                        sourceReviewId: item.sourceReviewId,
                        sourceWeek: item.sourceWeek,
                        task: {
                            ...item.task,
                            originReviewId: item.task.originReviewId ?? item.sourceReviewId,
                            originPlanId: item.task.originPlanId ?? item.sourcePlanId,
                        },
                    };
                };
                if ("taskId" in change) {
                    if (change.included) {
                        if (!selected.has(change.taskId))
                            selected.set(change.taskId, include(change.taskId));
                    } else if (!selected.delete(change.taskId)) {
                        throw new WeeklyReviewConflict("task_unavailable", 404);
                    }
                } else if ("taskIds" in change) {
                    // Older clients submit the complete visible selection.
                    for (const id of selected.keys())
                        if (!change.taskIds.includes(id)) selected.delete(id);
                    for (const id of change.taskIds)
                        if (!selected.has(id)) selected.set(id, include(id));
                }
                const retainedHidden = "clearUnavailable" in change ? [] : hidden;
                const included = [...selected.values(), ...retainedHidden];
                const topicCount = new Set(p.tasks.map(task => task.topicId)).size;
                if (p.tasks.length + included.length + topicCount + 1 > 15)
                    throw new WeeklyReviewConflict("task_limit", 400);
                p.includedCarryover = included;
                p.version++;
                p.hash = planHash(p.tasks, included);
                await savePlan(q, a, p);
                return {
                    plan: { ...p, includedCarryover: [...selected.values()] },
                    unavailableCarryoverCount: retainedHidden.length,
                    carryover: available.map(item => ({
                        ...item,
                        included: selected.has(item.task.id),
                    })),
                };
            });
        },
        create(
            a: WeeklyReviewActor,
            reviewId: string,
            proposals: { tasks: VantageTask[]; discarded: { reason: string }[] }
        ) {
            return db.transaction(async q => {
                await assertVantageV2Authority(q, a, reviewId);
                await q(
                    "SELECT id FROM pdr_ai_v2_vantage_weekly_review_runs WHERE id=$1::uuid FOR UPDATE",
                    [reviewId]
                );
                const old = await planFor(q, a, reviewId);
                if (old) return { plan: old };
                await selected(q, a, proposals.tasks);
                const p: VantagePlan = {
                    id: randomUUID(),
                    reviewId,
                    version: 1,
                    hash: planHash(proposals.tasks),
                    approvedVersion: null,
                    approvedHash: null,
                    ...proposals,
                };
                await q(
                    "INSERT INTO pdr_ai_v2_vantage_v2_plans(id,review_id,company_id,owner_id,version,hash,ciphertext) VALUES($1::uuid,$2::uuid,$3::bigint,$4,1,$5,$6)",
                    [
                        p.id,
                        reviewId,
                        a.companyId,
                        a.userId,
                        p.hash,
                        encryptSecret(JSON.stringify({ ...p, tasks: [] }), planAAD(a, p.id))
                            .ciphertext,
                    ]
                );
                for (const t of p.tasks) await saveTask(q, a, p, t);
                return { plan: p };
            });
        },
        async patch(a: WeeklyReviewActor, id: string, input: unknown) {
            const { expectedVersion, ...patch } = TaskPatch.parse(input);
            if (patch.assigneeType === "owner") patch.assigneeId = a.userId;
            let reassignedPersonaId: string | undefined;
            const result = await mutate(a, id, expectedVersion, async (q, p, t) => {
                const assignmentChanged =
                    (patch.assigneeType !== undefined && patch.assigneeType !== t.assigneeType) ||
                    (patch.assigneeId !== undefined && patch.assigneeId !== t.assigneeId);
                const criterionChanged =
                    patch.acceptanceCriterion !== undefined &&
                    patch.acceptanceCriterion !== t.acceptanceCriterion;
                if (
                    (patch.assigneeType ?? t.assigneeType) === "persona" &&
                    (assignmentChanged || criterionChanged) &&
                    !patch.workType
                )
                    throw new WeeklyReviewConflict("task_read_only_work_required", 400);
                delete t.question;
                Object.assign(t, patch);
                if (assignmentChanged && t.assigneeType === "persona")
                    reassignedPersonaId = t.assigneeId;
                t.status = "proposed";
                delete t.result;
                delete t.structuredResult;
                delete t.reason;
                delete t.latestAttempt;
                await selected(q, a, [t]);
                t.version++;
                await saveTask(q, a, p, t);
                return true;
            });
            return { ...result, reassignedPersonaId };
        },
        remove(a: WeeklyReviewActor, id: string, expected: number) {
            return mutate(
                a,
                id,
                expected,
                async (q, p, t) => {
                    await q("DELETE FROM pdr_ai_v2_vantage_v2_tasks WHERE id=$1::uuid", [t.id]);
                    p.tasks = p.tasks.filter(x => x.id !== id);
                    return true;
                },
                true
            );
        },
        approve(a: WeeklyReviewActor, id: string, version: number, hash: string) {
            return db.transaction(async q => {
                await assertVantageV2Authority(q, a, id);
                // Source authority precedes task/plan locks, matching worker claims.
                const observed = await planFor(q, a, id);
                for (const item of observed?.includedCarryover ?? [])
                    await assertVantageV2Authority(
                        q,
                        a,
                        item.task.originReviewId ?? item.sourceReviewId
                    );
                const p = await planFor(q, a, id, true);
                if (!p) throw new WeeklyReviewConflict("plan_unavailable", 404);
                if (p.version !== version || p.hash !== hash)
                    throw new WeeklyReviewConflict("plan_version_conflict");
                if (isPlanApproved(p)) return { plan: p };
                const carries = p.includedCarryover ?? [];
                await selected(q, a, [...p.tasks, ...carries.map(item => item.task)]);
                for (const item of carries) {
                    const source = await planFor(q, a, item.sourceReviewId, true);
                    const original = source?.tasks.find(task => task.id === item.taskId);
                    if (
                        !source ||
                        source.id !== item.sourcePlanId ||
                        !original ||
                        original.version !== item.taskVersion ||
                        ["completed", "cancelled"].includes(original.status) ||
                        p.tasks.some(task => task.id === original.id)
                    )
                        throw new WeeklyReviewConflict("carryover_task_changed");
                    const carried: VantageTask = {
                        ...original,
                        originReviewId: original.originReviewId ?? item.sourceReviewId,
                        originPlanId: original.originPlanId ?? item.sourcePlanId,
                    };
                    if (planHash([carried]) !== planHash([item.task]))
                        throw new WeeklyReviewConflict("carryover_task_changed");
                    carried.status = carried.assigneeType === "persona" ? "queued" : "todo";
                    carried.version++;
                    delete carried.question;
                    delete carried.latestAttempt;
                    delete carried.result;
                    delete carried.structuredResult;
                    delete carried.reason;
                    const moved = await q(
                        `UPDATE pdr_ai_v2_vantage_v2_tasks
                         SET plan_id=$2::uuid,origin_review_id=COALESCE(origin_review_id,$3::uuid),
                             claim_token=NULL,attempt_id=NULL,lease_until=NULL,result_ciphertext=NULL,
                             reason=NULL,status=$4,version=$5,ciphertext=$6,question_ciphertext=NULL,answer_ciphertext=NULL,question_assignee_id=NULL,
                             automatic_dispatches=0,next_dispatch_at=clock_timestamp()
                         WHERE id=$1::uuid AND plan_id=$7::uuid AND version=$8
                           AND status NOT IN ('completed','cancelled') RETURNING id`,
                        [
                            carried.id,
                            p.id,
                            carried.originReviewId,
                            carried.status,
                            carried.version,
                            encryptSecret(JSON.stringify(carried), taskAAD(a, carried.id))
                                .ciphertext,
                            source.id,
                            item.taskVersion,
                        ]
                    );
                    if (!moved.length) throw new WeeklyReviewConflict("carryover_task_changed");
                    // A transfer removes only this task from an approved source plan.
                    // Preserve its approval receipt and the fences of unrelated attempts.
                    // A source draft still needs a fresh version for its remaining tasks.
                    if (!isPlanApproved(source)) {
                        source.tasks = source.tasks.filter(task => task.id !== carried.id);
                        source.version++;
                        source.hash = planHash(source.tasks, source.includedCarryover);
                        source.approvedVersion = null;
                        source.approvedHash = null;
                        await savePlan(q, a, source);
                    }
                    p.tasks.push(carried);
                }
                if (carries.length) {
                    p.includedCarryover = [];
                    if (p.hash !== planHash(p.tasks))
                        throw new WeeklyReviewConflict("plan_version_conflict");
                    await savePlan(q, a, p);
                }
                await q(
                    "UPDATE pdr_ai_v2_vantage_v2_plans SET approved_version=version,approved_hash=hash WHERE id=$1::uuid",
                    [p.id]
                );
                for (const t of p.tasks) {
                    if (t.assigneeType === "owner" && t.status === "proposed") t.status = "todo";
                    else if (
                        t.assigneeType === "persona" &&
                        ["proposed", "failed", "blocked"].includes(t.status)
                    )
                        t.status = "queued";
                    else continue;
                    t.version++;
                    await saveTask(q, a, p, t);
                    if (t.status === "queued")
                        await q(
                            "UPDATE pdr_ai_v2_vantage_v2_tasks SET next_dispatch_at=clock_timestamp(),automatic_dispatches=0,reason=NULL WHERE id=$1::uuid",
                            [t.id]
                        );
                }
                p.approvedVersion = p.version;
                p.approvedHash = p.hash;
                return { plan: p };
            });
        },
        answer(a: WeeklyReviewActor, id: string, input: unknown) {
            const answer = z
                .object({
                    expectedVersion: z.number().int().positive(),
                    answer: z.string().trim().min(1).max(2000),
                })
                .strict()
                .parse(input);
            return mutate(a, id, answer.expectedVersion, async (q, p, t) => {
                if (
                    !isPlanApproved(p) ||
                    t.status !== "waiting_input" ||
                    t.assigneeType !== "persona"
                )
                    throw new WeeklyReviewConflict("task_transition_invalid");
                await selected(q, a, [t]);
                const ciphertext = encryptSecret(
                    answer.answer,
                    taskAAD(a, id) + ":answer"
                ).ciphertext;
                // next_dispatch_at is the durable wake. The cron can deliver it even if the immediate event is lost.
                const updated = await q(
                    `UPDATE pdr_ai_v2_vantage_v2_tasks SET answer_ciphertext=$3,status='queued',reason=NULL,claim_token=NULL,attempt_id=NULL,lease_until=NULL,next_dispatch_at=clock_timestamp(),automatic_dispatches=0,version=version+1
                     WHERE id=$1::uuid AND version=$2 AND status='waiting_input' AND question_ciphertext IS NOT NULL AND question_count=1 AND question_assignee_id=assignee_id RETURNING id`,
                    [id, answer.expectedVersion, ciphertext]
                );
                if (!updated.length) throw new WeeklyReviewConflict("task_version_conflict");
                t.status = "queued";
                t.version++;
                delete t.question;
                return false;
            });
        },
        action(a: WeeklyReviewActor, id: string, input: unknown) {
            const action = ActionInput.parse(input);
            if (action.action === "complete" && !action.result?.trim())
                throw new WeeklyReviewConflict("invalid_request", 400);
            return mutate(a, id, action.expectedVersion, async (q, p, t) => {
                if (!isPlanApproved(p)) throw new WeeklyReviewConflict("plan_approval_required");
                const ownerTodo =
                    t.assigneeType === "owner" && t.assigneeId === a.userId && t.status === "todo";
                if (action.action === "run" || action.action === "rework")
                    await selected(q, a, [t]);
                if (action.action === "cancel") {
                    if (
                        ["completed", "cancelled"].includes(t.status) ||
                        (t.assigneeType === "owner" && !ownerTodo)
                    )
                        throw new WeeklyReviewConflict("task_transition_invalid");
                    t.status = "cancelled";
                    await q(
                        "UPDATE pdr_ai_v2_vantage_v2_tasks SET claim_token=NULL,lease_until=NULL WHERE id=$1::uuid",
                        [t.id]
                    );
                } else if (action.action === "complete") {
                    if (!ownerTodo) throw new WeeklyReviewConflict("task_transition_invalid");
                    t.status = "completed";
                    t.result = action.result;
                } else if (action.action === "accept") {
                    if (t.status !== "submitted")
                        throw new WeeklyReviewConflict("task_transition_invalid");
                    t.status = "completed";
                } else {
                    const expiredRunning = action.action === "run" && t.status === "running";
                    if (expiredRunning) {
                        const expired = await q(
                            "SELECT 1 FROM pdr_ai_v2_vantage_v2_tasks WHERE id=$1::uuid AND lease_until<=now()",
                            [t.id]
                        );
                        if (!expired.length) throw new WeeklyReviewConflict("task_in_progress");
                    }
                    if (
                        t.assigneeType !== "persona" ||
                        (!(
                            action.action === "rework"
                                ? ["submitted", "failed", "blocked"]
                                : ["queued", "failed", "blocked"]
                        ).includes(t.status) &&
                            !expiredRunning)
                    )
                        throw new WeeklyReviewConflict("task_transition_invalid");
                    t.status = "queued";
                    delete t.result;
                    delete t.structuredResult;
                    delete t.reason;
                    delete t.latestAttempt;
                    await q(
                        "UPDATE pdr_ai_v2_vantage_v2_tasks SET claim_token=NULL,lease_until=NULL,attempt_id=NULL,result_ciphertext=NULL,reason=NULL,next_dispatch_at=clock_timestamp(),automatic_dispatches=0 WHERE id=$1::uuid",
                        [t.id]
                    );
                }
                t.version++;
                await saveTask(q, a, p, t);
                return false;
            });
        },
    };
}
