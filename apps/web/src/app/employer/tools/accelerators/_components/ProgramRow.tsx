"use client";

import { useTranslations } from "next-intl";
import type { MouseEvent } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { Checkbox } from "~/components/ui/checkbox";
import { cn } from "~/lib/utils";

import type { ProgramView, TrackerOpportunity } from "../api";
import { publishedValue, type ProgramDetails } from "../_lib/details";
import { shortPlace } from "../_lib/facts";
import { COMPARE_LIMIT } from "../_lib/list";
import { isConfirmedIneligible } from "../_lib/vision-filters";
import { RowFigures } from "./ProgramFigures";
import { ProgramLogo, ScoreRing } from "./ProgramFacts";
import { StagePill } from "./Stage";

/** A plain click: not one that asks the browser for a new tab or window. */
export function isPlainClick(event: MouseEvent): boolean {
    return (
        event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
    );
}

/**
 * One line per Program: who it is, the facts it is decided on, then the saved fit
 * as a ring. A click opens the quick look; the row is still a link, so ⌘-click
 * opens the Program's page. The tick box adds it to a comparison.
 */
export function ProgramRow({
    view,
    details,
    tracked,
    deadline,
    today,
    href,
    active = false,
    onLook,
    compare,
}: {
    view: ProgramView;
    details: ProgramDetails | undefined;
    tracked: TrackerOpportunity | undefined;
    deadline: string | null;
    today: string;
    href: string;
    /** Shown in the quick look now. */
    active?: boolean;
    onLook?: () => void;
    compare?: {
        checked: boolean;
        /** Four are already picked. */
        full: boolean;
        /** Any is picked, so every row shows its box. */
        picking: boolean;
        onChange: (checked: boolean) => void;
    };
}) {
    const t = useTranslations("accelerators");
    const program = view.program;
    const stages = publishedValue(details?.audience.stages) ?? [];
    const meta = [shortPlace(details), stages.length > 0 ? stages.join(" – ") : null].filter(
        Boolean
    );
    const score = view.fit?.overall.score ?? null;
    const stale = view.freshness.status === "out_of_date";
    const fitLabel =
        view.freshness.status === "not_assessed"
            ? t("fit.unmatched")
            : stale && !view.fit
              ? t("fit.stale")
              : score === null
                ? t("fit.unknown")
                : stale
                  ? `${t("fit.score", { score })} · ${t("fit.stale")}`
                  : t("fit.score", { score });
    const figures = <RowFigures details={details} deadline={deadline} today={today} />;
    return (
        <div
            data-program-row={program.id}
            data-active={active || undefined}
            className={cn(
                "hover:bg-panel-2 group/row relative flex min-w-0 items-center rounded-lg transition-colors",
                active && "bg-brand-soft hover:bg-brand-soft",
                compare?.checked && !active && "bg-panel-2"
            )}
        >
            {compare && (
                <span
                    className={cn(
                        "flex w-7 shrink-0 justify-center self-stretch pl-1 transition-opacity",
                        compare.checked || compare.picking
                            ? "opacity-100"
                            : "opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:hidden"
                    )}
                >
                    <Checkbox
                        checked={compare.checked}
                        disabled={!compare.checked && compare.full}
                        onCheckedChange={value => compare.onChange(value === true)}
                        aria-label={t("compare.add", { name: program.name })}
                        title={
                            !compare.checked && compare.full
                                ? t("compare.full", { limit: COMPARE_LIMIT })
                                : undefined
                        }
                        className="self-center"
                    />
                </span>
            )}
            <ToolLink
                href={href}
                aria-label={`${program.name}, ${fitLabel}`}
                onClick={event => {
                    if (!onLook || !isPlainClick(event)) return;
                    event.preventDefault();
                    onLook();
                }}
                className={cn(
                    "focus-visible:ring-brand/50 group flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2.5 outline-none focus-visible:ring-2",
                    compare && "pl-1"
                )}
            >
                <ProgramLogo program={program} size="sm" />
                <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="flex min-w-0 items-center gap-2">
                        <span className="text-ink group-hover:text-brand-ink truncate text-sm font-medium">
                            {program.name}
                        </span>
                        {isConfirmedIneligible(view) && (
                            <span className="text-danger shrink-0 text-xs">
                                {t("dimensions.eligibility.ineligible")}
                            </span>
                        )}
                        {tracked && <StagePill status={tracked.status} size="xs" />}
                    </p>
                    {/* Facts keep their width; where it is and its stages wrap below when narrow. */}
                    <p className="text-ink-3 group-data-[active]/row:text-ink-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                        {figures}
                        {meta.length > 0 && (
                            <span className="min-w-0 max-w-full truncate">{meta.join(" · ")}</span>
                        )}
                    </p>
                </div>
                {/* Unscored stays blank; an empty ring with "—" means scored without enough evidence. */}
                {view.freshness.status === "not_assessed" ? (
                    <span
                        role="img"
                        aria-label={fitLabel}
                        title={fitLabel}
                        className="size-9 shrink-0"
                    />
                ) : (
                    <ScoreRing score={score} label={fitLabel} size="xs" muted={stale} />
                )}
            </ToolLink>
        </div>
    );
}
