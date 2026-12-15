import { z } from "zod";
import { NextResponse } from "next/server";
import { vantageV2Actor, vantageV2Error } from "~/server/vantage/v2/access";
import { vantageV2Repository } from "~/server/vantage/v2/service";
import { wakeVantageAgent } from "~/server/vantage/v2/worker";

export async function POST(r: Request, { params }: { params: Promise<{ id: string }> }) {
    const a = await vantageV2Actor(true);
    if (!a.ok) return a.response;
    try {
        const id = z
            .string()
            .uuid()
            .parse((await params).id);
        const result = await vantageV2Repository.answer(a.actor, id, await r.json());
        const task = result.plan.tasks.find(task => task.id === id);
        if (task?.assigneeType === "persona" && task.status === "queued") {
            try {
                await wakeVantageAgent(
                    {
                        companyId: a.actor.companyId,
                        ownerId: a.actor.userId,
                        personaId: task.assigneeId,
                    },
                    "approval_resolution"
                );
            } catch {
                console.warn("[vantage] answer saved; queued task remains eligible for recovery");
            }
        }
        return NextResponse.json(result);
    } catch (error) {
        return vantageV2Error(error);
    }
}
