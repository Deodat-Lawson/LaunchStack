/**
 * @launchstack/scheduler — scheduled jobs and agent runs (ADR-017).
 *
 * For a subapp: `defineWorkflow` / `defineSkill` to say what runs, and the
 * `Scheduler` the host hands out to create jobs and read runs.
 * For the host: `createScheduler`, `createWorkflowRegistry`, the ports, and
 * the built-in workflows.
 */
export * from "./types";
export * from "./errors";
// The engine's own error for a caller's mistake, which this service raises
// for bad input; here so that a subapp can catch it by importing one package.
export { ValidationError } from "@launchstack/runtime";
export { createDatabaseClock, type DatabaseClock, type DatabaseClockOptions } from "./clock";
export * from "./schedule";
export {
    DEFAULT_SCHEDULER_CONFIG,
    minMisfireGraceForTick,
    resolveSchedulerConfig,
    type SchedulerConfig,
    type SchedulerConfigOverrides,
    type SchedulerLimits,
} from "./config";
export type { DispatchMessage, RunPublisher, SchedulerEvent, SchedulerEventSink } from "./ports";
export type {
    JobSchedule,
    SchedulerChildTask,
    SchedulerJob,
    SchedulerRun,
    SchedulerRunWithChildren,
    StoredSchedule,
} from "./records";
export type { CreateJobInput, ListJobsInput, UpdateJobInput } from "./jobs";
export type { ListRunsInput } from "./runs";
export type { TickCursor, TickResult } from "./tick";
export type { DrainResult } from "./dispatch";
export type { ReconcileResult } from "./reconcile";
export type { DispatchView } from "./admin";
export {
    JOB_STATUSES,
    MISSED_RUN_POLICIES,
    RUN_STATUSES,
    RUN_TRIGGERS,
    SCHEDULE_KINDS,
    CHILD_TASK_STATUSES,
    type ChildTaskStatus,
    type JobStatus,
    type MissedRunPolicy,
    type RunStatus,
    type RunTrigger,
    type ScheduleKind,
} from "./schema";
export {
    createWorkflowRegistry,
    defineWorkflow,
    type AgentSpec,
    type ChildOutcomeView,
    type ChildTaskView,
    type ModelSpec,
    type PlanDecision,
    type PlannedTask,
    type PromptSet,
    type SkillDefinition,
    type WorkflowContext,
    type WorkflowDefinition,
    type WorkflowRegistry,
} from "./workflow";
export { clockSkill, defineSkill, parseSkillMarkdown } from "./skills";
export { llmModelPorts, type ModelPortFactory, type ResolvedModelPort } from "./agent";
export type {
    ChildClaimStepResult,
    ChildStepResult,
    ClaimStepResult,
    DelegatedChild,
    FinishStepResult,
    PlanStepResult,
    RunExecutor,
    RunScope,
} from "./executor";
export { BUILTIN_SUBAPP, briefWorkflow, builtinWorkflows, smokeWorkflow } from "./builtin";
export {
    createScheduler,
    schedulerClient,
    type Scheduler,
    type SchedulerBacklog,
    type SchedulerClient,
    type SchedulerOptions,
} from "./service";
