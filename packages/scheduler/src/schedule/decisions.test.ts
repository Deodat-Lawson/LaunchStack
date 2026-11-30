/**
 * Choices the schedule code makes on purpose, pinned.
 *
 * Each block is a place where more than one reading was defensible. The code
 * picks one and says why next to it; these tests keep it picked.
 */
import { describe, expect, it } from "vitest";

import { InvalidScheduleError } from "../errors";
import { CRON_HORIZON_MS, parseCron } from "./cron";
import { nextCronOccurrence } from "./cron-next";
import { decideSlot } from "./misfire";
import { firstSlot, parseSchedule, type ScheduleSpec } from "./spec";
import { canonicalTimeZone } from "./timezone";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const utc = (iso: string) => new Date(`${iso}Z`);
const days = (expression: string) =>
    parseCron(expression)
        .daysOfWeek.map((allowed, day) => (allowed ? day : -1))
        .filter(day => day >= 0);

describe("time zone names: IANA names only, spelled as the caller wrote them", () => {
    it("takes every zone the runtime lists, unchanged", () => {
        const listed = Intl.supportedValuesOf("timeZone");
        expect(listed.length).toBeGreaterThan(300);
        for (const name of listed) expect(canonicalTimeZone(name)).toBe(name);
    });

    it("keeps the caller's spelling where Intl would swap in an older one", () => {
        // Intl answers Asia/Calcutta, Europe/Kiev and America/Buenos_Aires for these.
        for (const name of [
            "Asia/Kolkata",
            "Europe/Kyiv",
            "America/Argentina/Buenos_Aires",
            "US/Eastern",
            "Etc/UTC",
            "Etc/GMT+5",
        ]) {
            expect(canonicalTimeZone(name)).toBe(name);
        }
    });

    it("corrects letter case and trims", () => {
        expect(canonicalTimeZone("europe/london")).toBe("Europe/London");
        expect(canonicalTimeZone("AMERICA/NEW_YORK")).toBe("America/New_York");
        expect(canonicalTimeZone("utc")).toBe("UTC");
        expect(canonicalTimeZone("gb")).toBe("GB");
        expect(canonicalTimeZone("est5edt")).toBe("EST5EDT");
        expect(canonicalTimeZone("  Europe/Paris ")).toBe("Europe/Paris");
    });

    it.each([
        // Abbreviations Intl resolves, to places their letters do not suggest.
        "BST",
        "IST",
        "PST",
        "CST",
        "JST",
        "ECT",
        "AST",
        "ART",
        "NST",
        // A family that is not in the IANA database.
        "SystemV/AST4ADT",
        "SystemV/EST5EDT",
        // Offsets: accepted by some Node versions and not by others.
        "+05:30",
        "-08:00",
        "UTC+2",
        // Not zones at all.
        "Europe",
        "Europe/",
        "/London",
        "Europe/Atlantis",
        "Mars/Olympus_Mons",
        "",
        "   ",
    ])("refuses %j", name => {
        expect(() => canonicalTimeZone(name)).toThrow(InvalidScheduleError);
        expect(() =>
            parseSchedule({ kind: "cron", expression: "0 9 * * *", timezone: name })
        ).toThrow(/is not an IANA time zone/);
    });

    it("a schedule means the zone that was written", () => {
        // 09:00 in India is 03:30 UTC, whichever spelling names it.
        for (const timezone of ["Asia/Kolkata", "Asia/Calcutta", "asia/kolkata"]) {
            const spec: ScheduleSpec = { kind: "cron", expression: "0 9 * * *", timezone };
            expect(firstSlot(parseSchedule(spec), spec, utc("2026-07-01T00:00:00"))).toEqual(
                utc("2026-07-01T03:30:00")
            );
        }
    });
});

describe("a weekday range may end on Sunday, however Sunday is written", () => {
    it("fri-sun, 5-7 and 5-0 are the same three days", () => {
        expect(days("0 9 * * fri-sun")).toEqual([0, 5, 6]);
        expect(days("0 9 * * 5-7")).toEqual([0, 5, 6]);
        expect(days("0 9 * * 5-0")).toEqual([0, 5, 6]);
        expect(days("0 9 * * FRI-SUN")).toEqual([0, 5, 6]);
    });

    it("mon-sun is the whole week, sat-sun the weekend", () => {
        expect(days("0 9 * * mon-sun")).toEqual([0, 1, 2, 3, 4, 5, 6]);
        expect(days("0 9 * * sat-sun")).toEqual([0, 6]);
        expect(days("0 9 * * 1-0")).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });

    it("a range that starts on Sunday still starts the week", () => {
        expect(days("0 9 * * sun-tue")).toEqual([0, 1, 2]);
        expect(days("0 9 * * sun-sun")).toEqual([0]);
        expect(days("0 9 * * 0-0")).toEqual([0]);
        expect(days("0 9 * * 7-7")).toEqual([0]);
    });

    it("a step counts from the range's first day", () => {
        // Friday, then two days on: Sunday.
        expect(days("0 9 * * fri-sun/2")).toEqual([0, 5]);
    });

    it("other backwards ranges are still refused", () => {
        for (const expression of ["0 9 * * wed-mon", "0 9 * * 5-3", "0 9 * * sat-fri"]) {
            expect(() => parseCron(expression)).toThrow(/runs backwards/);
        }
        // Only the weekday field has a Sunday to end on.
        expect(() => parseCron("0 9 * 12-1 *")).toThrow(/runs backwards/);
        expect(() => parseCron("0 22-0 * * *")).toThrow(/runs backwards/);
    });
});

describe("an expression that fires at all is found, however rarely", () => {
    // "*/7" on the weekday field is Sunday, and a field that starts with "*"
    // must match as well as the date: 29 February when it is a Sunday.
    const leapSunday = parseCron("0 0 29 2 */7");

    it("finds the longest gap there is: 29 February on a Sunday, 2088 to 2128", () => {
        expect(utc("2088-02-29T00:00:00").getUTCDay()).toBe(0);
        expect(utc("2128-02-29T00:00:00").getUTCDay()).toBe(0);
        expect(nextCronOccurrence(leapSunday, "UTC", utc("2088-02-29T00:00:00").getTime())).toBe(
            utc("2128-02-29T00:00:00").getTime()
        );
    });

    it("finds it in a zone with daylight saving too", () => {
        // Midnight in New York in February is 05:00 UTC.
        expect(
            nextCronOccurrence(leapSunday, "America/New_York", utc("2088-02-29T05:00:00").getTime())
        ).toBe(utc("2128-02-29T05:00:00").getTime());
    });

    it("looks further ahead than that gap", () => {
        expect(CRON_HORIZON_MS).toBeGreaterThan(40 * 366 * DAY);
    });

    it("still says never for a date that does not exist", () => {
        for (const expression of ["0 0 30 2 *", "0 0 31 2 *", "0 0 31 4,6,9,11 *"]) {
            const fields = parseCron(expression);
            expect(nextCronOccurrence(fields, "UTC", utc("2026-01-01T00:00:00").getTime())).toBe(
                null
            );
            expect(
                nextCronOccurrence(fields, "Europe/London", utc("2026-01-01T00:00:00").getTime())
            ).toBe(null);
        }
    });
});

describe("a recurring schedule starts now, not in the past", () => {
    const hourlyFrom = (startAt: string): ScheduleSpec => ({
        kind: "interval",
        everySeconds: 3600,
        startAt: utc(startAt),
    });

    it("a start long past only fixes where the slots fall", () => {
        const spec = hourlyFrom("2025-01-01T00:17:00");
        expect(firstSlot(parseSchedule(spec), spec, utc("2026-06-01T12:20:00"))).toEqual(
            utc("2026-06-01T13:17:00")
        );
        expect(firstSlot(parseSchedule(spec), spec, utc("2026-06-01T12:10:00"))).toEqual(
            utc("2026-06-01T12:17:00")
        );
    });

    it("a slot that falls exactly on now is the first one", () => {
        const spec = hourlyFrom("2026-06-01T09:00:00");
        expect(firstSlot(parseSchedule(spec), spec, utc("2026-06-01T12:00:00"))).toEqual(
            utc("2026-06-01T12:00:00")
        );
        expect(firstSlot(parseSchedule(spec), spec, utc("2026-06-01T12:00:00.001"))).toEqual(
            utc("2026-06-01T13:00:00")
        );
    });

    it("a start still to come is the first slot", () => {
        const spec = hourlyFrom("2026-06-03T08:15:00");
        expect(firstSlot(parseSchedule(spec), spec, utc("2026-06-01T12:00:00"))).toEqual(
            utc("2026-06-03T08:15:00")
        );
    });

    it("so a new job never begins with slots to catch up on", () => {
        const spec = hourlyFrom("2025-01-01T00:00:00");
        const schedule = parseSchedule(spec);
        const created = utc("2026-06-01T12:20:00");
        const slot = firstSlot(schedule, spec, created)!;
        // The tick reaches the slot a few seconds after it comes round.
        const now = new Date(slot.getTime() + 5000);
        for (const policy of ["run_late", "catch_up_once", "skip"] as const) {
            expect(decideSlot({ schedule, slot, now, policy, graceMs: MINUTE })).toEqual({
                action: "run",
                scheduledInstant: slot,
                trigger: "schedule",
                missedSlots: 0,
                nextRunAt: new Date(slot.getTime() + HOUR),
            });
        }
    });
});

describe("catch_up_once: a run that stands for missed slots is a catch-up", () => {
    it("even when its own slot has only just come round", () => {
        const schedule = parseSchedule({ kind: "interval", everySeconds: 3600 });
        // 09:00 was missed; it is now 12:00:30, inside the grace of the 12:00 slot.
        const decision = decideSlot({
            schedule,
            slot: utc("2026-06-01T09:00:00"),
            now: utc("2026-06-01T12:00:30"),
            policy: "catch_up_once",
            graceMs: MINUTE,
        });
        expect(decision).toEqual({
            action: "run",
            scheduledInstant: utc("2026-06-01T12:00:00"),
            trigger: "catch_up",
            // 09:00, 10:00 and 11:00.
            missedSlots: 3,
            nextRunAt: utc("2026-06-01T13:00:00"),
        });
    });
});

describe("the dates the service schedules against: 2000 to 2200, both ends included", () => {
    const once = (at: Date) => parseSchedule({ kind: "once", at });

    it("takes the first and the last instant", () => {
        expect(once(utc("2000-01-01T00:00:00")).kind).toBe("once");
        expect(once(utc("2200-01-01T00:00:00")).kind).toBe("once");
    });

    it("refuses one millisecond either side", () => {
        expect(() => once(utc("1999-12-31T23:59:59.999"))).toThrow(/between 2000 and 2200/);
        expect(() => once(utc("2200-01-01T00:00:00.001"))).toThrow(/between 2000 and 2200/);
    });
});
