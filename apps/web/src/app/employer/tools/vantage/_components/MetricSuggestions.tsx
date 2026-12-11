"use client";

import { CircleDashed, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import { vantageApi, type MetricObservationDto, type WeeklySignals } from "../api";
import { setAside, SET_ASIDE_DAYS, type Outcome } from "../_lib/actions";
import { useVantageFormat, type VantageFormat } from "../_lib/format";

/**
 * What Vantage asks about the numbers, on the metric it is about: two
 * sources that disagree about one week (keep one, or ignore both), and a
 * metric with no number this week (record it, or ignore it for the week).
 * Every answer is one click; Keep and Ignore come back with Undo.
 */

export type MetricConflict = WeeklySignals["metricConflicts"][number];

export const conflictId = (c: MetricConflict) =>
    `conflict:${c.a.observationId}:${c.b.observationId}`;
export const missingId = (week: string, metricId: string) => `numbers:${week}:${metricId}`;

type Act = (id: string, work: () => Promise<Outcome>) => Promise<void>;

/** The questions still open on each metric: not answered, not on their way, not set aside. */
export function metricQuestions(
    signals: WeeklySignals | null | undefined,
    week: string | null | undefined,
    gone: ReadonlySet<string>,
    hidden: ReadonlySet<string>
): { conflicts: Map<string, MetricConflict[]>; missing: Set<string> } {
    const conflicts = new Map<string, MetricConflict[]>();
    const missing = new Set<string>();
    if (!signals) return { conflicts, missing };
    const show = (id: string) => !gone.has(id) && !hidden.has(id);
    for (const c of signals.metricConflicts) {
        if (!show(conflictId(c))) continue;
        conflicts.set(c.metricId, [...(conflicts.get(c.metricId) ?? []), c]);
    }
    if (week) {
        for (const m of signals.metricsWithoutData) {
            if (show(missingId(week, m.metricId))) missing.add(m.metricId);
        }
    }
    return { conflicts, missing };
}

/**
 * Keep one of two disagreeing numbers: the other is removed, and Undo
 * records it again exactly as it was (value, period, source, note).
 */
async function keepOne(
    fmt: VantageFormat,
    keep: MetricConflict["a"],
    drop: MetricConflict["b"],
    metricId: string,
    name: string,
    observations: readonly MetricObservationDto[],
    unit?: string
): Promise<Outcome> {
    const dropped = observations.find(o => o.id === drop.observationId);
    await vantageApi.deleteObservation(drop.observationId);
    return {
        message: fmt.t("metricSuggestions.kept", { value: fmt.number(keep.value, unit), name }),
        description: fmt.t("metricSuggestions.removed", {
            value: fmt.number(drop.value, unit),
            source: drop.source ?? fmt.t("metricSuggestions.noSource"),
        }),
        undo: () =>
            vantageApi.addObservation({
                metricId,
                value: drop.value,
                periodStart: drop.periodStart,
                periodEnd: drop.periodEnd,
                source: drop.source,
                note: dropped?.note ?? null,
            }),
    };
}

/**
 * "Two numbers for Nov 30 – Dec 6: Stripe 162, PostHog 149." with Keep, Keep
 * and Ignore under it. Without `act`, for a viewer who may not write, only the
 * sentence: it still says why the chart has two dots for that week.
 */
export function ConflictCaption({
    conflict,
    unit,
    observations,
    act,
    className,
}: {
    conflict: MetricConflict;
    unit?: string;
    observations: readonly MetricObservationDto[];
    act?: Act;
    className?: string;
}) {
    const t = useTranslations("vantage.metricSuggestions");
    const tx = useTranslations("vantage.capture.metrics");
    const fmt = useVantageFormat();
    const textId = useId();
    const id = conflictId(conflict);
    const { a, b } = conflict;
    const value = (v: number) => fmt.number(v, unit);
    const source = (s: string | null) => s ?? t("noSource");
    const range = fmt.weekRange(a.periodStart, a.periodEnd);
    const keep = (kept: MetricConflict["a"], drop: MetricConflict["b"]) =>
        void act?.(id, () =>
            keepOne(fmt, kept, drop, conflict.metricId, conflict.name, observations, unit)
        );
    return (
        <div className={cn("border-line-2 mt-2.5 border-t pt-2.5", className)}>
            <p id={textId} className="text-ink-2 flex gap-2 text-[13px] leading-[19px]">
                <TriangleAlert
                    aria-hidden="true"
                    className="text-warn-ink mt-0.5 size-3.5 shrink-0"
                />
                <span>
                    {a.source && b.source
                        ? tx("conflict", {
                              range,
                              sourceA: a.source,
                              a: value(a.value),
                              sourceB: b.source,
                              b: value(b.value),
                          })
                        : tx("conflictUnsourced", { range, a: value(a.value), b: value(b.value) })}
                </span>
            </p>
            {act ? (
                <div
                    role="group"
                    aria-labelledby={textId}
                    className="mt-2.5 flex flex-wrap items-center gap-2"
                >
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => keep(a, b)}
                        className="@max-sm:h-10"
                    >
                        {t("keep", { value: value(a.value), source: source(a.source) })}
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => keep(b, a)}
                        className="@max-sm:h-10"
                    >
                        {t("keep", { value: value(b.value), source: source(b.source) })}
                    </Button>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                            void act(id, () =>
                                setAside(id, SET_ASIDE_DAYS.conflict, t("ignoredBoth"))
                            )
                        }
                        className="text-ink-2 @max-sm:h-10"
                    >
                        {t("ignore")}
                    </Button>
                </div>
            ) : null}
        </div>
    );
}

/** "No number yet this week for MRR." with Record it and Ignore beside it. */
export function MissingRow({
    metricId,
    name,
    week,
    act,
    onRecord,
    className,
}: {
    metricId: string;
    name: string;
    /** The agenda week the signals were computed for; keys the Ignore. */
    week: string;
    act: Act;
    onRecord: (metricId: string) => void;
    className?: string;
}) {
    const t = useTranslations("vantage.metricSuggestions");
    const textId = useId();
    const id = missingId(week, metricId);
    return (
        <div
            role="group"
            aria-labelledby={textId}
            className={cn("mt-2.5 flex flex-wrap items-center gap-2", className)}
        >
            <p
                id={textId}
                className="text-ink-2 @max-sm:basis-full flex flex-[1_1_auto] items-center gap-2 text-[13px] leading-[19px]"
            >
                <CircleDashed aria-hidden="true" className="text-ink-3 size-3.5 shrink-0" />
                <span>{t("noNumber", { name })}</span>
            </p>
            <Button
                variant="outline"
                size="sm"
                onClick={() => onRecord(metricId)}
                className="@max-sm:h-10"
            >
                {t("recordIt")}
            </Button>
            <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                    void act(id, () => setAside(id, SET_ASIDE_DAYS.nudge, t("hiddenWeek")))
                }
                className="text-ink-2 @max-sm:h-10"
            >
                {t("ignore")}
            </Button>
        </div>
    );
}
