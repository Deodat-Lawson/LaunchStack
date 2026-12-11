"use client";
import { Building2, FileText, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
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

const documentIdOf = (ref: string) => /^doc:(\d+)@/.exec(ref)?.[1];

/**
 * The ordered report inventory owns numbering; missing metadata never
 * triggers retrieval. A title comes from the brief's own record of the
 * source, else from the documents the page has, else from another version of
 * the same document in the brief; without one it is null and the caller
 * names the source by its number.
 */
export function citationMetadata(
    ref: string,
    sources: ReviewSource[],
    documents: WeeklyReviewContextDto["documents"] = []
) {
    const index = sources.findIndex(source => source.ref === ref);
    const source = sources[index];
    const match = /^doc:(\d+)@(.*)$/.exec(ref);
    const documentId = match?.[1];
    const title =
        source?.title ??
        (documentId
            ? (documents.find(item => item.id === documentId)?.title ??
              sources.find(item => item.title && documentIdOf(item.ref) === documentId)?.title)
            : undefined) ??
        null;
    const version = source?.version ?? match?.[2];
    return {
        number: index >= 0 ? index + 1 : sources.length + 1,
        title,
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
 * starred, a building for the company architecture). A source with no title
 * on record is named by its number in the brief ("Source 3"), never by its
 * raw reference. Each chip opens the exact passage the brief used; its
 * tooltip gives the whole title and version. On a phone a chip is an
 * underlined link at 40px. `active` is the reference whose passage is open.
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
    const tr = useTranslations("vantage.weeklyReview.founder");
    const inventory = [...sources];
    for (const ref of refs)
        if (!inventory.some(source => source.ref === ref)) inventory.push({ ref });
    return (
        <span className="inline-flex flex-wrap gap-1.5 align-middle">
            {[...new Set(refs)].map(ref => {
                const source = citationMetadata(ref, inventory, documents);
                const purpose = inventory.find(item => item.ref === ref)?.purpose;
                const name = source.title ?? tr("sourceNumber", { number: source.number });
                const label = source.title
                    ? source.version
                        ? t("label", { title: source.title, version: source.version })
                        : t("labelNoVersion", { title: source.title })
                    : source.version
                      ? tr("sourceNumberVersion", {
                            number: source.number,
                            version: source.version,
                        })
                      : name;
                return (
                    <Tooltip key={ref}>
                        <TooltipTrigger asChild>
                            <Button
                                type="button"
                                variant="outline"
                                aria-label={label}
                                aria-expanded={active === undefined ? undefined : active === ref}
                                onClick={() => onInspect(ref)}
                                className={cn(
                                    "bg-panel text-ink-2 hover:bg-panel hover:border-ink-4 hover:text-ink dark:bg-panel-2 dark:hover:bg-panel-2 h-6 max-w-[220px] gap-[5px] px-2 py-0 align-middle text-[12px] font-medium has-[>svg]:px-2",
                                    active === ref
                                        ? "border-brand text-brand-ink hover:text-brand-ink dark:border-brand"
                                        : "border-line dark:border-line",
                                    "@max-sm:text-brand-ink @max-sm:h-auto @max-sm:min-h-10 @max-sm:justify-start @max-sm:text-left @max-sm:max-w-full @max-sm:border-0 @max-sm:bg-transparent @max-sm:px-0 @max-sm:has-[>svg]:px-0 @max-sm:text-[13px] @max-sm:underline @max-sm:underline-offset-2 @max-sm:hover:text-brand-ink @max-sm:hover:bg-transparent @max-sm:dark:bg-transparent @max-sm:dark:hover:bg-transparent"
                                )}
                            >
                                <SourceIcon purpose={purpose} />
                                <span className="@max-sm:whitespace-normal @max-sm:text-left truncate">
                                    {name}
                                </span>
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-72 motion-reduce:animate-none">
                            {label}
                        </TooltipContent>
                    </Tooltip>
                );
            })}
        </span>
    );
}
