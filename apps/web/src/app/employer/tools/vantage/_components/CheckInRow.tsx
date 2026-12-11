"use client";

import { useTranslations } from "next-intl";

import type { CommitmentDto, VantageCommitmentStatus } from "../api";
import { todayIso } from "../_lib/format";
import { StatusWord, type Tone } from "./Primitives";

export const COMMITMENT_TONE: Record<VantageCommitmentStatus, Tone> = {
    open: "neutral",
    done: "success",
    missed: "danger",
    dropped: "quiet",
};

/** A commitment's status in one word: late when it is open past its due date. Triage shows it. */
export function CommitmentStatus({ commitment }: { commitment: CommitmentDto }) {
    const t = useTranslations("vantage.checkIn");
    const late = commitment.status === "open" && commitment.dueOn < todayIso();
    return (
        <StatusWord tone={late ? "warn" : COMMITMENT_TONE[commitment.status]}>
            {late ? t("status.late") : t(`status.${commitment.status}`)}
        </StatusWord>
    );
}
