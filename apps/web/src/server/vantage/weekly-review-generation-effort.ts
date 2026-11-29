import type { ChatModelBehavior, ChatRoute, ReasoningControl } from "@launchstack/llm";
import { resolveConfiguredChatRoute } from "~/lib/models";
import { WeeklyReviewConflict } from "./weekly-review-types";

const efforts = ["none", "low", "medium"] as const;
type GenerationEffort = (typeof efforts)[number];

export const DEFAULT_VANTAGE_GENERATION_EFFORT: GenerationEffort = "medium";

function isGenerationEffort(value: string): value is GenerationEffort {
    return efforts.some(effort => effort === value);
}

export function generationReasoningControlFor(
    reasoning: ChatModelBehavior["reasoning"],
    configuredEffort: string | undefined
): ReasoningControl | undefined {
    const override = configuredEffort?.trim() ?? "";
    if (override && !isGenerationEffort(override))
        throw new WeeklyReviewConflict("review_model_unavailable", 503);
    const effort = override === "" ? DEFAULT_VANTAGE_GENERATION_EFFORT : override;
    if (reasoning.mode === "effort" && Object.hasOwn(reasoning.levels, effort))
        return { enabled: true, effort };
    if (override) throw new WeeklyReviewConflict("review_model_unavailable", 503);
    // Respect fixed or narrower operator-configured routes that cannot serve this default.
    return undefined;
}

export function weeklyReviewGenerationReasoningControl(
    route: ChatRoute
): ReasoningControl | undefined {
    return generationReasoningControlFor(
        resolveConfiguredChatRoute(route).definition.behavior.reasoning,
        process.env.VANTAGE_WEEKLY_REVIEW_GENERATION_EFFORT
    );
}
