"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { useToolRouter } from "~/components/tool-app/nav";
import { Button } from "~/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "~/components/ui/dialog";
import type { SegmentDraftHandoff } from "~/lib/tool-app/handoff";
import { useErrorText } from "~/lib/tools/errorText";
import { cn } from "~/lib/utils";

import { prospectsApi, type NewSegmentInput } from "../api";
import { useProspects } from "../_lib/context";
import { newSegmentsHref } from "../_lib/newSegments";
import { PasteBox } from "./PasteBox";
import { SegmentForm, segmentFieldError, type SegmentFieldError } from "./SegmentForm";

/**
 * More segments, from the switcher. It opens on the paste box: whatever
 * already says who buys (a Chat answer, a page of a plan) is read into
 * segments on the New segments review. "Fill in the fields yourself" is the
 * three questions Home asks for a first segment, drafted from the company
 * profile, for one segment typed by hand.
 */
export function NewSegmentDialog({
    open,
    onOpenChange,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const t = useTranslations("growth.prospects.newSegment");
    const tp = useTranslations("growth.prospects.newSegments");
    const errorText = useErrorText();
    const router = useToolRouter();
    const { reloadSegments, setSegmentId } = useProspects();
    const [busy, setBusy] = useState(false);
    const [fieldError, setFieldError] = useState<SegmentFieldError | null>(null);
    const [mode, setMode] = useState<"paste" | "form">("paste");
    // What was in the box (and where it came from) when the reader chose the fields.
    const [kept, setKept] = useState<SegmentDraftHandoff | null>(null);

    // Every opening starts on an empty paste box. Reset on closing: the box
    // isn't rendered while closed, so it mounts empty when the dialog opens.
    useEffect(() => {
        if (open) return;
        setMode("paste");
        setKept(null);
        // Reopened, the form starts fresh: an old refusal does not come back with it.
        setFieldError(null);
    }, [open]);

    const submit = async (input: NewSegmentInput) => {
        setBusy(true);
        setFieldError(null);
        try {
            const { segment } = await prospectsApi.createSegment(input);
            await reloadSegments();
            setSegmentId(segment.id);
            toast.success(t("created", { name: segment.name }));
            onOpenChange(false);
        } catch (e) {
            // A refused answer ("fda" is not a place) is said under it; anything else in a toast.
            const message = errorText(e, t("createFailed"));
            const refused = segmentFieldError(e, message);
            if (refused) setFieldError(refused);
            else toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    const paste = mode === "paste";

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className={cn(paste ? "sm:max-w-xl" : "sm:max-w-md")}>
                <DialogHeader>
                    <DialogTitle>{paste ? tp("title") : t("title")}</DialogTitle>
                    <DialogDescription>
                        {paste ? tp("pasteSub") : t("description")}
                    </DialogDescription>
                </DialogHeader>
                {open &&
                    (paste ? (
                        <PasteBox
                            autoFocus
                            onRead={handoff => {
                                router.push(newSegmentsHref(handoff));
                                onOpenChange(false);
                            }}
                            initial={kept}
                            onFillYourself={next => {
                                setKept(next);
                                setFieldError(null);
                                setMode("form");
                            }}
                        />
                    ) : (
                        <div className="grid gap-3">
                            <SegmentForm
                                idPrefix="seg"
                                submitLabel={t("create")}
                                busy={busy}
                                onSubmit={input => void submit(input)}
                                autoFocus
                                fieldError={fieldError}
                            />
                            <Button
                                type="button"
                                variant="link"
                                size="sm"
                                className="text-brand-ink h-auto justify-self-start px-0 text-[13px] font-normal"
                                onClick={() => {
                                    // A refusal belongs to the form it was said in.
                                    setFieldError(null);
                                    setMode("paste");
                                }}
                            >
                                {tp("pasteInstead")}
                            </Button>
                        </div>
                    ))}
            </DialogContent>
        </Dialog>
    );
}
