"use client";

import { GitCompareArrows, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { Button } from "~/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "~/components/ui/dialog";
import { cn } from "~/lib/utils";

import type { ProgramView, TrackerOpportunity } from "../api";
import { publishedValue, type ProgramDetails, type ProgramDetailsMap } from "../_lib/details";
import { cashFigure, closesFigure, equityFigure, shortPlace } from "../_lib/facts";
import { fitHighlights } from "../_lib/fit-summary";
import { COMPARE_LIMIT } from "../_lib/list";
import { useFigures } from "./ProgramFigures";
import { ProgramLogo, ScoreRing } from "./ProgramFacts";
import { StagePill } from "./Stage";

/**
 * The Programs picked for comparison, held at the foot of the list: who is in
 * it, a way to take one out, and the button that lays them side by side.
 */
export function CompareTray({
    views,
    onRemove,
    onClear,
    onOpen,
}: {
    views: readonly ProgramView[];
    onRemove: (id: string) => void;
    onClear: () => void;
    onOpen: () => void;
}) {
    const t = useTranslations("accelerators.compare");
    if (views.length === 0) return null;
    return (
        <div
            role="region"
            aria-label={t("tray")}
            className="border-line bg-panel sticky bottom-3 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-xl border p-2 shadow-lg"
        >
            <ul className="flex min-w-0 flex-wrap items-center gap-1.5">
                {views.map(view => (
                    <li
                        key={view.program.id}
                        className="border-line bg-surface flex min-w-0 items-center gap-1.5 rounded-lg border py-1 pl-1 pr-0.5"
                    >
                        <ProgramLogo program={view.program} size="sm" />
                        {/* Narrow panes show logos only, so the tray stays at most two lines. */}
                        <span className="text-ink max-w-32 truncate text-xs font-medium [@container(max-width:519px)]:sr-only">
                            {view.program.name}
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="text-ink-3 size-6"
                            aria-label={t("remove", { name: view.program.name })}
                            onClick={() => onRemove(view.program.id)}
                        >
                            <X className="size-3.5" />
                        </Button>
                    </li>
                ))}
            </ul>
            <span className="text-ink-3 px-1 text-xs tabular-nums">
                {t("count", { count: views.length, limit: COMPARE_LIMIT })}
            </span>
            <Button type="button" size="sm" disabled={views.length < 2} onClick={onOpen}>
                <GitCompareArrows className="size-3.5" />
                {views.length < 2 ? t("pickAnother") : t("open", { count: views.length })}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClear}>
                {t("clear")}
            </Button>
        </div>
    );
}

interface Row {
    label: string;
    cells: ReactNode[];
}

/**
 * Two to four Programs side by side on the facts they are decided on. A fact a
 * Program does not publish says so in its cell, so a gap is never read as "none".
 */
export function CompareDialog({
    open,
    onOpenChange,
    views,
    details,
    deadlineFor,
    trackedFor,
    hrefFor,
    today,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    views: readonly ProgramView[];
    details: ProgramDetailsMap;
    deadlineFor: (view: ProgramView) => string | null;
    trackedFor: (programId: string) => TrackerOpportunity | undefined;
    hrefFor: (programId: string) => string;
    today: string;
}) {
    const t = useTranslations("accelerators");
    const format = useFormatter();
    const figures = useFigures();
    const unknown = <span className="text-ink-3">{t("facts.notPublished")}</span>;
    // Fit rows are empty because nothing was scored, not because the pages are silent.
    const unscored = <span className="text-ink-3">{t("fit.unmatched")}</span>;
    const value = (text: string | null | undefined) => text ?? unknown;
    const list = (
        dossier: ProgramDetails | undefined,
        pick: (d: ProgramDetails) => string[] | null
    ) => {
        const values = dossier ? pick(dossier) : null;
        return values && values.length > 0 ? values.join(", ") : null;
    };
    // Best fit is among current results for Programs you can join, as in Recommended
    // and the top-score figure; a tie with one that is out of date or ineligible is not it.
    const contender = (view: ProgramView) =>
        view.freshness.status === "current" && view.fit?.eligibility.status !== "ineligible"
            ? (view.fit?.overall.score ?? null)
            : null;
    const best = Math.max(...views.map(view => contender(view) ?? -1));
    const rows: Row[] = [
        {
            label: t("compare.rows.fit"),
            cells: views.map(view => {
                const score = view.fit?.overall.score ?? null;
                if (view.freshness.status === "not_assessed")
                    return (
                        <span key={view.program.id} className="text-ink-3">
                            {t("fit.unmatched")}
                        </span>
                    );
                const label = score === null ? t("fit.unknown") : t("fit.score", { score });
                return (
                    <span key={view.program.id} className="flex items-center gap-2">
                        <ScoreRing
                            score={score}
                            label={label}
                            size="xs"
                            muted={view.freshness.status === "out_of_date"}
                        />
                        {contender(view) === best && views.length > 1 && (
                            <span className="text-success-ink text-xs font-medium">
                                {t("compare.bestFit")}
                            </span>
                        )}
                    </span>
                );
            }),
        },
        {
            label: t("compare.rows.eligibility"),
            cells: views.map(view =>
                view.fit ? (
                    <span
                        key={view.program.id}
                        className={cn(
                            view.fit.eligibility.status === "ineligible" && "text-danger-ink",
                            view.fit.eligibility.status === "eligible" && "text-success-ink"
                        )}
                    >
                        {t(`dimensions.eligibility.${view.fit.eligibility.status}`)}
                    </span>
                ) : (
                    unscored
                )
            ),
        },
        {
            label: t("compare.rows.strongest"),
            cells: views.map(view => {
                const highlight = view.fit ? fitHighlights(view.fit).strongest : null;
                return highlight
                    ? t(`dimensions.names.${highlight.key}`)
                    : view.fit
                      ? unknown
                      : unscored;
            }),
        },
        {
            label: t("compare.rows.weakest"),
            cells: views.map(view => {
                const highlight = view.fit ? fitHighlights(view.fit).weakest : null;
                if (!view.fit) return unscored;
                return highlight ? (
                    `${t(`dimensions.names.${highlight.key}`)} · ${format.number(highlight.score)}`
                ) : (
                    <span className="text-ink-3">—</span>
                );
            }),
        },
        {
            label: t("facts.closes"),
            cells: views.map(view =>
                value(
                    figures.closes(
                        closesFigure(details[view.program.id], deadlineFor(view)),
                        today,
                        true
                    )
                )
            ),
        },
        {
            label: t("facts.cash"),
            cells: views.map(view =>
                value(figures.cash(cashFigure(details[view.program.id]), false))
            ),
        },
        {
            label: t("facts.equity"),
            cells: views.map(view => value(figures.equity(equityFigure(details[view.program.id])))),
        },
        {
            label: t("details.instrument"),
            cells: views.map(view =>
                value(list(details[view.program.id], d => publishedValue(d.deal.instrument)))
            ),
        },
        {
            label: t("facts.where"),
            cells: views.map(view => value(shortPlace(details[view.program.id]))),
        },
        {
            label: t("compare.rows.stages"),
            cells: views.map(view =>
                value(list(details[view.program.id], d => publishedValue(d.audience.stages)))
            ),
        },
        {
            label: t("compare.rows.sectors"),
            cells: views.map(view =>
                value(list(details[view.program.id], d => publishedValue(d.audience.sectors)))
            ),
        },
        {
            label: t("details.benefits"),
            cells: views.map(view =>
                value(list(details[view.program.id], d => publishedValue(d.deal.benefits)))
            ),
        },
        {
            label: t("details.selectivity"),
            cells: views.map(view => {
                const rate = publishedValue(details[view.program.id]?.selectivity)?.rate;
                return rate == null
                    ? unknown
                    : format.number(rate, { style: "percent", maximumFractionDigits: 2 });
            }),
        },
        {
            label: t("compare.rows.application"),
            cells: views.map(view => {
                const tracked = trackedFor(view.program.id);
                return tracked ? (
                    <StagePill status={tracked.status} size="xs" />
                ) : (
                    <span className="text-ink-3">{t("compare.notTracked")}</span>
                );
            }),
        },
    ];
    // Each Program keeps a readable column; past the dialog's width the table scrolls
    // sideways with the row names held in place.
    const minWidth = ["", "min-w-[20rem]", "min-w-[31rem]", "min-w-[42rem]", "min-w-[53rem]"][
        views.length
    ];
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[85vh] w-[calc(100%-2rem)] flex-col gap-4 sm:max-w-5xl">
                <DialogHeader>
                    <DialogTitle className="text-ink">{t("compare.title")}</DialogTitle>
                    <DialogDescription>{t("compare.description")}</DialogDescription>
                </DialogHeader>
                <div className="border-line -mx-1 min-h-0 overflow-auto rounded-xl border">
                    <table className={cn("w-full table-fixed border-collapse text-sm", minWidth)}>
                        <colgroup>
                            <col className="w-36" />
                        </colgroup>
                        <thead>
                            <tr className="bg-panel border-line sticky top-0 z-10 border-b">
                                <th className="bg-panel sticky left-0 z-10 px-3 py-3 text-left" />
                                {views.map(view => (
                                    <th
                                        key={view.program.id}
                                        className="min-w-0 px-3 py-3 text-left font-normal"
                                    >
                                        <ToolLink
                                            href={hrefFor(view.program.id)}
                                            onClick={() => onOpenChange(false)}
                                            className="hover:text-brand-ink text-ink group flex min-w-0 items-center gap-2"
                                        >
                                            <ProgramLogo program={view.program} size="sm" />
                                            <span className="truncate text-sm font-medium group-hover:underline">
                                                {view.program.name}
                                            </span>
                                        </ToolLink>
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(row => (
                                <tr
                                    key={row.label}
                                    className="border-line border-b last:border-b-0"
                                >
                                    <th
                                        scope="row"
                                        className="bg-panel text-ink-3 sticky left-0 px-3 py-2.5 text-left align-top text-xs font-normal"
                                    >
                                        {row.label}
                                    </th>
                                    {row.cells.map((cell, index) => (
                                        <td
                                            key={views[index]!.program.id}
                                            className="text-ink break-words px-3 py-2.5 align-top text-sm"
                                        >
                                            {cell}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </DialogContent>
        </Dialog>
    );
}
