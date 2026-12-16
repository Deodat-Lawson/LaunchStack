import { hasRollingIntake, publishedValue, type ProgramDetails } from "./details";

/**
 * The deciding facts of a Program as values a row, a header or a comparison can
 * print: the cash on offer, the equity taken, and when applications close.
 * Unknown stays unknown; nothing here estimates a figure the pages did not give.
 */

/** One amount the Program's pages publish ("USD 125000", "up to GBP 62500"). */
export interface CashAmount {
    amount: number;
    currency: string;
    upTo: boolean;
}

/**
 * The cash a Program's pages publish, as one figure only when they give one amount.
 * Pages that give several are listing different things (two SAFEs that add up, a
 * follow-on, perks, a fee), so a range or a total would misstate the deal: those are
 * `several`, and the deal's own summary says how they fit. `unclear` when the amounts
 * cannot be read as money: below this floor most lost their unit when collected
 * ("50.000 EUR" read as 50, "INR 10" meaning ten lakh).
 */
export type CashFigure =
    | { kind: "amount"; currency: string; amount: number; upTo: boolean }
    | { kind: "several"; count: number }
    | { kind: "unclear" };

export const MIN_READABLE_CASH = 1_000;
const MONEY = /(up to\s+)?\b([A-Z]{3})\s+(\d+(?:\.\d+)?)\b/i;

export function cashAmounts(details: ProgramDetails | undefined): CashAmount[] {
    return (publishedValue(details?.deal.cash) ?? []).flatMap(value => {
        const match = MONEY.exec(value);
        if (!match) return [];
        return [
            {
                amount: Number(match[3]),
                currency: match[2]!.toUpperCase(),
                upTo: Boolean(match[1]),
            },
        ];
    });
}

export function cashFigure(details: ProgramDetails | undefined): CashFigure | null {
    const published = publishedValue(details?.deal.cash) ?? [];
    if (published.length === 0) return null;
    const readable = cashAmounts(details).filter(item => item.amount >= MIN_READABLE_CASH);
    if (readable.length === 0) return { kind: "unclear" };
    // The same amount is often published on more than one page.
    const distinct = new Set(readable.map(item => `${item.currency} ${item.amount}`));
    if (distinct.size > 1) return { kind: "several", count: distinct.size };
    const first = readable[0]!;
    return {
        kind: "amount",
        currency: first.currency,
        amount: first.amount,
        upTo: readable.every(item => item.upTo),
    };
}

/** Fixed equity as published, read as percentages; `raw` keeps wording that is not one. */
export type EquityFigure =
    | { kind: "percent"; min: number; max: number }
    | { kind: "raw"; text: string };

export function equityFigure(details: ProgramDetails | undefined): EquityFigure | null {
    const published = publishedValue(details?.deal.equity) ?? [];
    if (published.length === 0) return null;
    const rates = published
        .map(value => /^(\d+(?:\.\d+)?)\s*%$/.exec(value.trim())?.[1])
        .filter((value): value is string => value !== undefined)
        .map(Number);
    if (rates.length === 0) return { kind: "raw", text: published[0]! };
    return { kind: "percent", min: Math.min(...rates), max: Math.max(...rates) };
}

/** When applications close: a dated deadline from today on, rolling intake, or unknown. */
export type ClosesFigure = { kind: "date"; date: string } | { kind: "rolling" };

export function closesFigure(
    details: ProgramDetails | undefined,
    deadline: string | null
): ClosesFigure | null {
    if (deadline) return { kind: "date", date: deadline };
    if (hasRollingIntake(details)) return { kind: "rolling" };
    return null;
}

/** The Program's location as a short place ("Cambridge" from "Cambridge, MA (MIT campus)"). */
export function shortPlace(details: ProgramDetails | undefined): string | null {
    const place = publishedValue(details?.identity.location)?.split(/[;(]/)[0]?.trim();
    return place && place.length > 0 ? place : null;
}
