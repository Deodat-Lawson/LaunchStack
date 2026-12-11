"use client";

import { Check, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import { Progress } from "~/components/ui/progress";
import { useErrorText } from "~/lib/tools/errorText";

import { runIsLive, useAccelerators } from "../_lib/context";

/** Error codes a scoring run reports that have their own words; others read as a plain failure. */
const KNOWN_FAILURES = {
    access_revoked: "failure.accessRevoked",
    profile_required: "failure.profileRequired",
    invalid_programs: "failure.invalidPrograms",
    nothing_scored: "failure.nothingScored",
    provider_unavailable: "failure.providerUnavailable",
} as const;

export function RunStatus() {
    const t = useTranslations("accelerators.run");
    const errorText = useErrorText();
    const ts = useTranslations("accelerators.scoring");
    const { activeRun: run, pollError, resumePolling } = useAccelerators();
    if (!run && !pollError) return null;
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
                        {run.progress.total > 0 && (
                            <span className="text-ink-3 text-xs tabular-nums">
                                {t("progress", run.progress)}
                            </span>
                        )}
                    </div>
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
