// GET  /api/prospects/runs?segmentId=
// POST /api/prospects/runs — { segmentId, sample?, mode?, clarifications? }
//
// A live run is queued to the worker after a credits pre-check; a sample run
// executes inline over fixture providers and comes back finished. Every run
// freezes the segment as it is now, with any answers given first, and works
// from that copy (`startProspectsRun`).

import type { NextRequest } from "next/server";
import { z } from "zod";

import {
    ClarificationSchema,
    MAX_CLARIFICATIONS,
    snapshotProgram,
} from "@launchstack/pipelines/distribution/types";
import { getProgram } from "@launchstack/pipelines/distribution/db";
import { withRateLimit } from "~/lib/rate-limit-middleware";
import { toRunDto } from "~/server/prospects/adapter";
import {
    insufficientCreditsResponse,
    runBudget,
    runModeFor,
    startProspectsRun,
} from "~/server/prospects/run-dispatch";
import { listRunDtos } from "~/server/prospects/service";

import {
    error,
    handleProspectsError,
    json,
    prospectsContext,
    prospectsT,
    readBody,
} from "../_http";
import { localeOfRequest } from "~/i18n/server";
import { refuseAtAiAllowance } from "~/server/ai-usage/refusal";

const Schema = z.object({
    segmentId: z.string().min(1),
    /** Shorthand for mode "sample". */
    sample: z.boolean().optional(),
    /** "auto" picks live when a model and a search provider are configured, else keyless. */
    mode: z.enum(["auto", "sample", "live", "keyless"]).optional(),
    /** Answers to the questions asked before the run (`clarify`); frozen with it. */
    clarifications: z.array(ClarificationSchema).max(MAX_CLARIFICATIONS).optional(),
});

export async function GET(request: NextRequest) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    try {
        const segmentId = request.nextUrl.searchParams.get("segmentId");
        if (!segmentId) return error(prospectsT(request)("segmentIdRequired"), 400);
        return json({
            runs: await listRunDtos(auth.ctx, segmentId),
            // What "Find companies" will do next in this environment.
            nextMode: await runModeFor(auth.ctx.companyId, "auto"),
        });
    } catch (err) {
        return handleProspectsError("GET runs", err, request);
    }
}

export async function POST(request: NextRequest) {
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
            keyGenerator: () => `prospects-run:${ctx.userId}`,
        },
        async () => {
            try {
                const t = prospectsT(request);
                const parsed = Schema.safeParse(await readBody(request));
                if (!parsed.success) return error(t("segmentIdRequired"), 400);
                const program = await getProgram(parsed.data.segmentId, ctx.companyId);
                if (!program) return error(t("segmentNotFound"), 404);
                if (program.status !== "active") return error(t("confirmBeforeRun"), 409);

                const requested = parsed.data.sample ? "sample" : (parsed.data.mode ?? "auto");
                const mode = await runModeFor(ctx.companyId, requested);
                const budget = await runBudget(ctx.companyId, mode);
                if (!budget.affordable) return insufficientCreditsResponse(t("notEnoughCredits"));
                const { run, status } = await startProspectsRun({
                    companyId: ctx.companyId,
                    userId: ctx.userId,
                    programId: program.id,
                    mode,
                    maxCandidates: budget.maxCandidates,
                    input: {
                        program: snapshotProgram(program),
                        clarifications: parsed.data.clarifications ?? [],
                    },
                    requestUrl: request.url,
                });
                return json({ run: toRunDto(run) }, status);
            } catch (err) {
                return handleProspectsError("POST runs", err, request);
            }
        }
    );
}
