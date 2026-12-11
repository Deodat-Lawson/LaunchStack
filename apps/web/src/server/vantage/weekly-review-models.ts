/**
 * Which configured models a weekly review would call, worked out before
 * anything is reserved or paid for.
 *
 * The judge must run on a different model id from generation unless
 * VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT=true. runWeeklyReviewV21 enforces that
 * too, but only after ranking digests, exploration and the freeze have run. The
 * plan lets the service refuse the request up front instead.
 *
 * The chat routes are a closed set (default, fast, reasoning, vision) shared by
 * the whole app, so the judge gets its own entry under `models:` rather than a
 * route of its own: VANTAGE_WEEKLY_REVIEW_JUDGE_MODEL names that entry, and an
 * entry called `judge` is used when the variable is unset. Without either, the
 * judge falls back to VANTAGE_WEEKLY_REVIEW_JUDGE_ROUTE (default `reasoning`).
 */
import {
    getChatModelsConfig,
    isChatRoute,
    resolveChatRoute,
    type ChatModelsConfig,
    type ChatRoute,
} from "@launchstack/llm";
import { configureAppChatModels } from "~/server/chat-models";
import { env } from "~/env";
import { WeeklyReviewConflict } from "./weekly-review-types";

/** The `models:` entry the judge uses when no variable names one. */
export const WEEKLY_REVIEW_JUDGE_MODEL_ENTRY = "judge";

export interface WeeklyReviewModelPlan {
    generationRoute: ChatRoute;
    judgeRoute: ChatRoute;
    /** Name of the `models:` entry serving the judge. */
    judgeModelName: string;
    /** Pass to the judge's resolveConfiguredChatModel; undefined uses the app config. */
    judgeConfig: ChatModelsConfig | undefined;
    generationModelId: string;
    judgeModelId: string;
    independent: boolean;
}

/**
 * The configuration resolution would use right now: the workspace scope's
 * inside withWorkspaceChatModels (throwing if that scope refuses), otherwise
 * the deployment's.
 */
export function currentChatModelsConfig(): ChatModelsConfig {
    configureAppChatModels(env.server);
    return getChatModelsConfig();
}

export function weeklyReviewModelPlan(
    config: ChatModelsConfig = currentChatModelsConfig(),
    environment: Record<string, string | undefined> = process.env
): WeeklyReviewModelPlan {
    const generationRoute = environment.VANTAGE_WEEKLY_REVIEW_GENERATION_ROUTE ?? "default";
    const judgeRoute = environment.VANTAGE_WEEKLY_REVIEW_JUDGE_ROUTE ?? "reasoning";
    if (!isChatRoute(generationRoute) || !isChatRoute(judgeRoute))
        throw new WeeklyReviewConflict("review_model_unavailable", 503);
    const trimmed = environment.VANTAGE_WEEKLY_REVIEW_JUDGE_MODEL?.trim();
    const named = trimmed === "" ? undefined : trimmed;
    if (named && !config.models.has(named))
        throw new WeeklyReviewConflict("review_model_unavailable", 503);
    const judgeEntry =
        named ??
        (config.models.has(WEEKLY_REVIEW_JUDGE_MODEL_ENTRY)
            ? WEEKLY_REVIEW_JUDGE_MODEL_ENTRY
            : undefined);
    const judgeConfig: ChatModelsConfig | undefined = judgeEntry
        ? { ...config, routes: { ...config.routes, [judgeRoute]: judgeEntry } }
        : undefined;
    const generation = resolveChatRoute(generationRoute, config);
    const judge = resolveChatRoute(judgeRoute, judgeConfig ?? config);
    return {
        generationRoute,
        judgeRoute,
        judgeModelName: judge.name,
        judgeConfig,
        generationModelId: generation.definition.id,
        judgeModelId: judge.definition.id,
        independent: generation.definition.id !== judge.definition.id,
    };
}

/** Refuse before reserving when the judge would share generation's model. */
export function assertIndependentJudge(
    plan: Pick<WeeklyReviewModelPlan, "independent">,
    sharedDeploymentAllowed: boolean
): void {
    if (!plan.independent && !sharedDeploymentAllowed)
        throw new WeeklyReviewConflict("independent_judge_required", 503);
}
