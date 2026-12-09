import { z } from "zod";
import {
    WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES,
    type WeeklyReviewDiagnosticSnapshot,
    type WeeklyReviewRuleCode,
} from "./weekly-review-diagnostics";
import { WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT } from "./weekly-review-text-limits";

const stepSchema = z
    .object({
        generation: z.union([z.literal(1), z.literal(2)]),
        revision: z.union([z.literal(0), z.literal(1)]),
        stage: z.enum(["generation", "format_repair", "judge"]),
        judgeAttempt: z.union([z.literal(1), z.literal(2)]).optional(),
        scalarAttempt: z.number().int().min(1).max(WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT).optional(),
    })
    .strict();
export type WeeklyReviewRecoveryStep = z.infer<typeof stepSchema>;
const validStepOrder = (step: WeeklyReviewRecoveryStep) =>
    (step.stage === "judge") === (step.judgeAttempt !== undefined) &&
    (step.scalarAttempt === undefined || step.stage === "format_repair");
// The scalar sequence can add two more records than a generic repair in a slot.
const maximumRecoverySteps = 15 + WEEKLY_REVIEW_SCALAR_REWRITE_LIMIT;
export function sanitizeWeeklyReviewRecoveryStep(
    value: unknown
): WeeklyReviewRecoveryStep | undefined {
    const parsed = stepSchema.safeParse(value);
    if (!parsed.success || !validStepOrder(parsed.data)) return undefined;
    return parsed.data;
}
export interface WeeklyReviewRecoveryRecord {
    steps: (WeeklyReviewRecoveryStep & { codes: WeeklyReviewRuleCode[] })[];
    accepted?: WeeklyReviewRecoveryStep;
    timedOut?: boolean;
}
export interface WeeklyReviewRecoveryPorts {
    deadlineAt: number;
    beforeCall(step: WeeklyReviewRecoveryStep, deadlineAt: number): Promise<void>;
    onOutcome(
        step: WeeklyReviewRecoveryStep,
        codes: readonly WeeklyReviewRuleCode[],
        error?: unknown
    ): Promise<void | false>;
    /** Safe last-failure details for an outer run timer that may win before this loop exits. */
    onFailure?(snapshot: WeeklyReviewDiagnosticSnapshot): Promise<void>;
}
export function sanitizeWeeklyReviewRecoveryRecord(
    value: unknown
): WeeklyReviewRecoveryRecord | undefined {
    const parsed = z
        .object({
            steps: z
                .array(
                    stepSchema
                        .extend({
                            codes: z.array(z.enum(WEEKLY_REVIEW_DIAGNOSTIC_RULE_CODES)).max(64),
                        })
                        .refine(validStepOrder)
                )
                .max(maximumRecoverySteps),
            accepted: stepSchema
                .refine(step => step.stage === "judge" && validStepOrder(step))
                .optional(),
            timedOut: z.boolean().optional(),
        })
        .strict()
        .safeParse(value);
    return parsed.success ? (parsed.data as WeeklyReviewRecoveryRecord) : undefined;
}

export const JUDGE_SELF_ERROR_CODES: readonly WeeklyReviewRuleCode[] = [
    "invalid-judgment",
    "judge_schema_invalid",
    "judge_evidence_quote_invalid",
    "judge_expectation_verdict_invalid",
    "judge_source_evidence_missing",
    "judge_output_evidence_missing",
    "judge_rating_output_evidence_missing",
    "judge_rating_source_evidence_missing",
];
