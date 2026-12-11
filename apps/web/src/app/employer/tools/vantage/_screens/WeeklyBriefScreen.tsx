"use client";

import { parseIsoDate, weekStartOf } from "@launchstack/pipelines/vantage/week";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useOptionalToolNav } from "~/components/tool-app/nav";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";

import { BriefTopBar } from "../_components/brief/BriefTopBar";
import { WeeklyBrief } from "../_components/brief/WeeklyBrief";
import { EmptyBlock, Notice, Page } from "../_components/look/parts";
import { weeklyBriefPath } from "../_lib/paths";
import { useWeeklyReviewData } from "../_lib/useWeeklyReviewData";
import { useWeeklyReviewErrorText } from "../_lib/weekly-review-errors";

/**
 * The Weekly brief tab: one week's brief as a page to read, print, or step
 * back through earlier versions of. Deciding happens on This week.
 */
export function WeeklyBriefScreen({
    week: initialWeek,
    reportId,
}: {
    week: string | null;
    reportId: string | null;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const tb = useTranslations("vantage.brief");
    const tc = useTranslations("common");
    const errorText = useWeeklyReviewErrorText();
    const nav = useOptionalToolNav();
    const [defaultWeek] = useState(() => weekStartOf(new Date()));
    const parsedWeek = parseIsoDate(initialWeek);
    const week = parsedWeek ? weekStartOf(parsedWeek) : defaultWeek;
    const { enabled, loading, loadError, review, runs, reload, selectReport } = useWeeklyReviewData(
        week,
        {
            includeContext: false,
            reportId: reportId ?? undefined,
        }
    );
    const backHref = "/?week=" + encodeURIComponent(week);
    // An archive that can no longer be opened needs a new brief, not a retry.
    const regenerate = loadError === "source_snapshot_regeneration_required";

    return (
        <div data-weekly-brief className="min-h-full">
            <Page>
                <div className="mx-auto w-full max-w-[1120px]">
                    <BriefTopBar
                        backHref={backHref}
                        runs={runs}
                        reportId={review?.id ?? null}
                        onSelectVersion={id => {
                            if (nav) nav.navigate(weeklyBriefPath(week, id));
                            else void selectReport(id);
                        }}
                    />
                    {loadError ? (
                        <Notice
                            tone={regenerate ? "warn" : "bad"}
                            role="alert"
                            className="mt-6 max-w-[740px]"
                            action={
                                regenerate ? undefined : (
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="@max-sm:h-10"
                                        onClick={() => void reload()}
                                    >
                                        {tc("actions.retry")}
                                    </Button>
                                )
                            }
                        >
                            {errorText(loadError)}
                        </Notice>
                    ) : null}
                    {loading && !review ? (
                        <div
                            role="status"
                            aria-label={tb("loading")}
                            aria-busy="true"
                            className="mt-7 max-w-[740px] space-y-3"
                        >
                            <Skeleton className="h-4 w-56" />
                            <Skeleton className="h-9 w-4/5" />
                            <Skeleton className="h-16 w-full" />
                            <Skeleton className="h-40 w-full" />
                        </div>
                    ) : null}
                    {!loading && !review && !loadError ? (
                        <EmptyBlock
                            className="mt-7 max-w-[740px]"
                            title={t(
                                enabled === false ? "founder.disabledTitle" : "reading.emptyTitle"
                            )}
                            body={t(
                                enabled === false ? "founder.disabledBody" : "reading.emptyBody"
                            )}
                        />
                    ) : null}
                    {review ? (
                        <WeeklyBrief
                            key={review.id}
                            review={review}
                            week={review.evidence.inputSnapshot?.week ?? week}
                            thisWeekHref={backHref}
                        />
                    ) : null}
                </div>
            </Page>
        </div>
    );
}
