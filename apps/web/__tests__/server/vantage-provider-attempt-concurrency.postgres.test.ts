import { assertDisposableAttemptFixture } from "../helpers/vantage-postgres";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";
import { fingerprint } from "@launchstack/pipelines/vantage/weekly-review-validation";
import { calculateWeeklyReviewBudget } from "@launchstack/pipelines/vantage/weekly-review-v21";
import { judgeDeploymentDiagnostics } from "~/server/vantage/weekly-review-judge-policy";
import { createWeeklyReviewRepository } from "~/server/vantage/weekly-review-repository";
import type { TopicFreeze } from "~/server/vantage/weekly-review-topic-freeze";
import {
    topicInputHash,
    topicManifestHash,
    type TopicManifest,
} from "~/server/vantage/weekly-review-topic-types";
import {
    WeeklyReviewConflict,
    type WeeklyReviewDatabase,
    type WeeklyReviewQuery,
} from "~/server/vantage/weekly-review-types";

jest.mock("@launchstack/store/crypto", () => ({
    encryptSecret: jest.fn((value: string) => ({ ciphertext: value, keyVersion: 1 })),
    decryptSecret: jest.fn((value: string) => value),
}));

// Explicit opt-in for the disposable database fixture.
const fixtureUrl = process.env.VANTAGE_ATTEMPT_PG_URL;
const actor = { companyId: "1", userId: "journal-fixture-owner" };
const concurrency = 8;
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
} satisfies TopicManifest;

(fixtureUrl ? describe : describe.skip)("PostgreSQL provider attempt concurrency", () => {
    let sql: ReturnType<typeof postgres>;
    let schema: string;
    let database: WeeklyReviewDatabase;
    let repository: ReturnType<typeof createWeeklyReviewRepository>;
    let otherRequest: ReturnType<typeof createWeeklyReviewRepository>;
    let serializationFailures = 0;

    beforeAll(async () => {
        assertDisposableAttemptFixture(fixtureUrl!);
        schema = `journal_fixture_${randomUUID().replaceAll("-", "")}`;
        sql = postgres(fixtureUrl!, { max: concurrency + 2, onnotice: () => {} });
        await sql.unsafe(`CREATE SCHEMA ${schema}`);
        // Only these synthetic tables are used. Never migrate or truncate the application schema.
        await sql.unsafe(`CREATE TABLE ${schema}.pdr_ai_v2_vantage_weekly_review_runs (
            id uuid PRIMARY KEY, company_id bigint NOT NULL, owner_id text NOT NULL,
            status text NOT NULL DEFAULT 'reserved', week_start date NOT NULL,
            review_version integer NOT NULL DEFAULT 1, created_at timestamptz DEFAULT now(),
            retrieval_mode text DEFAULT 'topic_first', authority_epoch text DEFAULT '1',
            schema_version text DEFAULT 'vantage-weekly-review/v2.1', accepted_at timestamptz,
            idempotency_key text NOT NULL, pinned_cutoff timestamptz, pinned_as_of timestamptz,
            input_hash text NOT NULL, dependencies jsonb DEFAULT '[]',
            generation_dispatched boolean DEFAULT false, judge_dispatched boolean DEFAULT false,
            exploration_dispatched boolean DEFAULT false, exploration_deadline_at timestamptz,
            snapshot_hash text, last_dispatch_at timestamptz, failure_code text,
            failure_record jsonb, ciphertext text, key_version integer,
            expected_active_version bigint,
            UNIQUE(company_id,owner_id,idempotency_key)
        )`);
        await sql.unsafe(`CREATE TABLE ${schema}.pdr_ai_v2_vantage_weekly_review_run_manifests (
            run_id uuid PRIMARY KEY, company_id bigint NOT NULL, owner_id text NOT NULL,
            manifest jsonb NOT NULL, manifest_hash text NOT NULL, trace jsonb,
            digest_ids jsonb, snapshot_commitment jsonb
        )`);
        await sql.unsafe(`CREATE TABLE ${schema}.pdr_ai_v2_vantage_weekly_review_active (
            company_id bigint NOT NULL, owner_id text NOT NULL, week_start date NOT NULL,
            run_id uuid NOT NULL, version bigint NOT NULL DEFAULT 1,
            PRIMARY KEY(company_id,owner_id,week_start)
        )`);
        await sql.unsafe(`CREATE TABLE ${schema}.pdr_ai_v2_vantage_weekly_review_activation_events (
            id uuid PRIMARY KEY, company_id bigint NOT NULL, owner_id text NOT NULL,
            week_start date NOT NULL, actor_id text NOT NULL, idempotency_key text NOT NULL,
            payload_hash text NOT NULL, kind text NOT NULL, previous_run_id uuid, run_id uuid NOT NULL,
            UNIQUE(company_id,owner_id,idempotency_key)
        )`);
        await sql.unsafe(`CREATE TABLE ${schema}.pdr_ai_v2_vantage_weekly_review_decisions (
            id uuid PRIMARY KEY, company_id bigint NOT NULL, run_id uuid NOT NULL,
            actor_id text NOT NULL, idempotency_key text NOT NULL, payload_hash text NOT NULL,
            ciphertext text NOT NULL, version integer NOT NULL,
            UNIQUE(company_id,run_id,actor_id,idempotency_key)
        )`);
        await sql.unsafe(`CREATE TABLE ${schema}.pdr_ai_v2_vantage_weekly_review_epochs (
            company_id bigint PRIMARY KEY, version bigint NOT NULL DEFAULT 1
        )`);
        await sql.unsafe(`CREATE TABLE ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts (
            id uuid PRIMARY KEY, run_id uuid NOT NULL, company_id bigint NOT NULL,
            owner_id text NOT NULL, stage text NOT NULL, attempt_ordinal integer NOT NULL,
            message_bytes integer, started_at timestamptz DEFAULT clock_timestamp(),
            settled_at timestamptz, outcome jsonb, estimate_metered_at timestamptz,
            CONSTRAINT vantage_review_provider_attempt_stage
                CHECK (stage IN ('digest','exploration','generation','judge','decomposition','task_execution'))
        )`);
        await sql.begin(async tx => {
            await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
            for (const tag of [
                "20261206000009_vantage_citation_repair_attempt",
                "20261206000010_vantage_format_repair_attempt",
                "20261206000013_vantage_bounded_recovery",
                "20261206000015_vantage_provider_attempt_reserved_maximum",
                "20261206000016_vantage_task_attempt_context",
                "20261206000022_vantage_scalar_rewrite_attempts",
            ]) {
                const migration = readFileSync(resolve(`drizzle/${tag}.sql`), "utf8");
                for (const statement of migration.split("--> statement-breakpoint"))
                    await tx.unsafe(statement);
            }
        });
        database = {
            async transaction<T>(work: (query: WeeklyReviewQuery) => Promise<T>): Promise<T> {
                try {
                    return (await sql.begin(async tx => {
                        // SET does not acquire a transaction snapshot before SERIALIZABLE is set.
                        await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
                        const query: WeeklyReviewQuery = async (text, parameters = []) => {
                            // Match the application's string bindings: postgres otherwise
                            // JSON-encodes an already serialized $n::jsonb string a second time.
                            const bindings = parameters.map(value =>
                                typeof value === "string" ? tx.typed(value, 25) : value
                            );
                            const rows = await tx.unsafe(text, bindings as never[]);
                            if (
                                (text.startsWith(
                                    "SELECT * FROM pdr_ai_v2_vantage_weekly_review_runs"
                                ) &&
                                    text.endsWith(" FOR UPDATE")) ||
                                /^\s*INSERT INTO pdr_ai_v2_vantage_weekly_review_runs/.test(text) ||
                                text.startsWith("SELECT id,payload_hash,run_id")
                            )
                                // Widen the real row-lock overlap so all callers take competing
                                // snapshots; this does not serialize the test adapter or mock SQL.
                                await tx.unsafe("SELECT pg_sleep(0.02)");
                            return [...rows];
                        };
                        return work(query);
                    })) as T;
                } catch (error) {
                    if ((error as { code?: string }).code === "40001") serializationFailures++;
                    throw error;
                }
            },
        };
        repository = createWeeklyReviewRepository(database, async () => {});
        otherRequest = createWeeklyReviewRepository(database, async () => {});
    });

    afterAll(async () => {
        if (!sql) return;
        try {
            // schema is generated above, never derived from a database URL or caller input.
            if (schema && /^journal_fixture_[a-f0-9]{32}$/.test(schema))
                await sql.unsafe(`DROP SCHEMA ${schema} CASCADE`);
        } finally {
            await sql.end();
        }
    });

    async function reserve(runManifest: TopicManifest = manifest) {
        const id = randomUUID();
        await sql.unsafe(
            `INSERT INTO ${schema}.pdr_ai_v2_vantage_weekly_review_runs
             (id,company_id,owner_id,week_start,input_hash,idempotency_key)
             VALUES($1,$2,$3,$4,$5,$6)`,
            [id, actor.companyId, actor.userId, runManifest.week, topicInputHash(runManifest), id]
        );
        await sql.unsafe(
            `INSERT INTO ${schema}.pdr_ai_v2_vantage_weekly_review_run_manifests
             (run_id,company_id,owner_id,manifest,manifest_hash,trace)
             VALUES($1,$2,$3,$4::jsonb,$5,'{"synthetic":true}')`,
            [
                id,
                actor.companyId,
                actor.userId,
                sql.typed(JSON.stringify(runManifest), 25),
                topicManifestHash(runManifest),
            ]
        );
        return id;
    }

    const start = (id: string, deadlineAt?: number, request = repository) =>
        request.beginProviderAttempt(actor, id, {
            stage: "digest",
            attempt: 1,
            messageBytes: 30,
            deadlineAt,
        });

    it("retains reserved USD for a settled response without usage in the real accounting query", async () => {
        const id = await reserve();
        const attempt = await repository.beginProviderAttempt(actor, id, {
            stage: "digest",
            attempt: 1,
            messageBytes: 30,
            reservedMaximumUsd: 0.025,
        });
        await repository.completeProviderAttempt(actor, id, attempt, {
            statusClass: "success",
            httpStatus: 200,
            dispatched: true,
        });
        const status = await repository.status(actor, id);
        expect(status.unresolvedSpend).toEqual({
            currency: "USD",
            attempts: 1,
            unpricedAttempts: 0,
            knownMaximumUsd: 0.025,
            maximumUsd: 0.025,
        });
        expect(status.providerAttempts[0]?.outcome).toMatchObject({
            estimatedUsd: null,
            meteringIncomplete: true,
            unresolvedMaximumUsd: 0.025,
        });
    });

    type RecoveryStep = NonNullable<
        Parameters<typeof repository.beginProviderAttempt>[2]["recoveryStep"]
    >;
    async function recoveryRun() {
        const id = await reserve();
        await repository.claimExploration(actor, id);
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs SET generation_dispatched=true,judge_dispatched=true,snapshot_hash='recovery-snapshot' WHERE id=$1`,
            [id]
        );
        return id;
    }
    function recoveryStart(id: string, step: RecoveryStep, request = repository) {
        return request.beginProviderAttempt(actor, id, {
            stage: step.stage,
            attempt: step.scalarAttempt ?? step.judgeAttempt ?? 1,
            recoveryStep: step,
            snapshotHash: "recovery-snapshot",
            expectedActiveId: null,
            messageBytes: 100,
            deadlineAt: Date.now() + 30_000,
        });
    }
    async function recoveryFinish(
        id: string,
        attempt: string,
        step: RecoveryStep,
        codes: string[] = []
    ) {
        await repository.completeProviderAttempt(actor, id, attempt, {
            statusClass: "success",
            finishReason: "stop",
            usage: { inputTokens: 10, outputTokens: 5 },
        });
        await repository.recordProviderRecoveryOutcome(actor, id, attempt, { step, codes });
    }

    const originalGeneration = { generation: 1, revision: 0, stage: "generation" } as const;
    const originalJudge = { ...originalGeneration, stage: "judge", judgeAttempt: 1 } as const;
    const scalarStep = (scalarAttempt: number, generation: 1 | 2 = 1): RecoveryStep => ({
        generation,
        revision: 0,
        stage: "format_repair",
        scalarAttempt,
    });
    const compaction = {
        classes: ["schema_size"],
        before: { bytes: 4200, topicCount: 2, keyFigureCount: 0, topics: [], textLengths: {} },
        outcome: "attempted",
    } as const;

    async function startScalarGeneration(id: string, step: RecoveryStep = originalGeneration) {
        const generation = await recoveryStart(id, step);
        await recoveryFinish(id, generation, step, ["generation_output_schema_invalid"]);
        await repository.recordCompactionRepair(actor, id, generation, compaction);
        return generation;
    }

    it("reserves and settles three distinct scalar repairs before Judge, under the existing lock", async () => {
        const id = await recoveryRun();
        const generation = await startScalarGeneration(id);
        const first = scalarStep(1);
        const concurrent = await Promise.allSettled([
            recoveryStart(id, first),
            recoveryStart(id, first, otherRequest),
        ]);
        const winners = concurrent.filter(result => result.status === "fulfilled");
        expect(winners).toHaveLength(1);
        await expect(recoveryStart(id, scalarStep(2))).rejects.toThrow(
            "dispatch_already_reserved_or_invalid_order"
        );
        await recoveryFinish(id, winners[0]!.value, first);
        for (const ordinal of [2, 3]) {
            const step = scalarStep(ordinal);
            await recoveryFinish(id, await recoveryStart(id, step), step);
        }
        await expect(recoveryStart(id, scalarStep(3))).rejects.toThrow(
            "dispatch_already_reserved_or_invalid_order"
        );
        await expect(recoveryStart(id, scalarStep(4))).rejects.toThrow("invalid_provider_attempt");
        await expect(recoveryStart(id, originalJudge)).rejects.toThrow(
            "dispatch_already_reserved_or_invalid_order"
        );
        await repository.recordDeterministicFit(actor, id, generation, {
            counts: {},
            dropped: [],
            totalDropped: 0,
            truncated: false,
            scalarRewrites: ["$.summary", "$.topics[0].whyNow", "$.topics[1].title"].map(
                (path, index) => ({ path, attempt: index + 1, status: "applied" })
            ),
        });
        await repository.recordCompactionRepair(actor, id, generation, {
            ...compaction,
            outcome: "succeeded",
        });
        await recoveryFinish(id, await recoveryStart(id, originalJudge), originalJudge);
        const rows = await sql.unsafe(
            `SELECT attempt_ordinal, recovery_step, outcome FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts
              WHERE run_id=$1 AND stage='format_repair' ORDER BY attempt_ordinal`,
            [id]
        );
        expect(rows.map(row => row.attempt_ordinal)).toEqual([1, 2, 3]);
        expect(rows.map(row => row.outcome.recovery.step)).toEqual(
            [1, 2, 3].map(n => scalarStep(n))
        );
    });

    it("keeps scalar ordinals monotone across Generation recovery and rejects invalid direct writes", async () => {
        const id = await recoveryRun();
        await startScalarGeneration(id);
        const second = scalarStep(2);
        await recoveryFinish(id, await recoveryStart(id, second), second, [
            "compaction_repair_failed",
        ]);
        await startScalarGeneration(id, { ...originalGeneration, generation: 2 });
        for (const ordinal of [1, 2]) {
            await expect(recoveryStart(id, scalarStep(ordinal, 2))).rejects.toThrow(
                "dispatch_already_reserved_or_invalid_order"
            );
        }
        const directClaim = (ordinal: number) =>
            sql.unsafe(
                `INSERT INTO ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts
                 (id,run_id,company_id,owner_id,stage,attempt_ordinal,recovery_slot,recovery_step)
             VALUES($1,$2,1,$3,'format_repair',$4,3,$5::jsonb)`,
                [
                    randomUUID(),
                    id,
                    actor.userId,
                    ordinal,
                    sql.typed(JSON.stringify(scalarStep(ordinal, 2)), 25),
                ]
            );
        await expect(directClaim(2)).rejects.toMatchObject({
            code: "23505",
            constraint_name: "vantage_review_scalar_rewrite_once",
        });
        await expect(directClaim(4)).rejects.toMatchObject({
            code: "23514",
            constraint_name: "vantage_review_recovery_slot",
        });
        const third = scalarStep(3, 2);
        await recoveryFinish(id, await recoveryStart(id, third), third);
    });

    it.each([
        {
            title: "optional topic removed",
            path: "$.topics[0].whyNow",
            dropped: true,
            code: "scalar_rewrite_failed",
            admit: true,
        },
        {
            title: "optional topic retained",
            path: "$.topics[0].whyNow",
            dropped: false,
            code: "scalar_rewrite_failed",
            admit: false,
        },
        {
            title: "required summary failed",
            path: "$.summary",
            dropped: false,
            code: "summary_rewrite_failed",
            admit: false,
        },
        {
            title: "semantic deadline stop",
            path: "$.topics[0].whyNow",
            dropped: true,
            code: "review_deadline_exceeded",
            admit: false,
        },
    ])(
        "reserves Judge after a failed scalar only when safe: $title",
        async ({ path, dropped, code, admit }) => {
            const id = await recoveryRun();
            const generation = await startScalarGeneration(id);
            const step = scalarStep(1);
            await recoveryFinish(id, await recoveryStart(id, step), step, [code]);
            await repository.recordCompactionRepair(actor, id, generation, {
                ...compaction,
                outcome: "failed",
            });
            await repository.recordDeterministicFit(actor, id, generation, {
                dropped: dropped
                    ? [{ path: "topics[0]", reason: "topic_scalar_rewrite_failed", count: 1 }]
                    : [],
                counts: dropped ? { topic_scalar_rewrite_failed: 1 } : {},
                totalDropped: Number(dropped),
                truncated: false,
                topicFits: [
                    {
                        index: 0,
                        trimmed: false,
                        outcome: dropped ? "dropped_rewrite_failed" : "kept",
                    },
                ],
                scalarRewrites: [
                    {
                        path,
                        attempt: 1,
                        status: "failed",
                        reason: "over_limit",
                        ...(dropped ? { topicDropped: true, topicIndex: 0 } : {}),
                    },
                ],
            });
            if (admit)
                await expect(recoveryStart(id, originalJudge)).resolves.toEqual(expect.any(String));
            else
                await expect(recoveryStart(id, originalJudge)).rejects.toThrow(
                    "dispatch_already_reserved_or_invalid_order"
                );
        }
    );

    it.each([
        {
            title: "a settled same-field follow-up",
            returnedLength: 1626,
            followUpOf: 1,
            path: "$.summary",
            admit: true,
        },
        {
            title: "an unlinked result",
            returnedLength: 1626,
            followUpOf: undefined,
            path: "$.summary",
            admit: false,
        },
        {
            title: "a different field",
            returnedLength: 1626,
            followUpOf: 1,
            path: "$.brief",
            admit: false,
        },
        {
            title: "a length within the limit",
            returnedLength: 1600,
            followUpOf: 1,
            path: "$.summary",
            admit: false,
        },
    ])(
        "requires measured overflow and $title before Judge",
        async ({ returnedLength, followUpOf, path, admit }) => {
            const id = await recoveryRun();
            const generation = await startScalarGeneration(id);
            const initial = scalarStep(1);
            await recoveryFinish(id, await recoveryStart(id, initial), initial, [
                "summary_rewrite_failed",
            ]);
            const next = scalarStep(2);
            await recoveryFinish(id, await recoveryStart(id, next), next);
            await repository.recordDeterministicFit(actor, id, generation, {
                dropped: [],
                counts: {},
                totalDropped: 0,
                truncated: false,
                scalarRewrites: [
                    {
                        attempt: 1,
                        path: "$.summary",
                        status: "failed",
                        reason: "over_limit",
                        returnedLength,
                    },
                    { attempt: 2, path, status: "applied", followUpOf },
                ],
            });
            await repository.recordCompactionRepair(actor, id, generation, {
                ...compaction,
                outcome: "succeeded",
            });
            if (admit)
                await expect(recoveryStart(id, originalJudge)).resolves.toEqual(expect.any(String));
            else
                await expect(recoveryStart(id, originalJudge)).rejects.toThrow(
                    "dispatch_already_reserved_or_invalid_order"
                );
        }
    );

    it("stops further scalar claims after authority revocation or the review deadline", async () => {
        const id = await recoveryRun();
        await startScalarGeneration(id);
        const first = scalarStep(1);
        await recoveryFinish(id, await recoveryStart(id, first), first);
        const denied = createWeeklyReviewRepository(database, async () => {
            throw new WeeklyReviewConflict("source_access_denied", 403);
        });
        await expect(recoveryStart(id, scalarStep(2), denied)).rejects.toThrow(
            "source_access_denied"
        );
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs
                SET exploration_deadline_at=clock_timestamp()-interval '10 minutes' WHERE id=$1`,
            [id]
        );
        await expect(recoveryStart(id, scalarStep(2))).rejects.toThrow("review_deadline_exceeded");
    });

    it("serializes recovery claims and rejects a duplicate at both repository and index boundaries", async () => {
        const id = await recoveryRun();
        const step = { generation: 1, revision: 0, stage: "generation" } as const;
        const starts = await Promise.allSettled([
            recoveryStart(id, step),
            recoveryStart(id, step, otherRequest),
        ]);
        expect(starts.filter(result => result.status === "fulfilled")).toHaveLength(1);
        expect(starts.filter(result => result.status === "rejected")).toHaveLength(1);
        const [saved] = await sql.unsafe(
            `SELECT * FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE run_id=$1`,
            [id]
        );
        expect(saved?.recovery_slot).toBe(1);
        expect(saved?.recovery_step).toEqual(step);
        await expect(
            sql.unsafe(
                `INSERT INTO ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts(id,run_id,company_id,owner_id,stage,attempt_ordinal,recovery_slot,recovery_step) VALUES($1,$2,1,$3,'generation',1,1,$4::jsonb)`,
                [randomUUID(), id, actor.userId, sql.typed(JSON.stringify(step), 25)]
            )
        ).rejects.toMatchObject({
            code: "23505",
            constraint_name: "vantage_review_recovery_attempt_once",
        });
    });

    it("requires actual Judge self-errors for retry and valid coverage failure for one revision", async () => {
        const id = await recoveryRun();
        const generation = { generation: 1, revision: 0, stage: "generation" } as const;
        await recoveryFinish(id, await recoveryStart(id, generation), generation);
        const judge = { generation: 1, revision: 0, stage: "judge", judgeAttempt: 1 } as const;
        const retry = { ...judge, judgeAttempt: 2 } as const;
        const revision = { generation: 1, revision: 1, stage: "generation" } as const;
        await expect(recoveryStart(id, retry)).rejects.toThrow(
            "dispatch_already_reserved_or_invalid_order"
        );
        await recoveryFinish(id, await recoveryStart(id, judge), judge, [
            "judge_evidence_quote_invalid",
            "invalid-judgment",
        ]);
        await expect(recoveryStart(id, revision)).rejects.toThrow(
            "dispatch_already_reserved_or_invalid_order"
        );
        await recoveryFinish(id, await recoveryStart(id, retry), retry, [
            "judge_admission_failed",
            "judge_critical_expectation_missed",
        ]);
        await recoveryFinish(id, await recoveryStart(id, revision), revision, [
            "invalid_source_citation",
        ]);
        await expect(recoveryStart(id, revision)).rejects.toThrow(
            "dispatch_already_reserved_or_invalid_order"
        );
        const regeneration = { generation: 2, revision: 0, stage: "generation" } as const;
        await recoveryFinish(id, await recoveryStart(id, regeneration), regeneration);
        await expect(
            recoveryStart(id, { generation: 3, revision: 0, stage: "generation" } as never)
        ).rejects.toThrow();
        expect(() =>
            repository.recordProviderRecoveryOutcome(actor, id, randomUUID(), {
                step: regeneration,
                codes: ["private source detail"],
            })
        ).toThrow("invalid_provider_attempt");
    });

    it("allows regeneration when the valid Judge has no missing or partial expectation to revise", async () => {
        const id = await recoveryRun();
        const generation = { generation: 1, revision: 0, stage: "generation" } as const;
        await recoveryFinish(id, await recoveryStart(id, generation), generation);
        const judge = { generation: 1, revision: 0, stage: "judge", judgeAttempt: 1 } as const;
        await recoveryFinish(id, await recoveryStart(id, judge), judge, [
            "judge_admission_failed",
            "judge_metric_coverage_below_threshold",
            "judge_revision_unavailable",
        ]);
        await expect(
            recoveryStart(id, { generation: 1, revision: 1, stage: "generation" })
        ).rejects.toThrow("dispatch_already_reserved_or_invalid_order");
        const regeneration = { generation: 2, revision: 0, stage: "generation" } as const;
        await recoveryFinish(id, await recoveryStart(id, regeneration), regeneration);
        await expect(recoveryStart(id, regeneration)).rejects.toThrow(
            "dispatch_already_reserved_or_invalid_order"
        );
    });

    it.each(["report_budget_exceeded", "judge_input_budget_exceeded"])(
        "permits one regeneration after settled candidate-only %s failure",
        async code => {
            const id = await recoveryRun();
            const generation = { generation: 1, revision: 0, stage: "generation" } as const;
            const first = await recoveryStart(id, generation);
            await recoveryFinish(id, first, generation, [code]);
            const regeneration = { generation: 2, revision: 0, stage: "generation" } as const;
            const next = await recoveryStart(id, regeneration);
            await recoveryFinish(id, next, regeneration);
            await expect(recoveryStart(id, regeneration)).rejects.toThrow(
                "dispatch_already_reserved_or_invalid_order"
            );
            const saved = await sql.unsafe(
                `SELECT recovery_slot,outcome->'recovery'->'codes' AS codes FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE run_id=$1 ORDER BY recovery_slot`,
                [id]
            );
            expect(saved).toEqual([
                { recovery_slot: 1, codes: [code] },
                { recovery_slot: 3, codes: [] },
            ]);
        }
    );

    it("blocks retry after an assessed Judge and blocks regeneration after timeout", async () => {
        for (const codes of [[], ["judge_critical_expectation_missed"], ["timeout"]]) {
            const id = await recoveryRun();
            const generation = { generation: 1, revision: 0, stage: "generation" } as const;
            await recoveryFinish(id, await recoveryStart(id, generation), generation);
            const judge = { generation: 1, revision: 0, stage: "judge", judgeAttempt: 1 } as const;
            await recoveryFinish(id, await recoveryStart(id, judge), judge, codes);
            await expect(recoveryStart(id, { ...judge, judgeAttempt: 2 })).rejects.toThrow(
                "dispatch_already_reserved_or_invalid_order"
            );
            if (codes.length === 0 || codes.includes("timeout"))
                await expect(
                    recoveryStart(id, { generation: 2, revision: 0, stage: "generation" })
                ).rejects.toThrow("dispatch_already_reserved_or_invalid_order");
        }
    });

    it("journals exact task context and fences duplicate physical sends while preserving historical rows", async () => {
        const id = await reserve();
        const taskExecution = {
            taskId: randomUUID(),
            claimToken: randomUUID(),
            attemptId: randomUUID(),
            turn: 1,
        };
        const append = (turn: number, attempt: number) =>
            database.transaction(query =>
                repository.journalAcceptedAttempt(query, actor, id, {
                    stage: "task_execution",
                    attempt,
                    messageBytes: 100,
                    taskExecution: { ...taskExecution, turn },
                })
            );
        const original = await append(1, 1);
        const retry = await append(1, 2);
        const shorter = await append(2, 1);
        const rows = await sql.unsafe(
            `SELECT task_id,task_claim_token,task_attempt_id,task_turn,attempt_ordinal FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE id IN ($1,$2,$3) ORDER BY task_turn,attempt_ordinal`,
            [original, retry, shorter]
        );
        expect(rows.map(row => [row.task_turn, row.attempt_ordinal])).toEqual([
            [1, 1],
            [1, 2],
            [2, 1],
        ]);
        expect(
            rows.every(
                row =>
                    row.task_id === taskExecution.taskId &&
                    row.task_claim_token === taskExecution.claimToken &&
                    row.task_attempt_id === taskExecution.attemptId
            )
        ).toBe(true);
        await expect(append(1, 1)).rejects.toMatchObject({
            code: "23505",
            constraint_name: "vantage_review_task_execution_attempt_once",
        });
        await expect(
            sql.unsafe(
                `INSERT INTO ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts(id,run_id,company_id,owner_id,stage,attempt_ordinal,task_id) VALUES($1,$2,1,$3,'task_execution',1,$4)`,
                [randomUUID(), id, actor.userId, randomUUID()]
            )
        ).rejects.toMatchObject({
            code: "23514",
            constraint_name: "vantage_review_task_attempt_context",
        });
        await sql.unsafe(
            `INSERT INTO ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts(id,run_id,company_id,owner_id,stage,attempt_ordinal) VALUES($1,$2,1,$3,'task_execution',1)`,
            [randomUUID(), id, actor.userId]
        );
    });

    it("checks authority before every recovery reservation and retains the previous report on expiry", async () => {
        const id = await recoveryRun();
        const step = { generation: 1, revision: 0, stage: "generation" } as const;
        const denied = createWeeklyReviewRepository(database, async () => {
            throw new WeeklyReviewConflict("source_access_denied", 403);
        });
        await expect(recoveryStart(id, step, denied)).rejects.toThrow("source_access_denied");
        const [count] = await sql.unsafe(
            `SELECT count(*)::int AS count FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE run_id=$1`,
            [id]
        );
        expect(count?.count).toBe(0);
        await expect(
            repository.accept(actor, id, {
                report: {},
                evidence: {},
                expectedActiveId: null,
                deadlineAt: Date.now() - 1,
            })
        ).rejects.toThrow("review_deadline_exceeded");
        const [saved] = await sql.unsafe(
            `SELECT status,ciphertext FROM ${schema}.pdr_ai_v2_vantage_weekly_review_runs WHERE id=$1`,
            [id]
        );
        expect(saved).toMatchObject({ status: "reserved", ciphertext: null });
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs
             SET exploration_deadline_at=clock_timestamp()-interval '151 seconds' WHERE id=$1`,
            [id]
        );
        await expect(recoveryStart(id, step)).rejects.toThrow("review_deadline_exceeded");
    });

    it("keeps legacy rows and rejects partial or mismatched recovery metadata in PostgreSQL", async () => {
        const id = await reserve();
        const legacy = await start(id);
        const [saved] = await sql.unsafe(
            `SELECT recovery_slot,recovery_step FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE id=$1`,
            [legacy]
        );
        expect(saved).toEqual({ recovery_slot: null, recovery_step: null });
        const generation = { generation: 1, revision: 0, stage: "generation" };
        for (const [slot, step, stage, attempt] of [
            [null, generation, "generation", 1],
            [1, null, "generation", 1],
            [2, generation, "generation", 1],
            [1, generation, "judge", 1],
            [1, { generation: 1, revision: 0, stage: "judge", judgeAttempt: 3 }, "judge", 3],
        ] as const) {
            await expect(
                sql.unsafe(
                    `INSERT INTO ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts(id,run_id,company_id,owner_id,stage,attempt_ordinal,recovery_slot,recovery_step)
                 VALUES($1,$2,1,$3,$4,$5,$6,$7::jsonb)`,
                    [
                        randomUUID(),
                        id,
                        actor.userId,
                        stage,
                        attempt,
                        slot,
                        step === null ? null : sql.typed(JSON.stringify(step), 25),
                    ]
                )
            ).rejects.toMatchObject({
                code: "23514",
                constraint_name: "vantage_review_recovery_slot",
            });
        }
    });

    it("checks critical authority outside the read-only history transaction and preserves other rows", async () => {
        const seedEpoch =
            "INSERT INTO pdr_ai_v2_vantage_weekly_review_epochs(company_id) VALUES($1::bigint) ON CONFLICT DO NOTHING";
        const lockEpoch =
            "SELECT version FROM pdr_ai_v2_vantage_weekly_review_epochs WHERE company_id=$1::bigint FOR SHARE";
        await database.transaction(async query => {
            await query(seedEpoch, [actor.companyId]);
        });
        for (const statement of [seedEpoch, lockEpoch]) {
            const expectedErrors: string[] = [];
            await database
                .transaction(async query => {
                    await query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ ONLY");
                    for (const sql of [statement, "SELECT 1"]) {
                        try {
                            await query(sql, sql === statement ? [actor.companyId] : []);
                        } catch (error) {
                            expectedErrors.push((error as { code: string }).code);
                        }
                    }
                    // The production transaction wrapper also rolls back when postgres reports
                    // the first rejected statement during cleanup.
                    throw new Error("rollback_fixture");
                })
                .catch(() => {});
            expect(expectedErrors).toEqual(["25006", "25P02"]);
        }

        const allowedRun = await reserve();
        const revokedRun = await reserve();
        for (const [run, document] of [
            [allowedRun, "71"],
            [revokedRun, "72"],
        ] as const) {
            const dependency = {
                kind: "document",
                id: document,
                version: "1",
                hash: "a".repeat(64),
                purpose: "company-architecture",
            };
            await sql.unsafe(
                `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs SET dependencies=$2::jsonb WHERE id=$1`,
                [run, sql.typed(JSON.stringify([dependency]), 25)]
            );
            await repository.fail(actor, run, "judge_admission_failed", {
                stage: "judge",
                criticalExpectations: [
                    {
                        expectationId: "required-0",
                        sourceRef: `doc:${document}@1`,
                        verdict: "missed",
                    },
                ],
            });
        }
        let insideTransaction = false;
        const checked = createWeeklyReviewRepository(
            {
                async transaction(work) {
                    if (insideTransaction) throw new Error("nested_authority_connection");
                    insideTransaction = true;
                    try {
                        return await database.transaction(work);
                    } finally {
                        insideTransaction = false;
                    }
                },
            },
            async (query, actor, dependencies, checkpoint) => {
                expect(checkpoint).toBe("read");
                await query(seedEpoch, [actor.companyId]);
                await query(lockEpoch, [actor.companyId]);
                if (dependencies.some(dependency => dependency.id === "72"))
                    throw new WeeklyReviewConflict("source_access_denied", 403);
            }
        );
        const summaries = await checked.list(actor);
        expect(
            summaries.find(row => row.id === allowedRun)?.failureRecord?.criticalExpectations
        ).toEqual([{ expectationId: "required-0", sourceRef: "doc:71@1", verdict: "missed" }]);
        expect(
            summaries.find(row => row.id === revokedRun)?.failureRecord?.criticalExpectations
        ).toBeUndefined();
        expect(
            (await checked.status(actor, allowedRun)).failureRecord?.criticalExpectations
        ).toEqual([{ expectationId: "required-0", sourceRef: "doc:71@1", verdict: "missed" }]);
        expect(
            (await checked.status(actor, revokedRun)).failureRecord?.criticalExpectations
        ).toBeUndefined();
    });

    it("pins one reservation and one manifest for concurrent same-key submissions across requests", async () => {
        const before = serializationFailures;
        const key = randomUUID();
        // A week of its own: other tests leave live reservations in the shared week,
        // and a week holds one live run.
        const ownWeek = { ...manifest, week: "2026-10-05" };
        const results = await Promise.all(
            Array.from({ length: concurrency }, (_, i) => {
                const request = i % 2 ? repository : otherRequest;
                return request.reserveTopic(actor, key, randomUUID(), ownWeek);
            })
        );
        expect(results.filter(run => run.created)).toHaveLength(1);
        expect(new Set(results.map(run => run.id)).size).toBe(1);
        expect(serializationFailures - before).toBe(0);
        const [saved] = await sql.unsafe(
            `SELECT manifest_hash FROM ${schema}.pdr_ai_v2_vantage_weekly_review_run_manifests
             WHERE run_id=$1`,
            [results[0]!.id]
        );
        expect(saved?.manifest_hash).toBe(topicManifestHash(ownWeek));
    });

    it("journals eight simultaneous physical starts without exhausting serialization retries", async () => {
        const id = await reserve();
        const results = await Promise.allSettled(
            Array.from({ length: concurrency }, (_, i) =>
                start(id, undefined, i % 2 ? repository : otherRequest)
            )
        );
        const errors = results.flatMap(result =>
            result.status === "rejected" ? [String(result.reason)] : []
        );
        expect(errors).toEqual([]);
        const rows = await sql.unsafe(
            `SELECT id FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE run_id=$1`,
            [id]
        );
        expect(rows).toHaveLength(concurrency);
        expect(new Set(rows.map(row => row.id)).size).toBe(concurrency);
    });

    it.each(["citation_repair", "format_repair"] as const)(
        "admits one concurrent %s and enforces the migration's unique index",
        async stage => {
            const id = await reserve();
            const snapshotHash = "fixture-snapshot";
            await sql.unsafe(
                `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs
               SET generation_dispatched=true,snapshot_hash=$2 WHERE id=$1`,
                [id, snapshotHash]
            );
            const dispatch = {
                attempt: 1,
                messageBytes: 50,
                expectedActiveId: null,
                snapshotHash,
            };
            const generation = await repository.beginProviderAttempt(actor, id, {
                ...dispatch,
                stage: "generation",
            });
            await repository.completeProviderAttempt(actor, id, generation, {
                statusClass: "success",
            });
            const shape = {
                bytes: 4200,
                topicCount: 1,
                keyFigureCount: 0,
                topics: [],
                textLengths: {},
            };
            const compaction = {
                classes: ["citation", "derivation"],
                before: shape,
                outcome: "attempted",
            };
            if (stage === "format_repair") {
                await repository.recordGenerationShape(actor, id, generation, shape);
                await repository.recordCompactionRepair(actor, id, generation, compaction);
            }
            const results = await Promise.allSettled(
                [repository, otherRequest].map(request =>
                    request.beginProviderAttempt(actor, id, { ...dispatch, stage })
                )
            );
            expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
            expect(results).toContainEqual({
                status: "rejected",
                reason: expect.objectContaining({
                    code: "dispatch_already_reserved_or_invalid_order",
                }),
            });
            await expect(
                sql.unsafe(
                    `INSERT INTO ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts
                 (id,run_id,company_id,owner_id,stage,attempt_ordinal)
                 VALUES($1,$2,$3,$4,$5,1)`,
                    [randomUUID(), id, actor.companyId, actor.userId, stage]
                )
            ).rejects.toMatchObject({
                code: "23505",
                constraint_name: `vantage_review_${stage}_once`,
            });
            if (stage === "format_repair") {
                const repaired = results.find(result => result.status === "fulfilled");
                if (repaired?.status !== "fulfilled") throw Error("repair reservation missing");
                await repository.completeProviderAttempt(actor, id, repaired.value, {
                    statusClass: "success",
                    finishReason: "stop",
                    usage: { outputTokens: 321 },
                });
                const finished = {
                    ...compaction,
                    after: { ...shape, bytes: 3200 },
                    outcome: "succeeded",
                };
                await repository.recordCompactionRepair(actor, id, generation, finished);
                const failure = await repository.fail(actor, id, "review_deadline_exceeded");
                expect(failure).toMatchObject({
                    formatRepair: "attempted",
                    compactionRepair: finished,
                    generationShape: shape,
                });
                const status = await repository.status(actor, id);
                const metadata = status.providerAttempts.filter(row =>
                    [generation, repaired.value].includes(row.id)
                );
                expect(metadata).toHaveLength(2);
                expect(
                    metadata.every(row => row.outcome.compactionRepair?.outcome === "succeeded")
                ).toBe(true);
                expect(
                    status.providerAttempts.find(row => row.id === repaired.value)?.outcome.usage
                        ?.outputTokens
                ).toBe(321);
            }
        }
    );

    it("settles eight physical attempts concurrently with failure and preserves terminal accounting", async () => {
        const id = await reserve();
        const before = serializationFailures;
        const attempts: string[] = [];
        for (let i = 0; i < concurrency; i++) attempts.push(await start(id));
        const outcome = (i: number) => ({
            statusClass: i % 2 ? "unavailable" : "success",
            httpStatus: i % 2 ? 503 : 200,
        });
        const results = await Promise.allSettled([
            otherRequest.recordDigestPreparation(actor, id, {
                timing: {
                    digestCompletedAt: new Date().toISOString(),
                    digestDurationMs: 20,
                    digestOutcome: "failed",
                },
            }),
            repository.fail(actor, id, "topic_digest_failed:provider", { stage: "digest" }),
            ...attempts.map((attempt, i) =>
                (i % 2 ? repository : otherRequest).completeProviderAttempt(
                    actor,
                    id,
                    attempt,
                    outcome(i)
                )
            ),
        ]);
        const errors = results.flatMap(result =>
            result.status === "rejected" ? [String(result.reason)] : []
        );
        expect(errors).toEqual([]);
        expect(serializationFailures - before).toBe(0);
        const [run] = await sql.unsafe(
            `SELECT status,failure_record FROM ${schema}.pdr_ai_v2_vantage_weekly_review_runs WHERE id=$1`,
            [id]
        );
        const rows = await sql.unsafe(
            `SELECT settled_at FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE run_id=$1`,
            [id]
        );
        expect(run?.status).toBe("failed");
        expect(rows).toHaveLength(concurrency);
        expect(rows.every(row => row.settled_at != null)).toBe(true);
        expect(run?.failure_record).toMatchObject({
            counts: { providerAttempts: concurrency, providerFailures: concurrency / 2 },
        });
        const [saved] = await sql.unsafe(
            `SELECT trace FROM ${schema}.pdr_ai_v2_vantage_weekly_review_run_manifests WHERE run_id=$1`,
            [id]
        );
        expect(saved?.trace).toBeNull();
        await repository.completeProviderAttempt(actor, id, attempts[0]!, outcome(0));
        await expect(start(id)).rejects.toThrow("review_not_reserved");
    });

    it("accepts the exact settled Judge retry, serializes later writers, and only serves the accepted report to its owner", async () => {
        const before = serializationFailures;
        const sourceText = "Approved synthetic weekly context.";
        const sourceHash = createHash("sha256").update(sourceText).digest("hex");
        const source = {
            ref: "doc:1@1",
            id: "1",
            version: "1",
            hash: sourceHash,
            purpose: "company-architecture",
            audience: "company",
        } as const;
        const dependency = {
            kind: "document",
            id: source.id,
            version: source.version,
            hash: source.hash,
            purpose: source.purpose,
        } as const;
        const runManifest: TopicManifest = {
            ...manifest,
            week: "2026-11-23",
            cutoff: "2026-11-29T00:00:00.000Z",
            asOf: "2026-11-29T00:00:00.000Z",
            fixed: [source],
            fixedDependencies: [dependency],
        };
        const id = randomUUID();
        await repository.reserveTopic(actor, randomUUID(), id, runManifest);
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs
             SET created_at=clock_timestamp()-interval '301 seconds' WHERE id=$1`,
            [id]
        );
        const [, digest] = await Promise.all([
            repository.beginDigestPreparation(actor, id),
            start(id, undefined, otherRequest),
            repository.recordDigestPreparation(actor, id, {
                timing: {
                    digestCompletedAt: new Date().toISOString(),
                    digestDurationMs: 20,
                    digestOutcome: "ready",
                },
            }),
            otherRequest.claimExploration(actor, id),
        ]);
        const context = {
            schemaVersion: "vantage-topic-retrieval/v1",
            mode: "topic-first",
            guidanceLabel: "owner notes, not evidence",
            topics: [],
            seedReasons: [],
            lane: { outcome: "none_eligible", candidates: 0, admitted: 0 },
        } as const;
        const snapshot = {
            candidateId: id,
            week: runManifest.week,
            asOf: runManifest.asOf,
            role: "owner",
            mandatoryCoverage: { required: 1, included: 1 },
            sources: [{ ...source, title: "Synthetic weekly context", text: sourceText }],
        };
        const frozen: TopicFreeze = {
            input: {
                ...snapshot,
                retrievalContext: {
                    ...context,
                    topics: [],
                    seedReasons: [],
                    traceHash: fingerprint([
                        topicManifestHash(runManifest),
                        { ...snapshot, retrievalContext: context },
                    ]),
                },
            },
            dependencies: [dependency],
            summary: { mode: context.mode, lane: context.lane, seedReasons: [], outcome: "frozen" },
        };
        const snapshotHash = fingerprint(frozen.input);
        const deployment = judgeDeploymentDiagnostics("fixture-generation", "fixture-judge", false);
        const success = { statusClass: "success", httpStatus: 200 };
        const original = { generation: 1, revision: 0, stage: "generation" } as const;
        const firstJudge = { generation: 1, revision: 0, stage: "judge", judgeAttempt: 1 } as const;
        const retry = { ...firstJudge, judgeAttempt: 2 } as const;
        const [, exploration] = await Promise.all([
            repository.completeProviderAttempt(actor, id, digest, success),
            otherRequest.beginProviderAttempt(actor, id, {
                stage: "exploration",
                attempt: 1,
                messageBytes: 30,
            }),
            repository.recordExploration(actor, id, {
                timing: { explorationCompletedAt: new Date().toISOString() },
            }),
            otherRequest.freezeTopic(actor, id, async () => frozen),
            repository.recordJudgeDeployment(actor, id, deployment),
            repository.authorizeDispatch(actor, id, "generation", null, snapshotHash),
        ]);
        const [, generation] = await Promise.all([
            repository.completeProviderAttempt(actor, id, exploration, success),
            otherRequest.beginProviderAttempt(actor, id, {
                stage: "generation",
                attempt: 1,
                messageBytes: 30,
                snapshotHash,
                expectedActiveId: null,
                recoveryStep: original,
            }),
            repository.revalidateDispatch(actor, id, "generation", null, snapshotHash),
            otherRequest.authorizeDispatch(actor, id, "judge", null, snapshotHash),
        ]);
        await recoveryFinish(id, generation, original);
        const judge = await otherRequest.beginProviderAttempt(actor, id, {
            stage: "judge",
            attempt: 1,
            messageBytes: 30,
            snapshotHash,
            recoveryStep: firstJudge,
        });
        await recoveryFinish(id, judge, firstJudge, ["invalid-judgment"]);
        const judgeRetry = await otherRequest.beginProviderAttempt(actor, id, {
            stage: "judge",
            attempt: 2,
            messageBytes: 30,
            snapshotHash,
            recoveryStep: retry,
        });
        await recoveryFinish(id, judgeRetry, retry);
        const [stored] = await sql.unsafe(
            `SELECT recovery_step FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE id=$1`,
            [judgeRetry]
        );
        expect(stored?.recovery_step).toEqual(retry);
        expect(JSON.stringify(stored?.recovery_step)).not.toBe(JSON.stringify(retry));
        const report = { topics: [{ id: "synthetic-topic" }] };
        const hash = (value: unknown) =>
            createHash("sha256").update(JSON.stringify(value)).digest("hex");
        const evidence = {
            schemaVersion: "vantage-admission/v2",
            generationModel: deployment.generationModel,
            judgeModel: deployment.judgeModel,
            judgeIndependent: deployment.independent,
            candidateId: id,
            reportHash: hash(report),
            inputHash: hash(frozen.input),
            evaluationHash: fingerprint({ synthetic: true }),
            inputSnapshot: frozen.input,
            budget: calculateWeeklyReviewBudget(frozen.input, "topic-first"),
            evaluation: { status: "assessed", verdict: "pass", integrityIssues: [] },
            recovery: { accepted: retry },
        };
        await expect(
            repository.accept(actor, id, {
                report,
                evidence: { ...evidence, recovery: { accepted: firstJudge } },
                expectedActiveId: null,
            })
        ).rejects.toThrow("candidate_admission_invalid");
        const delayedActivation = createWeeklyReviewRepository(
            database,
            async (_query, _actor, _dependencies, phase) => {
                if (phase === "activation") await new Promise(resolve => setTimeout(resolve, 45));
            }
        );
        await expect(
            delayedActivation.accept(actor, id, {
                report,
                evidence,
                expectedActiveId: null,
                deadlineAt: Date.now() + 25,
            })
        ).rejects.toThrow("review_deadline_exceeded");
        expect(await repository.active(actor, runManifest.week)).toBeNull();
        const [accepted, expired, restored, version] = await Promise.all([
            repository.accept(actor, id, {
                report,
                evidence,
                expectedActiveId: null,
                deadlineAt: Date.now() + 30_000,
            }),
            otherRequest.expireUncertain(actor, id.toUpperCase()),
            repository.restore(actor, id, { expectedActiveId: id, key: randomUUID() }),
            otherRequest.decide(actor, id, {
                key: randomUUID(),
                expectedVersion: 1,
                topicId: "synthetic-topic",
                decision: "Record decision",
            }),
            repository.fail(actor, id, "candidate_not_admitted"),
        ]);
        expect(accepted).toBe(id);
        expect(expired).toEqual({ id: id.toUpperCase(), status: "accepted", expired: false });
        expect(restored).toMatchObject({ runId: id, replayed: false });
        expect(version).toBe(2);
        expect(await repository.active(actor, runManifest.week)).toBe(id);
        await expect(repository.get(actor, id)).resolves.toMatchObject({ id, report });
        await expect(
            repository.get({ ...actor, userId: "same-workspace-colleague" }, id)
        ).rejects.toMatchObject({ code: "review_not_found", status: 404 });
        const status = await repository.status(actor, id);
        expect(status).toMatchObject({
            status: "accepted",
            review_version: 2,
            failureRecord: null,
            judgeDeployment: deployment,
        });
        expect(status.providerAttempts.map(attempt => attempt.stage).sort()).toEqual([
            "digest",
            "exploration",
            "generation",
            "judge",
            "judge",
        ]);
        expect(status.providerAttempts.every(attempt => attempt.status === "settled")).toBe(true);
        expect(serializationFailures - before).toBe(0);
    });

    it("protects an idle review through its full run window before allowing recovery", async () => {
        const id = await reserve();
        await repository.claimExploration(actor, id);
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs
             SET last_dispatch_at=clock_timestamp()-interval '211 seconds',
                 exploration_deadline_at=clock_timestamp()-interval '61 seconds'
             WHERE id=$1`,
            [id]
        );
        await expect(repository.expireUncertain(actor, id)).rejects.toThrow(
            "review_reservation_not_expired"
        );
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs
             SET exploration_deadline_at=clock_timestamp()-interval '151 seconds' WHERE id=$1`,
            [id]
        );
        await expect(repository.expireUncertain(actor, id)).resolves.toMatchObject({
            status: "failed",
            expired: true,
        });
    });

    it("clears only the expired run and preserves late settlement plus read-only historical status", async () => {
        const id = await reserve();
        const historical = await reserve();
        const attempt = await start(id);
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs
             SET last_dispatch_at=now()-interval '1 hour',ciphertext='synthetic',key_version=1
             WHERE id=$1 OR id=$2`,
            [id, historical]
        );
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs SET status='failed' WHERE id=$1`,
            [historical]
        );
        const [expired] = await Promise.all([
            repository.expireUncertain(actor, id),
            otherRequest.completeProviderAttempt(actor, id, attempt, {
                statusClass: "rate_limited",
                httpStatus: 429,
            }),
        ]);
        expect(expired).toEqual({ id, status: "failed", expired: true });
        expect(await repository.status(actor, id)).toMatchObject({
            failureRecord: {
                counts: { providerAttempts: 1, providerFailures: 1 },
                provider: { statusClass: "rate_limited", httpStatus: 429 },
            },
        });
        expect(await repository.status(actor, historical)).toMatchObject({
            status: "failed",
            failureRecord: { code: "candidate_not_admitted" },
            providerAttempts: [],
        });
        expect(await repository.list(actor)).toContainEqual(
            expect.objectContaining({ id: historical, status: "failed" })
        );
        const rows = await sql.unsafe(
            `SELECT r.id,r.ciphertext,r.key_version,m.trace
             FROM ${schema}.pdr_ai_v2_vantage_weekly_review_runs r
             JOIN ${schema}.pdr_ai_v2_vantage_weekly_review_run_manifests m ON m.run_id=r.id
             WHERE r.id=$1 OR r.id=$2`,
            [id, historical]
        );
        expect(rows).toEqual(
            expect.arrayContaining([
                { id, ciphertext: null, key_version: null, trace: null },
                {
                    id: historical,
                    ciphertext: "synthetic",
                    key_version: 1,
                    trace: { synthetic: true },
                },
            ])
        );
    });

    async function reserveRestoreCandidates(firstWeek: string, secondWeek: string) {
        const candidates = await Promise.all([
            reserve({ ...manifest, week: firstWeek }),
            reserve({ ...manifest, week: secondWeek }),
        ]);
        await sql.unsafe(
            `UPDATE ${schema}.pdr_ai_v2_vantage_weekly_review_runs
             SET status='accepted',ciphertext='synthetic',key_version=1 WHERE id=$1 OR id=$2`,
            candidates
        );
        return candidates;
    }

    it("keeps the owner-week active pointer compare-and-swap across different runs", async () => {
        const week = "2026-11-30";
        const [first, second] = await reserveRestoreCandidates(week, week);
        const results = await Promise.allSettled([
            repository.restore(actor, first, { expectedActiveId: null, key: randomUUID() }),
            otherRequest.restore(actor, second, { expectedActiveId: null, key: randomUUID() }),
        ]);
        const winners = results.flatMap(result =>
            result.status === "fulfilled" ? [result.value] : []
        );
        const losses = results.flatMap(result =>
            result.status === "rejected" ? [String(result.reason)] : []
        );
        expect(winners).toHaveLength(1);
        expect(losses).toEqual(["Error: active_review_changed"]);
        expect(await repository.active(actor, week)).toBe(winners[0]!.runId);
        const events = await sql.unsafe(
            `SELECT run_id FROM ${schema}.pdr_ai_v2_vantage_weekly_review_activation_events
             WHERE company_id=$1 AND owner_id=$2 AND week_start=$3`,
            [actor.companyId, actor.userId, week]
        );
        expect(events).toEqual([{ run_id: winners[0]!.runId }]);
    });

    it("returns an idempotency conflict when two weeks reuse one restore key", async () => {
        const firstWeek = "2026-12-07";
        const secondWeek = "2026-12-14";
        const [first, second] = await reserveRestoreCandidates(firstWeek, secondWeek);
        const key = randomUUID();
        const results = await Promise.allSettled([
            repository.restore(actor, first, { expectedActiveId: null, key }),
            otherRequest.restore(actor, second, { expectedActiveId: null, key }),
        ]);
        const winners = results.flatMap(result =>
            result.status === "fulfilled" ? [result.value] : []
        );
        const losses = results.flatMap(result =>
            result.status === "rejected" ? [String(result.reason)] : []
        );
        expect(winners).toHaveLength(1);
        expect(losses).toEqual(["Error: idempotency_conflict"]);
        const [activeFirst, activeSecond] = await Promise.all([
            repository.active(actor, firstWeek),
            otherRequest.active(actor, secondWeek),
        ]);
        expect([activeFirst, activeSecond]).toEqual(
            winners[0]!.runId === first ? [first, null] : [null, second]
        );
    });

    it("checks deadlines after queue wait and releases the queue after rejection", async () => {
        const id = await reserve();
        const first = start(id);
        const expired = start(id, Date.now() + 5);
        const third = start(id);
        const results = await Promise.allSettled([first, expired, third]);
        expect(results.map(result => result.status)).toEqual([
            "fulfilled",
            "rejected",
            "fulfilled",
        ]);
        expect(String((results[1] as PromiseRejectedResult).reason)).toContain(
            "provider_attempt_timeout"
        );
        const rows = await sql.unsafe(
            `SELECT id FROM ${schema}.pdr_ai_v2_vantage_weekly_review_provider_attempts WHERE run_id=$1`,
            [id]
        );
        expect(rows).toHaveLength(2);
    });

    afterAll(() => {
        console.info(
            `PostgreSQL journal fixture observed ${serializationFailures} serialization failures`
        );
    });
});
