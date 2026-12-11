"use client";

import { useState, type ReactNode } from "react";
import { Plus, Star, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import type { WeeklyReviewContextDto } from "../../api";
import { InlineAlert, Mono, Notice, SideHeading } from "../look/parts";
import { matchingDocuments } from "./CompanyDocuments";
import {
    CheckRow,
    DocList,
    DocRow,
    Field,
    FormCard,
    TextAction,
    checkList,
    ghostSm,
    outlineSm,
    sameIds,
} from "./fields";

export const MAX_STARS = 8;

/**
 * "Your starred documents": up to eight documents only your own brief reads.
 * Each row shows its pinned version, when it is limited to passages, beside
 * its × (`onRemove` unstars it at once and offers Undo). Star a document
 * opens the choice in place. `after` goes under the actions (Limit a
 * document to certain passages).
 */
export function StarredDocuments({
    context,
    busy,
    error,
    onSave,
    onRemove,
    after,
}: {
    context: WeeklyReviewContextDto;
    busy: boolean;
    error?: string;
    onSave: (starIds: string[]) => Promise<void>;
    onRemove: (id: string) => Promise<void>;
    after?: ReactNode;
}) {
    const t = useTranslations("vantage.context");
    const tw = useTranslations("vantage.weeklyReview");
    const preferences = context.preferences;
    const version = preferences?.version ?? 0;
    const [pickingVersion, setPickingVersion] = useState<number | null>(null);
    const picking = pickingVersion === version;
    const stars = preferences?.star_document_ids ?? [];
    const scopes = preferences?.star_source_scopes ?? {};
    const blocked = busy || Boolean(preferences?.hasHiddenSources);
    const title = (id: string) =>
        context.documents.find(document => document.id === id)?.title ?? id;
    const mono = (chunks: ReactNode) => <Mono>{chunks}</Mono>;

    return (
        <section aria-labelledby="context-stars">
            <SideHeading
                id="context-stars"
                aside={t.rich("documents.starredCount", {
                    count: stars.length,
                    total: MAX_STARS,
                    n: mono,
                })}
            >
                {tw("yourStarredDocuments")}
            </SideHeading>
            {preferences?.hasHiddenSources ? (
                <Notice tone="warn" compact>
                    {tw("hiddenConfiguration")}
                </Notice>
            ) : null}
            {picking ? (
                <StarPicker
                    documents={context.documents}
                    stars={stars}
                    busy={busy}
                    blocked={blocked}
                    onCancel={() => setPickingVersion(null)}
                    onSave={onSave}
                />
            ) : stars.length ? (
                <DocList>
                    {stars.map(id => (
                        <DocRow
                            key={id}
                            icon={<Star />}
                            title={title(id)}
                            label={
                                scopes[id]
                                    ? t("documents.scoped", { label: t("documents.star") })
                                    : t("documents.star")
                            }
                            version={
                                scopes[id] ? t("version", { version: scopes[id].version }) : null
                            }
                            action={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="text-ink-3 hover:text-ink @max-sm:size-10 @max-sm:-my-2.5 -my-0.5 size-6"
                                    aria-label={t("documents.remove", { title: title(id) })}
                                    disabled={blocked}
                                    onClick={() => void onRemove(id)}
                                >
                                    <X aria-hidden="true" className="size-3.5" />
                                </Button>
                            }
                        />
                    ))}
                </DocList>
            ) : (
                <p className="text-ink-3 mt-2.5 text-[13px] leading-[19px]">
                    {t("documents.starredEmpty")}
                </p>
            )}
            {error ? (
                <div className="mt-2">
                    <InlineAlert>{error}</InlineAlert>
                </div>
            ) : null}
            <div className="mt-2 flex flex-col items-start gap-0.5">
                {picking ? null : (
                    <TextAction
                        className="text-[14px] font-normal"
                        disabled={blocked}
                        onClick={() => setPickingVersion(version)}
                    >
                        <Plus aria-hidden="true" className="size-3.5" />
                        {t("documents.starAction")}
                    </TextAction>
                )}
                {after}
            </div>
        </section>
    );
}

/**
 * Every readable document as a checkbox, up to eight checked, narrowed by a
 * search. Cancel waits for a save on its way, so a save that fails comes
 * back to the choice.
 */
function StarPicker({
    documents,
    stars,
    busy,
    blocked,
    onCancel,
    onSave,
}: {
    documents: WeeklyReviewContextDto["documents"];
    stars: string[];
    busy: boolean;
    blocked: boolean;
    onCancel: () => void;
    onSave: (starIds: string[]) => Promise<void>;
}) {
    const t = useTranslations("vantage.context");
    const tw = useTranslations("vantage.weeklyReview");
    const [chosen, setChosen] = useState(stars);
    const [search, setSearch] = useState("");
    const matching = matchingDocuments(documents, search);
    const dirty = !sameIds(chosen, stars);

    return (
        <FormCard label={t("documents.starAction")} className="mt-2.5">
            <Field htmlFor="context-star-search" label={tw("searchDocuments")}>
                <Input
                    id="context-star-search"
                    type="search"
                    value={search}
                    className="@max-sm:h-10"
                    onChange={event => setSearch(event.target.value)}
                />
            </Field>
            <div role="group" aria-labelledby="context-star-label" className="min-w-0">
                <div className="flex items-baseline justify-between gap-3">
                    <p
                        id="context-star-label"
                        className="text-ink text-[13px] font-medium leading-[18px]"
                    >
                        {t("documents.starPicker")}
                    </p>
                    <span className="text-ink-3 shrink-0 text-[12px] leading-[17px]">
                        {t.rich("documents.starredCount", {
                            count: chosen.length,
                            total: MAX_STARS,
                            n: chunks => <Mono>{chunks}</Mono>,
                        })}
                    </span>
                </div>
                <p className="text-ink-3 text-[12px] leading-[17px]">{t("documents.starHint")}</p>
                <div className={checkList}>
                    {matching.map(document => (
                        <CheckRow
                            key={document.id}
                            label={document.title}
                            checked={chosen.includes(document.id)}
                            disabled={
                                blocked ||
                                (!chosen.includes(document.id) && chosen.length >= MAX_STARS)
                            }
                            onCheckedChange={checked =>
                                setChosen(previous =>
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
                    disabled={blocked || !dirty || chosen.length > MAX_STARS}
                    onClick={() => void onSave(chosen)}
                >
                    {t("documents.saveStars")}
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
