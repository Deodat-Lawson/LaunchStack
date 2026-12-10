/**
 * Review proof (Vantage config / cost / UX-of-failure): with the shipped
 * apps/web/config/chat-models.yaml and the .env.example routes
 * (generation=default, judge=reasoning), the generation and judge models
 * resolve to the same wire id. runWeeklyReviewV21 compares modelId and throws
 * independent_judge_required unless VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT=true —
 * but only after ranking digests, exploration and the freeze have already run
 * and been paid for (weekly-review-v21.ts, inside runWeeklyReviewV21Single).
 *
 * No network: only the route table is resolved.
 */
import { resolveConfiguredChatRoute } from "~/lib/models";
import {
    allowSharedJudgeDeployment,
    judgeDeploymentDiagnostics,
} from "~/server/vantage/weekly-review-judge-policy";

test("the default generation and judge routes resolve to one deployment id", () => {
    const generation = resolveConfiguredChatRoute("default");
    const judge = resolveConfiguredChatRoute("reasoning");
    expect(generation.name).not.toBe(judge.name); // different route entries ("primary" vs "deep")...
    expect(generation.definition.id).toBe(judge.definition.id); // ...same model id
    const diagnostics = judgeDeploymentDiagnostics(
        generation.definition.id,
        judge.definition.id,
        allowSharedJudgeDeployment({})
    );
    expect(diagnostics).toMatchObject({ independent: false, sharedDeploymentAllowed: false });
});
