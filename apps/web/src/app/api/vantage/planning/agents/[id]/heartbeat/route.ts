import { NextResponse } from "next/server";
import { vantageV2Actor, vantageV2Error } from "~/server/vantage/v2/access";
import { createHeartbeatRepository } from "~/server/vantage/v2/heartbeat-repository";
import { wakeVantageAgent } from "~/server/vantage/v2/worker";

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, context: Context) {
    const access = await vantageV2Actor();
    if (!access.ok) return access.response;
    try {
        const { id } = await context.params;
        return NextResponse.json(
            await createHeartbeatRepository().status({
                companyId: access.actor.companyId,
                ownerId: access.actor.userId,
                personaId: id,
            })
        );
    } catch (error) {
        return vantageV2Error(error);
    }
}
export async function POST(_request: Request, context: Context) {
    const access = await vantageV2Actor(true);
    if (!access.ok) return access.response;
    try {
        const { id } = await context.params;
        const identity = {
            companyId: access.actor.companyId,
            ownerId: access.actor.userId,
            personaId: id,
        };
        if (!(await createHeartbeatRepository().verifyIdentity(identity)))
            return NextResponse.json({ error: "task_assignee_invalid" }, { status: 403 });
        await wakeVantageAgent(identity, "manual");
        return NextResponse.json({ queued: true });
    } catch (error) {
        return vantageV2Error(error);
    }
}
