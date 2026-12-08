/** Drains Inngest events accepted before Python workflows were enabled. */
import { executeProposalRun, type RunRecord } from "@launchstack/pipelines/proposals";
import { getRun } from "@launchstack/pipelines/proposals/db";
import { resolveMemberContext } from "~/lib/require-workspace-context";
import { createProposalPorts } from "./ports";

export async function executeProposalRunForMember(
    runId: string,
    companyId: bigint
): Promise<RunRecord> {
    const run = await getRun(runId, companyId);
    if (!run) throw new Error("Run not found");
    if (run.status !== "queued") return run;
    const ctx = { runId, companyId, userId: run.userId };
    const member = await resolveMemberContext(run.userId, companyId);
    if (!member) throw new Error("The run's writer is no longer an active workspace member.");
    const scope = await member.documentScope();
    return executeProposalRun({ ...ctx, scope }, createProposalPorts(companyId));
}
