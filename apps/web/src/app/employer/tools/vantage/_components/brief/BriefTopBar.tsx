"use client";

import { ChevronLeft, Printer } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";

import type { WeeklyReviewListDto } from "../../api";
import { Mono } from "../look/parts";
import { BriefLink } from "./BriefLink";

type Run = WeeklyReviewListDto["runs"][number];

/**
 * "‹ This week" on the left; the brief's version menu and Print on the right.
 * With no brief on screen (empty, an error) only the way back is shown.
 */
export function BriefTopBar({
    backHref,
    runs,
    reportId,
    onSelectVersion,
}: {
    backHref: string;
    runs: readonly Run[];
    /** The brief on screen, or null when there is none. */
    reportId: string | null;
    onSelectVersion: (id: string) => void;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const tb = useTranslations("vantageBrief");
    const locale = useLocale();
    const accepted = runs.filter(run => run.status === "accepted");
    const current = accepted.find(run => run.id === reportId);
    // The week's briefs are numbered in the order they were written.
    // (`review_version` counts decisions on one brief, so it cannot tell briefs apart.)
    const number = new Map(
        [...accepted]
            .sort(
                (a, b) =>
                    Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id)
            )
            .map((run, index) => [run.id, index + 1])
    );
    const mono = (chunks: ReactNode) => <Mono>{chunks}</Mono>;
    // "Version 2 · Dec 10, 9:02 AM"; on a phone the trigger drops the time to stay on one line.
    const label = (run: Run, time = true) => {
        const date = new Date(run.created_at);
        return tb.rich("version.item", {
            version: number.get(run.id) ?? 1,
            date: Number.isNaN(date.getTime())
                ? run.created_at
                : new Intl.DateTimeFormat(locale, {
                      month: "short",
                      day: "numeric",
                      ...(time ? { hour: "numeric", minute: "2-digit" } : {}),
                  }).format(date),
            mono,
        });
    };

    return (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <Button
                asChild
                variant="outline"
                size="sm"
                className="border-line bg-panel text-ink-2 hover:bg-panel hover:text-ink dark:bg-panel-2 dark:hover:bg-panel-2 @max-sm:h-10 h-7 gap-1 rounded-lg pl-1.5 pr-2.5 text-[13px] font-normal has-[>svg]:pl-1.5 has-[>svg]:pr-2.5"
            >
                <BriefLink href={backHref} aria-label={t("reading.back")}>
                    <ChevronLeft aria-hidden="true" className="size-3.5" />
                    {t("founder.title")}
                </BriefLink>
            </Button>
            {reportId ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Select
                        value={reportId}
                        onValueChange={id => {
                            if (id !== reportId) onSelectVersion(id);
                        }}
                    >
                        <SelectTrigger
                            size="sm"
                            aria-label={tb("version.menu")}
                            className="border-line bg-panel text-ink dark:bg-panel-2 dark:hover:bg-panel-2 @max-sm:data-[size=sm]:h-10 w-auto max-w-full gap-2 rounded-lg px-2.5 text-[13px] data-[size=sm]:h-8"
                        >
                            <SelectValue placeholder={t("selectReport")}>
                                {current ? (
                                    <>
                                        <span className="@max-sm:hidden">{label(current)}</span>
                                        <span className="@max-sm:inline hidden">
                                            {label(current, false)}
                                        </span>
                                    </>
                                ) : undefined}
                            </SelectValue>
                        </SelectTrigger>
                        <SelectContent align="end">
                            {accepted.map(run => (
                                // The list sits outside the page, so it takes its rows'
                                // height from the trigger: 32px, or 40px on a phone.
                                <SelectItem
                                    key={run.id}
                                    value={run.id}
                                    className="min-h-[var(--radix-select-trigger-height)] text-[13px] outline-none"
                                >
                                    <span>{label(run)}</span>
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={t("reading.print")}
                        onClick={() => window.print()}
                        className="text-ink-2 @max-sm:h-10 text-[13px]"
                    >
                        <Printer aria-hidden="true" />
                        {tb("print")}
                    </Button>
                </div>
            ) : null}
        </div>
    );
}
