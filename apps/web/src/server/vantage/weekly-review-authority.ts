import {
    createScopedSourceReader,
    type WeeklyReviewSourceScopes,
} from "./weekly-review-scoped-selection";
import { createHash } from "node:crypto";

import type { TopicManifest } from "./weekly-review-topic-types";
import { lockVantageSourceFences } from "./weekly-review-source-fence";
import { scopeAllowsDocument, type DocumentScope } from "~/lib/authz/scope-types";
import {
    boundedInternalQuery,
    collectInternalWeeklyReviewContext,
    createInternalSourceReader,
    validateInternalConfiguration,
    type ReviewInputIdentity,
} from "./weekly-review-internal-selection";
import {
    SOURCE_SNAPSHOT_REGENERATION_REQUIRED,
    WeeklyReviewConflict,
    type FrozenDependency,
    type SourcePurpose,
    type WeeklyReviewActor,
    type WeeklyReviewDatabase,
    type WeeklyReviewQuery,
    type WeeklyReviewSource,
    type WeeklyReviewContext,
} from "./weekly-review-types";

export function sourceHash(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

// Source permissions are reconstructed for every boundary, never retained from
// the preparing HTTP request. The epoch lock prevents covered ACL writes from
// committing while fresh scope and exact frozen content are checked.
export type WeeklyReviewAuthorityActor = WeeklyReviewActor & {
    role: string;
    canRead: boolean;
    canMutate: boolean;
    canConfigure?: boolean;
    documentScope: DocumentScope;
};
export type TopicAuthorityCheckpoint = "digest" | "retained-tool" | "provider";

type SourceSnapshotIdentity = {
    id: string;
    version: string;
    hash: string;
    audience?: string;
    headVersion?: string;
    metadataHash?: string;
    selectionCutoff?: string;
    cutoffVersion?: string;
};

/** The current facts cannot establish what an older snapshot actually used. */
function assertCompleteSourceSnapshots(sources: readonly SourceSnapshotIdentity[]): void {
    if (
        sources.some(
            source =>
                !/^[0-9]+$/.test(source.id) ||
                !/^[0-9]+$/.test(source.version) ||
                !/^[a-f0-9]{64}$/.test(source.hash) ||
                !["company", "actor"].includes(source.audience ?? "") ||
                !/^[0-9]*:[0-9]+$/.test(source.headVersion ?? "") ||
                !/^[a-f0-9]{64}$/.test(source.metadataHash ?? "") ||
                !Number.isFinite(Date.parse(source.selectionCutoff ?? "")) ||
                !/^[0-9]+$/.test(source.cutoffVersion ?? "")
        )
    )
        throw new WeeklyReviewConflict(SOURCE_SNAPSHOT_REGENERATION_REQUIRED);
}

async function fenceSources(
    query: WeeklyReviewQuery,
    companyId: string,
    sources: readonly SourceSnapshotIdentity[]
) {
    assertCompleteSourceSnapshots(sources);
    await lockVantageSourceFences(
        query,
        sources.map(source => source.id),
        companyId
    );
}

/** One statement checks source identity, current audience, head and canonical bytes. */
export async function assertBatchedSourceSnapshots(
    query: WeeklyReviewQuery,
    actor: WeeklyReviewAuthorityActor,
    sources: readonly SourceSnapshotIdentity[],
    cutoff?: string
) {
    assertCompleteSourceSnapshots(sources);
    if (!sources.length) return;
    const rows = await query(
        `WITH wanted AS (SELECT * FROM jsonb_to_recordset($2::text::jsonb)
            AS x(id bigint,version bigint,cutoff timestamptz))
         SELECT d.id::text,v.id::text AS version,d.category,
           COALESCE(d.current_version_id::text,'')||':'||(SELECT id::text FROM pdr_ai_v2_document_versions WHERE document_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1) AS head_version,
           encode(sha256(convert_to(jsonb_build_array(d.title,d.category)::text,'UTF8')),'hex') AS metadata_hash,
           (SELECT id::text FROM pdr_ai_v2_document_versions WHERE document_id=d.id AND created_at<=w.cutoff ORDER BY created_at DESC,id DESC LIMIT 1) AS cutoff_version,
           NOT (EXISTS(SELECT 1 FROM pdr_ai_v2_document_settings WHERE document_id=d.id AND restricted=true)
             OR EXISTS(SELECT 1 FROM pdr_ai_v2_folder_settings f JOIN pdr_ai_v2_category c ON c.id=f.category_id
                       WHERE f.company_id=d.company_id AND f.visibility='restricted'
                         AND (d.category=c.name OR left(d.category,length(c.name)+1)=c.name||'/'))) AS company_readable,
           (SELECT encode(sha256(convert_to(COALESCE(string_agg(content,E'\\n' ORDER BY page_number,line_start,id),''),'UTF8')),'hex')
            FROM pdr_ai_v2_document_context_chunks WHERE document_id=d.id AND version_id=v.id) AS content_hash
         FROM wanted w JOIN pdr_ai_v2_document d ON d.id=w.id AND d.company_id=$1::bigint
         JOIN pdr_ai_v2_document_versions v ON v.document_id=d.id AND v.id=w.version
         WHERE v.created_at<=w.cutoff`,
        [
            actor.companyId,
            JSON.stringify(
                sources.map(({ id, version, selectionCutoff }) => ({
                    id,
                    version,
                    cutoff: selectionCutoff,
                }))
            ),
        ]
    );
    const byVersion = new Map(rows.map(row => [String(row.id) + "@" + String(row.version), row]));
    for (const source of sources) {
        const row = byVersion.get(source.id + "@" + source.version);
        if (
            !row ||
            !scopeAllowsDocument(actor.documentScope, {
                id: Number(row.id),
                category: String(row.category),
            }) ||
            row.content_hash !== source.hash ||
            row.head_version !== source.headVersion ||
            row.metadata_hash !== source.metadataHash ||
            row.cutoff_version !== source.cutoffVersion ||
            (cutoff !== undefined && Date.parse(cutoff) !== Date.parse(source.selectionCutoff!)) ||
            source.audience !== (row.company_readable ? "company" : "actor")
        )
            throw new WeeklyReviewConflict("topic_authority_revoked", 403);
    }
}

export function createWeeklyReviewAuthority(
    database: WeeklyReviewDatabase,
    loadActor: (query: WeeklyReviewQuery) => Promise<WeeklyReviewAuthorityActor>,
    options: {
        internalRetrievalV1?: boolean;
        scopedEvidenceV2?: boolean;
    } = {}
) {
    async function fresh(
        query: WeeklyReviewQuery,
        expected: WeeklyReviewActor,
        configurationWrite = false,
        actorDeadline?: number
    ) {
        await query(
            "INSERT INTO pdr_ai_v2_vantage_weekly_review_epochs(company_id) VALUES($1::bigint) ON CONFLICT DO NOTHING",
            [expected.companyId]
        );
        const epoch = await query(
            "SELECT version FROM pdr_ai_v2_vantage_weekly_review_epochs WHERE company_id=$1::bigint " +
                (configurationWrite ? "FOR UPDATE" : "FOR SHARE"),
            [expected.companyId]
        );
        if (query.executor) {
            const [beta] = await query(
                "SELECT value FROM pdr_ai_v2_settings_values WHERE company_id=$1::bigint AND scope_type='workspace' AND scope_id='' AND key='labs.betaApps' FOR SHARE",
                [expected.companyId]
            );
            if (beta?.value !== true) throw new WeeklyReviewConflict("review_access_denied", 403);
        }
        let actorTimer: ReturnType<typeof setTimeout> | undefined;
        const remaining = actorDeadline === undefined ? undefined : actorDeadline - Date.now();
        if (remaining !== undefined && remaining <= 0)
            throw new WeeklyReviewConflict("retrieval_acquisition_timeout", 503);
        // Session lookup has its own pool. Workspace authority reads reuse this transaction.
        const actor =
            remaining === undefined
                ? await loadActor(query)
                : await Promise.race([
                      loadActor(query),
                      new Promise<never>((_, reject) => {
                          actorTimer = setTimeout(
                              () =>
                                  reject(
                                      new WeeklyReviewConflict("retrieval_acquisition_timeout", 503)
                                  ),
                              remaining
                          );
                      }),
                  ]).finally(() => {
                      if (actorTimer) clearTimeout(actorTimer);
                  });
        if (
            actor.companyId !== expected.companyId ||
            actor.userId !== expected.userId ||
            !actor.canRead
        )
            throw new WeeklyReviewConflict("review_access_denied", 403);
        return { actor, epoch: String(epoch[0]!.version) };
    }
    async function readDocument(
        query: WeeklyReviewQuery,
        actor: WeeklyReviewAuthorityActor,
        id: string,
        version: string | null,
        purpose: SourcePurpose,
        cutoff?: string
    ) {
        const rows = await query(
            "SELECT d.id,d.title,d.category,v.id AS version_id FROM pdr_ai_v2_document d JOIN pdr_ai_v2_document_versions v ON v.document_id=d.id AND (($3::bigint IS NOT NULL AND v.id=$3::bigint) OR ($3::bigint IS NULL AND v.created_at<=$4::timestamptz)) WHERE d.company_id=$1::bigint AND d.id=$2::bigint ORDER BY v.created_at DESC,v.id DESC LIMIT 1",
            [actor.companyId, id, version, cutoff ?? new Date().toISOString()]
        );
        const row = rows[0];
        if (
            !row ||
            !scopeAllowsDocument(actor.documentScope, {
                id: Number(row.id),
                category: String(row.category),
            })
        )
            throw new WeeklyReviewConflict("source_access_denied", 403);
        const restrictions = await query(
            "SELECT 1 AS restricted FROM pdr_ai_v2_document_settings WHERE document_id=$1::bigint AND restricted=true UNION ALL SELECT 1 FROM pdr_ai_v2_folder_settings f JOIN pdr_ai_v2_category c ON c.id=f.category_id WHERE f.company_id=$2::bigint AND f.visibility='restricted' AND ($3=c.name OR left($3,length(c.name)+1)=c.name||'/')",
            [id, actor.companyId, row.category]
        );
        const companyReadable = restrictions.length === 0;
        assertSourcePurpose({ purpose, readable: true, companyReadable });
        const chunks = await query(
            "SELECT content FROM pdr_ai_v2_document_context_chunks WHERE document_id=$1::bigint AND version_id=$2::bigint ORDER BY page_number,line_start,id",
            [id, row.version_id]
        );
        const text = chunks.map(chunk => String(chunk.content)).join("\n");
        if (!text.trim() || Buffer.byteLength(text) > 24000)
            throw new WeeklyReviewConflict("source_context_unavailable");
        const source = {
            kind: "document" as const,
            id: String(row.id),
            version: String(row.version_id),
            hash: sourceHash(text),
            purpose,
            text,
            title: String(row.title),
            audience: companyReadable ? ("company" as const) : ("actor" as const),
        };
        return { ...source, ref: "doc:" + source.id + "@" + source.version };
    }
    async function withReadableDocuments<T>(
        expected: WeeklyReviewActor,
        read: (
            query: WeeklyReviewQuery,
            documents: { id: string; title: string; category: string }[],
            actor: WeeklyReviewAuthorityActor
        ) => Promise<T>,
        watchedDocumentIds: readonly string[] = []
    ): Promise<T> {
        return database.transaction(async raw => {
            await raw("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
            const { query, deadlineAt } = boundedInternalQuery(raw);
            if (watchedDocumentIds.length) {
                if (
                    watchedDocumentIds.some(
                        id => !/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n
                    )
                )
                    throw new WeeklyReviewConflict("source_not_offered", 400);
                const ids = [...new Set(watchedDocumentIds)].sort((a, b) =>
                    BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0
                );
                // The watch FK needs a document tuple lock. Acquire it before
                // source fences and the epoch, matching folder rename/delete.
                const locked = await query(
                    "SELECT id FROM pdr_ai_v2_document WHERE company_id=$1::bigint AND id=ANY($2::bigint[]) ORDER BY id FOR KEY SHARE",
                    [expected.companyId, ids]
                );
                if (locked.length !== ids.length)
                    throw new WeeklyReviewConflict("source_not_offered", 400);
                await lockVantageSourceFences(query, ids, expected.companyId);
            }
            const { actor } = await fresh(query, expected, false, deadlineAt);
            const rows = await query(
                "SELECT id,title,category FROM pdr_ai_v2_document WHERE company_id=$1::bigint ORDER BY id DESC LIMIT 500",
                [actor.companyId]
            );
            const documents = rows
                .filter(row =>
                    scopeAllowsDocument(actor.documentScope, {
                        id: Number(row.id),
                        category: String(row.category),
                    })
                )
                .map(row => ({
                    id: String(row.id),
                    title: String(row.title),
                    category: String(row.category),
                }));
            return read(query, documents, actor);
        });
    }
    return {
        withReadableDocuments,
        /** Reusable fail-closed boundary guard; callers supply their originally pinned manifest. */
        async assertTopicStep(
            query: WeeklyReviewQuery,
            expected: WeeklyReviewActor,
            manifest: TopicManifest,
            _checkpoint: TopicAuthorityCheckpoint
        ): Promise<void> {
            try {
                if (expected.authorityEpoch !== manifest.epoch)
                    throw new WeeklyReviewConflict("topic_authority_revoked", 403);
                await this.assertCurrentWeeklyReviewAuthority(
                    query,
                    expected,
                    manifest.fixedDependencies,
                    "dispatch",
                    manifest.cutoff,
                    manifest.offered
                );
            } catch (error) {
                if (
                    error instanceof WeeklyReviewConflict &&
                    (error.code === SOURCE_SNAPSHOT_REGENERATION_REQUIRED || error.status >= 500)
                )
                    throw error;
                throw new WeeklyReviewConflict("topic_authority_revoked", 403);
            }
        },
        async validateCompanySources(
            query: WeeklyReviewQuery,
            expected: WeeklyReviewActor,
            architectureId: string,
            requiredIds: string[],
            scopes: WeeklyReviewSourceScopes = {}
        ) {
            const bounded = boundedInternalQuery(query);
            await lockVantageSourceFences(
                bounded.query,
                [architectureId, ...requiredIds],
                expected.companyId
            );
            query = bounded.query;
            if (
                Object.keys(scopes).length &&
                !(options.internalRetrievalV1 && options.scopedEvidenceV2)
            )
                throw new WeeklyReviewConflict("scoped_evidence_disabled", 404);
            if (options.internalRetrievalV1)
                return validateInternalConfiguration(
                    query,
                    fresh,
                    assertSourcePurpose,
                    expected,
                    {
                        architectureId,
                        requiredIds,
                        scopes,
                    },
                    options.scopedEvidenceV2
                );
            const { actor } = await fresh(query, expected, true);
            if (actor.canConfigure !== true)
                throw new WeeklyReviewConflict("review_configuration_denied", 403);
            if (requiredIds.length > 12) throw new WeeklyReviewConflict("context_budget_exceeded");
            const sources = [
                await readDocument(query, actor, architectureId, null, "company-architecture"),
            ];
            for (const id of [...new Set(requiredIds)].filter(id => id !== architectureId))
                sources.push(await readDocument(query, actor, id, null, "workspace-required"));
            return sources;
        },
        async validatePreferenceSources(
            query: WeeklyReviewQuery,
            expected: WeeklyReviewActor,
            starIds: string[],
            scopes: WeeklyReviewSourceScopes = {}
        ) {
            const bounded = boundedInternalQuery(query);
            await lockVantageSourceFences(bounded.query, starIds, expected.companyId);
            query = bounded.query;
            if (
                Object.keys(scopes).length &&
                !(options.internalRetrievalV1 && options.scopedEvidenceV2)
            )
                throw new WeeklyReviewConflict("scoped_evidence_disabled", 404);
            if (options.internalRetrievalV1)
                return validateInternalConfiguration(
                    query,
                    fresh,
                    assertSourcePurpose,
                    expected,
                    {
                        starIds,
                        scopes,
                    },
                    options.scopedEvidenceV2
                );
            const { actor } = await fresh(query, expected, true);
            if (!actor.canMutate) throw new WeeklyReviewConflict("review_mutation_denied", 403);
            if (starIds.length > 8) throw new WeeklyReviewConflict("context_budget_exceeded");
            const sources: WeeklyReviewSource[] = [];
            for (const id of new Set(starIds))
                sources.push(await readDocument(query, actor, id, null, "personal-star"));
            return sources;
        },
        async listReadableDocuments(expected: WeeklyReviewActor) {
            return withReadableDocuments(expected, async (_query, documents) => documents);
        },
        async collectWeeklyReviewContext(
            expected: WeeklyReviewActor,
            week: string,
            identity?: ReviewInputIdentity,
            topic?: Parameters<typeof collectInternalWeeklyReviewContext>[7]
        ): Promise<WeeklyReviewContext> {
            if (!identity || !topic) throw new WeeklyReviewConflict("topic_seed_required");
            return collectInternalWeeklyReviewContext(
                database,
                fresh,
                assertSourcePurpose,
                expected,
                week,
                identity,
                true,
                topic
            );
        },
        async withTopicSourceReader<T>(
            query: WeeklyReviewQuery,
            expected: WeeklyReviewActor,
            work: (read: ReturnType<typeof createScopedSourceReader>) => Promise<T>
        ): Promise<T> {
            const bounded = boundedInternalQuery(query, true);
            const { actor, epoch } = await fresh(
                bounded.query,
                expected,
                false,
                bounded.deadlineAt
            );
            if (!actor.canMutate) throw new WeeklyReviewConflict("review_mutation_denied", 403);
            if (expected.authorityEpoch !== epoch)
                throw new WeeklyReviewConflict("source_authority_changed");
            return work(
                createScopedSourceReader(
                    bounded.query,
                    actor,
                    bounded.acquisition,
                    assertSourcePurpose,
                    epoch
                )
            );
        },
        async assertCurrentWeeklyReviewAuthority(
            query: WeeklyReviewQuery,
            expected: WeeklyReviewActor,
            dependencies: FrozenDependency[],
            phase:
                | "prepare"
                | "dispatch"
                | "activation"
                | "read"
                | "decision"
                | "recovery"
                | "exploration" = "read",
            cutoff?: string,
            offers: readonly SourceSnapshotIdentity[] = []
        ) {
            // New acquisition limits govern new candidates. Historical reads and
            // decisions retain the established exact-frozen-dependency reader.
            if (
                !dependencies.length &&
                ["read", "decision", "activation", "dispatch"].includes(phase)
            )
                throw new WeeklyReviewConflict(SOURCE_SNAPSHOT_REGENERATION_REQUIRED);
            const outerQuery = query;
            const boundedCheck =
                dependencies.some(dependency => dependency.kind === "scoped-document") ||
                (options.internalRetrievalV1 && phase !== "read" && phase !== "decision");
            // These bounds are transaction-local. This check can run inside a larger
            // mutation transaction, whose later queries must retain their own limits.
            const outerTimeouts = boundedCheck
                ? (
                      await outerQuery(
                          "SELECT current_setting('statement_timeout') AS statement_timeout, current_setting('lock_timeout') AS lock_timeout"
                      )
                  )[0]
                : undefined;
            const bounded = boundedCheck
                ? boundedInternalQuery(
                      query,
                      dependencies.some(dep =>
                          dep.scope?.dependency.authorityRevision.startsWith("topic-first:")
                      )
                  )
                : null;
            const restoreOuterTimeouts = async () => {
                if (outerTimeouts)
                    await outerQuery(
                        "SELECT set_config('statement_timeout',$1,true), set_config('lock_timeout',$2,true)",
                        [outerTimeouts.statement_timeout, outerTimeouts.lock_timeout]
                    );
            };
            if (bounded) query = bounded.query;
            const documentDependencies = dependencies.filter(source => source.kind !== "company");
            const snapshots = [...documentDependencies, ...offers];
            await fenceSources(query, expected.companyId, snapshots);
            const { actor, epoch } = await fresh(query, expected, false, bounded?.deadlineAt);
            if (
                (phase === "dispatch" || phase === "activation" || phase === "exploration") &&
                (!expected.authorityEpoch || expected.authorityEpoch !== epoch)
            )
                throw new WeeklyReviewConflict("source_authority_changed");
            if (phase !== "read" && !actor.canMutate)
                throw new WeeklyReviewConflict("review_mutation_denied", 403);
            await assertBatchedSourceSnapshots(query, actor, snapshots, cutoff);
            if (phase === "recovery" || phase === "exploration") {
                await restoreOuterTimeouts();
                return;
            }
            const current: FrozenDependency[] = [];
            const read = bounded
                ? createInternalSourceReader(query, actor, bounded.acquisition, assertSourcePurpose)
                : null;
            const readScoped = bounded
                ? createScopedSourceReader(
                      query,
                      actor,
                      bounded.acquisition,
                      assertSourcePurpose,
                      epoch
                  )
                : null;
            for (const dependency of dependencies) {
                if (dependency.kind === "scoped-document") {
                    if (
                        !dependency.scope ||
                        !readScoped ||
                        dependency.scope.dependency.documentId !== dependency.id ||
                        dependency.scope.dependency.parentVersion !== dependency.version ||
                        dependency.scope.dependency.parentHash !== dependency.hash ||
                        dependency.scope.dependency.purpose !== dependency.purpose
                    )
                        throw new WeeklyReviewConflict("source_authority_changed", 403);
                    const frozen = dependency.scope;
                    const result = await readScoped(
                        dependency.id,
                        dependency.purpose,
                        frozen.request.asOf,
                        {
                            version: dependency.version,
                            expectedParentHash: dependency.hash,
                            qualification: frozen.dependency.coverage.qualification,
                            requiredUnits: frozen.dependency.requiredUnits,
                        },
                        frozen.dependency.authorityRevision,
                        frozen,
                        phase === "read" || phase === "decision"
                    );
                    current.push(result.dependency);
                    continue;
                }
                current.push(
                    read
                        ? await read(
                              dependency.id,
                              dependency.purpose,
                              new Date().toISOString(),
                              dependency.version
                          )
                        : await readDocument(
                              query,
                              actor,
                              dependency.id,
                              dependency.version,
                              dependency.purpose
                          )
                );
            }
            assertFrozenSources(dependencies, current);
            // Failed SQL may abort PostgreSQL's transaction. Restore only on
            // success; the caller rolls back any failed authority check.
            await restoreOuterTimeouts();
        },
    };
}

/** Selection never grants access. Company purpose requires independently resolved audience. */
export function assertSourcePurpose(input: {
    purpose: SourcePurpose;
    readable: boolean;
    companyReadable: boolean;
}): void {
    if (!input.readable) throw new WeeklyReviewConflict("source_access_denied", 403);
    if (
        (input.purpose === "company-architecture" || input.purpose === "workspace-required") &&
        !input.companyReadable
    )
        throw new WeeklyReviewConflict("required_context_audience", 409);
}
/** Recheck frozen identities, not mutable current heads or unrelated preferences. */
export function assertFrozenSources(
    expected: FrozenDependency[],
    current: FrozenDependency[]
): void {
    if (!expected.length) throw new WeeklyReviewConflict("required_context_incomplete");
    const map = new Map(
        current.map(source => [source.kind + ":" + source.id + "@" + source.version, source])
    );
    for (const source of expected) {
        const found = map.get(source.kind + ":" + source.id + "@" + source.version);
        if (
            !found ||
            found.hash !== source.hash ||
            (source.audience !== undefined && source.audience !== found.audience)
        )
            throw new WeeklyReviewConflict("source_authority_changed", 403);
    }
}
