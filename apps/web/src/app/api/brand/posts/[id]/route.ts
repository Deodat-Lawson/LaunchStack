// PATCH  /api/brand/posts/[id] — edit, reschedule, cancel or re-arm a post
// DELETE /api/brand/posts/[id] — remove a post that never went out
import type { NextRequest } from "next/server";
import { z } from "zod";

import {
    deleteBrandPost,
    getBrandPost,
    updateBrandPost,
} from "@launchstack/pipelines/marketing/posts";

import { claimGate } from "~/server/brand/claim-gate";
import { toPostViews } from "~/server/brand/post-views";

import { brandPublishContext, brandT, error, handleBrandError, json, readBody } from "../../_http";

const PatchSchema = z.object({
    body: z.string().min(1).max(40_000).optional(),
    title: z.string().max(300).nullable().optional(),
    scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
    status: z.enum(["cancelled", "scheduled", "draft"]).optional(),
    /** Post a campaign post's new text even though the claim gate found unbacked claims. */
    acknowledgeUnsupportedClaims: z.boolean().optional(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const auth = await brandPublishContext(request);
    if (!auth.ok) return auth.response;
    try {
        const { id } = await params;
        const parsed = PatchSchema.safeParse(await readBody(request));
        if (!parsed.success) return error(brandT(request)("checkChange"), 400);
        const { scheduledAt, acknowledgeUnsupportedClaims, ...rest } = parsed.data;
        // A campaign post's claims were checked when it was created; new text
        // is checked the same way before it can be scheduled or published,
        // so what goes out is always text the gate has seen.
        if (rest.body !== undefined && !acknowledgeUnsupportedClaims) {
            const existing = await getBrandPost(id, auth.ctx.companyId);
            if (existing?.source?.kind === "campaign" && existing.body !== rest.body) {
                const blocked = await claimGate(auth.ctx.companyId, auth.ctx.userId, rest.body);
                if (blocked) return error(brandT(request)("unbackedClaims"), 409, { ...blocked });
            }
        }
        let when: Date | null | undefined;
        if (scheduledAt === null) when = null;
        else if (scheduledAt !== undefined) {
            when = new Date(scheduledAt);
            if (Number.isNaN(when.getTime())) return error(brandT(request)("notADate"), 400);
        }
        const post = await updateBrandPost(id, auth.ctx.companyId, {
            ...rest,
            ...(when !== undefined ? { scheduledAt: when } : {}),
        });
        const [view] = await toPostViews(auth.ctx.companyId, [post]);
        return json({ post: view });
    } catch (err) {
        return handleBrandError("PATCH post", err, request);
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const auth = await brandPublishContext(request);
    if (!auth.ok) return auth.response;
    try {
        const { id } = await params;
        await deleteBrandPost(id, auth.ctx.companyId);
        return json({ ok: true });
    } catch (err) {
        return handleBrandError("DELETE post", err, request);
    }
}
