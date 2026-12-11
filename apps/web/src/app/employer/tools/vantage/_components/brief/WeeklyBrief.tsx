"use client";

import { addDays } from "@launchstack/pipelines/vantage/week";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment, useId, useRef, useState, type ReactNode } from "react";

import { VantageMark } from "~/components/icons/vantage";
import { cn } from "~/lib/utils";

import { useVantageFormat } from "../../_lib/format";
import { weeklyReviewApi, type WeeklyReviewContextDto, type WeeklyReviewDto } from "../../api";
import { Mono, Notice } from "../look/parts";
import { ReportSources, sourceDocuments } from "../ReportSources";
import { BriefContents, DecidedNote, type ContentsItem } from "./BriefContents";
import { BriefTopic } from "./BriefTopic";
import styles from "./print.module.css";
import { useBriefCitations } from "./useBriefCitations";

type Decision = WeeklyReviewDto["decisions"][number];

const FIGURE_TONE = {
    concern: "text-warn-ink",
    positive: "text-success-ink",
    neutral: "text-ink",
} as const;

/** The tone in words for a screen reader, which cannot see the colour. */
const FIGURE_WORD = {
    concern: "figure.concern",
    positive: "figure.positive",
} as const;

/**
 * One week's brief, to read: the title block (Why now said once), the key
 * figures, each decision in turn and the sources, with "On this page" beside
 * it. A source chip opens the exact passage under its sentence, one at a time.
 */
export function WeeklyBrief({
    review,
    week,
    thisWeekHref,
}: {
    review: WeeklyReviewDto;
    week: string;
    thisWeekHref: string;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const tb = useTranslations("vantage.brief");
    const fmt = useVantageFormat();
    const [context, setContext] = useState<WeeklyReviewContextDto | null>(null);
    const contextAsked = useRef(false);
    // Once the page has the context (What was read asks for it), a chip whose
    // source the brief did not record can still find its title there.
    const cite = useBriefCitations(review, context?.documents);
    const base = useId().replace(/[^\w-]/g, "");
    const { report } = review;
    const mono = (chunks: ReactNode) => <Mono>{chunks}</Mono>;

    const latest = new Map<string, Decision>();
    for (const decision of review.decisions) {
        const current = latest.get(decision.topicId);
        if (!current || decision.version > current.version) latest.set(decision.topicId, decision);
    }
    const topics = report.topics;
    const decided = topics.filter(topic => latest.has(topic.id)).length;
    // Why now is said once, under the title, when the topics share it.
    const whyNows = new Set(topics.map(topic => cite.plain(topic.whyNow)).filter(Boolean));
    const sharedWhyNow =
        whyNows.size === 1 ? (topics.find(topic => topic.whyNow.trim())?.whyNow ?? null) : null;
    // Said once, it keeps every topic's sources for it.
    const whyNowRefs = topics.flatMap(topic => cite.cited(topic.whyNow));
    const documents = sourceDocuments(review, context?.documents);
    // The lead under the title, large and grey: the one-line brief, then the summary.
    const lead =
        "text-ink-2 @max-sm:text-[16px] @max-sm:leading-[25px] mt-2.5 text-[20px] leading-[30px]";

    const ids = {
        summary: `${base}-summary`,
        figures: `${base}-figures`,
        topic: (index: number) => `${base}-topic-${index + 1}`,
        sources: `${base}-sources`,
    };
    const contents: ContentsItem[] = [
        { id: ids.summary, label: t("reading.summary") },
        ...topics.map((topic, index) => ({
            id: ids.topic(index),
            label: cite.plain(topic.title),
            decided: latest.has(topic.id),
        })),
        ...(documents.length ? [{ id: ids.sources, label: t("founder.sourcesUsed") }] : []),
    ];
    const openSource = cite.open?.at.startsWith("source:") ? cite.open.at.slice(7) : null;

    // "Readable, but not selected" needs the current context; ask for it only
    // when someone opens What was read.
    const loadContext = (open: boolean) => {
        if (!open || contextAsked.current) return;
        contextAsked.current = true;
        weeklyReviewApi.context().then(setContext, () => {
            contextAsked.current = false;
        });
    };

    return (
        <>
            <div className="@max-lg:grid-cols-1 @max-lg:gap-0 @max-sm:mt-5 mt-7 grid grid-cols-[minmax(0,1fr)_248px] gap-14">
                <div className="min-w-0">
                    <article className={cn(styles.paper, "max-w-[740px]")} data-weekly-brief-paper>
                        <header id={ids.summary} tabIndex={-1} className="scroll-mt-6 outline-none">
                            <p className="text-ink-3 text-[13px] leading-[18px]">
                                {tb("title.kicker", {
                                    range: fmt.weekRange(week, addDays(week, 6)),
                                })}
                            </p>
                            <h1 className="display text-ink @max-sm:text-[24px] @max-sm:leading-[31px] mt-1.5 text-balance text-[30px] font-semibold leading-[38px] tracking-[-0.02em]">
                                {cite.prose(report.headline)}
                            </h1>
                            {report.brief.trim() ? (
                                <>
                                    <p data-brief-lead="brief" className={lead}>
                                        {cite.prose(report.brief, [], "brief")}
                                    </p>
                                    {cite.passage("brief")}
                                </>
                            ) : null}
                            {report.summary.trim() ? (
                                <>
                                    <p data-brief-lead="summary" className={lead}>
                                        {cite.prose(report.summary, [], "summary")}
                                    </p>
                                    {cite.passage("summary")}
                                </>
                            ) : null}
                            <div className="mt-3.5">
                                <p className="text-ink-3 flex items-start gap-1.5 text-[12px] leading-[17px]">
                                    <span className="text-brand-ink mt-[2.5px] inline-flex shrink-0">
                                        <VantageMark size={12} />
                                    </span>
                                    <span className="min-w-0">
                                        {sharedWhyNow
                                            ? tb.rich("title.bylineWhy", {
                                                  count: documents.length,
                                                  mono,
                                                  why: () => (
                                                      <span>
                                                          {cite.prose(
                                                              sharedWhyNow,
                                                              whyNowRefs,
                                                              "whyNow"
                                                          )}
                                                      </span>
                                                  ),
                                              })
                                            : tb.rich("title.byline", {
                                                  count: documents.length,
                                                  mono,
                                              })}
                                    </span>
                                </p>
                                {cite.passage("whyNow")}
                            </div>
                            {review.evidence.judgeIndependent === false ? (
                                <Notice tone="warn" role="status" compact className="mt-4">
                                    {t("sharedJudgeTesting")}
                                </Notice>
                            ) : null}
                        </header>

                        {report.keyFigures.length ? (
                            <section aria-labelledby={ids.figures} className="mt-6">
                                <h2 id={ids.figures} className="sr-only">
                                    {t("reading.figures")}
                                </h2>
                                <div className="flex flex-wrap gap-3">
                                    {report.keyFigures.map((figure, index) => {
                                        const at = `figure-${index}`;
                                        return (
                                            <div
                                                key={index}
                                                data-brief-figure
                                                className="border-line bg-panel min-w-[180px] max-w-full rounded-xl border px-4 py-3.5"
                                            >
                                                <p className="text-ink-2 text-[13px] leading-[18px]">
                                                    {cite.prose(figure.label, [], at)}
                                                </p>
                                                <p
                                                    className={cn(
                                                        "mt-0.5 flex items-center gap-2 text-[26px] font-semibold tabular-nums leading-8",
                                                        FIGURE_TONE[figure.tone] ?? "text-ink"
                                                    )}
                                                >
                                                    {figure.tone === "concern" ? (
                                                        <TriangleAlert
                                                            aria-hidden="true"
                                                            className="size-[18px] shrink-0"
                                                        />
                                                    ) : null}
                                                    {figure.tone in FIGURE_WORD ? (
                                                        <span className="sr-only">
                                                            {tb(
                                                                FIGURE_WORD[
                                                                    figure.tone as keyof typeof FIGURE_WORD
                                                                ]
                                                            )}
                                                        </span>
                                                    ) : null}
                                                    <span className="min-w-0">
                                                        {cite.prose(figure.value, [], at)}
                                                    </span>
                                                </p>
                                                {figure.derivation ? (
                                                    <p className="text-ink-3 mt-0.5 text-[12px] leading-[17px]">
                                                        {t(
                                                            `founder.derivation.${figure.derivation.op}`
                                                        )}
                                                        {" · "}
                                                        <Mono>
                                                            {fmt.list(
                                                                figure.derivation.inputs.map(
                                                                    input => fmt.number(input.value)
                                                                )
                                                            )}
                                                        </Mono>
                                                    </p>
                                                ) : null}
                                                {figure.refs.length ? (
                                                    <div className="mt-2">
                                                        {cite.prose("", figure.refs, at)}
                                                    </div>
                                                ) : null}
                                            </div>
                                        );
                                    })}
                                </div>
                                {report.keyFigures.map((_, index) => (
                                    <Fragment key={index}>
                                        {cite.passage(`figure-${index}`)}
                                    </Fragment>
                                ))}
                            </section>
                        ) : null}

                        {topics.map((topic, index) => (
                            <BriefTopic
                                key={topic.id}
                                id={ids.topic(index)}
                                topic={topic}
                                number={index + 1}
                                total={topics.length}
                                decision={latest.get(topic.id)}
                                showWhyNow={!sharedWhyNow}
                                cite={cite}
                            />
                        ))}

                        <ReportSources
                            id={ids.sources}
                            review={review}
                            context={context}
                            open={openSource}
                            onOpenChange={key =>
                                cite.setOpen(key ? { at: `source:${key}`, ref: key } : null)
                            }
                            onInspect={ref => cite.setOpen({ at: `source:${ref}`, ref })}
                            onWhatWasReadChange={loadContext}
                            className="border-line @max-sm:mt-7 @max-sm:pt-[22px] mt-10 border-t pt-7"
                        />
                    </article>
                    <DecidedNote
                        decided={decided}
                        total={topics.length}
                        href={thisWeekHref}
                        className="border-line @max-lg:block mt-10 hidden border-t pt-5"
                    />
                </div>
                <aside className="@max-lg:hidden min-w-0">
                    <BriefContents
                        items={contents}
                        decided={decided}
                        total={topics.length}
                        thisWeekHref={thisWeekHref}
                    />
                </aside>
            </div>
            {cite.dialog}
        </>
    );
}
