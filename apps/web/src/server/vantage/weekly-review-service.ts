import { weekStartOf, parseIsoDate, toIsoDate } from "@launchstack/pipelines/vantage";
import type { WeeklyReviewStage } from "./weekly-review-client-types";
import { randomUUID } from "node:crypto";
import pLimit from "p-limit";
import { createSlot } from "@launchstack/runtime/slot";
import {
    isChatScopeUnavailableError,
    type ChatProviderRetryPolicy,
    type ChatProviderAttemptOutcome,
    type ChatProviderAttemptUsageIdentity,
} from "@launchstack/llm";
import {
    WEEKLY_REVIEW_GENERATION_MAX_OUTPUT_TOKENS,
    runWeeklyReviewV21,
    weeklyReviewDiagnosticSnapshot,
    sanitizeWeeklyReviewRecoveryRecord,
    type WeeklyReviewRecoveryStep,
    type WeeklyReviewRecoveryRecord,
    type WeeklyReviewDiagnosticSnapshot,
    type WeeklyReviewRuleCode,
    type WeeklyReviewCompactionRecord,
    type WeeklyReviewShape,
    type WeeklyReviewFitRecord,
    type WeeklyReviewInput,
} from "@launchstack/pipelines/vantage/weekly-review-v21";
import { getEngine } from "~/server/engine";
import { requireBetaAppContext } from "~/server/beta-apps";
import { recordAiUsage } from "~/server/ai-usage/record";
import { vantageV2Enabled } from "./v2/enabled";
import { resolveConfiguredChatModel } from "~/lib/models";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";
import { isAiAllowanceExceededError } from "~/server/ai-usage/errors";
import {
    createWeeklyReviewAuthority,
    type TopicAuthorityCheckpoint,
    type WeeklyReviewAuthorityActor,
} from "./weekly-review-authority";
import { createWeeklyReviewRepository } from "./weekly-review-repository";
import {
    REVIEW_RUN_LIMIT_MS,
    WeeklyReviewConflict,
    type WeeklyReviewDatabase,
    type WeeklyReviewActor,
    type WeeklyReviewQuery,
} from "./weekly-review-types";
import { fingerprint } from "@launchstack/pipelines/vantage/weekly-review-validation";
import { fitTopicEvidence } from "./weekly-review-topic-freeze";
import {
    prepareTopicSelection,
    prewarmTopicDigests,
    resolveTopicSelectionProviders,
    topicDigestConcurrency,
} from "./weekly-review-topic-run";
import {
    TOPIC_FIRST_LIMITS,
    topicFirstProvider,
    topicFirstEvidenceStrategy,
} from "./weekly-review-topic-types";
import { weeklyReviewTestPorts } from "./weekly-review-test-provider";
import {
    assertIndependentJudge,
    currentChatModelsConfig,
    weeklyReviewModelPlan,
} from "./weekly-review-models";
import { weeklyReviewGenerationReasoningControl } from "./weekly-review-generation-effort";
import { prepareTopicRankingContext } from "./weekly-review-ranking-preparation";
import { createWeeklyReviewQuery } from "./weekly-review-query";
import { enqueueRankingDocumentDigests } from "./document-digest-queue";
import {
    allowSharedJudgeDeployment,
    judgeDeploymentDiagnostics,
} from "./weekly-review-judge-policy";
import {
    safeWeeklyReviewFailureCode,
    weeklyReviewFailureRecord,
    type WeeklyReviewFailureRecord,
    type WeeklyReviewFailureStage,
    type WeeklyReviewProviderStage,
} from "./weekly-review-failure-record";

export function weeklyReviewEnabled() {
    return process.env.VANTAGE_WEEKLY_REVIEW_ENABLED === "true";
}
const COMPACTION_REPAIR_TIMEOUT_MS = 60_000;
const GATHER_CONTEXT_LIMIT_MS = 30_000;
export const REVIEW_DIGEST_PREPARATION_LIMIT_MS = 600_000;
/** How long a request follows a run another request is driving (the route allows 960 s). */
export const REVIEW_ATTACH_LIMIT_MS = 900_000;
const REVIEW_ATTACH_POLL_MS = 2_000;
export const weeklyReviewDatabase: WeeklyReviewDatabase = {
    async transaction(work) {
        return getEngine().db.transaction(async tx => {
            const query = createWeeklyReviewQuery(tx);
            query.recordAiUsage = (companyId, userId, event, options) =>
                recordAiUsage(companyId, "vantage", event, new Date(), userId, {
                    writer: tx,
                    ...options,
                });
            return work(query);
        });
    },
};
export async function loadWeeklyReviewActor(
    query?: WeeklyReviewQuery
): Promise<WeeklyReviewAuthorityActor> {
    if (query && !query.executor) throw new WeeklyReviewConflict("review_access_denied", 403);
    const result = await requireBetaAppContext(query?.executor);
    if (!result.success) throw new WeeklyReviewConflict("review_access_denied", 403);
    const ctx = result.data;
    return {
        companyId: String(ctx.companyId),
        userId: ctx.authUserId,
        role: ctx.role,
        canRead: ctx.can("documents.read"),
        canMutate: ctx.can("documents.edit"),
        canConfigure: ctx.can("settings.manage"),
        documentScope: await ctx.documentScope(),
    };
}
export function weeklyReviewServices() {
    const authority = createWeeklyReviewAuthority(weeklyReviewDatabase, loadWeeklyReviewActor, {
        internalRetrievalV1: true,
        scopedEvidenceV2: true,
    });
    return {
        authority,
        repository: createWeeklyReviewRepository(
            weeklyReviewDatabase,
            (query, actor, dependencies, phase, cutoff) =>
                authority.assertCurrentWeeklyReviewAuthority(
                    query,
                    actor,
                    dependencies,
                    phase,
                    cutoff
                )
        ),
    };
}
const digestConnectionLimits = createSlot<WeakMap<object, ReturnType<typeof pLimit>>>(
    "vantage-weekly-review-digest-connection-limits"
);

function digestPoolSize(): number {
    return getEngine().dbHandle.client.options.max;
}

function runDigestTransaction<T>(work: () => Promise<T>): Promise<T> {
    const pool = getEngine().dbHandle.client;
    const limits = digestConnectionLimits.get() ?? new WeakMap<object, ReturnType<typeof pLimit>>();
    digestConnectionLimits.set(limits);
    let limit = limits.get(pool);
    if (!limit) {
        limit = pLimit(topicDigestConcurrency(pool.options.max));
        limits.set(pool, limit);
    }
    // A permit covers a short DB transaction. Provider waits hold no pool permit.
    return limit(work);
}

async function recordFailedStageTiming(write: () => Promise<unknown>) {
    try {
        await write();
    } catch {
        // Terminalization still needs the original stage error.
    }
}

/** Reject rather than normalize: stored idempotency and active pointers use exact dates. */
export function assertWeeklyReviewWeek(week: string) {
    const date = parseIsoDate(week);
    if (!date || toIsoDate(date) !== week || weekStartOf(date) !== week)
        throw new WeeklyReviewConflict("invalid_review_week", 400);
}
/**
 * The pre-reservation judge check, inside the workspace's model scope so it
 * reads the configuration this workspace's review would use. The injected test
 * provider brings its own models. A scope that refuses (allowance reached, an
 * unusable workspace endpoint) is left to fail the run with its own error.
 */
async function assertWorkspaceJudgeIndependence(actor: WeeklyReviewActor) {
    if (process.env.VANTAGE_WEEKLY_REVIEW_TEST_PROVIDER === "true") return;
    const plan = await withWorkspaceChatModels(
        BigInt(actor.companyId),
        { feature: "vantage", userId: actor.userId },
        () => {
            try {
                return weeklyReviewModelPlan(currentChatModelsConfig());
            } catch (error) {
                if (isAiAllowanceExceededError(error) || isChatScopeUnavailableError(error))
                    return null;
                throw error;
            }
        }
    );
    if (plan) assertIndependentJudge(plan, allowSharedJudgeDeployment());
}
export async function generateWeeklyReview(
    actor: WeeklyReviewActor,
    args: { weekStart: string; key: string; expectedActiveId: string | null },
    onStage?: (stage: WeeklyReviewStage, count?: number) => void,
    onFailure?: (failure: WeeklyReviewFailureRecord) => void,
    onRun?: (runId: string) => void
) {
    const gatheringDeadlineAt = Date.now() + GATHER_CONTEXT_LIMIT_MS;
    const checkGatheringDeadline = () => {
        if (Date.now() >= gatheringDeadlineAt)
            throw new WeeklyReviewConflict("review_deadline_exceeded", 503);
    };
    assertWeeklyReviewWeek(args.weekStart);
    const stage = (value: WeeklyReviewStage, count?: number) => {
        try {
            if (count === undefined) onStage?.(value);
            else onStage?.(value, count);
        } catch {
            /* An observer cannot change the run. */
        }
    };
    if (!weeklyReviewEnabled()) throw new WeeklyReviewConflict("weekly_review_disabled", 404);
    const { authority, repository } = weeklyReviewServices();
    const announce = (runId: string) => {
        try {
            onRun?.(runId);
        } catch {
            /* An observer cannot change the run. */
        }
    };
    /** Follow a run another request is driving (the same key after a dropped stream, or
     * a second tab) to its end, instead of paying for a second run of the same week. */
    const attach = async (runId: string) => {
        announce(runId);
        const until = Date.now() + REVIEW_ATTACH_LIMIT_MS;
        for (;;) {
            const state = await repository.runState(actor, runId);
            if (state.status === "accepted") return repository.get(actor, runId);
            if (state.status === "failed") {
                // The owner-visible record rechecks read authority for frozen source addresses.
                const visible = await repository.status(actor, runId).catch(() => null);
                const failure = visible?.failureRecord ?? state.failure;
                try {
                    if (failure) onFailure?.(failure);
                } catch {
                    /* An observer cannot change the run. */
                }
                throw new WeeklyReviewConflict(failure?.code ?? "review_failed_use_new_key");
            }
            if (Date.now() >= until) throw new WeeklyReviewConflict("review_dispatch_uncertain");
            await new Promise(resolve => setTimeout(resolve, REVIEW_ATTACH_POLL_MS));
        }
    };
    const prior = await repository.findByKey(actor, args.weekStart, args.key);
    checkGatheringDeadline();
    if (prior) return attach(prior.id);
    const live = await repository.liveRun(actor, args.weekStart);
    if (live) return attach(live);
    // Refuse a judge that shares generation's model before anything is gathered,
    // reserved or paid for; runWeeklyReviewV21 would only find out after the freeze.
    await assertWorkspaceJudgeIndependence(actor);
    const topicProvider = topicFirstProvider();
    const v2 = vantageV2Enabled();
    const identity = { candidateId: randomUUID(), asOf: new Date().toISOString() };
    stage("gathering");
    const { context, preparationDeadlineAt: rankingDeadlineAt } = await prepareTopicRankingContext(
        async (rankingDeadline, rankingOptions) => {
            let contextTimer: ReturnType<typeof setTimeout> | undefined;
            const deadline =
                rankingDeadline === undefined
                    ? gatheringDeadlineAt
                    : Math.min(rankingDeadline, Date.now() + GATHER_CONTEXT_LIMIT_MS);
            const timeout = () =>
                new WeeklyReviewConflict(
                    deadline === rankingDeadline
                        ? "topic_digest_failed:timeout"
                        : "review_deadline_exceeded",
                    503
                );
            const collected = await Promise.race([
                authority.collectWeeklyReviewContext(actor, args.weekStart, identity, {
                    provider: topicProvider,
                    requireReadyDigests:
                        topicProvider === "configured" && !rankingOptions?.allowPendingDigests,
                    ...(v2 ? { v2 } : {}),
                    expectedActiveId: args.expectedActiveId,
                    carryover: query => repository.topicCarryover(query, actor, args.weekStart),
                }),
                new Promise<never>((_, reject) => {
                    contextTimer = setTimeout(
                        () => reject(timeout()),
                        Math.max(0, deadline - Date.now())
                    );
                }),
            ]).finally(() => clearTimeout(contextTimer));
            if (Date.now() >= deadline) throw timeout();
            return collected;
        },
        ids => enqueueRankingDocumentDigests(actor.companyId, ids),
        count => stage("preparing", count),
        REVIEW_DIGEST_PREPARATION_LIMIT_MS
    );
    const seed = context.topicSeed;
    if (!seed) throw new WeeklyReviewConflict("topic_seed_required");
    seed.manifest.configuration = {
        ...seed.manifest.configuration,
        evidenceStrategy: topicFirstEvidenceStrategy(),
    };
    const current = { ...actor, authorityEpoch: context.authorityEpoch };
    let input: WeeklyReviewInput = {
        candidateId: context.inputIdentity?.candidateId ?? randomUUID(),
        week: args.weekStart,
        asOf: context.inputIdentity?.asOf ?? new Date().toISOString(),
        role: context.role,
        mandatoryCoverage: context.mandatoryCoverage,
        sources: context.sources,
        ...(context.scopedEvidence?.length ? { scopedEvidence: context.scopedEvidence } : {}),
        ...(context.retrievalContext ? { retrievalContext: context.retrievalContext } : {}),
    };
    let reserved: Awaited<ReturnType<typeof repository.reserveTopic>>;
    try {
        reserved = await repository.reserveTopic(
            current,
            args.key,
            input.candidateId,
            seed.manifest
        );
    } catch (error) {
        // Another key reserved this week while we gathered: follow that run instead.
        if (
            error instanceof WeeklyReviewConflict &&
            error.code === "review_in_progress" &&
            error.runId
        )
            return attach(error.runId);
        throw error;
    }
    if (!reserved.created) return attach(reserved.id);
    // Before any paid stage: a client that loses the stream can still name its run.
    announce(reserved.id);
    input.candidateId = reserved.id;
    const preparationDeadlineAt =
        rankingDeadlineAt ?? Date.now() + REVIEW_DIGEST_PREPARATION_LIMIT_MS;
    // Only exploration, generation, Judge, and admission spend this clock.
    let runDeadlineAt = Number.POSITIVE_INFINITY;
    let failureStage: WeeklyReviewFailureStage = "prepare";
    let terminal = false;
    let providerAttempts = 0,
        providerFailures = 0;
    let messageBytes: number | null = null;
    let lastOutcome: ChatProviderAttemptOutcome | undefined;
    let generationAttemptId: string | undefined;
    let compactionRepair: WeeklyReviewCompactionRecord | undefined;
    let generationShape: WeeklyReviewShape | undefined;
    let deterministicFit: WeeklyReviewFitRecord | undefined;
    let recoveryStep: WeeklyReviewRecoveryStep | undefined;
    const dispatchedRecovery = new Map<string, WeeklyReviewRecoveryRecord["steps"][number]>();
    const dispatchRefusals = new Map<
        string,
        NonNullable<WeeklyReviewFailureRecord["dispatchRefusals"]>[number]
    >();
    let activeProviderStage: WeeklyReviewProviderStage | undefined;
    const completedRecoveryAttempts = new Map<string, string>();
    const recoveryKey = (step: WeeklyReviewRecoveryStep) =>
        `${step.generation}:${step.revision}:${step.stage}:${step.scalarAttempt ?? step.judgeAttempt ?? 1}`;
    const recordDispatchRefusal = (step: WeeklyReviewRecoveryStep, error: unknown) => {
        const code = safeWeeklyReviewFailureCode(
            error instanceof WeeklyReviewConflict
                ? error.code
                : error instanceof Error && error.name === "StructuredAttemptSetupError"
                  ? "structured_attempt_setup_failed"
                  : error instanceof Error
                    ? error.message
                    : error
        );
        const key = recoveryKey(step);
        if (!dispatchRefusals.has(key)) {
            dispatchRefusals.set(key, {
                step,
                code: code === "candidate_not_admitted" ? "provider_request_not_dispatched" : code,
            });
        }
    };
    let lastRecoveryCodes: readonly WeeklyReviewRuleCode[] = [];
    let lastRecoveryFailureStage: WeeklyReviewRecoveryStep["stage"] | undefined;
    let lastRecoveryFailure: WeeklyReviewDiagnosticSnapshot | undefined;
    const checkRun = () => {
        if (terminal || Date.now() >= runDeadlineAt)
            throw new WeeklyReviewConflict("review_deadline_exceeded", 503);
        if (!Number.isFinite(runDeadlineAt) && Date.now() >= preparationDeadlineAt)
            throw new WeeklyReviewConflict("topic_digest_failed:timeout");
    };
    const stageDeadlines: Partial<Record<WeeklyReviewProviderStage, number>> = {};
    const withDigestTransaction = <T>(work: () => Promise<T>) =>
        runDigestTransaction(() => {
            checkRun();
            if (Date.now() >= (stageDeadlines.digest ?? runDeadlineAt))
                throw new WeeklyReviewConflict("topic_digest_failed:timeout");
            return work();
        });
    const authorizeStep = async (checkpoint: TopicAuthorityCheckpoint) => {
        checkRun();
        if (!weeklyReviewEnabled()) throw new WeeklyReviewConflict("weekly_review_disabled", 404);
        const authorize = () =>
            weeklyReviewDatabase.transaction(async query => {
                await query("SET LOCAL statement_timeout='5000ms'");
                await authority.assertTopicStep(query, current, seed.manifest, checkpoint);
            });
        if (checkpoint === "digest") await withDigestTransaction(authorize);
        else await authorize();
        checkRun();
    };
    const retryPolicies: Partial<Record<WeeklyReviewProviderStage, ChatProviderRetryPolicy>> = {};
    const retryPolicy = (
        kind: WeeklyReviewProviderStage,
        deadlineAt = runDeadlineAt
    ): ChatProviderRetryPolicy => {
        const policy: ChatProviderRetryPolicy = {
            usageAccounting: "settlement",
            ...(kind === "generation" || kind === "format_repair" || kind === "judge"
                ? { maxAttempts: 1 as const }
                : {}),
            deadlineAt:
                kind === "digest" ? Math.min(preparationDeadlineAt, deadlineAt) : deadlineAt,
            onDispatch() {
                activeProviderStage = kind;
                if (recoveryStep?.stage === kind) {
                    const key = recoveryKey(recoveryStep);
                    dispatchedRecovery.set(key, { ...recoveryStep, codes: [] });
                }
            },
            async beforeAttempt(info) {
                checkRun();
                const isRepair = kind === "citation_repair" || kind === "format_repair";
                const step =
                    recoveryStep && recoveryStep.stage === kind ? { ...recoveryStep } : undefined;
                if ((isRepair || step) && info.attempt !== 1)
                    throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                failureStage = kind;
                if (Date.now() >= policy.deadlineAt)
                    throw new WeeklyReviewConflict("review_deadline_exceeded", 503);
                if (!weeklyReviewEnabled())
                    throw new WeeklyReviewConflict("weekly_review_disabled", 404);
                if (kind === "digest" || kind === "exploration")
                    await authorizeStep(kind === "digest" ? "digest" : "provider");
                const attemptId = await repository.beginProviderAttempt(current, reserved.id, {
                    stage: kind,
                    attempt: step?.scalarAttempt ?? step?.judgeAttempt ?? info.attempt,
                    ...(step ? { recoveryStep: step } : {}),
                    messageBytes: info.messageBytes,
                    reservedMaximumUsd: info.reservedMaximumUsd,
                    deadlineAt: policy.deadlineAt,
                    ...(kind === "generation" || kind === "judge" || isRepair
                        ? {
                              snapshotHash: fingerprint(input),
                              expectedActiveId: args.expectedActiveId,
                          }
                        : {}),
                });
                providerAttempts++;
                messageBytes = info.messageBytes;
                const settle = async (
                    outcome: ChatProviderAttemptOutcome,
                    usageIdentity?: ChatProviderAttemptUsageIdentity
                ) => {
                    if (activeProviderStage === kind) activeProviderStage = undefined;
                    lastOutcome = outcome;
                    if (outcome.statusClass !== "success") providerFailures++;
                    await repository.completeProviderAttempt(
                        current,
                        reserved.id,
                        attemptId,
                        outcome,
                        usageIdentity
                    );
                    if (kind === "generation" && outcome.statusClass === "success")
                        generationAttemptId = attemptId;
                    if (step && dispatchedRecovery.has(recoveryKey(step)))
                        completedRecoveryAttempts.set(recoveryKey(step), attemptId);
                };
                try {
                    checkRun();
                    if (!weeklyReviewEnabled())
                        throw new WeeklyReviewConflict("weekly_review_disabled", 404);
                } catch (error) {
                    // The durable start exists, but this request is known not to have been sent.
                    await settle({
                        statusClass: Date.now() >= policy.deadlineAt ? "deadline" : "aborted",
                        httpStatus: null,
                        dispatched: false,
                    });
                    throw error;
                }
                return settle;
            },
        };
        retryPolicies[kind] = policy;
        return policy;
    };
    const budgetPorts = { budgetProfile: "topic-first" as const };
    const sharedJudgeAllowed = allowSharedJudgeDeployment();
    const firstDispatch = new Set<"generation" | "judge">();
    const authorizeDispatch = async (kind: "generation" | "judge") => {
        checkRun();
        failureStage = kind;
        stageDeadlines[kind] ??= Math.min(
            runDeadlineAt,
            Date.now() +
                (kind === "generation"
                    ? TOPIC_FIRST_LIMITS.generationMs
                    : TOPIC_FIRST_LIMITS.judgeMs)
        );
        if (retryPolicies[kind]) retryPolicies[kind].deadlineAt = stageDeadlines[kind]!;
        if (!weeklyReviewEnabled()) throw new WeeklyReviewConflict("weekly_review_disabled", 404);
        if (firstDispatch.has(kind))
            await repository.revalidateDispatch(
                current,
                reserved.id,
                kind,
                args.expectedActiveId,
                fingerprint(input),
                recoveryStep
            );
        else
            await repository.authorizeDispatch(
                current,
                reserved.id,
                kind,
                args.expectedActiveId,
                fingerprint(input)
            );
        firstDispatch.add(kind);
        if (kind === "generation")
            stage(
                recoveryStep?.revision === 1
                    ? "revising"
                    : recoveryStep?.generation === 2
                      ? "regenerating"
                      : "writing"
            );
    };
    const onGenerationComplete = () => stage("checking");
    const authorizeRepair = async (
        kind: "citation_repair" | "format_repair",
        timeoutMs: number
    ) => {
        checkRun();
        if (!weeklyReviewEnabled()) throw new WeeklyReviewConflict("weekly_review_disabled", 404);
        failureStage = kind;
        const policy = retryPolicies[kind];
        const deadlineAt = (stageDeadlines[kind] ??= Math.min(
            runDeadlineAt,
            Date.now() + timeoutMs
        ));
        if (policy) policy.deadlineAt = deadlineAt;
    };
    const recoveryPorts = {
        get deadlineAt() {
            return runDeadlineAt;
        },
        beforeCall: async (step: WeeklyReviewRecoveryStep, deadlineAt: number) => {
            checkRun();
            failureStage = step.stage;
            recoveryStep = { ...step };
            stageDeadlines[step.stage] = Math.min(runDeadlineAt, deadlineAt);
            if (retryPolicies[step.stage])
                retryPolicies[step.stage]!.deadlineAt = stageDeadlines[step.stage]!;
            if (step.stage === "generation") {
                generationAttemptId = undefined;
                generationShape = undefined;
                deterministicFit = undefined;
                compactionRepair = undefined;
                stage(
                    step.revision === 1
                        ? "revising"
                        : step.generation === 2
                          ? "regenerating"
                          : "writing"
                );
            } else if (step.stage === "judge") stage("checking");
        },
        onOutcome: async (
            step: WeeklyReviewRecoveryStep,
            codes: readonly WeeklyReviewRuleCode[],
            error?: unknown
        ) => {
            const key = recoveryKey(step);
            if (!dispatchedRecovery.has(key)) {
                if (error || codes.length) recordDispatchRefusal(step, error ?? codes[0]);
                return false as const;
            }
            const safe = sanitizeWeeklyReviewRecoveryRecord({ steps: [{ ...step, codes }] });
            if (!safe?.steps.length)
                throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
            dispatchedRecovery.set(key, safe.steps[0]!);
            if (safe.steps[0]!.codes.length) {
                lastRecoveryCodes = safe.steps[0]!.codes;
                lastRecoveryFailureStage = step.stage;
            }
            const attemptId = completedRecoveryAttempts.get(key);
            if (attemptId)
                await repository.recordProviderRecoveryOutcome(current, reserved.id, attemptId, {
                    step,
                    codes,
                });
        },
        onFailure: async (snapshot: WeeklyReviewDiagnosticSnapshot) => {
            lastRecoveryFailure = snapshot;
        },
    };
    let runTimer: ReturnType<typeof setTimeout> | undefined;
    let rejectDeadline: (error: WeeklyReviewConflict) => void = () => undefined;
    const phaseTimeout = new Promise<never>((_, reject) => {
        rejectDeadline = reject;
    });
    try {
        runTimer = setTimeout(
            () => rejectDeadline(new WeeklyReviewConflict("topic_digest_failed:timeout")),
            Math.max(0, preparationDeadlineAt - Date.now())
        );
        const result = await Promise.race([
            withWorkspaceChatModels(
                BigInt(actor.companyId),
                { feature: "vantage", userId: actor.userId },
                async () => {
                    if (seed) {
                        // Apply the fixture guard before digest or exploration dispatch.
                        if (seed.manifest.configuration.provider !== "configured")
                            weeklyReviewTestPorts(input);
                        const query = (statement: string, parameters?: unknown[]) =>
                            weeklyReviewDatabase.transaction(async query => {
                                await query("SET LOCAL statement_timeout='5000ms'");
                                return query(statement, parameters);
                            });
                        const needsDigests = seed.manifest.configuration.provider !== "seeds";
                        checkRun();
                        failureStage = "digest";
                        stageDeadlines.digest = preparationDeadlineAt;
                        if (needsDigests)
                            await repository.beginDigestPreparation(
                                current,
                                reserved.id,
                                preparationDeadlineAt
                            );
                        const digestStarted = Date.now();
                        let providers:
                            | Awaited<ReturnType<typeof resolveTopicSelectionProviders>>
                            | undefined;
                        let prepared: Awaited<ReturnType<typeof prewarmTopicDigests>> = {
                            digests: new Map(),
                            digestIds: [] as string[],
                            timing: {
                                digestStartedAt: new Date().toISOString(),
                                digestCompletedAt: new Date().toISOString(),
                                digestDurationMs: 0,
                            },
                        };
                        try {
                            if (needsDigests) {
                                providers = await resolveTopicSelectionProviders(seed, undefined, {
                                    digest: () => retryPolicy("digest", stageDeadlines.digest),
                                    exploration: deadlineAt =>
                                        retryPolicy(
                                            "exploration",
                                            Math.min(
                                                stageDeadlines.exploration!,
                                                deadlineAt ?? runDeadlineAt
                                            )
                                        ),
                                });
                                prepared = await prewarmTopicDigests({
                                    actor: await loadWeeklyReviewActor(),
                                    versionIds: seed.documents.map(document => document.version),
                                    query: (statement, parameters) =>
                                        withDigestTransaction(() => query(statement, parameters)),
                                    poolSize: digestPoolSize,
                                    provider: providers.digest,
                                    expectedHashes:
                                        seed.manifest.configuration.provider === "configured"
                                            ? new Map(
                                                  seed.documents.map(document => [
                                                      document.version,
                                                      document.hash,
                                                  ])
                                              )
                                            : undefined,
                                    timeoutMs: Math.max(1, stageDeadlines.digest - Date.now()),
                                    onMissing: count => stage("preparing", count),
                                    authorizeDocument: async () => {
                                        await authorizeStep("digest");
                                        return true;
                                    },
                                });
                                await authorizeStep("digest");
                                await repository.recordDigestPreparation(current, reserved.id, {
                                    digestIds: prepared.digestIds,
                                    timing: { ...prepared.timing, digestOutcome: "ready" },
                                });
                            }
                        } catch (error) {
                            if (needsDigests)
                                await recordFailedStageTiming(() =>
                                    repository.recordDigestPreparation(current, reserved.id, {
                                        timing: {
                                            digestCompletedAt: new Date().toISOString(),
                                            digestDurationMs: Date.now() - digestStarted,
                                            digestOutcome: "failed",
                                        },
                                    })
                                );
                            throw error;
                        }
                        checkRun();
                        runDeadlineAt = Date.now() + REVIEW_RUN_LIMIT_MS;
                        clearTimeout(runTimer);
                        runTimer = setTimeout(
                            () =>
                                rejectDeadline(
                                    new WeeklyReviewConflict("review_deadline_exceeded", 503)
                                ),
                            REVIEW_RUN_LIMIT_MS
                        );
                        failureStage = "exploration";
                        const deadlineAt = Math.min(
                            runDeadlineAt,
                            await repository.claimExploration(current, reserved.id)
                        );
                        stageDeadlines.exploration = deadlineAt;
                        if (seed.manifest.configuration.provider !== "seeds") stage("exploring");
                        await repository.recordExploration(current, reserved.id, {
                            timing: { explorationStartedAt: new Date().toISOString() },
                        });
                        const recordExplorationCompletion = () =>
                            repository.recordExploration(current, reserved.id, {
                                timing: { explorationCompletedAt: new Date().toISOString() },
                            });
                        let selection;
                        try {
                            selection = await prepareTopicSelection({
                                seed,
                                actor: await loadWeeklyReviewActor(),
                                deadlineAt,
                                digests: prepared.digests,
                                providers,
                                query,
                                authorizeStep,
                                ...(v2 ? { lexicalFallback: true } : {}),
                                record: values =>
                                    repository.recordExploration(current, reserved.id, values),
                            });
                        } catch (error) {
                            await recordFailedStageTiming(recordExplorationCompletion);
                            throw error;
                        }
                        await recordExplorationCompletion();
                        checkRun();
                        const frozen = await repository.freezeTopic(current, reserved.id, query =>
                            authority.withTopicSourceReader(query, current, read =>
                                fitTopicEvidence(reserved.id, seed, selection, read)
                            )
                        );
                        input = frozen.input;
                    }
                    checkRun();
                    failureStage = "generation";
                    const test = weeklyReviewTestPorts(input);
                    if (test) {
                        await repository.recordJudgeDeployment(
                            current,
                            reserved.id,
                            judgeDeploymentDiagnostics(
                                test.generation.modelId,
                                test.judge.modelId,
                                sharedJudgeAllowed
                            )
                        );
                        return runWeeklyReviewV21(input, {
                            ...test,
                            ...budgetPorts,
                            authorizeDispatch,
                            onGenerationComplete,
                            allowSharedJudgeDeployment: sharedJudgeAllowed,
                            recovery: recoveryPorts,
                        });
                    }
                    // Inside the workspace scope: a refused scope throws here.
                    const plan = weeklyReviewModelPlan(currentChatModelsConfig());
                    const { generationRoute, judgeRoute } = plan;
                    const generation = resolveConfiguredChatModel({
                        route: generationRoute,
                        reasoningControl: weeklyReviewGenerationReasoningControl(generationRoute),
                        maxRetries: 0,
                        maxOutputTokens: WEEKLY_REVIEW_GENERATION_MAX_OUTPUT_TOKENS,
                        timeoutMs: TOPIC_FIRST_LIMITS.generationMs,
                        providerRetry: retryPolicy("generation"),
                    });
                    const judge = resolveConfiguredChatModel({
                        route: judgeRoute,
                        ...(plan.judgeConfig ? { config: plan.judgeConfig } : {}),
                        maxRetries: 0,
                        maxOutputTokens: 6000,
                        timeoutMs: TOPIC_FIRST_LIMITS.judgeMs,
                        providerRetry: retryPolicy("judge"),
                    });
                    const repairModel = (
                        kind: "citation_repair" | "format_repair",
                        maxOutputTokens: number,
                        timeoutMs: number
                    ) => {
                        const model = resolveConfiguredChatModel({
                            route: generationRoute,
                            maxRetries: 0,
                            maxOutputTokens,
                            timeoutMs,
                            providerRetry: retryPolicy(kind),
                        });
                        // Repair uses its own contract for the structured patch.
                        const chat = model.chat;
                        if (
                            chat &&
                            "modelKwargs" in chat &&
                            chat.modelKwargs &&
                            typeof chat.modelKwargs === "object" &&
                            Object.hasOwn(chat.modelKwargs, "response_format")
                        ) {
                            const modelKwargs = { ...chat.modelKwargs };
                            Reflect.deleteProperty(modelKwargs, "response_format");
                            chat.modelKwargs = modelKwargs;
                        }
                        return model;
                    };
                    const compactionGeneration = repairModel(
                        "format_repair",
                        WEEKLY_REVIEW_GENERATION_MAX_OUTPUT_TOKENS,
                        COMPACTION_REPAIR_TIMEOUT_MS
                    );
                    if (
                        generation.behavior.parameters.maxOutputTokens !== "supported" ||
                        judge.behavior.parameters.maxOutputTokens !== "supported"
                    )
                        throw Error("review_model_unavailable");
                    await repository.recordJudgeDeployment(
                        current,
                        reserved.id,
                        judgeDeploymentDiagnostics(
                            generation.modelId,
                            judge.modelId,
                            sharedJudgeAllowed
                        )
                    );
                    return runWeeklyReviewV21(input, {
                        generation,
                        judge,
                        compactionGeneration,
                        compactionTimeoutMs: COMPACTION_REPAIR_TIMEOUT_MS,
                        ...budgetPorts,
                        authorizeDispatch,
                        authorizeCompaction: () =>
                            authorizeRepair("format_repair", COMPACTION_REPAIR_TIMEOUT_MS),
                        onGenerationSchemaIssues: async issues => {
                            if (!generationAttemptId)
                                throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                            await repository.recordGenerationSchemaIssues(
                                current,
                                reserved.id,
                                generationAttemptId,
                                issues
                            );
                        },
                        onGenerationShape: async shape => {
                            generationShape = shape;
                            if (!generationAttemptId)
                                throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                            await repository.recordGenerationShape(
                                current,
                                reserved.id,
                                generationAttemptId,
                                shape
                            );
                        },
                        onDeterministicFit: async record => {
                            deterministicFit = record;
                            if (!generationAttemptId)
                                throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                            await repository.recordDeterministicFit(
                                current,
                                reserved.id,
                                generationAttemptId,
                                record
                            );
                        },
                        onCompaction: async record => {
                            compactionRepair = record;
                            if (!generationAttemptId)
                                throw new WeeklyReviewConflict("invalid_provider_attempt", 400);
                            await repository.recordCompactionRepair(
                                current,
                                reserved.id,
                                generationAttemptId,
                                record
                            );
                        },
                        onGenerationComplete,
                        allowSharedJudgeDeployment: sharedJudgeAllowed,
                        recovery: recoveryPorts,
                    });
                }
            ),
            phaseTimeout,
        ]);
        checkRun();
        const report = {
            ...result.report,
            topics: result.report.topics.map((topic, index) => ({
                ...topic,
                id: "topic-" + index,
            })),
        };
        stage("saving");
        failureStage = "admission";
        await repository.accept(current, reserved.id, {
            report,
            evidence: {
                ...result.evidence,
                retrievalMode: "topic-first",
                qualityEvidence:
                    process.env.VANTAGE_WEEKLY_REVIEW_TEST_PROVIDER === "true"
                        ? "injected-deterministic"
                        : result.evidence.judgeIndependent
                          ? "independent-configured-models"
                          : "shared-judge-test",
            },
            expectedActiveId: args.expectedActiveId,
            deadlineAt: runDeadlineAt,
        });
        return repository.get(actor, reserved.id);
    } catch (error) {
        terminal = true;
        const currentSnapshot = weeklyReviewDiagnosticSnapshot(error);
        const code = safeWeeklyReviewFailureCode(
            error instanceof WeeklyReviewConflict
                ? error.code
                : error instanceof Error
                  ? error.message
                  : undefined
        );
        const classified = weeklyReviewFailureRecord(code);
        const timedOut = Date.now() >= runDeadlineAt || classified.statusClass === "timeout";
        const snapshot = currentSnapshot ?? (timedOut ? lastRecoveryFailure : undefined);
        const finalRules = snapshot
            ? [...snapshot.ruleCodes, ...(timedOut ? ["review_deadline_exceeded" as const] : [])]
            : lastRecoveryCodes;
        if (recoveryStep && !dispatchedRecovery.has(recoveryKey(recoveryStep)))
            recordDispatchRefusal(recoveryStep, error);
        const diagnostic = weeklyReviewFailureRecord(code, {
            stage: timedOut
                ? (activeProviderStage ?? failureStage)
                : (snapshot?.stage ?? failureStage),
            compactionRepair: snapshot?.compactionRepair ?? compactionRepair,
            generationShape: snapshot?.generationShape ?? generationShape,
            deterministicFit,
            schemaIssues: snapshot?.schemaIssues,
            criticalExpectations: snapshot?.criticalExpectations,
            recovery: {
                steps: [...dispatchedRecovery.values()],
                ...(timedOut ? { timedOut: true } : {}),
            },
            dispatchRefusals: [...dispatchRefusals.values()],
            ...(snapshot
                ? {
                      statusClass:
                          Date.now() >= runDeadlineAt || classified.statusClass === "timeout"
                              ? "timeout"
                              : classified.statusClass === "authority"
                                ? "authority"
                                : "validation",
                      validatorCodes: snapshot.stage === "judge" ? [] : finalRules,
                      judgeCodes: snapshot.stage === "judge" ? finalRules : [],
                  }
                : classified.statusClass === "unknown" &&
                    lastOutcome &&
                    lastOutcome.statusClass !== "success"
                  ? {
                        statusClass:
                            lastOutcome.statusClass === "deadline" ||
                            lastOutcome.statusClass === "aborted"
                                ? "timeout"
                                : "provider",
                    }
                  : {}),
            ...(!snapshot && lastRecoveryCodes.length
                ? {
                      validatorCodes: lastRecoveryFailureStage === "judge" ? [] : lastRecoveryCodes,
                      judgeCodes: lastRecoveryFailureStage === "judge" ? lastRecoveryCodes : [],
                  }
                : {}),
            counts: {
                sourceUnits: snapshot?.counts.sourceUnits ?? input.sources.length,
                evidenceBytes:
                    snapshot?.counts.evidenceBytes ??
                    input.sources.reduce(
                        (sum, source) => sum + Buffer.byteLength(source.text, "utf8"),
                        0
                    ),
                // Exact prepared transport bytes only; no HTTP attempt means this stays unknown.
                messageBytes,
                citationsChecked: snapshot?.counts.citationsChecked ?? null,
                citationsFailed: snapshot?.counts.citationsFailed ?? null,
                providerAttempts,
                providerFailures,
            },
        });
        const persistedFailure = await repository.fail(actor, reserved.id, code, diagnostic);
        try {
            const failure = { ...(persistedFailure ?? diagnostic) };
            if (onFailure && failure.criticalExpectations?.length) {
                // Recheck read authority before returning frozen source addresses.
                delete failure.criticalExpectations;
                const currentFailure = await repository
                    .status(actor, reserved.id)
                    .catch(() => null);
                if (currentFailure?.failureRecord?.criticalExpectations)
                    failure.criticalExpectations =
                        currentFailure.failureRecord.criticalExpectations;
            }
            onFailure?.(failure);
        } catch {
            /* An observer cannot change the run. */
        }
        console.error("[vantage] candidate not admitted", {
            runId: reserved.id,
            code: diagnostic.code,
            stage: diagnostic.stage,
            statusClass: diagnostic.statusClass,
        });
        if (error instanceof WeeklyReviewConflict) throw error;
        throw new WeeklyReviewConflict("candidate_not_admitted", 409);
    } finally {
        if (runTimer) clearTimeout(runTimer);
    }
}
