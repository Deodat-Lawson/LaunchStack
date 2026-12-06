/**
 * What the host wires in: the database, the clock, the logger, the way a run
 * reaches Inngest, and (optionally) somewhere to count what happens.
 */
import type { ClockPort, LoggerPort } from "@launchstack/runtime";
import type { DbClient } from "@launchstack/store/client";

import type { SchedulerConfig } from "./config";
import type { ChildTaskStatus, RunStatus, RunTrigger } from "./schema";

export type { ClockPort, LoggerPort };

/** The Drizzle client, or a transaction opened on it. */
export type SchedulerTx = Parameters<Parameters<DbClient["transaction"]>[0]>[0];
export type SchedulerExecutor = DbClient | SchedulerTx;

/** One row of the dispatch outbox, as the publisher sees it. */
export interface DispatchMessage {
    /** The Inngest event id. The same on every attempt to send this row. */
    eventId: string;
    runId: number;
    companyId: bigint;
    generation: number;
}

/** Hands a run to Inngest. Throwing means "not delivered"; the row is retried. */
export interface RunPublisher {
    publish(message: DispatchMessage): Promise<void>;
    /** Best effort: tell running functions that a run was cancelled. */
    cancel?(run: { runId: number; companyId: bigint }): Promise<void>;
}

/** What the service reports as it works, for the host's metrics. */
export type SchedulerEvent =
    | { type: "tick"; due: number; runsCreated: number; slotsSkipped: number; durationMs: number }
    | { type: "run.created"; subapp: string; trigger: RunTrigger; lagMs: number }
    | { type: "slot.skipped"; subapp: string; missedSlots: number }
    | { type: "job.paused"; subapp: string; reason: string }
    | { type: "dispatch"; result: "sent" | "failed" | "abandoned"; attempts: number }
    | { type: "run.claimed"; subapp: string; queuedMs: number }
    | { type: "run.finished"; subapp: string; status: RunStatus; durationMs: number | null }
    | { type: "child.finished"; subapp: string; status: ChildTaskStatus; late: boolean }
    | {
          type: "reconcile";
          expired: number;
          redispatched: number;
          timedOut: number;
          /** Children closed because they never reported after their parent stopped waiting. */
          childrenClosed: number;
          /** Runs or steps of the pass that failed. What it did do is still counted above. */
          failed: number;
          /** Runs the pass keeps finding held by another session. */
          held: number;
      }
    /** Due jobs a creating pass keeps finding held by another session; sent whenever the number changes. */
    | { type: "jobs.held"; count: number };

export type SchedulerEventSink = (event: SchedulerEvent) => void;

export interface SchedulerDeps {
    db: DbClient;
    clock: ClockPort;
    logger: LoggerPort;
    config: SchedulerConfig;
    /** Never throws into the service: a failing sink is logged and ignored. */
    emit: SchedulerEventSink;
}

export const silentLogger: LoggerPort = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
};

/** Wrap a sink so that a metrics bug can never fail a tick or a run. */
export function safeSink(
    sink: SchedulerEventSink | undefined,
    logger: LoggerPort
): SchedulerEventSink {
    if (!sink) return () => undefined;
    return event => {
        try {
            sink(event);
        } catch (error) {
            logger.warn(
                {
                    event: event.type,
                    error: error instanceof Error ? error.message : String(error),
                },
                "scheduler event sink failed"
            );
        }
    };
}
