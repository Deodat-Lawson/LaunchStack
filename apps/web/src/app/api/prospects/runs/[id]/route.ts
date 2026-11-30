// GET /api/prospects/runs/[id]
import type { NextRequest } from "next/server";

import { getRun } from "@launchstack/pipelines/distribution/db";
import { toRunDto } from "~/server/prospects/adapter";
import { runPeople, runProgress } from "~/server/prospects/service";

import { error, handleProspectsError, json, prospectsContext, prospectsT } from "../../_http";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    try {
        const { id } = await params;
        const run = await getRun(id, auth.ctx.companyId);
        if (!run) return error(prospectsT(request)("runNotFound"), 404);
        const [progress, people] = await Promise.all([
            runProgress(auth.ctx, run),
            runPeople(auth.ctx, run),
        ]);
        return json({ run: toRunDto(run, progress, people) });
    } catch (err) {
        return handleProspectsError("GET run", err, request);
    }
}
