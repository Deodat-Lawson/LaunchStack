"use client";

import { Check, CircleDashed, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { FitMeter } from "~/components/tools/FitMeter";
import { Button } from "~/components/ui/button";
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetTitle,
} from "~/components/ui/sheet";
import { useCopyText } from "~/lib/tools/copyText";
import { useErrorText } from "~/lib/tools/errorText";
import { useResource } from "~/lib/tools/useResource";
import { cn } from "~/lib/utils";

import { useGrowthFormat } from "../../_lib/format";
import { useProspects } from "../_lib/context";
import { prospectsApi, type RunDto, type RunResultDto, type RunStep } from "../api";

function StepIcon({ status }: { status: RunStep["status"] }) {
    const t = useTranslations("growth.prospects.runSheet");
    const base = "size-3.5 shrink-0";
    switch (status) {
        case "done":
            return (
                <span
                    className={cn(
                        base,
                        "bg-success text-brand-fg flex items-center justify-center rounded-full"
                    )}
                >
                    <Check className="size-2.5" strokeWidth={3} />
                </span>
            );
        case "running":
            return (
                <Loader2
                    className={cn(base, "text-brand animate-spin motion-reduce:animate-none")}
                    aria-label={t("running")}
                />
            );
        case "failed":
            return (
                <span
                    className={cn(
                        base,
                        "bg-danger text-danger-fg flex items-center justify-center rounded-full"
                    )}
                >
                    <X className="size-2.5" strokeWidth={3} />
                </span>
            );
        case "skipped":
            return <CircleDashed className={cn(base, "text-ink-4")} />;
        default:
            return <span className={cn(base, "border-line rounded-full border-[1.5px]")} />;
    }
}

function StepRow({ step, child = false }: { step: RunStep; child?: boolean }) {
    const word = useCopyText();
    return (
        <>
            <div
                className={cn(
                    "border-line-2 grid grid-cols-[18px_1fr_auto] items-center gap-2.5 border-t py-2 text-[13.5px] first:border-t-0",
                    child && "pl-[18px] text-[13px]",
                    step.status === "waiting" && "text-ink-2",
                    step.status === "skipped" && "text-ink-3"
                )}
            >
                <StepIcon status={step.status} />
                <span className="min-w-0 truncate">
                    {word(step.labelCopy, step.label)}
                    {step.detail && (
                        <span className="text-ink-3"> · {word(step.detailCopy, step.detail)}</span>
                    )}
                </span>
                <span className="text-ink-3 text-right text-xs tabular-nums">
                    {step.right && word(step.rightCopy, step.right)}
                </span>
            </div>
            {step.children?.map(c => (
                <StepRow key={c.id} step={c} child />
            ))}
        </>
    );
}

export function runIsLive(run: RunDto | null): boolean {
    return run !== null && (run.status === "running" || run.status === "queued");
}

/**
 * A run is visible work: one row per source as it finishes, then the later
 * stages. The same rows become the run's yield table afterwards. Closing the
 * sheet leaves the run going; the bar keeps a count ticking.
 */
export function RunSheet() {
    const t = useTranslations("growth.prospects.runSheet");
    const tc = useTranslations("common.actions");
    const { money } = useGrowthFormat();
    const word = useCopyText();
    const errorText = useErrorText();
    const { activeRun, runSheetOpen, closeRunSheet, noteRunFinished, openRunSheet, segment } =
        useProspects();
    const [stopping, setStopping] = useState(false);
    const [rerunning, setRerunning] = useState(false);
    const run = activeRun;
    const live = runIsLive(run);

    const stop = async () => {
        if (!run) return;
        setStopping(true);
        try {
            await prospectsApi.stopRun(run.id);
            toast(t("stopped"));
        } catch (e) {
            toast.error(errorText(e, t("stopFailed")));
        } finally {
            setStopping(false);
        }
    };

    // Same input, same plan: research younger than a week is reused.
    const runAgain = async () => {
        if (!run) return;
        setRerunning(true);
        try {
            const { run: next } = await prospectsApi.rerun(run.id);
            openRunSheet(next.id);
        } catch (e) {
            toast.error(errorText(e, t("rerunFailed")));
        } finally {
            setRerunning(false);
        }
    };

    return (
        <Sheet open={runSheetOpen} onOpenChange={open => !open && closeRunSheet()}>
            <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-[460px]">
                <SheetHeader className="px-6 pb-2 pt-6">
                    <SheetTitle className="text-ink text-lg font-semibold tracking-[-0.02em]">
                        {run?.status === "completed"
                            ? t("titleCompleted")
                            : run?.status === "stopped"
                              ? t("titleStopped")
                              : run?.status === "failed"
                                ? t("titleFailed")
                                : t("titleRunning")}
                    </SheetTitle>
                    <SheetDescription className="text-ink-2 text-[13px]">
                        {t("description", { segment: segment?.name ?? t("segmentFallback") })}
                    </SheetDescription>
                </SheetHeader>
                <div className="px-6 pb-6">
                    {!run ? (
                        <p className="text-ink-3 py-6 text-sm">{t("starting")}</p>
                    ) : (
                        <>
                            <div className="mt-2">
                                {run.steps.map(step => (
                                    <StepRow key={step.id} step={step} />
                                ))}
                            </div>
                            {run.errorMessage && (
                                <p className="text-danger mt-3 text-sm">
                                    {word(run.errorCopy, run.errorMessage)}
                                </p>
                            )}
                            <div className="border-line text-ink-3 mt-4 flex items-center justify-between border-t pt-3 text-xs tabular-nums">
                                <span>
                                    {t("spend", {
                                        spent: money(run.spend.usd),
                                        cap: money(run.spend.usdCap),
                                        credits: run.spend.credits,
                                    })}
                                </span>
                                <span>{word(run.capsCopy, run.caps)}</span>
                            </div>
                            {(run.status === "completed" || run.status === "stopped") && (
                                <RunResults runId={run.id} />
                            )}
                            <div className="mt-5 flex justify-end gap-2">
                                {live ? (
                                    <>
                                        <Button variant="outline" size="sm" onClick={closeRunSheet}>
                                            {t("background")}
                                        </Button>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="text-danger hover:text-danger"
                                            disabled={stopping}
                                            onClick={() => void stop()}
                                        >
                                            {tc("stop")}
                                        </Button>
                                    </>
                                ) : (
                                    <>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={rerunning}
                                            onClick={() => void runAgain()}
                                        >
                                            {t("runAgain")}
                                        </Button>
                                        <Button size="sm" onClick={noteRunFinished}>
                                            {tc("done")}
                                        </Button>
                                    </>
                                )}
                            </div>
                        </>
                    )}
                </div>
            </SheetContent>
        </Sheet>
    );
}

/** How many of a run's results the sheet lists; the rest are in Companies. */
const RESULTS_SHOWN = 8;

/**
 * What this run found, as this run scored it: kept per run, so a later run
 * rescoring the same companies does not change what this one reported.
 */
function RunResults({ runId }: { runId: string }) {
    const t = useTranslations("growth.prospects.runSheet");
    const res = useResource(`run-results:${runId}`, () => prospectsApi.runResults(runId), {
        keepAcrossMounts: true,
    });
    const results = res.data?.results ?? [];
    if (res.loading || results.length === 0) return null;
    return (
        <section className="border-line mt-4 border-t pt-3">
            <h3 className="text-ink-2 mb-2 text-xs font-medium">
                {t("results", { count: results.length })}
            </h3>
            <ul className="grid gap-2">
                {results.slice(0, RESULTS_SHOWN).map(r => (
                    <ResultRow key={r.companyId} result={r} />
                ))}
            </ul>
            {results.length > RESULTS_SHOWN && (
                <p className="text-ink-3 mt-2 text-xs">
                    {t("resultsMore", { count: results.length - RESULTS_SHOWN })}
                </p>
            )}
        </section>
    );
}

function ResultRow({ result }: { result: RunResultDto }) {
    const t = useTranslations("growth.prospects.runSheet");
    return (
        <li className="flex items-start justify-between gap-3 text-[13px]">
            <div className="min-w-0">
                <p className="text-ink truncate font-medium">{result.name}</p>
                <p className="text-ink-3 line-clamp-1 text-xs">
                    {result.ruledOut
                        ? t("ruledOutWhy", { reason: result.ruledOut })
                        : (result.why ?? result.domain ?? "")}
                </p>
            </div>
            {result.ruledOut ? (
                <span className="border-line text-ink-3 shrink-0 rounded border px-1.5 py-px text-[11px]">
                    {t("ruledOut")}
                </span>
            ) : (
                <FitMeter value={result.fit} className="shrink-0" />
            )}
        </li>
    );
}
