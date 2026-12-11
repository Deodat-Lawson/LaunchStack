"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight, TriangleAlert } from "lucide-react";

import { cn } from "~/lib/utils";

import type { WeeklyReviewContextDto, WeeklyReviewDto } from "../../api";
import { useVantageFormat } from "../../_lib/format";
import { ReviewCitationChips, type ReviewSource } from "../ReviewCitationChips";
import { Notice, SectionHeading, linkClass } from "../look/parts";
import { ScreenLink } from "../look/ScreenLink";

/**
 * The week's brief at the top of This week: its headline, its key figures
 * with their sources, and Read it → to the whole brief. `full` is the Brief
 * stage: the lede and the summary too, and how each figure was worked out.
 */
export function BriefSummary({
    review,
    sources,
    documents,
    onInspect,
    briefHref,
    full = false,
}: {
    review: WeeklyReviewDto;
    sources: ReviewSource[];
    documents?: WeeklyReviewContextDto["documents"];
    onInspect: (ref: string) => void;
    briefHref: string;
    full?: boolean;
}) {
    const t = useTranslations("vantage.week");
    const tr = useTranslations("vantage.weeklyReview");
    const fmt = useVantageFormat();
    const id = useId();
    const { report } = review;
    return (
        <section aria-labelledby={id} className={cn(full && "max-w-[760px]")}>
            <SectionHeading
                id={id}
                aside={
                    <ScreenLink href={briefHref} className={cn(linkClass, "@max-sm:min-h-10")}>
                        {t("brief.readIt")}
                        <ArrowRight aria-hidden="true" />
                    </ScreenLink>
                }
            >
                {t("brief.title")}
            </SectionHeading>
            <h3 className="text-ink text-pretty text-[20px] font-semibold leading-7 tracking-[-0.01em]">
                {report.headline}
            </h3>
            {full ? (
                <>
                    <p className="text-ink-2 mt-1.5 text-[16px] leading-6">{report.brief}</p>
                    {report.summary ? (
                        <p className="text-ink-2 mt-3 whitespace-pre-wrap text-[14px] leading-[21px]">
                            {report.summary}
                        </p>
                    ) : null}
                </>
            ) : null}
            {review.evidence.judgeIndependent === false ? (
                <Notice tone="warn" role="status" compact className="mt-3">
                    {tr("sharedJudgeTesting")}
                </Notice>
            ) : null}
            {report.keyFigures.length ? (
                <ul className="border-t-line border-b-line-2 mt-3.5 flex flex-wrap gap-x-6 gap-y-2.5 border-y py-2.5">
                    {report.keyFigures.map((figure, index) => (
                        <li key={index} className="min-w-0 space-y-1">
                            <div className="text-ink-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[14px] leading-5">
                                <span>{figure.label}</span>
                                <span
                                    className={cn(
                                        "inline-flex items-center gap-1.5 text-[20px] font-semibold tabular-nums leading-[26px]",
                                        figure.tone === "concern" ? "text-warn-ink" : "text-ink"
                                    )}
                                >
                                    {figure.tone === "concern" ? (
                                        <TriangleAlert
                                            role="img"
                                            aria-label={t("brief.concern")}
                                            className="size-4 shrink-0"
                                        />
                                    ) : null}
                                    {figure.value}
                                </span>
                                <ReviewCitationChips
                                    refs={figure.refs}
                                    sources={sources}
                                    documents={documents}
                                    onInspect={onInspect}
                                />
                            </div>
                            {full && figure.derivation ? (
                                <p className="text-ink-3 text-[12px] leading-[17px]">
                                    {tr(`founder.derivation.${figure.derivation.op}`)}:{" "}
                                    <span className="font-mono tabular-nums">
                                        {fmt.list(
                                            figure.derivation.inputs.map(input =>
                                                fmt.number(input.value)
                                            )
                                        )}
                                    </span>
                                </p>
                            ) : null}
                        </li>
                    ))}
                </ul>
            ) : null}
        </section>
    );
}
