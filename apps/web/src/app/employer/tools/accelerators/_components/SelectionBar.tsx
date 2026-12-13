"use client";

import { Loader2, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";

import { MAX_PROGRAMS_PER_RUN } from "@launchstack/pipelines/accelerators/fit";

import { Button } from "~/components/ui/button";
import { useErrorText } from "~/lib/tools/errorText";

import { useAccelerators } from "../_lib/context";
import { useProgramSelection } from "../_lib/selection";

/**
 * Pinned to the bottom of the list while Programs are picked by hand: how many,
 * Clear, and Score. Picks whose saved result is still current are skipped, as
 * everywhere else; when every pick is current, the button re-scores them.
 */
export function SelectionBar() {
    const t = useTranslations("accelerators");
    const errorText = useErrorText();
    const { home, runBusy, match } = useAccelerators();
    const { selecting, selected, full, clear, setSelecting } = useProgramSelection();
    const [pending, setPending] = useState(false);
    const pendingRef = useRef(false);
    const [failure, setFailure] = useState<unknown>(null);
    if (!home || (!selecting && selected.size === 0)) return null;

    const current = new Set(
        home.programs
            .filter(view => view.freshness.status === "current")
            .map(view => view.program.id)
    );
    const picks = [...selected];
    const fresh = picks.filter(id => !current.has(id));
    const rescore = picks.length > 0 && fresh.length === 0;
    const ids = rescore ? picks : fresh;
    const skipped = picks.length - fresh.length;
    const reason = !home.profileReady
        ? t("home.profileMissing")
        : runBusy
          ? t("scoring.running")
          : null;

    const start = async () => {
        if (pendingRef.current || reason || ids.length === 0) return;
        pendingRef.current = true;
        setPending(true);
        setFailure(null);
        try {
            await match(ids, rescore);
            clear();
            setSelecting(false);
        } catch (error) {
            setFailure(error);
        } finally {
            pendingRef.current = false;
            setPending(false);
        }
    };

    return (
        <div
            role="region"
            aria-label={t("selection.barLabel")}
            className="border-line bg-panel sticky bottom-4 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-3 shadow-lg"
        >
            <div className="min-w-0 flex-1 space-y-0.5 text-sm">
                <p role="status" className="text-ink font-medium tabular-nums">
                    {picks.length === 0
                        ? t("selection.hint")
                        : t("selection.count", { count: picks.length })}
                </p>
                {skipped > 0 && !rescore && (
                    <p className="text-ink-3 text-xs">
                        {t("scoring.skippedCurrent", { count: skipped })}
                    </p>
                )}
                {full && (
                    <p className="text-warn text-xs">
                        {t("scoring.capped", { max: MAX_PROGRAMS_PER_RUN })}
                    </p>
                )}
                {(reason ?? failure) != null && (
                    <p role="alert" className="text-danger text-xs">
                        {reason ?? errorText(failure, t("common.actionFailed"))}
                    </p>
                )}
            </div>
            {picks.length > 0 && (
                <Button type="button" variant="ghost" size="sm" onClick={clear}>
                    {t("selection.clear")}
                </Button>
            )}
            <Button
                type="button"
                size="sm"
                disabled={pending || reason !== null || ids.length === 0}
                onClick={start}
            >
                {pending ? (
                    <Loader2 className="animate-spin motion-reduce:animate-none" />
                ) : (
                    <Sparkles />
                )}
                {pending
                    ? t("scoring.scoring")
                    : rescore
                      ? t("selection.rescore", { count: ids.length })
                      : t("scoring.button", { count: ids.length })}
            </Button>
        </div>
    );
}
