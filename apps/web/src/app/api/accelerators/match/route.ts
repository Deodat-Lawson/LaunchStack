import { assertWithinAiAllowance } from "~/server/ai-usage/refusal";
import { matchPrograms } from "~/server/accelerators/service";

import { acceleratorRequest } from "../_http";

/**
 * Body: `{ programIds: string[], rescore?: boolean }`. A missing or unreadable body
 * fails `matchPrograms`' validation; only `rescore: true` re-scores current results.
 */
async function scoringRequest(
    request: Request
): Promise<{ programIds: unknown; rescore: boolean }> {
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return { programIds: undefined, rescore: false };
    return {
        programIds: "programIds" in body ? body.programIds : undefined,
        rescore: "rescore" in body && body.rescore === true,
    };
}

/**
 * Creates the scoring job and starts its run; the worker grades the Programs.
 * A person at their AI allowance is answered 429 before anything is queued (the
 * run's plan step refuses them too, should they reach it in between).
 */
export async function POST(request: Request) {
    return acceleratorRequest(request, "documents.edit", async member => {
        await assertWithinAiAllowance(member.companyId, member.authUserId);
        const { programIds, rescore } = await scoringRequest(request);
        return { run: await matchPrograms(member, programIds, rescore) };
    });
}
