/**
 * Regression (durability review V5): with the shipped
 * apps/web/config/chat-models.yaml and the .env.example routes
 * (generation=default, judge=reasoning), the default and reasoning routes still
 * share one model id, but the weekly-review judge runs on the separate `judge`
 * entry, so its model differs from generation's. A configuration whose judge
 * would share generation's model is refused before anything is reserved
 * (assertIndependentJudge, called by generateWeeklyReview before reserveTopic),
 * not after the paid stages.
 *
 * No network: only the route table is resolved.
 */
import type { ChatModelsConfig } from "@launchstack/llm";
import { resolveConfiguredChatRoute } from "~/lib/models";
import { getAppChatModelsConfig } from "~/server/chat-models";
import { env } from "~/env";
import {
    allowSharedJudgeDeployment,
    judgeDeploymentDiagnostics,
} from "~/server/vantage/weekly-review-judge-policy";
import {
    assertIndependentJudge,
    WEEKLY_REVIEW_JUDGE_MODEL_ENTRY,
    weeklyReviewModelPlan,
} from "~/server/vantage/weekly-review-models";

const shippedEnvironment = {
    VANTAGE_WEEKLY_REVIEW_GENERATION_ROUTE: "default",
    VANTAGE_WEEKLY_REVIEW_JUDGE_ROUTE: "reasoning",
};

function withoutJudgeEntry(config: ChatModelsConfig): ChatModelsConfig {
    const models = new Map(config.models);
    models.delete(WEEKLY_REVIEW_JUDGE_MODEL_ENTRY);
    return { ...config, models };
}

test("the shipped judge resolves to a model independent of generation", () => {
    // The shared routes are unchanged...
    const generation = resolveConfiguredChatRoute("default");
    const reasoning = resolveConfiguredChatRoute("reasoning");
    expect(generation.definition.id).toBe(reasoning.definition.id);
    // ...but the judge uses its own entry.
    const plan = weeklyReviewModelPlan(getAppChatModelsConfig(env.server), shippedEnvironment);
    expect(plan.judgeModelName).toBe(WEEKLY_REVIEW_JUDGE_MODEL_ENTRY);
    expect(plan.generationModelId).toBe(generation.definition.id);
    expect(plan.judgeModelId).not.toBe(generation.definition.id);
    expect(plan.judgeConfig?.routes.reasoning).toBe(WEEKLY_REVIEW_JUDGE_MODEL_ENTRY);
    const diagnostics = judgeDeploymentDiagnostics(
        plan.generationModelId,
        plan.judgeModelId,
        allowSharedJudgeDeployment({})
    );
    expect(diagnostics).toMatchObject({ independent: true, sharedDeploymentAllowed: false });
    expect(() => assertIndependentJudge(plan, allowSharedJudgeDeployment({}))).not.toThrow();
});

test("a judge sharing generation's model is refused before reserving unless allowed", () => {
    const plan = weeklyReviewModelPlan(
        withoutJudgeEntry(getAppChatModelsConfig(env.server)),
        shippedEnvironment
    );
    expect(plan.independent).toBe(false);
    expect(plan.judgeConfig).toBeUndefined();
    expect(() => assertIndependentJudge(plan, allowSharedJudgeDeployment({}))).toThrow(
        "independent_judge_required"
    );
    expect(() =>
        assertIndependentJudge(
            plan,
            allowSharedJudgeDeployment({ VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT: "true" })
        )
    ).not.toThrow();
});

test("an explicitly named judge entry wins, and an undeclared one is refused", () => {
    const config = getAppChatModelsConfig(env.server);
    const named = weeklyReviewModelPlan(config, {
        ...shippedEnvironment,
        VANTAGE_WEEKLY_REVIEW_JUDGE_MODEL: "primary",
    });
    expect(named).toMatchObject({ judgeModelName: "primary", independent: false });
    expect(() =>
        weeklyReviewModelPlan(config, {
            ...shippedEnvironment,
            VANTAGE_WEEKLY_REVIEW_JUDGE_MODEL: "missing",
        })
    ).toThrow("review_model_unavailable");
});
