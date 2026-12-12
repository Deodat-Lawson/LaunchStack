/**
 * How many times a phase's work is tried, and what a run records it spent —
 * on a real Postgres, one Inngest step at a time.
 *
 * The December 2026 durability review found (X5) that a worker outage of a
 * minute or two failed scheduler runs: Inngest counts a try it cannot deliver
 * as an attempt, and the functions had two retries. It also found (X4) that
 * the records misreported: a run read 0 model calls after 21, a child's
 * attempt count stayed at 1 across three attempts, and a provider that could
 * not be reached ended like a bad answer.
 *
 * The host now gives a step many retries, and the executor holds each phase
 * to `phaseAttempts` attempts that reached a worker, counted in Postgres.
 * These tests are the regression cases for both findings.
 *
 * Clock in 2011, a year no other suite uses: the tick scans every due job.
 */
import { reportUsage, runWithChatModelsScope, StructuredOutputError } from "@launchstack/llm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OutputInvalidError, ProviderUnavailableError } from "../src/errors";
import { beginPhaseAttempt } from "../src/runs";
import { createScheduler, type Scheduler } from "../src/service";
import { recordingPublisher, scriptedModel } from "../src/testing";
import type { JsonObject } from "../src/types";
import { createWorkflowRegistry, defineWorkflow, type WorkflowDefinition } from "../src/workflow";

import { TEST_DATABASE_URL, openTestContext, type TestContext } from "./helpers";

/** One model call, as the chat transport reports it to the scope's recorder. */
const call = (inputTokens = 100, outputTokens = 20) =>
    reportUsage({ owner: "deployment", inputTokens, outputTokens });

/** Inside a chat scope that counts, as the host's `withWorkspaceChatModels` is. */
const inScope = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithChatModelsScope({ source: "deployment", usage: { record: () => undefined } }, fn);

/** A transport error from an OpenAI-compatible SDK: the provider answered 503. */
function providerDown(): Error {
    const error = new Error("503 Service Unavailable") as Error & { status: number };
    error.name = "InternalServerError";
    error.status = 503;
    return error;
}

const thrownBy = (step: Promise<unknown>): Promise<unknown> =>
    step.then(
        () => null,
        (error: unknown) => error
    );

describe.skipIf(!TEST_DATABASE_URL)("attempts and usage (integration)", { timeout: 20_000 }, () => {
    let ctx: TestContext;
    let slot = Date.parse("2011-01-01T00:00:00.000Z");
    let tokens = 0;
    const token = () => `attempts-usage-claim-${String(++tokens).padStart(4, "0")}`;

    beforeAll(async () => {
        ctx = await openTestContext("attempts-usage", { now: "2011-01-01T00:00:00.000Z" });
    });
    afterAll(async () => {
        await ctx?.close();
    });

    function scheduler(workflows: WorkflowDefinition[]) {
        return createScheduler({
            db: ctx.handle.db,
            clock: ctx.clock,
            registry: createWorkflowRegistry(workflows),
            publisher: recordingPublisher(),
            models: scriptedModel([]).models,
            onEvent: event => void ctx.events.push(event),
        });
    }

    async function queued(service: Scheduler, workflow: string, input?: JsonObject) {
        slot += 86_400_000;
        ctx.clock.set(new Date(slot));
        const job = await service.jobs.create({
            companyId: ctx.companyId,
            subapp: "attempts",
            workflow,
            name: "Attempts and usage test",
            schedule: { kind: "once", at: new Date(slot) },
            input,
            allowPartialResults: true,
        });
        for (let i = 0; i < 20; i++) {
            const result = await service.tick();
            if (result.due < service.config.tickBatchSize) break;
        }
        const [run] = await service.runs.list({ companyId: ctx.companyId, jobId: job.id });
        return run!.id;
    }

    const run = (service: Scheduler, runId: number) => service.runs.get(ctx.companyId, runId);

    /** A workflow whose phases are code, each told what to do by `script`. */
    function codeWorkflow(
        name: string,
        script: {
            plan?: () => Promise<void> | void;
            child?: (attempt: number) => Promise<void> | void;
            finish?: () => Promise<void> | void;
        }
    ) {
        let childAttempts = 0;
        return defineWorkflow({
            subapp: "attempts",
            name,
            version: "1",
            plan: async () => {
                await script.plan?.();
                return {
                    kind: "delegate",
                    tasks: [{ id: "only", title: "Only", instructions: "Grade the batch." }],
                };
            },
            runChild: async () => {
                childAttempts += 1;
                await script.child?.(childAttempts);
                return { graded: true };
            },
            synthesize: async () => {
                await script.finish?.();
                return { done: true };
            },
        });
    }

    async function delegate(service: Scheduler, runId: number) {
        const parent = token();
        await service.executor.claim({ runId, claimToken: parent });
        const planned = await inScope(() =>
            service.executor.plan({ runId, claimToken: parent, lastAttempt: false })
        );
        if (planned.state !== "delegated") throw new Error(`expected a plan, got ${planned.state}`);
        return { parent, taskId: planned.children[0]!.taskId };
    }

    /** One Inngest attempt of the child function: its claim and its work, in one step. */
    async function childAttempt(service: Scheduler, taskId: number, claimToken: string) {
        const claim = await service.executor.claimChild({ taskId, claimToken });
        if (claim.state !== "claimed") return { claim, outcome: null };
        const outcome = await inScope(() =>
            service.executor.executeChild({ taskId, claimToken, lastAttempt: false })
        );
        return { claim, outcome };
    }

    describe("a child's attempt count", () => {
        it("goes up with each attempt of the child's function, and the third ends a fault nobody classified", async () => {
            const service = scheduler([
                codeWorkflow("flaky-child", {
                    child: () => {
                        call();
                        throw new Error("The grading service hung up");
                    },
                }),
            ]);
            const runId = await queued(service, "flaky-child");
            const { taskId } = await delegate(service, runId);
            const worker = token();

            // Attempts 1 and 2 throw, so Inngest tries the step again.
            for (const expected of [1, 2]) {
                const error = await thrownBy(childAttempt(service, taskId, worker));
                expect(error).toBeInstanceOf(Error);
                const child = (await run(service, runId))!.children[0]!;
                expect(child).toMatchObject({ status: "running", attempts: expected });
                // What the failed attempts spent is kept on the row.
                expect(child.usage?.modelCalls).toBe(expected);
            }

            // The third is the last the phase is given: recorded, not thrown.
            const third = await childAttempt(service, taskId, worker);
            expect(third.outcome).toMatchObject({ status: "failed" });
            const child = (await run(service, runId))!.children[0]!;
            expect(child).toMatchObject({
                status: "failed",
                attempts: 3,
                errorCode: "child_failed",
                usage: { modelCalls: 3, totalTokens: 360 },
            });
            expect(child.errorMessage).toContain("after 3 attempts");
            expect(child.errorMessage).toContain("The grading service hung up");
        });

        it("ends a child whose work was started more often than it is allowed, without starting it again", async () => {
            let calls = 0;
            const service = scheduler([
                codeWorkflow("crashing-child", {
                    child: () => {
                        calls += 1;
                    },
                }),
            ]);
            const runId = await queued(service, "crashing-child");
            const { taskId } = await delegate(service, runId);
            const worker = token();
            // Three attempts that reached a worker and never came back (it
            // was killed mid-step each time): each one was counted.
            for (let i = 0; i < 3; i++)
                await service.executor.claimChild({ taskId, claimToken: worker });

            const fourth = await childAttempt(service, taskId, worker);
            expect(fourth.outcome).toMatchObject({ status: "failed" });
            expect(calls).toBe(0);
            expect((await run(service, runId))!.children[0]).toMatchObject({
                status: "failed",
                attempts: 4,
                errorCode: "attempts_exhausted",
            });
        });
    });

    describe("a failure in the model's output", () => {
        it("is final on the first attempt: it does not multiply the calls", async () => {
            let calls = 0;
            const service = scheduler([
                codeWorkflow("bad-answer", {
                    child: () => {
                        calls += 1;
                        call();
                        throw new StructuredOutputError(
                            "fake-model",
                            "expected object, got string"
                        );
                    },
                }),
            ]);
            const runId = await queued(service, "bad-answer");
            const { taskId } = await delegate(service, runId);

            const first = await childAttempt(service, taskId, token());
            expect(first.outcome).toMatchObject({ status: "failed" });
            expect(calls).toBe(1);
            expect((await run(service, runId))!.children[0]).toMatchObject({
                status: "failed",
                attempts: 1,
                errorCode: "output_invalid",
                usage: { modelCalls: 1 },
            });
        });

        it("is final when a workflow says so with OutputInvalidError", async () => {
            const service = scheduler([
                codeWorkflow("bad-answer-said", {
                    child: () => {
                        throw new OutputInvalidError("No chosen Program could be scored");
                    },
                }),
            ]);
            const runId = await queued(service, "bad-answer-said");
            const { taskId } = await delegate(service, runId);
            await childAttempt(service, taskId, token());
            expect((await run(service, runId))!.children[0]).toMatchObject({
                status: "failed",
                attempts: 1,
                errorCode: "output_invalid",
            });
        });
    });

    describe("a provider that cannot be reached", () => {
        it("is tried again, and its last attempt ends provider_unavailable, apart from a bad answer", async () => {
            const service = scheduler([
                codeWorkflow("provider-down", {
                    child: () => {
                        throw providerDown();
                    },
                }),
            ]);
            const runId = await queued(service, "provider-down");
            const { taskId } = await delegate(service, runId);
            const worker = token();
            await thrownBy(childAttempt(service, taskId, worker));
            await thrownBy(childAttempt(service, taskId, worker));
            await childAttempt(service, taskId, worker);
            const child = (await run(service, runId))!.children[0]!;
            expect(child).toMatchObject({
                status: "failed",
                attempts: 3,
                errorCode: "provider_unavailable",
            });
            expect(child.errorMessage).toContain("could not be reached");
        });

        it("keeps the code a workflow names with ProviderUnavailableError", async () => {
            const service = scheduler([
                codeWorkflow("provider-down-said", {
                    child: () => {
                        throw new ProviderUnavailableError("Every grading call timed out");
                    },
                }),
            ]);
            const runId = await queued(service, "provider-down-said");
            const { taskId } = await delegate(service, runId);
            const worker = token();
            // Retryable: thrown while the phase has attempts left.
            expect(await thrownBy(childAttempt(service, taskId, worker))).toBeInstanceOf(Error);
            await thrownBy(childAttempt(service, taskId, worker));
            await childAttempt(service, taskId, worker);
            expect((await run(service, runId))!.children[0]).toMatchObject({
                status: "failed",
                errorCode: "provider_unavailable",
                errorMessage: "Every grading call timed out",
            });
        });
    });

    describe("a run's first and last phases", () => {
        it("are tried three times at most; the host's own retries are not what bounds them", async () => {
            let planCalls = 0;
            const service = scheduler([
                codeWorkflow("flaky-plan", {
                    plan: () => {
                        planCalls += 1;
                        call();
                        throw new Error("Could not read the catalogue");
                    },
                }),
            ]);
            const runId = await queued(service, "flaky-plan");
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            // Inngest has many retries left (`lastAttempt: false`) on every try.
            const plan = () =>
                inScope(() =>
                    service.executor.plan({ runId, claimToken: parent, lastAttempt: false })
                );
            expect(await thrownBy(plan())).toBeInstanceOf(Error);
            expect(await thrownBy(plan())).toBeInstanceOf(Error);
            expect((await run(service, runId))!).toMatchObject({
                status: "running",
                phaseAttempts: 2,
                usage: { modelCalls: 2 },
            });
            expect(await plan()).toEqual({ state: "finished", runId, status: "failed" });
            expect(planCalls).toBe(3);
            const stored = (await run(service, runId))!;
            expect(stored).toMatchObject({
                status: "failed",
                errorCode: "run_failed",
                usage: { modelCalls: 3 },
            });
            expect(stored.errorMessage).toContain("Could not read the catalogue");
        });

        it("a phase whose work never came back is ended at the attempt after its last, without being started", async () => {
            let planCalls = 0;
            const service = scheduler([
                codeWorkflow("crashing-plan", {
                    plan: () => {
                        planCalls += 1;
                    },
                }),
            ]);
            const runId = await queued(service, "crashing-plan");
            const parent = token();
            await service.executor.claim({ runId, claimToken: parent });
            // Three attempts that reached a worker that was then killed.
            for (let i = 0; i < 3; i++) {
                await beginPhaseAttempt(ctx.deps, { runId, claimToken: parent });
            }
            expect(
                await service.executor.plan({ runId, claimToken: parent, lastAttempt: false })
            ).toEqual({ state: "finished", runId, status: "failed" });
            expect(planCalls).toBe(0);
            expect((await run(service, runId))!).toMatchObject({
                status: "failed",
                errorCode: "attempts_exhausted",
            });
        });

        it("the last phase counts its own attempts, from nothing", async () => {
            let finishCalls = 0;
            const service = scheduler([
                codeWorkflow("flaky-finish", {
                    plan: () => call(),
                    finish: () => {
                        finishCalls += 1;
                        call();
                        if (finishCalls < 3) throw new Error("The summary write timed out");
                    },
                }),
            ]);
            const runId = await queued(service, "flaky-finish");
            const { parent, taskId } = await delegate(service, runId);
            await childAttempt(service, taskId, token());
            // The plan was one attempt; the last phase starts at nothing.
            expect((await run(service, runId))!.phaseAttempts).toBe(0);
            const finish = () =>
                inScope(() =>
                    service.executor.finish({ runId, claimToken: parent, lastAttempt: false })
                );
            await thrownBy(finish());
            await thrownBy(finish());
            expect(await finish()).toEqual({ state: "finished", runId, status: "succeeded" });
            const stored = (await run(service, runId))!;
            expect(stored).toMatchObject({ status: "succeeded", phaseAttempts: 3 });
            // One call to plan, three to finish (two of them failed).
            expect(stored.usage).toEqual({
                inputTokens: 400,
                outputTokens: 80,
                totalTokens: 480,
                modelCalls: 4,
            });
        });
    });

    describe("a run's usage", () => {
        it("reflects every model call its phases and children made, code phases included", async () => {
            const service = scheduler([
                codeWorkflow("counted", {
                    plan: () => call(),
                    child: () => {
                        // A batch of grades: seven calls.
                        for (let i = 0; i < 7; i++) call(200, 50);
                    },
                    finish: () => call(),
                }),
            ]);
            const runId = await queued(service, "counted");
            const { parent, taskId } = await delegate(service, runId);
            await childAttempt(service, taskId, token());
            await inScope(() => service.executor.finish({ runId, claimToken: parent }));

            const stored = (await run(service, runId))!;
            expect(stored.status).toBe("succeeded");
            // The run's own phases.
            expect(stored.usage).toMatchObject({ modelCalls: 2, totalTokens: 240 });
            expect(stored.children[0]!.usage).toMatchObject({ modelCalls: 7, totalTokens: 1750 });
            // And everything, children included.
            expect(stored.totalUsage).toEqual({
                inputTokens: 1600,
                outputTokens: 390,
                totalTokens: 1990,
                modelCalls: 9,
            });
        });
    });

    describe("a function the host gave up on", () => {
        it("says its worker could not be reached, not the transport's words", async () => {
            const service = scheduler([codeWorkflow("unreachable", {})]);
            const runId = await queued(service, "unreachable");
            const { parent, taskId } = await delegate(service, runId);
            const worker = token();
            await service.executor.claimChild({ taskId, claimToken: worker });
            const transport =
                'Unable to reach SDK URL: Post "http://127.0.0.1:3000/api/inngest": dial tcp 127.0.0.1:3000: connect: connection refused';
            await service.executor.failChild({ taskId, claimToken: worker, error: transport });
            await service.executor.failRun({ runId, claimToken: parent, error: transport });

            const stored = (await run(service, runId))!;
            expect(stored).toMatchObject({ status: "failed", errorCode: "worker_unreachable" });
            expect(stored.errorMessage).not.toContain("SDK URL");
            expect(stored.children[0]).toMatchObject({
                status: "failed",
                errorCode: "worker_unreachable",
            });
        });

        it("keeps its own code for any other failure", async () => {
            const service = scheduler([codeWorkflow("gave-up", {})]);
            const runId = await queued(service, "gave-up");
            const { parent } = await delegate(service, runId);
            await service.executor.failRun({
                runId,
                claimToken: parent,
                error: "connect ECONNREFUSED 127.0.0.1:5432",
            });
            expect((await run(service, runId))!).toMatchObject({
                status: "failed",
                errorCode: "run_failed",
            });
        });
    });
});
