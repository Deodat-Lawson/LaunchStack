"use client";

/**
 * The parts every Vantage screen is drawn with, in direction C's look
 * ("Run of show", applied to V2's brief → decisions → plan → work loop):
 *
 * - A solid outline is something agreed; a dashed one is a proposal nobody
 *   has agreed to yet (a suggestion, a plan before approval, an agent's
 *   draft before you accept it). Empty states and notices are solid.
 * - Type sizes 12 / 13 / 14 / 16 / 20 / 26 (24 for a phone's page title,
 *   30 for the weekly brief's title). Nothing under 12px.
 * - Times and counts in JetBrains Mono (`font-mono tabular-nums`).
 * - At most one filled button on a screen; everything else is outline,
 *   ghost or a link.
 *
 * Phone layouts follow the tab's width, not the window's: use the container
 * variants (`@max-lg` folds the side column, `@max-sm` is a phone).
 */

import type { ReactNode } from "react";
import {
    Bot,
    ChevronLeft,
    ChevronRight,
    CircleAlert,
    CircleX,
    Info,
    TriangleAlert,
    UserRound,
} from "lucide-react";

import { VantageMark } from "~/components/icons/vantage";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

/** The page: C's padding and width, the same on every screen. */
export function Page({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <div
            className={cn(
                "@max-sm:px-4 @max-sm:pb-12 @max-sm:pt-5 mx-auto w-full max-w-[1300px] px-10 pb-14 pt-7",
                className
            )}
        >
            {children}
        </div>
    );
}

/** The page's title: 26px, 24px on a phone. */
export function PageTitle({
    children,
    className,
    live = false,
}: {
    children: ReactNode;
    className?: string;
    /** Announce changes (the week title, as the arrows move it). */
    live?: boolean;
}) {
    return (
        <h1
            aria-live={live ? "polite" : undefined}
            className={cn(
                "display text-ink @max-sm:text-[24px] @max-sm:leading-[30px] text-balance text-[26px] font-semibold leading-8 tracking-[-0.018em]",
                className
            )}
        >
            {children}
        </h1>
    );
}

/** One sentence under the title. Wrap the number that matters in `<b>`. */
export function PageSub({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <p
            className={cn(
                "text-ink-2 [&_b]:text-ink mt-1 text-[14px] leading-[21px] [&_b]:font-semibold",
                className
            )}
        >
            {children}
        </p>
    );
}

/**
 * Title, its sentence, and the screen's own buttons on the right. On a phone
 * the buttons go under the title instead of squeezing it.
 */
export function PageHeader({
    title,
    sub,
    actions,
    className,
}: {
    title: ReactNode;
    sub?: ReactNode;
    actions?: ReactNode;
    className?: string;
}) {
    return (
        <header
            className={cn(
                "@max-sm:flex-col @max-sm:items-start @max-sm:gap-3 flex items-end justify-between gap-6",
                className
            )}
        >
            <div className="min-w-0">
                {typeof title === "string" ? <PageTitle>{title}</PageTitle> : title}
                {sub ? <PageSub>{sub}</PageSub> : null}
            </div>
            {actions ? (
                <div className="@max-sm:flex-wrap flex shrink-0 items-center gap-2">{actions}</div>
            ) : null}
        </header>
    );
}

/** "‹ Week of Dec 7–13 ›": the week's title with its arrows either side. */
export function WeekTitle({
    children,
    previousLabel,
    nextLabel,
    onPrevious,
    onNext,
    disabled,
}: {
    children: ReactNode;
    previousLabel: string;
    nextLabel: string;
    onPrevious: () => void;
    onNext: () => void;
    disabled?: boolean;
}) {
    return (
        <div className="-ml-1.5 flex items-center gap-0.5">
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-ink-2 @max-sm:size-10 size-8"
                aria-label={previousLabel}
                disabled={disabled}
                onClick={onPrevious}
            >
                <ChevronLeft aria-hidden="true" />
            </Button>
            <PageTitle className="mx-1" live>
                {children}
            </PageTitle>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-ink-2 @max-sm:size-10 size-8"
                aria-label={nextLabel}
                disabled={disabled}
                onClick={onNext}
            >
                <ChevronRight aria-hidden="true" />
            </Button>
        </div>
    );
}

/**
 * The main column beside a 320px side column; one column once the tab is
 * under 880px, the side column folding under the main one.
 */
export function Columns({
    main,
    side,
    className,
}: {
    main: ReactNode;
    side?: ReactNode;
    className?: string;
}) {
    return (
        <div
            className={cn(
                "@max-lg:grid-cols-1 @max-lg:gap-8 mt-7 grid grid-cols-[minmax(0,1fr)_320px] gap-10",
                !side && "grid-cols-1",
                className
            )}
        >
            <div className="min-w-0">{main}</div>
            {side ? <aside className="min-w-0 space-y-6">{side}</aside> : null}
        </div>
    );
}

/** A section heading in the main column, 16px, with a quiet count or a link on the right. */
export function SectionHeading({
    children,
    aside,
    id,
    className,
}: {
    children: ReactNode;
    aside?: ReactNode;
    id?: string;
    className?: string;
}) {
    return (
        <div className={cn("mb-3 flex items-baseline justify-between gap-4", className)}>
            <h2 id={id} className="text-ink min-w-0 text-[16px] font-semibold leading-[22px]">
                {children}
            </h2>
            {aside ? (
                <span className="text-ink-3 shrink-0 text-[13px] leading-[18px]">{aside}</span>
            ) : null}
        </div>
    );
}

/** A heading in the side column, 13px, with a quiet count or a link on the right. */
export function SideHeading({
    children,
    aside,
    id,
}: {
    children: ReactNode;
    aside?: ReactNode;
    id?: string;
}) {
    return (
        <div className="mb-2 flex items-baseline justify-between gap-3">
            <h2 id={id} className="text-ink text-[13px] font-semibold leading-[18px]">
                {children}
            </h2>
            {aside ? (
                <span className="text-ink-3 shrink-0 text-[12px] leading-[17px]">{aside}</span>
            ) : null}
        </div>
    );
}

/**
 * A card. `proposed` draws it dashed on no fill: something nobody has
 * agreed to yet. Otherwise solid, on the panel.
 */
export function Card({
    children,
    proposed = false,
    className,
    as: Tag = "div",
}: {
    children: ReactNode;
    proposed?: boolean;
    className?: string;
    as?: "div" | "section" | "li" | "article";
}) {
    return (
        <Tag
            className={cn(
                "rounded-xl border px-4 py-3.5",
                proposed ? "border-ink-4 border-dashed bg-transparent" : "border-line bg-panel",
                className
            )}
        >
            {children}
        </Tag>
    );
}

/** A card's title (14px) and its line of detail (13px). */
export function CardTitle({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <p className={cn("text-ink text-[14px] font-medium leading-5", className)}>{children}</p>
    );
}

export function CardText({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <p className={cn("text-ink-2 mt-1 text-[13px] leading-[19px]", className)}>{children}</p>
    );
}

/**
 * "Vantage suggests · medium confidence" over the suggestion itself: dashed
 * until someone agrees, solid once they have.
 */
export function Proposal({
    kicker,
    children,
    agreed = false,
    className,
}: {
    kicker: ReactNode;
    children: ReactNode;
    agreed?: boolean;
    className?: string;
}) {
    return (
        <div
            className={cn(
                "rounded-[10px] border px-3.5 py-3",
                agreed ? "border-line bg-panel" : "border-ink-4 border-dashed",
                className
            )}
        >
            <p className="text-ink-3 flex items-center gap-1.5 text-[12px] leading-4">
                <span className="text-brand-ink inline-flex">
                    <VantageMark size={12} />
                </span>
                {kicker}
            </p>
            <div className="mt-1">{children}</div>
        </div>
    );
}

/** Who does a task: you (a person) or an agent. An icon in a 28px circle; never initials. */
export function Who({
    kind,
    label,
    className,
}: {
    kind: "you" | "agent";
    label: string;
    className?: string;
}) {
    return (
        <span
            role="img"
            aria-label={label}
            title={label}
            className={cn(
                "grid size-7 shrink-0 place-items-center rounded-full [&_svg]:size-[15px]",
                kind === "agent" ? "bg-brand-soft text-brand-ink" : "bg-line-2 text-ink-2",
                className
            )}
        >
            {kind === "agent" ? <Bot aria-hidden="true" /> : <UserRound aria-hidden="true" />}
        </span>
    );
}

export type NoticeTone = "info" | "warn" | "bad";

const NOTICE_ICON: Record<NoticeTone, typeof Info> = {
    info: Info,
    warn: TriangleAlert,
    bad: CircleX,
};

/**
 * A notice above what it is about: an icon, one or two sentences, and at most
 * one button. Warnings and failures carry their colour on the outline and the
 * icon, never as a fill. On a phone the button goes under the text.
 */
export function Notice({
    tone = "info",
    icon,
    children,
    action,
    role,
    compact = false,
    className,
}: {
    tone?: NoticeTone;
    icon?: ReactNode;
    children: ReactNode;
    action?: ReactNode;
    role?: "status" | "alert";
    compact?: boolean;
    className?: string;
}) {
    const Icon = NOTICE_ICON[tone];
    return (
        <div
            role={role ?? (tone === "info" ? "status" : "alert")}
            className={cn(
                "bg-panel @max-sm:flex-wrap flex items-start gap-2.5 rounded-[10px] border",
                compact
                    ? "px-3 py-2 text-[13px] leading-[19px]"
                    : "px-3.5 py-2.5 text-[14px] leading-[21px]",
                tone === "info" && "border-line",
                tone === "warn" && "border-warn",
                tone === "bad" && "border-danger",
                "text-ink [&_b]:font-semibold",
                className
            )}
        >
            <span
                className={cn(
                    "mt-0.5 inline-flex shrink-0 [&_svg]:size-4",
                    tone === "info" && "text-info-ink",
                    tone === "warn" && "text-warn-ink",
                    tone === "bad" && "text-danger-ink"
                )}
            >
                {icon ?? <Icon aria-hidden="true" />}
            </span>
            <div className="min-w-0 flex-1">{children}</div>
            {action ? (
                <div className="@max-sm:basis-full @max-sm:pl-[26px] -my-[3px] shrink-0">
                    {action}
                </div>
            ) : null}
        </div>
    );
}

/** Empty, before the first one of something: a solid card, a title, a sentence, one action. */
export function EmptyBlock({
    title,
    body,
    action,
    className,
}: {
    title: ReactNode;
    body?: ReactNode;
    action?: ReactNode;
    className?: string;
}) {
    return (
        <div className={cn("border-line rounded-xl border px-[22px] py-5", className)}>
            <p className="text-ink text-[16px] font-semibold leading-[22px]">{title}</p>
            {body ? <p className="text-ink-2 mt-1 text-[14px] leading-[21px]">{body}</p> : null}
            {action ? <div className="mt-3.5 flex flex-wrap gap-2">{action}</div> : null}
        </div>
    );
}

/** What is not known (an unknown, an open question): a dotted underline in the warning colour. */
export function Missing({ children }: { children: ReactNode }) {
    return (
        <span className="decoration-warn underline decoration-dotted underline-offset-[3px]">
            {children}
        </span>
    );
}

/** An inline failure next to the control that caused it. */
export function InlineAlert({ children }: { children: ReactNode }) {
    return (
        <p
            role="alert"
            className="text-danger-ink flex items-start gap-1.5 text-[13px] leading-[19px]"
        >
            <CircleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>{children}</span>
        </p>
    );
}

/** Times, dates in a list, counts and versions: JetBrains Mono, tabular. */
export function Mono({ children, className }: { children: ReactNode; className?: string }) {
    return <span className={cn("font-mono tabular-nums", className)}>{children}</span>;
}

/** A small text action in the accent ("Read it →", "Change"), 24px tall so it stays a target. */
export const linkClass =
    "text-brand-ink inline-flex min-h-6 items-center gap-1 text-[13px] font-medium hover:underline underline-offset-4 [&_svg]:size-3.5";
