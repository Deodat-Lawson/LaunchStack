/**
 * Deadlines and tasks as calendar entries: an .ics file any calendar imports, or
 * a Google Calendar link for one date. Every entry is all-day: deadlines and
 * tasks are kept as dates, and a time the Program gave stays on its own page.
 */
export interface CalendarEntry {
    /** Stable, so importing the file again updates the entry instead of adding one. */
    uid: string;
    title: string;
    /** YYYY-MM-DD. */
    date: string;
    description?: string;
    url?: string;
}

/**
 * Entry ids shared by every page that exports them, and free of the date, so the
 * Program page and the Tracker add one event per deadline or task, and a deadline
 * that moves updates its event instead of adding a second one.
 */
export const calendarUid = {
    deadline: (programId: string, cycleId?: string | null) =>
        cycleId ? `deadline-${programId}-${cycleId}` : `deadline-${programId}`,
    task: (taskId: string) => `task-${taskId}`,
};

const compact = (date: string) => date.replaceAll("-", "");

function nextDay(date: string): string {
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString().slice(0, 10);
}

/** RFC 5545 text: backslash, semicolon, comma and line breaks are escaped. */
function escapeText(value: string): string {
    return value
        .replace(/\\/g, "\\\\")
        .replace(/;/g, "\\;")
        .replace(/,/g, "\\,")
        .replace(/\r?\n/g, "\\n");
}

/** A character's length in UTF-8. */
function utf8Length(char: string): number {
    const code = char.codePointAt(0) ?? 0;
    return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

/**
 * Lines longer than 75 octets continue on the next line after a space (RFC 5545
 * §3.1). Counted in UTF-8 bytes and never splitting a character, so a title in
 * Chinese folds as safely as one in English.
 */
function fold(line: string): string {
    const parts: string[] = [];
    let current = "";
    let size = 0;
    for (const char of line) {
        const bytes = utf8Length(char);
        // Continuation lines start with a space, which counts towards their 75.
        const limit = parts.length === 0 ? 75 : 74;
        if (size + bytes > limit) {
            parts.push(current);
            current = "";
            size = 0;
        }
        current += char;
        size += bytes;
    }
    parts.push(current);
    return parts.join("\r\n ");
}

export function icsCalendar(entries: readonly CalendarEntry[], stamp: Date): string {
    const now = `${stamp.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//LaunchStack//Accelerators//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        ...entries.flatMap(entry => [
            "BEGIN:VEVENT",
            `UID:${entry.uid}@accelerators.launchstack`,
            `DTSTAMP:${now}`,
            `DTSTART;VALUE=DATE:${compact(entry.date)}`,
            `DTEND;VALUE=DATE:${compact(nextDay(entry.date))}`,
            `SUMMARY:${escapeText(entry.title)}`,
            ...(entry.description ? [`DESCRIPTION:${escapeText(entry.description)}`] : []),
            ...(entry.url ? [`URL:${entry.url}`] : []),
            "TRANSP:TRANSPARENT",
            "END:VEVENT",
        ]),
        "END:VCALENDAR",
    ];
    return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** Google Calendar's "add event" page with the entry filled in; nothing is saved until the user does. */
export function googleCalendarHref(entry: CalendarEntry): string {
    const params = new URLSearchParams({
        action: "TEMPLATE",
        text: entry.title,
        dates: `${compact(entry.date)}/${compact(nextDay(entry.date))}`,
    });
    const details = [entry.description, entry.url].filter(Boolean).join("\n\n");
    if (details) params.set("details", details);
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** Saves the entries as an .ics file through the browser's download. */
export function downloadIcs(filename: string, entries: readonly CalendarEntry[]): void {
    const blob = new Blob([icsCalendar(entries, new Date())], {
        type: "text/calendar;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename.endsWith(".ics") ? filename : `${filename}.ics`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
