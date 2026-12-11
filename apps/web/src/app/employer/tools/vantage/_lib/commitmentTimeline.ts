/**
 * The Commitments timeline as plain data: which weekly briefs are drawn,
 * which promises sit under "Open" and "Settled", the days the window covers,
 * and where every dot, bar and label goes. No React, so the derivations and
 * the layout maths are pinned by unit tests (__tests__/vantage/commitment-timeline.test.ts)
 * rather than by eye.
 *
 * Positions are percentages of the track's width; label placement takes the
 * track and label widths in pixels, measured by the screen.
 */
import type { CommitmentDto } from "../api";
import { addDaysIso, daysUntil, todayIso } from "./format";

/** The window around today when nothing open lies outside it: 17 days back, 11 ahead. */
export const DAYS_BACK = 17;
export const DAYS_AHEAD = 11;
/** A dot the window is widened for keeps this many days from the edge, so it and its label show. */
export const EDGE_DAYS = 2;

const byDay = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** Open and late are commitments not yet settled; the rest say how they ended. */
export type TimelineKind = "open" | "late" | "done" | "missed" | "dropped";

export interface TimelineItem {
    key: string;
    kind: TimelineKind;
    /** The day the dot sits on: the due date, or the day it was settled. */
    on: string;
    /** Whole days from today to `on`; negative when past. */
    days: number;
    /** The span the bar covers: from the day it was made to where it ended (today, when late). */
    bar: { from: string; to: string } | null;
    commitment: CommitmentDto;
}

/** The day a promise was made: the day it was added, or its due date when that is unknown. */
export function madeOn(c: CommitmentDto): string {
    const at = new Date(c.createdAt);
    return Number.isNaN(at.getTime()) ? c.dueOn : todayIso(at);
}

/**
 * The day a settled promise ended. Done and dropped: the day it was marked
 * so. Missed: its due date, or the day it was called missed if that came
 * first. A row without a settle time falls back to the due date.
 */
export function settledOn(c: CommitmentDto): string {
    const at = c.resolvedAt ? new Date(c.resolvedAt) : null;
    const marked = at && !Number.isNaN(at.getTime()) ? todayIso(at) : null;
    if (c.status === "missed") return marked && marked < c.dueOn ? marked : c.dueOn;
    return marked ?? c.dueOn;
}

export function commitmentItem(c: CommitmentDto, today: string): TimelineItem {
    const made = madeOn(c);
    if (c.status === "open") {
        const late = c.dueOn < today;
        const from = made < c.dueOn ? made : c.dueOn;
        // Late: the bar runs on to today, so the overrun shows past the dot.
        const to = late ? today : c.dueOn;
        return {
            key: c.id,
            kind: late ? "late" : "open",
            on: c.dueOn,
            days: daysUntil(c.dueOn, today),
            bar: from < to ? { from, to } : null,
            commitment: c,
        };
    }
    const on = settledOn(c);
    return {
        key: c.id,
        kind: c.status,
        on,
        days: daysUntil(on, today),
        bar: made < on ? { from: made, to: on } : null,
        commitment: c,
    };
}

/** Open: soonest first. */
function openOrder(a: TimelineItem, b: TimelineItem): number {
    return byDay(a.on, b.on) || a.commitment.title.localeCompare(b.commitment.title);
}

/** Settled: the most recent first. */
function settledOrder(a: TimelineItem, b: TimelineItem): number {
    return byDay(b.on, a.on) || a.commitment.title.localeCompare(b.commitment.title);
}

// ---------------------------------------------------------------------------
// The window and positions
// ---------------------------------------------------------------------------

export interface TimelineWindow {
    start: string;
    end: string;
    /** Days from start to end. */
    days: number;
}

/**
 * About four weeks around today, widened so every day in `keep` sits at
 * least `EDGE_DAYS` inside it.
 */
export function timelineWindow(today: string, keep: readonly string[] = []): TimelineWindow {
    let start = addDaysIso(today, -DAYS_BACK);
    let end = addDaysIso(today, DAYS_AHEAD);
    for (const day of keep) {
        if (day < addDaysIso(start, EDGE_DAYS)) start = addDaysIso(day, -EDGE_DAYS);
        if (day > addDaysIso(end, -EDGE_DAYS)) end = addDaysIso(day, EDGE_DAYS);
    }
    return { start, end, days: daysUntil(end, start) };
}

/** Where a day falls across the track, in percent (outside 0–100 when outside the window). */
export function xOf(window: TimelineWindow, day: string): number {
    return (daysUntil(day, window.start) / window.days) * 100;
}

/** A span across the track in percent, cut to the window; null when nothing of it shows. */
export function spanOf(
    window: TimelineWindow,
    from: string,
    to: string
): { left: number; width: number } | null {
    const left = Math.max(0, xOf(window, from));
    const right = Math.min(100, xOf(window, to));
    return right > left ? { left, width: right - left } : null;
}

// ---------------------------------------------------------------------------
// The whole timeline
// ---------------------------------------------------------------------------

export interface PlacedItem extends TimelineItem {
    /** The dot, in percent across the track. */
    x: number;
    /** The bar, in percent across the track. */
    span: { left: number; width: number } | null;
}

/** A weekly brief, drawn as a dashed line on the Monday of its week. */
export interface TimelineBrief {
    week: string;
    x: number;
    /** Its Monday is today: the line and today's are one. */
    today: boolean;
}

export interface Timeline {
    window: TimelineWindow;
    todayX: number;
    briefs: TimelineBrief[];
    open: PlacedItem[];
    settled: PlacedItem[];
    /** Settled before the window starts: left out unless asked for. */
    earlier: number;
    /** Commitments open, and how many of them are late. */
    counts: { open: number; late: number };
    /** Nothing promised at all. */
    empty: boolean;
}

export interface TimelineInput {
    commitments: readonly CommitmentDto[];
    /** The weeks (their Mondays) that have a weekly brief. */
    briefWeeks: readonly string[];
    today: string;
    /** Show what settled before the window too; the window widens to hold it. */
    showEarlier?: boolean;
}

export function buildTimeline(input: TimelineInput): Timeline {
    const { today } = input;
    const items = input.commitments.map(c => commitmentItem(c, today));
    const isOpen = (i: TimelineItem) => i.kind === "open" || i.kind === "late";
    const open = items.filter(isOpen).sort(openOrder);
    const settledAll = items.filter(i => !isOpen(i)).sort(settledOrder);

    const recent = timelineWindow(
        today,
        open.map(i => i.on)
    );
    const earlier = settledAll.filter(i => i.on < recent.start).length;
    const showEarlier = Boolean(input.showEarlier) && earlier > 0;
    const window = showEarlier
        ? timelineWindow(
              today,
              [...open, ...settledAll].map(i => i.on)
          )
        : recent;
    const settled = showEarlier ? settledAll : settledAll.filter(i => i.on >= window.start);

    const place = (i: TimelineItem): PlacedItem => ({
        ...i,
        x: xOf(window, i.on),
        span: i.bar ? spanOf(window, i.bar.from, i.bar.to) : null,
    });
    const briefs = [...new Set(input.briefWeeks)]
        .sort(byDay)
        .filter(week => week >= window.start && week <= window.end)
        .map(week => ({ week, x: xOf(window, week), today: week === today }));
    return {
        window,
        todayX: xOf(window, today),
        briefs,
        open: open.map(place),
        settled: settled.map(place),
        earlier,
        counts: {
            open: open.length,
            late: open.filter(i => i.kind === "late").length,
        },
        empty: items.length === 0,
    };
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/**
 * Where a label sits against its line: centred on it, starting just after
 * it, ending just before it, or left out when there is no room at all.
 */
export type LabelPlace = "center" | "after" | "before" | "hidden";

export interface LabelBox {
    /** The line's position, in pixels from the track's left edge. */
    x: number;
    /** The label's width in pixels. */
    width: number;
    /** What leaving it out costs; the more it matters, the higher. */
    weight: number;
}

/** Pixels between a line and a label set beside it. */
export const LABEL_GAP = 6;
/** Pixels kept clear between two labels. */
export const LABEL_SPACING = 12;
/** Pixels kept clear of the track's edges. */
export const LABEL_PAD = 4;

const PLACES = ["center", "after", "before"] as const;
const SHIFT_COST = 1;

function labelSpan(l: LabelBox, place: (typeof PLACES)[number]): [number, number] {
    if (place === "center") return [l.x - l.width / 2, l.x + l.width / 2];
    if (place === "after") return [l.x + LABEL_GAP, l.x + LABEL_GAP + l.width];
    return [l.x - LABEL_GAP - l.width, l.x - LABEL_GAP];
}

/**
 * Places the header's labels so none overlaps another or runs off the track:
 * centred where there is room, flipped to one side of the line where there is
 * not (near an edge, or beside a close neighbour), and left out only when no
 * arrangement fits — the lightest first. Labels keep their left-to-right
 * order; on the same line the earlier one in `labels` goes first. A small
 * dynamic programme over the labels in order: the cheapest arrangement wins,
 * where a flip costs 1 and leaving a label out costs its weight.
 */
export function placeLabels(labels: readonly LabelBox[], trackWidth: number): LabelPlace[] {
    if (!(trackWidth > 0)) return labels.map(() => "center");
    const order = labels.map((_, i) => i).sort((a, b) => labels[a]!.x - labels[b]!.x || a - b);
    const n = order.length;
    // hiddenBefore[k]: the weight of leaving out order[0..k-1].
    const hiddenBefore = [0];
    for (const i of order)
        hiddenBefore.push(hiddenBefore[hiddenBefore.length - 1]! + labels[i]!.weight);
    const hidden = (from: number, to: number) => hiddenBefore[to]! - hiddenBefore[from]!;

    type Cell = { cost: number; prev: [number, number] | null };
    const best: (Cell | null)[][] = order.map(() => PLACES.map(() => null));
    for (let k = 0; k < n; k++) {
        const label = labels[order[k]!]!;
        PLACES.forEach((place, p) => {
            const [left, right] = labelSpan(label, place);
            if (left < LABEL_PAD || right > trackWidth - LABEL_PAD) return;
            const own = place === "center" ? 0 : SHIFT_COST;
            let cell: Cell = { cost: hidden(0, k) + own, prev: null };
            for (let j = 0; j < k; j++) {
                PLACES.forEach((q, qi) => {
                    const before = best[j]![qi];
                    if (!before) return;
                    const [, end] = labelSpan(labels[order[j]!]!, q);
                    if (end + LABEL_SPACING > left) return;
                    const cost = before.cost + hidden(j + 1, k) + own;
                    if (cost < cell.cost) cell = { cost, prev: [j, qi] };
                });
            }
            best[k]![p] = cell;
        });
    }

    let end: { cost: number; at: [number, number] | null } = { cost: hidden(0, n), at: null };
    for (let k = 0; k < n; k++)
        best[k]!.forEach((cell, p) => {
            if (!cell) return;
            const cost = cell.cost + hidden(k + 1, n);
            if (cost < end.cost) end = { cost, at: [k, p] };
        });

    const result: LabelPlace[] = labels.map(() => "hidden");
    let at = end.at;
    while (at) {
        const [k, p] = at;
        result[order[k]!] = PLACES[p]!;
        at = best[k]![p]!.prev;
    }
    return result;
}

/** Pixels between a dot (or a bar's end) and the label beside it. */
export const ROW_LABEL_GAP = 14;

/**
 * Which side of a row's marks its label goes: the side it prefers (after for
 * what is still open, before for what has settled), unless the label would
 * run off the track there; then the other side; when neither fits, the side
 * with more room. `left` and `right` are the marks' extent in pixels.
 */
export function rowLabelSide(args: {
    prefer: "after" | "before";
    left: number;
    right: number;
    width: number;
    trackWidth: number;
}): "after" | "before" {
    const { prefer, left, right, width, trackWidth } = args;
    if (!(trackWidth > 0) || !(width > 0)) return prefer;
    const fits = {
        after: right + ROW_LABEL_GAP + width <= trackWidth - LABEL_PAD,
        before: left - ROW_LABEL_GAP - width >= LABEL_PAD,
    };
    if (fits[prefer]) return prefer;
    const other = prefer === "after" ? "before" : "after";
    if (fits[other]) return other;
    return trackWidth - right >= left ? "after" : "before";
}
