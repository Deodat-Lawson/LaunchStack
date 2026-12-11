"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { parseIsoDate, weekStartOf } from "@launchstack/pipelines/vantage/week";
import { Button } from "~/components/ui/button";

import { weeklyReviewApi, type WeeklyReviewContextDto, type WeeklyReviewRoleDto } from "../api";
import { undoToast } from "../_lib/actions";
import { useVantageFormat } from "../_lib/format";
import { useWeeklyReviewData } from "../_lib/useWeeklyReviewData";
import { useWeeklyReviewErrorText } from "../_lib/weekly-review-errors";
import { PersonalTopics } from "../_components/PersonalTopics";
import { ReviewBusinessRoleForm } from "../_components/ReviewBusinessRoleForm";
import {
    SourceScopeEditor,
    type SourceChoice,
    type SourceScope,
} from "../_components/SourceScopeEditor";
import { AgentsSection } from "../_components/context/AgentsSection";
import { CompanyDocuments } from "../_components/context/CompanyDocuments";
import { GoalsSection } from "../_components/context/GoalsSection";
import { StarredDocuments } from "../_components/context/StarredDocuments";
import { ContextSection, outlineSm } from "../_components/context/fields";
import { useV2Settings } from "../_components/context/useV2Settings";
import { Columns, InlineAlert, Notice, Page, PageHeader } from "../_components/look/parts";

/** Fired once an Undo lands (`undoToast`), so whichever Vantage screen is open re-reads. */
const CHANGED = "vantage:changed";

/**
 * Context: what Vantage reads and weighs before it writes your brief. Your
 * goals, the topics you follow and your role on the left; the company's
 * documents, your starred documents and the agents on the right. Every list
 * is open as it is; each change opens in place of what it changes.
 */
export function ContextScreen({ week: initialWeek }: { week?: string | null }) {
    const t = useTranslations("vantage.context");
    const errorText = useWeeklyReviewErrorText();
    const week = weekStartOf(parseIsoDate(initialWeek) ?? new Date());
    const data = useWeeklyReviewData(week, { includeReport: false });
    const { reloadContext } = data;
    // An Undo re-reads what Context shows, even one clicked after leaving
    // Context and coming back.
    useEffect(() => {
        const reread = () => void reloadContext();
        window.addEventListener(CHANGED, reread);
        return () => window.removeEventListener(CHANGED, reread);
    }, [reloadContext]);
    const context = data.context;
    const role = data.roleContext;
    const failure = data.contextError ?? data.loadError;
    return (
        <Page>
            <PageHeader title={t("title")} sub={t("sub")} />
            {failure ? (
                <Notice
                    tone="bad"
                    className="mt-6"
                    action={
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className={outlineSm}
                            disabled={data.contextLoading}
                            onClick={() => void data.reloadContext()}
                        >
                            {t("tryAgain")}
                        </Button>
                    }
                >
                    {errorText(failure)}
                </Notice>
            ) : null}
            {!context && data.contextLoading ? (
                <p role="status" className="text-ink-3 mt-7 text-[14px] leading-[21px]">
                    {t("loading")}
                </p>
            ) : null}
            {data.enabled === false ? <Notice className="mt-6">{t("disabled")}</Notice> : null}
            {data.enabled && context && role ? (
                <ContextBody context={context} roleContext={role} reload={data.reloadContext} />
            ) : null}
        </Page>
    );
}

type Action = "company" | "stars" | "role";

function ContextBody({
    context,
    roleContext,
    reload,
}: {
    context: WeeklyReviewContextDto;
    roleContext: WeeklyReviewRoleDto;
    reload: () => Promise<unknown>;
}) {
    const t = useTranslations("vantage.context");
    const tw = useTranslations("vantage.weeklyReview");
    const fmt = useVantageFormat();
    const errorText = useWeeklyReviewErrorText();
    // Writes still on their way. Each waits for the one before it (an Undo
    // can be clicked while a form saves, and both move the same version), and
    // every list stays disabled until the last one has been read back.
    const [pending, setPending] = useState(0);
    const busy = pending > 0;
    const queue = useRef<Promise<unknown>>(Promise.resolve());
    const [errors, setErrors] = useState<Partial<Record<Action, string>>>({});
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const v2 = context.v2Enabled === true;
    const settings = useV2Settings(v2);
    const policy = context.policy;
    const preferences = context.preferences;
    const scopesFor = (scopes: Record<string, SourceScope> | undefined, ids: string[]) =>
        Object.fromEntries(Object.entries(scopes ?? {}).filter(([id]) => ids.includes(id)));

    /** Runs a write once the ones before it are done; the lists wait for it. */
    function write(work: () => Promise<unknown>) {
        setPending(count => count + 1);
        const run = queue.current.then(work, work);
        queue.current = run.catch(() => undefined);
        return run.finally(() => {
            if (mounted.current) setPending(count => count - 1);
        });
    }

    /** One change at a time: save, read everything back (versions move), then say so. */
    async function act(action: Action, work: () => Promise<unknown>, done: () => void) {
        if (busy) return;
        setErrors(previous => ({ ...previous, [action]: "" }));
        try {
            await write(async () => {
                await work();
                await reload();
            });
            done();
        } catch (error) {
            if (mounted.current)
                setErrors(previous => ({ ...previous, [action]: errorText(error) }));
        }
    }

    const title = (id: string) =>
        context.documents.find(document => document.id === id)?.title ?? id;
    const sourceChoices: SourceChoice[] = [];
    if (context.canConfigure && policy) {
        for (const id of [
            ...new Set(
                [policy.architecture_document_id, ...policy.required_document_ids].filter(
                    (id): id is string => Boolean(id)
                )
            ),
        ])
            sourceChoices.push({
                id,
                title: title(id),
                purpose:
                    id === policy.architecture_document_id
                        ? "company-architecture"
                        : "workspace-required",
                configurationVersion: policy.version,
                hasHiddenSources: policy.hasHiddenSources,
            });
    }
    for (const id of preferences?.star_document_ids ?? [])
        sourceChoices.push({
            id,
            title: title(id),
            purpose: "personal-star",
            configurationVersion: preferences!.version,
            hasHiddenSources: preferences!.hasHiddenSources,
        });

    /** Approve or clear a limit; failures go back to the editor, which shows them. */
    async function saveScope(source: SourceChoice, scope: SourceScope | null, version: number) {
        if (busy || source.hasHiddenSources) return;
        const personal = source.purpose === "personal-star";
        await write(async () => {
            const scopes = {
                ...(personal ? preferences?.star_source_scopes : policy?.required_source_scopes),
            };
            if (scope) scopes[source.id] = scope;
            else delete scopes[source.id];
            if (personal)
                await weeklyReviewApi.saveStars({
                    expectedVersion: version,
                    starDocumentIds: preferences?.star_document_ids ?? [],
                    starSourceScopes: scopes,
                });
            else
                await weeklyReviewApi.savePolicy({
                    expectedVersion: version,
                    architectureDocumentId: policy?.architecture_document_id ?? "",
                    requiredDocumentIds: policy?.required_document_ids ?? [],
                    requiredSourceScopes: scopes,
                });
            await reload();
        });
        toast.success(tw(personal ? "savedStars" : "savedContext"));
    }

    /**
     * Undo an unstar: on the starred list as it is saved now, put the
     * document back where it was, with the passage limit it had.
     */
    function restoreStar(id: string, place: number, scope: SourceScope | undefined) {
        return write(async () => {
            const latest = (await weeklyReviewApi.context()).preferences;
            // A save from here would drop the stars this viewer cannot see.
            if (latest?.hasHiddenSources) throw Error("partially_visible_configuration");
            const stars = latest?.star_document_ids ?? [];
            if (!stars.includes(id)) {
                const next = [...stars];
                next.splice(Math.max(0, Math.min(place, next.length)), 0, id);
                await weeklyReviewApi.saveStars({
                    expectedVersion: latest?.version ?? 0,
                    starDocumentIds: next,
                    starSourceScopes: {
                        ...scopesFor(latest?.star_source_scopes, next),
                        ...(scope ? { [id]: scope } : {}),
                    },
                });
            }
            await reload();
        });
    }

    /** Unstar at once; the toast's Undo stars it again, passage limit and all. */
    function removeStar(id: string) {
        const stars = preferences?.star_document_ids ?? [];
        const kept = stars.filter(star => star !== id);
        const scope = preferences?.star_source_scopes[id];
        return act(
            "stars",
            () =>
                weeklyReviewApi.saveStars({
                    expectedVersion: preferences?.version ?? 0,
                    starDocumentIds: kept,
                    starSourceScopes: scopesFor(preferences?.star_source_scopes, kept),
                }),
            () =>
                undoToast(
                    fmt,
                    t("documents.unstarred"),
                    () => restoreStar(id, stars.indexOf(id), scope),
                    title(id),
                    error => errorText(error)
                )
        );
    }

    const main = (
        <div className="space-y-8">
            {v2 ? (
                <GoalsSection
                    settings={settings.settings}
                    loading={settings.loading}
                    loadFailed={settings.loadFailed}
                    saving={settings.saving}
                    canEdit={roleContext.canEdit}
                    reload={settings.reload}
                    save={settings.save}
                />
            ) : null}
            <PersonalTopics />
            {roleContext.enabled ? (
                <ContextSection id="context-role" title={tw("yourRole")} sub={t("role.sub")}>
                    <ReviewBusinessRoleForm
                        // A saved change moves the version: show what was saved.
                        key={roleContext.version}
                        role={roleContext.role}
                        disabled={busy || !roleContext.canEdit}
                        readOnly={!roleContext.canEdit}
                        onSave={role =>
                            act(
                                "role",
                                () =>
                                    weeklyReviewApi.saveRole(
                                        role
                                            ? { ...role, expectedVersion: roleContext.version }
                                            : { role: null, expectedVersion: roleContext.version }
                                    ),
                                () => toast.success(tw("savedRole"))
                            )
                        }
                    />
                    {!roleContext.canEdit ? (
                        <p className="text-ink-3 mt-2 text-[12px] leading-[17px]">
                            {tw("roleReadOnly")}
                        </p>
                    ) : null}
                    {errors.role ? (
                        <div className="mt-2">
                            <InlineAlert>{errors.role}</InlineAlert>
                        </div>
                    ) : null}
                </ContextSection>
            ) : null}
        </div>
    );

    const side = (
        <>
            <CompanyDocuments
                context={context}
                busy={busy}
                error={errors.company}
                onSave={(architecture, required) =>
                    act(
                        "company",
                        () =>
                            weeklyReviewApi.savePolicy({
                                expectedVersion: policy?.version ?? 0,
                                architectureDocumentId: architecture,
                                requiredDocumentIds: required,
                                requiredSourceScopes: scopesFor(policy?.required_source_scopes, [
                                    architecture,
                                    ...required,
                                ]),
                            }),
                        () => toast.success(tw("savedContext"))
                    )
                }
            />
            <StarredDocuments
                context={context}
                busy={busy}
                error={errors.stars}
                onSave={stars =>
                    act(
                        "stars",
                        () =>
                            weeklyReviewApi.saveStars({
                                expectedVersion: preferences?.version ?? 0,
                                starDocumentIds: stars,
                                starSourceScopes: scopesFor(preferences?.star_source_scopes, stars),
                            }),
                        () => toast.success(tw("savedStars"))
                    )
                }
                onRemove={removeStar}
                after={
                    sourceChoices.length ? (
                        <SourceScopeEditor
                            sources={sourceChoices}
                            read={weeklyReviewApi.read}
                            disabled={busy}
                            scopedEnabled={context.scopedEvidenceEnabled}
                            onSave={saveScope}
                        />
                    ) : null
                }
            />
            {v2 && settings.settings ? (
                <AgentsSection
                    settings={settings.settings}
                    saving={settings.saving}
                    canEdit={roleContext.canEdit}
                    save={settings.save}
                />
            ) : null}
        </>
    );

    return <Columns main={main} side={side} />;
}
