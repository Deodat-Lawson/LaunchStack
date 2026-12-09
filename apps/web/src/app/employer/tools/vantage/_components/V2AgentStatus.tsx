"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "~/components/ui/button";
import { useVantageFormat } from "../_lib/format";
import type { VantageAgentStatus } from "~/server/vantage/v2/heartbeat-repository";
import type { V2Task } from "../v2-api";

export function V2AgentStatus({ personaId, canEdit }: { personaId: string; canEdit: boolean }) {
    const t = useTranslations("vantage.v2");
    const fmt = useVantageFormat();
    const [status, setStatus] = useState<VantageAgentStatus | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const url = `/api/vantage/planning/agents/${encodeURIComponent(personaId)}/heartbeat`;
    useEffect(() => {
        let active = true;
        async function refresh() {
            try {
                const response = await fetch(url, { cache: "no-store" });
                if (!response.ok) throw new Error();
                const next = (await response.json()) as VantageAgentStatus;
                if (active) {
                    setStatus(next);
                    setFailed(false);
                }
            } catch {
                if (active) {
                    setStatus(null);
                    setFailed(true);
                }
            }
        }
        void refresh();
        const timer = setInterval(() => void refresh(), 5000);
        return () => {
            active = false;
            clearInterval(timer);
        };
    }, [url]);
    async function invoke() {
        setBusy(true);
        setFailed(false);
        try {
            const response = await fetch(url, { method: "POST" });
            if (!response.ok) throw new Error();
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    }
    return (
        <section className="border-line space-y-2 rounded-md border p-3 text-sm">
            <Button variant="outline" disabled={!canEdit || busy} onClick={() => void invoke()}>
                {t("invokeAgent")}
            </Button>
            {failed ? <p role="alert">{t("agentStatusFailed")}</p> : null}
            {status ? (
                <>
                    <p>
                        {t("agentLastHeartbeat", {
                            date: status.lastHeartbeat
                                ? fmt.dateTime(status.lastHeartbeat)
                                : t("agentNever"),
                        })}
                    </p>
                    {(status.currentTasks?.length ?? 0) > 1 ? (
                        <>
                            <p>{t("agentCurrentTasks")}</p>
                            <ul>
                                {status.currentTasks.map(task => (
                                    <li key={task.id}>{task.title}</li>
                                ))}
                            </ul>
                        </>
                    ) : (
                        <p>
                            {t("agentCurrentTask", {
                                task: status.currentTask?.title ?? t("agentIdle"),
                            })}
                        </p>
                    )}
                    <p>{t("agentQueue", { count: status.queue.length })}</p>
                    <ul>
                        {status.queue.map(task => (
                            <li key={task.id}>{task.title}</li>
                        ))}
                    </ul>
                    {status.recentOutcomes.length ? (
                        <>
                            <p>{t("agentRecentOutcomes")}</p>
                            <ul>
                                {status.recentOutcomes.map(task => (
                                    <li key={task.id}>
                                        {task.title} ·{" "}
                                        {t(`status.${task.status as V2Task["status"]}`)}
                                    </li>
                                ))}
                            </ul>
                        </>
                    ) : null}
                </>
            ) : null}
        </section>
    );
}
