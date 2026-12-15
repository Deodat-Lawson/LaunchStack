/**
 * GET /api/workspace/sessions/recent-answers — the signed-in person's own
 * recent finished Chat answers in the active workspace, newest first, each
 * with the question it answered. For pasting an answer into a tool (Growth's
 * New segments).
 */

import { NextResponse } from "next/server";

import { requestTranslator } from "~/i18n/server";
import { requireWorkspaceContext } from "~/lib/require-workspace-context";
import { serverError } from "~/lib/validation";
import { listRecentAnswers } from "~/server/sessions/recent-answers";

export const runtime = "nodejs";

export async function GET(request: Request) {
    const ctx = await requireWorkspaceContext();
    if (!ctx.success) return ctx.response;

    try {
        const answers = await listRecentAnswers({
            companyId: ctx.data.companyId,
            userId: ctx.data.authUserId,
        });
        return NextResponse.json({ answers });
    } catch (error) {
        console.error("[workspace/sessions] recent answers failed:", error);
        return serverError(
            requestTranslator(request, "workspace.server.errors")("loadSessionsFailed")
        );
    }
}
