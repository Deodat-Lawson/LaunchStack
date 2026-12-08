import { NextResponse } from "next/server";
import { z } from "zod";

import { requireWorkspacePermission } from "~/lib/require-workspace-context";
import { parseValue, queryObject, workspaceErrorResponse } from "~/server/workspace/http";
import { searchPrincipals } from "~/server/workspace/principals";

/** `q` filters by name (and a person's email); `limit` (1–500, default 20) caps each kind. */
const QuerySchema = z.object({
    q: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
});

export async function GET(request: Request) {
    const ctx = await requireWorkspacePermission("members.view");
    if (!ctx.success) return ctx.response;
    const query = parseValue(queryObject(request), QuerySchema, request);
    if (!query.success) return query.response;
    try {
        return NextResponse.json(
            await searchPrincipals(ctx.data, query.data.q ?? "", query.data.limit)
        );
    } catch (error) {
        return workspaceErrorResponse(error, "[workspace/principals GET]", request);
    }
}
