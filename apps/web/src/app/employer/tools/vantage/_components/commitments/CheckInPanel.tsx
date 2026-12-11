"use client";

import { RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { useErrorText } from "~/lib/tools/errorText";

import { vantageApi, type CommitmentDto, type VantageCommitmentStatus } from "../../api";
import { OutcomeField, SettleChoice, type Settle } from "./checkInParts";

/**
 * Check in on a commitment, or change how a settled one ended, in place
 * under its row. Open: pick Done, Missed or Dropped, then say what was
 * learned. Settled: the current answer is chosen already; change it, edit
 * what was learned, or Reopen. Every write carries the version the row was
 * read at, so an answer given elsewhere in the meantime is not overwritten.
 */
export function CheckInPanel({
    id,
    commitment,
    onSaved,
    onClose,
}: {
    id: string;
    commitment: CommitmentDto;
    /** After a save or a reopen: re-read the ledger. */
    onSaved: () => void;
    /** Cancel or Escape: close without writing. */
    onClose: () => void;
}) {
    const t = useTranslations("vantage.checkIn");
    const tw = useTranslations("vantage.weekSuggestions");
    const tx = useTranslations("vantage.capture.commitments");
    const tc = useTranslations("common");
    const errorText = useErrorText();
    const settled = commitment.status !== "open";
    const questionId = useId();
    const outcomeId = useId();
    const [status, setStatus] = useState<Settle | null>(
        commitment.status === "open" ? null : commitment.status
    );
    const [outcome, setOutcome] = useState(commitment.outcome ?? "");
    const [busy, setBusy] = useState(false);
    const ref = useRef<HTMLDivElement>(null);

    // Opening the panel moves focus to the choice, the first thing to answer.
    useEffect(() => {
        const root = ref.current;
        const radio =
            root?.querySelector<HTMLElement>('[role="radio"][data-state="on"]') ??
            root?.querySelector<HTMLElement>('[role="radio"]');
        radio?.focus();
    }, []);

    const changed =
        status !== null &&
        (status !== commitment.status || outcome.trim() !== (commitment.outcome ?? "").trim());
    const canSave = !busy && status !== null && outcome.trim() !== "" && (!settled || changed);

    const send = async (next: VantageCommitmentStatus) => {
        if (next !== "open" && !outcome.trim()) return;
        setBusy(true);
        try {
            await vantageApi.patchCommitment(commitment.id, {
                expectedContentVersion: commitment.contentVersion,
                status: next,
                outcome: outcome.trim() || null,
            });
            toast(t(`toast.${next}`));
            onSaved();
        } catch (e) {
            toast.error(errorText(e, t("saveError")));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            id={id}
            ref={ref}
            role="group"
            aria-label={tw("checkInLabel", { title: commitment.title })}
            onKeyDown={e => {
                if (e.key === "Escape") {
                    e.stopPropagation();
                    onClose();
                }
            }}
            className="border-line bg-panel shadow-2 @max-sm:mx-0 @max-sm:mb-0 @max-sm:mt-3 @max-sm:max-w-none @max-sm:rounded-none @max-sm:border-x-0 @max-sm:border-b-0 @max-sm:border-line-2 @max-sm:px-0 @max-sm:pb-0 @max-sm:pt-3 @max-sm:shadow-none col-span-full mx-[18px] mb-3.5 flex max-w-[680px] flex-col gap-3 rounded-xl border px-[18px] py-3.5"
        >
            <p id={questionId} className="text-ink-2 text-[13px] leading-[19px]">
                {commitment.test
                    ? t("wasResolved", { test: commitment.test })
                    : tx("panel.didItHappen")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
                <SettleChoice
                    value={status}
                    onChange={setStatus}
                    labelledBy={questionId}
                    disabled={busy}
                />
                {settled ? (
                    <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => void send("open")}
                        className="text-ink-2 @max-sm:h-10"
                    >
                        <RotateCcw aria-hidden="true" />
                        {t("reopen")}
                    </Button>
                ) : null}
            </div>
            {status ? (
                <OutcomeField
                    id={outcomeId}
                    status={status}
                    value={outcome}
                    onChange={setOutcome}
                    disabled={busy}
                />
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    variant="outline"
                    size="sm"
                    disabled={!canSave}
                    onClick={() => status && void send(status)}
                    className="@max-sm:h-10"
                >
                    {settled ? tc("actions.save") : t("save")}
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={onClose}
                    className="text-ink-2 @max-sm:h-10"
                >
                    {tc("actions.cancel")}
                </Button>
            </div>
        </div>
    );
}
