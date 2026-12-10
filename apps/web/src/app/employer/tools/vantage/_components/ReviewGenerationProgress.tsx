"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Circle, CircleCheck, CircleX, LoaderCircle } from "lucide-react";

import { cn } from "~/lib/utils";

import type { WeeklyReviewStage } from "../api";
import type { ReviewGeneration } from "../_lib/useWeeklyReviewData";
import { Mono } from "./look/parts";

const STAGES: WeeklyReviewStage[] = [
    "gathering",
    "preparing",
    "exploring",
    "writing",
    "checking",
    "revising",
    "regenerating",
    "saving",
];

/** Shown only when the server reports them: preparing documents, exploring, and the recovery passes. */
const OPTIONAL: WeeklyReviewStage[] = ["preparing", "exploring", "revising", "regenerating"];

/**
 * The brief being written: what it is doing now, how long it has taken, and
 * each stage as the server reports it (done, in progress, waiting, or where
 * it stopped). Once saved it says so in one line. When it stops, the card
 * names the stage it stopped in and says nothing was saved.
 */
export function ReviewGenerationProgress({ generation }: { generation: ReviewGeneration }) {
    const t = useTranslations("vantage.week");
    const tr = useTranslations("vantage.weeklyReview");
    const { running, stage, failedStage, complete, error, startedAt, visitedStages } = generation;
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        if (!running || startedAt === null) return;
        const update = () => setSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
        update();
        const timer = window.setInterval(update, 1000);
        return () => window.clearInterval(timer);
    }, [running, startedAt]);
    const stopped = !running && error !== null && failedStage !== null;
    if (!running && !stopped) {
        if (!complete || error) return null;
        return (
            <p
                role="status"
                aria-live="polite"
                data-testid="review-generation-stage"
                className="text-success-ink flex items-center gap-2 text-[13px] font-medium leading-[19px]"
            >
                <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
                {t("generation.saved")}
            </p>
        );
    }
    const stageLabel = (value: WeeklyReviewStage) =>
        value === "preparing"
            ? t("generation.stage.preparing", { count: generation.preparationCount ?? 0 })
            : t(`generation.stage.${value}`);
    const status = running
        ? stage
            ? stageLabel(stage)
            : t("generation.starting")
        : t("generation.stopped", { stage: stageLabel(failedStage!) });
    return (
        <section
            aria-label={t("generation.progress")}
            className={cn(
                "bg-panel rounded-xl border px-[18px] py-4",
                stopped ? "border-danger" : "border-line"
            )}
        >
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p
                    role="status"
                    aria-live="polite"
                    data-testid="review-generation-stage"
                    className={cn(
                        "text-[14px] font-semibold leading-5",
                        stopped ? "text-danger-ink" : "text-ink"
                    )}
                >
                    {status}
                </p>
                {running ? (
                    <p className="text-ink-2 text-[13px] leading-[19px]">
                        <Mono>{tr("founder.generation.elapsed", { seconds })}</Mono>
                    </p>
                ) : null}
            </div>
            <ol
                aria-label={t("generation.progress")}
                className="border-line-2 mt-2.5 flex flex-col border-t"
            >
                {STAGES.filter(
                    item =>
                        !OPTIONAL.includes(item) || stage === item || visitedStages.includes(item)
                ).map(item => {
                    const failed = error !== null && failedStage === item;
                    const active = running && stage === item;
                    const done = visitedStages.includes(item) && !failed && !active;
                    const state = failed
                        ? "failedStatus"
                        : active
                          ? "active"
                          : done
                            ? "done"
                            : "pending";
                    const Icon = failed
                        ? CircleX
                        : active
                          ? LoaderCircle
                          : done
                            ? CircleCheck
                            : Circle;
                    return (
                        <li
                            key={item}
                            data-stage={item}
                            data-state={state}
                            className={cn(
                                "border-line-2 grid min-h-[34px] grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2.5 border-b text-[13px] leading-[19px]",
                                failed
                                    ? "text-danger-ink"
                                    : active
                                      ? "text-ink font-medium"
                                      : "text-ink-2"
                            )}
                        >
                            <Icon
                                aria-hidden="true"
                                className={cn(
                                    "size-3.5",
                                    failed
                                        ? "text-danger-ink"
                                        : active
                                          ? "text-brand-ink motion-safe:animate-spin"
                                          : done
                                            ? "text-success-ink"
                                            : "text-ink-4"
                                )}
                            />
                            <span className="min-w-0">{stageLabel(item)}</span>
                            <span
                                className={cn(
                                    "text-[12px] font-normal",
                                    failed
                                        ? "text-danger-ink"
                                        : active
                                          ? "text-brand-ink"
                                          : "text-ink-3"
                                )}
                            >
                                {tr(`founder.generation.${state}`)}
                            </span>
                        </li>
                    );
                })}
            </ol>
            {stopped ? (
                <p className="text-ink-2 mt-2.5 text-[13px] leading-[19px]">
                    {t("generation.nothingSaved")}
                </p>
            ) : null}
        </section>
    );
}
