"use client";

import { ArrowRight, ChevronDown, ChevronUp, ExternalLink, GitCompareArrows } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { KeyboardEvent } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { Button } from "~/components/ui/button";
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
} from "~/components/ui/sheet";

import type { ProgramView, TrackerOpportunity } from "../api";
import { publishedValue, type ProgramDetails } from "../_lib/details";
import { FitSummary } from "./FitSummary";
import { KeyFacts, useKeyFacts } from "./ProgramFigures";
import { ProgramLogo, ScoreRing } from "./ProgramFacts";
import { StagePill } from "./Stage";

/** Typing in a field keeps its arrow keys. */
function typing(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    );
}

/**
 * A Program's fit and deciding facts in a side panel over the list, so the list
 * keeps its place. ↑ and ↓ step through the list as it is filtered and sorted;
 * the full page is one button away.
 */
export function QuickLook({
    views,
    current,
    details,
    tracked,
    deadline,
    today,
    href,
    onMove,
    onClose,
    onCloseAutoFocus,
    compare,
}: {
    /** The list in its current order. */
    views: readonly ProgramView[];
    current: ProgramView | null;
    details: ProgramDetails | undefined;
    tracked: TrackerOpportunity | undefined;
    deadline: string | null;
    today: string;
    href: string;
    onMove: (id: string) => void;
    onClose: () => void;
    /** Where focus goes once the panel has closed; the panel itself has no trigger to return to. */
    onCloseAutoFocus: () => void;
    compare: { checked: boolean; full: boolean; onChange: (checked: boolean) => void };
}) {
    const t = useTranslations("accelerators");
    const format = useFormatter();
    const facts = useKeyFacts(details, deadline, today);
    const index = current ? views.findIndex(view => view.program.id === current.program.id) : -1;
    const previous = index > 0 ? views[index - 1] : undefined;
    const next = index >= 0 && index < views.length - 1 ? views[index + 1] : undefined;
    const onKeyDown = (event: KeyboardEvent) => {
        if (typing(event.target) || event.altKey || event.metaKey || event.ctrlKey) return;
        const target =
            event.key === "ArrowDown" ? next : event.key === "ArrowUp" ? previous : undefined;
        if (!target) return;
        event.preventDefault();
        onMove(target.program.id);
    };
    const program = current?.program;
    const score = current?.fit?.overall.score ?? null;
    const stages = publishedValue(details?.audience.stages) ?? [];
    const narrative = publishedValue(details?.audience.narrative)?.replace(
        /^AI-written (?:synthesis|interpretation)\b[^:]*:\s*/i,
        ""
    );
    const stale = current?.freshness.status === "out_of_date";
    // As in the list's row: an out-of-date score is labelled so, and its ring is muted.
    const fitLabel = !current
        ? ""
        : current.freshness.status === "not_assessed"
          ? t("fit.unmatched")
          : stale && !current.fit
            ? t("fit.stale")
            : score === null
              ? t("fit.unknown")
              : stale
                ? `${t("fit.score", { score })} · ${t("fit.stale")}`
                : t("fit.score", { score });
    return (
        <Sheet open={current !== null} onOpenChange={open => !open && onClose()}>
            <SheetContent
                className="w-full gap-0 overflow-y-auto sm:max-w-md"
                onKeyDown={onKeyDown}
                onCloseAutoFocus={event => {
                    event.preventDefault();
                    onCloseAutoFocus();
                }}
                aria-describedby={undefined}
            >
                {current && program && (
                    <>
                        <SheetHeader className="border-line space-y-3 border-b pr-12">
                            <div className="flex items-center gap-3">
                                <ProgramLogo program={program} size="md" />
                                <div className="min-w-0 flex-1">
                                    <SheetTitle className="text-ink truncate text-base">
                                        {program.name}
                                    </SheetTitle>
                                    <SheetDescription className="text-ink-3 truncate text-xs">
                                        {stages.length > 0
                                            ? stages.join(" – ")
                                            : t("quickLook.title")}
                                    </SheetDescription>
                                </div>
                                {current.freshness.status !== "not_assessed" && (
                                    <ScoreRing
                                        score={score}
                                        label={fitLabel}
                                        size="sm"
                                        muted={stale}
                                    />
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <Button asChild size="sm">
                                    <ToolLink href={href}>
                                        {t("quickLook.open")}
                                        <ArrowRight className="size-3.5" />
                                    </ToolLink>
                                </Button>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    aria-pressed={compare.checked}
                                    disabled={!compare.checked && compare.full}
                                    onClick={() => compare.onChange(!compare.checked)}
                                >
                                    <GitCompareArrows className="size-3.5" />
                                    {compare.checked
                                        ? t("compare.inComparison")
                                        : t("compare.addShort")}
                                </Button>
                                <Button asChild variant="ghost" size="sm" className="ml-auto">
                                    <a
                                        href={program.websiteUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                    >
                                        {t("common.website")}
                                        <ExternalLink className="size-3.5" />
                                    </a>
                                </Button>
                            </div>
                        </SheetHeader>
                        <div className="space-y-5 p-4 [container-type:inline-size]">
                            <KeyFacts facts={facts} />
                            {tracked && (
                                <p className="text-ink-2 flex items-center gap-2 text-xs">
                                    {t("quickLook.tracked")}
                                    <StagePill status={tracked.status} size="xs" />
                                    {tracked.nextAction && (
                                        <span className="text-ink-3 truncate">
                                            {tracked.nextAction}
                                        </span>
                                    )}
                                </p>
                            )}
                            <section className="space-y-2">
                                <h3 className="text-ink text-sm font-semibold">{t("fit.title")}</h3>
                                {/* A result the profile, the Program or the rules have moved past says so first. */}
                                {current.freshness.status === "out_of_date" && (
                                    <p
                                        role="status"
                                        className="text-warn-ink text-xs leading-relaxed"
                                    >
                                        {t("fit.staleBecause", {
                                            reasons: format.list(
                                                current.freshness.reasons.map(reason =>
                                                    t(`fit.staleReasons.${reason}`)
                                                )
                                            ),
                                        })}
                                    </p>
                                )}
                                {current.fit ? (
                                    <FitSummary fit={current.fit} />
                                ) : (
                                    !stale && (
                                        <p className="text-ink-3 text-xs leading-relaxed">
                                            {t("fit.unmatchedHint")}
                                        </p>
                                    )
                                )}
                            </section>
                            {narrative && (
                                <section className="space-y-1.5">
                                    <h3 className="text-ink text-sm font-semibold">
                                        {t("quickLook.audience")}
                                    </h3>
                                    <p className="text-ink-2 line-clamp-5 text-sm leading-relaxed">
                                        {narrative}
                                    </p>
                                </section>
                            )}
                        </div>
                        <div className="border-line text-ink-3 mt-auto flex items-center justify-between gap-2 border-t px-4 py-2.5 text-xs">
                            <span className="tabular-nums">
                                {t("quickLook.position", {
                                    index: format.number(index + 1),
                                    total: format.number(views.length),
                                })}
                            </span>
                            <span className="flex items-center gap-1">
                                <span className="mr-1 [@media(hover:none)]:hidden">
                                    {t("quickLook.keys")}
                                </span>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="size-7"
                                    disabled={!previous}
                                    aria-label={t("quickLook.previous")}
                                    onClick={() => previous && onMove(previous.program.id)}
                                >
                                    <ChevronUp className="size-4" />
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="size-7"
                                    disabled={!next}
                                    aria-label={t("quickLook.next")}
                                    onClick={() => next && onMove(next.program.id)}
                                >
                                    <ChevronDown className="size-4" />
                                </Button>
                            </span>
                        </div>
                    </>
                )}
            </SheetContent>
        </Sheet>
    );
}
