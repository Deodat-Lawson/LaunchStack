import type { WeeklyReviewInput, WeeklyReviewV21 } from "./weekly-review-v21";

export function weeklyReviewCitationCounts(
    report: WeeklyReviewV21,
    sources: WeeklyReviewInput["sources"]
) {
    const allowed = new Set(sources.map(source => source.ref));
    const claims = [
        ...report.topics.flatMap(topic => [
            ...topic.facts,
            ...topic.conflicts,
            ...(topic.recommendation ? [topic.recommendation] : []),
        ]),
        ...report.keyFigures,
    ];
    const refs = claims.flatMap(claim => claim.refs);
    return {
        citationsChecked: refs.length,
        citationsFailed: refs.filter(ref => !allowed.has(ref)).length,
    };
}
