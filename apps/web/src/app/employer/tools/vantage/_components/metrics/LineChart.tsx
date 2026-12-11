"use client";

import {
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
    type RefObject,
} from "react";

import { cn } from "~/lib/utils";

import { MARK_LABEL_BASELINE, MARK_TOP, chartGeometry, weeksThatFit } from "./chartGeometry";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The element's width in CSS pixels, kept current; `fallback` until it is measured. */
function useWidth(ref: RefObject<HTMLElement | null>, fallback: number): number {
    const [width, setWidth] = useState(fallback);
    useIsomorphicLayoutEffect(() => {
        const element = ref.current;
        if (!element) return;
        const measure = () => {
            const next = Math.round(element.getBoundingClientRect().width);
            if (next > 0) setWidth(next);
        };
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref]);
    return width;
}

/**
 * A metric's numbers by week as a line, with each weekly brief marked on it.
 * Takes the whole shared axis and shows as many of its latest weeks as fit
 * the width it is given; drawn at that width, so the text stays 12 px. When
 * none of the weeks that fit has a number, it shows `empty` instead of an
 * empty plot (when given), and goes back to the line if it widens.
 */
export function LineChart({
    weekLabels,
    values,
    alts = [],
    marks = [],
    format,
    axisFormat = format,
    integer = false,
    maxWeeks,
    label,
    empty,
    className,
}: {
    /** One label per axis week ("Nov 9"), oldest first. */
    weekLabels: readonly string[];
    values: readonly (number | null)[];
    alts?: readonly { index: number; value: number }[];
    /** Weekly briefs, in weeks from the first axis week's Monday. */
    marks?: readonly { position: number; label: string }[];
    /** A value over a dot. */
    format: (value: number) => string;
    /** A gridline's value; compact. */
    axisFormat?: (value: number) => string;
    integer?: boolean;
    maxWeeks: number;
    /** What a screen reader hears: "Signups by week". */
    label: string;
    /** Shown in the chart's place when none of the weeks drawn has a number; it fills the height left. */
    empty?: ReactNode;
    className?: string;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const width = useWidth(ref, 600);
    const g = useMemo(() => {
        const shown = Math.min(values.length, weeksThatFit(width, maxWeeks));
        const from = values.length - shown;
        return chartGeometry({
            width,
            values: values.slice(from),
            xLabels: weekLabels.slice(from),
            alts: alts.filter(a => a.index >= from).map(a => ({ ...a, index: a.index - from })),
            marks: marks
                .map(m => ({ ...m, position: m.position - from }))
                .filter(m => m.position >= 0),
            integer,
        });
    }, [width, values, weekLabels, alts, marks, integer, maxWeeks]);
    // Compact labels can round two gridlines to the same words ("$1.1万" twice
    // in Chinese); then every gridline gets its full value instead.
    const tickLabels = useMemo(() => {
        const compact = g.ticks.map(tick => axisFormat(tick.value));
        return new Set(compact).size === compact.length
            ? compact
            : g.ticks.map(tick => format(tick.value));
    }, [g.ticks, axisFormat, format]);

    // Decided on the weeks drawn, not the whole axis: numbers only in weeks cut
    // off for width would otherwise leave a 0–1 axis with no dots. The same
    // element keeps the ref, so it is still measured and the line comes back
    // when the card widens.
    if (empty !== undefined && g.points.length === 0 && g.alts.length === 0) {
        return (
            <div ref={ref} className={cn("flex w-full min-w-0 flex-1 flex-col", className)}>
                {empty}
            </div>
        );
    }

    return (
        <div ref={ref} className={cn("w-full min-w-0", className)}>
            <svg
                viewBox={`0 0 ${g.width} ${g.height}`}
                role="img"
                aria-label={label}
                className="block h-auto w-full overflow-visible text-[12px] tabular-nums"
            >
                {g.ticks.map((tick, i) => (
                    <g key={tick.value}>
                        <line
                            x1={g.axisX}
                            x2={g.width - 4}
                            y1={tick.y}
                            y2={tick.y}
                            strokeWidth={1}
                            className={tick.base ? "stroke-line" : "stroke-line-2"}
                        />
                        <text
                            x={g.axisX - 8}
                            y={tick.y + 4}
                            textAnchor="end"
                            className="fill-ink-3"
                        >
                            {tickLabels[i]}
                        </text>
                    </g>
                ))}
                {g.marks.map(mark => (
                    <g key={`mark:${mark.x}`}>
                        <line
                            x1={mark.x}
                            x2={mark.x}
                            y1={MARK_TOP}
                            y2={g.bottom}
                            strokeWidth={1}
                            strokeDasharray="2 3"
                            className="stroke-ink-4"
                        />
                        {mark.labelX !== null ? (
                            <text
                                x={mark.labelX}
                                y={MARK_LABEL_BASELINE}
                                className="fill-ink-2 font-medium"
                            >
                                {mark.label}
                            </text>
                        ) : null}
                    </g>
                ))}
                {g.runs.map(run => (
                    <polyline
                        key={`${run[0]!.x}`}
                        points={run.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                        fill="none"
                        strokeWidth={2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        className="stroke-brand"
                    />
                ))}
                {g.alts.map(alt => (
                    <g key={`alt:${alt.index}`}>
                        {alt.gap ? (
                            <line
                                x1={alt.x}
                                x2={alt.x}
                                y1={alt.gap[0]}
                                y2={alt.gap[1]}
                                strokeWidth={1.5}
                                strokeDasharray="3 3"
                                className="stroke-warn"
                            />
                        ) : null}
                        <circle
                            cx={alt.x}
                            cy={alt.y}
                            r={4}
                            strokeWidth={2}
                            className="fill-panel stroke-warn"
                        />
                    </g>
                ))}
                {g.points.map(point => (
                    <circle
                        key={`pt:${point.index}`}
                        cx={point.x}
                        cy={point.y}
                        r={point.last ? 4 : 3}
                        strokeWidth={point.last ? 2 : 0}
                        className={cn("fill-brand", point.last && "stroke-panel")}
                    />
                ))}
                {g.points.map(point => (
                    <text
                        key={`v:${point.index}`}
                        x={point.x}
                        y={point.y - 10}
                        textAnchor="middle"
                        className={point.last ? "fill-ink font-semibold" : "fill-ink-2"}
                    >
                        {format(point.value)}
                    </text>
                ))}
                {g.alts.map(alt => (
                    <text
                        key={`av:${alt.index}`}
                        x={alt.x - 10}
                        y={alt.y + 4}
                        textAnchor="end"
                        className="fill-warn-ink font-semibold"
                    >
                        {format(alt.value)}
                    </text>
                ))}
                {g.xLabels.map(week => (
                    <text
                        key={`x:${week.x}`}
                        x={week.x}
                        y={g.height - 6}
                        textAnchor="middle"
                        className="fill-ink-3"
                    >
                        {week.label}
                    </text>
                ))}
            </svg>
        </div>
    );
}
