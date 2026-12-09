import type { VantageAgentIdentity } from "./heartbeat-repository";

export type VantageHeartbeatReason = "assignment" | "manual" | "schedule" | "approval_resolution";
export const VANTAGE_HEARTBEAT_TASK_CAP = 3;

type HeartbeatPorts = {
    begin(): Promise<boolean>;
    ready(): Promise<readonly string[]>;
    execute(taskId: string): Promise<{ status: string }>;
};

export async function runVantageHeartbeat(ports: HeartbeatPorts) {
    if (!(await ports.begin())) return { status: "unavailable", processed: 0 } as const;
    let processed = 0;
    for (const id of new Set(await ports.ready())) {
        if (processed >= VANTAGE_HEARTBEAT_TASK_CAP) break;
        const result = await ports.execute(id);
        if (result.status === "disabled") break;
        if (result.status !== "skipped") processed++;
    }
    return { status: "complete", processed } as const;
}

export function vantageHeartbeatKey({ companyId, ownerId, personaId }: VantageAgentIdentity) {
    return JSON.stringify([companyId, ownerId, personaId]);
}
