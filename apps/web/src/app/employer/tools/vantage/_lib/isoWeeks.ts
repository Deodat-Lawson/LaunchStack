/**
 * Calendar arithmetic on ISO dates ("2026-12-07"), done in UTC so a day is a
 * day wherever the reader is. A week runs Monday to Sunday, as Vantage's
 * weeks and weekly briefs do.
 */
import { addDaysIso } from "./format";

function utcDay(iso: string): number {
    const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
    return Date.UTC(y!, (m ?? 1) - 1, d ?? 1);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
    return Math.round((utcDay(to) - utcDay(from)) / 86_400_000);
}

/** Monday of the week `iso` falls in. */
export function mondayOf(iso: string): string {
    const day = new Date(utcDay(iso)).getUTCDay();
    return addDaysIso(iso.slice(0, 10), -(day === 0 ? 6 : day - 1));
}

/** The weekday of an ISO date, short and in the reader's language ("Mon", "周一"). */
export function weekdayOf(iso: string, locale: string): string {
    return new Date(utcDay(iso)).toLocaleDateString(locale, { weekday: "short", timeZone: "UTC" });
}
