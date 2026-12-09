import { createTaskExecutionRepository, VANTAGE_TASK_SWEEP_LIMITS } from "./execution-repository";
import { vantageV2Enabled } from "./enabled";

export interface VantageTaskSweepPorts {
    enabled(): boolean;
    due(): Promise<string[]>;
    reserve(taskId: string): Promise<boolean>;
    dispatch(taskIds: readonly string[]): Promise<void>;
}

/** Reserve before sending so a lost wake remains eligible after bounded backoff. */
export async function sweepVantageTasks(ports: VantageTaskSweepPorts) {
    if (!ports.enabled()) return { examined: 0, dispatched: 0 };
    const due = [...new Set(await ports.due())].slice(0, VANTAGE_TASK_SWEEP_LIMITS.batch);
    let dispatched = 0;
    for (const taskId of due) {
        if (!ports.enabled()) break;
        if (!(await ports.reserve(taskId))) continue;
        await ports.dispatch([taskId]);
        dispatched++;
    }
    return { examined: due.length, dispatched };
}

export function defaultVantageTaskSweepPorts(
    dispatch: VantageTaskSweepPorts["dispatch"]
): VantageTaskSweepPorts {
    const repository = createTaskExecutionRepository();
    return {
        enabled: vantageV2Enabled,
        due: () => repository.dueAutomaticDispatches(),
        reserve: taskId => repository.reserveAutomaticDispatch(taskId),
        dispatch,
    };
}
