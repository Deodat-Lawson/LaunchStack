"use client";

import { useLocale } from "next-intl";
import { useMemo } from "react";

/** A timestamp as a Date; a bare day ("2026-12-07") is that day here, not midnight UTC. */
function toDate(iso: string | null | undefined): Date | null {
    if (!iso) return null;
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(iso);
    return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * A moment in the week, as short as it can be said: "9:40" today, "Dec 7,
 * 9:40" on another day. For decisions, the brief's run and an attempt's
 * lease, the only times the API returns.
 */
export function useWhen() {
    const locale = useLocale();
    return useMemo(() => {
        const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
        const day = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
        const dayTime = new Intl.DateTimeFormat(locale, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
        });
        const today = (date: Date, now = new Date()) =>
            date.getFullYear() === now.getFullYear() &&
            date.getMonth() === now.getMonth() &&
            date.getDate() === now.getDate();
        return {
            /** "9:40" today, otherwise "Dec 7, 9:40"; empty when there is no time. */
            when: (iso: string | null | undefined): string => {
                const date = toDate(iso);
                if (!date) return "";
                return (today(date) ? time : dayTime).format(date);
            },
            /** Whether the moment is today, for "Today 9:02". */
            isToday: (iso: string | null | undefined): boolean => {
                const date = toDate(iso);
                return date !== null && today(date);
            },
            /** Just the time: "9:02". */
            time: (iso: string | null | undefined): string => {
                const date = toDate(iso);
                return date ? time.format(date) : "";
            },
            /** Always the day and the time: "Dec 7, 9:40", as the brief's version menu says it. */
            stamp: (iso: string | null | undefined): string => {
                const date = toDate(iso);
                return date ? dayTime.format(date) : (iso ?? "");
            },
            /** Just the day: "Dec 7". */
            day: (iso: string | null | undefined): string => {
                const date = toDate(iso);
                return date ? day.format(date) : "";
            },
        };
    }, [locale]);
}
