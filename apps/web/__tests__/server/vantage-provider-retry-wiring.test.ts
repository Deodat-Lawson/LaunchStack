import {
    runWeeklyReviewV21,
    WeeklyReviewDiagnosticError,
} from "@launchstack/pipelines/vantage/weekly-review-v21";
import { createWeeklyReviewAuthority } from "~/server/vantage/weekly-review-authority";
import { createWeeklyReviewRepository } from "~/server/vantage/weekly-review-repository";
import { generateWeeklyReview, weeklyReviewDatabase } from "~/server/vantage/weekly-review-service";
import {
    prewarmTopicDigests,
    prepareTopicSelection,
    resolveTopicSelectionProviders,
    type TopicSelectionRetry,
} from "~/server/vantage/weekly-review-topic-run";
import { resolveConfiguredChatModel } from "~/lib/models";
import { getEngine } from "~/server/engine";
import { resolveDocumentDigestProvider } from "~/server/vantage/document-digest-provider";
import { WeeklyReviewConflict } from "~/server/vantage/weekly-review-types";
import {
    runWithChatModelsScope,
    type ChatProviderRetryPolicy,
    type ResolveChatModelOptions,
} from "@launchstack/llm";
import { getAppChatModelsConfig } from "~/server/chat-models";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";
import { env as appEnv } from "~/env";

jest.mock("~/server/engine", () => ({ getEngine: jest.fn() }));
jest.mock("~/server/beta-apps", () => ({
    requireBetaAppContext: async () => ({
        success: true,
        data: {
            companyId: 1n,
            authUserId: "owner",
            role: "owner",
            can: () => true,
            documentScope: async () => ({ kind: "everything" }),
        },
    }),
}));
jest.mock("~/lib/models", () => ({ resolveConfiguredChatModel: jest.fn() }));
jest.mock("~/server/vantage/weekly-review-generation-effort", () => ({
    weeklyReviewGenerationReasoningControl: () => undefined,
}));
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: jest.fn(
        async (_company: unknown, _scope: unknown, work: () => unknown) => work()
    ),
}));
jest.mock("~/server/vantage/weekly-review-authority", () => ({
    createWeeklyReviewAuthority: jest.fn(),
}));
jest.mock("~/server/vantage/weekly-review-repository", () => ({
    createWeeklyReviewRepository: jest.fn(),
}));
jest.mock("~/server/vantage/weekly-review-topic-run", () => ({
    ...jest.requireActual("~/server/vantage/weekly-review-topic-run"),
    prewarmTopicDigests: jest.fn(),
    prepareTopicSelection: jest.fn(),
    resolveTopicSelectionProviders: jest.fn(),
}));
jest.mock("~/server/vantage/weekly-review-test-provider", () => ({
    weeklyReviewTestPorts: () => null,
}));
jest.mock("@launchstack/pipelines/vantage", () =>
    jest.requireActual("../../../../pipelines/src/vantage/week")
);
jest.mock("@launchstack/pipelines/vantage/weekly-review-v21", () => ({
    ...jest.requireActual("../../../../pipelines/src/vantage/weekly-review-v21"),
    runWeeklyReviewV21: jest.fn(),
}));

const schemaIssues = [{ path: "$.topics[0].recommendation", rule: "invalid_type" }] as const;
const generationShape = {
    bytes: 2200,
    topicCount: 1,
    keyFigureCount: 0,
    topics: [],
    textLengths: {},
};
const compactionBefore = {
    classes: ["schema_size"],
    before: generationShape,
    outcome: "attempted",
} as const;
const compactionAfter = {
    ...compactionBefore,
    after: { ...generationShape, bytes: 1700 },
    outcome: "succeeded",
} as const;

function fixture(
    mode:
        | "success"
        | "revoke"
        | "creation"
        | "late_creation"
        | "raw"
        | "typed"
        | "repair"
        | "format_repair"
        | "scalar_recovery"
        | "recovery"
        | "recovery_revoke"
        | "recovery_deadline"
        | "revision_deadline"
        | "deadline" = "success"
) {
    jest.mocked(getEngine).mockReturnValue({
        dbHandle: { client: { options: { max: 10 } } },
    } as never);
    const env = jest.replaceProperty(process, "env", {
        ...process.env,
        VANTAGE_WEEKLY_REVIEW_ENABLED: "true",
        VANTAGE_TOPIC_FIRST_PROVIDER: "configured",
    });
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => {});
    const transaction = jest
        .spyOn(weeklyReviewDatabase, "transaction")
        .mockImplementation(work => work(async () => []));
    const actor = { companyId: "1", userId: "owner" };
    const input = {
        candidateId: "run",
        week: "2026-11-09",
        asOf: "2026-11-16T00:00:00.000Z",
        role: "owner",
        sources: [
            {
                ref: "doc:1@1",
                text: "PRIVATE_SOURCE",
                title: "private",
                purpose: "company-architecture",
            },
        ],
        mandatoryCoverage: { required: 1, included: 1 },
    };
    const manifest = {
        configuration: { provider: "configured" },
        fixedDependencies: [],
        epoch: "2",
    };
    const authority = {
        collectWeeklyReviewContext: jest.fn(async () => ({
            ...input,
            authorityEpoch: "2",
            topicSeed: { documents: [], manifest },
        })),
        assertTopicStep: jest.fn(async () => {}),
    };
    jest.mocked(createWeeklyReviewAuthority).mockReturnValue(authority as never);
    const repository = {
        findByKey: jest.fn(async () => null),
        liveRun: jest.fn(async () => null),
        reserveTopic: jest.fn(async () => ({ created: true, id: "run" })),
        beginDigestPreparation: jest.fn(),
        recordDigestPreparation: jest.fn(),
        recordExploration: jest.fn(),
        recordJudgeDeployment: jest.fn(),
        claimExploration: jest.fn(async () => Date.now() + 150000),
        freezeTopic: jest.fn(async () => ({ input })),
        authorizeDispatch: jest.fn(),
        revalidateDispatch: jest.fn(),
        beginProviderAttempt: jest.fn(
            async (
                _actor: unknown,
                _id: unknown,
                info: {
                    stage: string;
                    attempt: number;
                    recoveryStep?: {
                        generation: number;
                        revision: number;
                        judgeAttempt?: number;
                        scalarAttempt?: number;
                    };
                }
            ) => {
                if (mode === "recovery_revoke" && info.recoveryStep?.revision === 1)
                    throw new WeeklyReviewConflict("source_authority_changed");
                if (mode === "revoke" && info.stage === "generation" && info.attempt === 2)
                    throw new WeeklyReviewConflict("source_authority_changed");
                if (mode === "late_creation" && info.stage === "generation")
                    process.env.VANTAGE_WEEKLY_REVIEW_ENABLED = "false";
                return (
                    info.stage +
                    "-" +
                    info.attempt +
                    (info.recoveryStep
                        ? `-${info.recoveryStep.generation}-${info.recoveryStep.revision}`
                        : "")
                );
            }
        ),
        completeProviderAttempt: jest.fn(),
        recordGenerationSchemaIssues: jest.fn(),
        recordGenerationShape: jest.fn(),
        recordCompactionRepair: jest.fn(),
        recordProviderRecoveryOutcome: jest.fn(),
        accept: jest.fn(),
        get: jest.fn(async () => ({ id: "run" })),
        fail: jest.fn(),
    };
    jest.mocked(createWeeklyReviewRepository).mockReturnValue(repository as never);
    let topicRetry: TopicSelectionRetry;
    const deadlines: Record<string, number[]> = {};
    const simulate = async (stage: string, policy: ChatProviderRetryPolicy) => {
        for (const attempt of [1, 2]) {
            const settle = await policy.beforeAttempt({ attempt, messageBytes: 123 });
            policy.onDispatch?.();
            (deadlines[stage] ??= []).push(policy.deadlineAt);
            await settle({
                statusClass: attempt === 1 ? "unavailable" : "success",
                httpStatus: attempt === 1 ? 503 : 200,
            });
            if (mode === "creation" && stage === "generation" && attempt === 1)
                process.env.VANTAGE_WEEKLY_REVIEW_ENABLED = "false";
        }
    };
    jest.mocked(resolveTopicSelectionProviders).mockImplementation(
        async (_seed, _override, retry) => {
            topicRetry = retry!;
            return { digest: jest.fn(), exploration: jest.fn() } as never;
        }
    );
    jest.mocked(prewarmTopicDigests).mockImplementation(async () => {
        await simulate("digest", topicRetry.digest());
        return {
            digests: new Map(),
            digestIds: [],
            timing: {
                digestStartedAt: new Date().toISOString(),
                digestCompletedAt: new Date().toISOString(),
                digestDurationMs: 0,
            },
        };
    });
    jest.mocked(prepareTopicSelection).mockImplementation(async options => {
        await simulate("exploration", topicRetry.exploration(options.deadlineAt - 5000));
        return null;
    });
    const models: ResolveChatModelOptions[] = [];
    const chats: { modelKwargs: Record<string, unknown> }[] = [];
    jest.mocked(resolveConfiguredChatModel).mockImplementation(options => {
        models.push(options!);
        const chat = { modelKwargs: { response_format: { type: "json_schema" } } };
        chats.push(chat);
        return {
            modelId: "fake",
            behavior: { parameters: { maxOutputTokens: "supported" } },
            chat,
        } as never;
    });
    jest.mocked(runWeeklyReviewV21).mockImplementation(async (_input, ports) => {
        if (
            mode === "scalar_recovery" ||
            mode === "recovery" ||
            mode === "recovery_revoke" ||
            mode === "recovery_deadline" ||
            mode === "revision_deadline"
        ) {
            const call = async (
                step: Parameters<NonNullable<typeof ports.recovery>["beforeCall"]>[0],
                codes: Parameters<NonNullable<typeof ports.recovery>["onOutcome"]>[1] = []
            ) => {
                const started = Date.now();
                await ports.recovery!.beforeCall(step, started + 60_000);
                if (step.stage === "format_repair") await ports.authorizeCompaction!();
                else await ports.authorizeDispatch(step.stage);
                const model =
                    models[step.stage === "generation" ? 0 : step.stage === "judge" ? 1 : 2]!;
                const settle = await model.providerRetry!.beforeAttempt({
                    attempt: 1,
                    messageBytes: 321,
                });
                model.providerRetry!.onDispatch?.();
                if (mode === "revision_deadline" && step.revision === 1)
                    await new Promise(() => {});
                await settle({ statusClass: "success", httpStatus: 200, dispatched: true });
                if (step.stage === "generation") await ports.onGenerationShape?.(generationShape);
                await ports.recovery!.onOutcome(step, codes);
            };
            await call({ generation: 1, revision: 0, stage: "generation" });
            if (mode === "scalar_recovery") {
                for (const scalarAttempt of [1, 2, 3]) {
                    await call({
                        generation: 1,
                        revision: 0,
                        stage: "format_repair",
                        scalarAttempt,
                    });
                }
                await call({ generation: 1, revision: 0, stage: "judge", judgeAttempt: 1 });
                return { report: { topics: [] }, evidence: {} } as never;
            }
            await call({ generation: 1, revision: 0, stage: "judge", judgeAttempt: 1 }, [
                "judge_evidence_quote_invalid",
            ]);
            await call({ generation: 1, revision: 0, stage: "judge", judgeAttempt: 2 }, [
                "judge_critical_expectation_missed",
            ]);
            if (mode === "recovery_deadline" || mode === "revision_deadline")
                await ports.recovery!.onFailure?.({
                    stage: "judge",
                    ruleCodes: [
                        "judge_admission_failed",
                        "judge_critical_expectation_missed",
                        "judge_metric_coverage_below_threshold",
                    ],
                    counts: {
                        sourceUnits: 1,
                        evidenceBytes: 14,
                        messageBytes: 321,
                        citationsChecked: 4,
                        citationsFailed: 0,
                    },
                    criticalExpectations: [
                        { expectationId: "required-0", sourceRef: "doc:1@1", verdict: "partial" },
                    ],
                });
            await call({ generation: 1, revision: 1, stage: "generation" });
            if (mode === "recovery_deadline") {
                await ports.recovery!.beforeCall(
                    { generation: 1, revision: 1, stage: "judge", judgeAttempt: 1 },
                    Date.now() + 120000
                );
                await ports.authorizeDispatch("judge");
                const policy = models[1]!.providerRetry!;
                await policy.beforeAttempt({ attempt: 1, messageBytes: 321 });
                policy.onDispatch?.();
                await new Promise(() => {});
            }
            await call({ generation: 1, revision: 1, stage: "judge", judgeAttempt: 1 });
            return { report: { topics: [] }, evidence: {} } as never;
        }
        await ports.authorizeDispatch("generation");
        await simulate("generation", models[0]!.providerRetry!);
        await ports.onGenerationShape?.(generationShape);
        if (mode === "raw")
            throw Object.assign(Error("PRIVATE_PROVIDER_RESPONSE"), {
                code: "PRIVATE_ERROR_CODE",
                cause: { message: "PRIVATE_SOURCE" },
            });
        if (mode === "typed")
            throw new WeeklyReviewDiagnosticError("PRIVATE_VALIDATOR_TEXT", {
                stage: "generation_validation",
                ruleCodes: ["invalid_source_citation"],
                counts: {
                    sourceUnits: 1,
                    evidenceBytes: 14,
                    messageBytes: null,
                    citationsChecked: 3,
                    citationsFailed: 1,
                },
            });
        ports.onGenerationComplete?.();
        if (mode === "repair" || mode === "format_repair") {
            if (mode === "format_repair") await ports.onGenerationSchemaIssues!(schemaIssues);
            await ports.onCompaction!({
                ...compactionBefore,
                classes: [mode === "repair" ? "citation" : "schema_size"],
            });
            await ports.authorizeCompaction!();
            const policy = models[2]!.providerRetry!;
            const settle = await policy.beforeAttempt({ attempt: 1, messageBytes: 190 });
            policy.onDispatch?.();
            await settle({ statusClass: "success", httpStatus: 200, dispatched: true });
            await expect(policy.beforeAttempt({ attempt: 2, messageBytes: 190 })).rejects.toThrow(
                "invalid_provider_attempt"
            );
            await ports.onCompaction!({
                ...compactionAfter,
                classes: [mode === "repair" ? "citation" : "schema_size"],
            });
        }
        await ports.authorizeDispatch("judge");
        await simulate("judge", models[1]!.providerRetry!);
        if (mode === "repair" || mode === "format_repair")
            throw new WeeklyReviewDiagnosticError("judge_admission_failed", {
                stage: "judge",
                ruleCodes: ["judge_admission_failed", "judge_critical_expectation_missed"],
                counts: {
                    sourceUnits: 1,
                    evidenceBytes: 14,
                    messageBytes: null,
                    citationsChecked: 4,
                    citationsFailed: 0,
                },
            });
        if (mode === "deadline") await new Promise(() => {});
        return { report: { topics: [] }, evidence: {} } as never;
    });
    return {
        actor,
        authority,
        repository,
        errorLog,
        deadlines,
        models,
        chats,
        run: () =>
            generateWeeklyReview(actor, {
                weekStart: "2026-11-09",
                key: "key",
                expectedActiveId: null,
            }),
        restore: () => {
            env.restore();
            errorLog.mockRestore();
            transaction.mockRestore();
        },
    };
}
beforeEach(() => jest.clearAllMocks());

it("keeps each digest segment inside 60 seconds and passes the same narrowed policy to the model", async () => {
    const started = Date.now();
    const policy: ChatProviderRetryPolicy = {
        deadlineAt: started + 180000,
        beforeAttempt: jest.fn(),
    };
    const resolve = jest.fn(() => ({
        chat: {
            invoke: jest.fn(async () => ({
                content: JSON.stringify({ headline: "safe", items: [] }),
            })),
        },
        prepareMessages: (messages: unknown) => messages,
    }));
    const provider = resolveDocumentDigestProvider(resolve as never, {
        providerRetry: () => policy,
    });
    await provider({ title: "PRIVATE_TITLE", text: "PRIVATE_SOURCE" });
    const options = resolve.mock.calls[0] as unknown as [ResolveChatModelOptions];
    expect(options[0]).toMatchObject({ maxRetries: 0, timeoutMs: 60000 });
    expect(options[0].providerRetry).toBe(policy);
    expect(policy.deadlineAt).toBeLessThanOrEqual(started + 60100);
});

it("records schema issues on the successful physical Generation before reserving a format repair", async () => {
    const f = fixture("format_repair");
    try {
        await expect(f.run()).rejects.toThrow("candidate_not_admitted");
        expect(f.models[2]).toMatchObject({ route: f.models[0]!.route, maxRetries: 0 });
        expect(f.chats[2]!.modelKwargs).not.toHaveProperty("response_format");
        expect(f.repository.recordGenerationSchemaIssues).toHaveBeenCalledWith(
            expect.anything(),
            "run",
            "generation-2",
            schemaIssues
        );
        const formatCalls = f.repository.beginProviderAttempt.mock.calls.flatMap((call, index) =>
            call[2].stage === "format_repair" ? [index] : []
        );
        expect(formatCalls).toHaveLength(1);
        expect(f.repository.recordGenerationSchemaIssues.mock.invocationCallOrder[0]).toBeLessThan(
            f.repository.beginProviderAttempt.mock.invocationCallOrder[formatCalls[0]!]!
        );
        expect(f.repository.fail).toHaveBeenCalledWith(
            expect.anything(),
            "run",
            "judge_admission_failed",
            expect.objectContaining({
                stage: "judge",
                compactionRepair: compactionAfter,
                generationShape,
            })
        );
    } finally {
        f.restore();
    }
});

it("journals all four stages and gives digest preparation its own deadline", async () => {
    const f = fixture();
    const started = Date.now();
    try {
        await expect(f.run()).resolves.toEqual({ id: "run" });
        expect(f.repository.beginProviderAttempt).toHaveBeenCalledTimes(8);
        expect(f.repository.completeProviderAttempt).toHaveBeenCalledTimes(8);
        expect(f.authority.assertTopicStep).toHaveBeenCalledTimes(5);
        for (const values of Object.values(f.deadlines)) expect(values[0]).toBe(values[1]);
        expect(f.deadlines.digest![0]).toBeGreaterThan(started + 300000);
        expect(f.deadlines.digest![0]).toBeLessThanOrEqual(started + 600100);
        expect(f.deadlines.exploration![0]).toBeLessThanOrEqual(started + 145100);
        expect(f.deadlines.generation![0]).toBeLessThanOrEqual(started + 90100);
        expect(f.deadlines.judge![0]).toBeLessThanOrEqual(started + 120100);
        expect(f.repository.beginProviderAttempt).toHaveBeenCalledWith(
            expect.anything(),
            "run",
            expect.objectContaining({
                stage: "generation",
                attempt: 2,
                snapshotHash: expect.any(String),
                expectedActiveId: null,
            })
        );
    } finally {
        f.restore();
    }
});
it("starts the five-minute review clock after digest preparation has completed", async () => {
    const f = fixture();
    const started = Date.now();
    let now = started;
    const clock = jest.spyOn(Date, "now").mockImplementation(() => now);
    const originalPrewarm = jest.mocked(prewarmTopicDigests).getMockImplementation()!;
    jest.mocked(prewarmTopicDigests).mockImplementation(async options => {
        const result = await originalPrewarm(options);
        now += 320000;
        return result;
    });
    try {
        await expect(f.run()).resolves.toEqual({ id: "run" });
        expect(f.repository.accept).toHaveBeenCalledWith(
            expect.anything(),
            "run",
            expect.objectContaining({ deadlineAt: started + 320000 + 300000 })
        );
    } finally {
        clock.mockRestore();
        f.restore();
    }
});
it("journals each explicit recovery call once and revalidates later calls against the same freeze", async () => {
    const f = fixture("recovery");
    try {
        const started = Date.now();
        await expect(f.run()).resolves.toEqual({ id: "run" });
        expect(f.models.map(model => model.providerRetry?.maxAttempts)).toEqual([1, 1, 1]);
        expect(f.repository.authorizeDispatch).toHaveBeenCalledTimes(2);
        expect(f.repository.revalidateDispatch).toHaveBeenCalledTimes(3);
        const attempts = f.repository.beginProviderAttempt.mock.calls.map(call => call[2]);
        expect(
            attempts.filter(attempt => attempt.stage === "judge").map(attempt => attempt.attempt)
        ).toEqual([1, 2, 1]);
        expect(f.repository.recordProviderRecoveryOutcome).toHaveBeenCalledTimes(5);
        expect(f.repository.recordGenerationShape.mock.calls.map(call => call[2])).toEqual([
            "generation-1-1-0",
            "generation-1-1-1",
        ]);
        const accepted = f.repository.accept.mock.calls[0] as unknown as unknown[];
        expect(accepted[2]).toMatchObject({ deadlineAt: expect.any(Number) });
        expect((accepted[2] as { deadlineAt: number }).deadlineAt).toBeLessThanOrEqual(
            started + 300_100
        );
    } finally {
        f.restore();
    }
});
it("keeps each scalar send and outcome on its own recovered provider attempt", async () => {
    const f = fixture("scalar_recovery");
    try {
        await expect(f.run()).resolves.toEqual({ id: "run" });
        const sends = f.repository.beginProviderAttempt.mock.calls
            .map(call => call[2])
            .filter(attempt => attempt.stage === "format_repair");
        expect(sends.map(attempt => attempt.attempt)).toEqual([1, 2, 3]);
        expect(sends.map(attempt => attempt.recoveryStep?.scalarAttempt)).toEqual([1, 2, 3]);
        const outcomes = f.repository.recordProviderRecoveryOutcome.mock.calls.map(call =>
            call.slice(2)
        );
        for (const ordinal of [1, 2, 3]) {
            expect(outcomes).toContainEqual([
                `format_repair-${ordinal}-1-0`,
                {
                    step: {
                        generation: 1,
                        revision: 0,
                        stage: "format_repair",
                        scalarAttempt: ordinal,
                    },
                    codes: [],
                },
            ]);
        }
    } finally {
        f.restore();
    }
});
it("stops recovery after authority revocation before the revision dispatch", async () => {
    const f = fixture("recovery_revoke");
    try {
        await expect(f.run()).rejects.toThrow("source_authority_changed");
        expect(f.repository.accept).not.toHaveBeenCalled();
        expect(f.repository.recordProviderRecoveryOutcome).toHaveBeenCalledTimes(3);
        expect(f.repository.fail).toHaveBeenCalledWith(
            f.actor,
            "run",
            "source_authority_changed",
            expect.objectContaining({
                statusClass: "authority",
                dispatchRefusals: [
                    {
                        step: { generation: 1, revision: 1, stage: "generation" },
                        code: "source_authority_changed",
                    },
                ],
                recovery: expect.objectContaining({
                    steps: [
                        { generation: 1, revision: 0, stage: "generation", codes: [] },
                        {
                            generation: 1,
                            revision: 0,
                            stage: "judge",
                            judgeAttempt: 1,
                            codes: ["judge_evidence_quote_invalid"],
                        },
                        {
                            generation: 1,
                            revision: 0,
                            stage: "judge",
                            judgeAttempt: 2,
                            codes: ["judge_critical_expectation_missed"],
                        },
                    ],
                }),
            })
        );
    } finally {
        f.restore();
    }
});
it("journals one physical repair on the Generation deployment and keeps the result on later Judge failure", async () => {
    const f = fixture("repair");
    try {
        await expect(f.run()).rejects.toThrow("candidate_not_admitted");
        expect(f.models[2]).toMatchObject({ route: f.models[0]!.route, maxRetries: 0 });
        expect(f.chats[0]!.modelKwargs).toHaveProperty("response_format");
        expect(f.chats[2]!.modelKwargs).not.toHaveProperty("response_format");
        expect(
            f.repository.beginProviderAttempt.mock.calls
                .map(call => call[2])
                .filter(attempt => attempt.stage === "format_repair")
        ).toEqual([
            expect.objectContaining({
                attempt: 1,
                snapshotHash: expect.any(String),
                expectedActiveId: null,
                messageBytes: 190,
            }),
        ]);
        expect(f.repository.fail).toHaveBeenCalledWith(
            f.actor,
            "run",
            "judge_admission_failed",
            expect.objectContaining({
                compactionRepair: { ...compactionAfter, classes: ["citation"] },
                judgeCodes: ["judge_admission_failed", "judge_critical_expectation_missed"],
            })
        );
    } finally {
        f.restore();
    }
});
it.each([false, true])(
    "refuses a Judge sharing the Generation model before reserving unless allowed (%s)",
    async allowed => {
        const f = fixture();
        process.env.VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT = String(allowed);
        const deployment = getAppChatModelsConfig(appEnv.server);
        const models = new Map(deployment.models);
        models.delete("judge");
        // The workspace's own models have no separate judge entry.
        jest.mocked(withWorkspaceChatModels).mockImplementationOnce(
            async (_company, scope, work) => {
                expect(scope).toMatchObject({ feature: "vantage", userId: "owner" });
                return runWithChatModelsScope(
                    { source: "workspace", config: { ...deployment, models } },
                    work
                );
            }
        );
        try {
            if (allowed) {
                await f.run();
                expect(f.repository.reserveTopic).toHaveBeenCalled();
            } else {
                await expect(f.run()).rejects.toThrow("independent_judge_required");
                expect(f.authority.collectWeeklyReviewContext).not.toHaveBeenCalled();
                expect(f.repository.reserveTopic).not.toHaveBeenCalled();
                expect(runWeeklyReviewV21).not.toHaveBeenCalled();
            }
        } finally {
            f.restore();
        }
    }
);
it.each([false, true])("captures the shared Judge switch %s before dispatch", async enabled => {
    const f = fixture();
    process.env.VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT = String(enabled);
    try {
        await f.run();
        expect(runWeeklyReviewV21).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ allowSharedJudgeDeployment: enabled })
        );
        expect(f.repository.recordJudgeDeployment).toHaveBeenCalledWith(expect.anything(), "run", {
            generationModel: "fake",
            judgeModel: "fake",
            independent: false,
            sharedDeploymentAllowed: enabled,
        });
        const recorded = f.repository.recordJudgeDeployment.mock.invocationCallOrder[0]!;
        const dispatched = f.repository.authorizeDispatch.mock.invocationCallOrder[0]!;
        expect(recorded).toBeLessThan(dispatched);
    } finally {
        f.restore();
    }
});
it.each(["revoke", "creation", "late_creation"] as const)(
    "stops a physical retry after %s changes and persists safe attempt counts",
    async mode => {
        const f = fixture(mode);
        try {
            await expect(f.run()).rejects.toThrow(
                mode === "revoke" ? "source_authority_changed" : "weekly_review_disabled"
            );
            expect(f.repository.accept).not.toHaveBeenCalled();
            expect(f.repository.completeProviderAttempt).toHaveBeenCalledTimes(5);
            if (mode === "late_creation")
                expect(f.repository.completeProviderAttempt).toHaveBeenLastCalledWith(
                    expect.anything(),
                    "run",
                    "generation-1",
                    { statusClass: "aborted", httpStatus: null, dispatched: false },
                    undefined
                );
            expect(f.repository.fail).toHaveBeenCalledWith(
                f.actor,
                "run",
                expect.any(String),
                expect.objectContaining({
                    stage: "generation",
                    counts: expect.objectContaining({
                        providerAttempts: 5,
                        providerFailures: 3,
                        messageBytes: 123,
                    }),
                })
            );
        } finally {
            f.restore();
        }
    }
);
it.each(["raw", "typed"] as const)(
    "persists %s terminal failures without response or validator text",
    async mode => {
        const f = fixture(mode);
        try {
            await expect(f.run()).rejects.toThrow("candidate_not_admitted");
            const failure = f.repository.fail.mock.calls[0] as unknown as unknown[];
            expect(failure[3]).toMatchObject({
                stage: mode === "typed" ? "generation_validation" : "generation",
                validatorCodes: mode === "typed" ? ["invalid_source_citation"] : [],
                counts: {
                    providerAttempts: 6,
                    providerFailures: 3,
                    messageBytes: 123,
                    citationsChecked: mode === "typed" ? 3 : null,
                    citationsFailed: mode === "typed" ? 1 : null,
                },
            });
            expect(JSON.stringify([failure, f.errorLog.mock.calls])).not.toMatch(
                /PRIVATE_SOURCE|PRIVATE_PROVIDER_RESPONSE|PRIVATE_ERROR_CODE|PRIVATE_VALIDATOR_TEXT/
            );
        } finally {
            f.restore();
        }
    }
);
it("bounds an ignoring stage by the original run deadline", async () => {
    jest.useFakeTimers();
    const f = fixture("deadline");
    try {
        const work = f.run();
        const rejection = expect(work).rejects.toThrow("review_deadline_exceeded");
        await jest.advanceTimersByTimeAsync(300000);
        await rejection;
        expect(f.repository.accept).not.toHaveBeenCalled();
        expect(f.repository.fail).toHaveBeenCalledWith(
            f.actor,
            "run",
            "review_deadline_exceeded",
            expect.objectContaining({ stage: "judge", statusClass: "timeout" })
        );
    } finally {
        f.restore();
        jest.useRealTimers();
    }
});

it.each([
    ["recovery_deadline", "judge"],
    ["revision_deadline", "generation"],
] as const)("keeps critical findings when %s names the active %s dispatch", async (mode, stage) => {
    jest.useFakeTimers();
    const f = fixture(mode);
    try {
        const work = f.run();
        const rejection = expect(work).rejects.toThrow("review_deadline_exceeded");
        await jest.advanceTimersByTimeAsync(300000);
        await rejection;
        expect(f.repository.accept).not.toHaveBeenCalled();
        expect(f.repository.fail).toHaveBeenCalledWith(
            f.actor,
            "run",
            "review_deadline_exceeded",
            expect.objectContaining({
                stage,
                statusClass: "timeout",
                validatorCodes: [],
                judgeCodes: expect.arrayContaining([
                    "judge_admission_failed",
                    "judge_critical_expectation_missed",
                    "judge_metric_coverage_below_threshold",
                    "review_deadline_exceeded",
                ]),
                criticalExpectations: [
                    { expectationId: "required-0", sourceRef: "doc:1@1", verdict: "partial" },
                ],
                recovery: expect.objectContaining({
                    timedOut: true,
                    steps: expect.arrayContaining([
                        expect.objectContaining({
                            generation: 1,
                            revision: 1,
                            stage: "generation",
                            codes: [],
                        }),
                    ]),
                }),
            })
        );
        expect(JSON.stringify(f.repository.fail.mock.calls)).not.toContain("PRIVATE_SOURCE");
    } finally {
        f.restore();
        jest.useRealTimers();
    }
});
