"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";

import type { MetricDefinitionDto, MetricObservationDto } from "../../api";
import { useVantageFormat } from "../../_lib/format";

/**
 * Every number on file, newest period first (the order the API lists them),
 * each with its period, source and note, and Remove for someone who may
 * write (without `onRemove`, no Remove and no column for it). A table on a
 * wide screen; a list on a phone, where five columns do not fit.
 */
export function RecordedNumbers({
    id,
    observations,
    definitions,
    onRemove,
}: {
    id: string;
    observations: readonly MetricObservationDto[];
    definitions: readonly MetricDefinitionDto[];
    onRemove?: (o: MetricObservationDto) => void;
}) {
    const t = useTranslations("vantage.metrics");
    const tx = useTranslations("vantage.capture.metrics");
    const tc = useTranslations("common");
    const fmt = useVantageFormat();
    const unitOf = (o: MetricObservationDto) =>
        definitions.find(d => d.id === o.metricId)?.unit ?? "count";
    const period = (o: MetricObservationDto) =>
        o.periodStart === o.periodEnd
            ? fmt.date(o.periodStart)
            : fmt.weekRange(o.periodStart, o.periodEnd);
    const source = (o: MetricObservationDto): ReactNode =>
        o.source ?? <span className="text-warn-ink">{tx("noSource")}</span>;
    const remove = (o: MetricObservationDto, removeIt: (o: MetricObservationDto) => void) => (
        <Button
            variant="ghost"
            size="sm"
            onClick={() => removeIt(o)}
            aria-label={tx("removeNumber", {
                value: fmt.number(o.value, unitOf(o)),
                name: o.metricName,
                period: period(o),
            })}
            className="text-ink-2 @max-sm:h-10"
        >
            {tc("actions.remove")}
        </Button>
    );

    return (
        <section id={id} aria-labelledby={`${id}-title`} className="mt-6">
            <div className="mb-3 flex items-baseline justify-between gap-4">
                <h2
                    id={`${id}-title`}
                    className="text-ink text-[16px] font-semibold leading-[22px]"
                >
                    {t("recorded")}
                </h2>
                <span className="text-ink-3 shrink-0 text-[13px] leading-[18px]">
                    {t("recordedAside")}
                </span>
            </div>
            <div className="border-line bg-panel @max-sm:hidden overflow-x-auto rounded-xl border">
                <table className="w-full border-separate border-spacing-0 text-[13px] leading-[19px]">
                    <thead>
                        <tr className="text-ink-3 text-left text-[12px] leading-[17px]">
                            <th scope="col" className="px-3.5 py-2 font-medium">
                                {t("table.metric")}
                            </th>
                            <th scope="col" className="px-3.5 py-2 text-right font-medium">
                                {t("table.value")}
                            </th>
                            <th scope="col" className="px-3.5 py-2 font-medium">
                                {t("table.period")}
                            </th>
                            <th scope="col" className="px-3.5 py-2 font-medium">
                                {t("table.source")}
                            </th>
                            <th scope="col" className="px-3.5 py-2 font-medium">
                                {t("table.note")}
                            </th>
                            {onRemove ? (
                                <th scope="col" className="px-2 py-2">
                                    <span className="sr-only">{tx("tableActions")}</span>
                                </th>
                            ) : null}
                        </tr>
                    </thead>
                    <tbody>
                        {observations.map(o => (
                            <tr key={o.id}>
                                <td className="border-line-2 text-ink h-10 border-t px-3.5 font-medium">
                                    {o.metricName}
                                </td>
                                <td className="border-line-2 text-ink h-10 border-t px-3.5 text-right tabular-nums">
                                    {fmt.number(o.value, unitOf(o))}
                                </td>
                                <td className="border-line-2 text-ink-2 h-10 whitespace-nowrap border-t px-3.5">
                                    {period(o)}
                                </td>
                                <td className="border-line-2 text-ink-2 h-10 max-w-[200px] truncate border-t px-3.5">
                                    {source(o)}
                                </td>
                                <td className="border-line-2 text-ink-2 h-10 max-w-[320px] truncate border-t px-3.5">
                                    {o.note ?? ""}
                                </td>
                                {onRemove ? (
                                    <td className="border-line-2 h-10 w-[1%] border-t px-2 text-right">
                                        {remove(o, onRemove)}
                                    </td>
                                ) : null}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <ul className="border-line bg-panel @max-sm:block hidden rounded-xl border">
                {observations.map(o => (
                    <li
                        key={o.id}
                        className="border-line-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-t py-2.5 pl-3.5 pr-1.5 first:border-t-0"
                    >
                        <div className="min-w-0">
                            <p className="text-ink text-[14px] font-medium leading-5">
                                {o.metricName}
                                <b className="ml-1.5 font-semibold tabular-nums">
                                    {fmt.number(o.value, unitOf(o))}
                                </b>
                            </p>
                            <p className="text-ink-2 mt-0.5 text-[13px] leading-[19px]">
                                {period(o)}
                                {tx("separator")}
                                {source(o)}
                                {o.note ? (
                                    <>
                                        {tx("separator")}
                                        {o.note}
                                    </>
                                ) : null}
                            </p>
                        </div>
                        {onRemove ? remove(o, onRemove) : null}
                    </li>
                ))}
            </ul>
        </section>
    );
}
