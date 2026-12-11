"use client";

import { Pencil, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useMemo } from "react";

import { Button } from "~/components/ui/button";

import type { MetricDefinitionDto, MetricObservationDto } from "../../api";
import type { Outcome } from "../../_lib/actions";
import { useVantageFormat, type VantageFormat } from "../../_lib/format";
import { metricHeadline, metricLine, type WeekNumber } from "../../_lib/metricsChart";
import { MoreMenu } from "../look/MoreMenu";
import { ConflictCaption, MissingRow, type MetricConflict } from "../MetricSuggestions";
import { LineChart } from "./LineChart";

/** Time units say their word in full ("12 minutes"); over a dot the number is enough. */
function valueFormat(fmt: VantageFormat, unit: string) {
    const shown = unit === "minutes" || unit === "days" ? "count" : unit;
    return (value: number) => fmt.number(value, shown);
}

/** A gridline's value: "$9.5K" rather than "$9,500" once it reaches the thousands. */
function axisFormat(fmt: VantageFormat, unit: string) {
    const compact = new Intl.NumberFormat(fmt.locale, {
        notation: "compact",
        maximumSignificantDigits: 3,
    });
    const symbol = unit === "usd" ? "$" : unit === "eur" ? "€" : null;
    return (value: number) => {
        if (symbol && Math.abs(value) >= 1000) return `${symbol}${compact.format(value)}`;
        if (unit === "percent") return fmt.number(value, "percent");
        return fmt.number(value, symbol ? unit : "count");
    };
}

export interface MetricCardProps {
    definition: MetricDefinitionDto;
    /** The metric's numbers, one per week, newest first. */
    numbers: readonly WeekNumber[];
    /** The shared axis: Mondays, oldest first, and their labels. */
    weeks: readonly string[];
    weekLabels: readonly string[];
    /** The weekly briefs on the axis, at fractional week positions. */
    marks: readonly { position: number; label: string }[];
    maxWeeks: number;
    /** Two sources that disagree about one of its weeks, still to settle. */
    conflicts: readonly MetricConflict[];
    /** It has no number this week (and that has not been set aside). */
    missing: boolean;
    /** The agenda week the signals were computed for. */
    week: string | null;
    observations: readonly MetricObservationDto[];
    /**
     * The viewer may write metrics (`documents.edit`, which every metric write
     * needs on the server). Without it the card has no +, no … menu, and no
     * answers to Vantage's questions.
     */
    canEdit: boolean;
    act: (id: string, work: () => Promise<Outcome>) => Promise<void>;
    onRecord: (metricId: string) => void;
    onEdit: () => void;
    onRemove: () => void;
}

/** A number's period: "Nov 30 – Dec 6", or one day when it starts and ends on it. */
function periodOf(fmt: VantageFormat, start: string, end: string): string {
    return start === end ? fmt.date(start) : fmt.weekRange(start, end);
}

/**
 * One metric: its name and key (what a CSV's `metric` column can say), its
 * latest number with its change and the period it is for, what it counts,
 * its line by week with the weekly briefs on it, and what Vantage asks about
 * it (two sources to settle, or no number yet this week). When none of the
 * weeks that fit the card has a number, it says so instead of drawing an
 * empty chart. A viewer who may not write reads the same card, with which
 * sources disagree but nothing to answer.
 */
export function MetricCard({
    definition,
    numbers,
    weeks,
    weekLabels,
    marks,
    maxWeeks,
    conflicts,
    missing,
    week,
    observations,
    canEdit,
    act,
    onRecord,
    onEdit,
    onRemove,
}: MetricCardProps) {
    const t = useTranslations("vantage.capture.metrics");
    const tm = useTranslations("vantage.metrics");
    const fmt = useVantageFormat();
    const titleId = useId();
    const unit = definition.unit;
    const headline = metricHeadline(numbers);
    const line = useMemo(() => metricLine(numbers, weeks), [numbers, weeks]);
    const latestPeriod = headline
        ? periodOf(
              fmt,
              headline.latest.observation.periodStart,
              headline.latest.observation.periodEnd
          )
        : null;
    const format = useMemo(() => valueFormat(fmt, unit), [fmt, unit]);
    const axis = useMemo(() => axisFormat(fmt, unit), [fmt, unit]);
    const integer = numbers.every(
        n => Number.isInteger(n.observation.value) && Number.isInteger(n.other?.value ?? 0)
    );
    const name = definition.name;

    return (
        <section
            aria-labelledby={titleId}
            className="border-line bg-panel @max-sm:px-3.5 @max-sm:pb-3 @max-sm:pt-3.5 flex min-w-0 flex-col rounded-xl border px-5 pb-3.5 pt-[18px]"
        >
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <h2
                            id={titleId}
                            className="text-ink min-w-0 text-[14px] font-semibold leading-5"
                        >
                            {name}
                        </h2>
                        <span className="text-ink-3 min-w-0 break-all font-mono text-[12px] leading-5">
                            {definition.key}
                        </span>
                    </div>
                    {headline ? (
                        <p className="text-ink whitespace-nowrap text-[20px] font-semibold tabular-nums leading-[26px]">
                            {fmt.number(headline.latest.observation.value, unit)}
                            {headline.delta !== null ? (
                                <span className="text-ink-2 ml-2 text-[13px] font-normal">
                                    {fmt.change(headline.pct, headline.delta, unit)}
                                </span>
                            ) : null}
                            {latestPeriod ? (
                                <span className="text-ink-3 ml-2 text-[12px] font-normal">
                                    {t("latestFor", { range: latestPeriod })}
                                </span>
                            ) : null}
                        </p>
                    ) : null}
                </div>
                {canEdit ? (
                    <div className="-mr-2 -mt-1 flex shrink-0 items-center gap-0.5">
                        <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t("recordFor", { name })}
                            onClick={() => onRecord(definition.id)}
                            className="text-ink-2 @max-sm:size-10 size-7"
                        >
                            <Plus aria-hidden="true" />
                        </Button>
                        <MoreMenu
                            label={t("actionsFor", { name })}
                            items={[
                                {
                                    key: "edit",
                                    label: t("menu.edit"),
                                    icon: <Pencil aria-hidden="true" />,
                                    onSelect: onEdit,
                                },
                                {
                                    key: "remove",
                                    label: t("menu.remove"),
                                    icon: <Trash2 aria-hidden="true" />,
                                    onSelect: onRemove,
                                    destructive: true,
                                },
                            ]}
                        />
                    </div>
                ) : null}
            </div>
            {definition.definition ? (
                <p className="text-ink-3 mt-0.5 text-[12px] leading-[17px]">
                    {definition.definition}
                </p>
            ) : null}

            <LineChart
                className="mt-2.5"
                weekLabels={weekLabels}
                values={line.values}
                alts={line.alts}
                marks={marks}
                format={format}
                axisFormat={axis}
                integer={integer}
                maxWeeks={maxWeeks}
                label={t("chartLabel", { name })}
                empty={
                    <div className="border-line-2 flex flex-1 flex-col items-start justify-center gap-2.5 rounded-lg border px-4 py-6">
                        <p className="text-ink-2 text-[13px] leading-[19px]">
                            {latestPeriod
                                ? t("noNumbersOnAxis", { range: latestPeriod })
                                : t("noNumbers")}
                        </p>
                        {canEdit ? (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => onRecord(definition.id)}
                                className="@max-sm:h-10"
                            >
                                {tm("recordNumber")}
                            </Button>
                        ) : null}
                    </div>
                }
            />

            {definition.definition ? null : (
                <p className="border-line-2 text-ink-2 mt-2.5 flex gap-2 border-t pt-2.5 text-[13px] leading-[19px]">
                    <TriangleAlert
                        aria-hidden="true"
                        className="text-warn-ink mt-0.5 size-3.5 shrink-0"
                    />
                    <span>{tm("noDefinition")}</span>
                </p>
            )}
            {conflicts.map(conflict => (
                <ConflictCaption
                    key={`${conflict.a.observationId}:${conflict.b.observationId}`}
                    conflict={conflict}
                    unit={unit}
                    observations={observations}
                    act={canEdit ? act : undefined}
                />
            ))}
            {/* "No number yet this week" asks for a number: only for someone who can record one. */}
            {canEdit && missing && week ? (
                <MissingRow
                    metricId={definition.id}
                    name={name}
                    week={week}
                    act={act}
                    onRecord={onRecord}
                />
            ) : null}
        </section>
    );
}
