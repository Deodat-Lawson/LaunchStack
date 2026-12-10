"use client";
import { AgentCard } from "./look/AgentCard";

/** @deprecated Use `AgentCard` from `./look/AgentCard`; kept until Context moves over. */
export function V2AgentStatus({ personaId, canEdit }: { personaId: string; canEdit: boolean }) {
    return <AgentCard personaId={personaId} name={personaId} canEdit={canEdit} />;
}
