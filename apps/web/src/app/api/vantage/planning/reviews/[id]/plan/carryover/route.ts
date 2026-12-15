import { NextResponse } from "next/server";
import { z } from "zod";
import { vantageV2Actor, vantageV2Error } from "~/server/vantage/v2/access";
import { vantageV2Repository } from "~/server/vantage/v2/service";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await vantageV2Actor(true);
    if (!auth.ok) return auth.response;
    try {
        const reviewId = z
            .string()
            .uuid()
            .parse((await params).id);
        return NextResponse.json(
            await vantageV2Repository.includeCarryover(auth.actor, reviewId, await request.json())
        );
    } catch (error) {
        return vantageV2Error(error);
    }
}
