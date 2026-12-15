/**
 * The run state machine against a real Postgres (ADR-017, "Run the job and
 * delegate work" and "Record the outcome").
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SchedulerNotFoundError } from "../src/errors";
import { createJob, getJob } from "../src/jobs";
import {
    cancelRun,
    claimChildTask,
    claimRun,
    createManualRun,
    finishRun,
    getRun,
    listRuns,
    missingChildren,
    recordChildOutcome,
    saveChildPlan,
    settleChildren,
    type PlannedChild,
} from "../src/runs";
import { runSchedulerTick } from "../src/tick";

import {
    TEST_DATABASE_URL,
    createCompany,
    dispatchesOfRun,
    iso,
    openTestContext,
    runsOfJob,
    type TestContext,
} from "./helpers";

const plan = (...keys: string[]): PlannedChild[] =>
    keys.map(key => ({
        childKey: key,
        title: `Task ${key}`,
        instructions: `Do ${key}`,
        timeoutSeconds: 120,
    }));

describe.skipIf(!TEST_DATABASE_URL)("run state machine (integration)", () => {
    let ctx: TestContext;
    let slot = Date.parse("2026-09-01T00:00:00.000Z");
    let tokens = 0;
    const token = () => `inngest-run-test-${String(++tokens).padStart(4, "0")}`;

    beforeAll(async () => {
        ctx = await openTestContext("runs");
    });
    afterAll(async () => {
        await ctx?.close();
    });

    async function queuedRun(
        overrides: {
            allowPartialResults?: boolean;
            runTimeoutSeconds?: number;
            recurring?: boolean;
        } = {}
    ): Promise<{ jobId: number; runId: number }> {
        slot += 86_400_000;
        ctx.clock.set(new Date(slot));
        const job = await createJob(ctx.deps, {
            companyId: ctx.companyId,
            subapp: "scheduler",
            workflow: "smoke",
            name: "Run test",
            schedule: overrides.recurring
                ? { kind: "interval", everySeconds: 3600, startAt: new Date(slot) }
                : { kind: "once", at: new Date(slot) },
            allowPartialResults: overrides.allowPartialResults,
            runTimeoutSeconds: overrides.runTimeoutSeconds,
        });
        for (let i = 0; i < 20; i++) {
            const result = await runSchedulerTick(ctx.deps);
            if (result.due < ctx.deps.config.tickBatchSize) break;
        }
        const [run] = await runsOfJob(ctx, job.id);
        return { jobId: job.id, runId: run!.id };
    }

    describe("claiming", () => {
        it("moves queued to running, sets the deadline, and refuses a second claimant", async () => {
            const { runId } = await queuedRun({ runTimeoutSeconds: 900 });
            const first = token();
            const claim = await claimRun(ctx.deps, { runId, claimToken: first });
            expect(claim.claimed).toBe(true);
            if (!claim.claimed) return;
            expect(claim.resumed).toBe(false);
            expect(claim.run.status).toBe("running");
            expect(iso(claim.run.startedAt)).toBe(iso(ctx.clock.now()));
            expect(claim.run.deadlineAt!.getTime() - claim.run.startedAt!.getTime()).toBe(900_000);

            // A duplicate delivery: another Inngest run, another token.
            const second = await claimRun(ctx.deps, { runId, claimToken: token() });
            expect(second).toMatchObject({ claimed: false, reason: "already_claimed" });

            // The owner's own step, replayed: it gets the run back, unchanged.
            ctx.clock.advance(5000);
            const replay = await claimRun(ctx.deps, { runId, claimToken: first });
            expect(replay.claimed && replay.resumed).toBe(true);
            if (replay.claimed) expect(iso(replay.run.startedAt)).toBe(iso(claim.run.startedAt));
        });

        it("lets exactly one of many simultaneous claimants win", async () => {
            const { runId } = await queuedRun();
            const results = await Promise.all(
                Array.from({ length: 10 }, () => claimRun(ctx.deps, { runId, claimToken: token() }))
            );
            expect(results.filter(result => result.claimed)).toHaveLength(1);
            expect(
                results.filter(result => !result.claimed && result.reason === "already_claimed")
            ).toHaveLength(9);
        });

        it("refuses a finished run and a run that does not exist", async () => {
            const { runId } = await queuedRun();
            const owner = token();
            await claimRun(ctx.deps, { runId, claimToken: owner });
            await finishRun(ctx.deps, {
                runId,
                claimToken: owner,
                outcome: { status: "succeeded", result: 1 },
            });
            expect(await claimRun(ctx.deps, { runId, claimToken: token() })).toMatchObject({
                claimed: false,
                reason: "terminal",
                status: "succeeded",
            });
            expect(
                await claimRun(ctx.deps, { runId: 2_000_000_000, claimToken: token() })
            ).toMatchObject({
                claimed: false,
                reason: "not_found",
            });
        });
    });

    describe("saving a child-task plan", () => {
        it("saves stable child ids and marks the parent waiting_for_children, in one step", async () => {
            const { runId } = await queuedRun();
            const owner = token();
            await claimRun(ctx.deps, { runId, claimToken: owner });
            const saved = await saveChildPlan(ctx.deps, {
                runId,
                claimToken: owner,
                children: plan("pricing", "market", "risks"),
            });
            expect(saved.saved).toBe(true);
            if (!saved.saved) return;
            expect(saved.replayed).toBe(false);
            expect(saved.run.status).toBe("waiting_for_children");
            expect(
                saved.children.map(child => [child.childKey, child.position, child.status])
            ).toEqual([
                ["pricing", 0, "pending"],
                ["market", 1, "pending"],
                ["risks", 2, "pending"],
            ]);
            // Each child belongs to this run.
            expect(new Set(saved.children.map(child => child.runId))).toEqual(new Set([runId]));

            const stored = await getRun(ctx.deps, ctx.companyId, runId);
            expect(stored?.status).toBe("waiting_for_children");
            expect(stored?.waitingSince).not.toBeNull();
            expect(stored?.children.map(child => child.childKey)).toEqual([
                "pricing",
                "market",
                "risks",
            ]);
        });

        it("returns the saved plan when the step is replayed, never a second one", async () => {
            const { runId } = await queuedRun();
            const owner = token();
            await claimRun(ctx.deps, { runId, claimToken: owner });
            const first = await saveChildPlan(ctx.deps, {
                runId,
                claimToken: owner,
                children: plan("a", "b"),
            });
            // A replay whose (re-run) agent came up with a different plan.
            const replay = await saveChildPlan(ctx.deps, {
                runId,
                claimToken: owner,
                children: plan("x", "y", "z"),
            });
            expect(replay.saved && replay.replayed).toBe(true);
            if (first.saved && replay.saved) {
                expect(replay.children.map(child => child.id)).toEqual(
                    first.children.map(child => child.id)
                );
                expect(replay.children.map(child => child.childKey)).toEqual(["a", "b"]);
            }
            expect((await getRun(ctx.deps, ctx.companyId, runId))!.children).toHaveLength(2);
        });

        it("is refused for anyone but the claimant, and saves nothing", async () => {
            const { runId } = await queuedRun();
            await claimRun(ctx.deps, { runId, claimToken: token() });
            const stranger = await saveChildPlan(ctx.deps, {
                runId,
                claimToken: token(),
                children: plan("a"),
            });
            expect(stranger).toMatchObject({ saved: false, reason: "lost_claim" });
            const stored = await getRun(ctx.deps, ctx.companyId, runId);
            expect(stored?.status).toBe("running");
            expect(stored?.children).toEqual([]);
        });

        it("keeps child ids unique within a run", async () => {
            const { runId } = await queuedRun();
            const owner = token();
            await claimRun(ctx.deps, { runId, claimToken: owner });
            await expect(
                saveChildPlan(ctx.deps, {
                    runId,
                    claimToken: owner,
                    children: plan("same", "same"),
                })
            ).rejects.toThrow();
            // The failed insert rolled back with the status change.
            const stored = await getRun(ctx.deps, ctx.companyId, runId);
            expect(stored?.status).toBe("running");
            expect(stored?.children).toEqual([]);
        });
    });

    describe("child tasks", () => {
        async function delegated(keys: string[], overrides: Parameters<typeof queuedRun>[0] = {}) {
            const { jobId, runId } = await queuedRun(overrides);
            const owner = token();
            await claimRun(ctx.deps, { runId, claimToken: owner });
            const saved = await saveChildPlan(ctx.deps, {
                runId,
                claimToken: owner,
                children: plan(...keys),
            });
            if (!saved.saved) throw new Error("plan not saved");
            return { jobId, runId, owner, children: saved.children };
        }

        it("runs a child once and records its own outcome", async () => {
            const { children } = await delegated(["a"]);
            const taskId = children[0]!.id;
            const worker = token();
            const claim = await claimChildTask(ctx.deps, { taskId, claimToken: worker });
            expect(claim.claimed).toBe(true);
            if (claim.claimed) {
                expect(claim.task.status).toBe("running");
                expect(claim.task.attempts).toBe(1);
            }
            // A second delivery of the same child.
            expect(await claimChildTask(ctx.deps, { taskId, claimToken: token() })).toMatchObject({
                claimed: false,
                reason: "already_claimed",
            });

            ctx.clock.advance(3000);
            const recorded = await recordChildOutcome(ctx.deps, {
                taskId,
                claimToken: worker,
                outcome: {
                    status: "succeeded",
                    result: { summary: "done" },
                    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, modelCalls: 1 },
                    modelId: "test-model",
                },
            });
            expect(recorded).toMatchObject({ recorded: true, late: false });
            if (recorded.recorded) {
                expect(recorded.task).toMatchObject({
                    status: "succeeded",
                    late: false,
                    result: { summary: "done" },
                    modelId: "test-model",
                });
            }
            // Recording twice changes nothing.
            expect(
                await recordChildOutcome(ctx.deps, {
                    taskId,
                    claimToken: worker,
                    outcome: { status: "failed", errorMessage: "should be ignored" },
                })
            ).toMatchObject({ recorded: false, reason: "finished" });
            // Nor can someone without the claim write an outcome.
            expect(
                await recordChildOutcome(ctx.deps, {
                    taskId,
                    claimToken: token(),
                    outcome: { status: "failed" },
                })
            ).toMatchObject({ recorded: false, reason: "lost_claim" });
        });

        it("records a timeout when the parent stops waiting, and still takes the child's late outcome", async () => {
            const { runId, owner, children } = await delegated(["fast", "slow", "never"], {
                allowPartialResults: true,
            });
            const [fast, slow, never] = children;
            const fastWorker = token();
            const slowWorker = token();
            await claimChildTask(ctx.deps, { taskId: fast!.id, claimToken: fastWorker });
            await claimChildTask(ctx.deps, { taskId: slow!.id, claimToken: slowWorker });
            await recordChildOutcome(ctx.deps, {
                taskId: fast!.id,
                claimToken: fastWorker,
                outcome: { status: "succeeded", result: "fast result" },
            });

            // The parent's wait ends: `slow` is still running, `never` never started.
            ctx.clock.advance(120_000);
            const stoppedAt = ctx.clock.now();
            const settled = await settleChildren(ctx.deps, { runId, claimToken: owner });
            expect(settled.settled).toBe(true);
            if (!settled.settled) return;
            expect(settled.children.map(child => [child.childKey, child.status])).toEqual([
                ["fast", "succeeded"],
                ["slow", "timed_out"],
                ["never", "timed_out"],
            ]);
            expect(iso(settled.children[1]!.timedOutAt)).toBe(iso(stoppedAt));

            // The parent finishes with what it has, naming what is missing.
            const missing = missingChildren(settled.children);
            expect(missing.map(item => [item.childKey, item.status])).toEqual([
                ["slow", "timed_out"],
                ["never", "timed_out"],
            ]);
            await finishRun(ctx.deps, {
                runId,
                claimToken: owner,
                outcome: { status: "partial", result: { summary: "fast only" }, missing },
            });
            const parent = await getRun(ctx.deps, ctx.companyId, runId);
            expect(parent?.status).toBe("partial");
            expect(parent?.missing?.map(item => item.childKey)).toEqual(["slow", "never"]);

            // The slow child finishes after the parent: its own history is updated.
            ctx.clock.advance(60_000);
            const late = await recordChildOutcome(ctx.deps, {
                taskId: slow!.id,
                claimToken: slowWorker,
                outcome: { status: "succeeded", result: "slow result" },
            });
            expect(late).toMatchObject({ recorded: true, late: true });
            const after = await getRun(ctx.deps, ctx.companyId, runId);
            const slowRow = after!.children.find(child => child.childKey === "slow")!;
            expect(slowRow).toMatchObject({
                status: "succeeded",
                late: true,
                result: "slow result",
            });
            // It keeps the record of when the parent gave up on it.
            expect(iso(slowRow.timedOutAt)).toBe(iso(stoppedAt));
            expect(slowRow.finishedAt!.getTime()).toBeGreaterThan(parent!.finishedAt!.getTime());
            // The parent's own record is not rewritten by the late child.
            expect(after?.status).toBe("partial");
            expect(after?.missing?.map(item => item.childKey)).toEqual(["slow", "never"]);

            // A child the parent gave up on before it started is not started at all.
            expect(
                await claimChildTask(ctx.deps, { taskId: never!.id, claimToken: token() })
            ).toMatchObject({ claimed: false, reason: "abandoned" });
        });

        it("a child's own timeout is final; only a child the parent gave up on may report late", async () => {
            const { runId, owner, children } = await delegated(["own", "abandoned"], {
                allowPartialResults: true,
            });
            const ownWorker = token();
            const abandonedWorker = token();
            await claimChildTask(ctx.deps, { taskId: children[0]!.id, claimToken: ownWorker });
            await claimChildTask(ctx.deps, {
                taskId: children[1]!.id,
                claimToken: abandonedWorker,
            });

            // "own" runs out of its own time and says so.
            const own = await recordChildOutcome(ctx.deps, {
                taskId: children[0]!.id,
                claimToken: ownWorker,
                outcome: { status: "timed_out", errorCode: "timeout", errorMessage: "out of time" },
            });
            expect(own).toMatchObject({ recorded: true, late: false });
            // That verdict cannot be replaced by a later one.
            expect(
                await recordChildOutcome(ctx.deps, {
                    taskId: children[0]!.id,
                    claimToken: ownWorker,
                    outcome: { status: "succeeded", result: "too late to matter" },
                })
            ).toMatchObject({ recorded: false, reason: "finished" });
            expect(
                await claimChildTask(ctx.deps, { taskId: children[0]!.id, claimToken: ownWorker })
            ).toMatchObject({ claimed: false, reason: "finished" });

            // "abandoned" is still working when the parent stops waiting…
            await settleChildren(ctx.deps, { runId, claimToken: owner });
            const mid = await getRun(ctx.deps, ctx.companyId, runId);
            expect(
                mid!.children.map(child => [child.childKey, child.status, child.finishedAt])
            ).toEqual([
                ["own", "timed_out", expect.any(Date)],
                ["abandoned", "timed_out", null],
            ]);
            // …so it, and only it, may still record what it did.
            expect(
                await recordChildOutcome(ctx.deps, {
                    taskId: children[1]!.id,
                    claimToken: abandonedWorker,
                    outcome: { status: "succeeded", result: "done late" },
                })
            ).toMatchObject({ recorded: true, late: true });
        });

        it("records a child failure", async () => {
            const { runId, owner, children } = await delegated(["ok", "bad"]);
            const okWorker = token();
            const badWorker = token();
            await claimChildTask(ctx.deps, { taskId: children[0]!.id, claimToken: okWorker });
            await claimChildTask(ctx.deps, { taskId: children[1]!.id, claimToken: badWorker });
            await recordChildOutcome(ctx.deps, {
                taskId: children[0]!.id,
                claimToken: okWorker,
                outcome: { status: "succeeded", result: 1 },
            });
            await recordChildOutcome(ctx.deps, {
                taskId: children[1]!.id,
                claimToken: badWorker,
                outcome: {
                    status: "failed",
                    errorCode: "boom",
                    errorMessage: "the source was unreachable",
                },
            });
            const settled = await settleChildren(ctx.deps, { runId, claimToken: owner });
            if (!settled.settled) throw new Error("not settled");
            expect(missingChildren(settled.children)).toEqual([
                {
                    childKey: "bad",
                    title: "Task bad",
                    status: "failed",
                    reason: "the source was unreachable",
                },
            ]);
        });

        it("does not start a child whose run has already ended", async () => {
            const { runId, children } = await delegated(["a"]);
            await cancelRun(ctx.deps, { companyId: ctx.companyId, runId });
            const claim = await claimChildTask(ctx.deps, {
                taskId: children[0]!.id,
                claimToken: token(),
            });
            expect(claim.claimed).toBe(false);
            expect((await getRun(ctx.deps, ctx.companyId, runId))!.children[0]!.status).toBe(
                "cancelled"
            );
        });

        it("settling is fenced on the parent's claim", async () => {
            const { runId, children } = await delegated(["a"]);
            expect(await settleChildren(ctx.deps, { runId, claimToken: token() })).toMatchObject({
                settled: false,
                reason: "lost_claim",
            });
            expect((await getRun(ctx.deps, ctx.companyId, runId))!.children[0]!.status).toBe(
                children[0]!.status
            );
        });
    });

    describe("ending a run", () => {
        it("saves the final status and result once; later writers change nothing", async () => {
            const { runId } = await queuedRun();
            const owner = token();
            await claimRun(ctx.deps, { runId, claimToken: owner });
            ctx.clock.advance(42_000);

            // Someone without the claim cannot end it.
            expect(
                await finishRun(ctx.deps, {
                    runId,
                    claimToken: token(),
                    outcome: { status: "failed", errorCode: "x" },
                })
            ).toMatchObject({ finished: false, reason: "lost_claim" });

            const done = await finishRun(ctx.deps, {
                runId,
                claimToken: owner,
                outcome: {
                    status: "succeeded",
                    result: { summary: "the result" },
                    usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, modelCalls: 1 },
                },
            });
            expect(done.finished).toBe(true);
            const stored = await getRun(ctx.deps, ctx.companyId, runId);
            expect(stored).toMatchObject({
                status: "succeeded",
                result: { summary: "the result" },
                usage: { totalTokens: 3 },
                errorCode: null,
            });
            expect(iso(stored!.finishedAt)).toBe(iso(ctx.clock.now()));

            // A replayed finish, or a late failure handler, finds it terminal.
            expect(
                await finishRun(ctx.deps, {
                    runId,
                    claimToken: owner,
                    outcome: { status: "failed", errorCode: "late" },
                })
            ).toMatchObject({ finished: false, reason: "already_terminal" });
            expect((await getRun(ctx.deps, ctx.companyId, runId))!.status).toBe("succeeded");
        });

        it("a manual run does not complete a one-time job whose slot has not fired", async () => {
            ctx.clock.set("2026-10-01T00:00:00.000Z");
            const job = await createJob(ctx.deps, {
                companyId: ctx.companyId,
                subapp: "scheduler",
                workflow: "smoke",
                name: "Later",
                schedule: { kind: "once", at: new Date("2026-12-01T00:00:00.000Z") },
            });
            const manual = await createManualRun(ctx.deps, {
                companyId: ctx.companyId,
                jobId: job.id,
            });
            expect(manual.created).toBe(true);
            expect(manual.run.trigger).toBe("manual");
            const owner = token();
            await claimRun(ctx.deps, { runId: manual.run.id, claimToken: owner });
            await finishRun(ctx.deps, {
                runId: manual.run.id,
                claimToken: owner,
                outcome: { status: "succeeded", result: 1 },
            });
            const after = (await getJob(ctx.deps, ctx.companyId, job.id))!;
            expect(after.status).toBe("active");
            expect(iso(after.nextRunAt)).toBe("2026-12-01T00:00:00.000Z");
        });

        it("cancelling ends the run, its children and its undelivered dispatch together", async () => {
            const { runId } = await queuedRun();
            const owner = token();
            await claimRun(ctx.deps, { runId, claimToken: owner });
            await saveChildPlan(ctx.deps, { runId, claimToken: owner, children: plan("a", "b") });

            const result = await cancelRun(ctx.deps, {
                companyId: ctx.companyId,
                runId,
                reason: "no longer needed",
            });
            expect(result.cancelled).toBe(true);
            expect(result.run).toMatchObject({
                status: "cancelled",
                errorCode: "cancelled",
                errorMessage: "no longer needed",
            });
            const stored = await getRun(ctx.deps, ctx.companyId, runId);
            expect(stored!.children.map(child => child.status)).toEqual(["cancelled", "cancelled"]);

            // The worker's remaining steps find the run ended and write nothing.
            expect(
                await finishRun(ctx.deps, {
                    runId,
                    claimToken: owner,
                    outcome: { status: "succeeded", result: "too late" },
                })
            ).toMatchObject({ finished: false, reason: "already_terminal" });
            expect(await settleChildren(ctx.deps, { runId, claimToken: owner })).toMatchObject({
                settled: false,
                reason: "terminal",
            });
            // Cancelling again is a no-op.
            expect((await cancelRun(ctx.deps, { companyId: ctx.companyId, runId })).cancelled).toBe(
                false
            );
        });

        it("cancelling a queued run drops its pending dispatch", async () => {
            const { runId } = await queuedRun();
            expect((await dispatchesOfRun(ctx, runId))[0]!.status).toBe("pending");
            await cancelRun(ctx.deps, { companyId: ctx.companyId, runId });
            expect((await dispatchesOfRun(ctx, runId))[0]!.status).toBe("abandoned");
        });
    });

    describe("workspaces", () => {
        it("cannot see, cancel or run another workspace's runs and jobs", async () => {
            const { jobId, runId } = await queuedRun();
            const otherCompany = await createCompany(ctx.handle, "runs-other");
            try {
                expect(await getRun(ctx.deps, otherCompany, runId)).toBeNull();
                expect(await listRuns(ctx.deps, { companyId: otherCompany })).toEqual([]);
                await expect(
                    cancelRun(ctx.deps, { companyId: otherCompany, runId })
                ).rejects.toBeInstanceOf(SchedulerNotFoundError);
                await expect(
                    createManualRun(ctx.deps, { companyId: otherCompany, jobId })
                ).rejects.toBeInstanceOf(SchedulerNotFoundError);
                // The owner still sees it, untouched.
                expect((await getRun(ctx.deps, ctx.companyId, runId))!.status).toBe("queued");
            } finally {
                await ctx.handle.client`
                    DELETE FROM pdr_ai_v2_company WHERE id = ${otherCompany.toString()}
                `;
            }
        });

        it("lists a workspace's runs newest first, filtered by job and status", async () => {
            const first = await queuedRun();
            const second = await queuedRun();
            const all = await listRuns(ctx.deps, { companyId: ctx.companyId, limit: 200 });
            const ids = all.map(run => run.id);
            expect(ids.indexOf(second.runId)).toBeLessThan(ids.indexOf(first.runId));
            expect(
                (await listRuns(ctx.deps, { companyId: ctx.companyId, jobId: first.jobId })).map(
                    run => run.id
                )
            ).toEqual([first.runId]);
            const queued = await listRuns(ctx.deps, {
                companyId: ctx.companyId,
                status: "queued",
                limit: 200,
            });
            expect(queued.every(run => run.status === "queued")).toBe(true);
            expect(
                (
                    await listRuns(ctx.deps, {
                        companyId: ctx.companyId,
                        beforeId: second.runId,
                        limit: 1,
                    })
                )[0]!.id
            ).toBeLessThan(second.runId);
        });
    });
});
