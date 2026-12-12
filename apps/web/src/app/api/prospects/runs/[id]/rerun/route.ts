// POST /api/prospects/runs/[id]/rerun — { replan?: boolean, freshResearch?: boolean }
//
// Runs again from what that run was given: its frozen input (the segment as
// it was, and the answers given first) and, unless `replan`, its plan, so the
// same searches run without planning again. Research this segment did for
// the same input in the last week is reused unless `freshResearch`. The rules
// for what a rerun starts from are `rerunOf`'s.
import type { NextRequest } from "next/server";
import { z } from "zod";

import { getProgram, getRun } from "@launchstack/pipelines/distribution/db";
import { localeOfRequest } from "~/i18n/server";
import { withRateLimit } from "~/lib/rate-limit-middleware";
import { refuseAtAiAllowance } from "~/server/ai-usage/refusal";
import { toRunDto } from "~/server/prospects/adapter";
import {
    insufficientCreditsResponse,
    rerunOf,
    runBudget,
    startProspectsRun,
} from "~/server/prospects/run-dispatch";

import {
    error,
    handleProspectsError,
    json,
    prospectsContext,
    prospectsT,
    readBody,
} from "../../../_http";

const Schema = z.object({
    /** Plan the searches again instead of reusing the run's plan. */
    replan: z.boolean().optional(),
    /** Research every company again instead of reusing recent research. */
    freshResearch: z.boolean().optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    const refused = await refuseAtAiAllowance(
        auth.ctx.companyId,
        auth.ctx.userId,
        localeOfRequest(request)
    );
    if (refused) return refused;
    const { ctx } = auth;
    return withRateLimit(
        request,
        {
            maxRequests: 10,
            windowMs: 15 * 60 * 1000,
            // Shares the budget of starting a run: a rerun is one.
            keyGenerator: () => `prospects-run:${ctx.userId}`,
        },
        async () => {
            try {
                const t = prospectsT(request);
                const { id } = await params;
                const parsed = Schema.safeParse((await readBody(request).catch(() => null)) ?? {});
                if (!parsed.success) return error(t("invalidRerun"), 400);
                const source = await getRun(id, ctx.companyId);
                if (!source) return error(t("runNotFound"), 404);
                const program = await getProgram(source.programId, ctx.companyId);
                if (!program) return error(t("segmentNotFound"), 404);
                if (program.status !== "active") return error(t("confirmBeforeRun"), 409);

                const from = await rerunOf(source, program, parsed.data);
                const budget = await runBudget(ctx.companyId, from.mode);
                if (!budget.affordable) return insufficientCreditsResponse(t("notEnoughCredits"));
                const { run, status } = await startProspectsRun({
                    companyId: ctx.companyId,
                    userId: ctx.userId,
                    programId: program.id,
                    ...from,
                    maxCandidates: budget.maxCandidates,
                    freshResearch: parsed.data.freshResearch,
                    requestUrl: request.url,
                });
                return json({ run: toRunDto(run) }, status);
            } catch (err) {
                return handleProspectsError("POST run rerun", err, request);
            }
        }
    );
}
