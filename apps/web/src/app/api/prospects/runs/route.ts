// GET  /api/prospects/runs?segmentId=
// POST /api/prospects/runs — { segmentId, sample?: boolean, size?: 25 | 50 | 100 }
//
// Same path as Distribution's runs route: a live run is queued to the worker
// after a credits pre-check; a sample run executes inline over fixture
// providers and comes back finished. `size` is how many companies the run
// shortlists and profiles; the run looks for the segment's kinds
// (customers, for every segment the form made).
import { NextResponse, after } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { RunOptionsSchema, isWorldwide } from "@launchstack/pipelines/distribution/types";
import { createRun, getProgram, getRun } from "@launchstack/pipelines/distribution/db";
import { hasTokens } from "~/lib/credits";
import { DEFAULT_RUN_SIZE, isRunSize } from "~/lib/prospects/run-size";
import { withRateLimit } from "~/lib/rate-limit-middleware";
import { isMeteringEnforced } from "~/server/deployment";
import { runFixtureDistribution } from "~/server/distribution/fixture-run";
import { inngest } from "~/server/inngest/client";
import { toRunDto } from "~/server/prospects/adapter";
import { readProspectsExecutor, runKeylessProspects } from "~/server/prospects/keyless-run";
import { pickRunMode, readRunEnvironment } from "~/server/prospects/run-mode";
import { segmentKinds } from "~/server/prospects/segment-kinds";
import { listRunDtos } from "~/server/prospects/service";
import { loadWorkspaceChatModelsScope } from "~/server/workspace-models/scope";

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
    /** Companies per run: 25, 50 or 100 (checked after, so a refusal says so). */
    size: z.unknown().optional(),
});
/** What a run of the default size needs in the ledger to start; a bigger run needs more. */
const RUN_MINIMUM_CREDITS = 3_000;

/** Whether the workspace's own model (Models & usage › API keys) can serve a live run. */
async function workspaceHasOwnModel(companyId: bigint | number): Promise<boolean> {
    const scope = await loadWorkspaceChatModelsScope(companyId);
    return scope.source === "workspace" && Boolean(scope.config);
}

export async function GET(request: NextRequest) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    try {
        const segmentId = request.nextUrl.searchParams.get("segmentId");
        if (!segmentId) return error(prospectsT(request)("segmentIdRequired"), 400);
        return json({
            runs: await listRunDtos(auth.ctx, segmentId),
            // What "Find companies" will do next in this environment.
            nextMode: pickRunMode(
                "auto",
                readRunEnvironment(process.env, await workspaceHasOwnModel(auth.ctx.companyId))
            ),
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
                const size = parsed.data.size ?? DEFAULT_RUN_SIZE;
                if (!isRunSize(size)) return error(t("runSizeInvalid"), 400, { field: "size" });
                const program = await getProgram(parsed.data.segmentId, ctx.companyId);
                if (!program) return error(t("segmentNotFound"), 404);
                if (program.status !== "active") return error(t("confirmBeforeRun"), 409);

                const requested = parsed.data.sample ? "sample" : (parsed.data.mode ?? "auto");
                const mode = pickRunMode(
                    requested,
                    readRunEnvironment(process.env, await workspaceHasOwnModel(ctx.companyId))
                );
                // The free place search lists the places a segment names; worldwide
                // names none, so only a search provider can serve it.
                if (mode === "keyless" && isWorldwide(program.targetTerritories))
                    return error(t("worldwideNeedsSearch"), 409, {
                        code: "worldwide_needs_search",
                    });
                if (mode === "live" && isMeteringEnforced()) {
                    const required = (RUN_MINIMUM_CREDITS * size) / DEFAULT_RUN_SIZE;
                    const sufficient = await hasTokens(ctx.companyId, required);
                    if (!sufficient)
                        return NextResponse.json(
                            {
                                error: t("notEnoughCredits"),
                                code: "insufficient_credits",
                                required,
                            },
                            { status: 402 }
                        );
                }
                const options = RunOptionsSchema.parse({
                    mode,
                    maxCandidates: size,
                    partnerKinds: segmentKinds(program),
                });
                const run = await createRun({
                    companyId: ctx.companyId,
                    programId: program.id,
                    userId: ctx.userId,
                    options,
                });
                if (mode === "fixture") {
                    try {
                        await runFixtureDistribution({
                            runId: run.id,
                            companyId: ctx.companyId,
                            programId: program.id,
                            userId: ctx.userId,
                            requestUrl: request.url,
                        });
                    } catch (fixtureError) {
                        console.error("[prospects] sample run failed:", fixtureError);
                    }
                    const finished = await getRun(run.id, ctx.companyId);
                    return json({ run: toRunDto(finished ?? run) }, 201);
                }
                if (mode === "keyless" && readProspectsExecutor() === "inline") {
                    // Public sources take tens of seconds: answer now, work after the
                    // response, and let the UI poll the run row as the stages advance.
                    const requestUrl = request.url;
                    after(async () => {
                        try {
                            await runKeylessProspects({
                                runId: run.id,
                                companyId: ctx.companyId,
                                programId: program.id,
                                userId: ctx.userId,
                                requestUrl,
                            });
                        } catch (keylessError) {
                            console.error("[prospects] keyless run failed:", keylessError);
                        }
                    });
                    return json({ run: toRunDto(run) }, 202);
                }
                await inngest.send({
                    name: "distribution/run.requested",
                    data: {
                        runId: run.id,
                        programId: program.id,
                        companyId: ctx.companyId.toString(),
                        userId: ctx.userId,
                        requestUrl: request.url,
                        mode,
                    },
                });
                return json({ run: toRunDto(run) }, 202);
            } catch (err) {
                return handleProspectsError("POST runs", err, request);
            }
        }
    );
}
