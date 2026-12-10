/**
 * Metrics as lines with the weekly briefs on them. Plain data, no React, so
 * the derivations are pinned by a unit test (__tests__/vantage/metrics-chart.test.ts)
 * rather than eyeballed:
 *
 * - A week runs Monday to Sunday, and a number belongs to the week its
 *   period starts in.
 * - When a week has more than one number, the line shows the newest (by
 *   period end, then start, then when it was recorded, the order the store
 *   lists them in) and a different second number is drawn beside it.
 * - Every chart shares one axis: up to `MAX_WEEKS` weeks ending at the latest
 *   week any metric has a number for, so a brief sits at the same place on
 *   every line and a metric that fell behind shows its gap.
 * - A weekly brief is marked on the Monday of its week, when that week is
 *   on the axis.
 */
import type { MetricObservationDto } from "../api";
import { addDaysIso } from "./format";
import { daysBetween, mondayOf } from "./isoWeeks";

/** The most weeks a chart shows; a narrow one shows fewer. */
export const MAX_WEEKS = 8;

/** Newest first, as the store lists them: period end, then period start, then when recorded. */
export function newestFirst(a: MetricObservationDto, b: MetricObservationDto): number {
    if (a.periodEnd !== b.periodEnd) return a.periodEnd < b.periodEnd ? 1 : -1;
    if (a.periodStart !== b.periodStart) return a.periodStart < b.periodStart ? 1 : -1;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    return 0;
}

/** One week of a metric: the number its line shows, and a second number that disagrees. */
export interface WeekNumber {
    weekStart: string;
    observation: MetricObservationDto;
    other: MetricObservationDto | null;
}

/** A metric's numbers, one per week, newest week first. */
export function weeklyNumbers(
    metricId: string,
    observations: readonly MetricObservationDto[]
): WeekNumber[] {
    // Array.prototype.sort is stable, so numbers that tie keep the order the API sent.
    const rows = observations.filter(o => o.metricId === metricId).sort(newestFirst);
    const byWeek = new Map<string, MetricObservationDto[]>();
    for (const o of rows) {
        const week = mondayOf(o.periodStart);
        const list = byWeek.get(week);
        if (list) list.push(o);
        else byWeek.set(week, [o]);
    }
    return [...byWeek.entries()]
        .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
        .map(([weekStart, list]) => {
            const shown = list[0]!;
            return {
                weekStart,
                observation: shown,
                other: list.find(o => o.value !== shown.value) ?? null,
            };
        });
}

/**
 * The weeks every chart shares, oldest first: up to `max` Mondays ending at
 * the latest week anything was recorded for, and none before the first.
 */
export function weekAxis(
    observations: readonly MetricObservationDto[],
    max: number = MAX_WEEKS
): string[] {
    let first: string | null = null;
    let last: string | null = null;
    for (const o of observations) {
        const week = mondayOf(o.periodStart);
        if (first === null || week < first) first = week;
        if (last === null || week > last) last = week;
    }
    if (first === null || last === null) return [];
    const weeks: string[] = [];
    for (let week = last; week >= first && weeks.length < max; week = addDaysIso(week, -7)) {
        weeks.unshift(week);
    }
    return weeks;
}

export interface MetricLine {
    /** One value per axis week, null where the metric has no number that week. */
    values: (number | null)[];
    /** A second, different number, by axis week. */
    alts: { index: number; value: number }[];
}

export function metricLine(numbers: readonly WeekNumber[], weeks: readonly string[]): MetricLine {
    const byWeek = new Map(numbers.map(n => [n.weekStart, n]));
    const alts: MetricLine["alts"] = [];
    const values = weeks.map((week, index) => {
        const n = byWeek.get(week);
        if (n?.other) alts.push({ index, value: n.other.value });
        return n ? n.observation.value : null;
    });
    return { values, alts };
}

export interface MetricHeadline {
    latest: WeekNumber;
    previous: WeekNumber | null;
    /** Fraction, 0.29 for +29%; null when there is nothing to compare or the previous was 0. */
    pct: number | null;
    delta: number | null;
}

/** The latest number and its change on the week before it on file. */
export function metricHeadline(numbers: readonly WeekNumber[]): MetricHeadline | null {
    const [latest, previous = null] = numbers;
    if (!latest) return null;
    const delta = previous ? latest.observation.value - previous.observation.value : null;
    const pct =
        previous && delta !== null && previous.observation.value !== 0
            ? delta / previous.observation.value
            : null;
    return { latest, previous, pct, delta };
}

/** Where a day falls on the axis, in weeks from the first week's Monday. */
export function axisPosition(weeks: readonly string[], day: string): number {
    return weeks.length === 0 ? Number.NaN : daysBetween(weeks[0]!, day) / 7;
}

/** True when `day` falls inside one of the axis weeks. */
export function onAxis(weeks: readonly string[], day: string): boolean {
    const position = axisPosition(weeks, day);
    return position >= 0 && position < weeks.length;
}

/** The briefs that land on the axis, at their week's position. */
export function briefMarks(
    weeks: readonly string[],
    briefWeeks: readonly string[]
): { week: string; position: number }[] {
    return [...new Set(briefWeeks)]
        .filter(week => onAxis(weeks, week))
        .sort()
        .map(week => ({ week, position: axisPosition(weeks, week) }));
}
