import { NextResponse } from "next/server";

import { requireWorkspacePermission } from "~/lib/require-workspace-context";
import { DocumentAccessSchema, ShareChangeSchema } from "~/lib/validation";
import {
    changeDocumentPeople,
    getDocumentAccess,
    setDocumentAccess,
} from "~/server/workspace/document-access";
import {
    invalidIdResponse,
    parseIdParam,
    parseJsonBody,
    workspaceErrorResponse,
} from "~/server/workspace/http";

type Params = { params: Promise<{ documentId: string }> };

export async function GET(request: Request, { params }: Params) {
    const ctx = await requireWorkspacePermission("documents.read");
    if (!ctx.success) return ctx.response;
    const id = parseIdParam((await params).documentId);
    if (id === null) return invalidIdResponse(request);
    try {
        return NextResponse.json(await getDocumentAccess(ctx.data, id));
    } catch (error) {
        return workspaceErrorResponse(error, "[workspace/documents/access GET]", request);
    }
}

/** `folders.manage`, or `documents.edit` in scope (plus a manage grant once restricted) — checked in the service. */
export async function PUT(request: Request, { params }: Params) {
    const ctx = await requireWorkspacePermission("documents.read");
    if (!ctx.success) return ctx.response;
    const id = parseIdParam((await params).documentId);
    if (id === null) return invalidIdResponse(request);
    const body = await parseJsonBody(request, DocumentAccessSchema);
    if (!body.success) return body.response;
    try {
        return NextResponse.json(await setDocumentAccess(ctx.data, id, body.data));
    } catch (error) {
        return workspaceErrorResponse(error, "[workspace/documents/access PUT]", request);
    }
}

/**
 * Add people without resending everyone: `{ add?, set?, remove? }`. Answers
 * with the document's row as the documents list would now load it and who
 * was added, raised and removed (`ShareChange`). Same checks as PUT.
 */
export async function PATCH(request: Request, { params }: Params) {
    const ctx = await requireWorkspacePermission("documents.read");
    if (!ctx.success) return ctx.response;
    const id = parseIdParam((await params).documentId);
    if (id === null) return invalidIdResponse(request);
    const body = await parseJsonBody(request, ShareChangeSchema);
    if (!body.success) return body.response;
    try {
        return NextResponse.json(await changeDocumentPeople(ctx.data, id, body.data));
    } catch (error) {
        return workspaceErrorResponse(error, "[workspace/documents/access PATCH]", request);
    }
}
