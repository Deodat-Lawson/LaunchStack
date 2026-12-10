"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";
import type {
    WeeklyReviewSourceScope as SourceScope,
    WeeklyReviewSourceInspectionDto as SourceInspection,
} from "~/server/vantage/weekly-review-client-types";

import { useVantageFormat } from "../_lib/format";
import { useWeeklyReviewErrorText } from "../_lib/weekly-review-errors";
import { Field, FormCard, TextAction, ghostSm, outlineSm, selectTrigger } from "./context/fields";
import { InlineAlert, Mono, Notice } from "./look/parts";

export type {
    WeeklyReviewSourceScope as SourceScope,
    WeeklyReviewSourceInspectionDto as SourceInspection,
} from "~/server/vantage/weekly-review-client-types";
export type SourceChoice = {
    id: string;
    title: string;
    purpose: SourceInspection["purpose"];
    configurationVersion: number;
    hasHiddenSources?: boolean;
};
type Reader = <T>(path: string) => Promise<T>;
type UnitDraft = { id: string; start: string; end: string };
const emptyUnit = (): UnitDraft => ({ id: "", start: "", end: "" });
function splitsSurrogate(text: string, offset: number) {
    return (
        offset > 0 &&
        offset < text.length &&
        text.charCodeAt(offset - 1) >= 0xd800 &&
        text.charCodeAt(offset - 1) <= 0xdbff &&
        text.charCodeAt(offset) >= 0xdc00 &&
        text.charCodeAt(offset) <= 0xdfff
    );
}
export async function buildSourceScope(
    preview: NonNullable<SourceInspection["preview"]>,
    qualification: string,
    drafts: UnitDraft[]
): Promise<SourceScope> {
    if (
        !qualification.trim() ||
        qualification.trim().length > 500 ||
        !drafts.length ||
        drafts.length > 16
    )
        throw Error("invalidScope");
    const units = drafts.map(unit => ({
        id: unit.id.trim(),
        start: Number(unit.start),
        end: Number(unit.end),
        validNumbers: /^(0|[1-9]\d*)$/.test(unit.start) && /^(0|[1-9]\d*)$/.test(unit.end),
    }));
    const ordered = [...units].sort((a, b) => a.start - b.start);
    if (
        new Set(units.map(unit => unit.id)).size !== units.length ||
        ordered.some(
            (unit, index) =>
                !unit.id ||
                unit.id.length > 200 ||
                !unit.validNumbers ||
                !Number.isSafeInteger(unit.start) ||
                !Number.isSafeInteger(unit.end) ||
                unit.start >= unit.end ||
                unit.end > preview.text.length ||
                unit.end - unit.start > 6000 ||
                splitsSurrogate(preview.text, unit.start) ||
                splitsSurrogate(preview.text, unit.end) ||
                (index > 0 && unit.start < ordered[index - 1]!.end)
        )
    )
        throw Error("invalidScope");
    const requiredUnits = await Promise.all(
        units.map(async unit => {
            const digest = await crypto.subtle.digest(
                "SHA-256",
                new TextEncoder().encode(preview.text.slice(unit.start, unit.end))
            );
            const excerptHash = Array.from(new Uint8Array(digest), byte =>
                byte.toString(16).padStart(2, "0")
            ).join("");
            return { id: unit.id, start: unit.start, end: unit.end, excerptHash };
        })
    );
    return {
        version: preview.version,
        expectedParentHash: preview.parentHash,
        qualification: qualification.trim(),
        requiredUnits,
    };
}

const PURPOSE_LABEL = {
    "company-architecture": "documents.architecture",
    "workspace-required": "documents.required",
    "personal-star": "documents.yourStar",
} as const;

/**
 * "Limit a document to certain passages": pick a company or starred
 * document, inspect one exact version of its indexed text, and approve the
 * passages a brief may use from it (or clear the limit). Closed until asked
 * for; nothing is read before a document is picked.
 */
export function SourceScopeEditor({
    sources,
    read,
    disabled,
    scopedEnabled,
    onSave,
}: {
    sources: SourceChoice[];
    read: Reader;
    disabled: boolean;
    scopedEnabled: boolean;
    onSave: (source: SourceChoice, scope: SourceScope | null, version: number) => Promise<void>;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const tc = useTranslations("vantage.context");
    const [selected, setSelected] = useState("");
    const source = sources.find(source => `${source.purpose}:${source.id}` === selected);
    return (
        <Collapsible className="w-full">
            <CollapsibleTrigger asChild>
                <TextAction className="group text-[14px] font-normal">
                    {tc("documents.limit")}
                    <ChevronDown
                        aria-hidden="true"
                        className="transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
                    />
                </TextAction>
            </CollapsibleTrigger>
            <CollapsibleContent>
                <FormCard label={tc("documents.limit")} className="mt-2">
                    <Field htmlFor="scope-source" label={t("sourceToInspect")}>
                        <Select
                            value={selected || undefined}
                            disabled={disabled}
                            onValueChange={setSelected}
                        >
                            <SelectTrigger id="scope-source" className={selectTrigger}>
                                <SelectValue placeholder={t("selectDocument")} />
                            </SelectTrigger>
                            <SelectContent>
                                {sources.map(source => (
                                    <SelectItem
                                        key={`${source.purpose}:${source.id}`}
                                        value={`${source.purpose}:${source.id}`}
                                    >
                                        {tc("documents.sourceOption", {
                                            title: source.title,
                                            purpose: tc(PURPOSE_LABEL[source.purpose]),
                                        })}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </Field>
                    {source ? (
                        <ScopePreview
                            // A saved change moves the configuration version: inspect again.
                            key={`${selected}:${source.configurationVersion}`}
                            source={source}
                            read={read}
                            disabled={disabled}
                            scopedEnabled={scopedEnabled}
                            onSave={onSave}
                        />
                    ) : null}
                </FormCard>
            </CollapsibleContent>
        </Collapsible>
    );
}

const quiet = "text-ink-3 text-[12px] leading-[17px]";

function ScopePreview({
    source,
    read,
    disabled,
    scopedEnabled,
    onSave,
}: {
    source: SourceChoice;
    read: Reader;
    disabled: boolean;
    scopedEnabled: boolean;
    onSave: (source: SourceChoice, scope: SourceScope | null, version: number) => Promise<void>;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const errorText = useWeeklyReviewErrorText();
    const fmt = useVantageFormat();
    const [version, setVersion] = useState("");
    const [inspection, setInspection] = useState<SourceInspection | null>(null);
    const [error, setError] = useState("");
    const [qualification, setQualification] = useState("");
    const [units, setUnits] = useState<UnitDraft[]>([emptyUnit()]);
    const [saving, setSaving] = useState(false);
    const [retry, setRetry] = useState(0);
    const request = useRef(0);
    const invalidate = useCallback(() => {
        request.current++;
    }, []);
    useEffect(() => {
        const identity = ++request.current;
        setInspection(null);
        setError("");
        const query = new URLSearchParams({ documentId: source.id, purpose: source.purpose });
        if (version) query.set("version", version);
        read<SourceInspection>("/context/source?" + query.toString())
            .then(value => {
                if (request.current !== identity) return;
                setInspection(value);
                const pin = !version && value.pin?.status === "valid" ? value.pin.scope : null;
                setQualification(pin?.qualification ?? "");
                setUnits(
                    pin?.requiredUnits.map(unit => ({
                        id: unit.id,
                        start: String(unit.start),
                        end: String(unit.end),
                    })) ?? [emptyUnit()]
                );
            })
            .catch(() => {
                if (request.current === identity) setError("sourcePreviewUnavailable");
            });
        return invalidate;
    }, [read, source.id, source.purpose, version, retry, invalidate]);
    const preview = inspection?.preview;
    const stale = inspection && inspection.configurationVersion !== source.configurationVersion;
    const unchanged = Boolean(
        inspection?.pin?.status === "valid" &&
            preview?.version === inspection.pin.scope.version &&
            qualification.trim() === inspection.pin.scope.qualification &&
            JSON.stringify(
                units.map(unit => ({
                    id: unit.id.trim(),
                    start: Number(unit.start),
                    end: Number(unit.end),
                }))
            ) ===
                JSON.stringify(
                    inspection.pin.scope.requiredUnits.map(({ id, start, end }) => ({
                        id,
                        start,
                        end,
                    }))
                )
    );
    const blocked =
        disabled || saving || !inspection || Boolean(stale) || Boolean(source.hasHiddenSources);
    async function save(clear: boolean) {
        if (!inspection || blocked || (!clear && (!preview || !scopedEnabled))) return;
        const identity = request.current;
        setSaving(true);
        setError("");
        try {
            const scope = clear ? null : await buildSourceScope(preview!, qualification, units);
            if (request.current === identity)
                await onSave(source, scope, inspection.configurationVersion);
        } catch (reason) {
            if (request.current === identity)
                setError(
                    reason instanceof Error && reason.message === "invalidScope"
                        ? t("invalidScope")
                        : errorText(reason)
                );
        } finally {
            if (request.current === identity) setSaving(false);
        }
    }
    const setUnit = (index: number, field: keyof UnitDraft, value: string) =>
        setUnits(previous =>
            previous.map((unit, position) =>
                position === index ? { ...unit, [field]: value } : unit
            )
        );
    const versionLine = (value: string) => (
        <p className="text-ink-2 text-[13px] leading-[19px]">
            {t("sourceVersion")}: <Mono>{value}</Mono>
        </p>
    );

    return (
        <div className="space-y-3">
            {error ? (
                <div className="space-y-2">
                    <InlineAlert>
                        {error === "sourcePreviewUnavailable"
                            ? t("sourcePreviewUnavailable")
                            : error}
                    </InlineAlert>
                    {!inspection ? (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className={outlineSm}
                            onClick={() => {
                                setVersion("");
                                setRetry(previous => previous + 1);
                            }}
                        >
                            {t("retrySourceInspection")}
                        </Button>
                    ) : null}
                </div>
            ) : null}
            {!inspection && !error ? (
                <p role="status" className="text-ink-3 text-[13px] leading-[19px]">
                    {t("loadingEvidence")}
                </p>
            ) : null}
            {inspection ? (
                <>
                    {source.hasHiddenSources ? (
                        <Notice tone="warn" compact>
                            {t("hiddenConfiguration")}
                        </Notice>
                    ) : null}
                    {stale ? (
                        <Notice tone="warn" compact>
                            {t("staleScopeConfiguration")}
                        </Notice>
                    ) : null}
                    <p role="status" className="text-ink-2 text-[13px] leading-[19px]">
                        {t(inspection.pin ? `pin_${inspection.pin.status}` : "pin_none")}
                    </p>
                    {inspection.pin ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            {versionLine(inspection.pin.scope.version)}
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className={outlineSm}
                                disabled={blocked}
                                onClick={() => void save(true)}
                            >
                                {t("clearPinnedScope")}
                            </Button>
                        </div>
                    ) : null}
                    <Field htmlFor="scope-version" label={t("sourceVersion")}>
                        <Select
                            value={version.length > 0 ? version : (preview?.version ?? undefined)}
                            disabled={disabled || saving}
                            onValueChange={value => {
                                invalidate();
                                setInspection(null);
                                setVersion(value);
                            }}
                        >
                            <SelectTrigger id="scope-version" className={selectTrigger}>
                                <SelectValue placeholder={t("chooseExplicitVersion")} />
                            </SelectTrigger>
                            <SelectContent>
                                {inspection.versions.map(item => (
                                    <SelectItem key={item.version} value={item.version}>
                                        {`${item.version} · ${fmt.dateTime(item.createdAt)}`}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </Field>
                    {preview ? (
                        <>
                            <div className="space-y-1">
                                {versionLine(preview.version)}
                                <p className={cn(quiet, "break-all font-mono")}>
                                    {t("parentHash", { hash: preview.parentHash })}
                                </p>
                                <p className={quiet}>
                                    {t("scopeRangeHelp", { length: preview.text.length })}
                                </p>
                                <p className={quiet}>{t("originalCompletenessUnknown")}</p>
                            </div>
                            <Field htmlFor="scope-canonical-text" label={t("canonicalIndexedText")}>
                                <Textarea
                                    id="scope-canonical-text"
                                    readOnly
                                    value={preview.text}
                                    className="max-h-80 min-h-40 overflow-auto leading-[21px]"
                                />
                            </Field>
                            <Collapsible>
                                <CollapsibleTrigger asChild>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className={cn(ghostSm, "group -ml-2.5")}
                                    >
                                        {t("chunkAnchors")}
                                        <ChevronDown
                                            aria-hidden="true"
                                            className="size-3.5 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
                                        />
                                    </Button>
                                </CollapsibleTrigger>
                                <CollapsibleContent>
                                    <pre className="border-line-2 bg-panel-2 text-ink-2 mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-md border p-2.5 font-mono text-[12px] leading-[17px]">
                                        {JSON.stringify(preview.chunks, null, 2)}
                                    </pre>
                                </CollapsibleContent>
                            </Collapsible>
                            <Field htmlFor="scope-qualification" label={t("scopeQualification")}>
                                <Textarea
                                    id="scope-qualification"
                                    value={qualification}
                                    maxLength={500}
                                    disabled={disabled || saving}
                                    className="min-h-[60px] leading-[21px]"
                                    onChange={event => setQualification(event.target.value)}
                                />
                            </Field>
                            {units.map((unit, index) => (
                                <fieldset
                                    key={index}
                                    className="border-line-2 min-w-0 space-y-2.5 rounded-[10px] border px-3 pb-3 pt-1"
                                >
                                    <legend className="text-ink px-1 text-[13px] font-semibold leading-[18px]">
                                        {t("scopeUnit", { number: index + 1 })}
                                    </legend>
                                    <Field
                                        htmlFor={`scope-unit-${index}-id`}
                                        label={t("unit_id", { number: index + 1 })}
                                    >
                                        <Input
                                            id={`scope-unit-${index}-id`}
                                            type="text"
                                            value={unit.id}
                                            disabled={disabled || saving}
                                            className="@max-sm:h-10"
                                            onChange={event =>
                                                setUnit(index, "id", event.target.value)
                                            }
                                        />
                                    </Field>
                                    <div className="grid grid-cols-2 gap-2.5">
                                        {(["start", "end"] as const).map(field => (
                                            <Field
                                                key={field}
                                                htmlFor={`scope-unit-${index}-${field}`}
                                                label={t(`unit_${field}`, { number: index + 1 })}
                                            >
                                                <Input
                                                    id={`scope-unit-${index}-${field}`}
                                                    type="number"
                                                    min={0}
                                                    step={1}
                                                    value={unit[field]}
                                                    disabled={disabled || saving}
                                                    className="@max-sm:h-10 font-mono tabular-nums"
                                                    onChange={event =>
                                                        setUnit(index, field, event.target.value)
                                                    }
                                                />
                                            </Field>
                                        ))}
                                    </div>
                                    {/^\d+$/.test(unit.start) &&
                                    /^\d+$/.test(unit.end) &&
                                    Number(unit.start) < Number(unit.end) ? (
                                        <p className="border-line-2 bg-panel-2 text-ink-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border px-2.5 py-2 text-[13px] leading-[19px]">
                                            {preview.text.slice(
                                                Number(unit.start),
                                                Number(unit.end)
                                            )}
                                        </p>
                                    ) : null}
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className={cn(ghostSm, "-ml-2.5")}
                                        disabled={blocked || units.length === 1}
                                        onClick={() =>
                                            setUnits(previous =>
                                                previous.filter((_, position) => position !== index)
                                            )
                                        }
                                    >
                                        {t("removeUnit", { number: index + 1 })}
                                    </Button>
                                </fieldset>
                            ))}
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className={outlineSm}
                                disabled={blocked || units.length >= 16}
                                onClick={() => setUnits(previous => [...previous, emptyUnit()])}
                            >
                                <Plus aria-hidden="true" className="size-3.5" />
                                {t("addEvidenceUnit")}
                            </Button>
                            {!scopedEnabled ? (
                                <p className={quiet}>{t("scopeEditingDisabled")}</p>
                            ) : null}
                            <div className="border-line-2 border-t pt-3">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className={outlineSm}
                                    disabled={blocked || !scopedEnabled || unchanged}
                                    onClick={() => void save(false)}
                                >
                                    {t("approveFiniteScope")}
                                </Button>
                            </div>
                        </>
                    ) : null}
                </>
            ) : null}
        </div>
    );
}
