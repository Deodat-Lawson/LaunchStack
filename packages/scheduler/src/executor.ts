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
 * the child) with a named error at once. So does an answer the model gave
 * that could not be used (`output_invalid`): asking again is a new bill for
 * the same answer. Anything else is thrown, so Inngest retries the step.
 *
 * Inngest counts a try it could not deliver (the worker was down, a deploy
 * was under way) as an attempt, so the host gives a step many retries, enough
 * to outlast a restart. What bounds the work is the phase's own count of the
 * attempts that reached a worker (`phaseAttempts` in the config, kept in
 * Postgres): the last of those ends a fault nobody classified with a named
 * error — `provider_unavailable` when the model provider could not be
 * reached — and an attempt after it ends the phase without starting work.
 * If the host gives up first, `failRun` / `failChild` records that.
 * Whatever a step throws, from its first read to its last write, is logged
 * once under the run's id and thrown on in words (`stepFault`): the driver's
 * own message for a failed statement is the statement and its parameters.
 */
import {
    AgentAbortedError,
    AgentBudgetExceededError,
    AgentStepLimitError,
    ChatConfigurationError,
    ChatRequestError,
    ChatScopeUnavailableError,
    InvalidStructuredAttemptError,
    StructuredOutputError,
} from "@launchstack/llm";

import {
    llmModelPorts,
    loadAgent,
    newPhaseMeter,
    resolveModel,
    runChildPhase,
    runPlanPhase,
    runSynthesisPhase,
    type ModelPortFactory,
    type PhaseMeter,
} from "./agent";
import {
    OUTPUT_INVALID,
    PROVIDER_UNAVAILABLE,
    WorkflowDefinitionError,
    WorkflowError,
} from "./errors";
import type { SchedulerDeps } from "./ports";
import {
    addChildUsage,
    addRunUsage,
    beginPhaseAttempt,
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
    type GaveUpChild,
    type PlannedChild,
    type RunOutcome,
} from "./runs";
import type { ChildTaskStatus, RunStatus, SchedulerChildTaskRow, SchedulerRunRow } from "./schema";
import {
    describeError,
    jsonWithin,
    misfitText,
    readableFailure,
    stackWithoutMessage,
    storableText,
    withoutStatements,
} from "./text";
import { fullestUsage, newUsageTally, tallied, type UsageTally } from "./tally";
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
    /** How long the parent waits for this child, from now: until the run's deadline. */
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

/**
 * What every working step is told about the attempt it is. `lastAttempt`
 * false means the host will run the step again if it throws; a fault that may
 * well pass (the workspace's own model endpoint could not be reached just
 * now) is then thrown rather than recorded as the outcome. Left out, the
 * attempt is taken to be the last, and such a fault is final at once.
 *
 * The host's count is not the only one. The executor counts, in Postgres,
 * the attempts at a phase that reached a worker, and the last of those it
 * allows (`phaseAttempts`) is final whatever the host says: a fault nobody
 * classified is then recorded rather than thrown.
 */
export interface StepAttempt {
    lastAttempt?: boolean;
}

export interface RunExecutor {
    claim(args: { runId: number; claimToken: string }): Promise<ClaimStepResult>;
    plan(args: { runId: number; claimToken: string } & StepAttempt): Promise<PlanStepResult>;
    /**
     * `gaveUp` names the children whose function ended without an outcome,
     * as far as the caller knows: see `settleChildren`.
     */
    finish(
        args: { runId: number; claimToken: string; gaveUp?: readonly GaveUpChild[] } & StepAttempt
    ): Promise<FinishStepResult>;
    claimChild(args: { taskId: number; claimToken: string }): Promise<ChildClaimStepResult>;
    executeChild(
        args: { taskId: number; claimToken: string } & StepAttempt
    ): Promise<ChildStepResult>;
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

interface TerminalFault {
    status: "failed" | "timed_out";
    errorCode: string;
    errorMessage: string;
}

/** The step an error line names. A child's claim and its work are both "child". */
type StepPhase = "claim" | "plan" | "child" | "finish";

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
    // The model answered, and the answer could not be used even after the
    // repair the structured call already made. Another attempt would be
    // another bill for the same kind of answer.
    if (error instanceof StructuredOutputError || error instanceof InvalidStructuredAttemptError) {
        return { status: "failed", errorCode: OUTPUT_INVALID, errorMessage: error.message };
    }
    // No usable model: none configured, the route cannot serve the request, the
    // workspace's own endpoint is unusable, or its creator is at their allowance.
    if (error instanceof ChatConfigurationError || error instanceof ChatRequestError) {
        return { status: "failed", errorCode: "model_unavailable", errorMessage: messageOf(error) };
    }
    return null;
}

/**
 * Is this "no usable model" one that may well pass? The scope reports a
 * workspace's own endpoint as unusable (status 503) when it could not be
 * checked or reached, which a failed name lookup also causes; a refusal the
 * host means (a person at their allowance) carries a status of its own.
 */
function mayPass(error: unknown): boolean {
    return error instanceof ChatScopeUnavailableError && error.status === 503;
}

/** OpenAI-compatible SDK errors that mean the provider was not reached, or failed. */
const PROVIDER_ERROR_NAMES = new Set([
    "APIConnectionError",
    "APIConnectionTimeoutError",
    "InternalServerError",
    "RateLimitError",
]);

/**
 * Did this fail because the model provider could not be reached or kept
 * failing: a 408, 429 or 5xx it answered with, or a connection the SDK could
 * not make? Looked for along the error's causes. A database error carries
 * none of these, so it is never mistaken for one.
 */
function isProviderFailure(error: unknown): boolean {
    let current: unknown = error;
    for (let depth = 0; depth < 6 && current; depth += 1) {
        if (current instanceof WorkflowError) return current.code === PROVIDER_UNAVAILABLE;
        if (typeof current !== "object") return false;
        const { name, status } = current as { name?: unknown; status?: unknown };
        if (typeof name === "string" && PROVIDER_ERROR_NAMES.has(name)) return true;
        if (
            typeof status === "number" &&
            (status === 408 || status === 429 || (status >= 500 && status < 600)) &&
            !(current instanceof ChatConfigurationError)
        ) {
            return true;
        }
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

/**
 * The outcome of a fault nobody classified, on the last attempt a phase is
 * given: a retryable `WorkflowError` keeps its own code, a provider that
 * could not be reached is `provider_unavailable`, anything else is the
 * phase's own failure code.
 */
function exhaustedFault(error: unknown, fallbackCode: string, attempts: number): TerminalFault {
    const tries = `${attempts} attempt${attempts === 1 ? "" : "s"}`;
    if (error instanceof WorkflowError) {
        return { status: "failed", errorCode: error.code, errorMessage: error.message };
    }
    const words = failureText(describeError(error), "The step failed");
    if (isProviderFailure(error)) {
        return {
            status: "failed",
            errorCode: PROVIDER_UNAVAILABLE,
            errorMessage: `The model provider could not be reached or kept failing after ${tries}: ${words}`,
        };
    }
    return {
        status: "failed",
        errorCode: fallbackCode,
        errorMessage: `Failed after ${tries}: ${words}`,
    };
}

/** The outcome of an attempt that came after the last one the phase is given. */
function attemptsSpent(attempts: number, limit: number): TerminalFault {
    return {
        status: "failed",
        errorCode: "attempts_exhausted",
        errorMessage: `The work was started ${attempts} times and never finished; at most ${limit} attempts are made`,
    };
}

/**
 * Inngest's message for a function whose worker it could not reach (it goes
 * on "…: connection refused" and the like). A database that refused a
 * connection says something else, and keeps its own failure code.
 */
const UNREACHABLE_WORKER = /unable to reach sdk url/i;

/**
 * What a function the host gave up on ends with. One whose worker could not
 * be reached says so in its own words (`worker_unreachable`), not with the
 * transport's message for it.
 */
function gaveUpOutcome(
    error: string,
    code: "run_failed" | "child_failed",
    fallback: string
): { status: "failed"; errorCode: string; errorMessage: string } {
    const text = failureText(error, fallback);
    if (UNREACHABLE_WORKER.test(text)) {
        return {
            status: "failed",
            errorCode: "worker_unreachable",
            errorMessage:
                "The worker could not be reached for longer than the step's retries last, so the work was given up.",
        };
    }
    return { status: "failed", errorCode: code, errorMessage: text };
}

/**
 * `terminalFaultOf`, plus: a phase whose time ran out timed out, whatever its
 * code threw when the signal fired. A fault that may pass is not final while
 * the step has attempts left.
 */
function phaseFault(
    error: unknown,
    phase: { context: { signal: AbortSignal }; budgetMs: number; capped: boolean },
    lastAttempt: boolean
): TerminalFault | null {
    const { signal } = phase.context;
    if (!lastAttempt && !signal.aborted && mayPass(error)) return null;
    const fault = terminalFaultOf(error);
    // Out of time: the agent said so, or the phase's time was up and nothing
    // else explains the error. A fault with a name of its own keeps it, even
    // when it was thrown in the moment the time ran out.
    const outOfTime = fault ? fault.status === "timed_out" : signal.aborted;
    if (outOfTime) {
        // Stopped at the longest one step may work, with the run's own limit
        // still ahead: a different thing to put right than a run that ran
        // out of its time, so it gets a name of its own.
        if (phase.capped) {
            return {
                status: "timed_out",
                errorCode: "phase_time_limit",
                errorMessage: `The phase was stopped after ${lengthOf(phase.budgetMs)}, the longest one phase may work; the run's own time limit had not been reached. Split the work into child tasks.`,
            };
        }
        return (
            fault ?? {
                status: "timed_out",
                errorCode: "deadline_exceeded",
                errorMessage: "The phase ran out of time before it finished",
            }
        );
    }
    return fault;
}

function lengthOf(ms: number): string {
    const [count, unit] =
        ms >= 60_000 ? [Math.round(ms / 60_000), "minute"] : [Math.round(ms / 1000), "second"];
    return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** What a step knows about the run it is for, as far as it has got: for its error line. */
interface StepSubject {
    runId?: number;
    taskId?: number;
    childKey?: string;
    traceId?: string;
}

/** What `failRun` / `failChild` record: the host's words, never a statement and its parameters. */
function failureText(error: string, fallback: string): string {
    // The driver's message for a failed statement is the statement and its
    // parameters: whatever was being written, on a row subapps can read.
    const text = readableFailure(typeof error === "string" ? error : String(error)).trim();
    return text === "" ? fallback : text;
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
        /** The phase was given less than it asked for: the most one step may work. */
        capped: boolean;
        wasCalledOff: () => boolean;
        close: () => void;
    } {
        const controller = new AbortController();
        // Never longer than one step may run, whatever the run was given.
        const budget = Math.max(1000, Math.min(budgetMs, deps.config.phaseMaxMs));
        const capped = budgetMs > deps.config.phaseMaxMs;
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
            capped,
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
     * Is this child's outcome no longer wanted? True once its row has been
     * closed under it: its run was cancelled, it was recorded as given up, or
     * it was closed as silent. Whatever it handed in now would be refused, so
     * it stops spending. A child whose parent merely stopped waiting still
     * owes its outcome and carries on, to record what it did.
     */
    const childCalledOff = (taskId: number) => async (): Promise<boolean> => {
        const row = await loadChildTaskRow(deps.db, taskId);
        return !row || !owesOutcome(row);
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
            if (!data.fits) {
                return {
                    ok: false,
                    message: misfitText(
                        "The job input, as the workflow's schema reads it,",
                        data.why,
                        limits.maxInputBytes
                    ),
                };
            }
            const value = data.value;
            if (value !== null && typeof value === "object" && !Array.isArray(value)) {
                return { ok: true, input: value };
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
        // Not asked to step over held rows, so never "busy".
        return "run" in result ? (result.run?.status ?? null) : null;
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
            const title = storableText(String(task.title ?? "")).trim();
            const instructions = storableText(String(task.instructions ?? "")).trim();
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
            const fitted = jsonWithin(task.input ?? {}, limits.maxInputBytes);
            const input = fitted.fits ? fitted.value : null;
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
        // The parent waits for its children until the run's deadline, and no
        // longer. Not for "the child's own limit": that is counted from when
        // the child starts, and a child may start late, queued behind others
        // of its workspace. Whole seconds, rounded up: Inngest waits in whole
        // seconds and drops the rest, and under one second is no wait at all.
        const waitMs = Math.max(1000, Math.ceil(untilDeadline / 1000) * 1000);
        return {
            state: "delegated",
            runId: run.id,
            children: children.map(child => ({
                taskId: child.id,
                childKey: child.childKey,
                waitMs,
            })),
        };
    }

    /** What a phase spent, as fully as anything counted it. */
    const usedBy = (meter: PhaseMeter, tally: UsageTally, reported?: TokenUsage): TokenUsage =>
        fullestUsage(reported, meter.usage, tally.usage);

    /** What a phase spent added to what the row had; nothing when it made no model call. */
    const spent = (
        meter: PhaseMeter,
        tally: UsageTally,
        before?: TokenUsage | null
    ): TokenUsage | undefined => {
        const used = usedBy(meter, tally);
        return used.modelCalls > 0 ? addUsage(before, used) : undefined;
    };

    /**
     * Keep what an attempt that is about to be thrown spent, on the run's row
     * or the child's, so the attempts after it add to it rather than lose it.
     * Best effort: the same fault may well stop this write too.
     */
    async function keepSpent(
        target: { runId: number; claimToken: string } | { taskId: number; claimToken: string },
        meter: PhaseMeter,
        tally: UsageTally
    ): Promise<void> {
        const usage = usedBy(meter, tally);
        if (usage.modelCalls <= 0) return;
        try {
            if ("taskId" in target) await addChildUsage(deps, { ...target, usage });
            else await addRunUsage(deps, { ...target, usage });
        } catch (error) {
            deps.logger.warn(
                { ...target, error: describeError(error) },
                "scheduler could not keep what a failed attempt spent"
            );
        }
    }

    const maxAttempts = Math.max(1, Math.trunc(deps.config.phaseAttempts));

    /** Errors `stepFault` made: already logged, already in words. */
    const reported = new WeakSet<Error>();

    /**
     * A step failed with something nobody classified: log it under the run's
     * trace id, where the runbook sends an operator, and hand the host an
     * error whose message a person can read. The host runs the step again.
     * The stack is logged without the error's message, which for a failed
     * statement is everything that was being written.
     */
    function stepFault(error: unknown, phase: StepPhase, subject: StepSubject): Error {
        if (error instanceof Error && reported.has(error)) return error;
        const message = describeError(error);
        deps.logger.error(
            { ...subject, phase, error: message, stack: stackWithoutMessage(error) },
            "scheduler phase failed; the step will be tried again if it has attempts left"
        );
        // The cause goes to Inngest with the error, and its logger prints it:
        // never a failed statement, which is whatever was being written.
        const fault = new Error(message, { cause: withoutStatements(error) });
        reported.add(fault);
        return fault;
    }

    /**
     * Run a step so that whatever it throws goes through `stepFault`: also a
     * database that is away at the step's first read, and a write that fails
     * while recording how a phase ended. The step fills in `subject` as it
     * learns whose work this is.
     */
    function step<Args extends { runId?: number; taskId?: number }, Result>(
        phase: StepPhase,
        work: (args: Args, subject: StepSubject) => Promise<Result>
    ): (args: Args) => Promise<Result> {
        return async args => {
            const subject: StepSubject = {};
            if (args.runId !== undefined) subject.runId = args.runId;
            if (args.taskId !== undefined) subject.taskId = args.taskId;
            try {
                return await work(args, subject);
            } catch (error) {
                throw stepFault(error, phase, subject);
            }
        };
    }

    const executor: RunExecutor = {
        claim: step("claim", async ({ runId, claimToken }, subject) => {
            const result = await claimRun(deps, { runId, claimToken });
            if (!result.claimed) return { state: "skipped", runId, reason: result.reason };
            const run = result.run;
            subject.traceId = run.traceId;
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
        }),

        plan: step("plan", async ({ runId, claimToken, lastAttempt = true }, subject) => {
            const run = await loadRunRow(deps.db, runId);
            if (!run) return { state: "stopped", runId, reason: "not_found" };
            subject.traceId = run.traceId;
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
            // A workflow with a short queued expiry: a run claimed after it
            // (a late or repeated delivery) is as stale as one the reconciler
            // ended, and its person has been told so.
            if (
                workflow.queuedExpiryMs !== undefined &&
                run.startedAt &&
                run.startedAt.getTime() - run.createdAt.getTime() >
                    Math.min(workflow.queuedExpiryMs, deps.config.queuedExpiryMs)
            ) {
                return finished(
                    await endRun(run, claimToken, {
                        status: "failed",
                        errorCode: "never_started",
                        errorMessage: "No worker picked this run up before it expired",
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

            const begun = await beginPhaseAttempt(deps, { runId, claimToken });
            if (!begun.begun) {
                if (begun.reason === "terminal" && begun.run) return finished(begun.run.status);
                return { state: "stopped", runId, reason: begun.reason };
            }
            const attempt = begun.attempt;
            if (attempt > maxAttempts) {
                return finished(
                    await endRun(begun.run, claimToken, attemptsSpent(attempt - 1, maxAttempts))
                );
            }
            // The phase's own last attempt: an unclassified fault is recorded, not thrown.
            const exhausted = attempt >= maxAttempts;
            const last = lastAttempt || exhausted;
            // What earlier attempts kept; this one's spend is added to it.
            const before = begun.run.usage;

            const phase = openPhase(run, input.input, untilDeadline, runEnded(runId));
            const meter = newPhaseMeter();
            const tally = newUsageTally();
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
                    // The first phase is where the host refuses a run whose
                    // person may not start one (they are at their AI
                    // allowance, say), and it refuses by refusing the model.
                    // A first phase that is code asks for no model, so ask
                    // here on its behalf whenever a later phase will — an
                    // agent phase, or code that declares it calls a model
                    // itself: the children and the last phase are never
                    // refused, and would otherwise spend on a run that
                    // should not have started.
                    const laterPhaseIsAgent =
                        workflow.agent !== undefined && !(workflow.runChild && workflow.synthesize);
                    if (laterPhaseIsAgent || workflow.spendsModel === true) {
                        resolveModel({ models, agent, budgetMs: phase.budgetMs });
                    }
                    const planCode = workflow.plan.bind(workflow);
                    decision = await tallied(tally, () => planCode(phase.context));
                } else {
                    const planned = await tallied(tally, () =>
                        runPlanPhase({
                            workflow,
                            agent,
                            context: phase.context,
                            models,
                            budgetMs: phase.budgetMs,
                            meter,
                            maxChildren: Math.min(
                                workflow.maxChildren ?? limits.maxChildren,
                                limits.maxChildren
                            ),
                        })
                    );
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
                    if (!result.fits) {
                        throw new WorkflowError(
                            "result_too_large",
                            misfitText("The result", result.why, limits.maxResultBytes)
                        );
                    }
                    return finished(
                        await endRun(run, claimToken, {
                            status: "succeeded",
                            result: result.value,
                            usage: addUsage(before, usedBy(meter, tally, usage)),
                        })
                    );
                }

                const children = childrenOfPlan(
                    decision.tasks,
                    run,
                    workflow,
                    new Set(agent.skills.map(skill => skill.id))
                );
                const saved = await saveChildPlan(deps, {
                    runId,
                    claimToken,
                    children,
                    usage: addUsage(before, usedBy(meter, tally, usage)),
                });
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
                const fault = phaseFault(error, phase, last);
                if (!fault && !exhausted) {
                    await keepSpent({ runId, claimToken }, meter, tally);
                    throw stepFault(error, "plan", subject);
                }
                // Logged as any step fault is; the outcome is recorded below.
                if (!fault) stepFault(error, "plan", subject);
                return finished(
                    await endRun(run, claimToken, {
                        ...(fault ?? exhaustedFault(error, "run_failed", attempt)),
                        usage: spent(meter, tally, before),
                        modelId: meter.modelId,
                    })
                );
            } finally {
                phase.close();
            }
        }),

        finish: step(
            "finish",
            async ({ runId, claimToken, gaveUp, lastAttempt = true }, subject) => {
                const settled = await settleChildren(deps, { runId, claimToken, gaveUp });
                if (!settled.settled) {
                    if (settled.reason === "terminal" && settled.run) {
                        return { state: "finished", runId, status: settled.run.status };
                    }
                    return { state: "stopped", runId, reason: settled.reason };
                }
                const { run, children } = settled;
                subject.traceId = run.traceId;
                const finished = (status: RunStatus | null): FinishStepResult =>
                    status === null
                        ? { state: "stopped", runId, reason: "lost_claim" }
                        : { state: "finished", runId, status };

                if (children.length === 0) {
                    return finished(
                        await endRun(run, claimToken, {
                            status: "failed",
                            errorCode: "no_plan",
                            errorMessage:
                                "The run reached its last phase without a result or a plan",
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
                const begun = await beginPhaseAttempt(deps, { runId, claimToken });
                if (!begun.begun) {
                    if (begun.reason === "terminal" && begun.run) {
                        return finished(begun.run.status);
                    }
                    return { state: "stopped", runId, reason: begun.reason };
                }
                const attempt = begun.attempt;
                if (attempt > maxAttempts) {
                    return finished(
                        await endRun(begun.run, claimToken, {
                            ...attemptsSpent(attempt - 1, maxAttempts),
                            missing,
                        })
                    );
                }
                // The phase's own last attempt: an unclassified fault is recorded, not thrown.
                const exhausted = attempt >= maxAttempts;
                const last = lastAttempt || exhausted;
                // The run's own spend so far, earlier attempts of this phase included.
                const before = begun.run.usage;
                const outcomes: ChildOutcomeView[] = children.map(child => ({
                    id: child.childKey,
                    title: child.title,
                    status: child.status,
                    result: child.status === "succeeded" ? (child.result ?? null) : null,
                    error:
                        child.status === "succeeded" ? null : (child.errorMessage ?? child.status),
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
                const meter = newPhaseMeter();
                const tally = newUsageTally();
                try {
                    let result: JsonValue;
                    let usage: TokenUsage = EMPTY_USAGE;
                    let modelId: string | null = null;
                    if (workflow.synthesize) {
                        const synthesizeCode = workflow.synthesize.bind(workflow);
                        result = await tallied(tally, () =>
                            synthesizeCode(phase.context, outcomes)
                        );
                    } else {
                        const agent = await loadAgent(workflow, phase.context);
                        const synthesized = await tallied(tally, () =>
                            runSynthesisPhase({
                                workflow,
                                agent,
                                context: phase.context,
                                models,
                                budgetMs: phase.budgetMs,
                                meter,
                                outcomes,
                                missing,
                            })
                        );
                        result = synthesized.output;
                        usage = synthesized.usage;
                        modelId = synthesized.modelId;
                    }
                    const stored = jsonWithin(result, limits.maxResultBytes);
                    if (!stored.fits) {
                        throw new WorkflowError(
                            "result_too_large",
                            misfitText("The result", stored.why, limits.maxResultBytes)
                        );
                    }
                    return finished(
                        await endRun(run, claimToken, {
                            status: missing.length > 0 ? "partial" : "succeeded",
                            result: stored.value,
                            missing,
                            usage: addUsage(before, usedBy(meter, tally, usage)),
                            modelId: modelId ?? meter.modelId,
                        })
                    );
                } catch (error) {
                    if (phase.wasCalledOff()) return endedUnderneath(run, "finish");
                    const fault = phaseFault(error, phase, last);
                    if (!fault && !exhausted) {
                        await keepSpent({ runId, claimToken }, meter, tally);
                        throw stepFault(error, "finish", subject);
                    }
                    if (!fault) stepFault(error, "finish", subject);
                    return finished(
                        await endRun(run, claimToken, {
                            ...(fault ?? exhaustedFault(error, "run_failed", attempt)),
                            missing,
                            usage: spent(meter, tally, before),
                            modelId: meter.modelId,
                        })
                    );
                } finally {
                    phase.close();
                }
            }
        ),

        claimChild: step("child", async ({ taskId, claimToken }, subject) => {
            const result = await claimChildTask(deps, { taskId, claimToken });
            if (!result.claimed) {
                return {
                    state: "skipped",
                    taskId,
                    reason: result.reason,
                    status: result.task?.status ?? null,
                };
            }
            subject.runId = result.run.id;
            subject.traceId = result.run.traceId;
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
        }),

        executeChild: step("child", async ({ taskId, claimToken, lastAttempt = true }, subject) => {
            const task = await loadChildTaskRow(deps.db, taskId);
            if (!task) return { taskId, childKey: null, status: "skipped", late: false };
            subject.runId = task.runId;
            subject.childKey = task.childKey;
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
            // `claimChild` counted this attempt before the work starts.
            const attempt = Math.max(1, task.attempts);
            // The phase's own last attempt: an unclassified fault is recorded, not thrown.
            const exhausted = attempt >= maxAttempts;
            const last = lastAttempt || exhausted;
            // What earlier attempts kept; this one's spend is added to it.
            const before = task.usage;
            const run = await loadRunRow(deps.db, task.runId);
            if (!run) return { taskId, childKey: task.childKey, status: "skipped", late: false };
            subject.traceId = run.traceId;

            const record = async (outcome: Parameters<typeof recordChildOutcome>[1]["outcome"]) => {
                const recorded = await recordChildOutcome(deps, {
                    taskId,
                    claimToken,
                    outcome,
                });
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
            if (attempt > maxAttempts) {
                return record({
                    ...attemptsSpent(attempt - 1, maxAttempts),
                    status: "failed",
                });
            }
            const phase = openPhase(
                run,
                input.ok ? input.input : run.input,
                task.timeoutSeconds * 1000 - elapsed,
                childCalledOff(taskId)
            );
            const meter = newPhaseMeter();
            const tally = newUsageTally();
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
                    const childCode = workflow.runChild.bind(workflow);
                    result = await tallied(tally, () => childCode(phase.context, view));
                } else {
                    const agent = await loadAgent(workflow, phase.context);
                    const ran = await tallied(tally, () =>
                        runChildPhase({
                            workflow,
                            agent,
                            context: phase.context,
                            models,
                            budgetMs: phase.budgetMs,
                            meter,
                            task: view,
                        })
                    );
                    result = ran.output;
                    usage = ran.usage;
                    modelId = ran.modelId;
                }
                const stored = jsonWithin(result, limits.maxResultBytes);
                if (!stored.fits) {
                    throw new WorkflowError(
                        "result_too_large",
                        misfitText("The child's result", stored.why, limits.maxResultBytes)
                    );
                }
                return await record({
                    status: "succeeded",
                    result: stored.value,
                    usage: addUsage(before, usedBy(meter, tally, usage)),
                    modelId: modelId ?? meter.modelId,
                });
            } catch (error) {
                if (phase.wasCalledOff()) {
                    const now = await loadChildTaskRow(deps.db, taskId);
                    deps.logger.info(
                        {
                            traceId: run.traceId,
                            runId: run.id,
                            taskId,
                            childKey: task.childKey,
                            status: now?.status ?? null,
                            errorCode: now?.errorCode ?? null,
                        },
                        "scheduler stopped a child: its outcome was no longer wanted"
                    );
                    return done(now ?? task);
                }
                const fault = terminalFaultOf(error);
                // What the child spent before it stopped, for its row.
                const cost = { usage: spent(meter, tally, before), modelId: meter.modelId };
                // Whatever the child's code threw when its time ran out, the
                // reason it stopped is that its time ran out.
                if (phase.context.signal.aborted || fault?.status === "timed_out") {
                    return record({
                        status: "timed_out",
                        errorCode: "timeout",
                        errorMessage: `The child did not finish within its ${task.timeoutSeconds} seconds`,
                        ...cost,
                    });
                }
                if (fault ? !last && mayPass(error) : !exhausted) {
                    await keepSpent({ taskId, claimToken }, meter, tally);
                    throw stepFault(error, "child", subject);
                }
                if (!fault) stepFault(error, "child", subject);
                const final = fault ?? exhaustedFault(error, "child_failed", attempt);
                return record({
                    status: "failed",
                    errorCode: final.errorCode,
                    errorMessage: final.errorMessage,
                    ...cost,
                });
            } finally {
                phase.close();
            }
        }),

        async failRun({ runId, claimToken, error }) {
            const result = await finishRun(deps, {
                runId,
                claimToken,
                outcome: gaveUpOutcome(error, "run_failed", "The run failed"),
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
                outcome: gaveUpOutcome(error, "child_failed", "The child task failed"),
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
