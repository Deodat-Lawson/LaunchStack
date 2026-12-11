/**
 * The metric line chart's geometry, after the canvas's `[[chart:…]]` drawing:
 * gridlines on a "nice" step, the weeks along the bottom, a value over each
 * week's dot, a second source's number as a hollow point under a dashed gap,
 * and each weekly brief as a dashed vertical labelled "brief". Numbers in,
 * coordinates out, so the maths is tested without a browser.
 *
 * One SVG unit is one CSS pixel (the chart is drawn at its measured width),
 * so text stays 12 px on a phone instead of shrinking with a fixed viewBox.
 */

export const CHART_HEIGHT = 190;
const PAD_LEFT = 46;
const PAD_RIGHT = 20;
const PAD_TOP = 14;
/** Room above the plot for the brief labels. */
const PAD_TOP_MARKS = 44;
const PAD_BOTTOM = 26;
/** The first and last week sit this far in from the plot's edges. */
const INSET = 18;
/** The width a week needs so its labels never touch the next week's. */
const WEEK_MIN_PX = 64;
/** A brief mark's line starts here, under its label. */
export const MARK_TOP = 20;
export const MARK_LABEL_BASELINE = 14;

/** A step of 1, 2, 2.5 or 5 × 10ⁿ giving at most `maxIntervals` gridlines' worth of `span`. */
export function niceStep(span: number, maxIntervals = 4): number {
    const raw = span > 0 ? span / maxIntervals : 1;
    const e = Math.floor(Math.log10(raw));
    for (const m of [1, 2, 2.5, 5, 10, 20]) {
        const step = Number((m * 10 ** e).toPrecision(12));
        if (span / step <= maxIntervals) return step;
    }
    return Number((20 * 10 ** e).toPrecision(12));
}

/** How many weeks a chart `width` pixels wide can show, from 2 up to `max`. */
export function weeksThatFit(width: number, max: number): number {
    const inner = width - PAD_LEFT - PAD_RIGHT - 2 * INSET;
    return Math.max(2, Math.min(max, Math.floor(inner / WEEK_MIN_PX) + 1));
}

/** A rough width of `text` at 12 px, generous so labels never end up touching. */
export function textWidth(text: string): number {
    let width = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0) ?? 0;
        if (code >= 0x2e80) width += 12;
        else if (ch === " ") width += 3.5;
        else if (/[.,:;'’!|il]/.test(ch)) width += 3.5;
        else width += 7;
    }
    return width + 2;
}

export interface ChartInput {
    width: number;
    height?: number;
    /** One value per week, oldest first; null where the week has no number. */
    values: readonly (number | null)[];
    /** A second source's number, by week index. */
    alts?: readonly { index: number; value: number }[];
    /** Weekly briefs, at fractional week positions (0 = the first week's Monday). */
    marks?: readonly { position: number; label: string }[];
    /** The week labels, one per value. */
    xLabels: readonly string[];
    /** Whole numbers only: no gridlines between them. */
    integer?: boolean;
}

export interface ChartGeometry {
    width: number;
    height: number;
    /** Where the y-axis labels end (they are right-aligned to it, minus a gap). */
    axisX: number;
    /** The plot's top and bottom: the highest and lowest gridline. */
    top: number;
    bottom: number;
    ticks: { value: number; y: number; base: boolean }[];
    /** The line, broken where a week has no number. */
    runs: { x: number; y: number }[][];
    points: { index: number; x: number; y: number; value: number; last: boolean }[];
    /** Hollow points, with the dashed gap from the week's own dot (null when they touch). */
    alts: { index: number; x: number; y: number; value: number; gap: [number, number] | null }[];
    /** `labelX` is where the label's text starts; null when it would overlap another. */
    marks: { x: number; label: string; labelX: number | null }[];
    xLabels: { x: number; label: string }[];
}

const tidy = (n: number) => Number(n.toPrecision(12));

export function chartGeometry(input: ChartInput): ChartGeometry {
    const width = input.width;
    const height = input.height ?? CHART_HEIGHT;
    const n = input.values.length;
    const alts = input.alts ?? [];
    const marks = [...(input.marks ?? [])].sort((a, b) => a.position - b.position);
    const top = marks.length > 0 ? PAD_TOP_MARKS : PAD_TOP;
    const bottom = height - PAD_BOTTOM;

    // Across: a brief after the last week may sit in the right margin; one
    // further out than that squeezes the weeks so it still lands inside.
    const x0 = PAD_LEFT + INSET;
    const x1 = width - PAD_RIGHT - INSET;
    let unit = (x1 - x0) / Math.max(1, n - 1);
    const furthest = marks.length > 0 ? marks[marks.length - 1]!.position : 0;
    const limit = width - 8;
    if (furthest > 0 && x0 + unit * furthest > limit) unit = (limit - x0) / furthest;
    const centred = n === 1 && marks.length === 0;
    const X = (i: number) => (centred ? (x0 + x1) / 2 : x0 + unit * i);

    // Up: gridlines on a nice step that covers every value, the second sources included.
    const pool = [
        ...input.values.filter((v): v is number => v !== null),
        ...alts.map(a => a.value),
    ];
    const lo = pool.length > 0 ? Math.min(...pool) : 0;
    const hi = pool.length > 0 ? Math.max(...pool) : 1;
    let step = niceStep(hi - lo || Math.max(1, Math.abs(hi) * 0.2));
    if (input.integer && step < 1) step = 1;
    const ymin = tidy(Math.floor(lo / step) * step);
    let ymax = tidy(Math.ceil(hi / step) * step);
    if (ymax === ymin) ymax = tidy(ymin + step);
    const Y = (v: number) => top + (bottom - top) * (1 - (v - ymin) / (ymax - ymin));
    const count = Math.round((ymax - ymin) / step);
    const ticks = Array.from({ length: count + 1 }, (_, i) => {
        const value = tidy(ymin + i * step);
        return { value, y: Y(value), base: i === 0 };
    });

    const lastIndex = input.values.reduce<number>((last, v, i) => (v === null ? last : i), -1);
    const points: ChartGeometry["points"] = [];
    const runs: ChartGeometry["runs"] = [];
    let run: { x: number; y: number }[] = [];
    input.values.forEach((value, index) => {
        if (value === null) {
            if (run.length > 0) runs.push(run);
            run = [];
            return;
        }
        const point = { x: X(index), y: Y(value) };
        run.push(point);
        points.push({ index, ...point, value, last: index === lastIndex });
    });
    if (run.length > 0) runs.push(run);

    const altPoints = alts
        .filter(a => a.index >= 0 && a.index < n)
        .map(a => {
            const x = X(a.index);
            const y = Y(a.value);
            const own = input.values[a.index];
            const from = own === null || own === undefined ? null : Y(own);
            const gap: [number, number] | null =
                from === null || Math.abs(y - from) < 9
                    ? null
                    : y > from
                      ? [from + 4, y - 4]
                      : [from - 4, y + 4];
            return { index: a.index, x, y, value: a.value, gap };
        });

    // A brief's label goes beside its line (left of it near the right edge),
    // centred over it when that is the only place it fits, and is left off
    // rather than drawn over the label before it.
    let previousEnd = -Infinity;
    const placedMarks = marks.map(m => {
        const x = X(m.position);
        const w = textWidth(m.label);
        const after = x + 5;
        const before = x - 5 - w;
        const centre = x - w / 2;
        const order = x > width * 0.78 ? [before, after, centre] : [after, before, centre];
        const start = order.find(s => s >= 0 && s + w <= width && s >= previousEnd + 6);
        if (start !== undefined) previousEnd = start + w;
        return { x, label: m.label, labelX: start ?? null };
    });

    return {
        width,
        height,
        axisX: PAD_LEFT,
        top,
        bottom,
        ticks,
        runs,
        points,
        alts: altPoints,
        marks: placedMarks,
        xLabels: input.xLabels.slice(0, n).map((label, i) => ({ x: X(i), label })),
    };
}
