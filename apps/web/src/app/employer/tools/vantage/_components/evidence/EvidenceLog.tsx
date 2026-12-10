"use client";

import { useTranslations } from "next-intl";
import { Fragment } from "react";

import { cn } from "~/lib/utils";

import type { EvidenceDto } from "../../api";
import type { LogWeek } from "../../_lib/evidenceLog";
import { useVantageFormat } from "../../_lib/format";
import { weekdayOf } from "../../_lib/isoWeeks";
import { EvidenceItem } from "./EvidenceItem";

// 120px holds the longest English week, "Nov 30 – Dec 6", on one line in the mono
// face; a longer one (Chinese) breaks at the dash, never inside a date (break-keep).
const ROW = "@max-sm:grid-cols-[minmax(0,1fr)] grid grid-cols-[120px_28px_minmax(0,1fr)]";
const LABEL = "@max-sm:pr-0 @max-sm:text-left pr-1 text-right";

/**
 * Evidence week by week and day by day, newest first, on a rail: a ringed
 * dot for each week with how much came in, a hollow one for each day. On a
 * phone the rail goes and each date sits above its day.
 */
export function EvidenceLog({
    weeks,
    openId,
    onToggle,
    canEdit,
    onEdit,
    onToggleShared,
    onRemove,
    className,
}: {
    weeks: readonly LogWeek[];
    openId: string | null;
    onToggle: (id: string) => void;
    canEdit: boolean;
    onEdit: (e: EvidenceDto) => void;
    onToggleShared: (e: EvidenceDto) => void;
    onRemove: (e: EvidenceDto) => void;
    className?: string;
}) {
    const t = useTranslations("vantage.capture.evidence");
    const fmt = useVantageFormat();
    return (
        <div className={className}>
            {weeks.map(week => (
                <Fragment key={week.start}>
                    <div className={ROW}>
                        <h2
                            className={cn(
                                LABEL,
                                "text-ink-2 @max-sm:pt-5 break-keep pt-[22px] font-mono text-[13px] font-medium tabular-nums leading-5"
                            )}
                        >
                            {fmt.weekRange(week.start, week.end)}
                        </h2>
                        <Rail week />
                        <p className="text-ink-3 @max-sm:pl-0 @max-sm:pt-1 pl-3 pt-[26px] text-[13px] leading-5">
                            {t("weekCount", { count: week.count })}
                        </p>
                    </div>
                    {week.days.map(day => (
                        <div key={day.day} className={ROW}>
                            <h3
                                className={cn(
                                    LABEL,
                                    "text-ink @max-sm:pb-1 @max-sm:pt-3.5 py-3.5 text-[14px] font-semibold leading-5"
                                )}
                            >
                                <time dateTime={day.day}>
                                    {t("day", {
                                        weekday: weekdayOf(day.day, fmt.locale),
                                        date: fmt.date(day.day),
                                    })}
                                </time>
                            </h3>
                            <Rail />
                            <ul className="@max-sm:p-0 flex min-w-0 flex-col gap-2 py-2.5 pl-3">
                                {day.items.map(e => (
                                    <EvidenceItem
                                        key={e.id}
                                        evidence={e}
                                        open={openId === e.id}
                                        onToggle={() => onToggle(e.id)}
                                        canEdit={canEdit}
                                        onEdit={() => onEdit(e)}
                                        onToggleShared={() => onToggleShared(e)}
                                        onRemove={() => onRemove(e)}
                                    />
                                ))}
                            </ul>
                        </div>
                    ))}
                </Fragment>
            ))}
        </div>
    );
}

/** The rail beside a row: a line through it and its dot, ringed in the brand for a week. */
function Rail({ week = false }: { week?: boolean }) {
    return (
        <div aria-hidden="true" className="@max-sm:hidden relative">
            <span className="bg-line absolute inset-y-0 left-[13px] w-0.5" />
            <span
                className={cn(
                    "bg-panel absolute rounded-full border-2",
                    week
                        ? "border-brand left-[7px] top-[25px] size-3.5"
                        : "border-ink-4 left-[9px] top-[21px] size-2.5"
                )}
            />
        </div>
    );
}
