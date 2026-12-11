// GET /api/prospects/runs/[id]
import type { NextRequest } from "next/server";

import { getRun } from "@launchstack/pipelines/distribution/db";
import { toRunDto } from "~/server/prospects/adapter";
import { endStaleRunsNowAndThen, runProgress } from "~/server/prospects/service";

import { error, handleProspectsError, json, prospectsContext, prospectsT } from "../../_http";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    try {
        const { id } = await params;
        // The run sheet polls this: a run that died is noticed here too.
        await endStaleRunsNowAndThen(auth.ctx.companyId);
        const run = await getRun(id, auth.ctx.companyId);
        if (!run) return error(prospectsT(request)("runNotFound"), 404);
        return json({ run: toRunDto(run, await runProgress(auth.ctx, run)) });
    } catch (err) {
        return handleProspectsError("GET run", err, request);
    }
}
