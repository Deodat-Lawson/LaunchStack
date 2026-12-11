import { createTaskExecutionRepository, VANTAGE_TASK_SWEEP_LIMITS } from "./execution-repository";
import { vantageV2Enabled } from "./enabled";

export interface VantageTaskSweepPorts {
    enabled(): boolean;
    /** Fail tasks whose automatic budget is spent without an outcome; returns their IDs. */
    exhaust(): Promise<string[]>;
    due(): Promise<string[]>;
    reserve(taskId: string): Promise<boolean>;
    dispatch(taskIds: readonly string[]): Promise<void>;
}

export interface VantageTaskSweepResult {
    examined: number;
    dispatched: number;
    /** Reserved but the wake could not be sent; a later sweep retries within the budget. */
    undelivered: number;
    exhausted: number;
}

/** Reserve before sending so a lost wake remains eligible after bounded backoff. */
export async function sweepVantageTasks(
    ports: VantageTaskSweepPorts
): Promise<VantageTaskSweepResult> {
    if (!ports.enabled()) return { examined: 0, dispatched: 0, undelivered: 0, exhausted: 0 };
    const exhausted = (await ports.exhaust()).length;
    const due = [...new Set(await ports.due())].slice(0, VANTAGE_TASK_SWEEP_LIMITS.batch);
    let dispatched = 0;
    let undelivered = 0;
    for (const taskId of due) {
        if (!ports.enabled()) break;
        if (!(await ports.reserve(taskId))) continue;
        try {
            await ports.dispatch([taskId]);
            dispatched++;
        } catch (error) {
            // One failed send must not strand the rest of the batch. The reservation
            // stands, so this task comes due again after its backoff.
            undelivered++;
            console.warn("[vantage] task wake could not be sent", {
                taskId,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    return { examined: due.length, dispatched, undelivered, exhausted };
}

export function defaultVantageTaskSweepPorts(
    dispatch: VantageTaskSweepPorts["dispatch"]
): VantageTaskSweepPorts {
    const repository = createTaskExecutionRepository();
    return {
        enabled: vantageV2Enabled,
        exhaust: () => repository.exhaustAutomaticDispatches(),
        due: () => repository.dueAutomaticDispatches(),
        reserve: taskId => repository.reserveAutomaticDispatch(taskId),
        dispatch,
    };
}
