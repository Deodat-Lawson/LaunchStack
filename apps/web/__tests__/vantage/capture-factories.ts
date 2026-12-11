/**
 * Fixtures for the capture screens (Commitments, Evidence, Metrics) that the
 * shared `factories.ts` has no builder for: evidence, metric definitions and
 * numbers, and the weekly-brief list. Dates are relative to the real today,
 * so the screens' own "today" and the fixtures agree whenever the suite runs.
 */
import type {
    EvidenceDto,
    MetricDefinitionDto,
    MetricObservationDto,
    WeeklyReviewListDto,
} from "~/app/employer/tools/vantage/api";
import { addDaysIso, todayIso } from "~/app/employer/tools/vantage/_lib/format";
import { mondayOf } from "~/app/employer/tools/vantage/_lib/isoWeeks";

export const TODAY = todayIso();
/** Monday of this week, and of the weeks before it. */
export const THIS_MONDAY = mondayOf(TODAY);
export const mondaysAgo = (weeks: number) => addDaysIso(THIS_MONDAY, -7 * weeks);
export const daysFromToday = (days: number) => addDaysIso(TODAY, days);
/** Noon local time on a day, so the day reads the same in every time zone. */
export const noonOn = (day: string) => `${day}T12:00:00`;

export function evidence(over: Partial<EvidenceDto> = {}): EvidenceDto {
    const day = over.observedAt ?? daysFromToday(-1);
    return {
        id: "e1",
        kind: "note",
        title: "A note",
        body: "",
        source: null,
        sourceUrl: null,
        observedAt: day,
        visibility: "private",
        tags: [],
        createdAt: noonOn(day),
        canEdit: true,
        ...over,
    };
}

export function definition(over: Partial<MetricDefinitionDto> = {}): MetricDefinitionDto {
    return {
        id: "m-signups",
        key: "signups",
        name: "Signups",
        definition: "Accounts that verified their email",
        unit: "count",
        createdAt: "2026-09-01T09:00:00.000Z",
        ...over,
    };
}

export function observation(over: Partial<MetricObservationDto> = {}): MetricObservationDto {
    const periodStart = over.periodStart ?? mondaysAgo(1);
    return {
        id: "o1",
        metricId: "m-signups",
        metricKey: "signups",
        metricName: "Signups",
        value: 100,
        periodStart,
        periodEnd: over.periodEnd ?? addDaysIso(periodStart, 6),
        source: null,
        note: null,
        createdAt: noonOn(periodStart),
        ...over,
    };
}

/** An accepted weekly brief for each of these Mondays, ids "run-<week>". */
export function briefList(weeks: readonly string[], enabled = true): WeeklyReviewListDto {
    return {
        enabled,
        activeId: null,
        runs: weeks.map(week => ({
            id: `run-${week}`,
            week_start: week,
            status: "accepted",
            review_version: 1,
            created_at: noonOn(addDaysIso(week, 1)),
            failureRecord: null,
        })),
    };
}
