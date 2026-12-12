// POST /api/prospects/runs/[id]/stop
//
// Marks the run stopped (a finished run is left as it is) and cancels its job.
// A worker run is cancelled through Inngest; an inline run watches its own row
// and stops at its next check. Whatever a step was already doing still lands,
// but nothing after the stop changes the run's status.
import type { NextRequest } from "next/server";

import { getRun, stopRun } from "@launchstack/pipelines/distribution/db";
import { inngest } from "~/server/inngest/client";
import { toRunDto } from "~/server/prospects/adapter";

import { error, handleProspectsError, json, prospectsContext, prospectsT } from "../../../_http";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const auth = await prospectsContext();
    if (!auth.ok) return auth.response;
    try {
        const t = prospectsT(request);
        const { id } = await params;
        const run = await getRun(id, auth.ctx.companyId);
        if (!run) return error(t("runNotFound"), 404);
        const stopped = await stopRun(id, auth.ctx.companyId);
        if (!stopped) return error(t("runAlreadyFinished"), 409);
        if (run.options.mode !== "fixture")
            await inngest
                .send({ name: "distribution/run.cancel", data: { runId: id } })
                .catch(sendError =>
                    // The row already says stopped: nothing will change its status.
                    console.warn("[prospects] could not cancel the run's job:", sendError)
                );
        return json({ run: toRunDto(stopped) });
    } catch (err) {
        return handleProspectsError("POST run stop", err, request);
    }
}
