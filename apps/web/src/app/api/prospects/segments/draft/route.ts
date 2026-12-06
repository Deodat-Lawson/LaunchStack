// POST /api/prospects/segments/draft — { text, context? } → { draft }
// A Chat answer or a pasted text read into draft segments, one per kind of
// buyer it names. Nothing is saved: the reader reviews the draft, checks the
// places (/api/prospects/places/check) and creates them (/segments/batch).
import {
    describeChatError,
    isChatRequestError,
    isChatScopeUnavailableError,
} from "@launchstack/llm";
import {
    SEGMENT_DRAFT_LIMITS,
    draftSegmentsWithUsage,
} from "@launchstack/pipelines/distribution/draft";
import { NextResponse, type NextRequest } from "next/server";

import { localeOfRequest, requestTranslator } from "~/i18n/server";
import { wordEnglish } from "~/i18n/translate";
import { describeChatResolutionFailure, resolveConfiguredChatModel } from "~/lib/models";
import { isAiAllowanceExceededError } from "~/server/ai-usage/errors";
import { allowanceRefusalBody, refuseAtAiAllowance } from "~/server/ai-usage/refusal";
import { readRunEnvironment } from "~/server/prospects/run-mode";
import { profileOffering, type ProspectsCtx } from "~/server/prospects/service";
import {
    loadWorkspaceChatModelsScope,
    withWorkspaceChatModels,
} from "~/server/workspace-models/scope";

import {
    error,
    handleProspectsError,
    json,
    prospectsContext,
    prospectsT,
    readBody,
} from "../../_http";
import { refuseOverLimit } from "../../_limit";

export const runtime = "nodejs";
export const maxDuration = 120;

const MAX_CHARS = SEGMENT_DRAFT_LIMITS.inputChars;

export async function POST(request: NextRequest) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    const { ctx } = auth;

    const refused = await refuseAtAiAllowance(ctx.companyId, ctx.userId, localeOfRequest(request));
    if (refused) return refused;
    const limited = await refuseOverLimit(request, ctx.userId, {
        name: "segment-draft",
        maxRequests: 20,
        windowMs: 15 * 60 * 1000,
    });
    if (limited) return limited;

    try {
        return await draftFromText(request, ctx);
    } catch (err) {
        return handleProspectsError("POST segments/draft", err, request);
    }
}

async function draftFromText(request: NextRequest, ctx: ProspectsCtx): Promise<NextResponse> {
    const t = prospectsT(request);
    const locale = localeOfRequest(request);
    const body = await readBody(request);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return error(t("draftTextRequired"), 400, { field: "text" });
    if (text.length > MAX_CHARS)
        return error(t("draftTextTooLong", { count: text.length, max: MAX_CHARS }), 400, {
            field: "text",
        });
    if (body.context !== undefined && body.context !== null && typeof body.context !== "string")
        return error(requestTranslator(request, "errors.api")("validationFailed"), 400, {
            field: "context",
        });
    const context = typeof body.context === "string" ? body.context.trim() : "";
    if (context.length > MAX_CHARS)
        return error(t("draftContextTooLong", { count: context.length, max: MAX_CHARS }), 400, {
            field: "context",
        });

    // The model is whatever chat talks to: the workspace's own, else the deployment's.
    const scope = await loadWorkspaceChatModelsScope(ctx.companyId);
    const ownModel = scope.source === "workspace" && Boolean(scope.config);
    if (!readRunEnvironment(process.env, ownModel).hasModel)
        return error(t("draftNoModel"), 503, { code: "no_model" });

    const offering = await profileOfferingOrNone(ctx);

    try {
        // Resolved inside the scope, so the call runs on (and is counted to) the workspace.
        const outcome = await withWorkspaceChatModels(
            ctx.companyId,
            { feature: "prospects", userId: ctx.userId },
            async () => {
                const model = resolveConfiguredChatModel({ route: "default", temperature: 0 });
                try {
                    const { draft } = await draftSegmentsWithUsage(
                        { text, context: context || null, profileOffering: offering },
                        model
                    );
                    return { draft };
                } catch (err) {
                    // The scope's own refusals (an AI allowance among them) have their own words below.
                    if (isChatScopeUnavailableError(err) || isChatRequestError(err)) throw err;
                    // Read inside the scope: whose provider account failed, the
                    // workspace's or the server's, decides who the sentence sends the reader to.
                    const provider = describeChatError(err, model.modelId);
                    if (!provider) throw err;
                    return { provider };
                }
            }
        );
        // Out of credit, a rejected key, a busy or unreachable provider: Chat's sentence,
        // which says who can fix it. "Try again" can't help an account out of credit.
        const { draft, provider } = outcome;
        if (provider)
            return error(
                wordEnglish(provider.message, "chat.server.endpoint", locale),
                provider.status,
                {
                    code: "provider_unavailable",
                    // Busy (429) or unreachable (502) can clear by itself; out of
                    // credit (503), a rejected key (401) or a model the endpoint
                    // doesn't serve (400) waits for someone to fix it.
                    retryable: provider.status === 429 || provider.status === 502,
                }
            );
        return json({ draft });
    } catch (err) {
        if (isAiAllowanceExceededError(err))
            return NextResponse.json(allowanceRefusalBody(err.allowance, locale), { status: 429 });
        // A workspace model that can't be used, or a route that can't serve: their own sentence.
        if (isChatScopeUnavailableError(err) || isChatRequestError(err)) {
            const described = describeChatResolutionFailure(err, locale);
            return error(described.message, described.status);
        }
        console.error("[prospects] segment draft: the model call failed:", err);
        return error(t("draftModelFailed"), 502, { code: "model_failed" });
    }
}

/** What the company profile says it sells: only the last resort, so the draft goes on without it. */
async function profileOfferingOrNone(ctx: ProspectsCtx): Promise<string | null> {
    try {
        return await profileOffering(ctx);
    } catch (err) {
        console.warn("[prospects] segment draft: could not read the company profile:", err);
        return null;
    }
}
