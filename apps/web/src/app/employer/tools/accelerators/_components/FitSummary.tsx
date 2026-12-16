"use client";

import { CheckCircle2, CircleHelp, ThumbsUp, TriangleAlert, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import type { ProgramFit } from "@launchstack/pipelines/accelerators/fit";

import { cn } from "~/lib/utils";

import { fitHighlights } from "../_lib/fit-summary";

const ELIGIBILITY = {
    eligible: { icon: CheckCircle2, tone: "text-success-ink" },
    unknown: { icon: CircleHelp, tone: "text-ink-2" },
    ineligible: { icon: XCircle, tone: "text-danger-ink" },
} as const;

/**
 * What the fit turns on, in words: whether the company can apply at all (and
 * why that is open, when it is), the area it fits best, and the one holding it
 * back. Eligibility leads because it can rule a Program out whatever the score.
 */
export function FitSummary({ fit }: { fit: ProgramFit }) {
    const t = useTranslations("accelerators.fitSummary");
    const td = useTranslations("accelerators.dimensions");
    const { status } = fit.eligibility;
    // A demoted verdict's note is the model's unconfirmed claim, not a reason.
    const note = fit.eligibility.demotedFrom
        ? td("eligibility.unconfirmedIneligible")
        : fit.eligibility.note;
    const { icon: Icon, tone } = ELIGIBILITY[status];
    const { strongest, weakest } = fitHighlights(fit);
    return (
        <div className="space-y-2.5">
            <div className="flex gap-2">
                <Icon className={cn("mt-0.5 size-3.5 shrink-0", tone)} aria-hidden />
                <p className="min-w-0 text-xs leading-relaxed">
                    <span className={cn("font-medium", tone)}>{td(`eligibility.${status}`)}</span>
                    {status !== "eligible" && note.trim() && (
                        <span className="text-ink-3"> · {note.trim()}</span>
                    )}
                </p>
            </div>
            {strongest && status !== "ineligible" && (
                <Highlight
                    icon={<ThumbsUp className="text-success-ink mt-0.5 size-3.5 shrink-0" />}
                    label={t("fits", { area: td(`names.${strongest.key}`) })}
                    note={strongest.note}
                />
            )}
            {weakest && (
                <Highlight
                    icon={<TriangleAlert className="text-warn-ink mt-0.5 size-3.5 shrink-0" />}
                    label={t("holdsBack", { area: td(`names.${weakest.key}`) })}
                    note={weakest.note}
                />
            )}
        </div>
    );
}

function Highlight({ icon, label, note }: { icon: ReactNode; label: string; note: string }) {
    return (
        <div className="flex gap-2">
            <span aria-hidden>{icon}</span>
            <p className="min-w-0 text-xs leading-relaxed">
                <span className="text-ink font-medium">{label}</span>
                <span className="text-ink-2"> · {note}</span>
            </p>
        </div>
    );
}
