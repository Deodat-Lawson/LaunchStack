"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Play, Square } from "lucide-react";

import { Button } from "~/components/ui/button";
import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import type { Timeline } from "~/samples/runtime";
import type { AppId } from "~/site/content/model";

import { SampleHost, type SampleHostHandle, type SampleLabels } from "./SampleHost";

/** One step of an app's journey, in the page's language. */
export interface JourneyStep {
    title: string;
    /** The app's own label for where this happens ("In the app"), if the page shows it. */
    ui?: string;
    /** What goes before the `ui` chip when it is not in the app (a terminal command, the assistant's own menu). */
    uiWhere?: string;
    text?: string;
    /** The step is in a beta part of the app. */
    beta?: boolean;
}

/** The journey's own words (common.journey; see journeyLabels in ./labels). */
export interface JourneyLabels {
    play: string;
    stop: string;
    previous: string;
    next: string;
    /** "Step 2 of 5 · Name the fields", one per step. */
    positions: string[];
    inTheApp: string;
    beta: string;
    sample: SampleLabels;
}

export interface JourneyControllerProps {
    /** The app whose sample the steps drive. null: the steps alone, with no sample beside them. */
    sample: AppId | null;
    locale: Locale;
    steps: JourneyStep[];
    labels: JourneyLabels;
    /** The sample's height in px (its window's minimum and the slot it keeps while loading). */
    height?: number;
}

/** Wide enough for the sample to sit beside the steps, and tall enough to hold it while it sticks. */
const WIDE = "(min-width: 1200px) and (min-height: 600px)";
/** How long "Play the journey" stays on each step. */
const STEP_MS = 3400;

function reducedMotion(): boolean {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * An app's journey beside its working sample (prototype A's app page).
 *
 * On a screen at least 1200 × 600 the steps scroll in a column beside the
 * sample, which stays put, and the step in the middle of the window drives
 * it. "Play the journey" walks every step on a timer and stops at the end;
 * previous and next move one step. Below that size the sample sits above the
 * steps and a step is chosen by tapping it, which brings the sample into view.
 * Nothing runs at rest: the observer only reports when a step crosses the
 * middle of the window, and the play timer ends with the journey.
 */
export function JourneyController({
    sample,
    locale,
    steps,
    labels,
    height = 500,
}: JourneyControllerProps) {
    const [active, setActive] = useState(0);
    const [playing, setPlaying] = useState(false);
    const activeRef = useRef(0);
    const play = useRef<Timeline | null>(null);
    const wide = useRef(false);
    const host = useRef<SampleHostHandle>(null);
    const root = useRef<HTMLDivElement>(null);
    const stage = useRef<HTMLDivElement>(null);
    const items = useRef<(HTMLLIElement | null)[]>([]);
    const last = steps.length - 1;

    const set = useCallback(
        (next: number, o?: { force?: boolean; instant?: boolean }) => {
            const i = Math.max(0, Math.min(last, next));
            if (i === activeRef.current && !o?.force) return;
            activeRef.current = i;
            setActive(i);
            host.current?.setStep(i, { instant: !!o?.instant });
        },
        [last]
    );

    const stopPlay = useCallback(() => {
        play.current?.cancel();
        play.current = null;
        setPlaying(false);
    }, []);

    useEffect(() => stopPlay, [stopPlay]);

    // When the sample sits beside the steps, the step in the middle of the
    // window drives it. The window can change size, so this follows the layout.
    const [isWide, setIsWide] = useState(false);
    useEffect(() => {
        const query = window.matchMedia(WIDE);
        const update = () => {
            wide.current = query.matches;
            setIsWide(query.matches);
        };
        update();
        query.addEventListener("change", update);
        return () => query.removeEventListener("change", update);
    }, []);

    useEffect(() => {
        if (!isWide || !sample) return;
        const inBand = new Set<number>(); // steps crossing the middle of the window right now
        const nearest = (pool: number[]) => {
            if (pool.length === 1) return pool[0]!;
            const mid = window.innerHeight / 2;
            let best = pool[0]!;
            let gap = Infinity;
            for (const k of pool) {
                const r = items.current[k]?.getBoundingClientRect();
                if (!r) continue;
                const d = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0;
                if (d < gap) {
                    gap = d;
                    best = k;
                }
            }
            return best;
        };
        // One report can name several steps at once (a jump, a resize). A step
        // that has just come into the middle takes over, the nearest if there
        // are several; when the step on show has left while another is still
        // there, that one takes over.
        const observer = new IntersectionObserver(
            entries => {
                const came: number[] = [];
                const left: number[] = [];
                for (const entry of entries) {
                    const k = Number((entry.target as HTMLElement).dataset.step);
                    if (entry.isIntersecting) {
                        inBand.add(k);
                        came.push(k);
                    } else {
                        inBand.delete(k);
                        left.push(k);
                    }
                }
                let pool = came.filter(k => inBand.has(k));
                if (!pool.length && left.includes(activeRef.current)) pool = [...inBand];
                if (pool.length && !play.current) set(nearest(pool));
            },
            { rootMargin: "-45% 0px -45% 0px" }
        );
        for (const item of items.current) if (item) observer.observe(item);
        return () => observer.disconnect();
    }, [isWide, sample, set]);

    function choose(i: number) {
        stopPlay();
        set(i);
        if (!wide.current)
            stage.current?.scrollIntoView({
                behavior: reducedMotion() ? "auto" : "smooth",
                block: "center",
            });
    }

    async function togglePlay() {
        if (play.current) return stopPlay();
        const { hostTimeline } = await import("./load");
        if (play.current) return;
        const timeline = hostTimeline();
        play.current = timeline;
        setPlaying(true);
        const behavior: ScrollBehavior = reducedMotion() ? "auto" : "smooth";
        steps.forEach((_, i) => {
            timeline.at(i * STEP_MS, () => {
                set(i, { force: true });
                if (!wide.current) return;
                // The first step sits at the top of the column, so centring it
                // would leave the sample half below the fold: bring the column
                // to where the sample sticks instead.
                if (i === 0 && root.current && stage.current) {
                    const stick = parseFloat(getComputedStyle(stage.current).top) || 0;
                    window.scrollBy({
                        top: root.current.getBoundingClientRect().top - stick + 2,
                        behavior,
                    });
                } else items.current[i]?.scrollIntoView({ behavior, block: "center" });
            });
        });
        timeline.at(steps.length * STEP_MS, stopPlay);
    }

    return (
        <div className="a-journey" ref={root}>
            <div className="a-journey__steps">
                <ol className="a-steps">
                    {steps.map((step, i) => (
                        <li
                            key={i}
                            ref={node => {
                                items.current[i] = node;
                            }}
                            data-step={i}
                            className={cn(
                                "a-step",
                                i === active && "is-on",
                                i < active && "is-done"
                            )}
                        >
                            <button
                                type="button"
                                className="a-step__btn"
                                aria-current={i === active ? "step" : undefined}
                                onClick={() => choose(i)}
                            >
                                <span className="a-step__n">{String(i + 1).padStart(2, "0")}</span>
                                <span className="a-step__main">
                                    <b>
                                        {step.title}
                                        {step.beta ? (
                                            <span className="ls-beta">{labels.beta}</span>
                                        ) : null}
                                    </b>
                                    {step.ui ? (
                                        <span className="a-step__ui">
                                            <span>{step.uiWhere ?? labels.inTheApp}</span>
                                            <code>{step.ui}</code>
                                        </span>
                                    ) : null}
                                    {step.text ? (
                                        <span className="a-step__text">{step.text}</span>
                                    ) : null}
                                </span>
                            </button>
                        </li>
                    ))}
                </ol>
            </div>
            {sample ? (
                <div className="a-stage" ref={stage}>
                    <SampleHost
                        ref={host}
                        id={sample}
                        locale={locale}
                        labels={labels.sample}
                        height={height}
                        fit
                        className="a-stage__demo"
                    />
                    <div className="a-stage__bar">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="a-stage__play"
                            aria-pressed={playing}
                            onClick={() => void togglePlay()}
                        >
                            {playing ? (
                                <Square aria-hidden="true" className="size-3" />
                            ) : (
                                <Play aria-hidden="true" className="size-3" />
                            )}
                            <span>{playing ? labels.stop : labels.play}</span>
                        </Button>
                        <span className="a-stage__where" aria-live="polite">
                            {labels.positions[active]}
                        </span>
                        <span className="a-stage__nav">
                            <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className="size-[30px]"
                                aria-label={labels.previous}
                                title={labels.previous}
                                onClick={() => {
                                    stopPlay();
                                    set(activeRef.current - 1);
                                }}
                            >
                                <ChevronLeft aria-hidden="true" />
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className="size-[30px]"
                                aria-label={labels.next}
                                title={labels.next}
                                onClick={() => {
                                    stopPlay();
                                    set(activeRef.current + 1);
                                }}
                            >
                                <ChevronRight aria-hidden="true" />
                            </Button>
                        </span>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
