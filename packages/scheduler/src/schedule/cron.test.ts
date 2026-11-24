/**
 * Tests for ./cron.ts, written against its header comment: the five-field
 * syntax, the day-of-month / day-of-week rule, and the wall-clock search.
 *
 * Wall-clock readings are written "2026-06-15 14:30" and turned into the
 * module's "local milliseconds" (the reading encoded as if it were UTC).
 */
import { describe, expect, it, vi } from "vitest";

import { InvalidScheduleError } from "../errors";
import { MAX_CRON_LENGTH, matchesLocal, nextLocalMatch, parseCron, type CronFields } from "./cron";

// The minute-by-minute cross-checks take a moment on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const MINUTE = 60_000;
const DAY = 86_400_000;

/** A wall-clock reading as local milliseconds. Seconds are optional. */
function wall(text: string): number {
    const ms = Date.parse(`${text.replace(" ", "T")}Z`);
    if (Number.isNaN(ms)) throw new Error(`Bad wall-clock literal "${text}"`);
    return ms;
}

/** The inverse of `wall`; a reading that is not a whole minute shows in full. */
function show(localMs: number | null): string {
    if (localMs === null) return "never";
    const iso = new Date(localMs).toISOString();
    return iso.endsWith(":00.000Z") ? iso.slice(0, 16).replace("T", " ") : iso;
}

/** The values a parsed field allows, ascending. */
function allowed(flags: readonly boolean[]): number[] {
    const values: number[] = [];
    flags.forEach((on, value) => {
        if (on) values.push(value);
    });
    return values;
}

function span(from: number, to: number, step = 1): number[] {
    const values: number[] = [];
    for (let value = from; value <= to; value += step) values.push(value);
    return values;
}

/** Every field's allowed values, to compare a parse with a hand-written expectation. */
function shape(expression: string) {
    const fields = parseCron(expression);
    return {
        minutes: allowed(fields.minutes),
        hours: allowed(fields.hours),
        daysOfMonth: allowed(fields.daysOfMonth),
        months: allowed(fields.months),
        daysOfWeek: allowed(fields.daysOfWeek),
    };
}

/** Everything a parse decides, without the text it came from. */
function meaning(fields: CronFields) {
    return {
        minutes: fields.minutes,
        hours: fields.hours,
        daysOfMonth: fields.daysOfMonth,
        months: fields.months,
        daysOfWeek: fields.daysOfWeek,
        dayOfMonthRestricted: fields.dayOfMonthRestricted,
        dayOfWeekRestricted: fields.dayOfWeekRestricted,
        everyHour: fields.everyHour,
    };
}

function matches(expression: string, reading: string): boolean {
    return matchesLocal(parseCron(expression), wall(reading));
}

/** The first `count` matches strictly after `after`, each searched from the one before. */
function following(expression: string, after: string, count: number): string[] {
    const fields = parseCron(expression);
    const found: string[] = [];
    let cursor = wall(after);
    for (let i = 0; i < count; i++) {
        const next = nextLocalMatch(fields, cursor);
        found.push(show(next));
        if (next === null) break;
        cursor = next;
    }
    return found;
}

describe("parseCron: field syntax", () => {
    it("reads * as every value of the field", () => {
        expect(shape("* * * * *")).toEqual({
            minutes: span(0, 59),
            hours: span(0, 23),
            daysOfMonth: span(1, 31),
            months: span(1, 12),
            daysOfWeek: span(0, 6),
        });
    });

    it("reads a single value", () => {
        expect(shape("5 4 3 2 1")).toEqual({
            minutes: [5],
            hours: [4],
            daysOfMonth: [3],
            months: [2],
            daysOfWeek: [1],
        });
    });

    it("accepts the lowest and highest value of every field", () => {
        expect(shape("0 0 1 1 0")).toEqual({
            minutes: [0],
            hours: [0],
            daysOfMonth: [1],
            months: [1],
            daysOfWeek: [0],
        });
        expect(shape("59 23 31 12 6")).toEqual({
            minutes: [59],
            hours: [23],
            daysOfMonth: [31],
            months: [12],
            daysOfWeek: [6],
        });
    });

    it("reads a list", () => {
        expect(shape("0,15,30,45 6,18 1,15 3,6,9,12 1,3,5")).toEqual({
            minutes: [0, 15, 30, 45],
            hours: [6, 18],
            daysOfMonth: [1, 15],
            months: [3, 6, 9, 12],
            daysOfWeek: [1, 3, 5],
        });
    });

    it("reads a list in any order, with repeats", () => {
        expect(allowed(parseCron("45,0,30,0 * * * *").minutes)).toEqual([0, 30, 45]);
    });

    it("reads a range, ends included", () => {
        expect(shape("10-15 9-17 1-7 6-8 1-5")).toEqual({
            minutes: span(10, 15),
            hours: span(9, 17),
            daysOfMonth: span(1, 7),
            months: [6, 7, 8],
            daysOfWeek: span(1, 5),
        });
        expect(allowed(parseCron("5-5 * * * *").minutes)).toEqual([5]);
    });

    it("reads a step after *, counted from the field's lowest value", () => {
        expect(shape("*/15 */6 */10 */3 */2")).toEqual({
            minutes: [0, 15, 30, 45],
            hours: [0, 6, 12, 18],
            daysOfMonth: [1, 11, 21, 31],
            months: [1, 4, 7, 10],
            daysOfWeek: [0, 2, 4, 6],
        });
    });

    it("reads a step after a range, counted from the start of the range", () => {
        expect(shape("10-40/10 8-18/5 1-15/7 2-11/3 1-5/2")).toEqual({
            minutes: [10, 20, 30, 40],
            hours: [8, 13, 18],
            daysOfMonth: [1, 8, 15],
            months: [2, 5, 8, 11],
            daysOfWeek: [1, 3, 5],
        });
    });

    it("reads a step after a value as 'from there to the field's maximum'", () => {
        expect(shape("5/20 3/7 10/10 6/3 2/2")).toEqual({
            minutes: [5, 25, 45],
            hours: [3, 10, 17],
            daysOfMonth: [10, 20, 30],
            months: [6, 9, 12],
            daysOfWeek: [2, 4, 6],
        });
    });

    it("reads a bare value as just itself, not as an open range", () => {
        expect(allowed(parseCron("5 * * * *").minutes)).toEqual([5]);
        expect(allowed(parseCron("* 3 * * *").hours)).toEqual([3]);
    });

    it("mixes values, ranges and steps in one list", () => {
        expect(allowed(parseCron("0-10/5,30,45-59/7 * * * *").minutes)).toEqual([
            0, 5, 10, 30, 45, 52, 59,
        ]);
    });

    it("indexes each flag array by value", () => {
        const fields = parseCron("30 14 15 6 3");
        expect(fields.minutes[30]).toBe(true);
        expect(fields.minutes[29]).toBe(false);
        expect(fields.hours[14]).toBe(true);
        expect(fields.hours[0]).toBe(false);
        expect(fields.daysOfMonth[15]).toBe(true);
        expect(fields.daysOfMonth[1]).toBe(false);
        expect(fields.months[6]).toBe(true);
        expect(fields.months[12]).toBe(false);
        expect(fields.daysOfWeek[3]).toBe(true);
        expect(fields.daysOfWeek[0]).toBe(false);
    });

    it("accepts three-letter month names", () => {
        const names = [
            "jan",
            "feb",
            "mar",
            "apr",
            "may",
            "jun",
            "jul",
            "aug",
            "sep",
            "oct",
            "nov",
            "dec",
        ];
        names.forEach((name, index) => {
            expect(allowed(parseCron(`0 0 1 ${name} *`).months)).toEqual([index + 1]);
        });
    });

    it("accepts three-letter weekday names, Sunday first", () => {
        const names = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
        names.forEach((name, index) => {
            expect(allowed(parseCron(`0 0 * * ${name}`).daysOfWeek)).toEqual([index]);
        });
    });

    it("accepts names in any case, and in lists, ranges and steps", () => {
        expect(shape("0 0 * JAN-Jun/2 MON-fri")).toMatchObject({
            months: [1, 3, 5],
            daysOfWeek: [1, 2, 3, 4, 5],
        });
        expect(shape("0 0 * mar,SEP,dec sun,Wed,SAT")).toMatchObject({
            months: [3, 9, 12],
            daysOfWeek: [0, 3, 6],
        });
        expect(shape("0 0 * oct/1 thu/2")).toMatchObject({
            months: [10, 11, 12],
            daysOfWeek: [4, 6],
        });
    });

    it("reads weekday 7 as Sunday, like 0", () => {
        expect(allowed(parseCron("0 0 * * 7").daysOfWeek)).toEqual([0]);
        expect(meaning(parseCron("0 0 * * 7"))).toEqual(meaning(parseCron("0 0 * * 0")));
        expect(meaning(parseCron("0 0 * * 7"))).toEqual(meaning(parseCron("0 0 * * sun")));
        expect(allowed(parseCron("0 0 * * 0,7").daysOfWeek)).toEqual([0]);
        expect(allowed(parseCron("0 0 * * 5-7").daysOfWeek)).toEqual([0, 5, 6]);
        expect(allowed(parseCron("0 0 * * 1,7").daysOfWeek)).toEqual([0, 1]);
    });

    it("keeps exactly seven weekday flags", () => {
        expect(parseCron("0 0 * * 7").daysOfWeek).toHaveLength(7);
        expect(parseCron("* * * * *").daysOfWeek).toHaveLength(7);
    });
});

describe("parseCron: macros", () => {
    const MACROS: [macro: string, expression: string][] = [
        ["@hourly", "0 * * * *"],
        ["@daily", "0 0 * * *"],
        ["@weekly", "0 0 * * 0"],
        ["@monthly", "0 0 1 * *"],
        ["@yearly", "0 0 1 1 *"],
    ];

    it.each(MACROS)("%s means %s", (macro, expression) => {
        expect(meaning(parseCron(macro))).toEqual(meaning(parseCron(expression)));
    });

    it("expands each macro to the schedule its name promises", () => {
        expect(shape("@hourly")).toEqual({
            minutes: [0],
            hours: span(0, 23),
            daysOfMonth: span(1, 31),
            months: span(1, 12),
            daysOfWeek: span(0, 6),
        });
        expect(shape("@daily")).toEqual({
            minutes: [0],
            hours: [0],
            daysOfMonth: span(1, 31),
            months: span(1, 12),
            daysOfWeek: span(0, 6),
        });
        expect(shape("@weekly")).toEqual({
            minutes: [0],
            hours: [0],
            daysOfMonth: span(1, 31),
            months: span(1, 12),
            daysOfWeek: [0],
        });
        expect(shape("@monthly")).toEqual({
            minutes: [0],
            hours: [0],
            daysOfMonth: [1],
            months: span(1, 12),
            daysOfWeek: span(0, 6),
        });
        expect(shape("@yearly")).toEqual({
            minutes: [0],
            hours: [0],
            daysOfMonth: [1],
            months: [1],
            daysOfWeek: span(0, 6),
        });
    });

    it("keeps the macro as the source, trimmed", () => {
        expect(parseCron("@daily").source).toBe("@daily");
        expect(parseCron("  @weekly\n").source).toBe("@weekly");
    });

    it("fires a macro when its name says", () => {
        expect(following("@hourly", "2026-06-15 12:10", 2)).toEqual([
            "2026-06-15 13:00",
            "2026-06-15 14:00",
        ]);
        expect(following("@daily", "2026-06-15 12:10", 2)).toEqual([
            "2026-06-16 00:00",
            "2026-06-17 00:00",
        ]);
        // 21 June 2026 is a Sunday.
        expect(following("@weekly", "2026-06-15 12:10", 2)).toEqual([
            "2026-06-21 00:00",
            "2026-06-28 00:00",
        ]);
        expect(following("@monthly", "2026-06-15 12:10", 2)).toEqual([
            "2026-07-01 00:00",
            "2026-08-01 00:00",
        ]);
        expect(following("@yearly", "2026-06-15 12:10", 2)).toEqual([
            "2027-01-01 00:00",
            "2028-01-01 00:00",
        ]);
    });
});

describe("parseCron: which day fields are restricted", () => {
    const CASES: [expression: string, dayOfMonth: boolean, dayOfWeek: boolean][] = [
        ["0 0 * * *", false, false],
        ["0 0 13 * *", true, false],
        ["0 0 * * 5", false, true],
        ["0 0 13 * 5", true, true],
        ["0 0 1-31 * 0-6", true, true],
        ["0 0 1,15 * mon-fri", true, true],
        // "a field that starts with `*` does not count as restricted"
        ["0 0 */2 * 1", false, true],
        ["0 0 13 * */2", true, false],
        ["0 0 *,13 * 5", false, true],
        ["0 0 13 * *,5", true, false],
        ["@weekly", false, true],
        ["@monthly", true, false],
    ];

    it.each(CASES)("%s", (expression, dayOfMonth, dayOfWeek) => {
        const fields = parseCron(expression);
        expect(fields.dayOfMonthRestricted).toBe(dayOfMonth);
        expect(fields.dayOfWeekRestricted).toBe(dayOfWeek);
    });
});

describe("parseCron: everyHour", () => {
    const EVERY_HOUR = [
        "* * * * *",
        "0 * * * *",
        "*/15 * * * *",
        "0 */1 * * *",
        "0 0-23 * * *",
        "0 0/1 * * *",
        "0 0-11,12-23 * * *",
        "0 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23 * * *",
        "30 * 1 1 *",
        "@hourly",
    ];
    const PARTICULAR_HOURS = [
        "30 2 * * *",
        "0 */2 * * *",
        "0 9-17 * * *",
        "0 1-23 * * *",
        "0 0-22 * * *",
        "* 0,12 * * *",
        "0 1/1 * * *",
        "@daily",
        "@weekly",
        "@monthly",
        "@yearly",
    ];

    it.each(EVERY_HOUR)("%s allows every hour", expression => {
        expect(parseCron(expression).everyHour).toBe(true);
    });

    it.each(PARTICULAR_HOURS)("%s is tied to particular hours", expression => {
        expect(parseCron(expression).everyHour).toBe(false);
    });
});

describe("parseCron: whitespace and source", () => {
    it("trims the expression and collapses any whitespace between fields", () => {
        const fields = parseCron("  \t*/5   9-17\t1,15 \n jan-jun   mon-fri \n");
        expect(fields.source).toBe("*/5 9-17 1,15 jan-jun mon-fri");
        expect(meaning(fields)).toEqual(meaning(parseCron("*/5 9-17 1,15 jan-jun mon-fri")));
    });

    it("accepts tabs and newlines as field separators", () => {
        expect(meaning(parseCron("0\t9\n*\r\n*\t1-5"))).toEqual(meaning(parseCron("0 9 * * 1-5")));
    });

    it("keeps the expression as given in source", () => {
        expect(parseCron("0 9 * * 1-5").source).toBe("0 9 * * 1-5");
        expect(parseCron("0 9 * JAN MON-FRI").source).toBe("0 9 * JAN MON-FRI");
    });

    it(`accepts an expression of exactly ${MAX_CRON_LENGTH} characters`, () => {
        const expression = `${"0,".repeat((MAX_CRON_LENGTH - 10) / 2)}00 * * * *`;
        expect(expression).toHaveLength(MAX_CRON_LENGTH);
        expect(allowed(parseCron(expression).minutes)).toEqual([0]);
    });
});

describe("parseCron: invalid expressions", () => {
    const INVALID: [expression: string, why: string][] = [
        ["", "empty"],
        ["   \t \n ", "only whitespace"],
        ["*", "one field"],
        ["* * * *", "four fields"],
        ["* * * * * *", "six fields: seconds are not supported"],
        ["0 0 1 1 * 2026", "six fields: years are not supported"],
        ["0 0 0 1 1 * 2026", "seven fields"],
        ["60 * * * *", "minute above 59"],
        ["* 24 * * *", "hour above 23"],
        ["* * 0 * *", "day of month below 1"],
        ["* * 32 * *", "day of month above 31"],
        ["* * * 0 *", "month below 1"],
        ["* * * 13 *", "month above 12"],
        ["* * * * 8", "weekday above 7"],
        ["0-60 * * * *", "range ending out of bounds"],
        ["* * 0-5 * *", "range starting out of bounds"],
        ["99999999999999999999 * * * *", "a value far out of bounds"],
        ["*/0 * * * *", "zero step after *"],
        ["10-20/0 * * * *", "zero step after a range"],
        ["5/0 * * * *", "zero step after a value"],
        ["30-10 * * * *", "reversed minute range"],
        ["* 17-9 * * *", "reversed hour range"],
        ["* * * * fri-mon", "reversed weekday names"],
        ["* * * dec-jan *", "reversed month names"],
        ["1,,2 * * * *", "empty list item"],
        [",1 * * * *", "leading comma"],
        ["1, * * * *", "trailing comma"],
        ["* * * foo *", "unknown month name"],
        ["* * * * funday", "unknown weekday name"],
        ["* * * january *", "a full month name"],
        ["* * * * monday", "a full weekday name"],
        ["* * jan * *", "a month name in the day-of-month field"],
        ["mon * * * *", "a weekday name in the minute field"],
        ["* * * mon *", "a weekday name in the month field"],
        ["* * * * jan", "a month name in the weekday field"],
        ["@reboot", "unknown macro"],
        ["@fortnightly", "unknown macro"],
        ["@every 5m", "unknown macro with an argument"],
        ["@daily *", "a macro followed by a field"],
        ["@", "a bare @"],
        ["*/ * * * *", "missing step"],
        ["*/x * * * *", "step that is not a number"],
        ["*/-5 * * * *", "negative step"],
        ["*/1.5 * * * *", "fractional step"],
        ["1/2/3 * * * *", "two steps"],
        ["/5 * * * *", "step with nothing before it"],
        ["1-2-3 * * * *", "range with three ends"],
        ["-5 * * * *", "negative value"],
        ["5- * * * *", "range with no end"],
        ["*-5 * * * *", "range starting at *"],
        ["1.5 * * * *", "fractional value"],
        ["abc * * * *", "letters in the minute field"],
        ["*5 * * * *", "* glued to a value"],
        ["** * * * *", "doubled *"],
        ["? * * * *", "? is not supported"],
        ["0 0 ? * 1", "? is not supported in day of month"],
        ["0 0 L * *", "L is not supported"],
        ["0 0 15W * *", "W is not supported"],
        ["0 0 * * 5#3", "# is not supported"],
        ["0 0 * * 5L", "L is not supported after a weekday"],
    ];

    it.each(INVALID)("rejects %j (%s)", (expression, _why) => {
        expect(() => parseCron(expression)).toThrow(InvalidScheduleError);
    });

    it(`rejects an expression longer than ${MAX_CRON_LENGTH} characters`, () => {
        const oneOver = `${"0,".repeat((MAX_CRON_LENGTH - 8) / 2)}0 * * * *`;
        expect(oneOver).toHaveLength(MAX_CRON_LENGTH + 1);
        expect(() => parseCron(oneOver)).toThrow(InvalidScheduleError);

        const long = `${span(0, 59).join(",")},${span(0, 59).join(",")} * * * *`;
        expect(long.length).toBeGreaterThan(MAX_CRON_LENGTH);
        expect(() => parseCron(long)).toThrow(InvalidScheduleError);
    });

    const NOT_TEXT: [label: string, value: unknown][] = [
        ["a number", 5],
        ["null", null],
        ["undefined", undefined],
        ["an object", { expression: "* * * * *" }],
        ["an array", ["* * * * *"]],
        ["a boolean", true],
    ];

    it.each(NOT_TEXT)("rejects %s", (_label, value) => {
        expect(() => parseCron(value as string)).toThrow(InvalidScheduleError);
    });

    it("names the cron field on the error", () => {
        let caught: unknown;
        try {
            parseCron("61 * * * *");
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(InvalidScheduleError);
        expect(caught).toMatchObject({ name: "InvalidScheduleError", field: "cron" });
    });
});

describe("matchesLocal", () => {
    it("needs the minute, hour, day and month to agree", () => {
        expect(matches("30 14 15 6 *", "2026-06-15 14:30")).toBe(true);
        expect(matches("30 14 15 6 *", "2026-06-15 14:31")).toBe(false);
        expect(matches("30 14 15 6 *", "2026-06-15 15:30")).toBe(false);
        expect(matches("30 14 15 6 *", "2026-06-16 14:30")).toBe(false);
        expect(matches("30 14 15 6 *", "2026-07-15 14:30")).toBe(false);
        expect(matches("30 14 15 6 *", "2027-06-15 14:30")).toBe(true);
    });

    it("matches the whole minute, whatever the seconds", () => {
        expect(matches("30 14 * * *", "2026-06-15 14:30:00")).toBe(true);
        expect(matches("30 14 * * *", "2026-06-15 14:30:59.999")).toBe(true);
        expect(matches("30 14 * * *", "2026-06-15 14:29:59.999")).toBe(false);
        expect(matches("30 14 * * *", "2026-06-15 14:31:00")).toBe(false);
    });

    it("counts weekdays from Sunday", () => {
        // 6 June 2026 is a Saturday, the 7th a Sunday, the 8th a Monday.
        expect(matches("0 0 * * 0", "2026-06-07 00:00")).toBe(true);
        expect(matches("0 0 * * 7", "2026-06-07 00:00")).toBe(true);
        expect(matches("0 0 * * sun", "2026-06-07 00:00")).toBe(true);
        expect(matches("0 0 * * 1", "2026-06-07 00:00")).toBe(false);
        expect(matches("0 0 * * 6", "2026-06-06 00:00")).toBe(true);
        expect(matches("0 0 * * mon", "2026-06-08 00:00")).toBe(true);
    });

    it("matches 29 February only in a leap year", () => {
        expect(matches("0 0 29 2 *", "2028-02-29 00:00")).toBe(true);
        // "2026-02-29" does not exist; the day after 28 February is 1 March.
        expect(matches("0 0 29 2 *", "2026-03-01 00:00")).toBe(false);
    });
});

describe("day-of-month and day-of-week together", () => {
    // April 2026: the 3rd is a Friday, the 13th a Monday, the 14th a Tuesday.
    // 13 February 2026 is a Friday.

    it("matches when EITHER does, once both fields are restricted", () => {
        expect(matches("0 0 13 * 5", "2026-04-03 00:00")).toBe(true);
        expect(matches("0 0 13 * 5", "2026-04-13 00:00")).toBe(true);
        expect(matches("0 0 13 * 5", "2026-02-13 00:00")).toBe(true);
        expect(matches("0 0 13 * 5", "2026-04-14 00:00")).toBe(false);
        expect(following("0 0 13 * 5", "2026-04-01 00:00", 5)).toEqual([
            "2026-04-03 00:00",
            "2026-04-10 00:00",
            "2026-04-13 00:00",
            "2026-04-17 00:00",
            "2026-04-24 00:00",
        ]);
    });

    it("goes by the date alone when day-of-week is *", () => {
        expect(matches("0 0 13 * *", "2026-04-13 00:00")).toBe(true);
        expect(matches("0 0 13 * *", "2026-04-03 00:00")).toBe(false);
    });

    it("goes by the weekday alone when day-of-month is *", () => {
        expect(matches("0 0 * * 5", "2026-04-03 00:00")).toBe(true);
        expect(matches("0 0 * * 5", "2026-04-13 00:00")).toBe(false);
    });

    it("matches every day when both are *", () => {
        for (let day = 1; day <= 30; day++) {
            expect(matchesLocal(parseCron("0 0 * * *"), Date.UTC(2026, 3, day))).toBe(true);
        }
    });

    it("treats a range that covers every day as restricted all the same", () => {
        // "1-31" does not start with *, so the either-rule applies: every date matches.
        expect(matches("0 0 1-31 * 1", "2026-04-13 00:00")).toBe(true);
        expect(matches("0 0 1-31 * 1", "2026-04-14 00:00")).toBe(true);
        expect(matches("0 0 13 * 0-6", "2026-04-14 00:00")).toBe(true);
    });

    it("does not apply the either-rule when a day field starts with *", () => {
        // `*,13` starts with *, so only the weekday decides.
        expect(matches("0 0 *,13 * 5", "2026-04-03 00:00")).toBe(true);
        expect(matches("0 0 *,13 * 5", "2026-04-13 00:00")).toBe(false);
        // …and the other way round.
        expect(matches("0 0 13 * *,5", "2026-04-13 00:00")).toBe(true);
        expect(matches("0 0 13 * *,5", "2026-04-03 00:00")).toBe(false);
        // A Wednesday on an odd date is not a Monday: `*/2` does not bring the either-rule in.
        expect(matches("0 0 */2 * 1", "2026-06-03 00:00")).toBe(false);
    });

    // The three tests below read the header together: `/n` after `*` is a
    // supported form of every field, and "a field that starts with `*` does
    // not count as restricted" only switches the either-rule off — as in
    // Vixie cron, where a `*` field leaves both fields required.

    it("still limits day-of-month to the stepped dates in */2", () => {
        expect(allowed(parseCron("0 0 */2 * *").daysOfMonth)).toEqual(span(1, 31, 2));
        expect(following("0 0 */2 * *", "2026-06-01 00:00", 3)).toEqual([
            "2026-06-03 00:00",
            "2026-06-05 00:00",
            "2026-06-07 00:00",
        ]);
        expect(matches("0 0 */2 * *", "2026-06-01 00:00")).toBe(true);
        expect(matches("0 0 */2 * *", "2026-06-02 00:00")).toBe(false);
    });

    it("still limits day-of-week to the stepped weekdays in */2", () => {
        // */2 is Sunday, Tuesday, Thursday, Saturday. 7 June 2026 is a Sunday.
        expect(allowed(parseCron("0 0 * * */2").daysOfWeek)).toEqual([0, 2, 4, 6]);
        expect(following("0 0 * * */2", "2026-06-07 00:00", 4)).toEqual([
            "2026-06-09 00:00",
            "2026-06-11 00:00",
            "2026-06-13 00:00",
            "2026-06-14 00:00",
        ]);
        expect(matches("0 0 * * */2", "2026-06-08 00:00")).toBe(false);
    });

    it("needs both fields when a stepped * sits beside a restricted field", () => {
        // Mondays in June 2026 are the 1st, 8th, 15th, 22nd and 29th; the odd ones remain.
        expect(following("0 0 */2 * 1", "2026-05-31 00:00", 3)).toEqual([
            "2026-06-01 00:00",
            "2026-06-15 00:00",
            "2026-06-29 00:00",
        ]);
        expect(matches("0 0 */2 * 1", "2026-06-08 00:00")).toBe(false);
    });
});

describe("nextLocalMatch", () => {
    it("is strictly after the given time", () => {
        // On a matching minute: the next one, not the same one.
        expect(following("*/5 * * * *", "2026-06-15 12:00", 1)).toEqual(["2026-06-15 12:05"]);
        expect(following("0 12 * * *", "2026-06-15 12:00", 1)).toEqual(["2026-06-16 12:00"]);
        // One millisecond either side of a matching minute.
        expect(following("*/5 * * * *", "2026-06-15 11:59:59.999", 1)).toEqual([
            "2026-06-15 12:00",
        ]);
        expect(following("*/5 * * * *", "2026-06-15 12:00:00.001", 1)).toEqual([
            "2026-06-15 12:05",
        ]);
        // Part-way through a matching minute: that minute has already begun.
        expect(following("* * * * *", "2026-06-15 12:00:30", 1)).toEqual(["2026-06-15 12:01"]);
        expect(following("0 12 * * *", "2026-06-15 12:00:00.500", 1)).toEqual(["2026-06-16 12:00"]);
    });

    it("returns a whole minute whatever it is given", () => {
        const fields = parseCron("*/7 * * * *");
        for (const after of ["2026-06-15 12:00:00.001", "2026-06-15 12:03:17.250"]) {
            const next = nextLocalMatch(fields, wall(after));
            expect(next).not.toBeNull();
            expect((next ?? 1) % MINUTE).toBe(0);
        }
    });

    it("rolls over from minute to hour", () => {
        expect(following("0 * * * *", "2026-06-15 12:00", 2)).toEqual([
            "2026-06-15 13:00",
            "2026-06-15 14:00",
        ]);
        expect(following("30 * * * *", "2026-06-15 12:45", 1)).toEqual(["2026-06-15 13:30"]);
        expect(following("59 * * * *", "2026-06-15 12:59", 1)).toEqual(["2026-06-15 13:59"]);
        expect(following("10,50 * * * *", "2026-06-15 12:50", 2)).toEqual([
            "2026-06-15 13:10",
            "2026-06-15 13:50",
        ]);
    });

    it("rolls over from hour to day", () => {
        expect(following("15 9 * * *", "2026-06-15 09:15", 1)).toEqual(["2026-06-16 09:15"]);
        expect(following("0 0 * * *", "2026-06-15 23:59", 1)).toEqual(["2026-06-16 00:00"]);
        expect(following("0 9-17 * * *", "2026-06-15 17:00", 2)).toEqual([
            "2026-06-16 09:00",
            "2026-06-16 10:00",
        ]);
        expect(following("45 23 * * *", "2026-06-15 23:50", 1)).toEqual(["2026-06-16 23:45"]);
    });

    it("rolls over from day to month, whatever the month's length", () => {
        expect(following("0 0 * * *", "2026-01-31 00:00", 1)).toEqual(["2026-02-01 00:00"]);
        expect(following("0 0 * * *", "2026-04-30 00:00", 1)).toEqual(["2026-05-01 00:00"]);
        expect(following("0 0 * * *", "2026-02-28 00:00", 1)).toEqual(["2026-03-01 00:00"]);
        expect(following("0 0 * * *", "2028-02-28 00:00", 2)).toEqual([
            "2028-02-29 00:00",
            "2028-03-01 00:00",
        ]);
    });

    it("skips the months that lack the date", () => {
        expect(following("0 0 31 * *", "2026-01-31 00:00", 7)).toEqual([
            "2026-03-31 00:00",
            "2026-05-31 00:00",
            "2026-07-31 00:00",
            "2026-08-31 00:00",
            "2026-10-31 00:00",
            "2026-12-31 00:00",
            "2027-01-31 00:00",
        ]);
        expect(following("0 0 30 * *", "2026-01-30 00:00", 2)).toEqual([
            "2026-03-30 00:00",
            "2026-04-30 00:00",
        ]);
    });

    it("rolls over from month to year", () => {
        expect(following("0 0 1 * *", "2026-12-01 00:00", 2)).toEqual([
            "2027-01-01 00:00",
            "2027-02-01 00:00",
        ]);
        expect(following("59 23 31 12 *", "2026-12-31 23:59", 1)).toEqual(["2027-12-31 23:59"]);
        expect(following("0 0 1 6 *", "2026-06-01 00:00", 1)).toEqual(["2027-06-01 00:00"]);
        expect(following("30 4 1,15 5-7 *", "2026-07-15 04:30", 2)).toEqual([
            "2027-05-01 04:30",
            "2027-05-15 04:30",
        ]);
    });

    it("jumps to the right month when the month field is restricted", () => {
        expect(following("0 6 * mar *", "2026-06-15 00:00", 2)).toEqual([
            "2027-03-01 06:00",
            "2027-03-02 06:00",
        ]);
        expect(following("0 0 1 */3 *", "2026-01-01 00:00", 4)).toEqual([
            "2026-04-01 00:00",
            "2026-07-01 00:00",
            "2026-10-01 00:00",
            "2027-01-01 00:00",
        ]);
    });

    it("finds weekdays", () => {
        // 1 January 2026 is a Thursday.
        expect(following("0 9 * * 1", "2026-01-01 00:00", 3)).toEqual([
            "2026-01-05 09:00",
            "2026-01-12 09:00",
            "2026-01-19 09:00",
        ]);
        expect(following("0 9 * * 1-5", "2026-01-01 00:00", 4)).toEqual([
            "2026-01-01 09:00",
            "2026-01-02 09:00",
            "2026-01-05 09:00",
            "2026-01-06 09:00",
        ]);
    });

    it("finds 29 February in leap years only", () => {
        expect(following("0 0 29 2 *", "2026-01-01 00:00", 3)).toEqual([
            "2028-02-29 00:00",
            "2032-02-29 00:00",
            "2036-02-29 00:00",
        ]);
        expect(following("0 0 29 2 *", "2028-02-29 00:00", 1)).toEqual(["2032-02-29 00:00"]);
    });

    it("finds 29 February across a century year that is not a leap year", () => {
        // 2100 is not a leap year: eight years pass between 2096 and 2104.
        expect(following("0 0 29 2 *", "2096-02-29 00:00", 1)).toEqual(["2104-02-29 00:00"]);
    });

    const NEVER = [
        "0 0 31 2 *",
        "0 0 30 2 *",
        "0 0 30,31 2 *",
        "0 0 31 4,6,9,11 *",
        "* * 31 feb *",
    ];

    it.each(NEVER)("returns null for %s, a date that never comes", expression => {
        expect(nextLocalMatch(parseCron(expression), wall("2026-01-01 00:00"))).toBeNull();
    });

    it("still finds an impossible date's weekday alternative", () => {
        // 30 February never comes, but with a weekday beside it the either-rule applies.
        // 1 February 2027 is a Monday.
        expect(following("0 0 30 2 1", "2026-03-01 00:00", 1)).toEqual(["2027-02-01 00:00"]);
    });

    const CROSS_CHECKED = [
        "* * * * *",
        "*/7 * * * *",
        "0 * * * *",
        "15,45 9-17 * * 1-5",
        "0 0 * * *",
        "30 2 28-31 * *",
        "0 12 1 3 *",
        "0 0 13 * 5",
        "*/30 */6 1,15 feb,mar sun",
        "59 23 28 2 *",
        "0 6 * mar *",
        "5/20 3/7 * * *",
        "0 0 1-31 * 1",
        "0 0 31 2 *",
    ];

    it.each(CROSS_CHECKED)("walks exactly the minutes matchesLocal accepts: %s", expression => {
        const fields = parseCron(expression);
        // Twenty days across the end of February 2026.
        const from = wall("2026-02-20 00:00");
        const until = from + 20 * DAY;

        const minuteByMinute: number[] = [];
        for (let minute = from + MINUTE; minute <= until; minute += MINUTE) {
            if (matchesLocal(fields, minute)) minuteByMinute.push(minute);
        }

        const walked: number[] = [];
        let cursor = from;
        for (;;) {
            const next = nextLocalMatch(fields, cursor);
            if (next === null || next > until) break;
            walked.push(next);
            cursor = next;
        }

        expect(walked.map(show)).toEqual(minuteByMinute.map(show));
    });
});
