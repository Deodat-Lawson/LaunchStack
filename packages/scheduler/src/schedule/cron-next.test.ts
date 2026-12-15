/**
 * Tests for ./cron-next.ts, written against its header comment.
 *
 * Every instant is written in UTC ("2026-03-08 07:00"); the note beside a
 * case gives the wall-clock reading in the zone under test.
 *
 * Three kinds of evidence:
 *   1. known answers worked out by hand from each zone's published rules —
 *      2026 for the everyday zones, earlier years for a few unusual changes;
 *   2. an oracle that walks time minute by minute and applies the header's
 *      two daylight-saving rules literally, compared with the search on
 *      seeded pseudo-random cases and on every start near a clock change;
 *   3. invariants.
 */
import { describe, expect, it, vi } from "vitest";

import { matchesLocal, parseCron, type CronFields } from "./cron";
import { nextCronOccurrence } from "./cron-next";

// The comparisons with the oracle do real work; give them room on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const NEW_YORK = "America/New_York";
const LONDON = "Europe/London";
const LORD_HOWE = "Australia/Lord_Howe";
const AUCKLAND = "Pacific/Auckland";
const KOLKATA = "Asia/Kolkata";
const SAO_PAULO = "America/Sao_Paulo";
const HAVANA = "America/Havana";
const CAIRO = "Africa/Cairo";

const YEAR_START = Date.UTC(2026, 0, 1);
const YEAR_END = Date.UTC(2027, 0, 1);

/** An instant written in UTC. Seconds are optional. */
function utc(text: string): number {
    const ms = Date.parse(`${text.replace(" ", "T")}Z`);
    if (Number.isNaN(ms)) throw new Error(`Bad instant literal "${text}"`);
    return ms;
}

/** The inverse of `utc`; an instant that is not a whole minute shows in full. */
function show(ms: number | null): string {
    if (ms === null) return "never";
    const iso = new Date(ms).toISOString();
    return iso.endsWith(":00.000Z") ? iso.slice(0, 16).replace("T", " ") : iso;
}

/** The next occurrence after an instant, both written in UTC. */
function next(expression: string, zone: string, after: string): string {
    return show(nextCronOccurrence(parseCron(expression), zone, utc(after)));
}

/** Up to `count` successive occurrences, each searched from the one before. */
function occurrences(fields: CronFields, zone: string, after: number, count: number): number[] {
    const found: number[] = [];
    let cursor = after;
    for (let i = 0; i < count; i++) {
        const occurrence = nextCronOccurrence(fields, zone, cursor);
        if (occurrence === null) break;
        found.push(occurrence);
        cursor = occurrence;
    }
    return found;
}

/** A stretch of time the oracle (section 2) keeps a zone's offsets for: [from, until]. */
type Table = readonly [from: string, until: string];

/** All of 2026, with room either side to look back and to walk ahead. */
const YEAR_2026: Table = ["2025-12-20 00:00", "2027-02-20 00:00"];

interface KnownAnswer {
    zone: string;
    expression: string;
    /** Search from this instant. */
    after: string;
    /** The occurrences that follow, in order. */
    expected: string[];
    why: string;
    /** The oracle's table for this case, when the case is not in 2026. */
    table?: Table;
}

function expectKnownAnswer({ zone, expression, after, expected }: KnownAnswer): void {
    const found = occurrences(parseCron(expression), zone, utc(after), expected.length);
    expect(found.map(show)).toEqual(expected);
}

// ---------------------------------------------------------------------------
// 1. Known answers
// ---------------------------------------------------------------------------

const UTC_ANSWERS: KnownAnswer[] = [
    {
        zone: "UTC",
        expression: "*/15 * * * *",
        after: "2026-01-01 00:07",
        expected: [
            "2026-01-01 00:15",
            "2026-01-01 00:30",
            "2026-01-01 00:45",
            "2026-01-01 01:00",
            "2026-01-01 01:15",
        ],
        why: "every quarter hour",
    },
    {
        zone: "UTC",
        expression: "0 9 * * 1-5",
        after: "2026-01-01 00:00",
        expected: [
            "2026-01-01 09:00",
            "2026-01-02 09:00",
            "2026-01-05 09:00",
            "2026-01-06 09:00",
            "2026-01-07 09:00",
        ],
        why: "weekdays; 1 January 2026 is a Thursday",
    },
    {
        zone: "UTC",
        expression: "30 23 31 * *",
        after: "2026-01-01 00:00",
        expected: [
            "2026-01-31 23:30",
            "2026-03-31 23:30",
            "2026-05-31 23:30",
            "2026-07-31 23:30",
            "2026-08-31 23:30",
        ],
        why: "only months with a 31st",
    },
    {
        zone: "UTC",
        expression: "0 0 29 2 *",
        after: "2026-01-01 00:00",
        expected: [
            "2028-02-29 00:00",
            "2032-02-29 00:00",
            "2036-02-29 00:00",
            "2040-02-29 00:00",
            "2044-02-29 00:00",
        ],
        why: "leap days",
    },
    {
        zone: "UTC",
        expression: "0 0 13 * 5",
        after: "2026-04-01 00:00",
        expected: [
            "2026-04-03 00:00",
            "2026-04-10 00:00",
            "2026-04-13 00:00",
            "2026-04-17 00:00",
            "2026-04-24 00:00",
        ],
        why: "the 13th or a Friday; 13 April 2026 is a Monday",
    },
    {
        zone: "UTC",
        expression: "@weekly",
        after: "2026-01-01 00:00",
        expected: [
            "2026-01-04 00:00",
            "2026-01-11 00:00",
            "2026-01-18 00:00",
            "2026-01-25 00:00",
            "2026-02-01 00:00",
        ],
        why: "Sundays at midnight",
    },
    {
        zone: "UTC",
        expression: "59 23 31 12 *",
        after: "2026-06-01 00:00",
        expected: [
            "2026-12-31 23:59",
            "2027-12-31 23:59",
            "2028-12-31 23:59",
            "2029-12-31 23:59",
            "2030-12-31 23:59",
        ],
        why: "the last minute of each year",
    },
    {
        zone: "UTC",
        expression: "0 12 1 */3 *",
        after: "2026-01-01 12:00",
        expected: [
            "2026-04-01 12:00",
            "2026-07-01 12:00",
            "2026-10-01 12:00",
            "2027-01-01 12:00",
            "2027-04-01 12:00",
        ],
        why: "quarterly, searched from an occurrence",
    },
    {
        zone: "UTC",
        expression: "5/20 3/7 * * *",
        after: "2026-05-10 17:30",
        expected: [
            "2026-05-10 17:45",
            "2026-05-11 03:05",
            "2026-05-11 03:25",
            "2026-05-11 03:45",
            "2026-05-11 10:05",
        ],
        why: "minutes 5, 25, 45 of hours 3, 10, 17",
    },
    {
        zone: "UTC",
        expression: "@monthly",
        after: "2026-11-15 00:00",
        expected: [
            "2026-12-01 00:00",
            "2027-01-01 00:00",
            "2027-02-01 00:00",
            "2027-03-01 00:00",
            "2027-04-01 00:00",
        ],
        why: "the first of each month, across the year end",
    },
    {
        zone: "UTC",
        expression: "30 2 * * *",
        after: "2026-03-07 12:00",
        expected: [
            "2026-03-08 02:30",
            "2026-03-09 02:30",
            "2026-03-10 02:30",
            "2026-03-11 02:30",
            "2026-03-12 02:30",
        ],
        why: "UTC has no clock change on the day New York does",
    },
    {
        zone: "Etc/UTC",
        expression: "0 0 * * *",
        after: "2026-02-27 12:00",
        expected: [
            "2026-02-28 00:00",
            "2026-03-01 00:00",
            "2026-03-02 00:00",
            "2026-03-03 00:00",
            "2026-03-04 00:00",
        ],
        why: "another name for UTC; February 2026 has 28 days",
    },
];

const FIXED_OFFSET_ANSWERS: KnownAnswer[] = [
    {
        zone: KOLKATA,
        expression: "0 9 * * *",
        after: "2026-01-01 00:00",
        expected: [
            "2026-01-01 03:30",
            "2026-01-02 03:30",
            "2026-01-03 03:30",
            "2026-01-04 03:30",
            "2026-01-05 03:30",
        ],
        why: "09:00 IST is 03:30 UTC",
    },
    {
        zone: KOLKATA,
        expression: "*/20 * * * *",
        after: "2026-06-01 00:00",
        expected: [
            "2026-06-01 00:10",
            "2026-06-01 00:30",
            "2026-06-01 00:50",
            "2026-06-01 01:10",
            "2026-06-01 01:30",
        ],
        why: "minutes are counted on the IST clock, half an hour off UTC's",
    },
    {
        zone: KOLKATA,
        expression: "0 0 1 * *",
        after: "2026-01-15 00:00",
        expected: [
            "2026-01-31 18:30",
            "2026-02-28 18:30",
            "2026-03-31 18:30",
            "2026-04-30 18:30",
            "2026-05-31 18:30",
        ],
        why: "midnight IST on the 1st is 18:30 UTC on the last day of the month before",
    },
    {
        zone: KOLKATA,
        expression: "0 1 * * 1",
        after: "2026-01-01 00:00",
        expected: [
            "2026-01-04 19:30",
            "2026-01-11 19:30",
            "2026-01-18 19:30",
            "2026-01-25 19:30",
            "2026-02-01 19:30",
        ],
        why: "Monday 01:00 IST is still Sunday in UTC: the weekday is the zone's",
    },
    {
        zone: KOLKATA,
        expression: "30 2 * * *",
        after: "2026-03-07 12:00",
        expected: [
            "2026-03-07 21:00",
            "2026-03-08 21:00",
            "2026-03-09 21:00",
            "2026-03-10 21:00",
            "2026-03-11 21:00",
        ],
        why: "a particular hour in a zone that never changes: every 24 hours",
    },
    {
        zone: KOLKATA,
        expression: "59 23 31 12 *",
        after: "2026-06-01 00:00",
        expected: [
            "2026-12-31 18:29",
            "2027-12-31 18:29",
            "2028-12-31 18:29",
            "2029-12-31 18:29",
            "2030-12-31 18:29",
        ],
        why: "the last minute of the IST year",
    },
    {
        zone: "Asia/Kathmandu",
        expression: "0 * * * *",
        after: "2026-01-01 00:00",
        expected: [
            "2026-01-01 00:15",
            "2026-01-01 01:15",
            "2026-01-01 02:15",
            "2026-01-01 03:15",
            "2026-01-01 04:15",
        ],
        why: "UTC+5:45: the top of the hour is a quarter past in UTC",
    },
    {
        zone: SAO_PAULO,
        expression: "0 0 * * *",
        after: "2026-02-14 12:00",
        expected: [
            "2026-02-15 03:00",
            "2026-02-16 03:00",
            "2026-02-17 03:00",
            "2026-02-18 03:00",
            "2026-02-19 03:00",
        ],
        why: "UTC-3 all year since 2019",
    },
];

// New York 2026: clocks go forward at 07:00 UTC on Sunday 8 March (02:00 EST
// becomes 03:00 EDT), so 02:00-02:59 does not exist that day.
const NEW_YORK_FORWARD_ANSWERS: KnownAnswer[] = [
    {
        zone: NEW_YORK,
        expression: "30 2 * * *",
        after: "2026-03-06 12:00",
        expected: [
            "2026-03-07 07:30",
            "2026-03-08 07:00",
            "2026-03-09 06:30",
            "2026-03-10 06:30",
            "2026-03-11 06:30",
        ],
        why: "02:30 EST, then the skipped 02:30 fires at the jump (03:00 EDT), then 02:30 EDT",
    },
    {
        zone: NEW_YORK,
        expression: "0 2 * * *",
        after: "2026-03-07 12:00",
        expected: ["2026-03-08 07:00", "2026-03-09 06:00", "2026-03-10 06:00"],
        why: "02:00 is the first skipped minute and fires at the jump",
    },
    {
        zone: NEW_YORK,
        expression: "0 3 * * *",
        after: "2026-03-07 00:00",
        expected: ["2026-03-07 08:00", "2026-03-08 07:00", "2026-03-09 07:00", "2026-03-10 07:00"],
        why: "03:00 EDT is the first minute after the jump",
    },
    {
        zone: NEW_YORK,
        expression: "0 2,3 * * *",
        after: "2026-03-07 12:00",
        expected: ["2026-03-08 07:00", "2026-03-09 06:00", "2026-03-09 07:00", "2026-03-10 06:00"],
        why: "the skipped 02:00 and the real 03:00 are one instant and fire once",
    },
    {
        zone: NEW_YORK,
        expression: "*/20 2 * * *",
        after: "2026-03-07 12:00",
        expected: ["2026-03-08 07:00", "2026-03-09 06:00", "2026-03-09 06:20", "2026-03-09 06:40"],
        why: "three matches in the skipped hour collapse to the jump",
    },
    {
        zone: NEW_YORK,
        expression: "* 2 * * *",
        after: "2026-03-07 07:58",
        expected: ["2026-03-07 07:59", "2026-03-08 07:00", "2026-03-09 06:00", "2026-03-09 06:01"],
        why: "sixty matches in the skipped hour collapse to the jump",
    },
    {
        zone: NEW_YORK,
        expression: "0 */2 * * *",
        after: "2026-03-08 03:00",
        expected: [
            "2026-03-08 05:00",
            "2026-03-08 07:00",
            "2026-03-08 08:00",
            "2026-03-08 10:00",
            "2026-03-08 12:00",
        ],
        why: "particular hours: 00:00 EST, the skipped 02:00 at the jump, then 04:00 EDT",
    },
    {
        zone: NEW_YORK,
        expression: "0 * * * *",
        after: "2026-03-08 04:30",
        expected: [
            "2026-03-08 05:00",
            "2026-03-08 06:00",
            "2026-03-08 07:00",
            "2026-03-08 08:00",
            "2026-03-08 09:00",
        ],
        why: "every hour keeps its real-time rhythm: 00:00, 01:00, 03:00, 04:00 on the wall",
    },
    {
        zone: NEW_YORK,
        expression: "*/15 * * * *",
        after: "2026-03-08 06:30",
        expected: [
            "2026-03-08 06:45",
            "2026-03-08 07:00",
            "2026-03-08 07:15",
            "2026-03-08 07:30",
            "2026-03-08 07:45",
        ],
        why: "every quarter hour of real time: 01:45 EST, then 03:00 EDT",
    },
    {
        zone: NEW_YORK,
        expression: "30 * * * *",
        after: "2026-03-08 05:00",
        expected: ["2026-03-08 05:30", "2026-03-08 06:30", "2026-03-08 07:30", "2026-03-08 08:30"],
        why: "every hour: the skipped 02:30 does not occur, 03:30 EDT follows 01:30 EST",
    },
    {
        zone: NEW_YORK,
        expression: "30 2 * * 1-5",
        after: "2026-03-06 12:00",
        expected: ["2026-03-09 06:30", "2026-03-10 06:30"],
        why: "the skipped 02:30 is on a Sunday the schedule leaves out: nothing at the jump",
    },
    {
        zone: NEW_YORK,
        expression: "30 2 * * 0",
        after: "2026-03-01 12:00",
        expected: ["2026-03-08 07:00", "2026-03-15 06:30", "2026-03-22 06:30"],
        why: "a weekly schedule whose slot is skipped still fires that week",
    },
    {
        zone: NEW_YORK,
        expression: "30 2 8 * *",
        after: "2026-02-01 00:00",
        expected: ["2026-02-08 07:30", "2026-03-08 07:00", "2026-04-08 06:30"],
        why: "a monthly schedule whose slot is skipped still fires that month",
    },
    {
        zone: NEW_YORK,
        expression: "30 3 * * *",
        after: "2026-03-07 12:00",
        expected: ["2026-03-08 07:30", "2026-03-09 07:30"],
        why: "03:30 EDT exists on the day of the change",
    },
    {
        zone: NEW_YORK,
        expression: "59 1 * * *",
        after: "2026-03-07 12:00",
        expected: ["2026-03-08 06:59", "2026-03-09 05:59"],
        why: "01:59 EST is the last minute before the jump",
    },
];

// New York 2026: clocks go back at 06:00 UTC on Sunday 1 November (02:00 EDT
// becomes 01:00 EST), so 01:00-01:59 happens twice that day.
const NEW_YORK_BACK_ANSWERS: KnownAnswer[] = [
    {
        zone: NEW_YORK,
        expression: "30 1 * * *",
        after: "2026-10-30 12:00",
        expected: ["2026-10-31 05:30", "2026-11-01 05:30", "2026-11-02 06:30", "2026-11-03 06:30"],
        why: "01:30 EDT on the day of the change, not again at 01:30 EST an hour later",
    },
    {
        zone: NEW_YORK,
        expression: "0 * * * *",
        after: "2026-11-01 03:30",
        expected: [
            "2026-11-01 04:00",
            "2026-11-01 05:00",
            "2026-11-01 06:00",
            "2026-11-01 07:00",
            "2026-11-01 08:00",
        ],
        why: "every hour fires at both 01:00s (05:00 and 06:00 UTC)",
    },
    {
        zone: NEW_YORK,
        expression: "*/15 * * * *",
        after: "2026-11-01 05:30",
        expected: [
            "2026-11-01 05:45",
            "2026-11-01 06:00",
            "2026-11-01 06:15",
            "2026-11-01 06:30",
            "2026-11-01 06:45",
            "2026-11-01 07:00",
        ],
        why: "every quarter hour of real time through the repeated hour",
    },
    {
        zone: NEW_YORK,
        expression: "30 * * * *",
        after: "2026-11-01 04:00",
        expected: ["2026-11-01 04:30", "2026-11-01 05:30", "2026-11-01 06:30", "2026-11-01 07:30"],
        why: "every hour: 01:30 fires in both passes",
    },
    {
        zone: NEW_YORK,
        expression: "0 0-23 * * *",
        after: "2026-11-01 04:30",
        expected: ["2026-11-01 05:00", "2026-11-01 06:00", "2026-11-01 07:00"],
        why: "a range that allows every hour follows elapsed time like *",
    },
    {
        zone: NEW_YORK,
        expression: "0 1-23 * * *",
        after: "2026-11-01 04:30",
        expected: ["2026-11-01 05:00", "2026-11-01 07:00", "2026-11-01 08:00"],
        why: "all hours but midnight are particular hours: the second 01:00 does not fire",
    },
    {
        zone: NEW_YORK,
        expression: "0 */2 * * *",
        after: "2026-11-01 02:30",
        expected: ["2026-11-01 04:00", "2026-11-01 07:00", "2026-11-01 09:00", "2026-11-01 11:00"],
        why: "00:00 EDT, then 02:00 EST three real hours later",
    },
    {
        zone: NEW_YORK,
        expression: "* 1 * * *",
        after: "2026-11-01 05:57",
        expected: ["2026-11-01 05:58", "2026-11-01 05:59", "2026-11-02 06:00", "2026-11-02 06:01"],
        why: "every minute of 01:00-01:59 fires on the first pass and none on the second",
    },
    {
        zone: NEW_YORK,
        expression: "30 1,2 * * *",
        after: "2026-11-01 04:00",
        expected: ["2026-11-01 05:30", "2026-11-01 07:30", "2026-11-02 06:30", "2026-11-02 07:30"],
        why: "01:30 EDT, then 02:30 EST; the second 01:30 is left out",
    },
    {
        zone: NEW_YORK,
        expression: "0 1 * * *",
        after: "2026-10-31 12:00",
        expected: ["2026-11-01 05:00", "2026-11-02 06:00"],
        why: "the first minute of the repeated hour fires on its first pass",
    },
    {
        zone: NEW_YORK,
        expression: "59 1 * * *",
        after: "2026-10-31 12:00",
        expected: ["2026-11-01 05:59", "2026-11-02 06:59"],
        why: "the last minute of the repeated hour fires on its first pass",
    },
    {
        zone: NEW_YORK,
        expression: "0 2 * * *",
        after: "2026-10-31 12:00",
        expected: ["2026-11-01 07:00", "2026-11-02 07:00"],
        why: "02:00 comes once, after the repeated hour, in EST",
    },
    {
        zone: NEW_YORK,
        expression: "30 1 * * 0",
        after: "2026-10-25 12:00",
        expected: ["2026-11-01 05:30", "2026-11-08 06:30"],
        why: "a weekly schedule in the repeated hour fires once that week",
    },
];

// London 2026: forward at 01:00 UTC on Sunday 29 March (01:00 GMT becomes
// 02:00 BST); back at 01:00 UTC on Sunday 25 October (02:00 BST becomes 01:00 GMT).
const LONDON_ANSWERS: KnownAnswer[] = [
    {
        zone: LONDON,
        expression: "30 1 * * *",
        after: "2026-03-27 12:00",
        expected: ["2026-03-28 01:30", "2026-03-29 01:00", "2026-03-30 00:30", "2026-03-31 00:30"],
        why: "01:30 GMT, then the skipped 01:30 at the jump (02:00 BST), then 01:30 BST",
    },
    {
        zone: LONDON,
        expression: "0 1 * * *",
        after: "2026-03-27 12:00",
        expected: ["2026-03-28 01:00", "2026-03-29 01:00", "2026-03-30 00:00"],
        why: "01:00 is the first skipped minute and fires at the jump",
    },
    {
        zone: LONDON,
        expression: "0 2 * * *",
        after: "2026-03-27 12:00",
        expected: ["2026-03-28 02:00", "2026-03-29 01:00", "2026-03-30 01:00"],
        why: "02:00 BST is the first minute after the jump",
    },
    {
        zone: LONDON,
        expression: "0 * * * *",
        after: "2026-03-28 23:30",
        expected: ["2026-03-29 00:00", "2026-03-29 01:00", "2026-03-29 02:00"],
        why: "every hour: 00:00 GMT, 02:00 BST, 03:00 BST",
    },
    {
        zone: LONDON,
        expression: "30 1 * * *",
        after: "2026-10-23 12:00",
        expected: ["2026-10-24 00:30", "2026-10-25 00:30", "2026-10-26 01:30", "2026-10-27 01:30"],
        why: "01:30 BST on the day of the change, not again at 01:30 GMT",
    },
    {
        zone: LONDON,
        expression: "0 * * * *",
        after: "2026-10-24 23:30",
        expected: ["2026-10-25 00:00", "2026-10-25 01:00", "2026-10-25 02:00"],
        why: "every hour fires at 01:00 BST and again at 01:00 GMT",
    },
    {
        zone: LONDON,
        expression: "*/30 * * * *",
        after: "2026-10-25 00:15",
        expected: ["2026-10-25 00:30", "2026-10-25 01:00", "2026-10-25 01:30", "2026-10-25 02:00"],
        why: "every half hour of real time through the repeated hour",
    },
];

// Lord Howe 2026 moves by half an hour: back at 15:00 UTC on 4 April (02:00
// LHDT, UTC+11, becomes 01:30 LHST, UTC+10:30), so 01:30-01:59 on 5 April
// happens twice; forward at 15:30 UTC on 3 October (02:00 LHST becomes 02:30
// LHDT), so 02:00-02:29 on 4 October does not exist.
const LORD_HOWE_ANSWERS: KnownAnswer[] = [
    {
        zone: LORD_HOWE,
        expression: "45 1 * * *",
        after: "2026-04-03 20:00",
        expected: ["2026-04-04 14:45", "2026-04-05 15:15", "2026-04-06 15:15"],
        why: "01:45 LHDT on the first pass, not again at 01:45 LHST half an hour later",
    },
    {
        zone: LORD_HOWE,
        expression: "15 1 * * *",
        after: "2026-04-03 20:00",
        expected: ["2026-04-04 14:15", "2026-04-05 14:45", "2026-04-06 14:45"],
        why: "01:15 is outside the repeated half hour and comes once",
    },
    {
        zone: LORD_HOWE,
        expression: "*/30 * * * *",
        after: "2026-04-04 13:45",
        expected: [
            "2026-04-04 14:00",
            "2026-04-04 14:30",
            "2026-04-04 15:00",
            "2026-04-04 15:30",
            "2026-04-04 16:00",
        ],
        why: "every half hour of real time: 01:00, 01:30, 01:30 again, 02:00",
    },
    {
        zone: LORD_HOWE,
        expression: "0 * * * *",
        after: "2026-04-04 12:30",
        expected: ["2026-04-04 13:00", "2026-04-04 14:00", "2026-04-04 15:30", "2026-04-04 16:30"],
        why: "every hour by the wall clock: 01:00 LHDT to 02:00 LHST is ninety real minutes",
    },
    {
        zone: LORD_HOWE,
        expression: "45 * * * *",
        after: "2026-04-04 13:00",
        expected: ["2026-04-04 13:45", "2026-04-04 14:45", "2026-04-04 15:15", "2026-04-04 16:15"],
        why: "every hour: the repeated 01:45 fires in both passes",
    },
    {
        zone: LORD_HOWE,
        expression: "15 2 * * *",
        after: "2026-10-02 00:00",
        expected: ["2026-10-02 15:45", "2026-10-03 15:30", "2026-10-04 15:15", "2026-10-05 15:15"],
        why: "02:15 LHST, then the skipped 02:15 at the jump (02:30 LHDT), then 02:15 LHDT",
    },
    {
        zone: LORD_HOWE,
        expression: "0 2 * * *",
        after: "2026-10-02 00:00",
        expected: ["2026-10-02 15:30", "2026-10-03 15:30", "2026-10-04 15:00"],
        why: "02:00 is the first skipped minute and fires at the jump",
    },
    {
        zone: LORD_HOWE,
        expression: "30 2 * * *",
        after: "2026-10-02 00:00",
        expected: ["2026-10-02 16:00", "2026-10-03 15:30", "2026-10-04 15:30"],
        why: "02:30 LHDT is the first minute after the jump",
    },
    {
        zone: LORD_HOWE,
        expression: "0,15 2 * * *",
        after: "2026-10-03 00:00",
        expected: ["2026-10-03 15:30", "2026-10-04 15:00", "2026-10-04 15:15"],
        why: "two matches in the skipped half hour collapse to the jump",
    },
    {
        zone: LORD_HOWE,
        expression: "0 * * * *",
        after: "2026-10-03 13:00",
        expected: ["2026-10-03 13:30", "2026-10-03 14:30", "2026-10-03 16:00", "2026-10-03 17:00"],
        why: "every hour: 02:00 does not occur, 03:00 LHDT follows 01:00 LHST",
    },
    {
        zone: LORD_HOWE,
        expression: "*/15 * * * *",
        after: "2026-10-03 15:00",
        expected: ["2026-10-03 15:15", "2026-10-03 15:30", "2026-10-03 15:45", "2026-10-03 16:00"],
        why: "every quarter hour of real time: 01:45 LHST, then 02:30 LHDT",
    },
];

// Auckland 2026: back at 14:00 UTC on 4 April (03:00 NZDT becomes 02:00
// NZST); forward at 14:00 UTC on 26 September (02:00 NZST becomes 03:00 NZDT).
const AUCKLAND_ANSWERS: KnownAnswer[] = [
    {
        zone: AUCKLAND,
        expression: "30 2 * * *",
        after: "2026-04-03 00:00",
        expected: ["2026-04-03 13:30", "2026-04-04 13:30", "2026-04-05 14:30"],
        why: "02:30 NZDT on the first pass, not again at 02:30 NZST",
    },
    {
        zone: AUCKLAND,
        expression: "0 * * * *",
        after: "2026-04-04 12:30",
        expected: ["2026-04-04 13:00", "2026-04-04 14:00", "2026-04-04 15:00"],
        why: "every hour fires at 02:00 NZDT and again at 02:00 NZST",
    },
    {
        zone: AUCKLAND,
        expression: "30 2 * * *",
        after: "2026-09-25 00:00",
        expected: ["2026-09-25 14:30", "2026-09-26 14:00", "2026-09-27 13:30"],
        why: "02:30 NZST, then the skipped 02:30 at the jump (03:00 NZDT), then 02:30 NZDT",
    },
];

// Zones whose clocks change at midnight, so the skipped or repeated hour
// touches the date. Havana 2026: forward at 05:00 UTC on Sunday 8 March
// (00:00 becomes 01:00); back at 05:00 UTC on Sunday 1 November (01:00
// becomes 00:00). Cairo 2026: forward at 22:00 UTC on Thursday 23 April
// (00:00 Friday becomes 01:00); back at 21:00 UTC on Thursday 29 October
// (00:00 Friday becomes 23:00 Thursday).
const MIDNIGHT_ANSWERS: KnownAnswer[] = [
    {
        zone: HAVANA,
        expression: "0 0 * * *",
        after: "2026-03-06 12:00",
        expected: ["2026-03-07 05:00", "2026-03-08 05:00", "2026-03-09 04:00", "2026-03-10 04:00"],
        why: "the skipped midnight fires at the jump (01:00 CDT)",
    },
    {
        zone: HAVANA,
        expression: "30 0 * * 0",
        after: "2026-03-01 12:00",
        expected: ["2026-03-08 05:00", "2026-03-15 04:30"],
        why: "Sunday's skipped 00:30 fires at the jump, still on Sunday",
    },
    {
        zone: HAVANA,
        expression: "0 0 * * *",
        after: "2026-10-30 12:00",
        expected: ["2026-10-31 04:00", "2026-11-01 04:00", "2026-11-02 05:00"],
        why: "midnight is repeated on 1 November and fires on its first pass only",
    },
    {
        zone: HAVANA,
        expression: "0 0 1 * *",
        after: "2026-10-15 00:00",
        expected: ["2026-11-01 04:00", "2026-12-01 05:00"],
        why: "a monthly schedule on the repeated midnight fires once",
    },
    {
        zone: HAVANA,
        expression: "0 * * * *",
        after: "2026-11-01 03:30",
        expected: ["2026-11-01 04:00", "2026-11-01 05:00", "2026-11-01 06:00"],
        why: "every hour fires at both midnights",
    },
    {
        zone: CAIRO,
        expression: "0 0 * * *",
        after: "2026-04-22 12:00",
        expected: ["2026-04-22 22:00", "2026-04-23 22:00", "2026-04-24 21:00"],
        why: "Friday's skipped midnight fires at the jump (01:00 EEST)",
    },
    {
        zone: CAIRO,
        expression: "30 0 24 4 *",
        after: "2026-04-01 00:00",
        expected: ["2026-04-23 22:00"],
        why: "a dated schedule in the skipped hour fires at the jump on that date",
    },
    {
        zone: CAIRO,
        expression: "30 23 * * *",
        after: "2026-10-28 12:00",
        expected: ["2026-10-28 20:30", "2026-10-29 20:30", "2026-10-30 21:30"],
        why: "Thursday's 23:30 EEST, not again at 23:30 EET an hour later",
    },
    {
        zone: CAIRO,
        expression: "0 0 * * *",
        after: "2026-10-28 12:00",
        expected: ["2026-10-28 21:00", "2026-10-29 22:00", "2026-10-30 22:00"],
        why: "Friday's midnight comes once, after the repeated hour, in EET",
    },
    {
        zone: CAIRO,
        expression: "30 23 * * 4",
        after: "2026-10-23 00:00",
        expected: ["2026-10-29 20:30", "2026-11-05 21:30"],
        why: "a weekly schedule in the repeated hour fires once that week",
    },
];

// Changes that are not "one hour, on the hour".
//
// Troll 2026 moves by two hours: at 01:00 UTC on 29 March 01:00 becomes
// 03:00; at 01:00 UTC on 25 October 03:00 becomes 01:00.
// Chatham 2026 keeps UTC+12:45 and +13:45: back at 14:00 UTC on 4 April
// (03:45 becomes 02:45); forward at 14:00 UTC on 26 September (02:45 becomes
// 03:45).
const TROLL = "Antarctica/Troll";
const CHATHAM = "Pacific/Chatham";

// Apia skipped Friday 30 December 2011 altogether: at 10:00 UTC the clock
// went from the end of Thursday the 29th (UTC-10) to 00:00 on Saturday the
// 31st (UTC+14).
const APIA = "Pacific/Apia";
const APIA_2011: Table = ["2011-12-10 00:00", "2012-01-20 00:00"];

// Casey moved three hours each way in 2020. Back at 16:00 UTC on 7 March
// (03:00 on the 8th, UTC+11, became 00:00, UTC+8), so 00:00-02:59 happened
// twice. Forward at 16:01 UTC on 3 October (00:01 on the 4th became 03:01),
// so 00:01-03:00 did not exist — and the jump is not on the hour.
const CASEY = "Antarctica/Casey";
const CASEY_MARCH_2020: Table = ["2020-02-20 00:00", "2020-03-30 00:00"];
const CASEY_OCTOBER_2020: Table = ["2020-09-15 00:00", "2020-10-25 00:00"];

// Almaty moved for good from UTC+6 to UTC+5 at 18:00 UTC on 29 February 2024:
// midnight became 23:00 on the 29th again.
const ALMATY = "Asia/Almaty";
const ALMATY_2024: Table = ["2024-02-10 00:00", "2024-03-25 00:00"];

// Moncton changed at 00:01 until 2006. Forward at 04:01 UTC on 2 April 2006
// (00:01 AST became 01:01 ADT). Back at 03:01 UTC on 29 October 2006 (00:01
// ADT on Sunday the 29th became 23:01 AST on Saturday the 28th), so the
// repeated hour straddles midnight: 00:00 on the 29th happened twice.
const MONCTON = "America/Moncton";
const MONCTON_APRIL_2006: Table = ["2006-03-15 00:00", "2006-04-25 00:00"];
const MONCTON_OCTOBER_2006: Table = ["2006-10-10 00:00", "2006-11-20 00:00"];

const UNUSUAL_ANSWERS: KnownAnswer[] = [
    {
        zone: TROLL,
        expression: "30 1 * * *",
        after: "2026-03-27 12:00",
        expected: ["2026-03-28 01:30", "2026-03-29 01:00", "2026-03-29 23:30"],
        why: "a two-hour jump: the skipped 01:30 fires at the jump (03:00)",
    },
    {
        zone: TROLL,
        expression: "0 1,2,3 * * *",
        after: "2026-03-28 12:00",
        expected: ["2026-03-29 01:00", "2026-03-29 23:00", "2026-03-30 00:00", "2026-03-30 01:00"],
        why: "the skipped 01:00 and 02:00 and the real 03:00 are one instant and fire once",
    },
    {
        zone: TROLL,
        expression: "30 2 * * *",
        after: "2026-10-24 12:00",
        expected: ["2026-10-25 00:30", "2026-10-26 02:30"],
        why: "two hours repeat: 02:30 fires on the first pass, not again two hours later",
    },
    {
        zone: TROLL,
        expression: "0 * * * *",
        after: "2026-10-24 23:30",
        expected: ["2026-10-25 00:00", "2026-10-25 01:00", "2026-10-25 02:00", "2026-10-25 03:00"],
        why: "every hour through two repeated hours: 02:00, then 01:00, 02:00, 03:00",
    },
    {
        zone: CHATHAM,
        expression: "0 3 * * *",
        after: "2026-04-03 12:00",
        expected: ["2026-04-03 13:15", "2026-04-04 13:15", "2026-04-05 14:15"],
        why: "03:00 is inside the repeated 02:45-03:44 and fires on its first pass",
    },
    {
        zone: CHATHAM,
        expression: "0 3 * * *",
        after: "2026-09-25 12:00",
        expected: ["2026-09-25 14:15", "2026-09-26 14:00", "2026-09-27 13:15"],
        why: "03:00 is inside the skipped 02:45-03:44 and fires at the jump (03:45)",
    },
    {
        zone: APIA,
        table: APIA_2011,
        expression: "0 9 * * *",
        after: "2011-12-29 12:00",
        expected: ["2011-12-29 19:00", "2011-12-30 10:00", "2011-12-30 19:00", "2011-12-31 19:00"],
        why: "09:00 on the skipped Friday fires at the jump, then 09:00 on Saturday",
    },
    {
        zone: APIA,
        table: APIA_2011,
        expression: "0 0 * * *",
        after: "2011-12-28 12:00",
        expected: ["2011-12-29 10:00", "2011-12-30 10:00", "2011-12-31 10:00"],
        why: "Friday's skipped midnight and Saturday's real one are one instant",
    },
    {
        zone: APIA,
        table: APIA_2011,
        expression: "0 * * * *",
        after: "2011-12-30 08:30",
        expected: ["2011-12-30 09:00", "2011-12-30 10:00", "2011-12-30 11:00"],
        why: "every hour: 23:00 Thursday, 00:00 Saturday, 01:00 Saturday",
    },
    {
        zone: APIA,
        table: APIA_2011,
        expression: "0 0 30 12 *",
        after: "2011-12-20 00:00",
        expected: ["2011-12-30 10:00"],
        why: "a date that was skipped whole still fires that year, at the jump",
    },
    {
        zone: APIA,
        table: APIA_2011,
        expression: "30 12 * * 5",
        after: "2011-12-24 00:00",
        expected: ["2011-12-30 10:00", "2012-01-05 22:30"],
        why: "a Friday schedule fires at the jump in the week that had no Friday",
    },
    {
        zone: CASEY,
        table: CASEY_OCTOBER_2020,
        expression: "30 1 * * *",
        after: "2020-10-02 12:00",
        expected: ["2020-10-02 17:30", "2020-10-03 16:01", "2020-10-04 14:30"],
        why: "a three-hour jump at 00:01: the skipped 01:30 fires at 03:01",
    },
    {
        zone: CASEY,
        table: CASEY_OCTOBER_2020,
        expression: "0 0 * * *",
        after: "2020-10-03 00:00",
        expected: ["2020-10-03 16:00", "2020-10-04 13:00"],
        why: "midnight exists, one minute before the jump",
    },
    {
        zone: CASEY,
        table: CASEY_OCTOBER_2020,
        expression: "0 3 * * *",
        after: "2020-10-03 00:00",
        expected: ["2020-10-03 16:01", "2020-10-04 16:00"],
        why: "03:00 is the last skipped minute and fires at the jump (03:01)",
    },
    {
        zone: CASEY,
        table: CASEY_OCTOBER_2020,
        expression: "1 3 * * *",
        after: "2020-10-03 00:00",
        expected: ["2020-10-03 16:01", "2020-10-04 16:01"],
        why: "03:01 is the first minute after the jump",
    },
    {
        zone: CASEY,
        table: CASEY_OCTOBER_2020,
        expression: "0 * * * *",
        after: "2020-10-03 15:30",
        expected: ["2020-10-03 16:00", "2020-10-03 17:00", "2020-10-03 18:00"],
        why: "every hour: 00:00, then 04:00 and 05:00; 01:00 to 03:00 do not occur",
    },
    {
        zone: CASEY,
        table: CASEY_MARCH_2020,
        expression: "30 1 * * *",
        after: "2020-03-06 12:00",
        expected: ["2020-03-06 14:30", "2020-03-07 14:30", "2020-03-08 17:30"],
        why: "three hours repeat: 01:30 fires on the first pass, not again three hours later",
    },
    {
        zone: CASEY,
        table: CASEY_MARCH_2020,
        expression: "50 2 * * *",
        after: "2020-03-06 20:00",
        expected: ["2020-03-07 15:50", "2020-03-08 18:50"],
        why: "02:50 is near the end of the three repeated hours and still fires once",
    },
    {
        zone: CASEY,
        table: CASEY_MARCH_2020,
        expression: "0 3 * * *",
        after: "2020-03-07 00:00",
        expected: ["2020-03-07 19:00", "2020-03-08 19:00"],
        why: "03:00 comes once, after the repeated hours",
    },
    {
        zone: CASEY,
        table: CASEY_MARCH_2020,
        expression: "0 * * * *",
        after: "2020-03-07 14:30",
        expected: ["2020-03-07 15:00", "2020-03-07 16:00", "2020-03-07 17:00", "2020-03-07 18:00"],
        why: "every hour through three repeated hours: 02:00, then 00:00, 01:00, 02:00",
    },
    {
        zone: ALMATY,
        table: ALMATY_2024,
        expression: "30 23 29 2 *",
        after: "2024-02-20 00:00",
        expected: ["2024-02-29 17:30"],
        why: "23:30 on the leap day, on its first pass",
    },
    {
        zone: ALMATY,
        table: ALMATY_2024,
        expression: "0 0 1 3 *",
        after: "2024-02-20 00:00",
        expected: ["2024-02-29 19:00"],
        why: "1 March's midnight comes once, after the repeated hour",
    },
    {
        zone: ALMATY,
        table: ALMATY_2024,
        expression: "0 * * * *",
        after: "2024-02-29 16:30",
        expected: ["2024-02-29 17:00", "2024-02-29 18:00", "2024-02-29 19:00"],
        why: "every hour: 23:00, 23:00 again, then midnight",
    },
    {
        zone: MONCTON,
        table: MONCTON_APRIL_2006,
        expression: "30 0 * * *",
        after: "2006-03-31 12:00",
        expected: ["2006-04-01 04:30", "2006-04-02 04:01", "2006-04-03 03:30"],
        why: "the skipped 00:30 fires at the jump (01:01 ADT)",
    },
    {
        zone: MONCTON,
        table: MONCTON_APRIL_2006,
        expression: "0 0 * * *",
        after: "2006-03-31 12:00",
        expected: ["2006-04-01 04:00", "2006-04-02 04:00", "2006-04-03 03:00"],
        why: "midnight exists, one minute before the jump",
    },
    {
        zone: MONCTON,
        table: MONCTON_OCTOBER_2006,
        expression: "0 0 * * *",
        after: "2006-10-27 12:00",
        expected: ["2006-10-28 03:00", "2006-10-29 03:00", "2006-10-30 04:00"],
        why: "midnight on the 29th happens twice and fires on its first pass",
    },
    {
        zone: MONCTON,
        table: MONCTON_OCTOBER_2006,
        expression: "30 23 * * *",
        after: "2006-10-27 12:00",
        expected: ["2006-10-28 02:30", "2006-10-29 02:30", "2006-10-30 03:30"],
        why: "23:30 on the 28th happens twice and fires on its first pass",
    },
    {
        zone: MONCTON,
        table: MONCTON_OCTOBER_2006,
        expression: "0 23 * * *",
        after: "2006-10-28 12:00",
        expected: ["2006-10-29 02:00", "2006-10-30 03:00"],
        why: "23:00 is a minute before the repeated hour and comes once",
    },
    {
        zone: MONCTON,
        table: MONCTON_OCTOBER_2006,
        expression: "0 0 * * 0",
        after: "2006-10-22 12:00",
        expected: ["2006-10-29 03:00", "2006-11-05 04:00"],
        why: "Sunday's midnight is repeated after an hour of Saturday and fires once",
    },
];

const TITLE = "$expression after $after: $why";

describe("without daylight saving", () => {
    describe("UTC", () => {
        it.each(UTC_ANSWERS)(TITLE, expectKnownAnswer);
    });

    describe("zones with a fixed offset", () => {
        it.each(FIXED_OFFSET_ANSWERS)(`$zone ${TITLE}`, expectKnownAnswer);
    });
});

describe("New York, clocks forward on 8 March 2026 (02:00 EST becomes 03:00 EDT)", () => {
    it.each(NEW_YORK_FORWARD_ANSWERS)(TITLE, expectKnownAnswer);

    it("returns the jump once for a skipped time, then moves on", () => {
        // 0 2 * * *: 02:00 does not exist on the 8th.
        expect(next("0 2 * * *", NEW_YORK, "2026-03-08 06:59:59.999")).toBe("2026-03-08 07:00");
        expect(next("0 2 * * *", NEW_YORK, "2026-03-08 07:00")).toBe("2026-03-09 06:00");
        expect(next("0 2 * * *", NEW_YORK, "2026-03-08 07:00:00.001")).toBe("2026-03-09 06:00");
    });

    it("returns the jump once for the first time after it, then moves on", () => {
        // 0 3 * * *: 03:00 EDT is the jump itself.
        expect(next("0 3 * * *", NEW_YORK, "2026-03-08 06:59:59.999")).toBe("2026-03-08 07:00");
        expect(next("0 3 * * *", NEW_YORK, "2026-03-08 07:00")).toBe("2026-03-09 07:00");
        expect(next("0 3 * * *", NEW_YORK, "2026-03-08 07:00:00.001")).toBe("2026-03-09 07:00");
    });

    it("does not fire a skipped time a second time after the jump", () => {
        // 30 2 * * * fired at 07:00 UTC; 07:30 UTC reads 03:30 EDT and is not a match.
        expect(next("30 2 * * *", NEW_YORK, "2026-03-08 07:00")).toBe("2026-03-09 06:30");
        expect(next("30 2 * * *", NEW_YORK, "2026-03-08 07:29")).toBe("2026-03-09 06:30");
        expect(next("30 2 * * *", NEW_YORK, "2026-03-08 07:30")).toBe("2026-03-09 06:30");
    });

    it("gives the same answer from anywhere between two occurrences", () => {
        const fields = parseCron("30 2 * * *");
        const before = utc("2026-03-07 07:30");
        const jump = utc("2026-03-08 07:00");
        const after = utc("2026-03-09 06:30");
        for (let start = before; start < jump; start += 7 * MINUTE) {
            expect(show(nextCronOccurrence(fields, NEW_YORK, start))).toBe(show(jump));
        }
        for (let start = jump; start < after; start += 7 * MINUTE) {
            expect(show(nextCronOccurrence(fields, NEW_YORK, start))).toBe(show(after));
        }
    });
});

describe("New York, clocks back on 1 November 2026 (02:00 EDT becomes 01:00 EST)", () => {
    it.each(NEW_YORK_BACK_ANSWERS)(TITLE, expectKnownAnswer);

    it("does not fire in the second pass when the search starts inside it", () => {
        // The second pass of 01:00-01:59 runs from 06:00 to 07:00 UTC.
        const tomorrow = "2026-11-02 06:30";
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 06:00")).toBe(tomorrow);
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 06:10")).toBe(tomorrow);
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 06:29:59.999")).toBe(tomorrow);
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 06:30")).toBe(tomorrow);
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 06:59:59.999")).toBe(tomorrow);
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 07:00")).toBe(tomorrow);
    });

    it("fires on the first pass when the search starts just before it", () => {
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 05:29:59.999")).toBe("2026-11-01 05:30");
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 05:30")).toBe("2026-11-02 06:30");
        expect(next("30 1 * * *", NEW_YORK, "2026-11-01 05:59:59.999")).toBe("2026-11-02 06:30");
    });

    it("leaves every minute of the second pass out for a particular-hours schedule", () => {
        expect(next("* 1 * * *", NEW_YORK, "2026-11-01 06:10")).toBe("2026-11-02 06:00");
        expect(next("*/10 1 * * *", NEW_YORK, "2026-11-01 05:50")).toBe("2026-11-02 06:00");
    });

    it("stops leaving times out once the repeated hour is over", () => {
        // 02:00 and 02:30 come once, in EST, right after the second pass.
        expect(next("0 2 * * *", NEW_YORK, "2026-11-01 06:10")).toBe("2026-11-01 07:00");
        expect(next("30 2 * * *", NEW_YORK, "2026-11-01 06:10")).toBe("2026-11-01 07:30");
        expect(next("30 1,2 * * *", NEW_YORK, "2026-11-01 06:10")).toBe("2026-11-01 07:30");
    });

    it("fires again in the second pass for an every-hour schedule started inside it", () => {
        expect(next("30 * * * *", NEW_YORK, "2026-11-01 06:10")).toBe("2026-11-01 06:30");
        expect(next("*/15 * * * *", NEW_YORK, "2026-11-01 06:10")).toBe("2026-11-01 06:15");
        expect(next("0 * * * *", NEW_YORK, "2026-11-01 05:59:59.999")).toBe("2026-11-01 06:00");
    });
});

describe("London 2026 (forward 29 March, back 25 October, both at 01:00 UTC)", () => {
    it.each(LONDON_ANSWERS)(TITLE, expectKnownAnswer);

    it("does not fire in the second pass when the search starts inside it", () => {
        // The second pass of 01:00-01:59 runs from 01:00 to 02:00 UTC on 25 October.
        expect(next("30 1 * * *", LONDON, "2026-10-25 01:00")).toBe("2026-10-26 01:30");
        expect(next("30 1 * * *", LONDON, "2026-10-25 01:10")).toBe("2026-10-26 01:30");
        expect(next("30 1 * * *", LONDON, "2026-10-25 01:30")).toBe("2026-10-26 01:30");
    });

    it("returns the jump once, then moves on", () => {
        expect(next("30 1 * * *", LONDON, "2026-03-29 00:59:59.999")).toBe("2026-03-29 01:00");
        expect(next("30 1 * * *", LONDON, "2026-03-29 01:00")).toBe("2026-03-30 00:30");
    });
});

describe("Lord Howe 2026 (half-hour changes: back 5 April, forward 4 October)", () => {
    it.each(LORD_HOWE_ANSWERS)(TITLE, expectKnownAnswer);

    it("does not fire in the second pass when the search starts inside it", () => {
        // The second pass of 01:30-01:59 runs from 15:00 to 15:30 UTC on 4 April.
        expect(next("45 1 * * *", LORD_HOWE, "2026-04-04 15:00")).toBe("2026-04-05 15:15");
        expect(next("45 1 * * *", LORD_HOWE, "2026-04-04 15:05")).toBe("2026-04-05 15:15");
        expect(next("45 1 * * *", LORD_HOWE, "2026-04-04 15:15")).toBe("2026-04-05 15:15");
        // An every-hour schedule does fire there.
        expect(next("45 * * * *", LORD_HOWE, "2026-04-04 15:05")).toBe("2026-04-04 15:15");
    });

    it("returns the half-hour jump once, then moves on", () => {
        expect(next("15 2 * * *", LORD_HOWE, "2026-10-03 15:29:59.999")).toBe("2026-10-03 15:30");
        expect(next("15 2 * * *", LORD_HOWE, "2026-10-03 15:30")).toBe("2026-10-04 15:15");
        expect(next("30 2 * * *", LORD_HOWE, "2026-10-03 15:29:59.999")).toBe("2026-10-03 15:30");
        expect(next("30 2 * * *", LORD_HOWE, "2026-10-03 15:30")).toBe("2026-10-04 15:30");
    });
});

describe("Auckland 2026 (back 5 April, forward 27 September)", () => {
    it.each(AUCKLAND_ANSWERS)(TITLE, expectKnownAnswer);
});

describe("changes at midnight (Havana and Cairo 2026)", () => {
    it.each(MIDNIGHT_ANSWERS)(`$zone ${TITLE}`, expectKnownAnswer);

    it("does not fire a dated schedule again in the second pass of its hour", () => {
        // 23:15 on 29 October in Cairo happens at 20:15 UTC (EEST) and again at 21:15 UTC (EET).
        expect(next("15 23 29 10 *", CAIRO, "2026-10-01 00:00")).toBe("2026-10-29 20:15");
        const fromSecondPass = nextCronOccurrence(
            parseCron("15 23 29 10 *"),
            CAIRO,
            utc("2026-10-29 21:05")
        );
        expect(fromSecondPass).not.toBeNull();
        expect(fromSecondPass ?? 0).toBeGreaterThan(utc("2027-01-01 00:00"));
    });
});

describe("unusual changes (two and three hours, a skipped day, quarter-hour offsets, 00:01)", () => {
    it.each(UNUSUAL_ANSWERS)(`$zone ${TITLE}`, expectKnownAnswer);

    it("leaves out the whole of a three-hour second pass, however far into it", () => {
        // Casey, 8 March 2020: the second pass of 00:00-02:59 runs from 16:00 to 19:00 UTC on the 7th.
        expect(next("30 1 * * *", CASEY, "2020-03-07 16:00")).toBe("2020-03-08 17:30");
        expect(next("30 1 * * *", CASEY, "2020-03-07 17:29:59.999")).toBe("2020-03-08 17:30");
        expect(next("50 2 * * *", CASEY, "2020-03-07 18:45")).toBe("2020-03-08 18:50");
        expect(next("59 2 * * *", CASEY, "2020-03-07 18:58:59.999")).toBe("2020-03-08 18:59");
        // 03:00 follows the second pass at once.
        expect(next("0 3 * * *", CASEY, "2020-03-07 18:59:59.999")).toBe("2020-03-07 19:00");
    });

    it("leaves out a second pass that straddles midnight, on both sides of it", () => {
        // Moncton, 29 October 2006: 23:01-00:00 repeats from 03:01 to 04:01 UTC.
        expect(next("30 23 * * *", MONCTON, "2006-10-29 03:05")).toBe("2006-10-30 03:30");
        expect(next("0 0 * * *", MONCTON, "2006-10-29 03:05")).toBe("2006-10-30 04:00");
        expect(next("0 0 * * *", MONCTON, "2006-10-29 03:59:59.999")).toBe("2006-10-30 04:00");
        expect(next("0 0 29 10 *", MONCTON, "2006-10-01 00:00")).toBe("2006-10-29 03:00");
        // 00:01 follows the second pass at once.
        expect(next("1 0 * * *", MONCTON, "2006-10-29 03:05")).toBe("2006-10-29 04:01");
        // An every-hour schedule fires at both midnights.
        expect(next("0 * * * *", MONCTON, "2006-10-29 03:05")).toBe("2006-10-29 04:00");
    });

    it("fires a leap-day time in a repeated hour once in four years", () => {
        // Almaty, 29 February 2024: 23:30 at 17:30 UTC (UTC+6) and again at 18:30 UTC (UTC+5).
        expect(next("30 23 29 2 *", ALMATY, "2024-02-29 17:30")).toBe("2028-02-29 18:30");
        expect(next("30 23 29 2 *", ALMATY, "2024-02-29 18:05")).toBe("2028-02-29 18:30");
    });

    it("returns a jump that is not on the hour once, then moves on", () => {
        // Casey, 4 October 2020: 00:01 becomes 03:01 at 16:01 UTC on the 3rd.
        expect(next("30 1 * * *", CASEY, "2020-10-03 16:00:59.999")).toBe("2020-10-03 16:01");
        expect(next("30 1 * * *", CASEY, "2020-10-03 16:01")).toBe("2020-10-04 14:30");
        expect(next("* 1 * * *", CASEY, "2020-10-03 16:01")).toBe("2020-10-04 14:00");
    });
});

// ---------------------------------------------------------------------------
// 2. The oracle: a brute-force model of the header's two rules. It shares
//    nothing with cron-next.ts or timezone.ts; from the module under test it
//    borrows only the cron matcher (parseCron, matchesLocal).
// ---------------------------------------------------------------------------

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

/** A zone's UTC offset as Intl prints it ("GMT-05:00"), in milliseconds. */
function intlOffset(zone: string, instant: number): number {
    let formatter = offsetFormatters.get(zone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            timeZoneName: "longOffset",
        });
        offsetFormatters.set(zone, formatter);
    }
    const printed = formatter
        .formatToParts(new Date(instant))
        .find(part => part.type === "timeZoneName")?.value;
    const match = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(printed ?? "");
    if (!match) throw new Error(`Cannot read the offset "${String(printed)}" of ${zone}`);
    const [, sign, hours, minutes] = match;
    if (sign === undefined) return 0;
    return (sign === "-" ? -1 : 1) * (Number(hours) * HOUR + Number(minutes) * MINUTE);
}

interface Stretch {
    /** The first instant of the stretch; it lasts until the next one begins. */
    from: number;
    offset: number;
}

interface OracleZone {
    name: string;
    /** The span the table covers. */
    from: number;
    until: number;
    stretches: Stretch[];
    /** The instants inside the span at which the offset changes. */
    changes: number[];
}

/**
 * The zone's constant-offset stretches over a table's span, found by asking
 * Intl every three hours and then minute by minute inside any three hours
 * where the answer changes. ("the oracle itself" below checks the result
 * against Intl again, at random instants and around every change.)
 */
function buildOracleZone(name: string, from: number, until: number): OracleZone {
    const stride = 3 * HOUR;
    let offset = intlOffset(name, from);
    const stretches: Stretch[] = [{ from, offset }];
    for (let sample = from; sample < until; sample += stride) {
        if (intlOffset(name, sample + stride) === offset) continue;
        let minute = sample + MINUTE;
        while (intlOffset(name, minute) === offset) minute += MINUTE;
        offset = intlOffset(name, minute);
        stretches.push({ from: minute, offset });
    }
    const changes = stretches.slice(1).map(stretch => stretch.from);
    return { name, from, until, stretches, changes };
}

const oracleZones = new Map<string, OracleZone>();

function oracleZone(name: string, table: Table = YEAR_2026): OracleZone {
    const key = `${name} ${table[0]} ${table[1]}`;
    let zone = oracleZones.get(key);
    if (!zone) {
        zone = buildOracleZone(name, utc(table[0]), utc(table[1]));
        oracleZones.set(key, zone);
    }
    return zone;
}

function oracleOffset(zone: OracleZone, instant: number): number {
    if (instant < zone.from || instant >= zone.until) {
        throw new Error(`${show(instant)} is outside the oracle's offset table for ${zone.name}`);
    }
    let offset = 0;
    for (const stretch of zone.stretches) {
        if (stretch.from > instant) break;
        offset = stretch.offset;
    }
    return offset;
}

/** Decided from the allowed hours themselves, not from `fields.everyHour`. */
function allowsEveryHour(fields: CronFields): boolean {
    for (let hour = 0; hour < 24; hour++) {
        if (fields.hours[hour] !== true) return false;
    }
    return true;
}

const LOOKBACK = 26 * HOUR;

/** Did an earlier instant within 26 hours show this instant's wall-clock time? */
function shownEarlier(zone: OracleZone, instant: number): boolean {
    const reading = instant + oracleOffset(zone, instant);
    for (let earlier = instant - MINUTE; earlier >= instant - LOOKBACK; earlier -= MINUTE) {
        if (earlier + oracleOffset(zone, earlier) === reading) return true;
    }
    return false;
}

/**
 * Does the schedule fire at this whole minute, by the header's rules?
 * `everyHour` is `allowsEveryHour(fields)`, worked out once by the caller.
 */
function oracleFires(
    fields: CronFields,
    everyHour: boolean,
    zone: OracleZone,
    instant: number
): boolean {
    const offset = oracleOffset(zone, instant);
    const reading = instant + offset;

    // Every hour allowed: follow elapsed time, so the wall clock alone decides.
    if (everyHour) return matchesLocal(fields, reading);

    // Particular hours: a matching reading fires the first time it is shown…
    if (matchesLocal(fields, reading) && !shownEarlier(zone, instant)) return true;

    // …and the first minute after a forward jump stands in for any match the jump skipped.
    const previous = instant - MINUTE;
    const previousOffset = oracleOffset(zone, previous);
    if (offset > previousOffset) {
        for (
            let skipped = previous + previousOffset + MINUTE;
            skipped < reading;
            skipped += MINUTE
        ) {
            if (matchesLocal(fields, skipped)) return true;
        }
    }
    return false;
}

/** The first `count` minutes after `after` at which the oracle fires, within `window`. */
function oracleOccurrences(
    fields: CronFields,
    zone: OracleZone,
    after: number,
    count: number,
    window: number
): number[] {
    const found: number[] = [];
    const everyHour = allowsEveryHour(fields);
    const first = Math.floor(after / MINUTE) * MINUTE + MINUTE;
    for (let minute = first; minute < first + window && found.length < count; minute += MINUTE) {
        if (oracleFires(fields, everyHour, zone, minute)) found.push(minute);
    }
    return found;
}

/** A tiny deterministic generator (mulberry32): the same cases on every run. */
function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let mixed = state;
        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
}

/** A zone's clock changes inside one table: the places the two rules matter. */
interface ChangeSet {
    zone: string;
    /** What sets these changes apart. */
    about: string;
    table: Table;
    /** Every change inside the table, in order. */
    changes: string[];
    /** Sweep with half as many starts: the same shape of change is swept finely elsewhere. */
    coarse?: boolean;
}

const CHANGE_SETS: ChangeSet[] = [
    {
        zone: NEW_YORK,
        about: "one hour, at 02:00",
        table: YEAR_2026,
        changes: ["2026-03-08 07:00", "2026-11-01 06:00"],
    },
    {
        zone: LONDON,
        about: "one hour, at 01:00 UTC",
        table: YEAR_2026,
        changes: ["2026-03-29 01:00", "2026-10-25 01:00"],
        coarse: true,
    },
    {
        zone: LORD_HOWE,
        about: "half an hour",
        table: YEAR_2026,
        changes: ["2026-04-04 15:00", "2026-10-03 15:30"],
    },
    {
        zone: AUCKLAND,
        about: "southern hemisphere",
        table: YEAR_2026,
        changes: ["2026-04-04 14:00", "2026-09-26 14:00"],
        coarse: true,
    },
    {
        zone: HAVANA,
        about: "at midnight",
        table: YEAR_2026,
        changes: ["2026-03-08 05:00", "2026-11-01 05:00"],
        coarse: true,
    },
    {
        zone: CAIRO,
        about: "at midnight, between Thursday and Friday",
        table: YEAR_2026,
        changes: ["2026-04-23 22:00", "2026-10-29 21:00"],
    },
    {
        zone: "America/Santiago",
        about: "at midnight, southern hemisphere",
        table: YEAR_2026,
        changes: ["2026-04-05 03:00", "2026-09-06 04:00"],
        coarse: true,
    },
    {
        zone: TROLL,
        about: "two hours",
        table: YEAR_2026,
        changes: ["2026-03-29 01:00", "2026-10-25 01:00"],
    },
    {
        zone: CHATHAM,
        about: "UTC+12:45 and +13:45",
        table: YEAR_2026,
        changes: ["2026-04-04 14:00", "2026-09-26 14:00"],
    },
    {
        zone: "America/St_Johns",
        about: "UTC-3:30 and -2:30",
        table: YEAR_2026,
        changes: ["2026-03-08 05:30", "2026-11-01 04:30"],
        coarse: true,
    },
    {
        zone: "Africa/Casablanca",
        about: "back first, forward five weeks later",
        table: ["2026-01-15 00:00", "2026-04-30 00:00"],
        changes: ["2026-02-15 02:00", "2026-03-22 02:00"],
        coarse: true,
    },
    {
        zone: APIA,
        about: "a whole day skipped",
        table: APIA_2011,
        changes: ["2011-12-30 10:00"],
    },
    {
        zone: CASEY,
        about: "three hours back",
        table: CASEY_MARCH_2020,
        changes: ["2020-03-07 16:00"],
    },
    {
        zone: CASEY,
        about: "three hours forward, at 00:01",
        table: CASEY_OCTOBER_2020,
        changes: ["2020-10-03 16:01"],
    },
    {
        zone: ALMATY,
        about: "a permanent move back, on a leap day",
        table: ALMATY_2024,
        changes: ["2024-02-29 18:00"],
        coarse: true,
    },
    {
        zone: MONCTON,
        about: "forward at 00:01",
        table: MONCTON_APRIL_2006,
        changes: ["2006-04-02 04:01"],
    },
    {
        zone: MONCTON,
        about: "back at 00:01, repeating across midnight",
        table: MONCTON_OCTOBER_2006,
        changes: ["2006-10-29 03:01"],
    },
];

describe("the oracle itself", () => {
    it.each(CHANGE_SETS)(
        "finds the clock changes of $zone ($about)",
        ({ zone, table, changes }) => {
            expect(oracleZone(zone, table).changes.map(show)).toEqual(changes);
        }
    );

    it.each(["UTC", KOLKATA, SAO_PAULO])("finds no clock change in %s", zone => {
        expect(oracleZone(zone).changes).toEqual([]);
        expect(oracleZone(zone).stretches).toHaveLength(1);
    });

    it("keeps offset tables that agree with Intl at arbitrary instants", () => {
        const random = seededRandom(7);
        const disagreements: string[] = [];
        for (const { zone: name, table } of CHANGE_SETS) {
            const zone = oracleZone(name, table);
            const probes: number[] = [];
            for (let i = 0; i < 200; i++) {
                probes.push(zone.from + Math.floor(random() * (zone.until - zone.from)));
            }
            for (const change of zone.changes) {
                for (let minute = -120; minute <= 120; minute++) {
                    probes.push(change + minute * MINUTE, change + minute * MINUTE - 1);
                }
            }
            for (const probe of probes) {
                if (oracleOffset(zone, probe) !== intlOffset(name, probe)) {
                    disagreements.push(`${name} at ${show(probe)}`);
                }
            }
        }
        expect(disagreements).toEqual([]);
    });

    const DST_ANSWERS = [
        ...NEW_YORK_FORWARD_ANSWERS,
        ...NEW_YORK_BACK_ANSWERS,
        ...LONDON_ANSWERS,
        ...LORD_HOWE_ANSWERS,
        ...AUCKLAND_ANSWERS,
        ...MIDNIGHT_ANSWERS,
        ...UNUSUAL_ANSWERS,
    ];

    it.each(DST_ANSWERS)(
        `reproduces the hand-worked answer: $zone ${TITLE}`,
        ({ zone, table, expression, after, expected }) => {
            const model = oracleZone(zone, table);
            const found = oracleOccurrences(
                parseCron(expression),
                model,
                utc(after),
                expected.length,
                Math.min(70 * DAY, model.until - utc(after) - HOUR)
            );
            expect(found.map(show)).toEqual(expected);
        }
    );
});

/**
 * Expressions for the random comparison. Each fires at least twelve times in
 * any forty days, so the oracle's minute-by-minute walk stays short.
 */
const POOL = [
    // Every hour allowed: minute-level and hourly forms.
    "* * * * *",
    "*/5 * * * *",
    "*/15 * * * *",
    "7-59/13 * * * *",
    "0,30 * * * *",
    "0 * * * *",
    "30 * * * *",
    "45 0-23 * * *",
    "0 * * * 1-5",
    "30 * 1-20 * *",
    // Particular hours, daily.
    "30 2 * * *",
    "0 2 * * *",
    "0 3 * * *",
    "30 1 * * *",
    "0 1 * * *",
    "15 2 * * *",
    "45 1 * * *",
    "0 0 * * *",
    "59 23 * * *",
    // Particular hours: steps, ranges and lists.
    "0 */2 * * *",
    "0 */3 * * *",
    "*/20 1-3 * * *",
    "* 2 * * *",
    "*/10 1,2 * * *",
    "0 9-17 * * *",
    "5 1/2 * * *",
    "0 1-23 * * *",
    // Day of week.
    "30 2 * * 1-6",
    "0 2 * * 0,2,4,6",
    "30 1 * * sun,wed,fri",
    // Day of month, alone and beside a weekday.
    "30 2 1-15 * *",
    "0 2 1,15 * 0,3,5",
];

const PROPERTY_ZONES = ["UTC", NEW_YORK, LONDON, LORD_HOWE, KOLKATA, SAO_PAULO, AUCKLAND];
/** A zone that never changes gets a sample of the pool, not all of it. */
const FIXED_ZONE_CASES = 8;
const OCCURRENCES = 12;
const ORACLE_WINDOW = 40 * DAY;

interface PropertyCase {
    zone: string;
    expression: string;
    start: number;
}

/**
 * A start instant: a quarter anywhere in 2026, the rest near one of the
 * zone's clock changes — within three days of it, or within three hours.
 */
function drawStart(random: () => number, changes: readonly number[]): number {
    const roll = random();
    if (changes.length === 0 || roll < 0.25) {
        return YEAR_START + Math.floor(random() * (YEAR_END - YEAR_START));
    }
    const change = changes[Math.floor(random() * changes.length)] ?? YEAR_START;
    const reach = roll < 0.65 ? 3 * DAY : 3 * HOUR;
    const start = change + Math.round((random() * 2 - 1) * reach);
    // Half sit on a whole minute, as a stored slot would; half are arbitrary.
    return random() < 0.5 ? Math.floor(start / MINUTE) * MINUTE : start;
}

function propertyCases(zone: string): PropertyCase[] {
    const random = seededRandom(20_260_000 + PROPERTY_ZONES.indexOf(zone));
    const { changes } = oracleZone(zone);
    const order = shuffled(POOL, random);
    const expressions = changes.length > 0 ? order : order.slice(0, FIXED_ZONE_CASES);
    return expressions.map(expression => ({
        zone,
        expression,
        start: drawStart(random, changes),
    }));
}

function sameInstants(left: readonly number[], right: readonly number[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}

const oracleAnswers = new Map<string, number[]>();

/** The oracle's twelve occurrences for a case, worked out once. */
function oracleAnswer({ zone, expression, start }: PropertyCase): number[] {
    const key = `${zone}|${expression}|${start}`;
    let answer = oracleAnswers.get(key);
    if (!answer) {
        answer = oracleOccurrences(
            parseCron(expression),
            oracleZone(zone),
            start,
            OCCURRENCES,
            ORACLE_WINDOW
        );
        oracleAnswers.set(key, answer);
    }
    return answer;
}

describe("against the oracle: seeded random cases", () => {
    it("draws about 150 cases, many of them across a clock change", () => {
        const cases = PROPERTY_ZONES.flatMap(propertyCases);
        expect(cases.length).toBeGreaterThanOrEqual(150);
        expect(new Set(cases.map(({ expression }) => expression)).size).toBe(POOL.length);

        // Cases whose twelve occurrences straddle a clock change.
        const straddling = cases.filter(testCase => {
            const expected = oracleAnswer(testCase);
            const last = expected[expected.length - 1] ?? testCase.start;
            return oracleZone(testCase.zone).changes.some(
                change => testCase.start < change && change <= last
            );
        });
        expect(straddling.length).toBeGreaterThanOrEqual(25);
    });

    it.each(PROPERTY_ZONES)("finds the oracle's next twelve occurrences in %s", zone => {
        const failures: string[] = [];
        for (const testCase of propertyCases(zone)) {
            const { expression, start } = testCase;
            const fields = parseCron(expression);
            const expected = oracleAnswer(testCase);
            if (expected.length !== OCCURRENCES) {
                failures.push(
                    `"${expression}" fires only ${expected.length} times in forty days after ` +
                        `${show(start)}: too sparse for this test's pool`
                );
                continue;
            }
            const found = occurrences(fields, zone, start, OCCURRENCES);
            if (!sameInstants(found, expected)) {
                failures.push(
                    `"${expression}" in ${zone} after ${show(start)}\n` +
                        `    oracle: ${expected.map(show).join(", ")}\n` +
                        `    search: ${found.map(show).join(", ")}`
                );
            }
        }
        expect(failures).toEqual([]);
    });
});

/** Sweep expressions that fire at least once in any two days. */
const SWEEP_DAILY = [
    "*/15 * * * *",
    "0 * * * *",
    "45 0-23 * * *",
    "30 2 * * *",
    "0 2 * * *",
    "0 3 * * *",
    "30 1 * * *",
    "0 1 * * *",
    "15 2 * * *",
    "45 1 * * *",
    "0 0 * * *",
    "30 0 * * *",
    "30 23 * * *",
    "0 */2 * * *",
    "*/20 1-3 * * *",
    "* 2 * * *",
    "* 0,23 * * *",
    "0 1-23 * * *",
    "30 2 * * 1-6",
];
/** Sweep expressions that fire once a week. */
const SWEEP_WEEKLY = ["30 2 * * 0", "0 0 * * 5", "30 23 * * 4", "30 0 * * 0"];

const SWEEP_EXPRESSIONS: [expression: string, ahead: number][] = [
    ...SWEEP_DAILY.map((expression): [string, number] => [expression, 54 * HOUR]),
    ...SWEEP_WEEKLY.map((expression): [string, number] => [expression, 7 * DAY + 6 * HOUR]),
];

/**
 * How far either side of a change the sweep starts: past the skipped or
 * repeated stretch, at least ninety minutes and at most three hours.
 */
function sweepReach(zone: OracleZone, change: number): number {
    const shift = Math.abs(oracleOffset(zone, change) - oracleOffset(zone, change - MINUTE));
    return Math.min(3 * HOUR, Math.max(90 * MINUTE, shift + 30 * MINUTE));
}

/**
 * Starts around a change: `anchors` instants spread evenly over the reach,
 * each also a millisecond earlier and seven minutes later, and the instant of
 * the change itself with a millisecond either side.
 */
function sweepStarts(change: number, reach: number, anchors: number): number[] {
    const starts = [change - 1, change, change + 1];
    const step = Math.round((2 * reach) / (anchors - 1) / MINUTE) * MINUTE;
    for (let index = 0; index < anchors; index++) {
        const at = change - reach + index * step;
        starts.push(at - 1, at, at + 7 * MINUTE);
    }
    return [...new Set(starts)].sort((left, right) => left - right);
}

describe("against the oracle: every start near a clock change", () => {
    const TITLE_FOR_SET = "each single step agrees around the changes of $zone ($about)";

    it.each(CHANGE_SETS)(TITLE_FOR_SET, ({ zone, table, changes, coarse }) => {
        const model = oracleZone(zone, table);
        expect(model.changes.map(show)).toEqual(changes);
        const failures: string[] = [];
        let compared = 0;

        for (const change of model.changes) {
            const reach = sweepReach(model, change);
            const starts = sweepStarts(change, reach, coarse ? 5 : 10);
            const from = (starts[0] ?? change) - MINUTE;
            for (const [expression, ahead] of SWEEP_EXPRESSIONS) {
                const fields = parseCron(expression);
                // Every minute the oracle fires in the stretch the starts can reach.
                const firings = oracleOccurrences(
                    fields,
                    model,
                    from,
                    Number.MAX_SAFE_INTEGER,
                    2 * reach + ahead
                );
                let index = 0;
                for (const start of starts) {
                    while (index < firings.length && (firings[index] ?? 0) <= start) index++;
                    const expected = firings[index];
                    if (expected === undefined) {
                        failures.push(`"${expression}": no oracle firing after ${show(start)}`);
                        continue;
                    }
                    const found = nextCronOccurrence(fields, zone, start);
                    compared++;
                    if (found !== expected && failures.length < 25) {
                        failures.push(
                            `"${expression}" in ${zone} after ${show(start)}: ` +
                                `oracle ${show(expected)}, search ${show(found)}`
                        );
                    }
                }
            }
        }

        expect(failures).toEqual([]);
        expect(compared).toBeGreaterThan(
            changes.length * SWEEP_EXPRESSIONS.length * (coarse ? 14 : 28)
        );
    });
});

// ---------------------------------------------------------------------------
// 3. Invariants
// ---------------------------------------------------------------------------

describe("invariants", () => {
    const EXPRESSIONS = [
        "* * * * *",
        "*/15 * * * *",
        "0 * * * *",
        "30 2 * * *",
        "0 2,3 * * *",
        "30 1 * * *",
        "0 */2 * * *",
        "* 1-2 * * *",
        "0 0 1 * *",
        "30 2 * * 0",
    ];
    const ZONES = ["UTC", NEW_YORK, LONDON, LORD_HOWE, KOLKATA, AUCKLAND];
    const STARTS = [
        "2026-03-08 06:59:59.999",
        "2026-03-08 07:00",
        "2026-03-08 07:00:00.001",
        "2026-11-01 05:30",
        "2026-11-01 05:59:59.999",
        "2026-11-01 06:00",
        "2026-11-01 06:30",
        "2026-03-29 01:00",
        "2026-10-25 01:00",
        "2026-04-04 15:00",
        "2026-10-03 15:30",
        "2026-06-15 12:00",
        "2026-06-15 12:00:30.500",
        "2026-12-31 23:59:59.999",
    ];

    it("returns an instant strictly after the one given, on a whole minute", () => {
        const broken: string[] = [];
        for (const zone of ZONES) {
            for (const expression of EXPRESSIONS) {
                const fields = parseCron(expression);
                for (const start of STARTS) {
                    const found = nextCronOccurrence(fields, zone, utc(start));
                    if (found === null || found <= utc(start) || found % MINUTE !== 0) {
                        broken.push(`"${expression}" in ${zone} after ${start}: ${show(found)}`);
                    }
                }
            }
        }
        expect(broken).toEqual([]);
    });

    it("never returns the same instant again when searched from its own result", () => {
        const broken: string[] = [];
        for (const zone of ZONES) {
            for (const expression of EXPRESSIONS) {
                const fields = parseCron(expression);
                for (const start of ["2026-03-07 00:00", "2026-10-24 12:00"]) {
                    const found = occurrences(fields, zone, utc(start), 20);
                    if (found.length !== 20) {
                        broken.push(`"${expression}" in ${zone} after ${start}: stopped early`);
                    }
                    let previous = utc(start);
                    for (const occurrence of found) {
                        if (occurrence <= previous) {
                            broken.push(
                                `"${expression}" in ${zone}: ${show(occurrence)} ` +
                                    `does not follow ${show(previous)}`
                            );
                        }
                        previous = occurrence;
                    }
                }
            }
        }
        expect(broken).toEqual([]);
    });

    it("finds the first minute boundary after an instant with seconds", () => {
        expect(next("* * * * *", NEW_YORK, "2026-06-15 12:00:30.500")).toBe("2026-06-15 12:01");
        expect(next("*/5 * * * *", KOLKATA, "2026-06-15 12:02:30.500")).toBe("2026-06-15 12:05");
        expect(next("0 12 * * *", "UTC", "2026-06-15 12:00:00.001")).toBe("2026-06-16 12:00");
    });

    const NEVER = ["0 0 31 2 *", "0 0 30 2 *", "0 0 30,31 2 *", "0 0 31 4,6,9,11 *"];
    const NEVER_ZONES = ["UTC", NEW_YORK, KOLKATA, LORD_HOWE];

    it.each(NEVER)("returns null for %s in every zone", expression => {
        for (const zone of NEVER_ZONES) {
            expect(nextCronOccurrence(parseCron(expression), zone, utc("2026-01-01 00:00"))).toBe(
                null
            );
        }
    });

    // "null when the expression never fires": these two fire again, only not
    // soon. A day field that starts with * makes a day match BOTH fields, so
    // a date-and-weekday pair can come round less often than once in ten years.
    it("finds an occurrence more than ten years away rather than answering 'never'", () => {
        // */31 is the 1st; 1 February falls on a Monday in 2027 and next in 2038.
        expect(next("0 0 */31 2 1", "UTC", "2026-06-01 00:00")).toBe("2027-02-01 00:00");
        expect(next("0 0 */31 2 1", "UTC", "2027-02-01 00:00")).toBe("2038-02-01 00:00");
        // */7 is Sunday; 29 February falls on a Sunday in 2032 and next in 2060.
        expect(next("0 0 29 2 */7", "UTC", "2026-06-01 00:00")).toBe("2032-02-29 00:00");
        expect(next("0 0 29 2 */7", "UTC", "2032-02-29 00:00")).toBe("2060-02-29 00:00");
    });

    it("finds a leap day years ahead in a zone with clock changes", () => {
        const fields = parseCron("0 0 29 2 *");
        // Midnight EST is 05:00 UTC.
        expect(occurrences(fields, NEW_YORK, utc("2026-01-01 00:00"), 3).map(show)).toEqual([
            "2028-02-29 05:00",
            "2032-02-29 05:00",
            "2036-02-29 05:00",
        ]);
    });

    it("finds a yearly schedule across both of a year's clock changes", () => {
        // 1 July 09:00 EDT is 13:00 UTC; 1 January 09:00 EST is 14:00 UTC.
        expect(
            occurrences(parseCron("0 9 1 1,7 *"), NEW_YORK, utc("2026-01-02 00:00"), 4).map(show)
        ).toEqual(["2026-07-01 13:00", "2027-01-01 14:00", "2027-07-01 13:00", "2028-01-01 14:00"]);
    });
});
