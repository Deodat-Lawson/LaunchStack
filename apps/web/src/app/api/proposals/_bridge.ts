import { NextResponse } from "next/server";
import type { ApplicationDetail, RunDto } from "~/app/employer/tools/proposals/api";
import english from "~/i18n/messages/en/proposals.json";
import type { Messages } from "~/i18n/messages";
import { requestTranslator } from "~/i18n/server";
import { withRateLimit } from "~/lib/rate-limit-middleware";
import { requireWorkspaceContext } from "~/lib/require-workspace-context";
import { grantsRequest } from "~/server/proposals/client";
import {
    findingCopy,
    requirementCopy,
    reviewSummaryCopy,
    runCopy,
    stepCopy,
} from "~/server/proposals/copy";

type Envelope = {
    run?: RunDto;
    runs?: RunDto[];
    application?: ApplicationDetail;
    error?: string;
    errorKey?: keyof Messages["proposals"]["server"]["errors"];
};

function localize(request: Request, body: Envelope) {
    if (body.error && !body.errorKey) {
        body.errorKey = (
            Object.keys(english.server.errors) as (keyof typeof english.server.errors)[]
        ).find(k => english.server.errors[k] === body.error);
    }
    if (body.errorKey) {
        body.error = requestTranslator(request, "proposals.server.errors")(body.errorKey);
        delete body.errorKey;
    }
    for (const run of [...(body.runs ?? []), ...(body.run ? [body.run] : [])]) {
        Object.assign(run, runCopy(run));
        for (const step of run.steps) Object.assign(step, stepCopy(step));
    }
    const app = body.application;
    if (app?.requirements) for (const row of app.requirements) row.textCopy = requirementCopy(row);
    if (app?.review) {
        app.review.summaryCopy = reviewSummaryCopy(app.review.summary);
        for (const row of app.review.findings) Object.assign(row, findingCopy(row));
    }
    return body;
}

const budgets: Record<string, number> = {
    applications: 30,
    search: 10,
    extract: 20,
    draft: 30,
    review: 20,
    rewrite: 40,
    qualify: 20,
    decisions: 40,
};

export async function bridge(request: Request) {
    const auth = await requireWorkspaceContext();
    if (!auth.success) return auth.response;
    const { companyId, authUserId, role } = auth.data;
    const url = new URL(request.url);
    const path = url.pathname.slice("/api/proposals".length);
    const forward = async () => {
        try {
            const body: unknown = ["GET", "HEAD"].includes(request.method)
                ? {}
                : await request.json().catch(() => ({}));
            const key = request.method === "POST" ? request.headers.get("Idempotency-Key") : null;
            const res = await grantsRequest(
                {
                    orgId: String(companyId),
                    userId: authUserId,
                    role,
                    ...(key !== null ? { submissionKey: key } : {}),
                },
                request.method,
                path,
                body && typeof body === "object" && !Array.isArray(body)
                    ? (body as Record<string, unknown>)
                    : {},
                Object.fromEntries(url.searchParams)
            );
            return NextResponse.json(localize(request, (await res.json()) as Envelope), {
                status: res.status,
            });
        } catch (err) {
            console.error(
                "[grants] API unavailable",
                err instanceof Error ? err.message : "transport error"
            );
            return NextResponse.json({ error: "Grants service unavailable" }, { status: 503 });
        }
    };
    const action = path.split("/").at(-1) ?? "";
    const limit = request.method === "POST" ? budgets[action] : undefined;
    return limit
        ? withRateLimit(
              request,
              {
                  maxRequests: limit,
                  windowMs: 15 * 60_000,
                  keyGenerator: () => `proposals-${action}:${authUserId}`,
              },
              forward
          )
        : forward();
}
