/**
 * A schedule, and the slot arithmetic the tick needs.
 *
 * Input:  a schedule (one-time instant, fixed interval, or cron + zone).
 * Does:   validates it and answers three questions about its slots: the next
 *         one after a slot, the first one at or after an instant, and the
 *         last one at or before an instant.
 * Output: instants as `Date`, or null when there is no such slot.
 *
 * "Slot" is a scheduled instant. An interval's slots are counted from the
 * job's current slot (its phase lives in `next_run_at`), so every function
 * that needs a reference takes one; cron and one-time schedules ignore it.
 */
import { InvalidScheduleError } from "../errors";
import { parseCron, type CronFields } from "./cron";
import { nextCronOccurrence } from "./cron-next";
import { canonicalTimeZone } from "./timezone";

/** What a caller passes to create or change a job's schedule. */
export type ScheduleSpec =
    | { kind: "once"; at: Date }
    | { kind: "interval"; everySeconds: number; startAt?: Date }
    | { kind: "cron"; expression: string; timezone?: string };

/** A validated schedule, ready for slot arithmetic. */
export type Schedule =
    | { kind: "once"; at: Date }
    | { kind: "interval"; everySeconds: number }
    | { kind: "cron"; expression: string; timezone: string; fields: CronFields };

export interface ScheduleLimits {
    /** Shortest interval a job may have. */
    minIntervalSeconds: number;
    /** Longest interval a job may have. */
    maxIntervalSeconds: number;
}

export const DEFAULT_SCHEDULE_LIMITS: ScheduleLimits = {
    minIntervalSeconds: 60,
    maxIntervalSeconds: 366 * 86_400,
};

/** Dates the service will schedule against: this century and the next. */
const EARLIEST_MS = Date.UTC(2000, 0, 1);
const LATEST_MS = Date.UTC(2200, 0, 1);

function assertInstant(value: unknown, field: string): Date {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
        throw new InvalidScheduleError(`${field} must be a valid date`, { field });
    }
    const ms = value.getTime();
    if (ms < EARLIEST_MS || ms > LATEST_MS) {
        throw new InvalidScheduleError(`${field} must be between 2000 and 2200`, { field });
    }
    return new Date(ms);
}

/** Validate a caller's schedule; throws InvalidScheduleError naming what is wrong. */
export function parseSchedule(
    spec: ScheduleSpec,
    limits: ScheduleLimits = DEFAULT_SCHEDULE_LIMITS
): Schedule {
    if (spec === null || typeof spec !== "object") {
        throw new InvalidScheduleError("A schedule is required");
    }
    switch (spec.kind) {
        case "once":
            return { kind: "once", at: assertInstant(spec.at, "at") };
        case "interval": {
            const seconds = spec.everySeconds;
            if (!Number.isInteger(seconds)) {
                throw new InvalidScheduleError("everySeconds must be a whole number of seconds", {
                    field: "everySeconds",
                });
            }
            if (seconds < limits.minIntervalSeconds || seconds > limits.maxIntervalSeconds) {
                throw new InvalidScheduleError(
                    `everySeconds must be between ${limits.minIntervalSeconds} and ${limits.maxIntervalSeconds}`,
                    { field: "everySeconds" }
                );
            }
            if (spec.startAt !== undefined) assertInstant(spec.startAt, "startAt");
            return { kind: "interval", everySeconds: seconds };
        }
        case "cron": {
            const fields = parseCron(spec.expression);
            const timezone = canonicalTimeZone(spec.timezone ?? "UTC");
            return { kind: "cron", expression: fields.source, timezone, fields };
        }
        default:
            throw new InvalidScheduleError(
                `Unknown schedule kind "${String((spec as { kind?: unknown }).kind)}"`
            );
    }
}

/**
 * The first slot of a new or changed schedule, seen from `now`.
 *
 * A one-time job's slot is its instant even when that is already past: the
 * tick then treats it as overdue and applies the missed-run policy.
 *
 * A recurring schedule never starts in the past. An interval's `startAt`
 * fixes where its slots fall (`startAt`, `startAt` + one interval, …); when
 * it is already past, the first slot is the next one on that grid. A job has
 * not missed the slots from before it existed, so there is nothing to catch
 * up on.
 */
export function firstSlot(schedule: Schedule, spec: ScheduleSpec, now: Date): Date | null {
    switch (schedule.kind) {
        case "once":
            return new Date(schedule.at.getTime());
        case "interval": {
            const start = spec.kind === "interval" ? spec.startAt : undefined;
            if (start) return firstSlotAtOrAfter(schedule, start, now);
            return new Date(now.getTime() + schedule.everySeconds * 1000);
        }
        case "cron": {
            const next = nextCronOccurrence(schedule.fields, schedule.timezone, now.getTime());
            return next === null ? null : new Date(next);
        }
    }
}

/** The slot after `slot`, or null when the schedule has none. */
export function nextSlot(schedule: Schedule, slot: Date): Date | null {
    switch (schedule.kind) {
        case "once":
            return null;
        case "interval":
            return new Date(slot.getTime() + schedule.everySeconds * 1000);
        case "cron": {
            const next = nextCronOccurrence(schedule.fields, schedule.timezone, slot.getTime());
            return next === null ? null : new Date(next);
        }
    }
}

/**
 * The first slot at or after `instant`, given that `slot` is a slot and
 * `instant` is not before it. Null when the schedule has no such slot.
 */
export function firstSlotAtOrAfter(schedule: Schedule, slot: Date, instant: Date): Date | null {
    const from = slot.getTime();
    const target = instant.getTime();
    if (target <= from) return new Date(from);
    switch (schedule.kind) {
        case "once":
            return null;
        case "interval": {
            const step = schedule.everySeconds * 1000;
            return new Date(from + Math.ceil((target - from) / step) * step);
        }
        case "cron": {
            const next = nextCronOccurrence(schedule.fields, schedule.timezone, target - 1);
            return next === null ? null : new Date(next);
        }
    }
}

/**
 * The last slot at or before `instant`, given that `slot` is a slot and is
 * not after `instant`.
 *
 * For cron this bisects on time: for any x before the answer the next
 * occurrence after x is still at or before `instant`, and for any x at or
 * after it the next occurrence is later. That is about 35 probes for a
 * year-long gap, however many slots it holds.
 */
export function lastSlotAtOrBefore(schedule: Schedule, slot: Date, instant: Date): Date {
    const from = slot.getTime();
    const target = instant.getTime();
    if (target <= from) return new Date(from);
    switch (schedule.kind) {
        case "once":
            return new Date(from);
        case "interval": {
            const step = schedule.everySeconds * 1000;
            return new Date(from + Math.floor((target - from) / step) * step);
        }
        case "cron": {
            const after = (ms: number) =>
                nextCronOccurrence(schedule.fields, schedule.timezone, ms) ?? Infinity;
            if (after(from) > target) return new Date(from);
            // Invariant: after(low) <= target < after(high).
            let low = from;
            let high = target;
            while (high - low > 1) {
                const middle = low + Math.floor((high - low) / 2);
                if (after(middle) <= target) low = middle;
                else high = middle;
            }
            return new Date(high);
        }
    }
}

/** Counting stops here; a longer run of slots is reported as this many. */
export const SLOT_COUNT_CAP = 10_000;

/**
 * How many slots lie in `[slot, end)` (or `[slot, end]` with `inclusive`),
 * counted up to SLOT_COUNT_CAP. `slot` must be a slot.
 */
export function countSlots(
    schedule: Schedule,
    slot: Date,
    end: Date,
    options: { inclusive?: boolean } = {}
): number {
    const from = slot.getTime();
    const limit = end.getTime();
    const within = (ms: number) => (options.inclusive ? ms <= limit : ms < limit);
    if (!within(from)) return 0;
    switch (schedule.kind) {
        case "once":
            return 1;
        case "interval": {
            const step = schedule.everySeconds * 1000;
            const span = limit - from;
            const count = options.inclusive ? Math.floor(span / step) + 1 : Math.ceil(span / step);
            return Math.min(count, SLOT_COUNT_CAP);
        }
        case "cron": {
            let count = 1;
            let cursor = from;
            while (count < SLOT_COUNT_CAP) {
                const next = nextCronOccurrence(schedule.fields, schedule.timezone, cursor);
                if (next === null || !within(next)) break;
                count += 1;
                cursor = next;
            }
            return count;
        }
    }
}
