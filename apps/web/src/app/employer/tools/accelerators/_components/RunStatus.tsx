"use client";

import { Check, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Progress } from "~/components/ui/progress";
import { useErrorText } from "~/lib/tools/errorText";

import { runIsLive, useAccelerators } from "../_lib/context";

/**
 * Error codes a scoring run reports, with their words: the workflow's own refusals
 * and the scheduler's. Any other code reads as a plain failure.
 */
const KNOWN_FAILURES = {
    access_revoked: "failure.accessRevoked",
    profile_required: "failure.profileRequired",
    invalid_programs: "failure.invalidPrograms",
    invalid_input: "failure.invalidPrograms",
    nothing_scored: "failure.nothingScored",
    never_started: "failure.neverStarted",
    deadline_exceeded: "failure.timedOut",
    phase_time_limit: "failure.timedOut",
    model_unavailable: "failure.modelUnavailable",
    provider_unavailable: "failure.providerUnavailable",
    output_invalid: "failure.outputInvalid",
    worker_unreachable: "failure.workerUnreachable",
    attempts_exhausted: "failure.attemptsExhausted",
    cancelled: "failure.cancelled",
    run_cancelled: "failure.cancelled",
} as const;

export function RunStatus() {
    const t = useTranslations("accelerators.run");
    const errorText = useErrorText();
    const ts = useTranslations("accelerators.scoring");
    const { activeRun: run, pollError, resumePolling, cancelRun, home } = useAccelerators();
    const [cancelling, setCancelling] = useState(false);
    const [cancelError, setCancelError] = useState<unknown>(null);
    if (!run && !pollError) return null;
    const cancel = async () => {
        setCancelling(true);
        setCancelError(null);
        try {
            await cancelRun();
        } catch (failure) {
            setCancelError(failure);
        } finally {
            setCancelling(false);
        }
    };
    const live = run !== null && runIsLive(run);
    const failure =
        run && (run.status === "failed" || run.status === "cancelled")
            ? (KNOWN_FAILURES[run.errorCode as keyof typeof KNOWN_FAILURES] ??
              (run.status === "cancelled" ? "failure.cancelled" : "failure.generic"))
            : null;
    return (
        <section
            aria-live="polite"
            className="border-line bg-panel space-y-3 rounded-xl border p-4"
        >
            {run && (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <div className="flex items-center gap-2 font-medium">
                            {live ? (
                                <Loader2 className="text-brand size-4 animate-spin motion-reduce:animate-none" />
                            ) : run.status === "completed" || run.status === "partial" ? (
                                <Check className="text-success size-4" />
                            ) : (
                                <X className="text-danger size-4" />
                            )}
                            <span>{t("programs", { count: run.programs })}</span>
                            <span className="text-ink-3 font-normal">{t(run.status)}</span>
                        </div>
                        <div className="flex items-center gap-2">
                            {run.progress.total > 0 && (
                                <span className="text-ink-3 text-xs tabular-nums">
                                    {t("progress", run.progress)}
                                </span>
                            )}
                            {live && home?.canEdit && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    disabled={cancelling}
                                    onClick={() => void cancel()}
                                >
                                    {cancelling ? t("cancelling") : t("cancel")}
                                </Button>
                            )}
                        </div>
                    </div>
                    {run.status === "queued" && (
                        <p className="text-ink-3 text-xs">{t("queuedHint")}</p>
                    )}
                    {live && run.progress.total > 0 && (
                        <Progress
                            value={Math.round((run.progress.done / run.progress.total) * 100)}
                            aria-label={t("progress", run.progress)}
                        />
                    )}
                    {run.summary && (
                        <p className="text-ink-2 text-sm">
                            {ts("summary", { scored: run.summary.scored })}
                            {run.summary.notAssessed
                                ? ` ${ts("notAssessed", { count: run.summary.notAssessed })}`
                                : null}
                            {run.summary.unscored
                                ? ` ${ts("unscored", { count: run.summary.unscored })}`
                                : null}
                        </p>
                    )}
                    {failure && (
                        <p role="alert" className="text-danger text-sm">
                            {t(failure)}
                        </p>
                    )}
                    {cancelError != null && (
                        <p role="alert" className="text-danger text-sm">
                            {errorText(cancelError, t("cancelFailed"))}
                        </p>
                    )}
                </>
            )}
            {pollError != null && (
                <div
                    role="alert"
                    className="text-danger flex flex-wrap items-center justify-between gap-2 text-sm"
                >
                    <span>{errorText(pollError, t("pollFailed"))}</span>
                    <Button type="button" variant="outline" size="sm" onClick={resumePolling}>
                        {t("resume")}
                    </Button>
                </div>
            )}
        </section>
    );
}
