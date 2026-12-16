import {
    FIT_DIMENSIONS,
    type FitDimensionKey,
    type ProgramFit,
} from "@launchstack/pipelines/accelerators/fit";

export interface FitHighlight {
    key: FitDimensionKey;
    score: number;
    note: string;
}

/**
 * What the fit turns on, read from the graded areas: the strongest (why it fits)
 * and, when it scored lower, the weakest (what holds it back). Ties go to the
 * area that weighs more, since it moves the overall score most. Areas that were
 * not applicable or could not be graded say nothing either way.
 */
export function fitHighlights(fit: ProgramFit): {
    strongest: FitHighlight | null;
    weakest: FitHighlight | null;
} {
    const rated = FIT_DIMENSIONS.flatMap(({ key, weight }) => {
        const dimension = fit.dimensions[key];
        return dimension.applicable && dimension.score !== null && dimension.note.trim()
            ? [{ key, weight, score: dimension.score, note: dimension.note.trim() }]
            : [];
    });
    if (rated.length === 0) return { strongest: null, weakest: null };
    const strongest = [...rated].sort((a, b) => b.score - a.score || b.weight - a.weight)[0]!;
    const weakest = [...rated].sort((a, b) => a.score - b.score || b.weight - a.weight)[0]!;
    const pick = ({ key, score, note }: (typeof rated)[number]) => ({ key, score, note });
    return {
        strongest: pick(strongest),
        weakest: weakest.score < strongest.score ? pick(weakest) : null,
    };
}
