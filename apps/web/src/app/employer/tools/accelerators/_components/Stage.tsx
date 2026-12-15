"use client";

import { useFormatter, useTranslations } from "next-intl";

import { cn } from "~/lib/utils";

import type { TrackerStatus, TrackerTask } from "../api";

/**
 * One colour per status, so a column of statuses reads at a glance: neutral
 * before work starts, the brand while preparing, blue once sent, amber while
 * interviewing, and the outcome in its own colour.
 */
const STATUS_TONE: Record<TrackerStatus, { pill: string; dot: string }> = {
    shortlisted: { pill: "bg-panel-2 text-ink-2 border-line", dot: "bg-ink-4" },
    preparing: { pill: "bg-brand-soft text-brand-ink border-brand/20", dot: "bg-brand" },
    applied: { pill: "bg-info-soft text-info-ink border-info/20", dot: "bg-info" },
    interviewing: { pill: "bg-warn-soft text-warn-ink border-warn/25", dot: "bg-warn" },
    accepted: { pill: "bg-success-soft text-success-ink border-success/25", dot: "bg-success" },
    rejected: { pill: "bg-danger-soft text-danger-ink border-danger/20", dot: "bg-danger" },
    withdrawn: { pill: "bg-panel-2 text-ink-3 border-line", dot: "bg-ink-4" },
};

export function statusDot(status: TrackerStatus): string {
    return STATUS_TONE[status].dot;
}

/** A tracked application's status as a dot and its word, tinted by stage. */
export function StagePill({
    status,
    size = "sm",
    className,
}: {
    status: TrackerStatus;
    size?: "xs" | "sm";
    className?: string;
}) {
    const t = useTranslations("accelerators.tracker.statuses");
    const tone = STATUS_TONE[status];
    return (
        <span
            className={cn(
                "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border font-medium",
                size === "xs" ? "px-1.5 py-px text-xs" : "px-2 py-0.5 text-xs",
                tone.pill,
                className
            )}
        >
            <span aria-hidden className={cn("size-1.5 rounded-full", tone.dot)} />
            {t(status)}
        </span>
    );
}

/** Done tasks over all tasks as a short bar and a count; nothing when there are none. */
export function TaskProgress({
    tasks,
    className,
}: {
    tasks: readonly TrackerTask[];
    className?: string;
}) {
    const t = useTranslations("accelerators.tracker");
    const format = useFormatter();
    if (tasks.length === 0) return <span className="text-ink-3 text-xs">—</span>;
    const done = tasks.filter(task => task.done).length;
    const share = done / tasks.length;
    return (
        <span
            role="img"
            aria-label={t("taskProgress", { done, total: tasks.length })}
            className={cn("inline-flex items-center gap-2", className)}
        >
            <span aria-hidden className="bg-line relative h-1.5 w-10 overflow-hidden rounded-full">
                <span
                    className={cn(
                        "absolute inset-y-0 left-0 rounded-full",
                        share === 1 ? "bg-success" : "bg-brand"
                    )}
                    style={{ width: `${Math.round(share * 100)}%` }}
                />
            </span>
            <span aria-hidden className="text-ink-3 text-xs tabular-nums">
                {format.number(done)}/{format.number(tasks.length)}
            </span>
        </span>
    );
}
