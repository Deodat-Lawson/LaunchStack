/**
 * `exclusive` jobs: at most one active job of a subapp workflow per workspace,
 * enforced in the transaction that inserts the job. This is what lets a host
 * start "one run at a time" work without holding a transaction of its own
 * around the scheduler's calls (review finding A1, December 2026).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { builtinWorkflows } from "../src/builtin";
import { SchedulerJobBusyError, SchedulerStateError } from "../src/errors";
import { archiveJob, createJob, pauseJob, type CreateJobInput } from "../src/jobs";
import { createWorkflowRegistry } from "../src/workflow";

import { TEST_DATABASE_URL, createCompany, openTestContext, type TestContext } from "./helpers";

describe.skipIf(!TEST_DATABASE_URL)("exclusive jobs (integration)", () => {
    let ctx: TestContext;
    const registry = createWorkflowRegistry([...builtinWorkflows]);

    beforeAll(async () => {
        ctx = await openTestContext("exclusive-jobs", { now: "2026-03-01T10:00:00.000Z" });
    });
    afterAll(async () => {
        await ctx?.close();
    });

    const input = (companyId: bigint, overrides: Partial<CreateJobInput> = {}): CreateJobInput => ({
        companyId,
        subapp: "scheduler",
        workflow: "smoke",
        name: "One at a time",
        schedule: { kind: "once", at: new Date("2026-03-01T10:00:00.000Z") },
        exclusive: true,
        ...overrides,
    });

    it("of many overlapping creations exactly one succeeds; the rest are refused as busy", async () => {
        const companyId = await createCompany(ctx.handle, "exclusive-jobs-race");
        try {
            const outcomes = await Promise.allSettled(
                Array.from({ length: 12 }, () => createJob(ctx.deps, input(companyId), registry))
            );
            const created = outcomes.filter(outcome => outcome.status === "fulfilled");
            const refused = outcomes.flatMap(outcome =>
                outcome.status === "rejected" ? [outcome.reason as unknown] : []
            );
            expect(created).toHaveLength(1);
            expect(refused).toHaveLength(11);
            const winner = (created[0] as PromiseFulfilledResult<{ id: number }>).value;
            for (const error of refused) {
                expect(error).toBeInstanceOf(SchedulerJobBusyError);
                expect(error).toBeInstanceOf(SchedulerStateError);
                expect((error as SchedulerJobBusyError).jobId).toBe(winner.id);
            }
        } finally {
            await ctx.handle
                .client`DELETE FROM pdr_ai_v2_company WHERE id = ${companyId.toString()}`;
        }
    });

    it("only an active job of the same workflow blocks; other workflows, workspaces and non-exclusive jobs do not", async () => {
        const companyId = await createCompany(ctx.handle, "exclusive-jobs-scope");
        const otherCompanyId = await createCompany(ctx.handle, "exclusive-jobs-scope-other");
        try {
            const first = await createJob(ctx.deps, input(companyId), registry);
            // Another workspace, and a job that does not ask for exclusivity.
            await expect(
                createJob(ctx.deps, input(otherCompanyId), registry)
            ).resolves.toBeTruthy();
            const plain = await createJob(
                ctx.deps,
                input(companyId, { exclusive: false }),
                registry
            );
            // Now two active jobs exist here, so an exclusive one is refused.
            await expect(createJob(ctx.deps, input(companyId), registry)).rejects.toBeInstanceOf(
                SchedulerJobBusyError
            );
            // Once nothing active is left, an exclusive job can be created again.
            await pauseJob(ctx.deps, companyId, first.id);
            await archiveJob(ctx.deps, companyId, plain.id);
            await expect(createJob(ctx.deps, input(companyId), registry)).resolves.toBeTruthy();
        } finally {
            await ctx.handle.client`
                DELETE FROM pdr_ai_v2_company
                WHERE id IN (${companyId.toString()}, ${otherCompanyId.toString()})
            `;
        }
    });
});
