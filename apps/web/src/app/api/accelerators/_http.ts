import { z } from "zod";

import { NextResponse } from "next/server";

import { localeOfRequest, requestTranslator } from "~/i18n/server";
import type { Permission } from "~/lib/authz/permissions";
import { requireWorkspaceContext, type WorkspaceContext } from "~/lib/require-workspace-context";
import { assertAcceleratorAccess, resolveAcceleratorMember } from "~/server/accelerators/access";
import { isAiAllowanceExceededError } from "~/server/ai-usage/errors";
import { allowanceRefusalBody } from "~/server/ai-usage/refusal";
import { error, json } from "~/server/distribution/http";

export { json };

/** Refusals with words of their own; any other code reads by its status. */
const REFUSAL_KEYS = {
    profile_required: "profileRequired",
    run_in_progress: "runInProgress",
    all_current: "allCurrent",
    catalogue_empty: "catalogueEmpty",
    invalid_programs: "invalidPrograms",
} as const;

/** No caller supplies tenancy, and every response rechecks access after awaited work. */
export async function acceleratorRequest(
    request: Request,
    permission: Permission,
    work: (member: WorkspaceContext) => Promise<unknown>
) {
    const t = requestTranslator(request, "accelerators.errors");
    try {
        const auth = await requireWorkspaceContext();
        if (!auth.success) return auth.response;
        assertAcceleratorAccess(auth.data, permission);
        const result = await work(auth.data);
        await resolveAcceleratorMember(auth.data.authUserId, auth.data.companyId, permission);
        return json(result);
    } catch (err) {
        if (isAiAllowanceExceededError(err)) {
            return NextResponse.json(
                allowanceRefusalBody(err.allowance, localeOfRequest(request)),
                {
                    status: 429,
                }
            );
        }
        const failure = err as { status?: number; code?: string };
        const status =
            failure.status && [400, 401, 403, 404, 409].includes(failure.status)
                ? failure.status
                : err instanceof z.ZodError
                  ? 400
                  : 500;
        const key =
            (failure.code ? REFUSAL_KEYS[failure.code as keyof typeof REFUSAL_KEYS] : undefined) ??
            (status === 403 || status === 401
                ? "noAccess"
                : status === 404
                  ? "notFound"
                  : status === 409
                    ? "conflict"
                    : status === 400
                      ? "invalid"
                      : "internal");
        if (status === 500) console.error("[accelerators] request failed", err);
        return error(t(key), status, {
            code:
                failure.code ??
                (err instanceof z.ZodError ? "invalid_input" : "accelerators_error"),
        });
    }
}
