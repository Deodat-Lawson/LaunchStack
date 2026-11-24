/**
 * What the worker does with a run, one Inngest step at a time.
 *
 * The parent function calls `claim`, `plan` and — after it has invoked the
 * children — `finish`. The child function calls `claimChild` and
 * `executeChild`. Each of these is safe to run more than once: Inngest
 * re-executes a step whose result it did not record, so every one first reads
 * where the run already is and continues from there instead of starting over.
 *
 *   claim         queued → running, owned by this Inngest run
 *   plan          load model/prompts/skills, run the first phase, then either
 *                 record the result or save the child plan
 *                 (→ waiting_for_children)
 *   executeChild  one child's own agent; records its own outcome
 *   finish        stop waiting, record children that did not deliver, run the
 *                 last phase from the stored outcomes, record the result
 *
 * A phase that is under way looks every few seconds whether its run was
 * called off, and stops if so: cancelling a run ends the work, not only the
 * record of it.
 *
 * How a failure is treated: a fault that will not go away on its own — a
 * missing workflow, input that fails its schema, a phase that hit its turn,
 * token or time ceiling, a model the workspace cannot use — ends the run (or
 * the child) with a named error at once. Anything else is thrown, so Inngest
 * retries the step; if it gives up, `failRun` / `failChild` records that.
 */
import {
    AgentAbortedError,
    AgentBudgetExceededError,
    AgentStepLimitError,
    ChatConfigurationError,
    ChatRequestError,
} from "@launchstack/llm";

import {
    jsonWithin,
    llmModelPorts,
    loadAgent,
    runChildPhase,
    runPlanPhase,
    runSynthesisPhase,
    type ModelPortFactory,
} from "./agent";
import { WorkflowDefinitionError, WorkflowError } from "./errors";
import type { SchedulerDeps } from "./ports";
import {
    claimChildTask,
    claimRun,
    finishRun,
    isTerminalRunStatus,
    loadChildTaskRow,
    loadRunRow,
    missingChildren,
    owesOutcome,
    recordChildOutcome,
    recordRunDefinition,
    saveChildPlan,
    settleChildren,
    type PlannedChild,
    type RunOutcome,
} from "./runs";
import type { ChildTaskStatus, RunStatus, SchedulerChildTaskRow, SchedulerRunRow } from "./schema";
import { addUsage, EMPTY_USAGE, type JsonObject, type JsonValue, type TokenUsage } from "./types";
import {
    isValidChildKey,
    type ChildOutcomeView,
    type PlanDecision,
    type PlannedTask,
    type WorkflowContext,
    type WorkflowDefinition,
    type WorkflowRegistry,
} from "./workflow";

/** Who a run's model calls belong to, for the host's scope and accounting. */
export interface RunScope {
    companyId: bigint;
    subapp: string;
    workflow: string;
    /** The workflow's `usageFeature`, when it names one. */
    usageFeature: string | null;
    /** Auth id of the job's creator. */
    createdBy: string | null;
    traceId: string;
}

export type ClaimStepResult =
    | {
          state: "claimed";
          runId: number;
          /** Serialized bigint: step results are JSON. */
          companyId: string;
          subapp: string;
          workflow: string;
          usageFeature: string | null;
          createdBy: string | null;
          traceId: string;
      }
    | { state: "skipped"; runId: number; reason: string };

export interface DelegatedChild {
    taskId: number;
    childKey: string;
    /** How long the parent waits for this child, from now. */
    waitMs: number;
}

export type PlanStepResult =
    | { state: "finished"; runId: number; status: RunStatus }
    | { state: "delegated"; runId: number; children: DelegatedChild[] }
    | { state: "stopped"; runId: number; reason: string };

export type FinishStepResult =
    | { state: "finished"; runId: number; status: RunStatus }
    | { state: "stopped"; runId: number; reason: string };

export type ChildClaimStepResult =
    | {
          state: "claimed";
          taskId: number;
          runId: number;
          companyId: string;
          childKey: string;
          usageFeature: string | null;
          createdBy: string | null;
      }
    | {
          state: "skipped";
          taskId: number;
          reason: string;
          /** The child's status as it stands, when the row exists. */
          status: ChildTaskStatus | null;
      };

export interface ChildStepResult {
    taskId: number;
    childKey: string | null;
    status: ChildTaskStatus | "skipped";
    late: boolean;
}

export interface RunExecutor {
    claim(args: { runId: number; claimToken: string }): Promise<ClaimStepResult>;
    plan(args: { runId: number; claimToken: string }): Promise<PlanStepResult>;
    finish(args: { runId: number; claimToken: string }): Promise<FinishStepResult>;
    claimChild(args: { taskId: number; claimToken: string }): Promise<ChildClaimStepResult>;
    executeChild(args: { taskId: number; claimToken: string }): Promise<ChildStepResult>;
    /** The parent function gave up (its retries ran out). Fenced on its claim. */
    failRun(args: { runId: number; claimToken: string; error: string }): Promise<void>;
    /** The child function gave up. Fenced on its claim. */
    failChild(args: { taskId: number; claimToken: string; error: string }): Promise<void>;
    /** Whose work a run is. Null when the run does not exist. */
    scopeOfRun(runId: number): Promise<RunScope | null>;
    scopeOfChild(taskId: number): Promise<RunScope | null>;
}

export interface RunExecutorOptions {
    registry: WorkflowRegistry;
    /** How a workflow's model spec becomes a callable model. Default: the deployment's chat models. */
    models?: ModelPortFactory;
}

/**
 * How much longer than a child's own time limit its parent waits for it.
 * Covers the child's start-up and the trip its outcome makes back through
 * Inngest; without it the two timeouts would race.
 */
export const CHILD_WAIT_MARGIN_MS = 5000;

interface TerminalFault {
    status: "failed" | "timed_out";
    errorCode: string;
    errorMessage: string;
}

function messageOf(error: unknown): string {
    return error instanceof Error && error.message ? error.message : String(error);
}

/**
 * The outcome a phase error stands for, or null when it should be retried.
 * Only faults that repeating the phase cannot fix are final.
 */
function terminalFaultOf(error: unknown): TerminalFault | null {
    if (error instanceof AgentAbortedError) {
        return {
            status: "timed_out",
            errorCode: "deadline_exceeded",
            errorMessage: "The phase ran out of time before the agent finished",
        };
    }
    if (error instanceof AgentStepLimitError) {
        return { status: "failed", errorCode: "agent_step_limit", errorMessage: error.message };
    }
    if (error instanceof AgentBudgetExceededError) {
        return { status: "failed", errorCode: "agent_token_budget", errorMessage: error.message };
    }
    if (error instanceof WorkflowDefinitionError) {
        return { status: "failed", errorCode: "invalid_workflow", errorMessage: error.message };
    }
    if (error instanceof WorkflowError && !error.retryable) {
        return { status: "failed", errorCode: error.code, errorMessage: error.message };
    }
    // No usable model: none configured, the route cannot serve the request, the
    // workspace's own endpoint is unusable, or its creator is at their allowance.
    if (error instanceof ChatConfigurationError || error instanceof ChatRequestError) {
        return { status: "failed", errorCode: "model_unavailable", errorMessage: messageOf(error) };
    }
    return null;
}

/**
 * `terminalFaultOf`, plus: a phase whose time ran out timed out, whatever its
 * code threw when the signal fired.
 */
function phaseFault(error: unknown, signal: AbortSignal): TerminalFault | null {
    const fault = terminalFaultOf(error);
    if (fault) return fault;
    if (signal.aborted) {
        return {
            status: "timed_out",
            errorCode: "deadline_exceeded",
            errorMessage: "The phase ran out of time before it finished",
        };
    }
    return null;
}

function scopeOf(run: SchedulerRunRow, workflow: WorkflowDefinition | undefined): RunScope {
    return {
        companyId: run.companyId,
        subapp: run.subapp,
        workflow: run.workflow,
        usageFeature: workflow?.usageFeature ?? null,
        createdBy: run.createdBy,
        traceId: run.traceId,
    };
}

export function createRunExecutor(deps: SchedulerDeps, options: RunExecutorOptions): RunExecutor {
    const models = options.models ?? llmModelPorts;
    const { registry } = options;
    const { limits } = deps.config;

    /**
     * A phase's view of the run, with a signal that aborts when its time is
     * up — or when `calledOff` says the work is no longer wanted. That is
     * looked up every few seconds, so a cancelled run stops spending model
     * calls on its own, whether or not Inngest was told to stop the function.
     */
    function openPhase(
        run: SchedulerRunRow,
        input: JsonObject,
        budgetMs: number,
        calledOff: () => Promise<boolean>
    ): {
        context: WorkflowContext;
        budgetMs: number;
        wasCalledOff: () => boolean;
        close: () => void;
    } {
        const controller = new AbortController();
        const budget = Math.max(1000, budgetMs);
        const timer = setTimeout(() => controller.abort(), budget);
        let stopped = false;
        const watch = setInterval(() => {
            calledOff().then(
                yes => {
                    if (yes && !controller.signal.aborted) {
                        stopped = true;
                        controller.abort();
                    }
                },
                // A look that failed says nothing. The next one may work.
                () => undefined
            );
        }, deps.config.cancelCheckMs);
        const context: WorkflowContext = {
            companyId: run.companyId,
            jobId: run.jobId,
            runId: run.id,
            subapp: run.subapp,
            workflow: run.workflow,
            input,
            scheduledInstant: run.scheduledInstant,
            trigger: run.trigger,
            missedSlots: run.missedSlots,
            createdBy: run.createdBy,
            traceId: run.traceId,
            now: deps.clock.now(),
            signal: controller.signal,
            logger: deps.logger,
        };
        return {
            context,
            budgetMs: budget,
            wasCalledOff: () => stopped,
            close: () => {
                clearTimeout(timer);
                clearInterval(watch);
            },
        };
    }

    /** Has this run ended (cancelled, or timed out by the reconciler) under a phase of its own? */
    const runEnded = (runId: number) => async (): Promise<boolean> => {
        const row = await loadRunRow(deps.db, runId);
        return !row || isTerminalRunStatus(row.status);
    };

    /**
     * Was this child called off? Only a cancelled run does that. A child whose
     * parent merely stopped waiting carries on, to record what it did.
     */
    const childCalledOff = (taskId: number) => async (): Promise<boolean> => {
        const row = await loadChildTaskRow(deps.db, taskId);
        return !row || row.status === "cancelled";
    };

    /** What a parent step reports when its run ended while the step was working. */
    async function endedUnderneath(
        run: SchedulerRunRow,
        phase: "plan" | "finish"
    ): Promise<{ state: "finished"; runId: number; status: RunStatus }> {
        const now = await loadRunRow(deps.db, run.id);
        const status = now?.status ?? "cancelled";
        deps.logger.info(
            { traceId: run.traceId, runId: run.id, phase, status },
            "scheduler stopped a phase: its run had ended"
        );
        return { state: "finished", runId: run.id, status };
    }

    function parseInput(
        workflow: WorkflowDefinition,
        run: SchedulerRunRow
    ): { ok: true; input: JsonObject } | { ok: false; message: string } {
        if (!workflow.inputSchema) return { ok: true, input: run.input };
        const parsed = workflow.inputSchema.safeParse(run.input);
        if (parsed.success) {
            // The schema may have filled in defaults; what it produced must
            // still be a JSON object.
            const data = jsonWithin(parsed.data as unknown, limits.maxInputBytes);
            if (data !== null && typeof data === "object" && !Array.isArray(data)) {
                return { ok: true, input: data };
            }
            return {
                ok: false,
                message: "The workflow's input schema did not produce a JSON object",
            };
        }
        const issues = parsed.error.issues
            .slice(0, 6)
            .map(issue => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
            .join("; ");
        return { ok: false, message: `The job input does not match the workflow: ${issues}` };
    }

    async function endRun(
        run: SchedulerRunRow,
        claimToken: string,
        outcome: RunOutcome
    ): Promise<RunStatus | null> {
        const result = await finishRun(deps, { runId: run.id, claimToken, outcome });
        if (result.finished) return result.run.status;
        return result.run?.status ?? null;
    }

    /** Check a plan and turn it into rows. Throws WorkflowError when the plan cannot be used. */
    function childrenOfPlan(
        tasks: PlannedTask[],
        run: SchedulerRunRow,
        workflow: WorkflowDefinition,
        skillIds: ReadonlySet<string>
    ): PlannedChild[] {
        const maxChildren = Math.min(
            workflow.maxChildren ?? limits.maxChildren,
            limits.maxChildren
        );
        if (tasks.length === 0) {
            throw new WorkflowError("invalid_plan", "The plan delegates but lists no tasks");
        }
        if (tasks.length > maxChildren) {
            throw new WorkflowError(
                "invalid_plan",
                `The plan has ${tasks.length} tasks; at most ${maxChildren} are allowed`
            );
        }
        const seen = new Set<string>();
        return tasks.map(task => {
            if (!isValidChildKey(task.id)) {
                throw new WorkflowError(
                    "invalid_plan",
                    `Task id ${JSON.stringify(task.id)} is not valid: use 1-40 lowercase letters, digits, "-" or "_"`
                );
            }
            if (seen.has(task.id)) {
                throw new WorkflowError("invalid_plan", `Task id "${task.id}" is used twice`);
            }
            seen.add(task.id);
            const title = String(task.title ?? "").trim();
            const instructions = String(task.instructions ?? "").trim();
            if (title === "" || instructions === "") {
                throw new WorkflowError(
                    "invalid_plan",
                    `Task "${task.id}" needs a title and instructions`
                );
            }
            for (const skill of task.skills ?? []) {
                if (!skillIds.has(skill)) {
                    throw new WorkflowError(
                        "invalid_plan",
                        `Task "${task.id}" asks for a skill the workflow does not have: "${skill}"`
                    );
                }
            }
            const input = jsonWithin(task.input ?? {}, limits.maxInputBytes);
            if (input === null || typeof input !== "object" || Array.isArray(input)) {
                throw new WorkflowError(
                    "invalid_plan",
                    `Task "${task.id}" has an input that is not a JSON object within ${limits.maxInputBytes} bytes`
                );
            }
            const requested = Math.trunc(task.timeoutSeconds ?? run.childTimeoutSeconds);
            return {
                childKey: task.id,
                title: title.slice(0, 300),
                instructions: instructions.slice(0, 20_000),
                input,
                skills: task.skills && task.skills.length > 0 ? task.skills : null,
                timeoutSeconds: Math.min(
                    Math.max(5, Number.isFinite(requested) ? requested : run.childTimeoutSeconds),
                    limits.maxChildTimeoutSeconds
                ),
            };
        });
    }

    function delegated(run: SchedulerRunRow, children: SchedulerChildTaskRow[]): PlanStepResult {
        const now = deps.clock.now().getTime();
        const untilDeadline = run.deadlineAt ? run.deadlineAt.getTime() - now : 0;
        return {
            state: "delegated",
            runId: run.id,
            children: children.map(child => ({
                taskId: child.id,
                childKey: child.childKey,
                // The child's own time plus a margin, so a child that runs out
                // of time says so itself before the parent stops waiting; cut
                // short at the parent's deadline. Whole seconds, rounded up:
                // Inngest waits in whole seconds and drops the rest, and a wait
                // under one second would not be a wait at all.
                waitMs: Math.max(
                    1000,
                    Math.ceil(
                        Math.min(
                            child.timeoutSeconds * 1000 + CHILD_WAIT_MARGIN_MS,
                            untilDeadline
                        ) / 1000
                    ) * 1000
                ),
            })),
        };
    }

    const executor: RunExecutor = {
        async claim({ runId, claimToken }) {
            const result = await claimRun(deps, { runId, claimToken });
            if (!result.claimed) return { state: "skipped", runId, reason: result.reason };
            const run = result.run;
            const scope = scopeOf(run, registry.get(run.subapp, run.workflow));
            deps.logger.info(
                {
                    traceId: run.traceId,
                    runId: run.id,
                    jobId: run.jobId,
                    companyId: run.companyId.toString(),
                    subapp: run.subapp,
                    workflow: run.workflow,
                    resumed: result.resumed,
                },
                "scheduler run claimed"
            );
            return {
                state: "claimed",
                runId: run.id,
                companyId: run.companyId.toString(),
                subapp: scope.subapp,
                workflow: scope.workflow,
                usageFeature: scope.usageFeature,
                createdBy: scope.createdBy,
                traceId: scope.traceId,
            };
        },

        async plan({ runId, claimToken }) {
            const run = await loadRunRow(deps.db, runId);
            if (!run) return { state: "stopped", runId, reason: "not_found" };
            if (isTerminalRunStatus(run.status)) {
                return { state: "finished", runId, status: run.status };
            }
            if (run.claimToken !== claimToken) {
                return { state: "stopped", runId, reason: "lost_claim" };
            }
            if (run.status === "waiting_for_children") {
                // The plan was saved by an earlier execution of this step.
                const saved = await saveChildPlan(deps, { runId, claimToken, children: [] });
                if (saved.saved) return delegated(saved.run, saved.children);
                return { state: "stopped", runId, reason: saved.reason };
            }

            const finished = (status: RunStatus | null): PlanStepResult =>
                status === null
                    ? { state: "stopped", runId, reason: "lost_claim" }
                    : { state: "finished", runId, status };

            const workflow = registry.get(run.subapp, run.workflow);
            if (!workflow) {
                return finished(
                    await endRun(run, claimToken, {
                        status: "failed",
                        errorCode: "workflow_not_registered",
                        errorMessage: `This worker has no workflow "${run.workflow}" registered for subapp "${run.subapp}"`,
                    })
                );
            }
            const input = parseInput(workflow, run);
            if (!input.ok) {
                return finished(
                    await endRun(run, claimToken, {
                        status: "failed",
                        errorCode: "invalid_input",
                        errorMessage: input.message,
                    })
                );
            }
            const untilDeadline = (run.deadlineAt?.getTime() ?? 0) - deps.clock.now().getTime();
            if (untilDeadline <= 0) {
                return finished(
                    await endRun(run, claimToken, {
                        status: "timed_out",
                        errorCode: "deadline_exceeded",
                        errorMessage: "The run reached its deadline before it could plan",
                    })
                );
            }

            const phase = openPhase(run, input.input, untilDeadline, runEnded(runId));
            try {
                const agent = await loadAgent(workflow, phase.context);
                await recordRunDefinition(deps, {
                    runId,
                    claimToken,
                    definitionVersion: workflow.version,
                    definitionHash: agent.hash,
                    modelId: null,
                });
                let decision: PlanDecision;
                let usage: TokenUsage = EMPTY_USAGE;
                let modelId: string | null = null;
                if (workflow.plan) {
                    decision = await workflow.plan(phase.context);
                } else {
                    const planned = await runPlanPhase({
                        workflow,
                        agent,
                        context: phase.context,
                        models,
                        budgetMs: phase.budgetMs,
                        maxChildren: Math.min(
                            workflow.maxChildren ?? limits.maxChildren,
                            limits.maxChildren
                        ),
                    });
                    decision = planned.output;
                    usage = planned.usage;
                    modelId = planned.modelId;
                }
                if (modelId) {
                    await recordRunDefinition(deps, {
                        runId,
                        claimToken,
                        definitionVersion: workflow.version,
                        definitionHash: agent.hash,
                        modelId,
                    });
                }

                if (decision.kind === "result") {
                    const result = jsonWithin(decision.result, limits.maxResultBytes);
                    if (result === null) {
                        throw new WorkflowError(
                            "result_too_large",
                            `The result is not JSON within ${limits.maxResultBytes} bytes`
                        );
                    }
                    return finished(
                        await endRun(run, claimToken, { status: "succeeded", result, usage })
                    );
                }

                const children = childrenOfPlan(
                    decision.tasks,
                    run,
                    workflow,
                    new Set(agent.skills.map(skill => skill.id))
                );
                const saved = await saveChildPlan(deps, { runId, claimToken, children, usage });
                if (!saved.saved) return { state: "stopped", runId, reason: saved.reason };
                deps.logger.info(
                    {
                        traceId: run.traceId,
                        runId,
                        children: saved.children.map(child => child.childKey),
                    },
                    "scheduler run delegated to child tasks"
                );
                return delegated(saved.run, saved.children);
            } catch (error) {
                if (phase.wasCalledOff()) return endedUnderneath(run, "plan");
                const fault = phaseFault(error, phase.context.signal);
                if (!fault) throw error;
                return finished(await endRun(run, claimToken, fault));
            } finally {
                phase.close();
            }
        },

        async finish({ runId, claimToken }) {
            const settled = await settleChildren(deps, { runId, claimToken });
            if (!settled.settled) {
                if (settled.reason === "terminal" && settled.run) {
                    return { state: "finished", runId, status: settled.run.status };
                }
                return { state: "stopped", runId, reason: settled.reason };
            }
            const { run, children } = settled;
            const finished = (status: RunStatus | null): FinishStepResult =>
                status === null
                    ? { state: "stopped", runId, reason: "lost_claim" }
                    : { state: "finished", runId, status };

            if (children.length === 0) {
                return finished(
                    await endRun(run, claimToken, {
                        status: "failed",
                        errorCode: "no_plan",
                        errorMessage: "The run reached its last phase without a result or a plan",
                    })
                );
            }
            const missing = missingChildren(children);
            if (missing.length > 0 && !run.allowPartialResults) {
                return finished(
                    await endRun(run, claimToken, {
                        status: "failed",
                        errorCode: "children_failed",
                        errorMessage: `${missing.length} of ${children.length} child tasks did not deliver, and this job does not allow partial results: ${missing
                            .map(item => item.childKey)
                            .join(", ")}`,
                        missing,
                    })
                );
            }
            const workflow = registry.get(run.subapp, run.workflow);
            if (!workflow) {
                return finished(
                    await endRun(run, claimToken, {
                        status: "failed",
                        errorCode: "workflow_not_registered",
                        errorMessage: `This worker has no workflow "${run.workflow}" registered for subapp "${run.subapp}"`,
                        missing,
                    })
                );
            }
            const input = parseInput(workflow, run);
            const outcomes: ChildOutcomeView[] = children.map(child => ({
                id: child.childKey,
                title: child.title,
                status: child.status,
                result: child.status === "succeeded" ? (child.result ?? null) : null,
                error: child.status === "succeeded" ? null : (child.errorMessage ?? child.status),
            }));

            // The last phase runs past the deadline on purpose: the deadline is
            // when the parent stops waiting, and what it has by then is still
            // worth writing up. It gets most of the finish allowance; the
            // reconciler times the run out if it overruns that.
            const phase = openPhase(
                run,
                input.ok ? input.input : run.input,
                Math.max(30_000, deps.config.finishAllowanceMs - 60_000),
                runEnded(runId)
            );
            try {
                let result: JsonValue;
                let usage: TokenUsage = EMPTY_USAGE;
                if (workflow.synthesize) {
                    result = await workflow.synthesize(phase.context, outcomes);
                } else {
                    const agent = await loadAgent(workflow, phase.context);
                    const synthesized = await runSynthesisPhase({
                        workflow,
                        agent,
                        context: phase.context,
                        models,
                        budgetMs: phase.budgetMs,
                        outcomes,
                        missing,
                    });
                    result = synthesized.output;
                    usage = synthesized.usage;
                }
                const stored = jsonWithin(result, limits.maxResultBytes);
                if (stored === null) {
                    throw new WorkflowError(
                        "result_too_large",
                        `The result is not JSON within ${limits.maxResultBytes} bytes`
                    );
                }
                return finished(
                    await endRun(run, claimToken, {
                        status: missing.length > 0 ? "partial" : "succeeded",
                        result: stored,
                        missing,
                        usage: addUsage(run.usage, usage),
                    })
                );
            } catch (error) {
                if (phase.wasCalledOff()) return endedUnderneath(run, "finish");
                const fault = phaseFault(error, phase.context.signal);
                if (!fault) throw error;
                return finished(await endRun(run, claimToken, { ...fault, missing }));
            } finally {
                phase.close();
            }
        },

        async claimChild({ taskId, claimToken }) {
            const result = await claimChildTask(deps, { taskId, claimToken });
            if (!result.claimed) {
                return {
                    state: "skipped",
                    taskId,
                    reason: result.reason,
                    status: result.task?.status ?? null,
                };
            }
            const scope = scopeOf(result.run, registry.get(result.run.subapp, result.run.workflow));
            return {
                state: "claimed",
                taskId,
                runId: result.run.id,
                companyId: result.run.companyId.toString(),
                childKey: result.task.childKey,
                usageFeature: scope.usageFeature,
                createdBy: scope.createdBy,
            };
        },

        async executeChild({ taskId, claimToken }) {
            const task = await loadChildTaskRow(deps.db, taskId);
            if (!task) return { taskId, childKey: null, status: "skipped", late: false };
            const done = (row: SchedulerChildTaskRow): ChildStepResult => ({
                taskId,
                childKey: row.childKey,
                status: row.status,
                late: row.late,
            });
            if (task.claimToken !== claimToken) {
                return { taskId, childKey: task.childKey, status: "skipped", late: false };
            }
            // Already has its own outcome (a replayed step), or was cancelled.
            if (!owesOutcome(task)) return done(task);
            const run = await loadRunRow(deps.db, task.runId);
            if (!run) return { taskId, childKey: task.childKey, status: "skipped", late: false };

            const record = async (outcome: Parameters<typeof recordChildOutcome>[1]["outcome"]) => {
                const recorded = await recordChildOutcome(deps, { taskId, claimToken, outcome });
                return done(recorded.recorded ? recorded.task : (recorded.task ?? task));
            };

            const workflow = registry.get(run.subapp, run.workflow);
            if (!workflow) {
                return record({
                    status: "failed",
                    errorCode: "workflow_not_registered",
                    errorMessage: `This worker has no workflow "${run.workflow}" registered for subapp "${run.subapp}"`,
                });
            }
            const input = parseInput(workflow, run);
            // The child's own time: its timeout, counted from when it started.
            const elapsed = task.startedAt
                ? deps.clock.now().getTime() - task.startedAt.getTime()
                : 0;
            const phase = openPhase(
                run,
                input.ok ? input.input : run.input,
                task.timeoutSeconds * 1000 - elapsed,
                childCalledOff(taskId)
            );
            try {
                const view = {
                    id: task.childKey,
                    title: task.title,
                    instructions: task.instructions,
                    input: task.input,
                    skills: task.skills ?? null,
                };
                let result: JsonValue;
                let usage: TokenUsage = EMPTY_USAGE;
                let modelId: string | null = null;
                if (workflow.runChild) {
                    result = await workflow.runChild(phase.context, view);
                } else {
                    const agent = await loadAgent(workflow, phase.context);
                    const ran = await runChildPhase({
                        workflow,
                        agent,
                        context: phase.context,
                        models,
                        budgetMs: phase.budgetMs,
                        task: view,
                    });
                    result = ran.output;
                    usage = ran.usage;
                    modelId = ran.modelId;
                }
                const stored = jsonWithin(result, limits.maxResultBytes);
                if (stored === null) {
                    throw new WorkflowError(
                        "result_too_large",
                        `The child's result is not JSON within ${limits.maxResultBytes} bytes`
                    );
                }
                return await record({ status: "succeeded", result: stored, usage, modelId });
            } catch (error) {
                if (phase.wasCalledOff()) {
                    const now = await loadChildTaskRow(deps.db, taskId);
                    deps.logger.info(
                        {
                            traceId: run.traceId,
                            runId: run.id,
                            taskId,
                            childKey: task.childKey,
                        },
                        "scheduler stopped a child: its run was cancelled"
                    );
                    return done(now ?? task);
                }
                const fault = terminalFaultOf(error);
                // Whatever the child's code threw when its time ran out, the
                // reason it stopped is that its time ran out.
                if (phase.context.signal.aborted || fault?.status === "timed_out") {
                    return record({
                        status: "timed_out",
                        errorCode: "timeout",
                        errorMessage: `The child did not finish within its ${task.timeoutSeconds} seconds`,
                    });
                }
                if (!fault) throw error;
                return record({
                    status: "failed",
                    errorCode: fault.errorCode,
                    errorMessage: fault.errorMessage,
                });
            } finally {
                phase.close();
            }
        },

        async failRun({ runId, claimToken, error }) {
            const result = await finishRun(deps, {
                runId,
                claimToken,
                outcome: {
                    status: "failed",
                    errorCode: "run_failed",
                    errorMessage: error.slice(0, 4000) || "The run failed",
                },
            });
            if (!result.finished && result.reason !== "already_terminal") {
                deps.logger.warn(
                    { runId, reason: result.reason },
                    "scheduler could not record a failed run"
                );
            }
        },

        async failChild({ taskId, claimToken, error }) {
            await recordChildOutcome(deps, {
                taskId,
                claimToken,
                outcome: {
                    status: "failed",
                    errorCode: "child_failed",
                    errorMessage: error.slice(0, 4000) || "The child task failed",
                },
            });
        },

        async scopeOfRun(runId) {
            const run = await loadRunRow(deps.db, runId);
            return run ? scopeOf(run, registry.get(run.subapp, run.workflow)) : null;
        },

        async scopeOfChild(taskId) {
            const task = await loadChildTaskRow(deps.db, taskId);
            if (!task) return null;
            const run = await loadRunRow(deps.db, task.runId);
            return run ? scopeOf(run, registry.get(run.subapp, run.workflow)) : null;
        },
    };
    return executor;
}
