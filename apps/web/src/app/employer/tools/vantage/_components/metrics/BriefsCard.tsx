"use client";

import { ListChecks } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, type ReactNode } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { useOptionalToolNav } from "~/components/tool-app/nav";
import { Button } from "~/components/ui/button";
import { toolTabHref } from "~/lib/tool-app/locations";

import type { BriefRun } from "../../_lib/briefWeeks";
import { addDaysIso, todayIso, useVantageFormat } from "../../_lib/format";
import { mondayOf } from "../../_lib/isoWeeks";
import { weeklyBriefPath } from "../../_lib/paths";

const LINK =
    "text-brand-ink @max-sm:min-h-10 inline-flex min-h-6 items-center font-medium underline-offset-4 hover:underline";

/**
 * The weekly briefs behind the dashed lines, each a link to the brief, and
 * the count of numbers on file with the table one click away.
 */
export function BriefsCard({
    briefs,
    numbers,
    tableId,
    tableOpen,
    onToggleTable,
}: {
    /** The briefs to list, oldest first. */
    briefs: readonly BriefRun[];
    /** How many numbers are on file. */
    numbers: number;
    tableId: string;
    tableOpen: boolean;
    onToggleTable: () => void;
}) {
    const t = useTranslations("vantage.capture.metrics");
    const fmt = useVantageFormat();
    const nav = useOptionalToolNav();
    const titleId = useId();
    const thisWeek = mondayOf(todayIso());
    const link = (href: string, children: ReactNode) =>
        nav ? (
            <ToolLink href={href} className={LINK}>
                {children}
            </ToolLink>
        ) : (
            <a href={toolTabHref("vantage", href)} className={LINK}>
                {children}
            </a>
        );

    return (
        <section
            aria-labelledby={titleId}
            className="border-line bg-panel @max-sm:px-3.5 @max-sm:pb-3 @max-sm:pt-3.5 flex min-w-0 flex-col rounded-xl border px-5 pb-3.5 pt-[18px]"
        >
            <h2 id={titleId} className="text-ink text-[14px] font-semibold leading-5">
                {t("briefs.title")}
            </h2>
            <div className="flex-1">
                {briefs.length > 0 ? (
                    <ul className="mt-3">
                        {briefs.map(brief => {
                            const written = fmt.date(todayIso(new Date(brief.createdAt)));
                            return (
                                <li
                                    key={brief.week}
                                    className="border-line-2 @max-sm:grid-cols-[56px_minmax(0,1fr)] grid grid-cols-[64px_minmax(0,1fr)] gap-3 border-t py-2.5 text-[14px] leading-5"
                                >
                                    <span className="text-ink-3 font-mono text-[12px] tabular-nums leading-5">
                                        {fmt.date(brief.week)}
                                    </span>
                                    <div className="min-w-0">
                                        {link(
                                            weeklyBriefPath(brief.week, brief.id),
                                            t("briefs.link", {
                                                range: fmt.weekRange(
                                                    brief.week,
                                                    addDaysIso(brief.week, 6)
                                                ),
                                            })
                                        )}
                                        <p className="text-ink-3 text-[12px] leading-[17px]">
                                            {brief.week === thisWeek
                                                ? t("briefs.writtenThisWeek", { date: written })
                                                : t("briefs.written", { date: written })}
                                        </p>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                ) : (
                    <p className="text-ink-2 mt-3 text-[13px] leading-[19px]">{t("briefs.none")}</p>
                )}
            </div>
            <div className="border-line-2 text-ink-2 mt-2.5 flex gap-2 border-t pt-2.5 text-[13px] leading-[19px]">
                <ListChecks aria-hidden="true" className="text-ink-3 mt-[5px] size-3.5 shrink-0" />
                <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
                    <span>{t("numbersRecorded", { count: numbers })}</span>
                    {numbers > 0 ? (
                        <Button
                            variant="link"
                            aria-expanded={tableOpen}
                            aria-controls={tableOpen ? tableId : undefined}
                            onClick={onToggleTable}
                            className="text-brand-ink @max-sm:h-10 h-6 p-0 text-[13px] font-medium"
                        >
                            {tableOpen ? t("hideTable") : t("openTable")}
                        </Button>
                    ) : null}
                </p>
            </div>
        </section>
    );
}
