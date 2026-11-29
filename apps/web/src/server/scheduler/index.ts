/**
 * The scheduler, as subapps use it (ADR-017).
 *
 *     import { getScheduler } from "~/server/scheduler";
 *     await getScheduler().jobs.create({ companyId, subapp, workflow, name, schedule });
 *
 * `getScheduler()` gives a subapp `jobs` and `runs` and nothing more. Every
 * call on them names the workspace it acts for, and a job or run of another
 * workspace is reported as not found. The passes the worker drives, the
 * executor the Inngest functions step through and the operator's reads across
 * workspaces are not reachable from here: they live in `./runtime`, which
 * only the worker and the scheduler's own functions import.
 */
import { schedulerClient, type Scheduler, type SchedulerClient } from "@launchstack/scheduler";

import { getSchedulerRuntime } from "./runtime";

const faces = new WeakMap<Scheduler, SchedulerClient>();

/** This process's scheduler, for creating jobs and reading runs. */
export function getScheduler(): SchedulerClient {
    const runtime = getSchedulerRuntime();
    let face = faces.get(runtime);
    if (!face) {
        face = schedulerClient(runtime);
        faces.set(runtime, face);
    }
    return face;
}

export {
    SCHEDULER_CHILD_TASK_EVENT,
    SCHEDULER_RUN_CANCELLED_EVENT,
    SCHEDULER_RUN_EVENT,
} from "./events";
