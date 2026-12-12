"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "~/components/ui/dialog";
import { Label } from "~/components/ui/label";
import { RadioGroup, RadioGroupItem } from "~/components/ui/radio-group";

import { useProspects } from "../_lib/context";

/**
 * The questions asked before a run, when something in the segment is
 * ambiguous enough to change which companies are found. Each starts on the
 * answer the run would assume, so "Find companies" with no changes is fine,
 * and "Skip" runs without any.
 */
export function ClarifyDialog() {
    const t = useTranslations("growth.prospects.clarify");
    const { clarifying, answerClarifying } = useProspects();
    const [answers, setAnswers] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!clarifying) return;
        setAnswers(Object.fromEntries(clarifying.questions.map(q => [q.id, q.suggested])));
    }, [clarifying]);

    const finish = async (skip: boolean) => {
        if (!clarifying) return;
        setBusy(true);
        try {
            await answerClarifying(
                skip
                    ? []
                    : clarifying.questions.map(q => ({
                          question: q.question,
                          answer: answers[q.id] ?? q.suggested,
                      }))
            );
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog
            open={clarifying !== null}
            onOpenChange={open => {
                if (!open && !busy) void answerClarifying(null);
            }}
        >
            <DialogContent className="sm:max-w-[460px]">
                <DialogHeader>
                    <DialogTitle>{t("title")}</DialogTitle>
                    <DialogDescription>{t("description")}</DialogDescription>
                </DialogHeader>
                <div className="grid gap-5 py-1">
                    {clarifying?.questions.map(q => (
                        <fieldset key={q.id} className="grid gap-2">
                            <legend className="text-ink mb-1 text-[13px] font-medium">
                                {q.question}
                            </legend>
                            <RadioGroup
                                value={answers[q.id] ?? q.suggested}
                                onValueChange={value => setAnswers(a => ({ ...a, [q.id]: value }))}
                            >
                                {q.options.map((option, i) => (
                                    <div key={option} className="flex items-center gap-2">
                                        <RadioGroupItem value={option} id={`${q.id}-${i}`} />
                                        <Label
                                            htmlFor={`${q.id}-${i}`}
                                            className="text-ink-2 text-[13px] font-normal"
                                        >
                                            {option}
                                        </Label>
                                    </div>
                                ))}
                            </RadioGroup>
                        </fieldset>
                    ))}
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => void finish(true)}
                    >
                        {t("skip")}
                    </Button>
                    <Button size="sm" disabled={busy} onClick={() => void finish(false)}>
                        {t("run")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
