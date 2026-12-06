import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { isGrantsService } from "~/server/proposals/credential";
import { GrantsAdapterError } from "~/server/proposals/effect-receipt";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";
import { platformCall } from "~/server/proposals/platform";
import { handleRouteError, json } from "~/server/distribution/http";

export async function POST(request: Request) {
    try {
        if (!(await isGrantsService(request)))
            return NextResponse.json({ error: "Service authentication required" }, { status: 403 });
        return json(
            await platformCall(await request.json(), (org, userId, work) =>
                withWorkspaceChatModels(org, { feature: "proposals", userId, enforce: false }, work)
            )
        );
    } catch (err) {
        if (err instanceof GrantsAdapterError)
            return json({ error: err.message, ...err.extra }, err.status);
        if (err instanceof ZodError) return json({ error: "Invalid platform request" }, 400);
        return handleRouteError("grants platform", err, request);
    }
}
