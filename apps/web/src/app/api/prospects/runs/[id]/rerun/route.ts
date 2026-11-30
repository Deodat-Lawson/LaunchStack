// POST /api/prospects/runs/[id]/rerun — { replan?: boolean, freshResearch?: boolean }
//
// Runs again from what that run was given: its frozen input (the segment as
// it was, and the answers given first). By default it keeps the run's plan,
// so the same searches run without planning again; research younger than a
// week is reused unless `freshResearch`. A run from before inputs were frozen
// reruns from the segment as it is now.
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { getProgram, getRun } from "@launchstack/pipelines/distribution/db";
import { snapshotProgram } from "@launchstack/pipelines/distribution/types";
import { localeOfRequest } from "~/i18n/server";
import { withRateLimit } from "~/lib/rate-limit-middleware";
import { refuseAtAiAllowance } from "~/server/ai-usage/refusal";
import { toRunDto } from "~/server/prospects/adapter";
import {
    RUN_MINIMUM_CREDITS,
    canAffordRun,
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

const Schema = z
    .object({
        /** Plan the searches again instead of reusing the run's plan. */
        replan: z.boolean().optional(),
        /** Research every company again instead of reusing recent research. */
        freshResearch: z.boolean().optional(),
    })
    .default({});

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
                const parsed = Schema.safeParse(await readBody(request).catch(() => ({})));
                if (!parsed.success) return error(t("runNotFound"), 400);
                const source = await getRun(id, ctx.companyId);
                if (!source) return error(t("runNotFound"), 404);
                const program = await getProgram(source.programId, ctx.companyId);
                if (!program) return error(t("segmentNotFound"), 404);
                if (program.status !== "active") return error(t("confirmBeforeRun"), 409);

                const mode = source.options.mode;
                if (!(await canAffordRun(ctx.companyId, mode)))
                    return NextResponse.json(
                        {
                            error: t("notEnoughCredits"),
                            code: "insufficient_credits",
                            required: RUN_MINIMUM_CREDITS,
                        },
                        { status: 402 }
                    );
                const { run, status } = await startProspectsRun({
                    companyId: ctx.companyId,
                    userId: ctx.userId,
                    programId: program.id,
                    mode,
                    input: source.input ?? {
                        program: snapshotProgram(program),
                        clarifications: [],
                    },
                    plan: parsed.data.replan ? null : source.plan,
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
