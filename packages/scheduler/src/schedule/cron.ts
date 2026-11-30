/**
 * Five-field cron expressions.
 *
 * Input:  "minute hour day-of-month month day-of-week", or a macro
 *         (@hourly, @daily or @midnight, @weekly, @monthly, @yearly or
 *         @annually).
 * Does:   parses it into sets of allowed values and finds the next matching
 *         wall-clock minute.
 * Output: `CronFields`; wall-clock times are "local milliseconds" — the
 *         wall-clock reading encoded as if it were UTC, so plain `Date.UTC`
 *         arithmetic applies. Turning that into an instant in a real zone is
 *         ./cron-next.ts's job.
 *
 * Supported per field: `*`, a value, a list `a,b`, a range `a-b`, and a step
 * `/n` after `*`, after a range, or after a value (`a/n`: from a to the
 * field's maximum). Months and weekdays also take three-letter names. Weekday
 * 7 is Sunday, like 0, and a weekday range may end on Sunday however it is
 * written: `fri-sun`, `5-7` and `5-0` are the same three days. Not supported:
 * seconds, years, `L`, `W`, `#`, `?` — none of them has one agreed meaning.
 *
 * Day rule (the Vixie cron rule everyone inherits): when both day-of-month
 * and day-of-week are restricted, a day matches if EITHER does. A field that
 * starts with `*` does not count as restricted, and then a day has to match
 * BOTH fields. For a plain `*` that changes nothing, since it allows every
 * day; for a stepped star it is what keeps the step: "every second day of
 * the month" stays every second day instead of becoming every day.
 */
import { InvalidScheduleError } from "../errors";

export interface CronFields {
    /** The expression as given, trimmed. */
    readonly source: string;
    /** Indexed by value; `minutes[30]` is true when minute 30 is allowed. */
    readonly minutes: readonly boolean[];
    readonly hours: readonly boolean[];
    /** Index 1–31. */
    readonly daysOfMonth: readonly boolean[];
    /** Index 1–12. */
    readonly months: readonly boolean[];
    /** Index 0–6, Sunday first. */
    readonly daysOfWeek: readonly boolean[];
    readonly dayOfMonthRestricted: boolean;
    readonly dayOfWeekRestricted: boolean;
    /**
     * Every hour of the day is allowed. Such a schedule follows elapsed time
     * through a daylight-saving change; one tied to particular hours fires
     * exactly once around it (see ./cron-next.ts).
     */
    readonly everyHour: boolean;
}

const MACROS: Record<string, string> = {
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *",
    "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *",
    "@midnight": "0 0 * * *",
    "@hourly": "0 * * * *",
};

const MONTH_NAMES = [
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
const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

interface FieldSpec {
    name: string;
    min: number;
    max: number;
    names?: readonly string[];
    /** Value of `names[0]`. */
    namesFrom?: number;
}

const FIELDS: readonly FieldSpec[] = [
    { name: "minute", min: 0, max: 59 },
    { name: "hour", min: 0, max: 23 },
    { name: "day of month", min: 1, max: 31 },
    { name: "month", min: 1, max: 12, names: MONTH_NAMES, namesFrom: 1 },
    // 7 is accepted as Sunday and folded onto 0 after parsing.
    { name: "day of week", min: 0, max: 7, names: DAY_NAMES, namesFrom: 0 },
];

export const MAX_CRON_LENGTH = 200;

function fail(expression: string, detail: string): never {
    throw new InvalidScheduleError(`Cron expression "${expression}" is not valid: ${detail}`, {
        field: "cron",
    });
}

function parseValue(raw: string, field: FieldSpec, expression: string): number {
    if (/^\d+$/.test(raw)) {
        const value = Number(raw);
        if (value < field.min || value > field.max) {
            fail(expression, `${field.name} ${raw} is outside ${field.min}-${field.max}`);
        }
        return value;
    }
    if (field.names) {
        const index = field.names.indexOf(raw.toLowerCase());
        if (index >= 0) return index + (field.namesFrom ?? 0);
    }
    return fail(expression, `"${raw}" is not a ${field.name}`);
}

function parseField(text: string, field: FieldSpec, expression: string): boolean[] {
    const allowed = new Array<boolean>(field.max + 1).fill(false);
    if (text.length === 0) fail(expression, `the ${field.name} field is empty`);
    for (const item of text.split(",")) {
        if (item.length === 0) fail(expression, `the ${field.name} field has an empty item`);
        const [rangeText, stepText, ...extra] = item.split("/");
        if (extra.length > 0 || rangeText === undefined || rangeText.length === 0) {
            fail(expression, `"${item}" is not a valid ${field.name} item`);
        }
        let step = 1;
        if (stepText !== undefined) {
            if (!/^\d+$/.test(stepText) || Number(stepText) === 0) {
                fail(expression, `the step in "${item}" must be a positive whole number`);
            }
            step = Number(stepText);
        }
        let from: number;
        let to: number;
        if (rangeText === "*") {
            from = field.min;
            to = field.max;
        } else if (rangeText.includes("-")) {
            const [fromText, toText, ...rest] = rangeText.split("-");
            if (rest.length > 0 || !fromText || !toText) {
                fail(expression, `"${rangeText}" is not a valid ${field.name} range`);
            }
            from = parseValue(fromText, field, expression);
            to = parseValue(toText, field, expression);
            // A week that ends on Sunday: "fri-sun" reads 5-0, and means 5-7.
            if (field.max === 7 && to === 0 && from > 0) to = 7;
            if (from > to) {
                fail(expression, `the ${field.name} range "${rangeText}" runs backwards`);
            }
        } else {
            from = parseValue(rangeText, field, expression);
            // "5/15" means "from 5, every 15"; a bare value is just itself.
            to = stepText === undefined ? from : field.max;
        }
        for (let value = from; value <= to; value += step) allowed[value] = true;
    }
    return allowed;
}

/** Parse and validate a cron expression; throws InvalidScheduleError with the reason. */
export function parseCron(expression: string): CronFields {
    if (typeof expression !== "string") {
        throw new InvalidScheduleError("A cron expression must be text", { field: "cron" });
    }
    const source = expression.trim().replace(/\s+/g, " ");
    if (source.length === 0) {
        throw new InvalidScheduleError("The cron expression is empty", { field: "cron" });
    }
    if (source.length > MAX_CRON_LENGTH) {
        throw new InvalidScheduleError(
            `The cron expression is longer than ${MAX_CRON_LENGTH} characters`,
            { field: "cron" }
        );
    }
    const expanded = source.startsWith("@") ? MACROS[source.toLowerCase()] : source;
    if (expanded === undefined) fail(source, "unknown macro");
    const parts = expanded.split(" ");
    if (parts.length !== 5) {
        fail(
            source,
            `it has ${parts.length} fields; five are needed (minute hour day-of-month month day-of-week)`
        );
    }
    const [minuteText, hourText, dayOfMonthText, monthText, dayOfWeekText] = parts as [
        string,
        string,
        string,
        string,
        string,
    ];
    const minutes = parseField(minuteText, FIELDS[0]!, source);
    const hours = parseField(hourText, FIELDS[1]!, source);
    const daysOfMonth = parseField(dayOfMonthText, FIELDS[2]!, source);
    const months = parseField(monthText, FIELDS[3]!, source);
    const weekdays = parseField(dayOfWeekText, FIELDS[4]!, source);
    if (weekdays[7]) weekdays[0] = true;
    const daysOfWeek = weekdays.slice(0, 7);

    return {
        source,
        minutes,
        hours,
        daysOfMonth,
        months,
        daysOfWeek,
        dayOfMonthRestricted: !dayOfMonthText.startsWith("*"),
        dayOfWeekRestricted: !dayOfWeekText.startsWith("*"),
        everyHour: hours.every(Boolean),
    };
}

function dayMatches(fields: CronFields, dayOfMonth: number, dayOfWeek: number): boolean {
    const byDate = fields.daysOfMonth[dayOfMonth] === true;
    const byWeekday = fields.daysOfWeek[dayOfWeek] === true;
    if (fields.dayOfMonthRestricted && fields.dayOfWeekRestricted) return byDate || byWeekday;
    // At least one field starts with `*`: both must allow the day. A plain
    // `*` allows every day, so this is the other field's verdict; `*/2`
    // allows only its stepped days, and those still count.
    return byDate && byWeekday;
}

/** Does this wall-clock minute (local milliseconds) match? */
export function matchesLocal(fields: CronFields, localMs: number): boolean {
    const date = new Date(localMs);
    return (
        fields.months[date.getUTCMonth() + 1] === true &&
        dayMatches(fields, date.getUTCDate(), date.getUTCDay()) &&
        fields.hours[date.getUTCHours()] === true &&
        fields.minutes[date.getUTCMinutes()] === true
    );
}

const MINUTE_MS = 60_000;
/**
 * How far ahead to look before deciding an expression never fires: 41 years.
 * The longest gap an expression that does fire can have is 40 — 29 February
 * on one particular weekday, across a century year that is not a leap year
 * (a Sunday in 2088, and not again until 2128). Every other date and weekday
 * meet again within 12.
 */
export const CRON_HORIZON_MS = 41 * 366 * 86_400_000;

/**
 * The first matching wall-clock minute strictly after `afterLocalMs`, or
 * null when nothing matches within the horizon ("31 February").
 */
export function nextLocalMatch(fields: CronFields, afterLocalMs: number): number | null {
    let cursor = Math.floor(afterLocalMs / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
    const limit = afterLocalMs + CRON_HORIZON_MS;
    while (cursor <= limit) {
        const date = new Date(cursor);
        const year = date.getUTCFullYear();
        const month = date.getUTCMonth();
        const day = date.getUTCDate();
        if (fields.months[month + 1] !== true) {
            cursor = Date.UTC(year, month + 1, 1);
            continue;
        }
        if (!dayMatches(fields, day, date.getUTCDay())) {
            cursor = Date.UTC(year, month, day + 1);
            continue;
        }
        const hour = date.getUTCHours();
        if (fields.hours[hour] !== true) {
            cursor = Date.UTC(year, month, day, hour + 1);
            continue;
        }
        if (fields.minutes[date.getUTCMinutes()] !== true) {
            cursor += MINUTE_MS;
            continue;
        }
        return cursor;
    }
    return null;
}
