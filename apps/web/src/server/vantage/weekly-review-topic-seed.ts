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
    }
): Promise<TopicSeed> {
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
    });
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
        fixedDependencies: context.dependencies ?? [],
        offered: documents.map(
            ({ text: _text, title: _title, category: _category, ...offer }) => offer
        ),
        lane,
        carryover: input.carryover,
    };
    if (!actor.canMutate) throw new WeeklyReviewConflict("review_mutation_denied", 403);
    return { context, manifest, documents, ...(input.goals?.length ? { goals: input.goals } : {}) };
}
