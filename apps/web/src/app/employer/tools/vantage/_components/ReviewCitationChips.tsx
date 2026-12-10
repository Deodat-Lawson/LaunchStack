"use client";
import { Building2, FileText, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "~/lib/utils";
import type { WeeklyReviewDto, WeeklyReviewContextDto } from "../api";

export type ReviewSource = { ref: string; title?: string; version?: string; purpose?: string };
export function reviewSources(review: WeeklyReviewDto): ReviewSource[] {
    const sources = new Map<string, ReviewSource>();
    for (const source of review.evidence.inputSnapshot?.sources ?? [])
        if (!sources.has(source.ref)) sources.set(source.ref, source);
    const refs = [
        ...review.report.keyFigures.flatMap(figure => figure.refs),
        ...review.report.topics.flatMap(topic => [
            ...topic.facts.flatMap(fact => fact.refs),
            ...topic.conflicts.flatMap(fact => fact.refs),
            ...(topic.recommendation?.refs ?? []),
        ]),
    ];
    for (const ref of refs) if (!sources.has(ref)) sources.set(ref, { ref });
    return [...sources.values()];
}

/** The ordered report inventory owns numbering; missing metadata never triggers retrieval. */
export function citationMetadata(
    ref: string,
    sources: ReviewSource[],
    documents: WeeklyReviewContextDto["documents"] = []
) {
    const index = sources.findIndex(source => source.ref === ref);
    const source = sources[index];
    const match = /^doc:(\d+)@(.*)$/.exec(ref);
    const document = match ? documents.find(item => item.id === match[1]) : undefined;
    const title = source?.title ?? document?.title;
    const version = source?.version ?? match?.[2];
    return {
        number: index >= 0 ? index + 1 : sources.length + 1,
        title: title ?? ref,
        version,
        hasMetadata: Boolean(title && version),
    };
}
/** The icon a source's chip carries: what kind of source it is in this brief. */
function SourceIcon({ purpose }: { purpose?: string }) {
    const Icon =
        purpose === "personal-star"
            ? Star
            : purpose === "company-architecture"
              ? Building2
              : FileText;
    return <Icon aria-hidden="true" className="text-ink-3 @max-sm:hidden size-3 shrink-0" />;
}

/**
 * The sources a sentence rests on, as C's named chips: the document's
 * title, cut short, and an icon for the kind of source (a star for one you
 * starred, a building for the company architecture). Each opens the exact
 * passage the brief used. On a phone a chip is an underlined link at 40px.
 * `active` is the reference whose passage is open.
 */
export function ReviewCitationChips({
    refs,
    sources,
    documents = [],
    onInspect,
    active,
}: {
    refs: string[];
    sources: ReviewSource[];
    documents?: WeeklyReviewContextDto["documents"];
    onInspect: (ref: string) => void;
    active?: string | null;
}) {
    const t = useTranslations("vantage.look.source");
    const inventory = [...sources];
    for (const ref of refs)
        if (!inventory.some(source => source.ref === ref)) inventory.push({ ref });
    return (
        <span className="inline-flex flex-wrap gap-1.5 align-middle">
            {[...new Set(refs)].map(ref => {
                const source = citationMetadata(ref, inventory, documents);
                const purpose = inventory.find(item => item.ref === ref)?.purpose;
                const label = source.version
                    ? t("label", { title: source.title, version: source.version })
                    : t("labelNoVersion", { title: source.title });
                return (
                    <button
                        key={ref}
                        type="button"
                        aria-label={label}
                        title={label}
                        aria-expanded={active === undefined ? undefined : active === ref}
                        onClick={() => onInspect(ref)}
                        className={cn(
                            "bg-panel dark:bg-panel-2 text-ink-2 hover:border-ink-4 hover:text-ink focus-visible:ring-brand/50 inline-flex h-6 max-w-[220px] items-center gap-[5px] whitespace-nowrap rounded-md border px-2 align-middle text-[12px] font-medium outline-none focus-visible:ring-[3px]",
                            active === ref ? "border-brand text-brand-ink" : "border-line",
                            "@max-sm:text-brand-ink @max-sm:h-auto @max-sm:min-h-10 @max-sm:justify-start @max-sm:text-left @max-sm:max-w-full @max-sm:border-0 @max-sm:bg-transparent @max-sm:px-0 @max-sm:text-[13px] @max-sm:underline @max-sm:underline-offset-2 @max-sm:dark:bg-transparent"
                        )}
                    >
                        <SourceIcon purpose={purpose} />
                        <span className="@max-sm:whitespace-normal @max-sm:text-left truncate">
                            {source.title}
                        </span>
                    </button>
                );
            })}
        </span>
    );
}
