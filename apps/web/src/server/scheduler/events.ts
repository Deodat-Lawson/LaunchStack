/**
 * The scheduler's Inngest events. The payload types live with the client
 * (~/server/inngest/client); these are the names, in one place.
 */

/** A run to execute. Sent from the dispatch outbox under the row's event id. */
export const SCHEDULER_RUN_EVENT = "scheduler/run.requested" as const;

/** The child function's trigger. Children are started with `step.invoke`, never by sending this. */
export const SCHEDULER_CHILD_TASK_EVENT = "scheduler/child-task.requested" as const;

/** A run was cancelled: stops its functions wherever they are waiting. */
export const SCHEDULER_RUN_CANCELLED_EVENT = "scheduler/run.cancelled" as const;
