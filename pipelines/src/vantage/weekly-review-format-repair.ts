import { sanitizeStructuredSchemaIssues } from "@launchstack/llm";

// Schema fields are a closed vocabulary. Never include arbitrary keys from the generated draft.
export const WEEKLY_REVIEW_SCHEMA_DIAGNOSTIC_FIELDS = [
    "schemaVersion",
    "headline",
    "brief",
    "summary",
    "keyFigures",
    "topics",
    "label",
    "value",
    "tone",
    "refs",
    "ref",
    "derivation",
    "op",
    "inputs",
    "title",
    "facts",
    "conflicts",
    "text",
    "whyItMatters",
    "whyNow",
    "decisionQuestion",
    "rationale",
    "recommendation",
    "call",
    "confidence",
    "because",
    "wouldChangeIf",
    "proposedNextStep",
    "unknowns",
    "proposedOwner",
    "proposedDue",
    "helpRequested",
] as const;

export function sanitizeVantageWeeklyReviewSchemaIssues(value: unknown) {
    return sanitizeStructuredSchemaIssues(value, WEEKLY_REVIEW_SCHEMA_DIAGNOSTIC_FIELDS);
}
