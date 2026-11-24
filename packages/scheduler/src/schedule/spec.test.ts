/**
 * Tests for ./spec.ts, written against its header comment: validating a
 * schedule, and the slot arithmetic for one-time, interval and cron schedules.
 *
 * Instants are written in UTC ("2026-06-01 09:00").
 */
import { describe, expect, it, vi } from "vitest";

import { InvalidScheduleError } from "../errors";
import {
    DEFAULT_SCHEDULE_LIMITS,
    SLOT_COUNT_CAP,
    countSlots,
    firstSlot,
    firstSlotAtOrAfter,
    lastSlotAtOrBefore,
    nextSlot,
    parseSchedule,
    type Schedule,
    type ScheduleSpec,
} from "./spec";

// Walking a year of slots one by one takes a moment on a busy machine.
vi.setConfig({ testTimeout: 120_000 });

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const NEW_YORK = "America/New_York";
const LONDON = "Europe/London";
const LORD_HOWE = "Australia/Lord_Howe";
const KOLKATA = "Asia/Kolkata";

/** An instant written in UTC. Seconds are optional. */
function at(text: string): Date {
    const ms = Date.parse(`${text.replace(" ", "T")}Z`);
    if (Number.isNaN(ms)) throw new Error(`Bad instant literal "${text}"`);
    return new Date(ms);
}

/** The inverse of `at`; an instant that is not a whole minute shows in full. */
function show(date: Date | null): string {
    if (date === null) return "none";
    const iso = date.toISOString();
    return iso.endsWith(":00.000Z") ? iso.slice(0, 16).replace("T", " ") : iso;
}

function cron(expression: string, timezone?: string): Schedule {
    return parseSchedule({ kind: "cron", expression, timezone });
}

function every(seconds: number): Schedule {
    return parseSchedule({ kind: "interval", everySeconds: seconds });
}

function once(text: string): Schedule {
    return parseSchedule({ kind: "once", at: at(text) });
}

/** A value of the wrong type, as untyped input (JSON, a form) would deliver it. */
function untyped<T>(value: unknown): T {
    return value as T;
}

/** The field named by the InvalidScheduleError that `run` throws. */
function rejectedField(run: () => unknown): string | undefined {
    try {
        run();
    } catch (error) {
        if (error instanceof InvalidScheduleError) return error.field;
        throw error;
    }
    throw new Error("Expected an InvalidScheduleError, but nothing was thrown");
}

const hourly = every(3600);
const dailyNine = cron("0 9 * * *");

describe("parseSchedule: one-time", () => {
    it("accepts an instant", () => {
        expect(parseSchedule({ kind: "once", at: at("2026-06-01 09:00") })).toEqual({
            kind: "once",
            at: at("2026-06-01 09:00"),
        });
    });

    it("accepts an instant that is already past", () => {
        expect(parseSchedule({ kind: "once", at: at("2020-01-01 00:00") })).toEqual({
            kind: "once",
            at: at("2020-01-01 00:00"),
        });
    });

    const NOT_DATES: [label: string, value: unknown][] = [
        ["an invalid Date", new Date(NaN)],
        ["an ISO string", "2026-06-01T09:00:00Z"],
        ["epoch milliseconds", Date.UTC(2026, 5, 1, 9)],
        ["null", null],
        ["nothing", undefined],
        ["an object", { year: 2026 }],
    ];

    it.each(NOT_DATES)("rejects %s as the instant", (_label, value) => {
        expect(() => parseSchedule({ kind: "once", at: untyped<Date>(value) })).toThrow(
            InvalidScheduleError
        );
    });

    it.each(["2000-01-01 00:00", "2026-11-24 12:00", "2199-12-31 23:59:59.999"])(
        "accepts %s, inside 2000-2200",
        instant => {
            expect(parseSchedule({ kind: "once", at: at(instant) })).toEqual({
                kind: "once",
                at: at(instant),
            });
        }
    );

    it.each([
        "1999-12-31 23:59:59.999",
        "1970-01-01 00:00",
        "2201-01-01 00:00",
        "2500-06-01 00:00",
    ])("rejects %s, outside 2000-2200", instant => {
        expect(() => parseSchedule({ kind: "once", at: at(instant) })).toThrow(
            InvalidScheduleError
        );
    });
});

describe("parseSchedule: interval", () => {
    const { minIntervalSeconds, maxIntervalSeconds } = DEFAULT_SCHEDULE_LIMITS;

    it("accepts a whole number of seconds", () => {
        expect(parseSchedule({ kind: "interval", everySeconds: 3600 })).toEqual({
            kind: "interval",
            everySeconds: 3600,
        });
    });

    it("accepts the shortest and the longest interval the limits allow", () => {
        expect(parseSchedule({ kind: "interval", everySeconds: minIntervalSeconds })).toEqual({
            kind: "interval",
            everySeconds: minIntervalSeconds,
        });
        expect(parseSchedule({ kind: "interval", everySeconds: maxIntervalSeconds })).toEqual({
            kind: "interval",
            everySeconds: maxIntervalSeconds,
        });
    });

    it("rejects an interval one second outside the limits", () => {
        expect(() =>
            parseSchedule({ kind: "interval", everySeconds: minIntervalSeconds - 1 })
        ).toThrow(InvalidScheduleError);
        expect(() =>
            parseSchedule({ kind: "interval", everySeconds: maxIntervalSeconds + 1 })
        ).toThrow(InvalidScheduleError);
    });

    it.each([0, -1, -3600])("rejects %d seconds", seconds => {
        expect(() => parseSchedule({ kind: "interval", everySeconds: seconds })).toThrow(
            InvalidScheduleError
        );
    });

    const NOT_WHOLE: [label: string, value: unknown][] = [
        ["a fraction", 90.5],
        ["NaN", NaN],
        ["Infinity", Infinity],
        ["a numeric string", "3600"],
        ["null", null],
        ["nothing", undefined],
    ];

    it.each(NOT_WHOLE)("rejects %s as the interval", (_label, value) => {
        expect(() =>
            parseSchedule({ kind: "interval", everySeconds: untyped<number>(value) })
        ).toThrow(InvalidScheduleError);
    });

    it("applies the limits it is given instead of the defaults", () => {
        const limits = { minIntervalSeconds: 5, maxIntervalSeconds: 10 };
        expect(parseSchedule({ kind: "interval", everySeconds: 5 }, limits)).toEqual({
            kind: "interval",
            everySeconds: 5,
        });
        expect(parseSchedule({ kind: "interval", everySeconds: 10 }, limits)).toEqual({
            kind: "interval",
            everySeconds: 10,
        });
        expect(() => parseSchedule({ kind: "interval", everySeconds: 4 }, limits)).toThrow(
            InvalidScheduleError
        );
        expect(() => parseSchedule({ kind: "interval", everySeconds: 11 }, limits)).toThrow(
            InvalidScheduleError
        );
        // Fine by default, too long here.
        expect(() => parseSchedule({ kind: "interval", everySeconds: 3600 }, limits)).toThrow(
            InvalidScheduleError
        );
    });

    it("accepts a start instant and keeps only the interval", () => {
        expect(
            parseSchedule({ kind: "interval", everySeconds: 3600, startAt: at("2026-06-01 09:00") })
        ).toEqual({ kind: "interval", everySeconds: 3600 });
    });

    it("rejects a start instant that is not a valid date in 2000-2200", () => {
        expect(() =>
            parseSchedule({ kind: "interval", everySeconds: 3600, startAt: new Date(NaN) })
        ).toThrow(InvalidScheduleError);
        expect(() =>
            parseSchedule({ kind: "interval", everySeconds: 3600, startAt: at("1999-06-01 00:00") })
        ).toThrow(InvalidScheduleError);
        expect(() =>
            parseSchedule({ kind: "interval", everySeconds: 3600, startAt: at("2201-06-01 00:00") })
        ).toThrow(InvalidScheduleError);
        expect(() =>
            parseSchedule({
                kind: "interval",
                everySeconds: 3600,
                startAt: untyped<Date>("2026-06-01T09:00:00Z"),
            })
        ).toThrow(InvalidScheduleError);
    });
});

describe("parseSchedule: cron", () => {
    it("defaults the zone to UTC", () => {
        const schedule = parseSchedule({ kind: "cron", expression: "0 9 * * 1-5" });
        expect(schedule).toMatchObject({
            kind: "cron",
            expression: "0 9 * * 1-5",
            timezone: "UTC",
        });
    });

    it("keeps the zone it is given, canonicalized", () => {
        expect(cron("0 9 * * *", NEW_YORK)).toMatchObject({ kind: "cron", timezone: NEW_YORK });
        expect(cron("0 9 * * *", "europe/london")).toMatchObject({ timezone: LONDON });
        expect(cron("0 9 * * *", "  UTC ")).toMatchObject({ timezone: "UTC" });
    });

    it("normalizes the expression and carries its parsed fields", () => {
        const schedule = parseSchedule({ kind: "cron", expression: "  30   2 *\t* 1-5 " });
        if (schedule.kind !== "cron") throw new Error("Expected a cron schedule");
        expect(schedule.expression).toBe("30 2 * * 1-5");
        expect(schedule.fields.source).toBe("30 2 * * 1-5");
        expect(schedule.fields.minutes[30]).toBe(true);
        expect(schedule.fields.hours[2]).toBe(true);
        expect(schedule.fields.dayOfWeekRestricted).toBe(true);
        expect(schedule.fields.everyHour).toBe(false);
    });

    it("accepts a macro", () => {
        expect(parseSchedule({ kind: "cron", expression: "@daily" })).toMatchObject({
            kind: "cron",
            expression: "@daily",
            timezone: "UTC",
        });
    });

    it.each(["", "* * * *", "60 * * * *", "*/0 * * * *", "0 0 * * funday", "@reboot"])(
        "rejects the cron expression %j",
        expression => {
            expect(() => parseSchedule({ kind: "cron", expression })).toThrow(InvalidScheduleError);
        }
    );

    it("rejects a cron expression that is not text", () => {
        expect(() => parseSchedule({ kind: "cron", expression: untyped<string>(5) })).toThrow(
            InvalidScheduleError
        );
        expect(() => parseSchedule({ kind: "cron", expression: untyped<string>(null) })).toThrow(
            InvalidScheduleError
        );
        expect(() => parseSchedule(untyped<ScheduleSpec>({ kind: "cron" }))).toThrow(
            InvalidScheduleError
        );
    });

    it.each(["Mars/Olympus", "Not a zone", "", "   ", "UTC+1", "A".repeat(65)])(
        "rejects the zone %j",
        timezone => {
            expect(() =>
                parseSchedule({ kind: "cron", expression: "0 9 * * *", timezone })
            ).toThrow(InvalidScheduleError);
        }
    );

    // "throws InvalidScheduleError naming what is wrong": a zone that is not
    // text is the caller's mistake, exactly like an expression that is not text.
    const ZONES_NOT_TEXT: [label: string, value: unknown][] = [
        ["a number", 5],
        ["an object", { name: NEW_YORK }],
        ["a boolean", true],
    ];

    it.each(ZONES_NOT_TEXT)(
        "rejects %s as the zone with InvalidScheduleError",
        (_label, timezone) => {
            expect(() =>
                parseSchedule({
                    kind: "cron",
                    expression: "0 9 * * *",
                    timezone: untyped<string>(timezone),
                })
            ).toThrow(InvalidScheduleError);
        }
    );
});

describe("parseSchedule: what it refuses outright", () => {
    const NOT_SCHEDULES: [label: string, value: unknown][] = [
        ["null", null],
        ["nothing", undefined],
        ["a string", "0 9 * * *"],
        ["a number", 3600],
        ["an object with no kind", {}],
        ["an unknown kind", { kind: "weekly", day: 1 }],
        ["a kind in the wrong case", { kind: "Cron", expression: "0 9 * * *" }],
    ];

    it.each(NOT_SCHEDULES)("rejects %s", (_label, value) => {
        expect(() => parseSchedule(untyped<ScheduleSpec>(value))).toThrow(InvalidScheduleError);
    });

    it("names the part of the schedule that is wrong", () => {
        expect(rejectedField(() => parseSchedule({ kind: "once", at: new Date(NaN) }))).toBe("at");
        expect(
            rejectedField(() => parseSchedule({ kind: "once", at: at("1990-01-01 00:00") }))
        ).toBe("at");
        expect(rejectedField(() => parseSchedule({ kind: "interval", everySeconds: 1.5 }))).toBe(
            "everySeconds"
        );
        expect(rejectedField(() => parseSchedule({ kind: "interval", everySeconds: 1 }))).toBe(
            "everySeconds"
        );
        expect(
            rejectedField(() =>
                parseSchedule({ kind: "interval", everySeconds: 3600, startAt: new Date(NaN) })
            )
        ).toBe("startAt");
        expect(rejectedField(() => parseSchedule({ kind: "cron", expression: "61 * * * *" }))).toBe(
            "cron"
        );
        expect(
            rejectedField(() =>
                parseSchedule({ kind: "cron", expression: "0 9 * * *", timezone: "Mars/Olympus" })
            )
        ).toBe("timezone");
        expect(rejectedField(() => parseSchedule(untyped<ScheduleSpec>({ kind: "weekly" })))).toBe(
            "schedule"
        );
    });
});

describe("firstSlot", () => {
    const now = at("2026-06-01 12:00");

    it("is a one-time schedule's instant", () => {
        const spec: ScheduleSpec = { kind: "once", at: at("2026-06-05 09:00") };
        expect(firstSlot(parseSchedule(spec), spec, now)).toEqual(at("2026-06-05 09:00"));
    });

    it("is a one-time schedule's instant even when that is already past", () => {
        const spec: ScheduleSpec = { kind: "once", at: at("2026-05-20 09:00") };
        expect(firstSlot(parseSchedule(spec), spec, now)).toEqual(at("2026-05-20 09:00"));
    });

    it("is one interval from now when no start is given", () => {
        const spec: ScheduleSpec = { kind: "interval", everySeconds: 3600 };
        expect(firstSlot(parseSchedule(spec), spec, now)).toEqual(at("2026-06-01 13:00"));
        const odd: ScheduleSpec = { kind: "interval", everySeconds: 90 };
        expect(firstSlot(parseSchedule(odd), odd, at("2026-06-01 12:00:00.250"))).toEqual(
            at("2026-06-01 12:01:30.250")
        );
    });

    it("is the interval's start instant when one is given", () => {
        const spec: ScheduleSpec = {
            kind: "interval",
            everySeconds: 3600,
            startAt: at("2026-06-03 08:15"),
        };
        expect(firstSlot(parseSchedule(spec), spec, now)).toEqual(at("2026-06-03 08:15"));
    });

    it("is the next cron occurrence strictly after now", () => {
        const spec: ScheduleSpec = { kind: "cron", expression: "0 9 * * *" };
        const schedule = parseSchedule(spec);
        expect(firstSlot(schedule, spec, now)).toEqual(at("2026-06-02 09:00"));
        expect(firstSlot(schedule, spec, at("2026-06-01 08:59:59.999"))).toEqual(
            at("2026-06-01 09:00")
        );
        // Now is itself an occurrence: the first slot is the one after.
        expect(firstSlot(schedule, spec, at("2026-06-01 09:00"))).toEqual(at("2026-06-02 09:00"));
    });

    it("reads a cron schedule in its zone", () => {
        const spec: ScheduleSpec = { kind: "cron", expression: "0 9 * * *", timezone: NEW_YORK };
        // 09:00 EDT is 13:00 UTC.
        expect(firstSlot(parseSchedule(spec), spec, now)).toEqual(at("2026-06-01 13:00"));
        // The skipped 02:30 on 8 March fires at the jump, 07:00 UTC.
        const night: ScheduleSpec = { kind: "cron", expression: "30 2 * * *", timezone: NEW_YORK };
        expect(firstSlot(parseSchedule(night), night, at("2026-03-07 12:00"))).toEqual(
            at("2026-03-08 07:00")
        );
    });

    it("is null for a cron schedule that never fires", () => {
        const spec: ScheduleSpec = { kind: "cron", expression: "0 0 31 2 *" };
        expect(firstSlot(parseSchedule(spec), spec, now)).toBeNull();
    });
});

describe("nextSlot", () => {
    it("is null for a one-time schedule", () => {
        expect(nextSlot(once("2026-06-01 09:00"), at("2026-06-01 09:00"))).toBeNull();
    });

    it("is one interval after the slot", () => {
        expect(nextSlot(hourly, at("2026-06-01 09:00"))).toEqual(at("2026-06-01 10:00"));
        expect(nextSlot(every(90), at("2026-06-01 09:00:07.500"))).toEqual(
            at("2026-06-01 09:01:37.500")
        );
        expect(nextSlot(every(86_400), at("2026-12-31 18:00"))).toEqual(at("2027-01-01 18:00"));
    });

    it("is the next cron occurrence after the slot", () => {
        expect(nextSlot(dailyNine, at("2026-06-01 09:00"))).toEqual(at("2026-06-02 09:00"));
        expect(nextSlot(cron("0 9 * * 1-5"), at("2026-06-05 09:00"))).toEqual(
            at("2026-06-08 09:00")
        );
        expect(nextSlot(cron("0 9 * * *", KOLKATA), at("2026-06-01 03:30"))).toEqual(
            at("2026-06-02 03:30")
        );
    });

    it("follows the daylight-saving rules of the cron schedule's zone", () => {
        const night = cron("30 2 * * *", NEW_YORK);
        expect(nextSlot(night, at("2026-03-07 07:30"))).toEqual(at("2026-03-08 07:00"));
        expect(nextSlot(night, at("2026-03-08 07:00"))).toEqual(at("2026-03-09 06:30"));
        const early = cron("30 1 * * *", NEW_YORK);
        expect(nextSlot(early, at("2026-11-01 05:30"))).toEqual(at("2026-11-02 06:30"));
    });

    it("is null for a cron schedule with nothing ahead", () => {
        expect(nextSlot(cron("0 0 31 2 *"), at("2026-06-01 00:00"))).toBeNull();
    });
});

describe("firstSlotAtOrAfter", () => {
    it("is the slot itself when the instant is not after it", () => {
        const slot = at("2026-06-01 09:00");
        for (const schedule of [once("2026-06-01 09:00"), hourly, dailyNine]) {
            expect(firstSlotAtOrAfter(schedule, slot, slot)).toEqual(slot);
            expect(firstSlotAtOrAfter(schedule, slot, at("2026-06-01 08:00"))).toEqual(slot);
        }
    });

    it("is null for a one-time schedule once the instant is past its slot", () => {
        const schedule = once("2026-06-01 09:00");
        const slot = at("2026-06-01 09:00");
        expect(firstSlotAtOrAfter(schedule, slot, at("2026-06-01 09:00:00.001"))).toBeNull();
        expect(firstSlotAtOrAfter(schedule, slot, at("2026-06-02 09:00"))).toBeNull();
    });

    it("rounds up to the interval's next slot, counted from the given slot", () => {
        const slot = at("2026-06-01 09:10");
        expect(firstSlotAtOrAfter(hourly, slot, at("2026-06-01 09:10:00.001"))).toEqual(
            at("2026-06-01 10:10")
        );
        expect(firstSlotAtOrAfter(hourly, slot, at("2026-06-01 10:40"))).toEqual(
            at("2026-06-01 11:10")
        );
        // An instant that is itself a slot.
        expect(firstSlotAtOrAfter(hourly, slot, at("2026-06-01 11:10"))).toEqual(
            at("2026-06-01 11:10")
        );
        expect(firstSlotAtOrAfter(hourly, slot, at("2026-06-03 09:09:59.999"))).toEqual(
            at("2026-06-03 09:10")
        );
    });

    it("is the cron occurrence at the instant, or the next one after it", () => {
        const slot = at("2026-06-01 09:00");
        expect(firstSlotAtOrAfter(dailyNine, slot, at("2026-06-03 09:00"))).toEqual(
            at("2026-06-03 09:00")
        );
        expect(firstSlotAtOrAfter(dailyNine, slot, at("2026-06-03 09:00:00.001"))).toEqual(
            at("2026-06-04 09:00")
        );
        expect(firstSlotAtOrAfter(dailyNine, slot, at("2026-06-03 08:59:59.999"))).toEqual(
            at("2026-06-03 09:00")
        );
        expect(firstSlotAtOrAfter(dailyNine, slot, at("2026-06-01 09:00:00.001"))).toEqual(
            at("2026-06-02 09:00")
        );
    });

    it("counts the jump as the slot of a skipped time", () => {
        const night = cron("30 2 * * *", NEW_YORK);
        const slot = at("2026-03-07 07:30");
        expect(firstSlotAtOrAfter(night, slot, at("2026-03-08 06:00"))).toEqual(
            at("2026-03-08 07:00")
        );
        expect(firstSlotAtOrAfter(night, slot, at("2026-03-08 07:00"))).toEqual(
            at("2026-03-08 07:00")
        );
        expect(firstSlotAtOrAfter(night, slot, at("2026-03-08 07:00:00.001"))).toEqual(
            at("2026-03-09 06:30")
        );
    });

    it("does not count the second pass of a repeated time as a slot", () => {
        const early = cron("30 1 * * *", NEW_YORK);
        const slot = at("2026-10-31 05:30");
        expect(firstSlotAtOrAfter(early, slot, at("2026-11-01 05:30"))).toEqual(
            at("2026-11-01 05:30")
        );
        // From 06:00 UTC the wall clock reads 01:00 again; 06:30 UTC is the second 01:30.
        expect(firstSlotAtOrAfter(early, slot, at("2026-11-01 06:00"))).toEqual(
            at("2026-11-02 06:30")
        );
        expect(firstSlotAtOrAfter(early, slot, at("2026-11-01 06:30"))).toEqual(
            at("2026-11-02 06:30")
        );
    });
});

/** The last slot at or before `instant`, found the slow way: one slot at a time. */
function walkToLastSlot(schedule: Schedule, slot: Date, instant: Date): Date {
    let last = slot;
    for (let steps = 0; steps < 100_000; steps++) {
        const following = nextSlot(schedule, last);
        if (following === null || following.getTime() > instant.getTime()) return last;
        last = following;
    }
    throw new Error("Too many slots to walk");
}

describe("lastSlotAtOrBefore", () => {
    it("is the slot itself when the instant is not after it", () => {
        const slot = at("2026-06-01 09:00");
        for (const schedule of [once("2026-06-01 09:00"), hourly, dailyNine]) {
            expect(lastSlotAtOrBefore(schedule, slot, slot)).toEqual(slot);
            expect(lastSlotAtOrBefore(schedule, slot, at("2026-06-01 08:00"))).toEqual(slot);
        }
    });

    it("is a one-time schedule's slot however late the instant", () => {
        const schedule = once("2026-06-01 09:00");
        const slot = at("2026-06-01 09:00");
        expect(lastSlotAtOrBefore(schedule, slot, at("2026-06-01 11:00"))).toEqual(slot);
        expect(lastSlotAtOrBefore(schedule, slot, at("2030-01-01 00:00"))).toEqual(slot);
    });

    it("rounds down to the interval's latest slot, counted from the given slot", () => {
        const slot = at("2026-06-01 09:10");
        expect(lastSlotAtOrBefore(hourly, slot, at("2026-06-01 10:09:59.999"))).toEqual(slot);
        expect(lastSlotAtOrBefore(hourly, slot, at("2026-06-01 10:10"))).toEqual(
            at("2026-06-01 10:10")
        );
        expect(lastSlotAtOrBefore(hourly, slot, at("2026-06-01 14:40"))).toEqual(
            at("2026-06-01 14:10")
        );
        expect(lastSlotAtOrBefore(every(90), slot, at("2026-06-01 09:14:29.999"))).toEqual(
            at("2026-06-01 09:13")
        );
        expect(lastSlotAtOrBefore(every(86_400), slot, at("2027-06-01 09:09"))).toEqual(
            at("2027-05-31 09:10")
        );
    });

    interface CronCase {
        why: string;
        schedule: Schedule;
        slot: string;
        instant: string;
        expected: string;
    }

    const CRON_CASES: CronCase[] = [
        {
            why: "a year-long gap for a weekly schedule",
            schedule: cron("0 9 * * 1"),
            slot: "2026-01-05 09:00",
            instant: "2027-01-05 08:59",
            expected: "2027-01-04 09:00",
        },
        {
            why: "a gap spanning New York's spring-forward change",
            schedule: cron("30 2 * * *", NEW_YORK),
            slot: "2026-03-05 07:30",
            instant: "2026-03-10 12:00",
            expected: "2026-03-10 06:30",
        },
        {
            why: "the instant of the jump, where the skipped 02:30 fires",
            schedule: cron("30 2 * * *", NEW_YORK),
            slot: "2026-03-05 07:30",
            instant: "2026-03-08 07:00",
            expected: "2026-03-08 07:00",
        },
        {
            why: "one millisecond before the jump",
            schedule: cron("30 2 * * *", NEW_YORK),
            slot: "2026-03-05 07:30",
            instant: "2026-03-08 06:59:59.999",
            expected: "2026-03-07 07:30",
        },
        {
            why: "New York's repeated hour: the second 01:30 is not a slot",
            schedule: cron("30 1 * * *", NEW_YORK),
            slot: "2026-10-30 05:30",
            instant: "2026-11-01 06:45",
            expected: "2026-11-01 05:30",
        },
        {
            why: "the day after the repeated hour, a minute before 01:30 EST",
            schedule: cron("30 1 * * *", NEW_YORK),
            slot: "2026-10-30 05:30",
            instant: "2026-11-02 06:29",
            expected: "2026-11-01 05:30",
        },
        {
            why: "every quarter hour across London's autumn change",
            schedule: cron("*/15 * * * *", LONDON),
            slot: "2026-10-24 22:00",
            instant: "2026-10-25 03:07",
            expected: "2026-10-25 03:00",
        },
        {
            why: "hourly across Lord Howe's half-hour fall back",
            schedule: cron("0 * * * *", LORD_HOWE),
            slot: "2026-04-04 13:00",
            instant: "2026-04-04 15:20",
            expected: "2026-04-04 14:00",
        },
        {
            why: "monthly in a zone with a fixed offset",
            schedule: cron("0 0 1 * *", KOLKATA),
            slot: "2025-12-31 18:30",
            instant: "2026-07-15 00:00",
            expected: "2026-06-30 18:30",
        },
        {
            why: "a whole year of daily slots across both New York changes",
            schedule: cron("30 2 * * *", NEW_YORK),
            slot: "2026-01-01 07:30",
            instant: "2026-12-31 12:00",
            expected: "2026-12-31 07:30",
        },
        {
            why: "leap days, years apart",
            schedule: cron("0 0 29 2 *"),
            slot: "2024-02-29 00:00",
            instant: "2030-01-01 00:00",
            expected: "2028-02-29 00:00",
        },
        {
            why: "every minute, to an instant with seconds",
            schedule: cron("* * * * *"),
            slot: "2026-06-01 00:00",
            instant: "2026-06-01 03:25:45.678",
            expected: "2026-06-01 03:25",
        },
        {
            why: "an instant that is itself a slot",
            schedule: dailyNine,
            slot: "2026-06-01 09:00",
            instant: "2026-06-04 09:00",
            expected: "2026-06-04 09:00",
        },
        {
            why: "an instant that is the very next slot",
            schedule: dailyNine,
            slot: "2026-06-01 09:00",
            instant: "2026-06-02 09:00",
            expected: "2026-06-02 09:00",
        },
        {
            why: "an instant one millisecond after the very next slot",
            schedule: dailyNine,
            slot: "2026-06-01 09:00",
            instant: "2026-06-02 09:00:00.001",
            expected: "2026-06-02 09:00",
        },
        {
            why: "no later slot has passed yet",
            schedule: dailyNine,
            slot: "2026-06-01 09:00",
            instant: "2026-06-02 08:59:59.999",
            expected: "2026-06-01 09:00",
        },
    ];

    it.each(CRON_CASES)("cron: $why", ({ schedule, slot, instant, expected }) => {
        const found = lastSlotAtOrBefore(schedule, at(slot), at(instant));
        expect(show(found)).toBe(expected);
        expect(show(found)).toBe(show(walkToLastSlot(schedule, at(slot), at(instant))));
    });

    it("answers across a year of every-minute slots", () => {
        // 525,600 slots: found by bisection, not by walking them.
        const everyMinute = cron("* * * * *", NEW_YORK);
        const slot = at("2026-01-01 00:00");
        expect(show(lastSlotAtOrBefore(everyMinute, slot, at("2026-12-31 23:59:30")))).toBe(
            "2026-12-31 23:59"
        );
        expect(show(lastSlotAtOrBefore(everyMinute, slot, at("2026-03-08 07:00:00.001")))).toBe(
            "2026-03-08 07:00"
        );
        expect(show(lastSlotAtOrBefore(everyMinute, slot, at("2026-11-01 06:00:59.999")))).toBe(
            "2026-11-01 06:00"
        );
    });

    it("brackets any instant together with firstSlotAtOrAfter", () => {
        const schedules = [
            cron("30 2 * * *", NEW_YORK),
            cron("30 1 * * *", NEW_YORK),
            cron("0 */2 * * *", NEW_YORK),
            cron("*/15 * * * *", NEW_YORK),
        ];
        // Around both New York changes of 2026, every 3 h 7 min.
        const windows = [
            [at("2026-03-06 00:00"), at("2026-03-10 00:00")],
            [at("2026-10-30 00:00"), at("2026-11-03 00:00")],
        ] as const;
        const broken: string[] = [];
        for (const schedule of schedules) {
            if (schedule.kind !== "cron") throw new Error("Expected a cron schedule");
            for (const [from, until] of windows) {
                const slot = nextSlot(schedule, new Date(from.getTime() - DAY));
                if (slot === null) throw new Error("The schedule has no slot to start from");
                for (let ms = from.getTime(); ms < until.getTime(); ms += 3 * HOUR + 7 * MINUTE) {
                    const instant = new Date(ms);
                    const last = lastSlotAtOrBefore(schedule, slot, instant);
                    const first = firstSlotAtOrAfter(schedule, slot, instant);
                    const following = nextSlot(schedule, last);
                    const consistent =
                        first !== null &&
                        last.getTime() <= ms &&
                        first.getTime() >= ms &&
                        (first.getTime() === ms
                            ? last.getTime() === ms
                            : following !== null && following.getTime() === first.getTime());
                    if (!consistent) {
                        broken.push(
                            `${schedule.expression} at ${show(instant)}: ` +
                                `last ${show(last)}, first ${show(first)}`
                        );
                    }
                }
            }
        }
        expect(broken).toEqual([]);
    });
});

describe("countSlots", () => {
    it("counts a one-time schedule's single slot", () => {
        const schedule = once("2026-06-01 09:00");
        const slot = at("2026-06-01 09:00");
        expect(countSlots(schedule, slot, at("2026-06-01 09:00:00.001"))).toBe(1);
        expect(countSlots(schedule, slot, at("2030-01-01 00:00"))).toBe(1);
        expect(countSlots(schedule, slot, at("2030-01-01 00:00"), { inclusive: true })).toBe(1);
    });

    it("leaves the end out unless told to include it", () => {
        const slot = at("2026-06-01 09:00");
        for (const schedule of [once("2026-06-01 09:00"), hourly, dailyNine]) {
            expect(countSlots(schedule, slot, slot)).toBe(0);
            expect(countSlots(schedule, slot, slot, { inclusive: false })).toBe(0);
            expect(countSlots(schedule, slot, slot, { inclusive: true })).toBe(1);
        }
    });

    it("counts nothing when the end is before the slot", () => {
        const slot = at("2026-06-01 09:00");
        const before = at("2026-06-01 08:00");
        for (const schedule of [once("2026-06-01 09:00"), hourly, dailyNine]) {
            expect(countSlots(schedule, slot, before)).toBe(0);
            expect(countSlots(schedule, slot, before, { inclusive: true })).toBe(0);
        }
    });

    it("counts an interval's slots", () => {
        const slot = at("2026-06-01 00:00");
        // An end that is itself a slot: left out, or included.
        expect(countSlots(hourly, slot, at("2026-06-01 05:00"))).toBe(5);
        expect(countSlots(hourly, slot, at("2026-06-01 05:00"), { inclusive: true })).toBe(6);
        // An end between slots: the same either way.
        expect(countSlots(hourly, slot, at("2026-06-01 05:30"))).toBe(6);
        expect(countSlots(hourly, slot, at("2026-06-01 05:30"), { inclusive: true })).toBe(6);
        // Just after the slot, and just before the next.
        expect(countSlots(hourly, slot, at("2026-06-01 00:00:00.001"))).toBe(1);
        expect(countSlots(hourly, slot, at("2026-06-01 00:59:59.999"))).toBe(1);
        expect(countSlots(hourly, slot, at("2026-06-01 01:00"))).toBe(1);
        expect(countSlots(hourly, slot, at("2026-06-01 01:00:00.001"))).toBe(2);
    });

    it("counts a cron schedule's slots", () => {
        const slot = at("2026-06-01 09:00");
        expect(countSlots(dailyNine, slot, at("2026-06-04 09:00"))).toBe(3);
        expect(countSlots(dailyNine, slot, at("2026-06-04 09:00"), { inclusive: true })).toBe(4);
        expect(countSlots(dailyNine, slot, at("2026-06-04 10:00"))).toBe(4);
        expect(countSlots(dailyNine, slot, at("2026-06-04 10:00"), { inclusive: true })).toBe(4);
        expect(countSlots(dailyNine, slot, at("2026-06-01 09:00:00.001"))).toBe(1);
        expect(countSlots(dailyNine, slot, at("2026-06-02 09:00"))).toBe(1);
        expect(countSlots(dailyNine, slot, at("2026-06-02 09:00:00.001"))).toBe(2);
    });

    it("counts the slots a clock change merges or repeats as the schedule fires them", () => {
        // 0 2,3 * * * in New York: on 8 March the skipped 02:00 and 03:00 EDT are one slot.
        const merged = cron("0 2,3 * * *", NEW_YORK);
        // 7 March 07:00 and 08:00, 8 March 07:00, 9 March 06:00 and 07:00 (UTC).
        expect(countSlots(merged, at("2026-03-07 07:00"), at("2026-03-09 08:00"))).toBe(5);

        // Hourly on 1 November: 04:00 to 08:00 UTC is five slots, 01:00 on the wall twice.
        const hourlyCron = cron("0 * * * *", NEW_YORK);
        expect(
            countSlots(hourlyCron, at("2026-11-01 04:00"), at("2026-11-01 08:00"), {
                inclusive: true,
            })
        ).toBe(5);

        // 30 1 * * *: the second 01:30 on 1 November is not a slot.
        const early = cron("30 1 * * *", NEW_YORK);
        expect(countSlots(early, at("2026-10-31 05:30"), at("2026-11-02 06:30"))).toBe(2);
        expect(
            countSlots(early, at("2026-10-31 05:30"), at("2026-11-02 06:30"), { inclusive: true })
        ).toBe(3);
    });

    it("stops counting an every-minute cron schedule at the cap", () => {
        const everyMinute = cron("* * * * *");
        const slot = at("2026-06-01 00:00");
        const thirtyDays = new Date(slot.getTime() + 30 * DAY);
        expect(30 * 24 * 60).toBeGreaterThan(SLOT_COUNT_CAP);
        expect(countSlots(everyMinute, slot, thirtyDays)).toBe(SLOT_COUNT_CAP);
        expect(countSlots(everyMinute, slot, thirtyDays, { inclusive: true })).toBe(SLOT_COUNT_CAP);
    });

    it("counts exactly up to the cap", () => {
        const everyMinute = cron("* * * * *");
        const slot = at("2026-06-01 00:00");
        const end = (minutes: number) => new Date(slot.getTime() + minutes * MINUTE);
        expect(countSlots(everyMinute, slot, end(SLOT_COUNT_CAP - 1))).toBe(SLOT_COUNT_CAP - 1);
        expect(countSlots(everyMinute, slot, end(SLOT_COUNT_CAP - 1), { inclusive: true })).toBe(
            SLOT_COUNT_CAP
        );
        expect(countSlots(everyMinute, slot, end(SLOT_COUNT_CAP))).toBe(SLOT_COUNT_CAP);
        expect(countSlots(everyMinute, slot, end(SLOT_COUNT_CAP), { inclusive: true })).toBe(
            SLOT_COUNT_CAP
        );
    });

    it("stops counting an interval's slots at the cap", () => {
        const everyMinute = every(60);
        const slot = at("2026-06-01 00:00");
        const thirtyDays = new Date(slot.getTime() + 30 * DAY);
        expect(countSlots(everyMinute, slot, thirtyDays)).toBe(SLOT_COUNT_CAP);
        expect(countSlots(everyMinute, slot, thirtyDays, { inclusive: true })).toBe(SLOT_COUNT_CAP);
        const justUnder = new Date(slot.getTime() + (SLOT_COUNT_CAP - 1) * MINUTE);
        expect(countSlots(everyMinute, slot, justUnder)).toBe(SLOT_COUNT_CAP - 1);
        expect(countSlots(everyMinute, slot, justUnder, { inclusive: true })).toBe(SLOT_COUNT_CAP);
    });
});
