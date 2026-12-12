import { createWeeklyReviewRepository } from "~/server/vantage/weekly-review-repository";
import {
    topicInputHash,
    topicManifestHash,
    type TopicManifest,
} from "~/server/vantage/weekly-review-topic-types";
import type { WeeklyReviewDatabase, WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";
jest.mock("@launchstack/store/crypto", () => ({
    encryptSecret: jest.fn(),
    decryptSecret: jest.fn(),
}));

const id = "00000000-0000-4000-8000-000000000001";
const actor = { companyId: "1", userId: "owner" };
function fixture() {
    const manifest = {
        week: "2026-11-16",
        cutoff: "2026-11-22T00:00:00.000Z",
        asOf: "2026-11-22T00:00:00.000Z",
        epoch: "1",
        expectedActiveId: null,
        configuration: { provider: "configured", scoped: false },
        revisions: { policy: 1, preference: 1, role: null },
        topics: [],
        fixed: [],
        fixedDependencies: [],
        offered: [],
        lane: [],
        carryover: "unavailable",
    } as TopicManifest;
    const state = {
        row: {
            id,
            company_id: actor.companyId,
            owner_id: actor.userId,
            status: "reserved",
            week_start: manifest.week,
            review_version: 1,
            created_at: new Date().toISOString(),
            retrieval_mode: "topic_first",
            authority_epoch: "1",
            input_hash: topicInputHash(manifest),
            dependencies: [],
            generation_dispatched: true,
            judge_dispatched: false,
            exploration_dispatched: true,
            exploration_deadline_at: new Date(Date.now() + 60000).toISOString(),
            snapshot_hash: "snapshot",
            failure_code: null,
            failure_record: null,
            ciphertext: null,
            key_version: null,
        } as Record<string, unknown>,
        attempts: [] as Record<string, unknown>[],
        active: null as string | null,
        trace: { synthetic: true } as object | null,
        snapshotCommitment: { snapshotHash: "snapshot" } as Record<string, unknown>,
        usage: [] as Parameters<NonNullable<WeeklyReviewQuery["recordAiUsage"]>>[],
    };
    const meter = jest.fn(async () => {});
    const sqlLog: { sql: string; args: unknown[] }[] = [];
    let tail = Promise.resolve();
    const database: WeeklyReviewDatabase = {
        async transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T> {
            const wait = tail;
            let release!: () => void;
            tail = new Promise<void>(resolve => {
                release = resolve;
            });
            await wait;
            const local = structuredClone(state);
            const query: WeeklyReviewQuery = async (sql, args = []) => {
                sqlLog.push({ sql, args });
                if (sql.startsWith("SET ")) return [];
                if (sql.startsWith("SELECT * FROM pdr_ai_v2_vantage_weekly_review_runs"))
                    return args[0] === id && args[1] === actor.companyId && args[2] === actor.userId
                        ? [local.row]
                        : [];
                if (sql.startsWith("SELECT * FROM pdr_ai_v2_vantage_weekly_review_run_manifests"))
                    return [
                        {
                            manifest,
                            manifest_hash: topicManifestHash(manifest),
                            snapshot_commitment: local.snapshotCommitment,
                        },
                    ];
                if (sql.includes("AS judge_deployment"))
                    return [{ judge_deployment: local.snapshotCommitment.judgeDeployment }];
                if (sql.includes("jsonb_build_object('judgeDeployment'")) {
                    local.snapshotCommitment.judgeDeployment = JSON.parse(String(args[1]));
                    return [];
                }
                if (sql.startsWith("SELECT run_id"))
                    return local.active ? [{ run_id: local.active }] : [];
                if (
                    sql.startsWith("INSERT INTO pdr_ai_v2_vantage_weekly_review_provider_attempts")
                ) {
                    local.attempts.push({
                        id: args[0],
                        run_id: args[1],
                        company_id: args[2],
                        owner_id: args[3],
                        stage: args[4],
                        attempt_ordinal: args[5],
                        message_bytes: args[6],
                        recovery_step: typeof args[8] === "string" ? JSON.parse(args[8]) : null,
                        reserved_maximum_usd: args[9] ?? null,
                        started_at: new Date().toISOString(),
                        settled_at: null,
                        outcome: null,
                    });
                    return [];
                }
                if (sql.startsWith("SELECT outcome,settled_at"))
                    return local.attempts.filter(
                        a =>
                            a.id === args[0] &&
                            a.run_id === args[1] &&
                            a.company_id === args[2] &&
                            a.owner_id === args[3]
                    );
                if (sql.includes("SET estimate_metered_at=")) {
                    // Expiry meters unsettled attempts at an estimate, once, and leaves them unsettled.
                    const marked = local.attempts.filter(
                        a =>
                            a.run_id === args[0] &&
                            a.settled_at === null &&
                            !(a as { estimate_metered_at?: string }).estimate_metered_at
                    );
                    for (const a of marked)
                        (a as { estimate_metered_at?: string }).estimate_metered_at =
                            new Date().toISOString();
                    return marked;
                }
                if (sql.startsWith("UPDATE pdr_ai_v2_vantage_weekly_review_provider_attempts")) {
                    if (sql.includes("jsonb_set")) {
                        if (sql.includes("'{compactionRepair}'") && !sql.includes("WHERE id=$1")) {
                            for (const attempt of local.attempts.filter(
                                a =>
                                    a.run_id === args[0] &&
                                    a.stage === "format_repair" &&
                                    a.settled_at
                            ))
                                (attempt.outcome as Record<string, unknown>).compactionRepair =
                                    JSON.parse(String(args[3]));
                            return [];
                        }
                        const a = local.attempts.find(
                            a =>
                                a.id === args[0] &&
                                a.run_id === args[1] &&
                                a.company_id === args[2] &&
                                a.owner_id === args[3] &&
                                a.stage === "generation" &&
                                a.settled_at != null
                        );
                        const outcome = a?.outcome as Record<string, unknown> | undefined;
                        const key = sql.includes("'{deterministicFit}'")
                            ? "deterministicFit"
                            : sql.includes("'{compactionRepair}'")
                              ? "compactionRepair"
                              : sql.includes("'{generationShape}'")
                                ? "generationShape"
                                : "schemaIssues";
                        const existing = outcome?.[key] as Record<string, unknown> | undefined;
                        const next = JSON.parse(String(args[4])) as Record<string, unknown>;
                        const validTransition =
                            key === "compactionRepair" &&
                            existing?.outcome === "attempted" &&
                            JSON.stringify(existing.classes) === JSON.stringify(next.classes) &&
                            JSON.stringify(existing.before) === JSON.stringify(next.before);
                        if (
                            outcome?.statusClass !== "success" ||
                            (existing !== undefined &&
                                JSON.stringify(existing) !== args[4] &&
                                !validTransition)
                        )
                            return [];
                        outcome[key] = next;
                        return [{ id: a!.id }];
                    }
                    const a = local.attempts.find(a => a.id === args[0])!;
                    a.outcome = JSON.parse(String(args[1]));
                    a.settled_at = new Date().toISOString();
                    return [];
                }
                if (sql.startsWith("SELECT bool_or(stage='generation'")) {
                    return [
                        {
                            generation_settled: local.attempts.some(
                                a =>
                                    a.stage === "generation" &&
                                    a.settled_at &&
                                    (a.outcome as { statusClass: string }).statusClass === "success"
                            ),
                            schema_invalid: local.attempts.some(
                                a =>
                                    a.stage === "generation" &&
                                    Array.isArray(
                                        (a.outcome as Record<string, unknown> | null)?.schemaIssues
                                    )
                            ),
                            compaction_ready: local.attempts.some(
                                a =>
                                    a.stage === "generation" &&
                                    (
                                        (a.outcome as Record<string, unknown> | null)
                                            ?.compactionRepair as
                                            | Record<string, unknown>
                                            | undefined
                                    )?.outcome === "attempted"
                            ),
                            repair_reserved: local.attempts.some(
                                a => a.stage === "citation_repair" || a.stage === "format_repair"
                            ),
                        },
                    ];
                }
                if (sql.startsWith("SELECT count(*)")) {
                    const unresolved = local.attempts.filter(attempt => {
                        if (attempt.settled_at === null) return true;
                        const outcome = attempt.outcome as {
                            dispatched?: boolean;
                            statusClass?: string;
                            usage?: {
                                inputTokens?: number | null;
                                outputTokens?: number | null;
                                totalTokens?: number | null;
                            };
                        } | null;
                        if (
                            outcome?.dispatched === false ||
                            outcome?.statusClass === "connection_failed"
                        )
                            return false;
                        const { inputTokens, outputTokens, totalTokens } = outcome?.usage ?? {};
                        if (inputTokens != null && outputTokens != null) return false;
                        const known = inputTokens ?? outputTokens;
                        return totalTokens == null || known == null || totalTokens < known;
                    });
                    const lastGenerationWithSchemaIssues = [...local.attempts]
                        .reverse()
                        .find(
                            a =>
                                a.stage === "generation" &&
                                Array.isArray(
                                    (a.outcome as Record<string, unknown> | null)?.schemaIssues
                                )
                        );
                    return [
                        {
                            attempts: local.attempts.length,
                            pending_attempts: unresolved.length,
                            unpriced_attempts: unresolved.filter(
                                a => a.reserved_maximum_usd === null
                            ).length,
                            known_unresolved_usd: unresolved.reduce(
                                (sum, a) => sum + Number(a.reserved_maximum_usd ?? 0),
                                0
                            ),
                            unresolved_maximum_usd: unresolved.some(
                                a => a.reserved_maximum_usd === null
                            )
                                ? null
                                : unresolved.reduce(
                                      (sum, a) => sum + Number(a.reserved_maximum_usd),
                                      0
                                  ),
                            recovery_steps: local.attempts
                                .filter(a => {
                                    const outcome = a.outcome as {
                                        dispatched?: boolean;
                                        httpStatus?: number | null;
                                    } | null;
                                    return (
                                        a.recovery_step &&
                                        (outcome?.dispatched === true ||
                                            (outcome?.dispatched !== false &&
                                                outcome?.httpStatus != null))
                                    );
                                })
                                .map(a => ({
                                    ...(a.recovery_step as object),
                                    codes:
                                        (a.outcome as { recovery?: { codes: string[] } } | null)
                                            ?.recovery?.codes ?? [],
                                })),
                            citation_repair: local.attempts.some(
                                a => a.stage === "citation_repair"
                            ),
                            format_repair: local.attempts.some(a => a.stage === "format_repair"),
                            schema_issues: (
                                lastGenerationWithSchemaIssues?.outcome as
                                    | { schemaIssues?: unknown[] }
                                    | undefined
                            )?.schemaIssues,
                            deterministic_fit: (
                                [...local.attempts]
                                    .reverse()
                                    .find(
                                        a =>
                                            (a.outcome as Record<string, unknown> | null)
                                                ?.deterministicFit
                                    )?.outcome as Record<string, unknown> | undefined
                            )?.deterministicFit,
                            generation_shape: (
                                local.attempts.find(a => a.stage === "generation")?.outcome as
                                    | Record<string, unknown>
                                    | undefined
                            )?.generationShape,
                            compaction_repair: (
                                local.attempts.find(a => a.stage === "generation")?.outcome as
                                    | Record<string, unknown>
                                    | undefined
                            )?.compactionRepair,
                            model_attempts: local.attempts
                                .filter(a =>
                                    [
                                        "generation",
                                        "citation_repair",
                                        "format_repair",
                                        "judge",
                                    ].includes(String(a.stage))
                                )
                                .map(a => {
                                    const outcome = a.outcome as {
                                        finishReason?: string;
                                        usage?: { outputTokens?: number };
                                    } | null;
                                    return {
                                        stage: a.stage,
                                        attempt: a.attempt_ordinal,
                                        finishReason: outcome?.finishReason,
                                        outputTokens: outcome?.usage?.outputTokens,
                                    };
                                }),
                            failures: local.attempts.filter(
                                a =>
                                    a.outcome &&
                                    (a.outcome as { statusClass: string }).statusClass !== "success"
                            ).length,
                        },
                    ];
                }
                if (sql.startsWith("SELECT outcome,stage,message_bytes FROM"))
                    return [...local.attempts].reverse().slice(0, 1);
                if (sql.startsWith("SELECT id,stage,attempt_ordinal"))
                    return [...local.attempts].reverse();
                if (sql.includes("SET status='failed'")) {
                    local.row.status = "failed";
                    local.row.failure_code = sql.includes("dispatch_uncertain_expired")
                        ? "dispatch_uncertain_expired"
                        : args[3];
                    local.row.failure_record = JSON.parse(
                        String(sql.includes("dispatch_uncertain_expired") ? args[2] : args[4])
                    );
                    local.row.ciphertext = null;
                    local.row.key_version = null;
                    return [{ id }];
                }
                if (sql.includes("SET trace=NULL") && args[0] === id) {
                    local.trace = null;
                    return [];
                }
                if (sql.includes("SET failure_record=$2")) {
                    local.row.failure_record = JSON.parse(String(args[1]));
                    return [];
                }
                if (sql.startsWith("SELECT id,week_start,status")) return [local.row];
                return [];
            };
            query.recordAiUsage = async (...args) => {
                local.usage.push(args);
                await meter();
            };
            try {
                const result = await work(query);
                Object.assign(state, local);
                return result;
            } finally {
                release();
            }
        },
    };
    const authority = jest.fn(async () => {});
    return {
        state,
        sqlLog,
        authority,
        meter,
        repository: createWeeklyReviewRepository(database, authority),
    };
}
const start = (f: ReturnType<typeof fixture>, attempt = 1) =>
    f.repository.beginProviderAttempt(actor, id, {
        stage: "generation",
        attempt,
        messageBytes: 120,
        snapshotHash: "snapshot",
        expectedActiveId: null,
    });
const repair = (
    f: ReturnType<typeof fixture>,
    attempt = 1,
    stage: "citation_repair" | "format_repair" = "citation_repair"
) =>
    f.repository.beginProviderAttempt(actor, id, {
        stage,
        attempt,
        messageBytes: 130,
        snapshotHash: "snapshot",
        expectedActiveId: null,
    });

it("reserves one repair only after a settled successful Generation and records its later Judge failure", async () => {
    const f = fixture();
    await expect(repair(f)).rejects.toThrow("dispatch_already_reserved_or_invalid_order");
    const first = await start(f);
    await expect(repair(f)).rejects.toThrow("dispatch_already_reserved_or_invalid_order");
    await f.repository.completeProviderAttempt(actor, id, first, { statusClass: "rate_limited" });
    await expect(repair(f)).rejects.toThrow("dispatch_already_reserved_or_invalid_order");
    const second = await start(f, 2);
    await f.repository.completeProviderAttempt(actor, id, second, { statusClass: "success" });
    await expect(repair(f, 2)).rejects.toThrow("invalid_provider_attempt");
    const outcomes = await Promise.allSettled([repair(f), repair(f)]);
    const attempt = outcomes.find(result => result.status === "fulfilled")?.value;
    expect(attempt).toEqual(expect.any(String));
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    await f.repository.completeProviderAttempt(actor, id, attempt!, { statusClass: "success" });
    const failure = await f.repository.fail(actor, id, "judge_admission_failed", {
        stage: "judge",
        citationRepair: "succeeded",
    });
    expect(failure).toMatchObject({
        stage: "judge",
        citationRepair: "succeeded",
        counts: { providerAttempts: 3 },
    });
    const status = await f.repository.status(actor, id);
    expect(status.failureRecord).toEqual(failure);
    expect(status.providerAttempts[0]).toMatchObject({
        stage: "citation_repair",
        attempt: 1,
        status: "settled",
    });
});

it("retains compaction sizes and classes on the physical journal and later Judge failure", async () => {
    const f = fixture();
    const generation = await start(f);
    const shape = { bytes: 2200, topicCount: 1, keyFigureCount: 0, topics: [], textLengths: {} };
    const before = {
        classes: ["schema_size", "citation", "derivation"],
        before: shape,
        outcome: "attempted",
    };
    const after = { ...before, after: { ...shape, bytes: 1800 }, outcome: "succeeded" };
    await expect(f.repository.recordGenerationShape(actor, id, generation, shape)).rejects.toThrow(
        "invalid_provider_attempt"
    );
    await f.repository.completeProviderAttempt(actor, id, generation, {
        statusClass: "success",
        finishReason: "stop",
    });
    await expect(async () =>
        f.repository.recordGenerationShape(actor, id, generation, {
            ...shape,
            privateText: "PRIVATE_SOURCE",
        })
    ).rejects.toThrow("invalid_provider_attempt");
    await f.repository.recordGenerationShape(actor, id, generation, shape);
    await expect(
        f.repository.recordGenerationShape(actor, id, generation, { ...shape, bytes: 2201 })
    ).rejects.toThrow("invalid_provider_attempt");
    await expect(async () =>
        f.repository.recordCompactionRepair(actor, id, generation, {
            ...before,
            invalidInput: "PRIVATE_SOURCE",
        })
    ).rejects.toThrow("invalid_provider_attempt");
    await f.repository.recordCompactionRepair(actor, id, generation, before);
    const repairId = await repair(f, 1, "format_repair");
    await f.repository.completeProviderAttempt(actor, id, repairId, {
        statusClass: "success",
        finishReason: "stop",
    });
    await f.repository.recordCompactionRepair(actor, id, generation, after);
    await expect(
        f.repository.recordCompactionRepair(actor, id, generation, {
            ...before,
            classes: ["citation"],
        })
    ).rejects.toThrow("invalid_provider_attempt");
    const failure = await f.repository.fail(actor, id, "judge_admission_failed", {
        stage: "judge",
    });
    expect(failure).toMatchObject({ compactionRepair: after, generationShape: shape });
    const status = await f.repository.status(actor, id);
    expect(
        status.providerAttempts
            .filter(attempt => [generation, repairId].includes(attempt.id))
            .every(attempt => attempt.outcome.compactionRepair?.outcome === "succeeded")
    ).toBe(true);
    expect(JSON.stringify(status)).not.toContain("PRIVATE");
});

it("enriches the original successful Generation with safe schema issues before reserving format repair", async () => {
    const f = fixture();
    const generation = await start(f);
    const schemaIssues = [{ path: "$.topics[0].recommendation", rule: "invalid_type" }];
    const outcome = { statusClass: "success", finishReason: "stop", usage: { outputTokens: 3754 } };
    const record = (issues: unknown) =>
        f.repository.recordGenerationSchemaIssues(actor, id, generation, issues);
    await expect(record(schemaIssues)).rejects.toThrow("invalid_provider_attempt");
    await f.repository.completeProviderAttempt(actor, id, generation, outcome);
    await expect(repair(f, 1, "format_repair")).rejects.toThrow(
        "dispatch_already_reserved_or_invalid_order"
    );
    await record([
        { ...schemaIssues[0], message: "PRIVATE_SOURCE" },
        { path: "$.PRIVATE_SOURCE", rule: "invalid_type" },
        { path: "$.headline", rule: "PRIVATE_RULE" },
    ]);
    await record(schemaIssues);
    const shape = { bytes: 2200, topicCount: 1, keyFigureCount: 0, topics: [], textLengths: {} };
    await expect(repair(f, 1, "format_repair")).rejects.toThrow(
        "dispatch_already_reserved_or_invalid_order"
    );
    await f.repository.recordCompactionRepair(actor, id, generation, {
        classes: ["schema_size"],
        before: shape,
        outcome: "attempted",
    });
    await expect(record([{ path: "$.headline", rule: "invalid_type" }])).rejects.toThrow(
        "invalid_provider_attempt"
    );
    await f.repository.completeProviderAttempt(actor, id, generation, outcome);
    await expect(repair(f, 2, "format_repair")).rejects.toThrow("invalid_provider_attempt");
    const repairs = await Promise.allSettled([
        repair(f, 1, "format_repair"),
        repair(f, 1, "format_repair"),
    ]);
    expect(repairs.map(item => item.status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(repair(f)).rejects.toThrow("dispatch_already_reserved_or_invalid_order");
    const failure = await f.repository.fail(actor, id, "judge_admission_failed", {
        stage: "judge",
        formatRepair: "succeeded",
    });
    expect(failure).toMatchObject({
        schemaIssues,
        formatRepair: "succeeded",
        counts: { providerAttempts: 2 },
    });
    const status = await f.repository.status(actor, id);
    expect(
        status.providerAttempts.find(attempt => attempt.id === generation)?.outcome
    ).toMatchObject({ ...outcome, schemaIssues });
    expect(JSON.stringify(status)).not.toContain("PRIVATE");
});

it.each(["authority", "snapshot", "active", "judge"])(
    "blocks repair if %s has changed",
    async change => {
        const f = fixture();
        const attempt = await start(f);
        await f.repository.completeProviderAttempt(actor, id, attempt, { statusClass: "success" });
        if (change === "authority") f.authority.mockRejectedValueOnce(new Error("revoked"));
        if (change === "snapshot") f.state.row.snapshot_hash = "changed";
        if (change === "active") f.state.active = "replacement";
        if (change === "judge") f.state.row.judge_dispatched = true;
        await expect(repair(f)).rejects.toThrow();
        expect(f.state.attempts).toHaveLength(1);
    }
);

it("keeps the repair attempt in a failure that occurs before repair validation finishes", async () => {
    const f = fixture();
    const initial = await start(f);
    await f.repository.completeProviderAttempt(actor, id, initial, { statusClass: "success" });
    const pending = await repair(f);
    await expect(
        f.repository.fail(actor, id, "review_deadline_exceeded", { stage: "citation_repair" })
    ).resolves.toMatchObject({ citationRepair: "attempted" });
    await f.repository.completeProviderAttempt(actor, id, pending, { statusClass: "deadline" });
    expect((await f.repository.status(actor, id)).failureRecord).toMatchObject({
        citationRepair: "attempted",
        counts: { providerAttempts: 2, providerFailures: 1 },
    });
});

it("retains non-independent Judge diagnostics after failure clears trace and ciphertext", async () => {
    const f = fixture();
    f.state.row.generation_dispatched = false;
    const deployment = {
        generationModel: "luna",
        judgeModel: "luna",
        independent: false,
        sharedDeploymentAllowed: true,
    };
    await f.repository.recordJudgeDeployment(actor, id, deployment);
    await f.repository.fail(actor, id, "judge_admission_failed", { stage: "judge" });
    expect(f.state.trace).toBeNull();
    expect(f.state.row.ciphertext).toBeNull();
    expect((await f.repository.status(actor, id)).judgeDeployment).toEqual(deployment);
    expect(f.state.snapshotCommitment.snapshotHash).toBe("snapshot");
});

it("records the distinct default and cannot replace policy after Generation dispatch", async () => {
    const f = fixture();
    const deployment = {
        generationModel: "generation",
        judgeModel: "judge",
        independent: true,
        sharedDeploymentAllowed: false,
    };
    await expect(f.repository.recordJudgeDeployment(actor, id, deployment)).rejects.toThrow(
        "dispatch_already_reserved_or_invalid_order"
    );
    f.state.row.generation_dispatched = false;
    await f.repository.recordJudgeDeployment(actor, id, deployment);
    expect((await f.repository.status(actor, id)).judgeDeployment).toEqual(deployment);
});

it("journals each physical retry and reported metering without rewriting dispatch reservations", async () => {
    const f = fixture(),
        first = await start(f);
    await f.repository.completeProviderAttempt(actor, id, first, {
        statusClass: "rate_limited",
        httpStatus: 429,
        retryAfterMs: 1000,
    });
    const second = await start(f, 2);
    await f.repository.completeProviderAttempt(actor, id, second, {
        statusClass: "success",
        httpStatus: 200,
        finishReason: "length",
        usage: {
            inputTokens: 9,
            outputTokens: 4,
            totalTokens: 13,
            cachedInputTokens: 2,
            reasoningTokens: 1,
        },
    });
    const result = await f.repository.status(actor, id);
    expect(result.providerAttempts).toHaveLength(2);
    expect(result.providerAttempts[0]).toMatchObject({
        attempt: 2,
        messageBytes: 120,
        status: "settled",
        outcome: {
            finishReason: "length",
            usage: { totalTokens: 13, cachedInputTokens: 2, reasoningTokens: 1 },
        },
    });
    expect(f.authority).toHaveBeenCalledTimes(2);
    expect(f.sqlLog.filter(item => item.sql.includes("SET generation_dispatched"))).toHaveLength(0);
    expect(f.sqlLog.some(item => item.sql.includes("FOR UPDATE"))).toBe(true);
    await f.repository.fail(actor, id, "generation_output_truncated", { stage: "generation" });
    expect(f.state.row.failure_record).toMatchObject({
        code: "generation_output_truncated",
        provider: { finishReason: "length" },
        modelAttempts: [
            { stage: "generation", attempt: 1, finishReason: null, outputTokens: null },
            { stage: "generation", attempt: 2, finishReason: "length", outputTokens: 4 },
        ],
    });
});
it.each(["authority", "snapshot", "active", "accepted", "judge"])(
    "blocks a retry after %s changes before inserting an attempt",
    async change => {
        const f = fixture();
        await start(f);
        if (change === "authority") f.authority.mockRejectedValueOnce(new Error("revoked"));
        if (change === "snapshot") f.state.row.snapshot_hash = "changed";
        if (change === "active") f.state.active = "replacement";
        if (change === "accepted") f.state.row.status = "accepted";
        if (change === "judge") f.state.row.judge_dispatched = true;
        await expect(start(f, 2)).rejects.toThrow();
        expect(f.state.attempts).toHaveLength(1);
    }
);
it("records content-free terminal failure and allows idempotent post-terminal settlement", async () => {
    const f = fixture(),
        attempt = await start(f);
    await f.repository.fail(actor, id, "invalid_source_citation", {
        stage: "generation",
        validatorCodes: ["invalid_source_citation", "CONFIDENTIAL_SOURCE_MARKER"],
        counts: { citationsChecked: 3, citationsFailed: 1, sourceUnits: 2 },
    });
    expect(f.state.trace).toBeNull();
    expect(f.state.row).toMatchObject({
        status: "failed",
        ciphertext: null,
        key_version: null,
        failure_record: {
            stage: "generation",
            counts: { providerAttempts: 1, providerFailures: 0 },
        },
    });
    const outcome = {
        statusClass: "unavailable",
        httpStatus: 503,
        error: "CONFIDENTIAL_SOURCE_MARKER",
    };
    await f.repository.completeProviderAttempt(actor, id, attempt, outcome);
    await f.repository.completeProviderAttempt(actor, id, attempt, outcome);
    expect(f.state.row).toMatchObject({
        status: "failed",
        failure_record: {
            counts: { providerAttempts: 1, providerFailures: 1, citationsFailed: 1 },
            provider: { statusClass: "unavailable", httpStatus: 503 },
        },
    });
    expect(JSON.stringify(f.sqlLog)).not.toContain("CONFIDENTIAL_SOURCE_MARKER");
    await expect(
        f.repository.completeProviderAttempt(actor, id, attempt, {
            statusClass: "success",
            httpStatus: 200,
        })
    ).rejects.toThrow("provider_attempt_already_settled");
});
it("atomically meters reported usage once, including a terminal non-OK attempt", async () => {
    const f = fixture();
    const identity = {
        owner: "deployment",
        route: "default",
        modelId: "synthetic",
        pricing: { input: 1, cachedInput: 0.5, output: 2 },
    } as const;
    const known = await start(f);
    const unknown = await start(f, 2);
    const outcome = {
        statusClass: "unavailable",
        httpStatus: 503,
        usage: { inputTokens: 9, outputTokens: 4, totalTokens: 13, cachedInputTokens: 2 },
    };
    f.meter.mockRejectedValueOnce(new Error("meter_failed"));
    await expect(
        f.repository.completeProviderAttempt(actor, id, known, outcome, identity)
    ).rejects.toThrow("meter_failed");
    expect(f.state.attempts[0]).toMatchObject({ settled_at: null, outcome: null });
    expect(f.state.usage).toEqual([]);

    await f.repository.fail(actor, id, "provider_unavailable");
    await f.repository.completeProviderAttempt(actor, id, known, outcome, identity);
    await f.repository.completeProviderAttempt(actor, id, known, outcome, identity);
    await f.repository.completeProviderAttempt(
        actor,
        id,
        unknown,
        { statusClass: "unavailable", httpStatus: 503 },
        identity
    );

    expect(f.state.usage).toEqual([
        [
            1n,
            actor.userId,
            { ...identity, inputTokens: 9, outputTokens: 4, cachedInputTokens: 2 },
            undefined,
        ],
    ]);
    const status = await f.repository.status(actor, id);
    expect(
        status.providerAttempts.find(attempt => attempt.id === known)?.outcome.estimatedUsd
    ).toBe(0.000016);
    const unknownAttempt = status.providerAttempts.find(attempt => attempt.id === unknown);
    expect(unknownAttempt).toMatchObject({
        status: "settled",
        outcome: { usage: { totalTokens: null }, estimatedUsd: null },
    });
});
it("serializes concurrent digest attempts and failure without losing rows or resurrecting the run", async () => {
    const f = fixture();
    Object.assign(f.state.row, {
        generation_dispatched: false,
        exploration_dispatched: false,
        snapshot_hash: null,
    });
    const [a, b] = await Promise.all(
        [1, 2].map(() =>
            f.repository.beginProviderAttempt(actor, id, {
                stage: "digest",
                attempt: 1,
                messageBytes: 30,
            })
        )
    );
    await Promise.all([
        f.repository.fail(actor, id, "topic_digest_failed:provider", { stage: "digest" }),
        f.repository.completeProviderAttempt(actor, id, a!, {
            statusClass: "success",
            httpStatus: 200,
        }),
        f.repository.completeProviderAttempt(actor, id, b!, {
            statusClass: "rate_limited",
            httpStatus: 429,
        }),
    ]);
    expect(f.state.row.status).toBe("failed");
    expect(f.state.attempts).toHaveLength(2);
    expect(f.state.attempts.every(a => a.settled_at != null)).toBe(true);
    expect(f.state.row.failure_record).toMatchObject({
        counts: { providerAttempts: 2, providerFailures: 1 },
    });
    await expect(
        f.repository.beginProviderAttempt(actor, id, {
            stage: "digest",
            attempt: 2,
            messageBytes: 30,
        })
    ).rejects.toThrow("review_not_reserved");
});
it("expires uncertain runs and retains pending attempts as unknown accounting", async () => {
    const f = fixture();
    await start(f);
    await f.repository.expireUncertain(actor, id);
    expect(f.state.trace).toBeNull();
    const result = await f.repository.status(actor, id);
    expect(result.failureRecord).toMatchObject({
        stage: "recovery",
        code: "dispatch_uncertain_expired",
        counts: { providerAttempts: 1 },
        provider: { statusClass: "unknown", usage: { totalTokens: null } },
    });
    expect(result.providerAttempts[0]?.status).toBe("pending");
});
it("crash expiry retains uncertain spend and adds recovery history only after dispatch is confirmed", async () => {
    const f = fixture();
    const attempt = await f.repository.beginProviderAttempt(actor, id, {
        stage: "generation",
        attempt: 1,
        messageBytes: 120,
        snapshotHash: "snapshot",
        expectedActiveId: null,
        reservedMaximumUsd: 0.012345671,
    });
    const step = { generation: 1, revision: 1, stage: "generation" };
    f.state.attempts[0]!.recovery_step = step;
    await f.repository.expireUncertain(actor, id);
    const result = await f.repository.status(actor, id);
    expect(result.failureRecord).toMatchObject({
        unresolvedSpend: { currency: "USD", attempts: 1, maximumUsd: 0.01234568 },
    });
    expect(result.failureRecord?.recovery?.steps ?? []).toEqual([]);
    expect(result.providerAttempts[0]).toMatchObject({
        status: "pending",
        reservedMaximumUsd: 0.01234568,
    });
    expect(f.state.trace).toBeNull();
    await f.repository.completeProviderAttempt(actor, id, attempt, {
        statusClass: "success",
        dispatched: true,
        usage: { inputTokens: 1, outputTokens: 1 },
    });
    expect((await f.repository.status(actor, id)).failureRecord).toMatchObject({
        recovery: { steps: [{ ...step, codes: [] }] },
        unresolvedSpend: { currency: "USD", attempts: 0, maximumUsd: 0 },
    });
});
it("keeps a known reservation visible when an unpriced pending legacy call also exists", async () => {
    const f = fixture();
    await f.repository.beginProviderAttempt(actor, id, {
        stage: "generation",
        attempt: 1,
        messageBytes: 120,
        snapshotHash: "snapshot",
        expectedActiveId: null,
        reservedMaximumUsd: 0.025,
    });
    await start(f, 2);
    await f.repository.expireUncertain(actor, id);
    expect((await f.repository.status(actor, id)).failureRecord).toMatchObject({
        unresolvedSpend: {
            currency: "USD",
            attempts: 2,
            maximumUsd: null,
            knownMaximumUsd: 0.025,
            unpricedAttempts: 1,
        },
    });
});
it("keeps a settled provider response without usage unresolved at its reserved maximum", async () => {
    const f = fixture();
    const attempt = await f.repository.beginProviderAttempt(actor, id, {
        stage: "generation",
        attempt: 1,
        messageBytes: 120,
        snapshotHash: "snapshot",
        expectedActiveId: null,
        reservedMaximumUsd: 0.025,
    });
    const response = { statusClass: "success", httpStatus: 200, dispatched: true };
    await f.repository.completeProviderAttempt(actor, id, attempt, response);
    await f.repository.completeProviderAttempt(actor, id, attempt, response);
    const status = await f.repository.status(actor, id);
    expect(status.providerAttempts[0]).toMatchObject({
        status: "settled",
        reservedMaximumUsd: 0.025,
        outcome: {
            estimatedUsd: null,
            meteringIncomplete: true,
            unresolvedMaximumUsd: 0.025,
        },
    });
    expect(status.unresolvedSpend).toEqual({
        currency: "USD",
        attempts: 1,
        unpricedAttempts: 0,
        knownMaximumUsd: 0.025,
        maximumUsd: 0.025,
    });
    expect(f.state.usage).toEqual([]);
    await f.repository.fail(actor, id, "candidate_not_admitted");
    expect((await f.repository.status(actor, id)).failureRecord).toMatchObject({
        unresolvedSpend: { attempts: 1, maximumUsd: 0.025 },
    });
});
it("does not retain spend exposure for an attempt explicitly refused before dispatch", async () => {
    const f = fixture();
    const attempt = await f.repository.beginProviderAttempt(actor, id, {
        stage: "generation",
        attempt: 1,
        messageBytes: 120,
        snapshotHash: "snapshot",
        expectedActiveId: null,
        reservedMaximumUsd: 0.025,
    });
    await f.repository.completeProviderAttempt(actor, id, attempt, {
        statusClass: "aborted",
        httpStatus: null,
        dispatched: false,
    });
    const status = await f.repository.status(actor, id);
    expect(status.providerAttempts[0]?.outcome.meteringIncomplete).toBeUndefined();
    expect(status.unresolvedSpend).toMatchObject({ attempts: 0, maximumUsd: 0 });
});
it("lists legacy failures with a safe fallback and only issues SELECTs on owner reads", async () => {
    const f = fixture();
    Object.assign(f.state.row, {
        status: "failed",
        failure_code: "CONFIDENTIAL_SOURCE_MARKER",
        ciphertext: "legacy-ciphertext",
        key_version: 8,
    });
    expect((await f.repository.list(actor))[0]?.failureRecord).toMatchObject({
        stage: "unknown",
        code: "candidate_not_admitted",
        counts: { evidenceBytes: null },
    });
    const status = await f.repository.status(actor, id);
    expect(status.failureRecord?.code).toBe("candidate_not_admitted");
    await f.repository.findByKey(actor, "2026-11-16", "legacy-key");
    await expect(f.repository.status({ ...actor, userId: "colleague" }, id)).rejects.toThrow(
        "review_not_found"
    );
    await expect(f.repository.status({ ...actor, companyId: "2" }, id)).rejects.toThrow(
        "review_not_found"
    );
    expect(f.state.row).toMatchObject({
        ciphertext: "legacy-ciphertext",
        key_version: 8,
        failure_record: null,
    });
    expect(f.state.trace).toEqual({ synthetic: true });
    const reads = f.sqlLog.filter(item => !item.sql.startsWith("SET "));
    expect(reads).toHaveLength(9);
    expect(
        reads.every(item => item.sql.startsWith("SELECT ") && !item.sql.includes("FOR UPDATE"))
    ).toBe(true);
    expect(JSON.stringify(status)).not.toContain("legacy-ciphertext");
    expect(JSON.stringify(status)).not.toContain("CONFIDENTIAL_SOURCE_MARKER");
});
it("shows Judge attribution only for frozen required sources the owner can still read", async () => {
    const f = fixture();
    const architecture = {
        kind: "document",
        id: "2",
        version: "5",
        hash: "a".repeat(64),
        purpose: "company-architecture",
    } as const;
    const expected = { expectationId: "required-0", sourceRef: "doc:2@5", verdict: "partial" };
    f.state.row.dependencies = [
        architecture,
        { kind: "document", id: "3", version: "9", purpose: "retrieved" },
    ];
    await f.repository.fail(actor, id, "judge_admission_failed", {
        stage: "judge",
        judgeCodes: ["judge_critical_expectation_missed"],
        criticalExpectations: [
            { ...expected, verdict: "partial" },
            { expectationId: "required-1", sourceRef: "doc:3@9", verdict: "missed" },
            { expectationId: "required-2", sourceRef: "doc:4@9", verdict: "missed" },
        ],
    });
    expect((await f.repository.list(actor))[0]?.failureRecord?.criticalExpectations).toEqual([
        expected,
    ]);
    expect(f.authority).toHaveBeenLastCalledWith(
        expect.any(Function),
        actor,
        [architecture],
        "read"
    );
    f.authority.mockRejectedValue(new Error("source_access_denied"));
    expect((await f.repository.status(actor, id)).failureRecord).toMatchObject({
        code: "judge_admission_failed",
        judgeCodes: ["judge_critical_expectation_missed"],
    });
    expect((await f.repository.list(actor))[0]?.failureRecord).not.toHaveProperty(
        "criticalExpectations"
    );
    expect(f.state.row.failure_record).toHaveProperty("criticalExpectations");
});
it("does not overwrite accepted or already failed diagnostics with a late failure", async () => {
    const f = fixture();
    await f.repository.fail(actor, id, "invalid_source_citation", {
        stage: "generation_validation",
        counts: { citationsFailed: 1 },
    });
    const first = structuredClone(f.state.row.failure_record);
    await f.repository.fail(actor, id, "provider_timeout", { stage: "judge" });
    expect(f.state.row.failure_record).toEqual(first);
    Object.assign(f.state.row, {
        status: "accepted",
        ciphertext: "sealed",
        key_version: 1,
        failure_record: null,
    });
    await f.repository.fail(actor, id, "provider_timeout");
    expect(f.state.row).toMatchObject({
        status: "accepted",
        ciphertext: "sealed",
        key_version: 1,
        failure_record: null,
    });
});
it("bounds owner-visible ledger pages without dropping persisted accounting", async () => {
    const f = fixture();
    for (let i = 0; i < 260; i++)
        f.state.attempts.push({
            id,
            stage: "digest",
            attempt_ordinal: 1,
            message_bytes: 0,
            started_at: new Date().toISOString(),
            settled_at: null,
            outcome: null,
        });
    const response = await f.repository.status(actor, id);
    expect(response.providerAttempts).toHaveLength(256);
    expect(response.providerAttemptsTruncated).toBe(true);
    expect(f.state.attempts).toHaveLength(260);
});
it("rejects unreserved stages, expired deadlines and cross-owner settlements", async () => {
    const f = fixture();
    f.state.row.generation_dispatched = false;
    await expect(start(f)).rejects.toThrow("dispatch_already_reserved_or_invalid_order");
    f.state.row.generation_dispatched = true;
    await expect(
        f.repository.beginProviderAttempt(actor, id, {
            stage: "generation",
            attempt: 1,
            messageBytes: 1,
            snapshotHash: "snapshot",
            deadlineAt: Date.now() - 1,
        })
    ).rejects.toThrow("provider_attempt_timeout");
    const attempt = await start(f);
    await expect(
        f.repository.completeProviderAttempt({ ...actor, userId: "other" }, id, attempt, {
            statusClass: "success",
            httpStatus: 200,
        })
    ).rejects.toThrow("review_not_found");
    expect(f.state.attempts[0]?.outcome).toBeNull();
});

it("journals fit drops on the settled generation attempt and refuses later replacement", async () => {
    const f = fixture();
    const attempt = await start(f);
    const record = {
        dropped: [{ path: "topics[0].facts[5]", reason: "array_limit", count: 1 }],
        counts: { array_limit: 1 },
        totalDropped: 1,
        truncated: false,
    };
    await expect(f.repository.recordDeterministicFit(actor, id, attempt, record)).rejects.toThrow(
        "invalid_provider_attempt"
    );
    await f.repository.completeProviderAttempt(actor, id, attempt, { statusClass: "success" });
    await f.repository.recordDeterministicFit(actor, id, attempt, record);
    await f.repository.recordDeterministicFit(actor, id, attempt, record);
    await expect(
        f.repository.recordDeterministicFit(actor, id, attempt, {
            ...record,
            totalDropped: 2,
        })
    ).rejects.toThrow("invalid_provider_attempt");
    expect(JSON.stringify(f.state)).toContain("deterministicFit");
    const failure = await f.repository.fail(actor, id, "deterministic_fit_no_topics", {
        stage: "generation_validation",
    });
    expect(failure).toMatchObject({
        code: "deterministic_fit_no_topics",
        deterministicFit: record,
    });
});
