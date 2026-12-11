"use client";

import { useState } from "react";
import { Building2, EyeOff, FileText } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";

import type { WeeklyReviewContextDto } from "../../api";
import { InlineAlert, Mono, Notice, SideHeading } from "../look/parts";
import {
    CheckRow,
    DocList,
    DocRow,
    Field,
    FormCard,
    QuietEmpty,
    TextAction,
    checkList,
    ghostSm,
    outlineSm,
    sameIds,
    selectTrigger,
} from "./fields";

type Documents = WeeklyReviewContextDto["documents"];

export function matchingDocuments(documents: Documents, query: string): Documents {
    const needle = query.trim().toLocaleLowerCase();
    return needle
        ? documents.filter(document => document.title.toLocaleLowerCase().includes(needle))
        : documents;
}

/**
 * "Company documents": the architecture document and the other required
 * documents every brief in the workspace reads. Admins change them here
 * (Change opens the editor in place of the list); everyone else reads them.
 * A document this viewer cannot open is left out by the server; the list
 * still shows the ones they can, and says when the architecture is one of
 * the hidden ones. Members are sent no list at all, and are told who sets it.
 */
export function CompanyDocuments({
    context,
    busy,
    error,
    onSave,
}: {
    context: WeeklyReviewContextDto;
    busy: boolean;
    error?: string;
    onSave: (architectureId: string, requiredIds: string[]) => Promise<void>;
}) {
    const t = useTranslations("vantage.context");
    const tw = useTranslations("vantage.weeklyReview");
    const policy = context.policy;
    const version = policy?.version ?? 0;
    // Open for the version it was opened on: a saved change moves the
    // version and closes the editor over the saved list.
    const [editingVersion, setEditingVersion] = useState<number | null>(null);
    const editing = editingVersion === version;
    const architectureId = policy?.architecture_document_id ?? null;
    const requiredIds = (policy?.required_document_ids ?? []).filter(id => id !== architectureId);
    const scopes = policy?.required_source_scopes ?? {};
    const hidden = Boolean(policy?.hasHiddenSources);
    // The server sends no id for an architecture document this viewer cannot
    // read: one is chosen, it just is not visible here.
    const architectureHidden = !architectureId && hidden;
    const listed = Boolean(architectureId) || architectureHidden || requiredIds.length > 0;
    const canChange = context.canConfigure && !hidden;
    const title = (id: string) =>
        context.documents.find(document => document.id === id)?.title ?? id;
    const label = (id: string, purpose: string) =>
        scopes[id] ? t("documents.scoped", { label: purpose }) : purpose;
    const pinnedVersion = (id: string) =>
        scopes[id] ? t("version", { version: scopes[id].version }) : null;

    return (
        <section aria-labelledby="context-company">
            <SideHeading
                id="context-company"
                aside={
                    canChange && architectureId && !editing ? (
                        <TextAction
                            // A short word (更改) still gets a 40px target on a phone, its
                            // text kept flush with the column's right edge.
                            className="@max-sm:justify-end font-semibold"
                            aria-label={t("documents.changeName")}
                            disabled={busy}
                            onClick={() => setEditingVersion(version)}
                        >
                            {t("documents.change")}
                        </TextAction>
                    ) : null
                }
            >
                {tw("companyDocuments")}
            </SideHeading>
            {hidden ? (
                <Notice tone="warn" compact>
                    {tw("hiddenConfiguration")}
                </Notice>
            ) : null}
            {editing ? (
                <PolicyEditor
                    context={context}
                    busy={busy}
                    onCancel={() => setEditingVersion(null)}
                    onSave={onSave}
                />
            ) : listed ? (
                <>
                    <DocList>
                        {architectureId ? (
                            <DocRow
                                icon={<Building2 />}
                                title={title(architectureId)}
                                label={label(architectureId, t("documents.architecture"))}
                                version={pinnedVersion(architectureId)}
                            />
                        ) : architectureHidden ? (
                            <DocRow
                                icon={<EyeOff />}
                                title={t("documents.architectureHidden")}
                                label={t("documents.architecture")}
                                muted
                            />
                        ) : null}
                        {requiredIds.map(id => (
                            <DocRow
                                key={id}
                                icon={<FileText />}
                                title={title(id)}
                                label={label(id, t("documents.required"))}
                                version={pinnedVersion(id)}
                            />
                        ))}
                    </DocList>
                    <p className="text-ink-3 mt-2 text-[12px] leading-[17px]">
                        {t("documents.note")}
                    </p>
                </>
            ) : !context.canConfigure && !policy ? (
                // The server sends members no company choice at all, so
                // whether any are chosen is not known here: say who sets them.
                <p className="text-ink-3 mt-2.5 text-[13px] leading-[19px]">
                    {t("documents.companyMember")}
                </p>
            ) : (
                <QuietEmpty className="mt-2.5 text-[13px] leading-[19px]">
                    <p className="text-ink font-medium">{t("documents.companyEmpty")}</p>
                    <p className="mt-0.5">
                        {t("documents.companyEmptyBody")}{" "}
                        {context.canConfigure ? null : t("documents.companyEmptyMember")}
                    </p>
                    {canChange ? (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className={cn(outlineSm, "mt-2.5")}
                            disabled={busy}
                            onClick={() => setEditingVersion(version)}
                        >
                            {t("documents.choose")}
                        </Button>
                    ) : null}
                </QuietEmpty>
            )}
            {error ? (
                <div className="mt-2">
                    <InlineAlert>{error}</InlineAlert>
                </div>
            ) : null}
        </section>
    );
}

/**
 * The company documents, drafted: the architecture from a list, the other
 * required documents as checkboxes, both narrowed by one search. Choosing a
 * document as the architecture takes it off the required list. Cancel waits
 * for a save on its way, so a save that fails comes back to the draft.
 */
function PolicyEditor({
    context,
    busy,
    onCancel,
    onSave,
}: {
    context: WeeklyReviewContextDto;
    busy: boolean;
    onCancel: () => void;
    onSave: (architectureId: string, requiredIds: string[]) => Promise<void>;
}) {
    const t = useTranslations("vantage.context");
    const tw = useTranslations("vantage.weeklyReview");
    const policy = context.policy;
    const [architecture, setArchitecture] = useState(policy?.architecture_document_id ?? "");
    const [required, setRequired] = useState(policy?.required_document_ids ?? []);
    const [search, setSearch] = useState("");
    const blocked = busy || !context.canConfigure || Boolean(policy?.hasHiddenSources);
    const dirty =
        architecture !== (policy?.architecture_document_id ?? "") ||
        !sameIds(required, policy?.required_document_ids ?? []);
    const matching = matchingDocuments(context.documents, search);
    // The chosen architecture stays a choice while a search hides it.
    const options =
        architecture && !matching.some(document => document.id === architecture)
            ? [...context.documents.filter(document => document.id === architecture), ...matching]
            : matching;
    const requiredChoices = matching.filter(document => document.id !== architecture);

    return (
        <FormCard label={tw("companyDocuments")} className="mt-2.5">
            <p className="text-ink-2 text-[13px] leading-[19px]">{t("documents.policyHint")}</p>
            <Field htmlFor="context-company-search" label={tw("searchDocuments")}>
                <Input
                    id="context-company-search"
                    type="search"
                    value={search}
                    className="@max-sm:h-10"
                    onChange={event => setSearch(event.target.value)}
                />
            </Field>
            <Field htmlFor="context-architecture" label={t("documents.architecture")}>
                <Select
                    value={architecture || undefined}
                    disabled={blocked}
                    onValueChange={id => {
                        setArchitecture(id);
                        setRequired(previous => previous.filter(value => value !== id));
                    }}
                >
                    <SelectTrigger id="context-architecture" className={selectTrigger}>
                        <SelectValue placeholder={tw("selectDocument")} />
                    </SelectTrigger>
                    <SelectContent>
                        {options.map(document => (
                            <SelectItem key={document.id} value={document.id}>
                                {document.title}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </Field>
            <div role="group" aria-labelledby="context-required-label" className="min-w-0">
                <div className="flex items-baseline justify-between gap-3">
                    <p
                        id="context-required-label"
                        className="text-ink text-[13px] font-medium leading-[18px]"
                    >
                        {t("documents.requiredLabel")}
                    </p>
                    <span className="text-ink-3 shrink-0 text-[12px] leading-[17px]">
                        {t.rich("documents.chosen", {
                            count: required.length,
                            n: chunks => <Mono>{chunks}</Mono>,
                        })}
                    </span>
                </div>
                <div className={checkList}>
                    {requiredChoices.map(document => (
                        <CheckRow
                            key={document.id}
                            label={document.title}
                            checked={required.includes(document.id)}
                            disabled={blocked}
                            onCheckedChange={checked =>
                                setRequired(previous =>
                                    checked
                                        ? [...previous, document.id]
                                        : previous.filter(id => id !== document.id)
                                )
                            }
                        />
                    ))}
                </div>
                {!matching.length ? (
                    <p className="text-ink-3 mt-1.5 text-[13px] leading-[19px]">
                        {tw("noDocumentsFound")}
                    </p>
                ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={outlineSm}
                    disabled={blocked || !architecture || !dirty}
                    onClick={() => void onSave(architecture, required)}
                >
                    {t("documents.savePolicy")}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={ghostSm}
                    disabled={busy}
                    onClick={onCancel}
                >
                    {t("cancel")}
                </Button>
            </div>
        </FormCard>
    );
}
