/**
 * The whole scheduler for this process (ADR-017): the passes, the executor
 * and the operator's reads, as well as what subapps use.
 *
 * Three callers only: the worker (it drives `tick`, `drain`, `reconcile` and
 * `backlog`), the scheduler's Inngest functions (they step through
 * `executor`), and `~/server/scheduler`, which hands subapps the narrow face.
 * Feature code imports `getScheduler` from `~/server/scheduler` instead —
 * `__tests__/server/scheduler-runtime-boundary.test.ts` holds that line.
 *
 * One instance per process, kept on globalThis like the engine so Next's HMR
 * does not build a second one.
 */
import { createSlot, type LoggerPort } from "@launchstack/runtime";
import {
    builtinWorkflows,
    createScheduler,
    createWorkflowRegistry,
    minMisfireGraceForTick,
    type Scheduler,
} from "@launchstack/scheduler";

import { createLogger } from "~/lib/logger";
import { getEngine } from "~/server/engine";
import { recordSchedulerEvent } from "~/server/metrics/scheduler";

import { inngestRunPublisher } from "./publisher";
import { subappWorkflows } from "./workflows";

const slot = createSlot<Scheduler>("scheduler/service");

function defaultLogger(): LoggerPort {
    const log = createLogger("scheduler");
    const write =
        (level: "debug" | "info" | "warn" | "error") =>
        (obj: Record<string, unknown> | string, msg?: string) => {
            if (typeof obj === "string") log[level](obj);
            else log[level](obj, msg ?? "");
        };
    return {
        debug: write("debug"),
        info: write("info"),
        warn: write("warn"),
        error: write("error"),
    };
}

export interface SchedulerRuntimeOptions {
    logger?: LoggerPort;
    /**
     * How often this process looks for due jobs, when it runs the loop. No
     * slot then counts as missed merely because the loop looks less often
     * than a job's grace allows for.
     */
    tickMs?: number;
}

/**
 * The process's scheduler. `options` are honoured by the first call only —
 * the worker passes its JSON logger and its loop settings at boot, before
 * anything else asks.
 */
export function getSchedulerRuntime(options: SchedulerRuntimeOptions = {}): Scheduler {
    let scheduler = slot.get();
    if (!scheduler) {
        scheduler = createScheduler({
            db: getEngine().db,
            registry: createWorkflowRegistry([...builtinWorkflows, ...subappWorkflows]),
            publisher: inngestRunPublisher,
            logger: options.logger ?? defaultLogger(),
            onEvent: recordSchedulerEvent,
            config:
                options.tickMs === undefined
                    ? undefined
                    : { minMisfireGraceMs: minMisfireGraceForTick(options.tickMs) },
        });
        slot.set(scheduler);
    }
    return scheduler;
}

/** Test seam: forget the instance so the next call builds a new one. */
export function resetSchedulerForTests(): void {
    slot.clear();
}
