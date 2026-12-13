/**
 * Errors the scheduler raises on purpose. They extend the engine taxonomy
 * (@launchstack/runtime), so a host maps them to a response by class: a
 * ValidationError is the caller's mistake (400), the others are a missing row
 * (404) or a request the job's current state does not allow (409).
 */
import { LaunchstackError, ValidationError } from "@launchstack/runtime";

/** A schedule that cannot be parsed, or that would never fire. */
export class InvalidScheduleError extends ValidationError {
    constructor(message: string, options?: { cause?: unknown; field?: string }) {
        super(message, { field: options?.field ?? "schedule", cause: options?.cause });
        this.name = "InvalidScheduleError";
    }
}

/** The job or run does not exist in the caller's workspace. */
export class SchedulerNotFoundError extends LaunchstackError {
    readonly entity: "job" | "run";

    constructor(entity: "job" | "run", id: number) {
        super("SCHEDULER_NOT_FOUND", `No scheduler ${entity} ${id} in this workspace`);
        this.name = "SchedulerNotFoundError";
        this.entity = entity;
    }
}

/** The request is valid but the job or run is not in a state that allows it. */
export class SchedulerStateError extends LaunchstackError {
    constructor(message: string) {
        super("SCHEDULER_INVALID_STATE", message);
        this.name = "SchedulerStateError";
    }
}

/** A job names a subapp workflow that this process has not registered. */
export class WorkflowNotRegisteredError extends LaunchstackError {
    constructor(subapp: string, workflow: string) {
        super(
            "SCHEDULER_WORKFLOW_NOT_REGISTERED",
            `No workflow "${workflow}" is registered for subapp "${subapp}"`
        );
        this.name = "WorkflowNotRegisteredError";
    }
}

/** A workflow or skill definition that is wrong in itself: a developer's mistake, not a transient fault. */
export class WorkflowDefinitionError extends LaunchstackError {
    constructor(message: string) {
        super("SCHEDULER_WORKFLOW_INVALID", message);
        this.name = "WorkflowDefinitionError";
    }
}

/**
 * Thrown by a workflow's own code to end a phase with a reason of its
 * choosing. By default it is final: the run (or the child) fails with `code`
 * and is not retried. Pass `retryable: true` for a fault worth another attempt.
 */
export class WorkflowError extends Error {
    readonly code: string;
    readonly retryable: boolean;

    constructor(
        code: string,
        message: string,
        options: { retryable?: boolean; cause?: unknown } = {}
    ) {
        super(message);
        this.name = "WorkflowError";
        this.code = code.slice(0, 64);
        this.retryable = options.retryable === true;
        if (options.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
    }
}

/**
 * The codes a run or a child ends with when its model is to blame, kept
 * apart so a reader can tell "the provider could not be reached" from "the
 * provider answered, and the answer could not be used".
 */
export const PROVIDER_UNAVAILABLE = "provider_unavailable";
export const OUTPUT_INVALID = "output_invalid";

/**
 * Thrown by a workflow's own code when the model provider could not be
 * reached or kept failing (a timeout, a 5xx, a rate limit). It is worth
 * another attempt by default: the step is tried again while it has attempts
 * left, and the last one ends with `provider_unavailable`. Pass
 * `retryable: false` to end at once.
 */
export class ProviderUnavailableError extends WorkflowError {
    constructor(message: string, options: { retryable?: boolean; cause?: unknown } = {}) {
        super(PROVIDER_UNAVAILABLE, message, {
            retryable: options.retryable ?? true,
            cause: options.cause,
        });
        this.name = "ProviderUnavailableError";
    }
}

/**
 * Thrown by a workflow's own code when the model answered but what it
 * returned cannot be used (malformed, off-schema, refused). Final: asking the
 * same thing again is a new bill for the same answer.
 */
export class OutputInvalidError extends WorkflowError {
    constructor(message: string, options: { cause?: unknown } = {}) {
        super(OUTPUT_INVALID, message, { retryable: false, cause: options.cause });
        this.name = "OutputInvalidError";
    }
}
