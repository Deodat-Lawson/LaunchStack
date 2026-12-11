/**
 * Evidence as a log, week by week and day by day. Plain data, no React,
 * pinned by a unit test (__tests__/vantage/evidence-log.test.ts):
 *
 * - A piece of evidence sits on the day it is about (`observedAt`), in the
 *   week (Monday to Sunday) that day falls in.
 * - Newest week first, newest day first, and within a day the newest added
 *   first.
 * - The kind filter lists only the kinds on file, in `KIND_ORDER`.
 * - Search looks for the whole query, in any case, in the title, text or
 *   source, as V2's list did.
 * - A piece's link opens only when it is an http(s) address (`evidenceHref`).
 */
import type { EvidenceDto, VantageEvidenceKind } from "../api";
import { addDaysIso } from "./format";
import { mondayOf } from "./isoWeeks";

/**
 * The address a piece's link may open: an http(s) URL, or null. The server
 * stores any URL it is given, and a `javascript:` URL is a URL too, so
 * anything else is shown as plain text and never linked or opened.
 */
export function evidenceHref(url: string | null | undefined): string | null {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
    } catch {
        return null;
    }
}

/** The order the kind filter lists kinds in. */
export const KIND_ORDER: readonly VantageEvidenceKind[] = [
    "interview",
    "note",
    "task",
    "link",
    "claim",
    "document",
];

export type KindFilter = "all" | VantageEvidenceKind;

/** The kinds on file, in `KIND_ORDER`, with how many of each. */
export function kindCounts(
    items: readonly EvidenceDto[]
): { kind: VantageEvidenceKind; count: number }[] {
    return KIND_ORDER.map(kind => ({
        kind,
        count: items.filter(e => e.kind === kind).length,
    })).filter(k => k.count > 0);
}

/** Of the kind, with the whole query somewhere in its title, text or source (any case). */
export function matchesEvidence(e: EvidenceDto, filter: KindFilter, query: string): boolean {
    if (filter !== "all" && e.kind !== filter) return false;
    const needle = query.trim().toLowerCase();
    return !needle || `${e.title} ${e.body} ${e.source ?? ""}`.toLowerCase().includes(needle);
}

export interface LogDay {
    day: string;
    items: EvidenceDto[];
}

export interface LogWeek {
    /** The week's Monday and Sunday. */
    start: string;
    end: string;
    /** How many pieces the week holds. */
    count: number;
    days: LogDay[];
}

const dayOf = (e: EvidenceDto) => e.observedAt.slice(0, 10);
const newestFirst = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);

/** The log: newest week first, newest day first, the newest added first within a day. */
export function weekLog(items: readonly EvidenceDto[]): LogWeek[] {
    const days = new Map<string, EvidenceDto[]>();
    for (const e of items) {
        const day = dayOf(e);
        const list = days.get(day);
        if (list) list.push(e);
        else days.set(day, [e]);
    }
    const weeks = new Map<string, LogDay[]>();
    for (const day of [...days.keys()].sort(newestFirst)) {
        const list = days.get(day)!.sort((a, b) => newestFirst(a.createdAt, b.createdAt));
        const start = mondayOf(day);
        const week = weeks.get(start);
        if (week) week.push({ day, items: list });
        else weeks.set(start, [{ day, items: list }]);
    }
    return [...weeks.entries()]
        .sort(([a], [b]) => newestFirst(a, b))
        .map(([start, weekDays]) => ({
            start,
            end: addDaysIso(start, 6),
            count: weekDays.reduce((n, d) => n + d.items.length, 0),
            days: weekDays,
        }));
}
