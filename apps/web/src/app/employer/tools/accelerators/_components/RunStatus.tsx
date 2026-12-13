"use client";

import { Check, ChevronDown, CircleAlert, CircleMinus, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { Progress } from "~/components/ui/progress";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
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

const GAP_STATES: RunProgramProgress["state"][] = ["not_assessed", "failed"];
const PROGRAM_ORDER: Record<RunProgramProgress["state"], number> = {
    scoring: 0,
    queued: 1,
    scored: 2,
    not_assessed: 2,
    failed: 2,
};

function RunProgramRow({
    program,
    cancelled,
}: {
    program: RunProgramProgress;
    cancelled: boolean;
}) {
    const t = useTranslations("accelerators.run");
    const fit = useTranslations("accelerators.fit");
    return (
        <li
            className={cn(
                "flex min-h-10 items-center justify-between gap-3 px-2 py-1 text-sm",
                program.state === "scoring" && "text-brand-ink"
            )}
        >
            <ToolLink
                className="min-w-0 break-words hover:underline"
                href={programPath(program.programId)}
            >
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
                            : program.state === "failed" && !cancelled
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
                    {t(cancelled && program.state === "failed" ? "notScored" : program.state)}
                </span>
            )}
        </li>
    );
}

interface ProgramFilter {
    state: string;
    query: string;
}

function RunProgramList({
    programs,
    cancelled,
    filter,
    onChange,
}: {
    programs: RunProgramProgress[];
    cancelled: boolean;
    filter: ProgramFilter;
    onChange: (filter: ProgramFilter) => void;
}) {
    const t = useTranslations("accelerators");
    const showFilters = !cancelled || programs.length > 5;
    const search = filter.query.trim().toLowerCase();
    const matches = programs
        .filter(program => {
            const state = GAP_STATES.includes(program.state) ? "gaps" : program.state;
            return (
                (filter.state === "all" || filter.state === state) &&
                (!search || program.name.toLowerCase().includes(search))
            );
        })
        .sort((a, b) => PROGRAM_ORDER[a.state] - PROGRAM_ORDER[b.state]);
    return (
        <>
            {showFilters && (
                <div className="flex w-full flex-wrap gap-2">
                    <Input
                        type="search"
                        className="h-8 min-w-0 flex-1"
                        aria-label={t("run.search")}
                        placeholder={t("discovery.search")}
                        value={filter.query}
                        onChange={event => onChange({ ...filter, query: event.target.value })}
                    />
                    <Select
                        value={filter.state}
                        onValueChange={state => onChange({ ...filter, state })}
                    >
                        <SelectTrigger
                            size="sm"
                            className="w-auto max-w-full"
                            aria-label={t("run.filter")}
                        >
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">{t("recommended.allPrograms")}</SelectItem>
                            {!cancelled && (
                                <SelectItem value="scoring">{t("run.scoring")}</SelectItem>
                            )}
                            {!cancelled && (
                                <SelectItem value="queued">{t("run.queued")}</SelectItem>
                            )}
                            <SelectItem value="scored">{t("run.scored")}</SelectItem>
                            <SelectItem value="gaps">
                                {t(cancelled ? "run.notScored" : "run.gaps")}
                            </SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            )}
            {matches.length ? (
                <ul className="max-h-64 w-full overflow-y-auto">
                    {matches.map(program => (
                        <RunProgramRow
                            key={program.programId}
                            program={program}
                            cancelled={cancelled}
                        />
                    ))}
                </ul>
            ) : (
                <p className="text-ink-3 w-full py-2 text-sm">{t("discovery.noResultsTitle")}</p>
            )}
            {showFilters && (
                <span role="status" className="text-ink-3 text-xs tabular-nums">
                    {t("discovery.results", { count: matches.length, total: programs.length })}
                </span>
            )}
        </>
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
    const [filter, setFilter] = useState<ProgramFilter | null>(null);
    const live = run !== null && runIsLive(run);
    const cancelled = run?.status === "cancelled";
    const autoDismiss =
        run?.status === "completed" && pollError == null && !hovered && !focused && !filter;
    useEffect(() => {
        if (!autoDismiss) return;
        const timer = window.setTimeout(dismissRun, RUN_AUTO_DISMISS_MS);
        return () => window.clearTimeout(timer);
    }, [autoDismiss, dismissRun, run?.id]);
    if (!run && !pollError) return null;
    // Progress counts every outcome, including programs stopped by cancellation.
    const gaps =
        run?.programProgress.filter(program => GAP_STATES.includes(program.state)).length ?? 0;
    const canCancel = live && home?.canEdit;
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
        run?.status === "failed"
            ? (KNOWN_FAILURES[run.errorCode as keyof typeof KNOWN_FAILURES] ?? "failure.generic")
            : null;
    return (
        <section
            className="border-line bg-panel space-y-3 rounded-xl border px-4 py-3 [container-type:inline-size]"
            onPointerEnter={() => setHovered(true)}
            onPointerLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
            }}
        >
            {run && (
                <Collapsible
                    open={filter !== null}
                    onOpenChange={open => setFilter(open ? { state: "all", query: "" } : null)}
                    className="space-y-3"
                >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                        <div className="flex items-center gap-2 font-medium" role="status">
                            {live ? (
                                <Loader2 className="text-brand size-4 animate-spin motion-reduce:animate-none" />
                            ) : cancelled ? (
                                <CircleMinus className="text-ink-3 size-4" />
                            ) : run.status === "completed" || run.status === "partial" ? (
                                <Check className="text-success size-4" />
                            ) : (
                                <X className="text-danger size-4" />
                            )}
                            <span>{t(run.status)}</span>
                        </div>
                        {live && run.progress.total > 0 && (
                            <Progress
                                className="bg-line @max-md:order-last @max-md:flex-none h-1.5 flex-1"
                                value={Math.round((run.progress.done / run.progress.total) * 100)}
                                aria-label={t("progress", run.progress)}
                            />
                        )}
                        {run.progress.total > 0 && !failure && (
                            <span aria-live="polite" className="text-ink-3 text-xs tabular-nums">
                                {cancelled
                                    ? t("saved", {
                                          count: run.progress.done - gaps,
                                          total: run.progress.total,
                                      })
                                    : t("count", run.progress)}
                            </span>
                        )}
                        <div className="ml-auto flex items-center gap-1">
                            {!cancelled && gaps > 0 && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="text-warn-ink gap-1 px-2 text-xs"
                                    aria-pressed={filter?.state === "gaps"}
                                    onClick={() =>
                                        setFilter(
                                            filter?.state === "gaps"
                                                ? null
                                                : { state: "gaps", query: "" }
                                        )
                                    }
                                >
                                    <CircleAlert />
                                    {t("gapCount", { count: gaps })}
                                </Button>
                            )}
                            {(run.programProgress.length > 0 || canCancel) && (
                                <CollapsibleTrigger asChild>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="text-brand-ink group gap-1 px-2 text-xs"
                                    >
                                        {t(filter ? "hide" : "details")}
                                        <ChevronDown className="group-data-[state=open]:rotate-180" />
                                    </Button>
                                </CollapsibleTrigger>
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
                    {run.summary && run.status !== "completed" && !cancelled && (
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
                    {live && cancelError != null && (
                        <p role="alert" className="text-danger text-sm">
                            {errorText(cancelError, t("cancelFailed"))}
                        </p>
                    )}
                    <CollapsibleContent>
                        <div className="border-line flex flex-wrap items-center gap-2 border-t pt-3">
                            {filter && run.programProgress.length > 0 && (
                                <RunProgramList
                                    programs={run.programProgress}
                                    cancelled={cancelled}
                                    filter={filter}
                                    onChange={setFilter}
                                />
                            )}
                            {canCancel && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="ml-auto flex"
                                    disabled={cancelling}
                                    onClick={() => void cancel()}
                                >
                                    {cancelling ? t("cancelling") : t("cancel")}
                                </Button>
                            )}
                        </div>
                    </CollapsibleContent>
                </Collapsible>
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
