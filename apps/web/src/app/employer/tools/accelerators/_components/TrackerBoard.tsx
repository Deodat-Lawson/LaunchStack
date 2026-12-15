"use client";

import { MoreHorizontal } from "lucide-react";
import Image from "next/image";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type DragEvent, type ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { useErrorText } from "~/lib/tools/errorText";
import { cn } from "~/lib/utils";

import type { ProgramView, TrackerOpportunity, TrackerStatus } from "../api";
import { useTracker } from "../_lib/tracker";
import { daysBetween, isToApply } from "../_lib/vision-filters";
import { StagePill, TaskProgress, statusDot } from "./Stage";

export const BOARD_COLUMNS = [
    "shortlisted",
    "preparing",
    "applied",
    "interviewing",
    "decided",
] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];
export const OUTCOMES = [
    "accepted",
    "rejected",
    "withdrawn",
] as const satisfies readonly TrackerStatus[];
const ALL_STATUSES: TrackerStatus[] = [
    "shortlisted",
    "preparing",
    "applied",
    "interviewing",
    ...OUTCOMES,
];
const DRAG_TYPE = "application/x-launchstack-opportunity";

export function columnOf(status: TrackerStatus): BoardColumn {
    return (OUTCOMES as readonly TrackerStatus[]).includes(status)
        ? "decided"
        : (status as BoardColumn);
}

/**
 * The applications as columns by stage. Dragging a card to another column moves
 * it there (Decided asks which outcome); every card also has a Move menu, so the
 * same change works from the keyboard and on a touch screen. Changes save to the
 * server first, as every tracker edit does.
 */
export function TrackerBoard({
    opportunities,
    programs,
    deadlineOf,
    today,
    canEdit,
    onOpen,
}: {
    opportunities: readonly TrackerOpportunity[];
    programs: ReadonlyMap<string, ProgramView>;
    deadlineOf: (item: TrackerOpportunity) => string | null;
    today: string;
    canEdit: boolean;
    onOpen: (id: string) => void;
}) {
    const t = useTranslations("accelerators.tracker");
    const errorText = useErrorText();
    const { update } = useTracker();
    const [dragging, setDragging] = useState<string | null>(null);
    const [over, setOver] = useState<string | null>(null);
    const [saving, setSaving] = useState<string | null>(null);

    const move = async (item: TrackerOpportunity, status: TrackerStatus) => {
        if (item.status === status) return;
        setSaving(item.id);
        try {
            await update(item.id, { status });
            // The card re-mounts in its new column; keep keyboard focus on it.
            requestAnimationFrame(() =>
                document
                    .querySelector<HTMLElement>(`[data-card-menu="${CSS.escape(item.id)}"]`)
                    ?.focus()
            );
            toast.success(
                t("board.moved", {
                    name: programs.get(item.programId)?.program.name ?? item.programId,
                    status: t(`statuses.${status}`),
                })
            );
        } catch (failure) {
            toast.error(errorText(failure, t("saveFailed")));
        } finally {
            setSaving(null);
        }
    };
    const dropTarget = (key: string, status: TrackerStatus) => ({
        onDragOver: (event: DragEvent) => {
            if (!dragging || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setOver(key);
        },
        onDragLeave: (event: DragEvent) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
        },
        onDrop: (event: DragEvent) => {
            event.preventDefault();
            event.stopPropagation();
            const id = event.dataTransfer.getData(DRAG_TYPE);
            const item = opportunities.find(entry => entry.id === id);
            setOver(null);
            setDragging(null);
            if (item) void move(item, status);
        },
    });

    return (
        <div
            role="list"
            aria-label={t("board.label")}
            className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2"
        >
            {BOARD_COLUMNS.map(column => {
                const cards = opportunities.filter(item => columnOf(item.status) === column);
                const decided = column === "decided";
                const draggedFrom = dragging
                    ? columnOf(
                          opportunities.find(item => item.id === dragging)?.status ?? "shortlisted"
                      )
                    : null;
                return (
                    <section
                        key={column}
                        role="listitem"
                        aria-label={`${t(`stages.${column}`)}, ${cards.length}`}
                        {...(!decided ? dropTarget(column, column as TrackerStatus) : {})}
                        className={cn(
                            "bg-panel-2 border-line flex min-w-44 flex-1 basis-0 flex-col gap-2 rounded-xl border p-2 transition-colors",
                            over === column && "border-brand bg-brand-soft"
                        )}
                    >
                        <h3 className="text-ink flex items-center gap-2 px-1.5 pt-1 text-xs font-semibold">
                            {!decided && (
                                <span
                                    aria-hidden
                                    className={cn(
                                        "size-2 rounded-full",
                                        statusDot(column as TrackerStatus)
                                    )}
                                />
                            )}
                            {t(`stages.${column}`)}
                            <span className="text-ink-3 font-normal tabular-nums">
                                {cards.length}
                            </span>
                        </h3>
                        {decided && dragging && draggedFrom !== null && (
                            <div className="grid gap-1.5">
                                {OUTCOMES.map(outcome => (
                                    <div
                                        key={outcome}
                                        {...dropTarget(outcome, outcome)}
                                        className={cn(
                                            "border-line text-ink-2 flex items-center gap-2 rounded-lg border border-dashed px-2.5 py-2 text-xs transition-colors",
                                            over === outcome &&
                                                "border-brand bg-brand-soft text-ink"
                                        )}
                                    >
                                        <span
                                            aria-hidden
                                            className={cn(
                                                "size-2 rounded-full",
                                                statusDot(outcome)
                                            )}
                                        />
                                        {t("board.dropAs", { status: t(`statuses.${outcome}`) })}
                                    </div>
                                ))}
                            </div>
                        )}
                        <ul className="flex flex-col gap-2">
                            {cards.map(item => (
                                <BoardCard
                                    key={item.id}
                                    item={item}
                                    view={programs.get(item.programId)}
                                    deadline={deadlineOf(item)}
                                    today={today}
                                    canEdit={canEdit}
                                    saving={saving === item.id}
                                    dragging={dragging === item.id}
                                    onOpen={() => onOpen(item.id)}
                                    onMove={status => void move(item, status)}
                                    onDragStart={event => {
                                        event.dataTransfer.setData(DRAG_TYPE, item.id);
                                        event.dataTransfer.effectAllowed = "move";
                                        setDragging(item.id);
                                    }}
                                    onDragEnd={() => {
                                        setDragging(null);
                                        setOver(null);
                                    }}
                                />
                            ))}
                        </ul>
                        {cards.length === 0 && !(decided && dragging) && (
                            <p className="border-line text-ink-3 rounded-lg border border-dashed px-2 py-4 text-center text-xs">
                                {canEdit ? t("board.empty") : t("noMatch")}
                            </p>
                        )}
                    </section>
                );
            })}
        </div>
    );
}

function BoardCard({
    item,
    view,
    deadline,
    today,
    canEdit,
    saving,
    dragging,
    onOpen,
    onMove,
    onDragStart,
    onDragEnd,
}: {
    item: TrackerOpportunity;
    view: ProgramView | undefined;
    deadline: string | null;
    today: string;
    canEdit: boolean;
    saving: boolean;
    dragging: boolean;
    onOpen: () => void;
    onMove: (status: TrackerStatus) => void;
    onDragStart: (event: DragEvent) => void;
    onDragEnd: () => void;
}) {
    const t = useTranslations("accelerators.tracker");
    const name = view?.program.name ?? item.programId;
    const cycle = view?.program.cycles.find(entry => entry.id === item.cycleId)?.label;
    return (
        <li
            draggable={canEdit && !saving}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            aria-busy={saving || undefined}
            className={cn(
                "border-line bg-panel group/card relative rounded-lg border shadow-sm transition",
                canEdit && "cursor-grab active:cursor-grabbing",
                dragging && "opacity-40",
                saving && "opacity-60"
            )}
        >
            <button
                type="button"
                onClick={onOpen}
                className="focus-visible:ring-brand/50 flex w-full flex-col gap-2 rounded-lg p-2.5 text-left outline-none focus-visible:ring-2"
            >
                {/* Logo on its own row beside the ⋯ menu, so the name gets the card's full width. */}
                <span className="flex h-6 items-center">
                    {view ? (
                        <Image
                            src={view.program.logo.path}
                            alt=""
                            width={24}
                            height={24}
                            className="size-6 shrink-0 rounded bg-[var(--paper-panel)] object-contain p-0.5"
                        />
                    ) : (
                        <span className="size-6 rounded bg-[var(--paper-panel)]" />
                    )}
                </span>
                <span className="-mt-1 min-w-0">
                    <span className="text-ink line-clamp-2 block text-sm font-medium leading-snug">
                        {name}
                    </span>
                    {cycle && <span className="text-ink-3 block truncate text-xs">{cycle}</span>}
                </span>
                {columnOf(item.status) === "decided" && (
                    <span className="self-start">
                        <StagePill status={item.status} size="xs" />
                    </span>
                )}
                <span
                    className={cn(
                        "line-clamp-2 text-xs",
                        item.nextAction ? "text-ink-2" : "text-ink-3"
                    )}
                >
                    {item.nextAction ?? t("noNextAction")}
                </span>
                {(item.tasks.length > 0 || deadline) && (
                    <span className="flex items-center justify-between gap-2">
                        {item.tasks.length > 0 ? <TaskProgress tasks={item.tasks} /> : <span />}
                        {deadline && (
                            <DueText date={deadline} today={today} urgent={isToApply(item)} />
                        )}
                    </span>
                )}
            </button>
            {canEdit && (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("board.moveLabel", { name })}
                            data-card-menu={item.id}
                            className="text-ink-3 hover:text-ink absolute right-1 top-1 size-7"
                        >
                            <MoreHorizontal className="size-4" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                        <DropdownMenuLabel className="text-ink-3 text-xs font-normal">
                            {t("board.moveTo")}
                        </DropdownMenuLabel>
                        <DropdownMenuRadioGroup
                            value={item.status}
                            onValueChange={value => onMove(value as TrackerStatus)}
                        >
                            {ALL_STATUSES.map(status => (
                                <DropdownMenuRadioItem key={status} value={status}>
                                    <span
                                        aria-hidden
                                        className={cn("size-2 rounded-full", statusDot(status))}
                                    />
                                    {t(`statuses.${status}`)}
                                </DropdownMenuRadioItem>
                            ))}
                        </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </li>
    );
}

/**
 * A due date: late in red and this week in amber while it still matters
 * (`urgent`); otherwise just the date, since a deadline after applying is history.
 */
export function DueText({
    date,
    today,
    urgent = true,
}: {
    date: string;
    today: string;
    urgent?: boolean;
}): ReactNode {
    const t = useTranslations("accelerators");
    const format = useFormatter();
    const days = urgent ? daysBetween(today, date) : Number.POSITIVE_INFINITY;
    return (
        <span
            className={cn(
                "whitespace-nowrap text-xs tabular-nums",
                days < 0
                    ? "text-danger-ink font-medium"
                    : days <= 7
                      ? "text-warn-ink"
                      : "text-ink-3"
            )}
        >
            {days < 0
                ? t("tracker.overdueBy", { days: -days })
                : days <= 7
                  ? t("details.inDays", { days })
                  : format.dateTime(new Date(`${date}T00:00:00Z`), {
                        month: "short",
                        day: "numeric",
                        timeZone: "UTC",
                    })}
        </span>
    );
}
