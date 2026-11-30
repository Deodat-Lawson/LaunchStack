// GET   /api/distribution/programs/[id]
// PATCH /api/distribution/programs/[id]
import type { NextRequest } from "next/server";

import { ProgramPatchSchema, looksForCustomers } from "@launchstack/pipelines/distribution/types";
import { getProgram, updateProgram } from "@launchstack/pipelines/distribution/db";
import { requestTranslator } from "~/i18n/server";
import { requireWorkspaceContext } from "~/lib/require-workspace-context";
import { error, json, readJsonBody } from "~/server/distribution/http";
import { distributionRouteError } from "~/server/distribution/stage-errors";

const api = (request: Request) => requestTranslator(request, "errors.api");

type Params = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Params) {
    try {
        const ctx = await requireWorkspaceContext();
        if (!ctx.success) return ctx.response;
        const { id } = await params;
        const program = await getProgram(id, ctx.data.companyId);
        if (!program) return error(api(request)("notFound"), 404);
        return json({ program });
    } catch (err) {
        return distributionRouteError("GET program", err, request);
    }
}

export async function PATCH(request: NextRequest, { params }: Params) {
    try {
        const ctx = await requireWorkspaceContext();
        if (!ctx.success) return ctx.response;
        const { id } = await params;
        const parsed = ProgramPatchSchema.safeParse(await readJsonBody(request));
        if (!parsed.success)
            return error(api(request)("validationFailed"), 400, {
                details: parsed.error.flatten(),
            });
        // Only a program that looks for customers may be left without territories.
        const patch = parsed.data;
        if (patch.targetTerritories !== undefined || patch.partnerKinds !== undefined) {
            const current = await getProgram(id, ctx.data.companyId);
            if (!current) return error(api(request)("notFound"), 404);
            const territories = patch.targetTerritories ?? current.targetTerritories;
            const kinds = patch.partnerKinds ?? current.partnerKinds;
            if (territories.length === 0 && !looksForCustomers(kinds))
                return error(api(request)("validationFailed"), 400, {
                    details: {
                        fieldErrors: {
                            targetTerritories: [
                                "A program that recruits resellers needs at least one territory.",
                            ],
                        },
                    },
                });
        }
        const program = await updateProgram(id, ctx.data.companyId, patch);
        if (!program) return error(api(request)("notFound"), 404);
        return json({ program });
    } catch (err) {
        return distributionRouteError("PATCH program", err, request);
    }
}
