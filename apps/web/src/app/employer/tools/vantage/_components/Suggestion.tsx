"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";

import { VantageMark } from "~/components/icons/vantage";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import type { VantageEvidenceRef } from "../api";

/**
 * The one way Vantage shows something it prepared: a dashed card (dashed is
 * proposed; solid is agreed) that says what it is, why, and from what, with
 * the answers on its face — take it or leave it, one click either way. What
 * the founder wrote or already took never wears this.
 */

const MAX_CHIPS = 3;

/** The sources a suggestion stands on, as small named chips; "no source on file" when it has none. */
export function SourceChips({
    refs,
    unsupported,
    className,
}: {
    refs: readonly VantageEvidenceRef[];
    unsupported?: boolean;
    className?: string;
}) {
    const t = useTranslations("vantage.primitives");
    if (refs.length === 0 && !unsupported) return null;
    return (
        <span className={cn("inline-flex flex-wrap gap-1.5", className)}>
            {refs.map(r => (
                <span
                    key={r.ref}
                    title={r.ref}
                    className="bg-panel-2 text-ink-2 inline-flex max-w-[280px] items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] leading-[18px]"
                >
                    <span className="truncate">{r.label}</span>
                    {r.date ? (
                        <span className="text-ink-3 shrink-0 whitespace-nowrap font-mono tabular-nums">
                            {r.date}
                        </span>
                    ) : null}
                </span>
            ))}
            {unsupported ? (
                <span className="border-warn text-warn-ink inline-flex items-center rounded-md border border-dashed px-2 py-0.5 text-[12px] leading-[18px]">
                    {t("noSource")}
                </span>
            ) : null}
        </span>
    );
}

export function SuggestionCard({
    label,
    kicker,
    meta,
    title,
    reason,
    sources,
    unsupported,
    actions,
    details,
    detailsLabel,
    menu,
    className,
}: {
    /** Accessible name for the card, e.g. the topic title. */
    label: string;
    /** What kind of suggestion, after Vantage's mark: "Suggested for the agenda". */
    kicker: ReactNode;
    /** Right of the kicker: "1 day late", "From the meeting". */
    meta?: ReactNode;
    title: ReactNode;
    reason?: ReactNode;
    sources?: VantageEvidenceRef[];
    unsupported?: boolean;
    /** The one-click answers; the first is the suggestion, then Ignore. */
    actions: ReactNode;
    /** The full reasoning, one click away. */
    details?: ReactNode;
    detailsLabel?: string;
    /** Everything else you can do with it (edit, share, delete), out of the way. */
    menu?: ReactNode;
    className?: string;
}) {
    const t = useTranslations("vantage.suggestion");
    const [open, setOpen] = useState(false);
    const detailsId = useId();
    const titleId = useId();
    const refs = sources ?? [];
    const shown = refs.slice(0, MAX_CHIPS);
    const more = refs.length - shown.length;
    return (
        <article
            aria-label={label}
            className={cn(
                "border-ink-4 @max-sm:px-3.5 flex flex-col gap-2 rounded-xl border border-dashed px-4 pb-3.5 pt-3",
                className
            )}
        >
            <div className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-ink-3 inline-flex items-center gap-1.5 text-[12px] leading-4">
                    <span className="text-brand-ink inline-flex">
                        <VantageMark size={12} />
                    </span>
                    {kicker}
                </span>
                {meta ? (
                    <span className="text-ink-3 ml-auto text-[12px] leading-4">{meta}</span>
                ) : null}
                {menu ? (
                    <div className={cn("-my-1 -mr-1.5", !meta && "ml-auto")}>{menu}</div>
                ) : null}
            </div>
            <div id={titleId} className="text-ink text-[16px] font-medium leading-6">
                {title}
            </div>
            {reason ? (
                <p className="text-ink-2 max-w-[72ch] text-[14px] leading-[21px]">{reason}</p>
            ) : null}
            {shown.length > 0 || unsupported ? (
                <div className="flex flex-wrap items-center gap-1.5">
                    <SourceChips refs={shown} unsupported={unsupported} />
                    {more > 0 ? (
                        <span className="text-ink-3 text-[12px] leading-4">
                            {t("more", { count: more })}
                        </span>
                    ) : null}
                </div>
            ) : null}
            {/* Labelled by the title, so "Add to agenda" is heard with what it adds. */}
            <div
                role="group"
                aria-labelledby={titleId}
                className="mt-1 flex flex-wrap items-center gap-2"
            >
                {actions}
                {details ? (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setOpen(o => !o)}
                        aria-expanded={open}
                        aria-controls={detailsId}
                        className="text-ink-3 @max-sm:h-10 ml-auto gap-1 px-1.5 text-[13px] font-normal"
                    >
                        {detailsLabel ?? t("details")}
                        <ChevronDown
                            className={cn(
                                "size-3.5 transition-transform motion-reduce:transition-none",
                                open && "rotate-180"
                            )}
                            aria-hidden="true"
                        />
                    </Button>
                ) : null}
            </div>
            {details && open ? (
                <div id={detailsId} className="border-line-2 mt-1 border-t pt-3">
                    {details}
                </div>
            ) : null}
        </article>
    );
}

/**
 * A small suggestion on one line: an icon, one sentence and its two answers,
 * in a dashed outline. On a phone the answers go under the sentence.
 */
export function SuggestionNudge({
    label,
    icon,
    title,
    actions,
    className,
}: {
    label: string;
    icon?: ReactNode;
    title: ReactNode;
    actions: ReactNode;
    className?: string;
}) {
    const titleId = useId();
    return (
        <article
            aria-label={label}
            className={cn(
                "border-ink-4 @max-sm:flex-wrap @max-sm:items-start @max-sm:px-3.5 flex items-center gap-3 rounded-xl border border-dashed px-4 py-3",
                className
            )}
        >
            {icon ? (
                <span
                    aria-hidden="true"
                    className="text-ink-3 @max-sm:mt-[3px] inline-flex shrink-0 [&_svg]:size-4"
                >
                    {icon}
                </span>
            ) : null}
            <p
                id={titleId}
                className="text-ink-2 @max-sm:basis-[calc(100%-28px)] min-w-0 flex-1 text-[14px] leading-[21px]"
            >
                {title}
            </p>
            <div
                role="group"
                aria-labelledby={titleId}
                className={cn("flex shrink-0 flex-wrap items-center gap-2", icon && "@max-sm:ml-7")}
            >
                {actions}
            </div>
        </article>
    );
}
