/**
 * Tests for ./timezone.ts, written against its header comment.
 *
 * Instants are written in UTC ("2026-03-08 07:00"). The expected offsets and
 * change instants are the published 2026 rules for each zone, not values read
 * back from the module.
 */
import { describe, expect, it, vi } from "vitest";

import { InvalidScheduleError } from "../errors";
import {
    canonicalTimeZone,
    isFixedUtc,
    nextOffsetChange,
    offsetMs,
    type OffsetChange,
} from "./timezone";

// Building a formatter for every zone the runtime knows takes a moment on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const HOUR = 3_600_000;
const DAY = 86_400_000;

const NEW_YORK = "America/New_York";
const LONDON = "Europe/London";
const LORD_HOWE = "Australia/Lord_Howe";
const AUCKLAND = "Pacific/Auckland";

/** An instant written in UTC. Seconds are optional. */
function utc(text: string): number {
    const ms = Date.parse(`${text.replace(" ", "T")}Z`);
    if (Number.isNaN(ms)) throw new Error(`Bad instant literal "${text}"`);
    return ms;
}

/** Every change in `(from, until]`, each searched from the one before. */
function changesIn(zone: string, from: number, until: number): OffsetChange[] {
    const changes: OffsetChange[] = [];
    let cursor = from;
    for (;;) {
        const change = nextOffsetChange(zone, cursor, until);
        if (!change) return changes;
        changes.push(change);
        if (changes.length > 20) throw new Error(`More changes than any zone has in ${zone}`);
        cursor = change.at;
    }
}

// The four zones' changes in 2026.
const NEW_YORK_FORWARD: OffsetChange = {
    at: utc("2026-03-08 07:00"),
    before: -5 * HOUR,
    after: -4 * HOUR,
};
const NEW_YORK_BACK: OffsetChange = {
    at: utc("2026-11-01 06:00"),
    before: -4 * HOUR,
    after: -5 * HOUR,
};
const LONDON_FORWARD: OffsetChange = { at: utc("2026-03-29 01:00"), before: 0, after: HOUR };
const LONDON_BACK: OffsetChange = { at: utc("2026-10-25 01:00"), before: HOUR, after: 0 };
const LORD_HOWE_BACK: OffsetChange = {
    at: utc("2026-04-04 15:00"),
    before: 11 * HOUR,
    after: 10.5 * HOUR,
};
const LORD_HOWE_FORWARD: OffsetChange = {
    at: utc("2026-10-03 15:30"),
    before: 10.5 * HOUR,
    after: 11 * HOUR,
};
const AUCKLAND_BACK: OffsetChange = {
    at: utc("2026-04-04 14:00"),
    before: 13 * HOUR,
    after: 12 * HOUR,
};
const AUCKLAND_FORWARD: OffsetChange = {
    at: utc("2026-09-26 14:00"),
    before: 12 * HOUR,
    after: 13 * HOUR,
};

const YEAR_START = utc("2026-01-01 00:00");
const YEAR_END = utc("2027-01-01 00:00");

describe("offsetMs", () => {
    const KNOWN: [zone: string, instant: string, hours: number][] = [
        ["UTC", "2026-01-15 12:00", 0],
        ["UTC", "2026-07-15 12:00", 0],
        ["Etc/UTC", "2026-07-15 12:00", 0],
        ["Etc/GMT", "2026-07-15 12:00", 0],
        [NEW_YORK, "2026-01-15 12:00", -5],
        [NEW_YORK, "2026-07-15 12:00", -4],
        [LONDON, "2026-01-15 12:00", 0],
        [LONDON, "2026-07-15 12:00", 1],
        ["Asia/Kolkata", "2026-01-15 12:00", 5.5],
        ["Asia/Kolkata", "2026-07-15 12:00", 5.5],
        ["Asia/Kathmandu", "2026-01-15 12:00", 5.75],
        ["Asia/Kathmandu", "2026-07-15 12:00", 5.75],
        [LORD_HOWE, "2026-01-15 12:00", 11],
        [LORD_HOWE, "2026-07-15 12:00", 10.5],
        ["America/Sao_Paulo", "2026-01-15 12:00", -3],
        ["America/Sao_Paulo", "2026-07-15 12:00", -3],
        [AUCKLAND, "2026-01-15 12:00", 13],
        [AUCKLAND, "2026-07-15 12:00", 12],
        ["Pacific/Chatham", "2026-01-15 12:00", 13.75],
        ["Pacific/Chatham", "2026-07-15 12:00", 12.75],
    ];

    it.each(KNOWN)("%s at %s is %d hours from UTC", (zone, instant, hours) => {
        expect(offsetMs(zone, utc(instant))).toBe(hours * HOUR);
    });

    it("is right when the wall clock reads midnight", () => {
        // 05:00 UTC is 00:00 in New York in winter; 04:00 UTC in summer.
        expect(offsetMs(NEW_YORK, utc("2026-01-15 05:00"))).toBe(-5 * HOUR);
        expect(offsetMs(NEW_YORK, utc("2026-07-15 04:00"))).toBe(-4 * HOUR);
        expect(offsetMs("Asia/Kolkata", utc("2026-01-14 18:30"))).toBe(5.5 * HOUR);
    });

    it("is right when the local date is in another year than the UTC date", () => {
        // 01:00 on 1 January 2026 in Auckland; 21:00 on 31 December 2025 in New York.
        expect(offsetMs(AUCKLAND, utc("2025-12-31 12:00"))).toBe(13 * HOUR);
        expect(offsetMs(NEW_YORK, utc("2026-01-01 02:00"))).toBe(-5 * HOUR);
    });

    it("is exact for an instant that is not on a whole second", () => {
        expect(offsetMs(NEW_YORK, utc("2026-01-15 12:00:00.001"))).toBe(-5 * HOUR);
        expect(offsetMs(NEW_YORK, utc("2026-01-15 12:00:00.999"))).toBe(-5 * HOUR);
        expect(offsetMs(LORD_HOWE, utc("2026-07-15 12:34:56.789"))).toBe(10.5 * HOUR);
        expect(offsetMs("Asia/Kathmandu", utc("2026-07-15 23:59:59.999"))).toBe(5.75 * HOUR);
    });

    const SWITCHES: [zone: string, change: OffsetChange][] = [
        [NEW_YORK, NEW_YORK_FORWARD],
        [NEW_YORK, NEW_YORK_BACK],
        [LONDON, LONDON_FORWARD],
        [LONDON, LONDON_BACK],
        [LORD_HOWE, LORD_HOWE_BACK],
        [LORD_HOWE, LORD_HOWE_FORWARD],
        [AUCKLAND, AUCKLAND_BACK],
        [AUCKLAND, AUCKLAND_FORWARD],
    ];

    it.each(SWITCHES)("switches at the exact instant of a change in %s", (zone, change) => {
        expect(offsetMs(zone, change.at - HOUR)).toBe(change.before);
        expect(offsetMs(zone, change.at - 1)).toBe(change.before);
        expect(offsetMs(zone, change.at)).toBe(change.after);
        expect(offsetMs(zone, change.at + 1)).toBe(change.after);
        expect(offsetMs(zone, change.at + HOUR)).toBe(change.after);
    });
});

describe("nextOffsetChange", () => {
    it("finds New York's two changes in 2026", () => {
        expect(changesIn(NEW_YORK, YEAR_START, YEAR_END)).toEqual([
            NEW_YORK_FORWARD,
            NEW_YORK_BACK,
        ]);
    });

    it("finds London's two changes in 2026", () => {
        expect(changesIn(LONDON, YEAR_START, YEAR_END)).toEqual([LONDON_FORWARD, LONDON_BACK]);
    });

    it("finds Lord Howe's half-hour changes in 2026", () => {
        expect(changesIn(LORD_HOWE, YEAR_START, YEAR_END)).toEqual([
            LORD_HOWE_BACK,
            LORD_HOWE_FORWARD,
        ]);
    });

    it("finds Auckland's two changes in 2026", () => {
        expect(changesIn(AUCKLAND, YEAR_START, YEAR_END)).toEqual([
            AUCKLAND_BACK,
            AUCKLAND_FORWARD,
        ]);
    });

    // Changes that are not an hour on the hour: Apia skipped a whole day in
    // 2011, Casey moved three hours at 00:01 in 2020, Moncton changed at 00:01
    // until 2006, St John's keeps a half-hour offset.
    const UNUSUAL: [zone: string, from: string, until: string, change: OffsetChange][] = [
        [
            "Pacific/Apia",
            "2011-12-01 00:00",
            "2012-01-15 00:00",
            { at: utc("2011-12-30 10:00"), before: -10 * HOUR, after: 14 * HOUR },
        ],
        [
            "Antarctica/Casey",
            "2020-09-01 00:00",
            "2020-11-01 00:00",
            { at: utc("2020-10-03 16:01"), before: 8 * HOUR, after: 11 * HOUR },
        ],
        [
            "Antarctica/Casey",
            "2020-02-01 00:00",
            "2020-04-01 00:00",
            { at: utc("2020-03-07 16:00"), before: 11 * HOUR, after: 8 * HOUR },
        ],
        [
            "America/Moncton",
            "2006-10-01 00:00",
            "2006-12-01 00:00",
            { at: utc("2006-10-29 03:01"), before: -3 * HOUR, after: -4 * HOUR },
        ],
        [
            "America/St_Johns",
            "2026-01-01 00:00",
            "2026-06-01 00:00",
            { at: utc("2026-03-08 05:30"), before: -3.5 * HOUR, after: -2.5 * HOUR },
        ],
        [
            "Antarctica/Troll",
            "2026-01-01 00:00",
            "2026-06-01 00:00",
            { at: utc("2026-03-29 01:00"), before: 0, after: 2 * HOUR },
        ],
    ];

    it.each(UNUSUAL)(
        "finds the unusual change of %s between %s and %s",
        (zone, from, until, change) => {
            expect(nextOffsetChange(zone, utc(from), utc(until))).toEqual(change);
            expect(nextOffsetChange(zone, change.at - 1, change.at)).toEqual(change);
            expect(nextOffsetChange(zone, change.at, change.at + DAY)).toBeNull();
            expect(offsetMs(zone, change.at - 1)).toBe(change.before);
            expect(offsetMs(zone, change.at)).toBe(change.after);
        }
    );

    it("returns the first change only", () => {
        expect(nextOffsetChange(NEW_YORK, YEAR_START, YEAR_END)).toEqual(NEW_YORK_FORWARD);
        expect(nextOffsetChange(LONDON, YEAR_START, YEAR_END)).toEqual(LONDON_FORWARD);
    });

    it("reports the first instant at which the new offset applies", () => {
        for (const [zone, change] of [
            [NEW_YORK, NEW_YORK_FORWARD],
            [LONDON, LONDON_BACK],
            [LORD_HOWE, LORD_HOWE_FORWARD],
        ] as const) {
            const found = nextOffsetChange(zone, change.at - 3 * DAY, change.at + 3 * DAY);
            expect(found).toEqual(change);
            expect(offsetMs(zone, change.at)).toBe(change.after);
            expect(offsetMs(zone, change.at - 1)).toBe(change.before);
        }
    });

    it("includes a change exactly at the end of the span", () => {
        const { at } = NEW_YORK_FORWARD;
        expect(nextOffsetChange(NEW_YORK, at - 1, at)).toEqual(NEW_YORK_FORWARD);
        expect(nextOffsetChange(NEW_YORK, at - 10 * DAY, at)).toEqual(NEW_YORK_FORWARD);
        expect(nextOffsetChange(NEW_YORK, at - 10 * DAY, at - 1)).toBeNull();
    });

    it("excludes a change exactly at the start of the span", () => {
        const { at } = NEW_YORK_FORWARD;
        expect(nextOffsetChange(NEW_YORK, at, at + DAY)).toBeNull();
        expect(nextOffsetChange(NEW_YORK, at, YEAR_END)).toEqual(NEW_YORK_BACK);
        expect(nextOffsetChange(LONDON, LONDON_BACK.at, YEAR_END)).toBeNull();
    });

    it("finds a change inside a span much shorter than a day", () => {
        const { at } = LONDON_BACK;
        expect(nextOffsetChange(LONDON, at - 600_000, at + 600_000)).toEqual(LONDON_BACK);
        expect(nextOffsetChange(LONDON, at - 600_000, at - 1)).toBeNull();
        expect(nextOffsetChange(LONDON, at + 1, at + 600_000)).toBeNull();
    });

    it("finds a change in the last, partial day of a longer span", () => {
        const { at } = LORD_HOWE_FORWARD;
        expect(nextOffsetChange(LORD_HOWE, at - 2.5 * DAY, at + HOUR)).toEqual(LORD_HOWE_FORWARD);
        expect(nextOffsetChange(LORD_HOWE, at - 2.5 * DAY, at)).toEqual(LORD_HOWE_FORWARD);
        expect(nextOffsetChange(LORD_HOWE, at - 2.5 * DAY, at - 1)).toBeNull();
    });

    it("returns null when the offset is constant over the span", () => {
        expect(
            nextOffsetChange(NEW_YORK, utc("2026-04-01 00:00"), utc("2026-10-01 00:00"))
        ).toBeNull();
        expect(
            nextOffsetChange(LONDON, utc("2026-11-01 00:00"), utc("2027-03-01 00:00"))
        ).toBeNull();
        expect(nextOffsetChange("Asia/Kolkata", YEAR_START, YEAR_END)).toBeNull();
        expect(nextOffsetChange("America/Sao_Paulo", YEAR_START, YEAR_END)).toBeNull();
    });

    it.each(["UTC", "Etc/UTC", "Etc/GMT"])("returns null for %s", zone => {
        expect(nextOffsetChange(zone, YEAR_START, YEAR_END)).toBeNull();
        expect(nextOffsetChange(zone, utc("2000-01-01 00:00"), utc("2100-01-01 00:00"))).toBeNull();
    });

    it("returns null for an empty or backwards span", () => {
        const { at } = NEW_YORK_FORWARD;
        expect(nextOffsetChange(NEW_YORK, at, at)).toBeNull();
        expect(nextOffsetChange(NEW_YORK, at + DAY, at - DAY)).toBeNull();
        expect(nextOffsetChange(NEW_YORK, YEAR_END, YEAR_START)).toBeNull();
    });
});

describe("canonicalTimeZone", () => {
    const CANONICAL = [
        "UTC",
        NEW_YORK,
        LONDON,
        LORD_HOWE,
        AUCKLAND,
        "America/Sao_Paulo",
        "Africa/Cairo",
        "Etc/GMT+5",
    ];

    it.each(CANONICAL)("returns %s as it is", zone => {
        expect(canonicalTimeZone(zone)).toBe(zone);
    });

    // Intl may answer with an older spelling of these (Asia/Calcutta); what
    // matters is that the zone is accepted and is the same zone.
    const ACCEPTED: [zone: string, hours: number][] = [
        ["Asia/Kolkata", 5.5],
        ["Asia/Kathmandu", 5.75],
        ["US/Eastern", -5],
        ["Europe/Kyiv", 2],
    ];

    it.each(ACCEPTED)("accepts %s", (zone, hours) => {
        const canonical = canonicalTimeZone(zone);
        expect(canonical.length).toBeGreaterThan(0);
        expect(offsetMs(canonical, utc("2026-01-15 12:00"))).toBe(hours * HOUR);
    });

    it("fixes the case and trims the name", () => {
        expect(canonicalTimeZone("america/new_york")).toBe(NEW_YORK);
        expect(canonicalTimeZone("EUROPE/LONDON")).toBe(LONDON);
        expect(canonicalTimeZone("  Europe/London \n")).toBe(LONDON);
        expect(canonicalTimeZone("utc")).toBe("UTC");
    });

    it("accepts every zone the runtime lists", () => {
        const zones = Intl.supportedValuesOf("timeZone");
        expect(zones.length).toBeGreaterThan(300);
        const refused = zones.filter(zone => {
            try {
                return canonicalTimeZone(zone).length === 0;
            } catch {
                return true;
            }
        });
        expect(refused).toEqual([]);
    });

    // IANA names come in more shapes than Area/City: three levels, hyphens,
    // a sign inside the name, and the old one-word links.
    const OTHER_SHAPES = [
        "America/Argentina/Buenos_Aires",
        "America/Port-au-Prince",
        "Etc/GMT-14",
        "EST5EDT",
        "GMT0",
        "W-SU",
        "NZ-CHAT",
        "GB",
        "Cuba",
    ];

    it.each(OTHER_SHAPES)("accepts the IANA name %s", zone => {
        expect(canonicalTimeZone(zone).length).toBeGreaterThan(0);
    });

    const JUNK = [
        "",
        "   ",
        "Mars/Olympus",
        "Not a zone",
        "New York",
        "America/New_York!",
        "America/",
        "/",
        "UTC+1",
        "GMT+5",
        "25:00",
        "12345",
        "local",
        "Z",
        "A".repeat(65),
        `${NEW_YORK}/${"x".repeat(60)}`,
    ];

    it.each(JUNK)("throws InvalidScheduleError for %j", zone => {
        expect(() => canonicalTimeZone(zone)).toThrow(InvalidScheduleError);
    });

    // "throws when it is not an IANA zone": a bare UTC offset is not one.
    it.each(["+05:30", "-08:00", "+0530", "+05"])(
        "throws InvalidScheduleError for the offset %j, which is not an IANA zone",
        zone => {
            expect(() => canonicalTimeZone(zone)).toThrow(InvalidScheduleError);
        }
    );

    // Nor are the three-letter abbreviations Intl still takes from old Java:
    // none is an IANA name, and several are not the zone a person would mean
    // ("BST" is read as Bangladesh, "AST" as Alaska, "ART" as Egypt, "NST" as
    // New Zealand, "IST" as India).
    it.each(["BST", "IST", "PST", "AST", "ART", "NST"])(
        "throws InvalidScheduleError for the abbreviation %j, which is not an IANA zone",
        zone => {
            expect(() => canonicalTimeZone(zone)).toThrow(InvalidScheduleError);
        }
    );

    const NOT_TEXT: [label: string, value: unknown][] = [
        ["a number", 5],
        ["null", null],
        ["undefined", undefined],
        ["an object", { name: NEW_YORK }],
        ["an array", [NEW_YORK]],
    ];

    it.each(NOT_TEXT)("throws InvalidScheduleError for %s", (_label, value) => {
        expect(() => canonicalTimeZone(value as string)).toThrow(InvalidScheduleError);
    });

    it("names the timezone field on the error", () => {
        let caught: unknown;
        try {
            canonicalTimeZone("Mars/Olympus");
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(InvalidScheduleError);
        expect(caught).toMatchObject({ name: "InvalidScheduleError", field: "timezone" });
    });
});

describe("isFixedUtc", () => {
    it.each(["UTC", "Etc/UTC", "Etc/GMT"])("is true for %s", zone => {
        expect(isFixedUtc(zone)).toBe(true);
    });

    it.each([NEW_YORK, LONDON, LORD_HOWE, AUCKLAND])("is false for %s, which changes", zone => {
        expect(isFixedUtc(zone)).toBe(false);
    });
});
