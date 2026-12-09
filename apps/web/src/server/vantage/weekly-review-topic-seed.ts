import type { WeeklyReviewAuthorityActor } from "./weekly-review-authority";
import {
    lexicalTopicCandidateProvider,
    resolveTopicCandidateInputs,
} from "./weekly-review-candidate-provider";
import type { TopicProvider, TopicSeed, TopicManifest } from "./weekly-review-topic-types";
import {
    WeeklyReviewConflict,
    type WeeklyReviewContext,
    type WeeklyReviewQuery,
} from "./weekly-review-types";

export async function collectTopicSeed(
    query: WeeklyReviewQuery,
    actor: WeeklyReviewAuthorityActor,
    context: WeeklyReviewContext,
    input: {
        cutoff: string;
        asOf: string;
        policyRevision: number;
        roleRevision: number | null;
        expectedActiveId: string | null;
        configuration: { provider: TopicProvider; scoped: boolean };
        carryover: TopicManifest["carryover"];
        goals?: readonly string[];
        requireReadyDigests?: boolean;
    }
): Promise<TopicSeed> {
    if (!actor.canMutate) throw new WeeklyReviewConflict("review_mutation_denied", 403);
    const { topics, explicit, carryoverIds } = await resolveTopicCandidateInputs(
        query,
        actor,
        input.cutoff,
        input.carryover
    );
    const fixedIds = new Set(context.sources.map(source => source.id));
    const { documents, lane } = await lexicalTopicCandidateProvider.retrieve(query, {
        actor,
        week: context.week,
        cutoff: input.cutoff,
        topics,
        goals: input.goals,
        explicit,
        carryoverIds,
        fixedIds,
        requireReadyDigests:
            input.configuration.provider === "configured" && input.requireReadyDigests,
    });
    const sourceIds = [
        ...new Set(
            [
                ...documents,
                ...(context.dependencies ?? []).filter(source => source.kind !== "company"),
            ].map(source => source.id)
        ),
    ];
    const identities = await query(
        `SELECT d.id::text AS document_id,
           COALESCE(d.current_version_id::text,'')||':'||head.id::text AS head_version,
           encode(sha256(convert_to(jsonb_build_array(d.title,d.category)::text,'UTF8')),'hex') AS metadata_hash,
           selected.id::text AS cutoff_version
         FROM pdr_ai_v2_document d
         JOIN LATERAL (SELECT id FROM pdr_ai_v2_document_versions
            WHERE document_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1) head ON true
         JOIN LATERAL (SELECT id FROM pdr_ai_v2_document_versions
            WHERE document_id=d.id AND created_at<=$3::timestamptz
            ORDER BY created_at DESC,id DESC LIMIT 1) selected ON true
         WHERE d.id=ANY($1::bigint[]) AND d.company_id=$2::bigint`,
        [sourceIds, actor.companyId, input.cutoff]
    );
    const byDocument = new Map(identities.map(row => [String(row.document_id), row]));
    const captureIdentity = <T extends { id: string }>(source: T) => {
        const identity = byDocument.get(source.id);
        if (!identity) return source;
        return {
            ...source,
            headVersion: String(identity.head_version),
            metadataHash: String(identity.metadata_hash),
            selectionCutoff: input.cutoff,
            cutoffVersion: String(identity.cutoff_version),
        };
    };
    const manifest: TopicManifest = {
        week: context.week,
        cutoff: input.cutoff,
        asOf: input.asOf,
        epoch: context.authorityEpoch,
        expectedActiveId: input.expectedActiveId,
        configuration: input.configuration,
        revisions: {
            policy: input.policyRevision,
            preference: context.preferenceVersion,
            role: input.roleRevision,
        },
        topics: topics.map(topic => ({
            ...topic,
            watches: topic.watches.filter(
                id => documents.some(document => document.id === id) || fixedIds.has(id)
            ),
        })),
        fixed: context.sources.map(({ ref, id, version, hash, purpose, audience }) => ({
            ref,
            id,
            version,
            hash,
            purpose,
            audience,
        })),
        fixedDependencies: (context.dependencies ?? []).map(captureIdentity),
        offered: documents.map(({ text: _text, title: _title, category: _category, ...offer }) =>
            captureIdentity(offer)
        ),
        lane,
        carryover: input.carryover,
    };
    return {
        context,
        manifest,
        documents: documents.map(captureIdentity),
        ...(input.goals?.length ? { goals: input.goals } : {}),
    };
}
