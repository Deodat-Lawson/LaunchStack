/**
 * The contract a subapp registers: what its job is, and what it runs on.
 *
 * A workflow names the three things the worker loads when a run starts —
 * the model, the prompts and the skills — and optionally replaces a phase
 * with code. Left as it is, a run goes through three phases:
 *
 *   plan        the agent either produces the result, or returns a
 *               child-task plan
 *   children    each planned task runs as its own agent, in parallel
 *   synthesize  the agent reads the child outcomes and produces the result
 *
 * Subapps register workflows in code, keyed by subapp id and workflow name;
 * a job row only names the pair. The registry is the single place the worker
 * looks a workflow up, so a job can never run code that was not registered.
 */
import type { LoggerPort } from "@launchstack/runtime";
import type { AgentToolDefinition, ChatRoute } from "@launchstack/llm";
import type { z } from "zod";

import { WorkflowDefinitionError, WorkflowNotRegisteredError } from "./errors";
import type { ChildTaskStatus, RunTrigger } from "./schema";
import type { JsonObject, JsonValue } from "./types";

const IDENTIFIER = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CHILD_KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** The model a workflow runs on: one of the deployment's chat routes, with caps. */
export interface ModelSpec {
    /** Which chat route answers. Default: `default`. */
    route?: ChatRoute;
    temperature?: number;
    /** Model calls one phase may make. Default 10. */
    maxTurns?: number;
    /** Tokens one phase may spend. Default 80,000. */
    tokenBudget?: number;
}

export interface PromptSet {
    /** Who the agent is and what this job is for. Used in every phase. */
    system: string;
    /** Added to the first phase: how to decide between answering and delegating. */
    plan?: string;
    /** Added to every child task. */
    child?: string;
    /** Added to the last phase: how to write the result from the child outcomes. */
    synthesize?: string;
}

/** What a workflow, a skill's tools and a code phase are told about the run. */
export interface WorkflowContext {
    companyId: bigint;
    jobId: number;
    runId: number;
    subapp: string;
    workflow: string;
    /** The job's input, already checked against the workflow's `inputSchema`. */
    input: JsonObject;
    /** The slot this run is for. */
    scheduledInstant: Date;
    trigger: RunTrigger;
    /** Earlier slots this run stands for after a gap. */
    missedSlots: number;
    /** Auth id of the job's creator, when it has one. */
    createdBy: string | null;
    traceId: string;
    now: Date;
    /** Aborts when the phase runs out of time. */
    signal: AbortSignal;
    logger: LoggerPort;
}

/**
 * A skill: instructions the agent is given, and optionally tools it may call.
 * Skills are how a subapp gives its agent a capability without rewriting the
 * prompt — the same "instructions plus tools" unit as a SKILL.md.
 */
export interface SkillDefinition {
    id: string;
    title: string;
    /** One line: when to use it. */
    description: string;
    /** Markdown the agent reads. */
    instructions: string;
    /** Tools this skill brings. A function receives the run, for tools that need the workspace. */
    tools?:
        | readonly AgentToolDefinition[]
        | ((context: WorkflowContext) => readonly AgentToolDefinition[]);
}

/** The model, prompts and skills of a workflow. */
export interface AgentSpec {
    model?: ModelSpec;
    prompts: PromptSet;
    skills?: readonly SkillDefinition[];
}

/** One task of a child-task plan. */
export interface PlannedTask {
    /** Stable id within the run: lowercase letters, digits, "-" or "_". */
    id: string;
    title: string;
    /** Everything the child needs; it sees nothing else of the parent's reasoning. */
    instructions: string;
    input?: JsonObject;
    /** Skill ids the child may use. Default: all of the workflow's skills. */
    skills?: string[];
    /** Longest this child may run, in seconds. Default: the job's child timeout. */
    timeoutSeconds?: number;
}

/** What the first phase returns: the result, or a child-task plan. */
export type PlanDecision =
    | { kind: "result"; result: JsonValue }
    | { kind: "delegate"; tasks: PlannedTask[] };

/** A child task as its own phase sees it. */
export interface ChildTaskView {
    id: string;
    title: string;
    instructions: string;
    input: JsonObject;
    skills: string[] | null;
}

/** A child's outcome as the last phase sees it. */
export interface ChildOutcomeView {
    id: string;
    title: string;
    status: ChildTaskStatus;
    /** Present when the child succeeded. */
    result: JsonValue | null;
    /** Present when it did not. */
    error: string | null;
}

export interface WorkflowDefinition {
    /** The subapp that owns the workflow, e.g. "vantage". */
    subapp: string;
    /** The workflow's name within the subapp, e.g. "weekly-agenda". */
    name: string;
    /** Recorded on every run. Change it when the prompts or behaviour change. */
    version: string;
    description?: string;
    /**
     * The feature the host counts this workflow's model usage under. The
     * scheduler passes it through; the host decides what it means.
     */
    usageFeature?: string;
    /**
     * Code phases that call a model themselves (through the host's ports,
     * not the scheduler's agent) set this. The host refuses a run whose
     * person may not spend (they are at their AI allowance, say) at the
     * first phase only, by refusing to resolve a model; a code `plan` asks
     * for none, so with this set the scheduler asks on its behalf before
     * planning, and a refused person's run ends there instead of spending
     * in its children. Implied when a later phase is an agent.
     */
    spendsModel?: boolean;
    /**
     * How long a run may sit queued before it fails as never started, when
     * that should be shorter than the service's own expiry (which still caps
     * it). For runs someone is waiting on: a click that no worker picks up
     * should end in minutes, not hold its job for a day.
     */
    queuedExpiryMs?: number;
    /**
     * The model, prompts and skills. A function is called at the start of
     * each phase, so they can depend on the workspace or the input. May be
     * left out only when all three phases are code (`plan`, `runChild`,
     * `synthesize`): then no model is involved at all.
     */
    agent?: AgentSpec | ((context: WorkflowContext) => AgentSpec | Promise<AgentSpec>);
    /**
     * Checked before the run starts; a job whose input fails it fails fast.
     * Must describe a JSON object. What it parses to is what the phases see.
     */
    inputSchema?: z.ZodTypeAny;
    /** The shape of the final result (JSON). Default: `{ summary: string }`. */
    resultSchema?: z.ZodTypeAny;
    /** Children one run may delegate to; capped by the service's own limit. */
    maxChildren?: number;
    /** Replace the first phase with code. */
    plan?(context: WorkflowContext): Promise<PlanDecision>;
    /** Replace a child's agent with code. Return the child's result. */
    runChild?(context: WorkflowContext, task: ChildTaskView): Promise<JsonValue>;
    /** Replace the last phase with code. Return the final result. */
    synthesize?(context: WorkflowContext, outcomes: ChildOutcomeView[]): Promise<JsonValue>;
}

function assertIdentifier(value: unknown, what: string): void {
    if (typeof value !== "string" || !IDENTIFIER.test(value)) {
        throw new WorkflowDefinitionError(
            `${what} must be 1-64 characters: lowercase letters, digits, "-" or "_" (got ${JSON.stringify(value)})`
        );
    }
}

export function isValidChildKey(value: unknown): value is string {
    return typeof value === "string" && CHILD_KEY.test(value);
}

/** Checks a definition's static parts and returns it. Throws on a mistake a developer made. */
export function defineWorkflow(definition: WorkflowDefinition): WorkflowDefinition {
    assertIdentifier(definition.subapp, "A workflow's subapp");
    assertIdentifier(definition.name, "A workflow's name");
    if (typeof definition.version !== "string" || definition.version.trim().length === 0) {
        throw new WorkflowDefinitionError(
            `Workflow ${definition.subapp}/${definition.name} needs a version`
        );
    }
    if (definition.version.length > 64) {
        throw new WorkflowDefinitionError(
            `Workflow ${definition.subapp}/${definition.name}: version is too long`
        );
    }
    if (
        definition.queuedExpiryMs !== undefined &&
        !(Number.isFinite(definition.queuedExpiryMs) && definition.queuedExpiryMs >= 60_000)
    ) {
        throw new WorkflowDefinitionError(
            `Workflow ${definition.subapp}/${definition.name}: queuedExpiryMs must be at least a minute`
        );
    }
    if (definition.agent === undefined) {
        if (!definition.plan || !definition.runChild || !definition.synthesize) {
            throw new WorkflowDefinitionError(
                `Workflow ${definition.subapp}/${definition.name} has no agent, so it must define plan, runChild and synthesize`
            );
        }
    } else if (typeof definition.agent !== "function") {
        assertAgentSpec(definition.agent, definition);
    }
    return definition;
}

/** Checks a loaded spec: a prompt to run on, and skills with distinct ids. */
export function assertAgentSpec(
    spec: AgentSpec,
    workflow: Pick<WorkflowDefinition, "subapp" | "name">
): void {
    const where = `Workflow ${workflow.subapp}/${workflow.name}`;
    if (!spec || typeof spec.prompts?.system !== "string" || spec.prompts.system.trim() === "") {
        throw new WorkflowDefinitionError(`${where} needs a system prompt`);
    }
    const seen = new Set<string>();
    for (const skill of spec.skills ?? []) {
        assertIdentifier(skill.id, `${where}: a skill id`);
        if (seen.has(skill.id))
            throw new WorkflowDefinitionError(`${where}: skill "${skill.id}" is listed twice`);
        seen.add(skill.id);
        if (typeof skill.instructions !== "string" || skill.instructions.trim() === "") {
            throw new WorkflowDefinitionError(`${where}: skill "${skill.id}" has no instructions`);
        }
    }
}

export interface WorkflowRegistry {
    /** Add a workflow. Registering the same subapp/name twice replaces it only with `replace`. */
    register(definition: WorkflowDefinition, options?: { replace?: boolean }): void;
    has(subapp: string, workflow: string): boolean;
    get(subapp: string, workflow: string): WorkflowDefinition | undefined;
    /** The workflow, or WorkflowNotRegisteredError. */
    require(subapp: string, workflow: string): WorkflowDefinition;
    list(): WorkflowDefinition[];
}

export function createWorkflowRegistry(
    initial: readonly WorkflowDefinition[] = []
): WorkflowRegistry {
    const workflows = new Map<string, WorkflowDefinition>();
    const keyOf = (subapp: string, workflow: string) => `${subapp}/${workflow}`;
    const registry: WorkflowRegistry = {
        register(definition, options = {}) {
            const checked = defineWorkflow(definition);
            const key = keyOf(checked.subapp, checked.name);
            if (workflows.has(key) && !options.replace) {
                throw new WorkflowDefinitionError(`Workflow ${key} is already registered`);
            }
            workflows.set(key, checked);
        },
        has: (subapp, workflow) => workflows.has(keyOf(subapp, workflow)),
        get: (subapp, workflow) => workflows.get(keyOf(subapp, workflow)),
        require(subapp, workflow) {
            const found = workflows.get(keyOf(subapp, workflow));
            if (!found) throw new WorkflowNotRegisteredError(subapp, workflow);
            return found;
        },
        list: () => [...workflows.values()],
    };
    for (const definition of initial) registry.register(definition);
    return registry;
}
