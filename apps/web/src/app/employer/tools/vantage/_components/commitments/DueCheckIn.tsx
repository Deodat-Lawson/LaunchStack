"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { useErrorText } from "~/lib/tools/errorText";
import { cn } from "~/lib/utils";

import { vantageApi, type CommitmentDto } from "../../api";
import { daysUntil, todayIso, useVantageFormat } from "../../_lib/format";
import { OutcomeField, SettleChoice, type Settle } from "./checkInParts";

/**
 * A promise that is late or due within two days, asked as a question above
 * the timeline: "Did “…” happen?", with Done / Missed / Dropped on the card.
 * Picking one asks what was learned; nothing is written until Save, and
 * Cancel leaves the promise as it was. The write carries the version the
 * card was read at; the screen re-reads once it lands.
 */
export function DueCheckIn({
    commitment,
    late,
    className,
}: {
    commitment: CommitmentDto;
    late: boolean;
    className?: string;
}) {
    const t = useTranslations("vantage.weekSuggestions");
    const tc = useTranslations("vantage.checkIn");
    const tx = useTranslations("vantage.capture.commitments");
    const common = useTranslations("common");
    const fmt = useVantageFormat();
    const errorText = useErrorText();
    const questionId = useId();
    const outcomeId = useId();
    const [status, setStatus] = useState<Settle | null>(null);
    const [outcome, setOutcome] = useState(commitment.outcome ?? "");
    const [busy, setBusy] = useState(false);

    const days = daysUntil(commitment.dueOn, todayIso());
    const date = fmt.date(commitment.dueOn);
    const due = late
        ? tx("due.late", { date, days: -days })
        : tx("due.ahead", { date, days: Math.max(0, days) });
    const sep = tx("separator");
    const topic = commitment.topicTitle?.trim() ?? "";

    const save = async () => {
        if (!status || !outcome.trim()) return;
        setBusy(true);
        try {
            await vantageApi.patchCommitment(commitment.id, {
                expectedContentVersion: commitment.contentVersion,
                status,
                outcome: outcome.trim(),
            });
            toast(tc(`toast.${status}`));
            setStatus(null);
            // Whichever screen shows this card re-reads (see useOneClick).
            window.dispatchEvent(new Event("vantage:changed"));
        } catch (e) {
            toast.error(errorText(e, tc("saveError")));
        } finally {
            setBusy(false);
        }
    };

    const cancel = () => {
        setStatus(null);
        setOutcome(commitment.outcome ?? "");
    };

    return (
        <article
            aria-label={t("checkInLabel", { title: commitment.title })}
            className={cn(
                "bg-panel @max-sm:px-4 rounded-xl border px-[18px] py-3.5",
                late ? "border-warn" : "border-line",
                className
            )}
        >
            <div className="@max-sm:flex-col @max-sm:items-stretch flex items-start justify-between gap-x-6 gap-y-3">
                <div className="min-w-0">
                    <p id={questionId} className="text-ink text-[16px] font-medium leading-6">
                        {t("didItHappen", { title: commitment.title })}
                    </p>
                    <p className="text-ink-2 mt-0.5 text-[13px] leading-[19px]">
                        {commitment.owner}
                        {sep}
                        <span className={cn(late && "text-warn-ink")}>{due}</span>
                        {topic ? (
                            <>
                                {sep}
                                {tx("meta.from", { topic })}
                            </>
                        ) : null}
                        {commitment.test ? (
                            <>
                                {sep}
                                {tx("meta.settledBy", { test: commitment.test })}
                            </>
                        ) : null}
                    </p>
                </div>
                <SettleChoice
                    value={status}
                    onChange={setStatus}
                    labelledBy={questionId}
                    disabled={busy}
                />
            </div>
            {status ? (
                <div className="mt-3.5 flex flex-col gap-3">
                    <OutcomeField
                        id={outcomeId}
                        status={status}
                        value={outcome}
                        onChange={setOutcome}
                        disabled={busy}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            size="sm"
                            disabled={busy || !outcome.trim()}
                            onClick={() => void save()}
                            className="@max-sm:h-10"
                        >
                            {tc("save")}
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={cancel}
                            className="text-ink-2 @max-sm:h-10"
                        >
                            {common("actions.cancel")}
                        </Button>
                    </div>
                </div>
            ) : null}
        </article>
    );
}
