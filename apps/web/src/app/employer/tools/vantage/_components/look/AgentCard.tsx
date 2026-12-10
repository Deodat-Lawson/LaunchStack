"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import type { VantageAgentStatus } from "~/server/vantage/v2/heartbeat-repository";

import { useVantageFormat } from "../../_lib/format";
import type { V2Task } from "../../v2-api";
import { Notice, Who } from "./parts";

export type AgentRow = "now" | "lastActive" | "queue" | "recent";

const OUTCOMES = new Set<V2Task["status"]>([
    "completed",
    "failed",
    "cancelled",
    "blocked",
    "submitted",
    "waiting_input",
]);

/**
 * One agent, as a card: who it is, what it is doing now, when it last
 * reported, what waits in its queue and how its last task ended, then Wake
 * the agent. Its status is read every five seconds; when that read fails the
 * card says so instead of showing stale rows.
 *
 * `extra` adds rows the screen knows and the agent does not ("On approval:
 * 3 tasks, high first"); `control` sits in the header (Context's switch).
 */
export function AgentCard({
    personaId,
    name,
    description,
    canEdit,
    rows = ["now", "lastActive", "queue", "recent"],
    extra = [],
    control,
    wake = true,
}: {
    personaId: string;
    name: string;
    description?: string;
    canEdit: boolean;
    rows?: AgentRow[];
    extra?: { label: string; value: ReactNode }[];
    control?: ReactNode;
    wake?: boolean;
}) {
    const t = useTranslations("vantage.look.agent");
    const fmt = useVantageFormat();
    const [status, setStatus] = useState<VantageAgentStatus | null>(null);
    const [readFailed, setReadFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [wakeFailed, setWakeFailed] = useState(false);
    const url = `/api/vantage/planning/agents/${encodeURIComponent(personaId)}/heartbeat`;

    useEffect(() => {
        let active = true;
        async function refresh() {
            try {
                const response = await fetch(url, { cache: "no-store" });
                if (!response.ok) throw new Error(String(response.status));
                const next = (await response.json()) as VantageAgentStatus;
                if (active) {
                    setStatus(next);
                    setReadFailed(false);
                }
            } catch {
                if (active) {
                    setStatus(null);
                    setReadFailed(true);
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

    async function wakeUp() {
        setBusy(true);
        setWakeFailed(false);
        try {
            const response = await fetch(url, { method: "POST" });
            if (!response.ok) throw new Error(String(response.status));
        } catch {
            setWakeFailed(true);
        } finally {
            setBusy(false);
        }
    }

    const values: Record<AgentRow, ReactNode> = {
        now: status ? nowText(status) : null,
        lastActive: status ? (
            status.lastHeartbeat ? (
                <span className="font-mono tabular-nums">{fmt.dateTime(status.lastHeartbeat)}</span>
            ) : (
                t("never")
            )
        ) : null,
        queue: status ? queueText(status) : null,
        recent: status ? recentText(status) : null,
    };

    function nowText(s: VantageAgentStatus): ReactNode {
        const running = s.currentTasks?.length
            ? s.currentTasks
            : s.currentTask
              ? [s.currentTask]
              : [];
        if (running.length === 0) return t("idle");
        if (running.length === 1) return running[0]!.title;
        return t("nowMany", { count: running.length, titles: fmt.list(running.map(r => r.title)) });
    }
    function queueText(s: VantageAgentStatus): ReactNode {
        if (s.queue.length === 0) return t("empty");
        if (s.queue.length === 1) return t("queueOne", { title: s.queue[0]!.title });
        return t("queueMany", { count: s.queue.length });
    }
    function recentText(s: VantageAgentStatus): ReactNode {
        const last = s.recentOutcomes[0];
        if (!last) return null;
        const outcome = OUTCOMES.has(last.status as V2Task["status"])
            ? t(`outcome.${last.status as "completed"}`)
            : last.status;
        return t("recentLine", { title: last.title, outcome });
    }

    const shown = rows.filter(row => values[row] !== null);

    return (
        <section aria-label={name} className="border-line bg-panel rounded-xl border px-4 py-3.5">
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
            {readFailed ? (
                <Notice tone="warn" compact className="mt-3">
                    {t("unavailable")}
                </Notice>
            ) : shown.length || extra.length ? (
                <dl className="mt-3 grid grid-cols-[96px_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 text-[13px] leading-[19px]">
                    {shown.map(row => (
                        <Row key={row} label={t(`rows.${row}`)} value={values[row]} />
                    ))}
                    {extra.map(row => (
                        <Row key={row.label} label={row.label} value={row.value} />
                    ))}
                </dl>
            ) : null}
            {wakeFailed ? (
                <p role="alert" className="text-danger-ink mt-2 text-[13px] leading-[19px]">
                    {t("wakeFailed")}
                </p>
            ) : null}
            {wake ? (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="@max-sm:h-10 mt-3"
                    disabled={!canEdit || busy}
                    onClick={() => void wakeUp()}
                >
                    {t("wake")}
                </Button>
            ) : null}
        </section>
    );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
    return (
        <>
            <dt className="text-ink-3">{label}</dt>
            <dd className="text-ink min-w-0 break-words">{value}</dd>
        </>
    );
}
