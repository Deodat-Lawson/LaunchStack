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
import { cn } from "~/lib/utils";

import { vantageApi, type ImportResult, type MetricDefinitionDto } from "../../api";
import { addDaysIso, todayIso } from "../../_lib/format";
import { mondayOf } from "../../_lib/isoWeeks";
import { DIALOG_FIELD, DIALOG_SELECT, Field, FormError } from "../evidence/fields";

/**
 * The Metrics screen's dialogs: define (or edit) a metric, record a number,
 * import a CSV. Their fields and rules are V2's; only the look is C's.
 */

const UNITS = ["count", "percent", "usd", "eur", "minutes", "days"] as const;
type Unit = (typeof UNITS)[number];
const isUnit = (u: string): u is Unit => (UNITS as readonly string[]).includes(u);

/** A select item in a portal: 40px on a phone-sized window (see DIALOG_FIELD). */
const ITEM = "max-[519px]:min-h-10";

/** Monday of last week: the period a number is usually recorded for. */
function lastMonday(today = todayIso()): string {
    return addDaysIso(mondayOf(today), -7);
}

const TITLE = "text-[16px] leading-[22px]";
const DESCRIPTION = "text-ink-2 text-[13px] leading-[19px]";

export function DefineMetricDialog({
    open,
    onOpenChange,
    initial,
    onSaved,
}: {
    open: boolean;
    onOpenChange: (o: boolean) => void;
    initial: MetricDefinitionDto | null;
    onSaved: () => void;
}) {
    const errorText = useErrorText();
    const t = useTranslations("vantage.metrics");
    const tc = useTranslations("common");
    const [name, setName] = useState("");
    const [definition, setDefinition] = useState("");
    const [unit, setUnit] = useState("count");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        if (!open) return;
        setName(initial?.name ?? "");
        setDefinition(initial?.definition ?? "");
        setUnit(initial?.unit ?? "count");
        setError(null);
    }, [open, initial]);
    const save = async () => {
        setBusy(true);
        setError(null);
        try {
            if (initial) await vantageApi.patchMetric(initial.id, { name, definition, unit });
            else await vantageApi.defineMetric({ name, definition, unit });
            toast(initial ? t("definitionSaved") : t("defined"));
            onSaved();
            onOpenChange(false);
        } catch (e) {
            setError(errorText(e, t("saveError")));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[520px]" aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle className={TITLE}>
                        {initial ? t("editDefinition") : t("defineMetric")}
                    </DialogTitle>
                </DialogHeader>
                <div className="grid gap-3.5">
                    <div className="grid gap-3.5 sm:grid-cols-[minmax(0,1fr)_140px]">
                        <Field label={tc("fields.name")} htmlFor="m-name">
                            <Input
                                id="m-name"
                                value={name}
                                onChange={e => setName(e.target.value)}
                                placeholder={t("namePlaceholder")}
                                autoFocus
                                className={DIALOG_FIELD}
                            />
                        </Field>
                        <Field label={t("unit")}>
                            <Select value={unit} onValueChange={setUnit}>
                                <SelectTrigger aria-label={t("unit")} className={DIALOG_SELECT}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {UNITS.map(u => (
                                        <SelectItem key={u} value={u} className={ITEM}>
                                            {t(`units.${u}`)}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                    </div>
                    <Field label={t("definition")} htmlFor="m-def" hint={t("definitionHint")}>
                        <Textarea
                            id="m-def"
                            value={definition}
                            onChange={e => setDefinition(e.target.value)}
                            rows={3}
                            placeholder={t("definitionPlaceholder")}
                        />
                    </Field>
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
                        disabled={busy || !name.trim() || !definition.trim()}
                        className={DIALOG_FIELD}
                    >
                        {initial ? tc("actions.save") : t("define")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function RecordDialog({
    open,
    onOpenChange,
    definitions,
    initialMetricId,
    onSaved,
}: {
    open: boolean;
    onOpenChange: (o: boolean) => void;
    definitions: MetricDefinitionDto[];
    initialMetricId: string | null;
    onSaved: () => void;
}) {
    const errorText = useErrorText();
    const t = useTranslations("vantage.metrics");
    const tc = useTranslations("common");
    const [metricId, setMetricId] = useState("");
    const [value, setValue] = useState("");
    const [periodStart, setPeriodStart] = useState(lastMonday());
    const [periodEnd, setPeriodEnd] = useState(addDaysIso(lastMonday(), 6));
    const [source, setSource] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        if (!open) return;
        setMetricId(initialMetricId ?? definitions[0]?.id ?? "");
        setValue("");
        setError(null);
    }, [open, initialMetricId, definitions]);
    const def = definitions.find(d => d.id === metricId);
    const save = async () => {
        const n = Number(value.replace(/[^\d.\-eE]/g, ""));
        if (!Number.isFinite(n)) {
            setError(t("enterNumber"));
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await vantageApi.addObservation({
                metricId,
                value: n,
                periodStart,
                periodEnd,
                source: source || null,
                note: note || null,
            });
            toast(t("numberRecorded"));
            onSaved();
            onOpenChange(false);
        } catch (e) {
            setError(errorText(e, t("saveError")));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[520px]">
                <DialogHeader>
                    <DialogTitle className={TITLE}>{t("recordNumber")}</DialogTitle>
                    <DialogDescription className={DESCRIPTION}>
                        {def ? def.definition || t("noDefinitionShort") : t("pickMetric")}
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-3.5">
                    <div className="grid gap-3.5 sm:grid-cols-[minmax(0,1fr)_140px]">
                        <Field label={t("table.metric")}>
                            <Select value={metricId} onValueChange={setMetricId}>
                                <SelectTrigger
                                    aria-label={t("table.metric")}
                                    className={DIALOG_SELECT}
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {definitions.map(d => (
                                        <SelectItem key={d.id} value={d.id} className={ITEM}>
                                            {d.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                        <Field
                            label={
                                def
                                    ? t("valueWithUnit", {
                                          unit: isUnit(def.unit)
                                              ? t(`units.${def.unit}`)
                                              : def.unit,
                                      })
                                    : t("table.value")
                            }
                            htmlFor="o-value"
                        >
                            <Input
                                id="o-value"
                                inputMode="decimal"
                                value={value}
                                onChange={e => setValue(e.target.value)}
                                placeholder="40"
                                autoFocus
                                className={cn("font-mono tabular-nums", DIALOG_FIELD)}
                            />
                        </Field>
                    </div>
                    <div className="grid gap-3.5 sm:grid-cols-2">
                        <Field label={t("periodStart")} htmlFor="o-start">
                            <Input
                                id="o-start"
                                type="date"
                                value={periodStart}
                                onChange={e => setPeriodStart(e.target.value)}
                                className={DIALOG_FIELD}
                            />
                        </Field>
                        <Field label={t("periodEnd")} htmlFor="o-end">
                            <Input
                                id="o-end"
                                type="date"
                                value={periodEnd}
                                onChange={e => setPeriodEnd(e.target.value)}
                                className={DIALOG_FIELD}
                            />
                        </Field>
                    </div>
                    <Field label={t("table.source")} htmlFor="o-source">
                        <Input
                            id="o-source"
                            value={source}
                            onChange={e => setSource(e.target.value)}
                            placeholder={t("sourcePlaceholder")}
                            className={DIALOG_FIELD}
                        />
                    </Field>
                    <Field label={t("table.note")} htmlFor="o-note">
                        <Input
                            id="o-note"
                            value={note}
                            onChange={e => setNote(e.target.value)}
                            placeholder={tc("status.optional")}
                            className={DIALOG_FIELD}
                        />
                    </Field>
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
                        disabled={busy || !metricId || !value.trim()}
                        className={DIALOG_FIELD}
                    >
                        {t("record")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

const CSV_EXAMPLE = `metric,value,period_start,period_end,source
signups,40,2026-09-21,2026-09-27,Mixpanel
activated,6,2026-09-21,2026-09-27,Mixpanel`;

export function ImportDialog({
    open,
    onOpenChange,
    onDone,
}: {
    open: boolean;
    onOpenChange: (o: boolean) => void;
    onDone: () => void;
}) {
    const errorText = useErrorText();
    const t = useTranslations("vantage.metrics");
    const tc = useTranslations("common");
    const [csv, setCsv] = useState("");
    const [source, setSource] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<ImportResult | null>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (open) {
            setResult(null);
            setError(null);
        }
    }, [open]);
    const run = async () => {
        setBusy(true);
        setError(null);
        try {
            const r = await vantageApi.importMetrics(csv, source || null);
            setResult(r);
            if (r.imported > 0) {
                toast(t("imported", { count: r.imported }));
                onDone();
            }
        } catch (e) {
            setError(errorText(e, t("importFailed")));
        } finally {
            setBusy(false);
        }
    };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[600px]">
                <DialogHeader>
                    <DialogTitle className={TITLE}>{t("importTitle")}</DialogTitle>
                    <DialogDescription className={DESCRIPTION}>
                        {t("importDescription")}
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-3.5">
                    <Field label={t("csv")} htmlFor="imp-csv">
                        <Textarea
                            id="imp-csv"
                            value={csv}
                            onChange={e => setCsv(e.target.value)}
                            rows={8}
                            placeholder={CSV_EXAMPLE}
                            className="font-mono text-[12px] leading-[18px]"
                        />
                        <div className="flex items-center gap-2">
                            <input
                                ref={fileRef}
                                type="file"
                                accept=".csv,.tsv,text/csv,text/plain"
                                className="hidden"
                                onChange={e => {
                                    const f = e.target.files?.[0];
                                    if (f) void f.text().then(setCsv);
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
                                {t("chooseFile")}
                            </Button>
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setCsv(CSV_EXAMPLE)}
                                className={DIALOG_FIELD}
                            >
                                {t("useExample")}
                            </Button>
                        </div>
                    </Field>
                    <Field
                        label={t("defaultSource")}
                        htmlFor="imp-source"
                        hint={t("defaultSourceHint")}
                    >
                        <Input
                            id="imp-source"
                            value={source}
                            onChange={e => setSource(e.target.value)}
                            placeholder={t("defaultSourcePlaceholder")}
                            className={DIALOG_FIELD}
                        />
                    </Field>
                    <FormError message={error} />
                    {result ? (
                        <div
                            role="status"
                            className="border-line bg-panel-2 rounded-lg border px-3 py-2 text-[13px] leading-[19px]"
                        >
                            <p className="text-ink">
                                {t("importedSentence", { count: result.imported })}
                            </p>
                            {result.createdMetrics.length > 0 ? (
                                <p className="text-warn-ink mt-1">
                                    {t("createdMetrics", {
                                        names: result.createdMetrics.join(t("listSeparator")),
                                    })}
                                </p>
                            ) : null}
                            {result.problems.length > 0 ? (
                                <ul className="text-danger-ink mt-1 list-disc pl-4">
                                    {result.problems.slice(0, 8).map(p => (
                                        <li key={p.line}>
                                            {t("problemLine", { line: p.line, message: p.message })}
                                        </li>
                                    ))}
                                    {result.problems.length > 8 ? (
                                        <li>
                                            {t("moreProblems", {
                                                count: result.problems.length - 8,
                                            })}
                                        </li>
                                    ) : null}
                                </ul>
                            ) : null}
                        </div>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                        disabled={busy}
                        className={DIALOG_FIELD}
                    >
                        {result ? tc("actions.done") : tc("actions.cancel")}
                    </Button>
                    <Button
                        onClick={() => void run()}
                        disabled={busy || !csv.trim()}
                        className={DIALOG_FIELD}
                    >
                        {tc("actions.import")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
