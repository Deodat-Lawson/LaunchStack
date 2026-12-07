export const WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT = 3;
export const WEEKLY_REVIEW_SCALAR_RESPONSE_LIMIT = 8192;

export const WEEKLY_REVIEW_TEXT_LIMITS = {
    review: { headline: 120, brief: 300, summary: 1200 },
    keyFigure: { label: 32, value: 64 },
    topic: {
        title: 200,
        whyItMatters: 800,
        whyNow: 160,
        decisionQuestion: 500,
        rationale: 600,
        proposedNextStep: 600,
        proposedOwner: 120,
        helpRequested: 500,
    },
    recommendation: { call: 140, because: 240, wouldChangeIf: 160 },
} as const;

const phraseFields = new Set(["headline", "title", "label", "value", "proposedOwner"]);

export function weeklyReviewScalarKind(field: string): "phrase" | "sentence" {
    return phraseFields.has(field) ? "phrase" : "sentence";
}
