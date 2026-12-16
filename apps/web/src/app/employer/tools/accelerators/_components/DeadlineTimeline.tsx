"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useId } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type { CatalogueProgram } from "../api";
import type { CalendarEntry } from "../_lib/calendar";
import { daysBetween } from "../_lib/vision-filters";
import { CalendarMenu } from "./CalendarMenu";
import { ProgramLogo } from "./ProgramFacts";

/** Thirteen weeks: about three months ahead. */
export const TIMELINE_DAYS = 91;
/** Markers this many days apart or closer would overlap, so they share one marker. */
const GROUP_DAYS = { deadline: 7, task: 5 } as const;

export interface TimelineItem {
    key: string;
    kind: "deadline" | "task";
    date: string;
    title: string;
    programName: string;
    /** A deadline's Program, for its logo; none for a task. */
    program: CatalogueProgram | null;
    opportunityId: string;
}

/** Items sorted by date, grouped where each group starts `gapDays` or more after the last one began. */
export function groupByDate<T extends { date: string }>(
    items: readonly T[],
    gapDays: number
): T[][] {
    const groups: T[][] = [];
    for (const item of [...items].sort((left, right) => left.date.localeCompare(right.date))) {
        const current = groups.at(-1);
        if (current && daysBetween(current[0]!.date, item.date) < gapDays) current.push(item);
        else groups.push([item]);
    }
    return groups;
}

/** The first day of each month after `from` and up to `days` later. */
function monthStarts(from: string, days: number): string[] {
    const start = new Date(`${from}T00:00:00Z`);
    const end = new Date(start.getTime() + days * 86_400_000);
    const months: string[] = [];
    const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    while (cursor <= end) {
        months.push(cursor.toISOString().slice(0, 10));
        cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return months;
}

/**
 * The next three months as one strip: each tracked deadline as the Program's
 * logo and each dated task as a dot, on the day it falls. Anything already late
 * is counted at the start. Every marker opens its application.
 */
export function DeadlineTimeline({
    items,
    today,
    calendar,
    onOpen,
}: {
    items: readonly TimelineItem[];
    today: string;
    calendar: readonly CalendarEntry[];
    onOpen: (opportunityId: string) => void;
}) {
    const t = useTranslations("accelerators.tracker.timeline");
    const format = useFormatter();
    const headingId = useId();
    const late = items.filter(item => item.date < today);
    const ahead = items
        .filter(item => item.date >= today && daysBetween(today, item.date) <= TIMELINE_DAYS)
        .sort(
            (left, right) =>
                left.date.localeCompare(right.date) || left.kind.localeCompare(right.kind)
        );
    if (late.length === 0 && ahead.length === 0) return null;
    const rows = (["deadline", "task"] as const)
        .map(kind => ({
            kind,
            groups: groupByDate(
                ahead.filter(item => item.kind === kind),
                GROUP_DAYS[kind]
            ),
        }))
        .filter(row => row.groups.length > 0);
    const position = (date: string) => `${(daysBetween(today, date) / TIMELINE_DAYS) * 100}%`;
    const shortDate = (date: string) =>
        format.dateTime(new Date(`${date}T00:00:00Z`), {
            month: "short",
            day: "numeric",
            timeZone: "UTC",
        });
    const describe = (item: TimelineItem) =>
        t(item.kind === "deadline" ? "deadline" : "task", {
            title: item.title,
            name: item.programName,
            date: shortDate(item.date),
        });
    return (
        <section aria-labelledby={headingId} className="space-y-2">
            <div className="flex items-center justify-between gap-3">
                <h2 id={headingId} className="text-ink text-sm font-semibold">
                    {t("title")}
                </h2>
                <CalendarMenu
                    entries={calendar}
                    filename="accelerator-applications"
                    label={t("export")}
                />
            </div>
            <div className="border-line bg-panel flex items-stretch gap-3 rounded-xl border p-3">
                {late.length > 0 && (
                    <button
                        type="button"
                        onClick={() => onOpen(late[0]!.opportunityId)}
                        className="border-danger/25 bg-danger-soft text-danger-ink focus-visible:ring-brand/50 flex shrink-0 flex-col items-center justify-center rounded-lg border px-3 text-center outline-none focus-visible:ring-2"
                    >
                        <span className="text-lg font-semibold tabular-nums leading-none">
                            {format.number(late.length)}
                        </span>
                        <span className="text-xs">{t("late")}</span>
                    </button>
                )}
                <div className="relative min-w-0 flex-1">
                    {/* One row of deadlines, one of tasks; markers that would overlap share one. */}
                    <div role="group" aria-label={t("listLabel")} className="mx-3 space-y-1">
                        {rows.map(row => (
                            <ol
                                key={row.kind}
                                className={cn("relative", row.kind === "deadline" ? "h-7" : "h-5")}
                            >
                                {row.groups.map(group => (
                                    <li
                                        key={group[0]!.key}
                                        className="absolute top-1/2 -translate-y-1/2"
                                        // The icon sits centred on its date; a count trails to the right.
                                        style={{
                                            left: `calc(${position(group[0]!.date)} - 0.875rem)`,
                                        }}
                                    >
                                        <TimelineMarker
                                            group={group}
                                            describe={describe}
                                            onOpen={onOpen}
                                        />
                                    </li>
                                ))}
                            </ol>
                        ))}
                    </div>
                    {/* The axis: today, then the start of each month. */}
                    <div className="border-line relative mx-3 mt-1 h-6 border-t" aria-hidden>
                        <span className="text-brand-ink absolute left-0 top-1 text-xs font-medium">
                            {t("today")}
                        </span>
                        <span className="bg-brand absolute -top-1 left-0 size-2 -translate-x-1/2 rounded-full" />
                        {monthStarts(today, TIMELINE_DAYS).map(month => (
                            <span
                                key={month}
                                className="absolute top-0 -translate-x-1/2"
                                style={{ left: position(month) }}
                            >
                                <span className="bg-line absolute -top-1.5 left-1/2 h-1.5 w-px" />
                                <span className="text-ink-3 block pt-1 text-xs">
                                    {format.dateTime(new Date(`${month}T00:00:00Z`), {
                                        month: "short",
                                        timeZone: "UTC",
                                    })}
                                </span>
                            </span>
                        ))}
                    </div>
                </div>
            </div>
            {/* The key names only the kinds drawn above. */}
            <p className={cn("text-ink-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs")}>
                {rows.some(row => row.kind === "deadline") && (
                    <span className="inline-flex items-center gap-1.5">
                        <span aria-hidden className="ring-warn size-2.5 rounded-sm ring-2" />
                        {t("legendDeadline")}
                    </span>
                )}
                {rows.some(row => row.kind === "task") && (
                    <span className="inline-flex items-center gap-1.5">
                        <span aria-hidden className="bg-brand size-2.5 rounded-full" />
                        {t("legendTask")}
                    </span>
                )}
            </p>
        </section>
    );
}

const MARKER_BUTTON =
    "focus-visible:ring-brand/50 flex min-w-7 items-center justify-center rounded-full outline-none focus-visible:ring-2";

/** A deadline is the Program's logo ringed in amber; a task is a brand dot. */
function MarkerIcon({ item, size = "md" }: { item: TimelineItem; size?: "sm" | "md" }) {
    if (item.kind === "task")
        return (
            <span
                aria-hidden
                className="bg-brand ring-panel size-2.5 shrink-0 rounded-full ring-2"
            />
        );
    if (!item.program)
        return <span aria-hidden className="bg-warn size-2.5 shrink-0 rotate-45 rounded-sm" />;
    return (
        <ProgramLogo
            program={item.program}
            size="xs"
            className={cn("ring-warn rounded-md ring-2", size === "sm" && "size-5")}
        />
    );
}

/** One marker: a single date opens its application; several close together open a list. */
function TimelineMarker({
    group,
    describe,
    onOpen,
}: {
    group: readonly TimelineItem[];
    describe: (item: TimelineItem) => string;
    onOpen: (opportunityId: string) => void;
}) {
    const t = useTranslations("accelerators.tracker.timeline");
    const first = group[0]!;
    if (group.length === 1) {
        const label = describe(first);
        return (
            <Tooltip>
                <TooltipTrigger asChild>
                    <button
                        type="button"
                        aria-label={label}
                        onClick={() => onOpen(first.opportunityId)}
                        className={cn(MARKER_BUTTON, "size-7")}
                    >
                        <MarkerIcon item={first} />
                    </button>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
            </Tooltip>
        );
    }
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    aria-label={t("group", { count: group.length })}
                    className={cn(MARKER_BUTTON, "h-7 pr-0.5")}
                >
                    <span className="flex size-7 items-center justify-center">
                        <MarkerIcon item={first} />
                    </span>
                    <span className="bg-ink text-panel rounded-full px-1.5 text-xs font-semibold tabular-nums leading-4">
                        {group.length}
                    </span>
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80 p-1.5">
                <ul className="space-y-0.5">
                    {group.map(item => (
                        <li key={item.key}>
                            <button
                                type="button"
                                onClick={() => onOpen(item.opportunityId)}
                                className="hover:bg-panel-2 focus-visible:bg-panel-2 text-ink-2 flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none"
                            >
                                <span className="flex size-5 shrink-0 items-center justify-center">
                                    <MarkerIcon item={item} size="sm" />
                                </span>
                                <span className="min-w-0 flex-1">{describe(item)}</span>
                            </button>
                        </li>
                    ))}
                </ul>
            </PopoverContent>
        </Popover>
    );
}
