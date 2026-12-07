"use client";

import { weekStartOf, parseIsoDate } from "@launchstack/pipelines/vantage/week";
import { weeklyReviewInlineCitations } from "@launchstack/pipelines/vantage/weekly-review-sentences";
import { ArrowLeft, Printer } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment, useState } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { useOptionalToolNav } from "~/components/tool-app/nav";
import { EmptyState, InlineError } from "~/components/tools/EmptyState";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { toolTabHref } from "~/lib/tool-app/locations";
import { cn } from "~/lib/utils";

import { ReviewCitationDialog } from "../_components/ReviewCitationDialog";
import { citationMetadata, reviewSources } from "../_components/ReviewCitationChips";
import layout from "../_components/review-layout.module.css";
import { useVantageFormat } from "../_lib/format";
import { useWeeklyReviewData } from "../_lib/useWeeklyReviewData";
import { useWeeklyReviewErrorText } from "../_lib/weekly-review-errors";
import type { WeeklyReviewDto } from "../api";
import styles from "./weekly-brief.module.css";

export function WeeklyBriefScreen({
    week: initialWeek,
    reportId,
}: {
    week: string | null;
    reportId: string | null;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const errorText = useWeeklyReviewErrorText();
    const nav = useOptionalToolNav();
    const [defaultWeek] = useState(() => weekStartOf(new Date()));
    const parsedWeek = parseIsoDate(initialWeek);
    const week = parsedWeek ? weekStartOf(parsedWeek) : defaultWeek;
    const { enabled, loading, loadError, review, reload } = useWeeklyReviewData(week, {
        includeContext: false,
        reportId: reportId ?? undefined,
    });
    const backHref = "/?week=" + encodeURIComponent(week);
    const backLink = (
        <>
            <ArrowLeft aria-hidden="true" />
            {t("reading.back")}
        </>
    );

    return (
        <div className={cn(layout.surface, styles.surface)} data-weekly-brief>
            <div className={styles.column}>
                <div className={styles.toolbar}>
                    <Button asChild variant="ghost" size="sm">
                        {nav ? (
                            <ToolLink href={backHref}>{backLink}</ToolLink>
                        ) : (
                            <a href={toolTabHref("vantage", backHref)}>{backLink}</a>
                        )}
                    </Button>
                    {review ? (
                        <Button variant="outline" size="sm" onClick={() => window.print()}>
                            <Printer aria-hidden="true" />
                            {t("reading.print")}
                        </Button>
                    ) : null}
                </div>
                {loadError ? (
                    <InlineError
                        message={errorText(loadError)}
                        onRetry={
                            loadError === "source_snapshot_regeneration_required"
                                ? undefined
                                : () => void reload()
                        }
                    />
                ) : null}
                {loading && !review ? (
                    <div aria-busy="true" className="space-y-4">
                        <Skeleton className="h-16 w-full" />
                        <Skeleton className="h-52 w-full" />
                    </div>
                ) : null}
                {!loading && !review && !loadError ? (
                    <EmptyState
                        title={t(
                            enabled === false ? "founder.disabledTitle" : "reading.emptyTitle"
                        )}
                        body={t(enabled === false ? "founder.disabledBody" : "reading.emptyBody")}
                    />
                ) : null}
                {review ? (
                    <WeeklyBrief
                        key={review.id}
                        review={review}
                        week={review.evidence.inputSnapshot?.week ?? week}
                    />
                ) : null}
            </div>
        </div>
    );
}

function WeeklyBrief({ review, week }: { review: WeeklyReviewDto; week: string }) {
    const t = useTranslations("vantage.weeklyReview");
    const fmt = useVantageFormat();
    const [reference, setReference] = useState<string | null>(null);
    const { report } = review;
    const sources = reviewSources(review);
    const sourceByRef = new Map(
        sources.map(source => [source.ref, citationMetadata(source.ref, sources)])
    );
    const sourceRefs = new Set(sourceByRef.keys());

    function footnotes(refs: readonly string[]) {
        const uniqueRefs = [...new Set(refs)];
        if (!uniqueRefs.length) return null;
        return (
            <sup className={styles.footnotes}>
                {uniqueRefs.map(ref => {
                    const source = sourceByRef.get(ref);
                    if (!source) return null;
                    const label = source.hasMetadata
                        ? t("founder.citationLabel", {
                              number: source.number,
                              title: source.title,
                              version: source.version!,
                          })
                        : t("founder.citationRefLabel", { number: source.number, reference: ref });
                    return (
                        <Button
                            key={ref}
                            type="button"
                            variant="link"
                            className={styles.footnoteButton}
                            aria-label={label}
                            onClick={() => setReference(ref)}
                        >
                            [{fmt.number(source.number)}]
                        </Button>
                    );
                })}
            </sup>
        );
    }

    function prose(text: string, refs: string[] = []) {
        const citations = weeklyReviewInlineCitations(text, sourceRefs);
        const shown = new Set(citations.flatMap(citation => citation.refs));
        let cursor = 0;
        return (
            <>
                {citations.map(citation => {
                    const before = text.slice(cursor, citation.start);
                    cursor = citation.end;
                    return (
                        <Fragment key={citation.start}>
                            {before}
                            {footnotes(citation.refs)}
                        </Fragment>
                    );
                })}
                {text.slice(cursor)}
                {footnotes(refs.filter(ref => !shown.has(ref)))}
            </>
        );
    }

    return (
        <>
            <article className={styles.paper} data-weekly-brief-paper>
                <header className={styles.header}>
                    <div className={styles.eyebrow}>
                        <span>{t("founder.briefLabel")}</span>
                        <time dateTime={week}>
                            {t("founder.weekOf", { date: fmt.dateLong(week) })}
                        </time>
                    </div>
                    <h1>{prose(report.headline)}</h1>
                    <p className={styles.lead}>{prose(report.brief)}</p>
                    {review.evidence.judgeIndependent === false ? (
                        <p className="text-warn-ink">{t("sharedJudgeTesting")}</p>
                    ) : null}
                </header>
                <section className={styles.section}>
                    <h2>{t("reading.summary")}</h2>
                    <p className={styles.prose}>{prose(report.summary)}</p>
                </section>
                {report.keyFigures.length ? (
                    <section className={styles.section}>
                        <h2>{t("reading.figures")}</h2>
                        <dl className={styles.figures}>
                            {report.keyFigures.map((figure, index) => (
                                <div className={styles.figure} key={index}>
                                    <dt>{prose(figure.label)}</dt>
                                    <dd>{prose(figure.value, figure.refs)}</dd>
                                    {figure.derivation ? (
                                        <dd className={styles.figureDetail}>
                                            {t(`founder.derivation.${figure.derivation.op}`)}
                                            {" · "}
                                            {fmt.list(
                                                figure.derivation.inputs.map(input =>
                                                    fmt.number(input.value)
                                                )
                                            )}
                                        </dd>
                                    ) : null}
                                </div>
                            ))}
                        </dl>
                    </section>
                ) : null}
                {report.topics.map(topic => (
                    <section className={styles.section} key={topic.id}>
                        <h2>{prose(topic.title)}</h2>
                        <p className={styles.question}>{prose(topic.decisionQuestion)}</p>
                        <div>
                            <h3>{t("founder.whyNow")}</h3>
                            <p className={styles.prose}>{prose(topic.whyNow)}</p>
                        </div>
                        {(
                            [
                                ["facts", topic.facts],
                                ["conflicts", topic.conflicts],
                            ] as const
                        ).map(([label, items]) =>
                            items.length ? (
                                <div key={label}>
                                    <h3>{t(`founder.${label}`)}</h3>
                                    <ul className={styles.list}>
                                        {items.map((item, index) => (
                                            <li className={styles.prose} key={index}>
                                                {prose(item.text, item.refs)}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ) : null
                        )}
                        {(
                            [
                                ["whyItMatters", topic.whyItMatters],
                                ["rationale", topic.rationale],
                                ["help", topic.helpRequested],
                            ] as const
                        ).map(([label, text]) =>
                            text ? (
                                <div key={label}>
                                    <h3>{t(`founder.${label}`)}</h3>
                                    <p className={styles.prose}>{prose(text)}</p>
                                </div>
                            ) : null
                        )}
                        {topic.unknowns.length ? (
                            <div>
                                <h3>{t("founder.unknowns")}</h3>
                                <ul className={styles.list}>
                                    {topic.unknowns.map((unknown, index) => (
                                        <li className={styles.prose} key={index}>
                                            {prose(unknown)}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ) : null}
                        {topic.recommendation ? (
                            <div className={styles.recommendation}>
                                <h3>{t("reading.recommendation")}</h3>
                                <p className={styles.prose}>{prose(topic.recommendation.call)}</p>
                                <p className={styles.confidence}>
                                    {t("founder.confidence", {
                                        level: t(
                                            `founder.confidenceLevel.${topic.recommendation.confidence}`
                                        ),
                                    })}
                                </p>
                                <dl className={styles.proposal}>
                                    <div>
                                        <dt>{t("founder.because")}</dt>
                                        <dd className={styles.prose}>
                                            {prose(
                                                topic.recommendation.because,
                                                topic.recommendation.refs
                                            )}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{t("founder.wouldChangeIf")}</dt>
                                        <dd className={styles.prose}>
                                            {prose(topic.recommendation.wouldChangeIf)}
                                        </dd>
                                    </div>
                                </dl>
                            </div>
                        ) : null}
                        {topic.proposedNextStep || topic.proposedOwner || topic.proposedDue ? (
                            <dl className={styles.proposal}>
                                {topic.proposedNextStep ? (
                                    <div>
                                        <dt>{t("founder.nextStep")}</dt>
                                        <dd className={styles.prose}>
                                            {prose(topic.proposedNextStep)}
                                        </dd>
                                    </div>
                                ) : null}
                                {topic.proposedOwner ? (
                                    <div>
                                        <dt>{t("founder.owner")}</dt>
                                        <dd>{prose(topic.proposedOwner)}</dd>
                                    </div>
                                ) : null}
                                {topic.proposedDue ? (
                                    <div>
                                        <dt>{t("founder.due")}</dt>
                                        <dd>
                                            <time dateTime={topic.proposedDue}>
                                                {fmt.dateLong(topic.proposedDue)}
                                            </time>
                                        </dd>
                                    </div>
                                ) : null}
                            </dl>
                        ) : null}
                    </section>
                ))}
                {sources.length ? (
                    <section className={styles.section}>
                        <h2>{t("founder.sourcesUsed")}</h2>
                        <ol className={styles.sources}>
                            {sources.map(({ ref }) => {
                                const source = sourceByRef.get(ref)!;
                                return (
                                    <li key={ref}>
                                        <Button
                                            variant="link"
                                            className={styles.sourceButton}
                                            onClick={() => setReference(ref)}
                                        >
                                            {source.hasMetadata
                                                ? t("founder.sourceVersion", {
                                                      title: source.title,
                                                      version: source.version!,
                                                  })
                                                : source.title}
                                        </Button>
                                    </li>
                                );
                            })}
                        </ol>
                    </section>
                ) : null}
            </article>
            <ReviewCitationDialog
                reportId={review.id}
                reference={reference}
                onClose={() => setReference(null)}
            />
        </>
    );
}
