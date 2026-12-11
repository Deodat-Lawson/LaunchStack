"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { useErrorText } from "~/lib/tools/errorText";

import { EVIDENCE_KINDS, vantageApi, type EvidenceDto, type VantageEvidenceKind } from "../api";
import { evidenceHref } from "../_lib/evidenceLog";
import { todayIso } from "../_lib/format";
import { DIALOG_FIELD, DIALOG_SELECT, Field, FormError, SharedChoice } from "./evidence/fields";

/**
 * Add or edit one piece of evidence. Capture is meant to be quick: kind,
 * a title, what happened, and the date it is about. Source and link are
 * there but not required — a rough note now beats a perfect one never.
 * A text or Markdown file can be dropped in; its contents become the body.
 * A link must be a web address (http or https): anything else, such as a
 * `javascript:` URL, is refused here, under the field, before it is saved,
 * and the dialog stays open with everything as typed.
 */
export function EvidenceDialog({
    open,
    onOpenChange,
    initial,
    onSaved,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initial?: EvidenceDto | null;
    onSaved: (saved: EvidenceDto) => void;
}) {
    const errorText = useErrorText();
    const t = useTranslations("vantage.evidenceDialog");
    const tk = useTranslations("vantage.evidenceKind");
    const tc = useTranslations("common");
    const [kind, setKind] = useState<Exclude<VantageEvidenceKind, "document">>("note");
    const [title, setTitle] = useState("");
    const [body, setBody] = useState("");
    const [source, setSource] = useState("");
    const [sourceUrl, setSourceUrl] = useState("");
    const [observedAt, setObservedAt] = useState(todayIso());
    const [shared, setShared] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** Why the link was refused, under the link field, until it is changed. */
    const [linkError, setLinkError] = useState<string | null>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const linkRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!open) return;
        setKind(initial?.kind && initial.kind !== "document" ? initial.kind : "note");
        setTitle(initial?.title ?? "");
        setBody(initial?.body ?? "");
        setSource(initial?.source ?? "");
        setSourceUrl(initial?.sourceUrl ?? "");
        setObservedAt(initial?.observedAt ?? todayIso());
        setShared(initial?.visibility === "shared");
        setError(null);
        setLinkError(null);
    }, [open, initial]);

    const readFile = async (file: File) => {
        if (file.size > 2_000_000) {
            setError(t("tooBig"));
            return;
        }
        const text = await file.text();
        setBody(current => (current.trim() ? `${current.trim()}\n\n${text}` : text));
        if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ""));
        if (!source.trim()) setSource(file.name);
    };

    const save = async () => {
        const link = sourceUrl.trim();
        // The log only ever links or opens a web address (evidenceHref), and
        // the server stores any URL, so anything else stops here.
        if (link && !evidenceHref(link)) {
            setError(null);
            setLinkError(t("linkNotWeb"));
            linkRef.current?.focus();
            return;
        }
        setBusy(true);
        setError(null);
        try {
            const input = {
                kind,
                title,
                body,
                source: source || null,
                sourceUrl: link || null,
                observedAt,
                visibility: shared ? ("shared" as const) : ("private" as const),
            };
            const { evidence } = initial
                ? await vantageApi.patchEvidence(initial.id, input)
                : await vantageApi.addEvidence(input);
            toast(initial ? t("updated") : t("added"));
            onSaved(evidence);
            onOpenChange(false);
        } catch (e) {
            setError(errorText(e, t("saveError")));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[560px]">
                <DialogHeader>
                    <DialogTitle className="text-[16px] leading-[22px]">
                        {initial ? t("editTitle") : t("addTitle")}
                    </DialogTitle>
                    <DialogDescription className="text-ink-2 text-[13px] leading-[19px]">
                        {t("description")}
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-3.5">
                    <div className="grid gap-3.5 sm:grid-cols-[160px_minmax(0,1fr)]">
                        <Field label={t("kind")} hint={tk(`hint.${kind}`)}>
                            <Select
                                value={kind}
                                onValueChange={v =>
                                    setKind(v as Exclude<VantageEvidenceKind, "document">)
                                }
                            >
                                <SelectTrigger aria-label={t("kind")} className={DIALOG_SELECT}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {EVIDENCE_KINDS.map(k => (
                                        <SelectItem
                                            key={k}
                                            value={k}
                                            className="max-[519px]:min-h-10"
                                        >
                                            {tk(`label.${k}`)}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                        <Field label={tc("fields.title")} htmlFor="ev-title">
                            <Input
                                id="ev-title"
                                value={title}
                                onChange={e => setTitle(e.target.value)}
                                placeholder={
                                    kind === "interview"
                                        ? t("titlePlaceholder.interview")
                                        : kind === "claim"
                                          ? t("titlePlaceholder.claim")
                                          : t("titlePlaceholder.other")
                                }
                                autoFocus
                                className={DIALOG_FIELD}
                            />
                        </Field>
                    </div>
                    <Field label={t("body")} htmlFor="ev-body">
                        <Textarea
                            id="ev-body"
                            value={body}
                            onChange={e => setBody(e.target.value)}
                            rows={6}
                            placeholder={
                                kind === "interview"
                                    ? t("bodyPlaceholder.interview")
                                    : t("bodyPlaceholder.other")
                            }
                        />
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <input
                                ref={fileRef}
                                type="file"
                                accept=".txt,.md,.markdown,.csv,text/plain,text/markdown"
                                className="hidden"
                                onChange={e => {
                                    const f = e.target.files?.[0];
                                    if (f) void readFile(f);
                                    e.target.value = "";
                                }}
                            />
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => fileRef.current?.click()}
                                className={DIALOG_FIELD}
                            >
                                {t("addFile")}
                            </Button>
                            <span className="text-ink-3 text-[12px] leading-[17px]">
                                {t("addFileHint")}
                            </span>
                        </div>
                    </Field>
                    <div className="grid gap-3.5 sm:grid-cols-2">
                        <Field label={t("source")} htmlFor="ev-source">
                            <Input
                                id="ev-source"
                                value={source}
                                onChange={e => setSource(e.target.value)}
                                placeholder={t("sourcePlaceholder")}
                                className={DIALOG_FIELD}
                            />
                        </Field>
                        <Field label={t("date")} htmlFor="ev-date">
                            <Input
                                id="ev-date"
                                type="date"
                                value={observedAt}
                                onChange={e => setObservedAt(e.target.value)}
                                className={DIALOG_FIELD}
                            />
                        </Field>
                    </div>
                    <Field
                        label={t("link")}
                        htmlFor="ev-url"
                        hint={linkError ? undefined : tc("status.optional")}
                    >
                        <Input
                            ref={linkRef}
                            id="ev-url"
                            type="url"
                            value={sourceUrl}
                            onChange={e => {
                                setSourceUrl(e.target.value);
                                setLinkError(null);
                            }}
                            aria-invalid={linkError ? true : undefined}
                            aria-describedby={linkError ? "ev-url-error" : undefined}
                            placeholder="https://"
                            className={DIALOG_FIELD}
                        />
                        <FormError id="ev-url-error" message={linkError} />
                    </Field>
                    <div className="border-line-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t pt-3">
                        <div className="min-w-0 flex-1 basis-[16rem]">
                            <p
                                id="ev-visible"
                                className="text-ink text-[13px] font-medium leading-[19px]"
                            >
                                {t("visible")}
                            </p>
                            <p className="text-ink-3 text-[12px] leading-[17px]">
                                {t("visibleHint")}
                            </p>
                        </div>
                        <SharedChoice
                            shared={shared}
                            onChange={setShared}
                            labelledBy="ev-visible"
                            disabled={busy}
                        />
                    </div>
                    <FormError message={error} />
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                        disabled={busy}
                        className={DIALOG_FIELD}
                    >
                        {tc("actions.cancel")}
                    </Button>
                    <Button
                        onClick={() => void save()}
                        disabled={busy || !title.trim() || !body.trim()}
                        className={DIALOG_FIELD}
                    >
                        {initial ? tc("actions.saveChanges") : t("addTitle")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
