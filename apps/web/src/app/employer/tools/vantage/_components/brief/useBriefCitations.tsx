"use client";

import { weeklyReviewInlineCitations } from "@launchstack/pipelines/vantage/weekly-review-sentences";
import {
    Fragment,
    useMemo,
    useState,
    type Dispatch,
    type ReactNode,
    type SetStateAction,
} from "react";

import type { WeeklyReviewContextDto, WeeklyReviewDto } from "../../api";
import { ReviewCitationChips, reviewSources, type ReviewSource } from "../ReviewCitationChips";
import { ReviewCitationDialog } from "../ReviewCitationDialog";
import { SourcePassage } from "../look/SourcePassage";

/** A passage opened in place: where on the page (a fact, the summary, a source row) and which source. */
export type OpenPassage = { at: string; ref: string };

export interface BriefCitations {
    sources: ReviewSource[];
    open: OpenPassage | null;
    setOpen: Dispatch<SetStateAction<OpenPassage | null>>;
    /**
     * Text with its sources as chips where it cites them; `refs` it does not
     * cite inline follow it. A chip opens its passage under the sentence at
     * `at`; with no `at` (a heading) it opens in a dialog instead.
     */
    prose: (text: string, refs?: readonly string[], at?: string) => ReactNode;
    /** The text without its citations: the contents list, labels. */
    plain: (text: string) => string;
    /** The refs a text cites inline. */
    cited: (text: string) => string[];
    /** The passage opened from `at`, for the caller to place under that sentence. */
    passage: (at: string) => ReactNode;
    /** The dialog for chips with nowhere to open in place. */
    dialog: ReactNode;
}

/**
 * The brief's citations: one passage open at a time, under the sentence
 * whose chip opened it. Raw refs never reach the page; chips name the source,
 * by its title where the brief or `documents` (the context the page has
 * loaded, if any) give one, else by its number.
 */
export function useBriefCitations(
    review: WeeklyReviewDto,
    documents?: WeeklyReviewContextDto["documents"]
): BriefCitations {
    const sources = useMemo(() => reviewSources(review), [review]);
    const known = useMemo(() => new Set(sources.map(source => source.ref)), [sources]);
    const [open, setOpen] = useState<OpenPassage | null>(null);
    const [dialogRef, setDialogRef] = useState<string | null>(null);

    function chips(refs: readonly string[], at?: string) {
        const unique = [...new Set(refs)];
        if (!unique.length) return null;
        return (
            <ReviewCitationChips
                refs={unique}
                sources={sources}
                documents={documents}
                active={at === undefined ? undefined : open?.at === at ? open.ref : null}
                onInspect={ref => {
                    if (at === undefined) setDialogRef(ref);
                    else
                        setOpen(current =>
                            current?.at === at && current.ref === ref ? null : { at, ref }
                        );
                }}
            />
        );
    }

    function prose(text: string, refs: readonly string[] = [], at?: string): ReactNode {
        const citations = weeklyReviewInlineCitations(text, known);
        const inline = new Set(citations.flatMap(citation => citation.refs));
        const trailing = refs.filter(ref => !inline.has(ref));
        let cursor = 0;
        const parts = citations.map(citation => {
            const before = text.slice(cursor, citation.start);
            cursor = citation.end;
            return (
                <Fragment key={citation.start}>
                    {before}
                    {chips(citation.refs, at)}
                </Fragment>
            );
        });
        const rest = text.slice(cursor);
        return (
            <>
                {parts}
                {rest}
                {trailing.length ? (
                    <>
                        {/\s$/.test(rest) ? null : " "}
                        {chips(trailing, at)}
                    </>
                ) : null}
            </>
        );
    }

    function plain(text: string): string {
        let cursor = 0;
        let out = "";
        for (const citation of weeklyReviewInlineCitations(text, known)) {
            out += text.slice(cursor, citation.start);
            cursor = citation.end;
        }
        return (out + text.slice(cursor))
            .replace(/\s+([.,;:!?。，；：！？])/gu, "$1")
            .replace(/\s+/g, " ")
            .trim();
    }

    function cited(text: string): string[] {
        return [
            ...new Set(weeklyReviewInlineCitations(text, known).flatMap(citation => citation.refs)),
        ];
    }

    function passage(at: string): ReactNode {
        if (open?.at !== at) return null;
        return (
            <SourcePassage
                key={`${review.id}\n${open.ref}`}
                reportId={review.id}
                reference={open.ref}
            />
        );
    }

    return {
        sources,
        open,
        setOpen,
        prose,
        plain,
        cited,
        passage,
        dialog: (
            <ReviewCitationDialog
                reportId={review.id}
                reference={dialogRef}
                onClose={() => setDialogRef(null)}
            />
        ),
    };
}
