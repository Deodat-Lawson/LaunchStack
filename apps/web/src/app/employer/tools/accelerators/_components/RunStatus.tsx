"use client";

import { Check, ChevronDown, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Progress } from "~/components/ui/progress";
import { useErrorText } from "~/lib/tools/errorText";
import { cn } from "~/lib/utils";

import type { RunProgramProgress } from "../api";
import { runIsLive, useAccelerators } from "../_lib/context";
import { programPath } from "../_lib/screens";
import { ScoreRing } from "./ProgramFacts";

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

/** How long a clean "Completed" stays before it clears itself. */
export const RUN_AUTO_DISMISS_MS = 8_000;

const VISIBLE_PROGRAMS = 5;
const PROGRAM_ORDER: Record<RunProgramProgress["state"], number> = {
    scoring: 0,
    queued: 1,
    scored: 2,
    not_assessed: 2,
    failed: 2,
};

function RunProgramRow({ program }: { program: RunProgramProgress }) {
    const t = useTranslations("accelerators.run");
    const fit = useTranslations("accelerators.fit");
    return (
        <li
            className={cn(
                "flex min-h-10 items-center justify-between gap-3 rounded-md px-2 py-1 text-sm",
                program.state === "scoring" && "bg-brand-soft text-brand-ink"
            )}
        >
            <ToolLink className="min-w-0 hover:underline" href={programPath(program.programId)}>
                {program.name}
            </ToolLink>
            {program.state === "scored" ? (
                <ScoreRing
                    score={program.score}
                    label={
                        program.score === null
                            ? t("scoreUnavailable")
                            : fit("score", { score: program.score })
                    }
                    size="xs"
                />
            ) : (
                <span
                    className={cn(
                        "flex shrink-0 items-center gap-1.5 text-xs",
                        program.state === "scoring"
                            ? "font-medium"
                            : program.state === "failed"
                              ? "text-danger"
                              : "text-ink-3"
                    )}
                >
                    {program.state === "scoring" && (
                        <Loader2
                            aria-hidden="true"
                            className="size-3.5 animate-spin motion-reduce:animate-none"
                        />
                    )}
                    {t(program.state)}
                </span>
            )}
        </li>
    );
}

function RunProgramList({ programs }: { programs: RunProgramProgress[] }) {
    const t = useTranslations("accelerators.run");
    const ordered = [...programs].sort((a, b) => PROGRAM_ORDER[a.state] - PROGRAM_ORDER[b.state]);
    const remaining = ordered.length - VISIBLE_PROGRAMS;
    return (
        <Collapsible>
            <ul className="divide-line divide-y">
                {ordered.slice(0, VISIBLE_PROGRAMS).map(program => (
                    <RunProgramRow key={program.programId} program={program} />
                ))}
            </ul>
            {remaining > 0 && (
                <>
                    <CollapsibleTrigger asChild>
                        <Button type="button" variant="ghost" size="sm" className="group mt-1">
                            {t("morePrograms", { count: remaining })}
                            <ChevronDown className="group-data-[state=open]:rotate-180" />
                        </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                        <ul className="divide-line max-h-64 divide-y overflow-y-auto">
                            {ordered.slice(VISIBLE_PROGRAMS).map(program => (
                                <RunProgramRow key={program.programId} program={program} />
                            ))}
                        </ul>
                    </CollapsibleContent>
                </>
            )}
        </Collapsible>
    );
}

/**
 * The current scoring run. A settled run can be dismissed; a clean completion
 * also clears itself after a few seconds, unless the pointer or focus is on it.
 * Gaps and failures stay until dismissed, since they say what was not scored.
 */
export function RunStatus() {
    const t = useTranslations("accelerators.run");
    const errorText = useErrorText();
    const ts = useTranslations("accelerators.scoring");
    const {
        activeRun: run,
        pollError,
        resumePolling,
        dismissRun,
        cancelRun,
        home,
    } = useAccelerators();
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    const [cancelling, setCancelling] = useState(false);
    const [cancelError, setCancelError] = useState<unknown>(null);
    const live = run !== null && runIsLive(run);
    const autoDismiss = run?.status === "completed" && pollError == null && !hovered && !focused;
    useEffect(() => {
        if (!autoDismiss) return;
        const timer = window.setTimeout(dismissRun, RUN_AUTO_DISMISS_MS);
        return () => window.clearTimeout(timer);
    }, [autoDismiss, dismissRun, run?.id]);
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
    const failure =
        run && (run.status === "failed" || run.status === "cancelled")
            ? (KNOWN_FAILURES[run.errorCode as keyof typeof KNOWN_FAILURES] ??
              (run.status === "cancelled" ? "failure.cancelled" : "failure.generic"))
            : null;
    return (
        <section
            aria-live="polite"
            className="border-line bg-panel space-y-3 rounded-xl border p-4"
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
            }}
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
                            {!live && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="-my-1 -mr-2 size-7"
                                    aria-label={t("dismiss")}
                                    onClick={dismissRun}
                                >
                                    <X className="size-4" />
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
                    {run.programProgress.length > 0 && (
                        <RunProgramList key={run.id} programs={run.programProgress} />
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
