"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { useToolRouter } from "~/components/tool-app/nav";
import { Button } from "~/components/ui/button";
import type { SegmentDraftHandoff } from "~/lib/tool-app/handoff";
import { useErrorText } from "~/lib/tools/errorText";

import { prospectsApi, type NewSegmentInput } from "../api";
import { useProspects } from "../_lib/context";
import { newSegmentsHref } from "../_lib/newSegments";
import { PasteBox } from "./PasteBox";
import { SegmentForm, segmentFieldError, type SegmentFieldError } from "./SegmentForm";

/**
 * Prospects' first screen in a workspace with no segment. It opens on the
 * paste box: most people already have a page, an email or a Chat answer that
 * says who buys, and Growth reads it into segments on the New segments
 * review. "Fill in the fields yourself" is the three questions (who buys,
 * where, what you sell), drafted from the company profile; answering them
 * starts the search.
 */
export function SegmentSetup() {
    const t = useTranslations("growth.prospects.setup");
    const tp = useTranslations("growth.prospects.newSegments");
    const router = useToolRouter();
    const { reloadSegments, setSegmentId, startRun } = useProspects();
    const errorText = useErrorText();
    const [busy, setBusy] = useState(false);
    const [fieldError, setFieldError] = useState<SegmentFieldError | null>(null);
    const [mode, setMode] = useState<"paste" | "form">("paste");
    // What was in the box (and where it came from) when the reader chose the fields.
    const [kept, setKept] = useState<SegmentDraftHandoff | null>(null);

    const createAndFind = async (input: NewSegmentInput) => {
        setBusy(true);
        setFieldError(null);
        try {
            const { segment } = await prospectsApi.createSegment(input);
            await reloadSegments();
            setSegmentId(segment.id);
            await startRun({ segmentId: segment.id });
        } catch (e) {
            // A refused answer ("fda" is not a place) is said under it; anything else in a toast.
            const message = errorText(e, t("failed"));
            const refused = segmentFieldError(e, message);
            if (refused) setFieldError(refused);
            else toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="border-line bg-panel mx-auto w-full max-w-[640px] rounded-xl border p-5">
            <h2 className="text-ink text-lg font-semibold">{t("title")}</h2>
            {mode === "paste" ? (
                <>
                    <p className="text-ink-3 mb-4 mt-1 text-[13px]">{tp("pasteSub")}</p>
                    <PasteBox
                        onRead={handoff => router.push(newSegmentsHref(handoff))}
                        initial={kept}
                        onFillYourself={next => {
                            setKept(next);
                            setFieldError(null);
                            setMode("form");
                        }}
                    />
                </>
            ) : (
                <>
                    <p className="text-ink-3 mb-4 mt-1 text-[13px]">{t("body")}</p>
                    <SegmentForm
                        idPrefix="setup"
                        submitLabel={t("submit")}
                        busy={busy}
                        onSubmit={input => void createAndFind(input)}
                        autoFocus
                        fieldError={fieldError}
                    />
                    <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="text-brand-ink mt-3 h-auto px-0 text-[13px] font-normal"
                        onClick={() => {
                            // A refusal belongs to the form it was said in.
                            setFieldError(null);
                            setMode("paste");
                        }}
                    >
                        {tp("pasteInstead")}
                    </Button>
                </>
            )}
        </section>
    );
}
