// POST /api/prospects/segments/[id]/clarify → { questions }
//
// Questions worth answering before a run, only where the answer would change
// which companies are found (at most two). Never in the way of a run: with no
// model, a slow model, or a failure, the answer is no questions. Questions
// depend only on the segment, so each version of a segment is asked once.
import type { NextRequest } from "next/server";

import { getProgram } from "@launchstack/pipelines/distribution/db";
import type { ClarifyingQuestion } from "@launchstack/pipelines/distribution";
import { localeOfRequest } from "~/i18n/server";
import { withRateLimit } from "~/lib/rate-limit-middleware";
import { refuseAtAiAllowance } from "~/server/ai-usage/refusal";
import { prospectClarifier } from "~/server/prospects/matching";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";

import { error, handleProspectsError, json, prospectsContext, prospectsT } from "../../../_http";

/**
 * Past this the run starts without questions: asking must never be the slow
 * part. The model call is not cancelled (the chat port takes no signal); its
 * answer, when it comes, still fills the cache for the next run.
 */
const CLARIFY_TIMEOUT_MS = 8_000;
/** Segment versions whose questions are kept, per server instance (best-effort). */
const CACHE_MAX = 200;
const asked = new Map<string, Promise<ClarifyingQuestion[]>>();

function remember(key: string, questions: Promise<ClarifyingQuestion[]>): void {
    asked.delete(key);
    asked.set(key, questions);
    if (asked.size > CACHE_MAX) asked.delete(asked.keys().next().value!);
}

/** `work`, or `[]` once `ms` pass; the timer never outlives the answer. */
async function within(work: Promise<ClarifyingQuestion[]>, ms: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ClarifyingQuestion[]>(resolve => {
        timer = setTimeout(() => resolve([]), ms);
    });
    try {
        return await Promise.race([work, late]);
    } finally {
        clearTimeout(timer);
    }
}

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
            maxRequests: 30,
            windowMs: 15 * 60 * 1000,
            keyGenerator: () => `prospects-clarify:${ctx.userId}`,
        },
        async () => {
            try {
                const { id } = await params;
                const program = await getProgram(id, ctx.companyId);
                if (!program) return error(prospectsT(request)("segmentNotFound"), 404);
                const version = `${ctx.companyId}:${program.id}:${(program.updatedAt ?? program.createdAt).getTime()}`;
                let questions = asked.get(version);
                if (!questions) {
                    const clarify = await prospectClarifier(ctx.companyId);
                    if (!clarify) return json({ questions: [] });
                    const aiUse = {
                        feature: "prospects",
                        userId: ctx.userId,
                        enforce: false,
                    } as const;
                    questions = withWorkspaceChatModels(ctx.companyId, aiUse, () =>
                        clarify(program)
                    ).catch((clarifyError: unknown) => {
                        console.warn("[prospects] clarifying questions failed:", clarifyError);
                        // A failure is not remembered: the next run asks again.
                        asked.delete(version);
                        return [];
                    });
                    remember(version, questions);
                }
                return json({ questions: await within(questions, CLARIFY_TIMEOUT_MS) });
            } catch (err) {
                return handleProspectsError("POST segment clarify", err, request);
            }
        }
    );
}
