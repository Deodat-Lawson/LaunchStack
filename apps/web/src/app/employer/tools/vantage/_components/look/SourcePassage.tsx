"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Building2, ChevronDown, ChevronUp, FileText, Star } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

import { weeklyReviewApi, type WeeklyReviewEvidenceDto } from "../../api";
import { useWeeklyReviewErrorText } from "../../_lib/weekly-review-errors";

const PURPOSE_KEY = {
    "company-architecture": "company-architecture",
    "workspace-required": "workspace-required",
    "personal-star": "personal-star",
    retrieved: "internal-retrieval",
} as const;

/**
 * The exact passage a brief used, opened under the sentence that cites it:
 * the document, its version and why it was read; the passage itself; the
 * scope note; and, folded, the reference and hash that pin it.
 */
export function SourcePassage({
    reportId,
    reference,
    className,
}: {
    reportId: string;
    reference: string;
    className?: string;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const tl = useTranslations("vantage.look.source");
    const errorText = useWeeklyReviewErrorText();
    const [result, setResult] = useState<{
        key: string;
        evidence?: WeeklyReviewEvidenceDto;
        error?: unknown;
    } | null>(null);
    const [details, setDetails] = useState(false);
    const key = `${reportId}\n${reference}`;

    useEffect(() => {
        let active = true;
        weeklyReviewApi
            .evidence(reportId, reference)
            .then(evidence => {
                if (active) setResult({ key, evidence });
            })
            .catch(error => {
                if (active) setResult({ key, error });
            });
        return () => {
            active = false;
        };
    }, [key, reportId, reference]);

    const current = result?.key === key ? result : null;
    const evidence = current?.evidence;
    const purposeKey = evidence
        ? PURPOSE_KEY[evidence.purpose as keyof typeof PURPOSE_KEY]
        : undefined;
    const Icon =
        evidence?.purpose === "personal-star"
            ? Star
            : evidence?.purpose === "company-architecture"
              ? Building2
              : FileText;

    return (
        <div
            className={cn(
                "border-line bg-panel mt-2 rounded-[10px] border px-3.5 py-3 text-[14px] leading-[21px]",
                className
            )}
        >
            {current?.error ? (
                <p role="alert" className="text-danger-ink text-[13px]">
                    {errorText(current.error)}
                </p>
            ) : evidence ? (
                <>
                    <p className="text-ink-3 flex items-start gap-1.5 text-[12px] leading-[17px]">
                        <Icon aria-hidden="true" className="mt-px size-3 shrink-0" />
                        <span>
                            {tl("passageMeta", {
                                title: evidence.title,
                                version: String(evidence.version),
                                purpose: purposeKey
                                    ? t(`founder.purpose.${purposeKey}`)
                                    : t("founder.purposeOther"),
                            })}
                        </span>
                    </p>
                    <blockquote className="border-line text-ink mt-2 whitespace-pre-wrap break-words border-l-2 pl-3">
                        {tl("quoted", { text: evidence.text })}
                    </blockquote>
                    {evidence.scope ? (
                        <p className="text-ink-2 mt-2 text-[13px] leading-[19px]">
                            {evidence.scope.topicExcerpt
                                ? t("founder.topicExcerptQualification")
                                : evidence.scope.coverage.qualification}
                        </p>
                    ) : null}
                    <Button
                        type="button"
                        variant="ghost"
                        aria-expanded={details}
                        onClick={() => setDetails(open => !open)}
                        className="text-ink-2 hover:bg-line-2 hover:text-ink dark:hover:bg-line-2 @max-sm:h-10 -ml-1.5 mt-1.5 h-7 gap-1 px-1.5 text-[13px] font-medium has-[>svg]:px-1.5"
                    >
                        {details ? (
                            <ChevronUp aria-hidden="true" className="size-3.5" />
                        ) : (
                            <ChevronDown aria-hidden="true" className="size-3.5" />
                        )}
                        {t("founder.technicalDetails")}
                    </Button>
                    {details ? (
                        <div className="text-ink-3 mt-1 space-y-1 text-[12px] leading-[17px]">
                            <p>
                                {tl.rich("technical", {
                                    ref: evidence.ref,
                                    hash: evidence.hash,
                                    mono: chunk => (
                                        <span className="text-ink-2 break-all font-mono">
                                            {chunk}
                                        </span>
                                    ),
                                })}
                            </p>
                            {evidence.scope ? (
                                <pre className="bg-panel-2 text-ink-2 overflow-auto rounded-md p-2 font-mono text-[12px]">
                                    {JSON.stringify(evidence.scope, null, 2)}
                                </pre>
                            ) : null}
                        </div>
                    ) : null}
                </>
            ) : (
                <div role="status" aria-label={t("loadingEvidence")} className="space-y-2">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-16 w-full" />
                </div>
            )}
        </div>
    );
}
