"use client";

import { useState, type ReactNode } from "react";
import { Bot } from "lucide-react";
import { useTranslations } from "next-intl";

import type { V2Settings } from "../../v2-api";
import { AgentCard } from "../look/AgentCard";
import { InlineAlert, Mono, Notice, SideHeading, Who } from "../look/parts";
import { AgentSwitch } from "./fields";
import type { V2SettingsDraft } from "./useV2Settings";

const MAX_AGENTS = 12;

/**
 * "Agents · N available": every active agent, each with the switch that lets
 * it take tasks in your plans. A switched-on agent shows what it is doing and
 * can be woken; its status is only read once the switch is saved, because the
 * server answers status for chosen agents only.
 */
export function AgentsSection({
    settings,
    saving,
    canEdit,
    save,
}: {
    settings: V2Settings;
    saving: boolean;
    canEdit: boolean;
    save: (next: V2SettingsDraft) => Promise<boolean>;
}) {
    const t = useTranslations("vantage.context");
    const tv = useTranslations("vantage.v2");
    const [draft, setDraft] = useState<string[] | null>(null);
    const [failed, setFailed] = useState(false);
    const personas = settings.personas;
    const chosen = draft ?? settings.personaIds;
    const full = personas.filter(persona => chosen.includes(persona.id)).length >= MAX_AGENTS;

    async function toggle(personaId: string, on: boolean) {
        // Saved in the list's own order; an agent that is no longer active is
        // dropped, since the server only accepts active ones.
        const next = personas
            .map(persona => persona.id)
            .filter(id => (id === personaId ? on : chosen.includes(id)));
        setDraft(next);
        setFailed(false);
        try {
            await save({ goals: settings.goals, personaIds: next });
        } catch {
            setFailed(true);
        } finally {
            setDraft(null);
        }
    }

    return (
        <section aria-labelledby="context-agents">
            <SideHeading
                id="context-agents"
                aside={
                    personas.length
                        ? t.rich("agents.available", {
                              count: personas.length,
                              n: chunks => <Mono>{chunks}</Mono>,
                          })
                        : null
                }
            >
                {t("agents.title")}
            </SideHeading>
            {personas.length ? (
                <div className="space-y-2">
                    {personas.map(persona => {
                        const control = (
                            <AgentSwitch
                                checked={chosen.includes(persona.id)}
                                disabled={
                                    !canEdit ||
                                    saving ||
                                    // Up to twelve agents can take tasks at once.
                                    (full && !chosen.includes(persona.id))
                                }
                                aria-label={t("agents.switch", { name: persona.name })}
                                onCheckedChange={on => void toggle(persona.id, on)}
                            />
                        );
                        return settings.personaIds.includes(persona.id) ? (
                            <AgentCard
                                key={persona.id}
                                personaId={persona.id}
                                name={persona.name}
                                description={persona.role}
                                canEdit={canEdit}
                                control={control}
                            />
                        ) : (
                            <AgentOff
                                key={persona.id}
                                name={persona.name}
                                description={persona.role}
                                control={control}
                            />
                        );
                    })}
                </div>
            ) : (
                <Notice compact icon={<Bot aria-hidden="true" />}>
                    {tv("noAgents")}
                </Notice>
            )}
            {failed ? (
                <div className="mt-2">
                    <InlineAlert>{tv("settingsSaveFailed")}</InlineAlert>
                </div>
            ) : null}
        </section>
    );
}

/** An agent that is switched off: who it is and its switch, nothing to read or wake. */
function AgentOff({
    name,
    description,
    control,
}: {
    name: string;
    description?: string;
    control: ReactNode;
}) {
    const t = useTranslations("vantage.look.agent");
    return (
        <section
            aria-label={name}
            className="border-line-2 rounded-xl border bg-transparent px-4 py-3.5"
        >
            <div className="flex items-center gap-2.5">
                <Who kind="agent" label={t("agentLabel")} />
                <div className="min-w-0 flex-1">
                    <p className="text-ink text-[14px] font-semibold leading-5">{name}</p>
                    {description ? (
                        <p className="text-ink-3 text-[12px] leading-[17px]">{description}</p>
                    ) : null}
                </div>
                {control}
            </div>
        </section>
    );
}
