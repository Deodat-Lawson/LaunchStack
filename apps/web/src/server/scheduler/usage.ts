/**
 * Whose model calls a scheduled run's are, and what they are counted as.
 *
 * A workflow names the feature its usage belongs to (`usageFeature`); one
 * that names none, or names something the usage page does not know, is
 * counted as "Scheduled jobs". The person is the job's creator.
 */
import { isAiFeature, type AiFeature } from "~/lib/ai-usage";
import type { WorkspaceModelsUse } from "~/server/workspace-models/scope";

export const SCHEDULER_AI_FEATURE: AiFeature = "scheduledJobs";

export function schedulerAiFeature(usageFeature: string | null | undefined): AiFeature {
    return usageFeature && isAiFeature(usageFeature) ? usageFeature : SCHEDULER_AI_FEATURE;
}

/**
 * `enforce` is true only for a run's first phase. A person at their AI
 * allowance should not have new scheduled runs start on it — nobody is there
 * to be told "you are at your limit" — but a run that has started is counted
 * and never stopped halfway.
 */
export function schedulerAiUse(
    run: { usageFeature: string | null; createdBy: string | null },
    enforce: boolean
): WorkspaceModelsUse {
    return { feature: schedulerAiFeature(run.usageFeature), userId: run.createdBy, enforce };
}
