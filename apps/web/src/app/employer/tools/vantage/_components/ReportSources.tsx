"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "~/components/ui/collapsible";
import { cn } from "~/lib/utils";

import { useVantageFormat } from "../_lib/format";
import type { WeeklyReviewContextDto, WeeklyReviewDto } from "../api";
import { Mono } from "./look/parts";
import { SourcePassage } from "./look/SourcePassage";
import { citationMetadata, reviewSources } from "./ReviewCitationChips";

type Proof = NonNullable<
    NonNullable<WeeklyReviewDto["evidence"]["inputSnapshot"]>["scopedEvidence"]
>[number];

/** One document the brief used: every passage of it the brief cites, and what was read from it. */
export type SourceDocument = {
    key: string;
    refs: string[];
    title: string | null;
    version?: string;
    purpose?: string;
    proof?: Proof;
};

const PURPOSE_KEY = {
    "company-architecture": "purpose.company-architecture",
    "workspace-required": "purpose.workspace-required",
    "personal-star": "purpose.personal-star",
    retrieved: "purpose.retrieved",
} as const;

const COVERAGE_KEY = {
    full_document_reviewed: "full_document_reviewed",
    relevant_spans_reviewed: "relevant_spans_reviewed",
    insufficient_evidence: "insufficient_evidence",
} as const;

const toggleClass =
    "text-ink-2 hover:bg-line-2 hover:text-ink dark:hover:bg-line-2 @max-sm:h-10 -ml-1.5 h-7 gap-1 px-1.5 text-[13px] font-medium has-[>svg]:px-1.5 print:hidden";

/**
 * The brief's sources, one row per document. A run that read chosen
 * passages cites each passage separately (`unit:` refs); they belong to the
 * document their scope proof names, so a document is listed once.
 */
export function sourceDocuments(
    review: WeeklyReviewDto,
    documents: WeeklyReviewContextDto["documents"] = []
): SourceDocument[] {
    const sources = reviewSources(review);
    const proofs = review.evidence.inputSnapshot?.scopedEvidence ?? [];
    const byKey = new Map<string, SourceDocument>();
    for (const source of sources) {
        const unitProof = proofs.find(proof => proof.units?.some(unit => unit.ref === source.ref));
        const documentId = /^doc:(\d+)@/.exec(source.ref)?.[1] ?? unitProof?.documentId;
        const key = documentId ? `doc:${documentId}` : source.ref;
        const existing = byKey.get(key);
        if (existing) {
            existing.refs.push(source.ref);
            continue;
        }
        const proof =
            unitProof ??
            (documentId ? proofs.find(item => item.documentId === documentId) : undefined);
        byKey.set(key, {
            key,
            refs: [source.ref],
            title:
                source.title ??
                documents.find(document => document.id === documentId)?.title ??
                null,
            version:
                source.version ??
                proof?.parentVersion ??
                citationMetadata(source.ref, sources, documents).version,
            purpose: source.purpose ?? proof?.purpose,
            proof,
        });
    }
    // A proof whose document the report never cites still says what was read.
    for (const proof of proofs) {
        const key = `doc:${proof.documentId}`;
        if (byKey.has(key)) continue;
        byKey.set(key, {
            key,
            refs: [],
            title: documents.find(document => document.id === proof.documentId)?.title ?? null,
            version: proof.parentVersion,
            purpose: proof.purpose,
            proof,
        });
    }
    return [...byKey.values()];
}

/** "Chosen passages only · 6 of 6 required passages · original checked complete", and the scope's note. */
function Coverage({ proof }: { proof: Proof }) {
    const t = useTranslations("vantage.weeklyReview");
    const tb = useTranslations("vantageBrief.sources.coverage");
    const { state, includedUnits, requiredUnits, originalCompleteness, qualification } =
        proof.coverage;
    const stateKey = COVERAGE_KEY[state as keyof typeof COVERAGE_KEY];
    const parts: ReactNode[] = [
        stateKey ? tb(stateKey) : null,
        tb.rich("units", {
            included: includedUnits,
            required: requiredUnits,
            mono: chunks => <Mono>{chunks}</Mono>,
        }),
        tb(originalCompleteness === "unknown" ? "unknown" : "verified_complete"),
    ].filter(Boolean);
    const note = proof.authorityRevision?.startsWith("topic-first:")
        ? t("founder.topicExcerptQualification")
        : qualification;
    return (
        <div className="text-ink-3 mt-0.5 text-[12px] leading-[17px]">
            <p>
                {parts.map((part, index) => (
                    <span key={index}>
                        {index ? " · " : null}
                        <span>{part}</span>
                    </span>
                ))}
            </p>
            {note ? <p>{note}</p> : null}
        </div>
    );
}

/**
 * The sources a brief used, one row per document: its title (which opens the
 * passages the brief used), why it was read and its version; with what was
 * read, how much of each was read, and the readable documents that were not
 * selected.
 *
 * `layout="section"` is the Weekly brief's: a "Sources used" heading, the list
 * always shown, and "What was read from each source" closed beneath it.
 * The default keeps This week's: everything behind one "Sources used" toggle.
 */
export function ReportSources({
    review,
    context,
    onInspect,
    layout = "disclosure",
    open,
    onOpenChange,
    onWhatWasReadChange,
    id,
    className,
}: {
    review: WeeklyReviewDto;
    context: WeeklyReviewContextDto | null;
    /** Without `onOpenChange`, a title hands its first passage to the caller (a dialog). */
    onInspect: (ref: string) => void;
    layout?: "section" | "disclosure";
    /** The document whose passages are open under its row. */
    open?: string | null;
    /** Open a document's passages under its row instead of calling `onInspect`. */
    onOpenChange?: (key: string | null) => void;
    /** Told when what was read is shown or hidden (the whole list, in the default layout). */
    onWhatWasReadChange?: (open: boolean) => void;
    id?: string;
    className?: string;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const tb = useTranslations("vantageBrief.sources");
    const fmt = useVantageFormat();
    const [reading, setReading] = useState(false);
    const documents = sourceDocuments(review, context?.documents);
    const section = layout === "section";
    if (section && !documents.length) return null;
    const listed = new Set(documents.map(document => document.key));
    const others = context?.documents.filter(document => !listed.has(`doc:${document.id}`)) ?? [];
    const scoped = Boolean(review.evidence.inputSnapshot?.scopedEvidence?.length);
    const headingId = id ? `${id}-heading` : undefined;
    const mono = (chunks: ReactNode) => <Mono>{chunks}</Mono>;
    const toggle = (next: boolean) => {
        setReading(next);
        onWhatWasReadChange?.(next);
    };
    const chevron = reading ? (
        <ChevronUp aria-hidden="true" className="size-3.5" />
    ) : (
        <ChevronDown aria-hidden="true" className="size-3.5" />
    );

    // Each title its own element, joined the way Vantage joins lists.
    const titles = others.map(document => document.title);
    const titleList = fmt
        .list(titles.map((_, index) => `\u0000${index}\u0000`))
        .split(/\u0000(\d+)\u0000/)
        .map((part, index) => (index % 2 ? <span key={index}>{titles[Number(part)]}</span> : part));

    const rows = documents.length ? (
        <ol className="mt-3">
            {documents.map((document, index) => {
                const isOpen = Boolean(onOpenChange) && open === document.key;
                const title = document.title ?? t("founder.unknownSource");
                const purpose = tb(
                    PURPOSE_KEY[document.purpose as keyof typeof PURPOSE_KEY] ?? "purpose.other"
                );
                return (
                    <li
                        key={document.key}
                        className="border-line-2 @max-sm:grid-cols-[20px_minmax(0,1fr)] grid grid-cols-[24px_minmax(0,1fr)_auto] gap-x-2.5 border-b py-2.5 text-[14px] leading-5"
                    >
                        <span
                            aria-hidden="true"
                            className="text-ink-3 font-mono text-[12px] tabular-nums leading-5"
                        >
                            {index + 1}
                        </span>
                        <div className="min-w-0">
                            {document.refs.length ? (
                                <Button
                                    type="button"
                                    variant="link"
                                    aria-expanded={onOpenChange ? isOpen : undefined}
                                    onClick={() => {
                                        if (onOpenChange)
                                            onOpenChange(isOpen ? null : document.key);
                                        else onInspect(document.refs[0]!);
                                    }}
                                    className="text-ink decoration-ink-4 @max-sm:-mb-2 @max-sm:-mt-2.5 @max-sm:min-h-10 -my-0.5 h-auto min-h-6 justify-start whitespace-normal p-0 text-left text-[14px] font-normal leading-5 underline underline-offset-[3px] hover:decoration-current has-[>svg]:px-0"
                                >
                                    {title}
                                </Button>
                            ) : (
                                <span className="text-ink">{title}</span>
                            )}
                            {reading && document.proof ? <Coverage proof={document.proof} /> : null}
                        </div>
                        <span className="text-ink-3 @max-sm:col-start-2 @max-sm:whitespace-normal whitespace-nowrap text-[12px] leading-5">
                            {document.version
                                ? tb.rich("meta", { purpose, version: document.version, mono })
                                : purpose}
                        </span>
                        {isOpen ? (
                            <div className="@max-sm:col-span-1 col-span-2 col-start-2">
                                {document.refs.map(ref => (
                                    <SourcePassage
                                        key={`${review.id}\n${ref}`}
                                        reportId={review.id}
                                        reference={ref}
                                    />
                                ))}
                            </div>
                        ) : null}
                    </li>
                );
            })}
        </ol>
    ) : null;
    const notes = (
        <div className="text-ink-2 space-y-1 text-[13px] leading-[19px]">
            {scoped ? null : <p className="mt-1">{tb("noScopes")}</p>}
            {others.length ? (
                <p className="mt-1">{tb.rich("notSelected", { titles: () => titleList })}</p>
            ) : null}
        </div>
    );

    if (!section)
        return (
            <Collapsible open={reading} onOpenChange={toggle} className={className}>
                <CollapsibleTrigger asChild>
                    <Button type="button" variant="ghost" className={toggleClass}>
                        {chevron}
                        {t("founder.sourcesUsed")}
                    </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                    {rows}
                    {notes}
                </CollapsibleContent>
            </Collapsible>
        );

    return (
        <section
            id={id}
            aria-labelledby={headingId}
            tabIndex={id ? -1 : undefined}
            className={cn("scroll-mt-6 outline-none", className)}
        >
            <h2
                id={headingId}
                className="text-ink text-[20px] font-semibold leading-7 tracking-[-0.01em]"
            >
                {t("founder.sourcesUsed")}
            </h2>
            <Collapsible open={reading} onOpenChange={toggle}>
                {rows}
                <CollapsibleTrigger asChild>
                    <Button type="button" variant="ghost" className={cn(toggleClass, "mt-1.5")}>
                        {chevron}
                        {tb("whatWasRead")}
                    </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>{notes}</CollapsibleContent>
            </Collapsible>
        </section>
    );
}
