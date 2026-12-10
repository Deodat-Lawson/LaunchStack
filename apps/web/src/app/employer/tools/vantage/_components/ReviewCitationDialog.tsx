"use client";
import { useTranslations } from "next-intl";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "~/components/ui/dialog";
import { SourcePassage } from "./look/SourcePassage";

/**
 * The exact passage behind a source chip, in a dialog, for places with no
 * room to open it under the sentence. Same content as `SourcePassage`.
 */
export function ReviewCitationDialog({
    reportId,
    reference,
    onClose,
}: {
    reportId: string;
    reference: string | null;
    onClose: () => void;
}) {
    const t = useTranslations("vantage.weeklyReview");
    return (
        <Dialog
            open={reference !== null}
            onOpenChange={open => {
                if (!open) onClose();
            }}
        >
            <DialogContent className="bg-panel max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="text-[16px] font-semibold leading-[22px]">
                        {t("founder.citationTitle")}
                    </DialogTitle>
                    <DialogDescription className="text-ink-2 text-[13px] leading-[19px]">
                        {t("founder.citationDescription")}
                    </DialogDescription>
                </DialogHeader>
                {reference !== null ? (
                    <SourcePassage
                        key={`${reportId}\n${reference}`}
                        reportId={reportId}
                        reference={reference}
                        className="mt-0"
                    />
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
