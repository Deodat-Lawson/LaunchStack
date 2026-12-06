"use client";

import { History } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { useCopyText } from "~/lib/tools/copyText";
import { useResource } from "~/lib/tools/useResource";
import { proposalsApi } from "../api";
import { useProposals } from "../_lib/context";

export function RunHistory() {
    const { openHistory } = useProposals();
    const t = useTranslations("proposals.reviewGate");
    return (
        <Button
            variant="ghost"
            size="icon"
            aria-label={t("history")}
            title={t("history")}
            onClick={openHistory}
        >
            <History className="size-4" />
        </Button>
    );
}

export function RunHistoryList() {
    const { trackRun } = useProposals();
    const history = useResource("proposals:recent-runs", () => proposalsApi.runs());
    const t = useTranslations("proposals.reviewGate");
    const kind = useTranslations("proposals.runKind");
    const format = useFormatter();
    const say = useCopyText();
    return (
        <div className="grid gap-1 px-6 pb-6">
            {history.loading && <Skeleton className="h-10 w-full" />}
            {history.error && (
                <p role="alert" className="text-danger text-sm">
                    {t("historyError")}
                </p>
            )}
            {history.data?.runs.length === 0 && <p className="text-ink-3 text-sm">{t("empty")}</p>}
            {history.data?.runs.map(run => (
                <Button
                    key={run.id}
                    data-run-id={run.id}
                    variant="ghost"
                    className="h-auto min-w-0 justify-start whitespace-normal py-2 text-left"
                    onClick={() => trackRun(run)}
                >
                    <span className="grid min-w-0 gap-0.5">
                        <span>
                            {kind(run.kind)}
                            {run.status === "waiting" && ` · ${t("waiting")}`}
                        </span>
                        <span className="text-ink-3 text-xs">
                            {format.dateTime(new Date(run.startedAt), {
                                month: "short",
                                day: "numeric",
                                hour: "numeric",
                                minute: "2-digit",
                            })}
                            {run.headline && ` · ${say(run.headlineCopy, run.headline)}`}
                        </span>
                    </span>
                </Button>
            ))}
        </div>
    );
}
