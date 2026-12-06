/**
 * How many companies one Prospects run shortlists and profiles. The runs
 * route, the Runs screen's "Companies per run" control and the Growth
 * harness offer the same three sizes.
 */
export const RUN_SIZES = [25, 50, 100] as const;
export type RunSize = (typeof RUN_SIZES)[number];

export const DEFAULT_RUN_SIZE: RunSize = 25;

export function isRunSize(value: unknown): value is RunSize {
    return RUN_SIZES.includes(value as RunSize);
}
