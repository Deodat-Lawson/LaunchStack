/**
 * Time-zone arithmetic over `Intl`, with no dependency.
 *
 * Input:  an IANA zone name and an instant (epoch milliseconds).
 * Does:   answers "what is this zone's UTC offset at this instant" and "when
 *         does that offset next change".
 * Output: offsets in milliseconds (local minus UTC), transitions as instants.
 *
 * A zone is a sequence of segments with a constant offset. Inside one segment
 * local wall-clock time is plain arithmetic (instant + offset); everything
 * hard about daylight-saving time happens at the boundaries, so the cron
 * search (./cron-next.ts) walks segment by segment and asks this module only
 * for those two facts.
 */
import { InvalidScheduleError } from "../errors";

const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
    let formatter = formatters.get(timeZone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone,
            // h23, not hour12:false — the latter renders midnight as "24" on some engines.
            hourCycle: "h23",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
        });
        formatters.set(timeZone, formatter);
    }
    return formatter;
}

/** True for the usual names of UTC, so callers can skip the transition scan. */
export function isFixedUtc(timeZone: string): boolean {
    return (
        timeZone === "UTC" || timeZone === "Etc/UTC" || timeZone === "Etc/GMT" || timeZone === "GMT"
    );
}

/** What an Area/Location name looks like: "Europe/London", "America/Argentina/Buenos_Aires", "Etc/GMT+5". */
const AREA_LOCATION = /^[A-Za-z]+(\/[A-Za-z0-9_+-]+)+$/;

/**
 * The areas IANA zone names start with, and the five older prefixes it still
 * keeps as links ("US/Eastern"). The list is closed on purpose: `Intl` also
 * resolves families that are not in the IANA database ("SystemV/AST4ADT").
 */
const AREAS: ReadonlySet<string> = new Set([
    "africa",
    "america",
    "antarctica",
    "arctic",
    "asia",
    "atlantic",
    "australia",
    "europe",
    "indian",
    "pacific",
    "etc",
    "us",
    "canada",
    "brazil",
    "chile",
    "mexico",
]);

/**
 * The one-word names the IANA database itself has. Anything else in one word
 * is not an IANA zone, whatever `Intl` makes of it.
 */
const ONE_WORD_NAMES: ReadonlyMap<string, string> = new Map(
    [
        "CET",
        "CST6CDT",
        "Cuba",
        "EET",
        "EST",
        "EST5EDT",
        "Egypt",
        "Eire",
        "GB",
        "GB-Eire",
        "GMT",
        "GMT+0",
        "GMT-0",
        "GMT0",
        "Greenwich",
        "HST",
        "Hongkong",
        "Iceland",
        "Iran",
        "Israel",
        "Jamaica",
        "Japan",
        "Kwajalein",
        "Libya",
        "MET",
        "MST",
        "MST7MDT",
        "NZ",
        "NZ-CHAT",
        "Navajo",
        "PRC",
        "PST8PDT",
        "Poland",
        "Portugal",
        "ROC",
        "ROK",
        "Singapore",
        "Turkey",
        "UCT",
        "UTC",
        "Universal",
        "W-SU",
        "WET",
        "Zulu",
    ].map(name => [name.toLowerCase(), name])
);

function notAZone(given: unknown, cause?: unknown): InvalidScheduleError {
    return new InvalidScheduleError(
        `"${String(given)}" is not an IANA time zone: use "UTC" or an Area/Location name such as "Europe/London"`,
        { field: "timezone", cause }
    );
}

/**
 * Check a time zone name and return it; throws when it is not an IANA zone.
 *
 * `Intl` alone is not the test, because it resolves more than the IANA
 * database has:
 *
 * - Old three-letter abbreviations ("BST", "IST", "PST"). They are not IANA
 *   names, and they do not mean what they look like: `Intl` reads "BST" as
 *   Dhaka, not British Summer Time.
 * - Families outside the database ("SystemV/AST4ADT").
 * - Bare offsets ("+05:30"). Newer JavaScript engines accept them and older
 *   ones do not, and a schedule must not depend on the Node version.
 *
 * So a name has to be an Area/Location name in one of IANA's areas, or one of
 * the one-word names IANA itself keeps ("UTC", "GB", "EST5EDT"), and `Intl`
 * has to know it.
 *
 * The name comes back as the caller wrote it, with the letter case corrected
 * ("europe/london" → "Europe/London"). It is not replaced by the name `Intl`
 * prefers, which is often an older spelling ("Asia/Kolkata" → "Asia/Calcutta").
 */
export function canonicalTimeZone(timeZone: string): string {
    if (typeof timeZone !== "string") {
        throw new InvalidScheduleError('A time zone must be text, such as "Europe/London"', {
            field: "timezone",
        });
    }
    const typed = timeZone.trim();
    if (typed.length === 0 || typed.length > 64) throw notAZone(timeZone);
    const oneWord = ONE_WORD_NAMES.get(typed.toLowerCase());
    if (oneWord === undefined) {
        if (!AREA_LOCATION.test(typed)) throw notAZone(timeZone);
        if (!AREAS.has(typed.slice(0, typed.indexOf("/")).toLowerCase())) throw notAZone(timeZone);
    }
    const name = oneWord ?? typed;
    let resolved: string;
    try {
        resolved = new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
    } catch (cause) {
        throw notAZone(timeZone, cause);
    }
    return resolved.toLowerCase() === name.toLowerCase() ? resolved : name;
}

/** Local wall-clock time minus UTC at `instantMs`, in milliseconds. */
export function offsetMs(timeZone: string, instantMs: number): number {
    if (isFixedUtc(timeZone)) return 0;
    const parts = formatterFor(timeZone).formatToParts(new Date(instantMs));
    let year = 0;
    let month = 0;
    let day = 0;
    let hour = 0;
    let minute = 0;
    let second = 0;
    for (const part of parts) {
        switch (part.type) {
            case "year":
                year = Number(part.value);
                break;
            case "month":
                month = Number(part.value);
                break;
            case "day":
                day = Number(part.value);
                break;
            case "hour":
                hour = Number(part.value);
                break;
            case "minute":
                minute = Number(part.value);
                break;
            case "second":
                second = Number(part.value);
                break;
        }
    }
    const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    // The formatter drops milliseconds; compare against the same whole second.
    const wholeSecond = Math.floor(instantMs / 1000) * 1000;
    return localAsUtc - wholeSecond;
}

export interface OffsetChange {
    /** The first instant at which the new offset applies. */
    at: number;
    before: number;
    after: number;
}

/**
 * The first offset change in `(fromMs, untilMs]`, or null when the offset is
 * constant over that span.
 *
 * Scans a day at a time and then bisects the day in which the offset
 * differs. No zone in the IANA database changes offset twice within a day,
 * so a day-sized step cannot step over a change and its reversal.
 */
export function nextOffsetChange(
    timeZone: string,
    fromMs: number,
    untilMs: number
): OffsetChange | null {
    if (isFixedUtc(timeZone) || untilMs <= fromMs) return null;
    let low = fromMs;
    const before = offsetMs(timeZone, low);
    while (low < untilMs) {
        const high = Math.min(low + DAY_MS, untilMs);
        if (offsetMs(timeZone, high) !== before) {
            let same = low;
            let changed = high;
            while (changed - same > 1) {
                const middle = same + Math.floor((changed - same) / 2);
                if (offsetMs(timeZone, middle) === before) same = middle;
                else changed = middle;
            }
            return { at: changed, before, after: offsetMs(timeZone, changed) };
        }
        low = high;
    }
    return null;
}
