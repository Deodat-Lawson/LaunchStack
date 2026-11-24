/**
 * The scheduler for this process (ADR-017).
 *
 *     import { getScheduler } from "~/server/scheduler";
 *     await getScheduler().jobs.create({ companyId, subapp, workflow, name, schedule });
 *
 * One instance per process, kept on globalThis like the engine so Next's HMR
 * does not build a second one. The web app uses `jobs` and `runs`; the worker
 * also drives `tick` / `reconcile` and hosts the Inngest functions that step
 * through `executor`.
 */
import { createSlot, type LoggerPort } from "@launchstack/runtime";
import {
    builtinWorkflows,
    createScheduler,
    createWorkflowRegistry,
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

/**
 * The process's scheduler. `options.logger` is honoured by the first call
 * only — the worker passes its JSON logger at boot, before anything else asks.
 */
export function getScheduler(options: { logger?: LoggerPort } = {}): Scheduler {
    let scheduler = slot.get();
    if (!scheduler) {
        scheduler = createScheduler({
            db: getEngine().db,
            registry: createWorkflowRegistry([...builtinWorkflows, ...subappWorkflows]),
            publisher: inngestRunPublisher,
            logger: options.logger ?? defaultLogger(),
            onEvent: recordSchedulerEvent,
        });
        slot.set(scheduler);
    }
    return scheduler;
}

/** Test seam: forget the instance so the next call builds a new one. */
export function resetSchedulerForTests(): void {
    slot.clear();
}

export {
    SCHEDULER_CHILD_TASK_EVENT,
    SCHEDULER_RUN_CANCELLED_EVENT,
    SCHEDULER_RUN_EVENT,
} from "./events";
