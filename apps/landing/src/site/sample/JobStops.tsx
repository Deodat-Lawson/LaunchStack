"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
    ArrowLeft,
    ArrowRight,
    ArrowUpRight,
    CornerDownRight,
    Info,
    Lightbulb,
} from "lucide-react";

import { buttonVariants } from "~/components/ui/button";
import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import type { AppId, JobId } from "~/site/content/model";

import { SampleHost, type SampleLabels } from "./SampleHost";
import { hashForStop, stopFromHash } from "./stops";

/** A link to a job (a line), for "Change here for" and "Another job". */
export interface JobLink {
    id: JobId;
    name: string;
    /** The job's page, at the stop to arrive at, in the page's language. */
    href: string;
    /** The line's colour: a hue name from model.ts (accent, teal, magenta, ok, warn, info, danger, ink). */
    hue: string;
    beta?: boolean;
}

/** One stop of a job, with every word already in the page's language. */
export interface JobStopView {
    app: AppId;
    /** The app's journey step this stop shows. */
    step: number;
    appName: string;
    /** The app's page, in the page's language. */
    appHref: string;
    /** The app's icon, rendered on the server (an <Icon> or <AppTile>). */
    appIcon: ReactNode;
    appBeta?: boolean;
    /** The journey step's title, and if the page has them its "In the app" label and text. */
    title: string;
    ui?: string;
    /** What goes before the `ui` chip when it is not in the app (a terminal command, the assistant's own menu). */
    uiWhere?: string;
    text?: string;
    /** The step is in a beta part of the app. */
    beta?: boolean;
    /** jobs.<id>.stops.<n>.handoff / .note, and the app's caveat, when there are any. */
    handoff?: string;
    note?: string;
    caveat?: string;
    /** "Change here for": the other jobs through this stop's app. */
    changes: JobLink[];
    /** Whether this stop's app has a sample to show. */
    hasSample: boolean;
}

/** The stops' own words (common.stops; see jobStopsLabels in ./labels). */
export interface JobStopsLabels {
    /** The rail's accessible name ("Stops on this job"). */
    line: string;
    /** "Stop 2 of 6", one per stop. */
    positions: string[];
    inTheApp: string;
    changeHere: string;
    next: string;
    finish: string;
    previous: string;
    endOfLine: string;
    whatYouHave: string;
    walkAway: string;
    doItYourself: string;
    anotherJob: string;
    backOneStop: string;
    beta: string;
    sample: SampleLabels;
}

export interface JobStopsProps {
    locale: Locale;
    /** The job's line colour (model.ts JobModel.hue). */
    hue: string;
    stops: JobStopView[];
    /** The end-of-the-line card: what you walk away with, and where to go next. */
    end: {
        outcome: string;
        /** The step the last stop's sample shows at the end of the line (its app's last). */
        step: number;
        /** Where "Do it on your own files" goes (sign-up). */
        signupHref: string;
        others: JobLink[];
    };
    labels: JobStopsLabels;
}

/** A job as a line: its colour and its name, and the Beta tag when it runs through a beta app. */
function Line({ link, beta }: { link: JobLink; beta: string }) {
    return (
        <span className="c-line c-line--s" data-hue={link.hue}>
            <i aria-hidden="true" />
            {link.name}
            {link.beta ? <span className="ls-beta">{beta}</span> : null}
        </span>
    );
}

/**
 * A job, one stop at a time (prototype C's job page): the line across the
 * top, the stop on the left with previous and next, the app's sample on the
 * right set to that stop's step. The stop is in the address (#stop-2, and
 * #end for the end of the line), so each stop can be linked to, and Back and
 * Forward walk the stops. Moving between stops of the same app keeps its
 * sample mounted and moves it to the next step; a stop in another app mounts
 * that app's sample in its place. Where another job passes through the same
 * app, "Change here for" links to it at that app's stop.
 *
 * The links are plain fragment links, so it all works by keyboard; a page
 * without JavaScript shows the first stop.
 */
export function JobStops({ locale, hue, stops, end, labels }: JobStopsProps) {
    const count = stops.length;
    const [at, setAt] = useState(0);
    const rail = useRef<HTMLOListElement>(null);

    useEffect(() => {
        const read = () => setAt(stopFromHash(window.location.hash, count));
        read();
        window.addEventListener("hashchange", read);
        return () => window.removeEventListener("hashchange", read);
    }, [count]);

    // Keep the stop on show in view along the line (it scrolls sideways on a phone).
    useEffect(() => {
        const list = rail.current;
        const on = list?.querySelector<HTMLElement>(".is-on");
        const box = list?.parentElement;
        if (!on || !box || box.scrollWidth <= box.clientWidth) return;
        const target = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2;
        box.scrollTo({ left: Math.max(0, target), behavior: "auto" });
    }, [at]);

    const isEnd = at >= count;
    // At the end of the line the last stop's app stays on screen, at its last step.
    const stop = stops[Math.min(at, count - 1)]!;
    const sampleStep = isEnd ? end.step : stop.step;

    return (
        <div className="c-job" data-hue={hue}>
            <div className="c-railwrap">
                <ol className="c-rail" ref={rail} aria-label={labels.line}>
                    {stops.map((s, i) => (
                        <li
                            key={i}
                            className={cn("c-rail__stop", i < at && "is-done", i === at && "is-on")}
                        >
                            <a
                                href={hashForStop(i, count)}
                                aria-current={i === at ? "step" : undefined}
                            >
                                <span className="c-rail__dot" aria-hidden="true" />
                                <span className="c-rail__label">
                                    <small>{s.appName}</small>
                                    <b>{s.title}</b>
                                </span>
                            </a>
                        </li>
                    ))}
                    <li className={cn("c-rail__stop c-rail__end", isEnd && "is-on")}>
                        <a
                            href={hashForStop(count, count)}
                            aria-current={isEnd ? "step" : undefined}
                        >
                            <span className="c-rail__dot" aria-hidden="true" />
                            <span className="c-rail__label">
                                <small>{labels.endOfLine}</small>
                                <b>{labels.whatYouHave}</b>
                            </span>
                        </a>
                    </li>
                </ol>
            </div>
            <div className="c-stage">
                <div className="c-stage__in">
                    <div className="c-stop" aria-live="polite">
                        {isEnd ? (
                            <>
                                <p className="c-stop__count">{labels.endOfLine}</p>
                                <h2>{labels.walkAway}</h2>
                                <p className="c-stop__text">{end.outcome}</p>
                                <div>
                                    <a
                                        className={buttonVariants({ size: "lg" })}
                                        href={end.signupHref}
                                    >
                                        {labels.doItYourself}
                                        <ArrowUpRight aria-hidden="true" />
                                    </a>
                                </div>
                                {end.others.length ? (
                                    <div className="c-change">
                                        <span>{labels.anotherJob}</span>
                                        {end.others.map(link => (
                                            <a key={link.id} href={link.href}>
                                                <Line link={link} beta={labels.beta} />
                                            </a>
                                        ))}
                                    </div>
                                ) : null}
                                <div className="c-stop__nav">
                                    <a
                                        className={cn(
                                            buttonVariants({ variant: "outline" }),
                                            "rounded-full"
                                        )}
                                        href={hashForStop(count - 1, count)}
                                    >
                                        <ArrowLeft aria-hidden="true" />
                                        {labels.backOneStop}
                                    </a>
                                </div>
                            </>
                        ) : (
                            <>
                                <p className="c-stop__count">
                                    {labels.positions[at]}
                                    <a href={stop.appHref}>
                                        {stop.appIcon}
                                        {stop.appName}
                                        {stop.appBeta ? (
                                            <span className="ls-beta">{labels.beta}</span>
                                        ) : null}
                                    </a>
                                </p>
                                <h2>
                                    {stop.title}
                                    {stop.beta ? (
                                        <span className="ls-beta">{labels.beta}</span>
                                    ) : null}
                                </h2>
                                {stop.ui ? (
                                    <p className="c-stop__ui">
                                        <span>{stop.uiWhere ?? labels.inTheApp}</span>
                                        <code>{stop.ui}</code>
                                    </p>
                                ) : null}
                                {stop.text ? <p className="c-stop__text">{stop.text}</p> : null}
                                {stop.handoff ? (
                                    <p className="c-stop__hand">
                                        <CornerDownRight aria-hidden="true" size={14} />
                                        <span>{stop.handoff}</span>
                                    </p>
                                ) : null}
                                {stop.note ? (
                                    <p className="c-stop__hand">
                                        <Lightbulb aria-hidden="true" size={14} />
                                        <span>{stop.note}</span>
                                    </p>
                                ) : null}
                                {stop.caveat ? (
                                    <p className="c-stop__hand">
                                        <Info aria-hidden="true" size={14} />
                                        <span>{stop.caveat}</span>
                                    </p>
                                ) : null}
                                {stop.changes.length ? (
                                    <div className="c-change">
                                        <span>{labels.changeHere}</span>
                                        {stop.changes.map(link => (
                                            <a key={link.id} href={link.href}>
                                                <Line link={link} beta={labels.beta} />
                                            </a>
                                        ))}
                                    </div>
                                ) : null}
                                <div className="c-stop__nav">
                                    {at > 0 ? (
                                        <a
                                            className={cn(
                                                buttonVariants({
                                                    variant: "outline",
                                                    size: "icon",
                                                }),
                                                "rounded-full"
                                            )}
                                            href={hashForStop(at - 1, count)}
                                            aria-label={labels.previous}
                                            title={labels.previous}
                                        >
                                            <ArrowLeft aria-hidden="true" />
                                        </a>
                                    ) : null}
                                    <a
                                        className={cn(buttonVariants(), "rounded-full")}
                                        href={hashForStop(at + 1, count)}
                                    >
                                        {at === count - 1 ? labels.finish : labels.next}
                                        <ArrowRight aria-hidden="true" />
                                    </a>
                                </div>
                            </>
                        )}
                    </div>
                    <div className="c-stage__demo">
                        {stop.hasSample ? (
                            <SampleHost
                                id={stop.app}
                                step={sampleStep}
                                locale={locale}
                                labels={labels.sample}
                                height={500}
                            />
                        ) : (
                            <div className="c-stage__empty">
                                {stop.appIcon}
                                <b>{stop.appName}</b>
                                <span>{stop.title}</span>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
