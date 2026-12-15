"use client";

import { Banknote, CalendarClock, PieChart, type LucideIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import type { ProgramDetails } from "../_lib/details";
import {
    cashFigure,
    closesFigure,
    equityFigure,
    shortPlace,
    type CashFigure,
    type ClosesFigure,
    type EquityFigure,
} from "../_lib/facts";
import { daysBetween } from "../_lib/vision-filters";

/** A deadline this close reads in the warning colour. */
export const CLOSING_SOON_DAYS = 14;

/** The deciding facts in the reader's language: compact for a row, full for a page. */
export function useFigures() {
    const t = useTranslations("accelerators.facts");
    const format = useFormatter();
    const money = (amount: number, currency: string, compact: boolean) =>
        format.number(amount, {
            style: "currency",
            currency,
            notation: compact ? "compact" : "standard",
            maximumFractionDigits: compact ? 1 : 0,
        });
    const shortDate = (date: string) =>
        format.dateTime(new Date(`${date}T00:00:00Z`), {
            month: "short",
            day: "numeric",
            timeZone: "UTC",
        });
    const longDate = (date: string) =>
        format.dateTime(new Date(`${date}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
    const percent = (rate: number) =>
        format.number(rate / 100, { style: "percent", maximumFractionDigits: 2 });
    return {
        cash(figure: CashFigure | null, compact = true): string | null {
            if (!figure) return null;
            if (figure.kind === "unclear") return t("cashUnclear");
            if (figure.kind === "several") return t("cashSeveral", { count: figure.count });
            const amount = money(figure.amount, figure.currency, compact);
            return figure.upTo ? t("upTo", { amount }) : amount;
        },
        equity(figure: EquityFigure | null): string | null {
            if (!figure) return null;
            if (figure.kind === "raw") return figure.text;
            if (figure.max === 0) return t("noEquity");
            return figure.min === figure.max
                ? percent(figure.max)
                : t("range", { from: percent(figure.min), to: percent(figure.max) });
        },
        closes(figure: ClosesFigure | null, today: string, long = false): string | null {
            if (!figure) return null;
            if (figure.kind === "rolling") return t("rolling");
            const date = long ? longDate(figure.date) : shortDate(figure.date);
            if (!long) return t("closesOn", { date });
            const days = daysBetween(today, figure.date);
            return t("closesIn", { date, days });
        },
    };
}

function Figure({
    icon: Icon,
    label,
    children,
    tone,
}: {
    icon: LucideIcon;
    /** For screen readers, when the value does not already say what it is. */
    label?: string;
    children: ReactNode;
    tone?: string;
}) {
    const t = useTranslations("accelerators.facts");
    return (
        <span
            className={cn(
                "inline-flex shrink-0 items-center gap-1 whitespace-nowrap",
                tone ?? "text-ink-2"
            )}
        >
            <Icon className="text-ink-3 size-3.5 shrink-0" aria-hidden />
            {label && <span className="sr-only">{t("srLabel", { label })}</span>}
            {children}
        </span>
    );
}

/**
 * A row's facts under its name: when it closes, the cash and the equity, each only
 * when the Program publishes it, so an unknown never takes a slot.
 */
export function RowFigures({
    details,
    deadline,
    today,
}: {
    details: ProgramDetails | undefined;
    deadline: string | null;
    today: string;
}) {
    const t = useTranslations("accelerators.facts");
    const figures = useFigures();
    const closes = closesFigure(details, deadline);
    // A row only shows money it can state as one figure; the rest is for the Program's page.
    const cashValue = cashFigure(details);
    const cash = cashValue?.kind === "amount" ? figures.cash(cashValue) : null;
    const equity = figures.equity(equityFigure(details));
    const soon = closes?.kind === "date" && daysBetween(today, closes.date) <= CLOSING_SOON_DAYS;
    if (!closes && !cash && !equity) return null;
    return (
        <>
            {closes && (
                <Figure
                    icon={CalendarClock}
                    // "Closes Dec 21" says what it is; "Rolling" alone does not.
                    label={closes.kind === "rolling" ? t("closes") : undefined}
                    tone={soon ? "text-warn-ink font-medium" : undefined}
                >
                    {figures.closes(closes, today)}
                </Figure>
            )}
            {cash && (
                <Figure icon={Banknote} label={t("cash")}>
                    {cash}
                </Figure>
            )}
            {equity && <Figure icon={PieChart}>{t("equityShort", { rate: equity })}</Figure>}
        </>
    );
}

export interface KeyFact {
    id: "cash" | "equity" | "closes" | "where";
    label: string;
    value: string | null;
}

/** The four facts a Program is decided on, with null where the pages say nothing. */
export function useKeyFacts(
    details: ProgramDetails | undefined,
    deadline: string | null,
    today: string
): KeyFact[] {
    const t = useTranslations("accelerators.facts");
    const figures = useFigures();
    return [
        { id: "cash", label: t("cash"), value: figures.cash(cashFigure(details), false) },
        { id: "equity", label: t("equity"), value: figures.equity(equityFigure(details)) },
        {
            id: "closes",
            label: t("closes"),
            value: figures.closes(closesFigure(details, deadline), today, true),
        },
        { id: "where", label: t("where"), value: shortPlace(details) },
    ];
}

/** The four facts as a labelled strip; "Not published" says what the pages leave out. */
export function KeyFacts({
    facts,
    action,
    className,
}: {
    facts: KeyFact[];
    /** Placed beside the closing date: adding it to a calendar. */
    action?: ReactNode;
    className?: string;
}) {
    const t = useTranslations("accelerators.facts");
    return (
        <dl
            className={cn(
                "border-line bg-panel [&>div]:border-line grid grid-cols-4 divide-x rounded-xl border [@container(max-width:719px)]:grid-cols-2 [@container(max-width:719px)]:divide-x-0",
                className
            )}
        >
            {facts.map((fact, index) => (
                <div
                    key={fact.id}
                    className={cn(
                        "min-w-0 space-y-0.5 px-4 py-3",
                        index > 1 && "[@container(max-width:719px)]:border-t",
                        index % 2 === 1 && "[@container(max-width:719px)]:border-l"
                    )}
                >
                    <dt className="text-ink-3 flex items-center justify-between gap-2 text-xs">
                        {fact.label}
                        {fact.id === "closes" && action}
                    </dt>
                    <dd
                        className={cn(
                            "line-clamp-2 text-sm",
                            fact.value ? "text-ink font-medium" : "text-ink-3"
                        )}
                        title={fact.value ?? undefined}
                    >
                        {fact.value ?? t("notPublished")}
                    </dd>
                </div>
            ))}
        </dl>
    );
}
