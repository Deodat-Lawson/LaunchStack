// GET /api/prospects/runs/[id]/results
//
// What this run found, as this run scored it — kept per run, so a later run
// rescoring the same companies does not change what an earlier one reported.
import type { NextRequest } from "next/server";

import { getRun, listRunResults } from "@launchstack/pipelines/distribution/db";
import { toRunResultDto } from "~/server/prospects/adapter";

import { error, handleProspectsError, json, prospectsContext, prospectsT } from "../../../_http";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    try {
        const { id } = await params;
        const run = await getRun(id, auth.ctx.companyId);
        if (!run) return error(prospectsT(request)("runNotFound"), 404);
        const results = await listRunResults(id, auth.ctx.companyId);
        return json({ results: results.map(toRunResultDto) });
    } catch (err) {
        return handleProspectsError("GET run results", err, request);
    }
}
