"use client";

import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { linkClass, Mono } from "../look/parts";
import { ScreenLink } from "../look/ScreenLink";

export type ContentsItem = {
    id: string;
    label: string;
    /** A topic: whether it has a decision yet (a filled dot) or not (a dashed one). */
    decided?: boolean;
};

/** Scroll to a section of the brief and move focus there, without touching the URL. */
function jump(event: MouseEvent<HTMLAnchorElement>, id: string) {
    const target = document.getElementById(id);
    if (!target) return;
    event.preventDefault();
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView?.({ behavior: still ? "auto" : "smooth", block: "start" });
    target.focus({ preventScroll: true });
}

/**
 * The section being read: the last one whose top has passed the top of the
 * tab's scroller, or the last section once the page is scrolled to its end.
 */
function useCurrentSection(ids: readonly string[]): string | null {
    const key = ids.join("\n");
    const [current, setCurrent] = useState<string | null>(ids[0] ?? null);
    useEffect(() => {
        const list = key ? key.split("\n") : [];
        const first = list[0] ? document.getElementById(list[0]) : null;
        if (!first) return;
        const scroller = first.closest<HTMLElement>("[data-tool-scroller]");
        let frame = 0;
        const measure = () => {
            frame = 0;
            const top = scroller ? scroller.getBoundingClientRect().top : 0;
            let next = list[0]!;
            for (const id of list) {
                const element = document.getElementById(id);
                if (element && element.getBoundingClientRect().top - top <= 120) next = id;
            }
            const scrolled = scroller ? scroller.scrollTop : window.scrollY;
            const atEnd = scroller
                ? scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4
                : window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
            if (scrolled > 0 && atEnd) next = list[list.length - 1]!;
            setCurrent(next);
        };
        const schedule = () => {
            if (!frame) frame = window.requestAnimationFrame(measure);
        };
        const target: HTMLElement | Window = scroller ?? window;
        measure();
        target.addEventListener("scroll", schedule, { passive: true });
        window.addEventListener("resize", schedule);
        return () => {
            target.removeEventListener("scroll", schedule);
            window.removeEventListener("resize", schedule);
            if (frame) window.cancelAnimationFrame(frame);
        };
    }, [key]);
    return current;
}

/** "1 of 3 decided. Decide on This week →" */
export function DecidedNote({
    decided,
    total,
    href,
    className,
}: {
    decided: number;
    total: number;
    href: string;
    className?: string;
}) {
    const t = useTranslations("vantage.brief.footer");
    const mono = (chunks: ReactNode) => <Mono>{chunks}</Mono>;
    return (
        <div className={cn("text-ink-2 text-[13px] leading-[19px]", className)}>
            {total ? <p>{t.rich("count", { decided, total, mono })}</p> : null}
            <ScreenLink href={href} className={cn(linkClass, "@max-sm:min-h-10 mt-1.5")}>
                {t(decided < total ? "decide" : "open")}
                <ArrowRight aria-hidden="true" />
            </ScreenLink>
        </div>
    );
}

/**
 * "On this page": the summary, each decision with its dot, and the sources,
 * the one being read marked. It stays in view beside the brief.
 */
export function BriefContents({
    items,
    decided,
    total,
    thisWeekHref,
}: {
    items: ContentsItem[];
    decided: number;
    total: number;
    thisWeekHref: string;
}) {
    const t = useTranslations("vantage.brief.contents");
    const current = useCurrentSection(items.map(item => item.id));
    return (
        <nav aria-label={t("title")} className="bg-surface sticky top-6">
            <p
                aria-hidden="true"
                className="text-ink mb-2 text-[13px] font-semibold leading-[18px]"
            >
                {t("title")}
            </p>
            <ol className="border-line border-l">
                {items.map(item => (
                    <li key={item.id}>
                        <a
                            href={`#${item.id}`}
                            aria-current={current === item.id ? "true" : undefined}
                            onClick={event => jump(event, item.id)}
                            className="text-ink-2 hover:text-ink aria-[current=true]:border-brand aria-[current=true]:text-brand-ink -ml-px flex min-h-[30px] items-center gap-2 border-l-2 border-transparent py-1 pl-3.5 text-[13px] leading-[18px] aria-[current=true]:font-medium"
                        >
                            {item.decided === undefined ? null : (
                                <span
                                    aria-hidden="true"
                                    className={cn(
                                        "size-2 shrink-0 rounded-full",
                                        item.decided
                                            ? "bg-success"
                                            : "border-ink-3 border border-dashed"
                                    )}
                                />
                            )}
                            <span className="min-w-0">
                                {item.label}
                                {item.decided === undefined ? null : (
                                    <span className="sr-only">
                                        {t("state", { state: item.decided ? "decided" : "open" })}
                                    </span>
                                )}
                            </span>
                        </a>
                    </li>
                ))}
            </ol>
            <DecidedNote
                decided={decided}
                total={total}
                href={thisWeekHref}
                className="border-line-2 mt-4 border-t pt-3.5"
            />
        </nav>
    );
}
