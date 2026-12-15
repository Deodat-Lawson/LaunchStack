import type { AcceleratorsHome, ProgramView, TrackerOpportunity } from "../api";
import { filterPrograms, rankPrograms, readDiscoveryFilters } from "./discovery";
import { applyVisionFilters, readVisionFilters } from "./vision-filters";

/**
 * The Programs list as the query describes it: ranked, then the catalogue
 * filters, then the vision filters and sort. The list screen and a Program's
 * previous/next steps read the same order from the same query.
 */
export function visiblePrograms(
    home: AcceleratorsHome,
    params: URLSearchParams,
    tracker: readonly TrackerOpportunity[],
    locale: string,
    today: string
): ProgramView[] {
    const { q, fit, minScore, intake } = readDiscoveryFilters(params);
    const catalogue = filterPrograms(
        rankPrograms(home.programs, locale),
        { q, fit, minScore, intake },
        home.details
    );
    return applyVisionFilters(catalogue, readVisionFilters(params), {
        details: home.details,
        tracker,
        today,
    });
}

/** How many Programs fit side by side in a comparison. */
export const COMPARE_LIMIT = 4;
const COMPARE_PARAM = "compare";

/** The Programs picked for comparison, kept in the query so they survive opening one. */
export function readCompare(params: URLSearchParams): string[] {
    const ids = (params.get(COMPARE_PARAM) ?? "")
        .split(",")
        .map(id => id.trim())
        .filter(Boolean);
    return [...new Set(ids)].slice(0, COMPARE_LIMIT);
}

export function updateCompareParams(params: URLSearchParams, ids: readonly string[]) {
    const next = new URLSearchParams(params);
    const kept = [...new Set(ids)].slice(0, COMPARE_LIMIT);
    if (kept.length > 0) next.set(COMPARE_PARAM, kept.join(","));
    else next.delete(COMPARE_PARAM);
    return next;
}
