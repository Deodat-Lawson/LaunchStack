"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import type { V2Settings } from "../../v2-api";
import { InlineAlert, Notice } from "../look/parts";
import { ContextSection, Field, FormCard, QuietEmpty, ghostSm, lines, outlineSm } from "./fields";
import type { V2SettingsDraft } from "./useV2Settings";

const MAX_GOALS = 10;
const MAX_GOAL_LENGTH = 600;

/**
 * "Your goals": the numbered list every topic in the brief is weighed
 * against. Edit opens the list as one goal per line; saving keeps the
 * chosen agents as they were saved.
 */
export function GoalsSection({
    settings,
    loading,
    loadFailed,
    saving,
    canEdit,
    reload,
    save,
}: {
    settings: V2Settings | null;
    loading: boolean;
    loadFailed: boolean;
    saving: boolean;
    canEdit: boolean;
    reload: () => Promise<void>;
    save: (next: V2SettingsDraft) => Promise<boolean>;
}) {
    const t = useTranslations("vantage.context");
    const tv = useTranslations("vantage.v2");
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState("");
    const [failed, setFailed] = useState(false);
    const goals = settings?.goals ?? [];
    const draftGoals = lines(draft);
    const valid =
        draftGoals.length <= MAX_GOALS && draftGoals.every(goal => goal.length <= MAX_GOAL_LENGTH);
    const dirty = JSON.stringify(draftGoals) !== JSON.stringify(goals);

    function open() {
        setDraft(goals.join("\n"));
        setFailed(false);
        setEditing(true);
    }

    async function submit() {
        if (!settings || !canEdit || !valid || saving) return;
        setFailed(false);
        try {
            const done = await save({ goals: draftGoals, personaIds: settings.personaIds });
            if (done) {
                setEditing(false);
                toast.success(t("goals.saved"));
            }
        } catch {
            setFailed(true);
        }
    }

    return (
        <ContextSection
            id="context-goals"
            title={t("goals.title")}
            sub={t("goals.sub")}
            action={
                canEdit && settings && !editing && goals.length ? (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={ghostSm}
                        aria-label={t("goals.editName")}
                        onClick={open}
                    >
                        <Pencil aria-hidden="true" className="size-3.5" />
                        {t("goals.edit")}
                    </Button>
                ) : null
            }
        >
            {loading ? (
                <p role="status" className="text-ink-3 mt-3 text-[14px] leading-[21px]">
                    {tv("settingsLoading")}
                </p>
            ) : null}
            {loadFailed ? (
                <Notice
                    tone="bad"
                    className="mt-3"
                    action={
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className={outlineSm}
                            onClick={() => void reload()}
                        >
                            {t("tryAgain")}
                        </Button>
                    }
                >
                    {tv("settingsLoadFailed")}
                </Notice>
            ) : null}
            {settings && editing ? (
                <FormCard label={t("goals.editName")} className="mt-3">
                    <Field
                        htmlFor="context-goals-field"
                        label={t("goals.label")}
                        hint={t("goals.hint")}
                        hintId="context-goals-hint"
                    >
                        <Textarea
                            id="context-goals-field"
                            // Opened on request: the field it opened is where you type next.
                            autoFocus
                            value={draft}
                            disabled={saving}
                            aria-describedby="context-goals-hint"
                            aria-invalid={!valid || undefined}
                            className="min-h-[104px] leading-[21px]"
                            onChange={event => {
                                setDraft(event.target.value);
                                setFailed(false);
                            }}
                        />
                    </Field>
                    {failed ? <InlineAlert>{tv("settingsSaveFailed")}</InlineAlert> : null}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className={outlineSm}
                            disabled={saving || !valid || !dirty}
                            onClick={() => void submit()}
                        >
                            {t("goals.save")}
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className={ghostSm}
                            disabled={saving}
                            onClick={() => setEditing(false)}
                        >
                            {t("cancel")}
                        </Button>
                    </div>
                </FormCard>
            ) : null}
            {settings && !editing ? (
                goals.length ? (
                    <ol className="border-line mt-3 border-t">
                        {goals.map((goal, index) => (
                            <li
                                key={`${index}:${goal}`}
                                className="border-line-2 text-ink grid grid-cols-[24px_minmax(0,1fr)] gap-2.5 border-b py-2.5 text-[16px] leading-6"
                            >
                                <span
                                    aria-hidden="true"
                                    className="text-ink-3 font-mono text-[12px] tabular-nums leading-[22px]"
                                >
                                    {index + 1}
                                </span>
                                <span className="min-w-0 break-words">{goal}</span>
                            </li>
                        ))}
                    </ol>
                ) : (
                    <QuietEmpty>
                        <p>{t("goals.empty")}</p>
                        {canEdit ? (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className={cn(outlineSm, "mt-2.5")}
                                onClick={open}
                            >
                                {t("goals.add")}
                            </Button>
                        ) : null}
                    </QuietEmpty>
                )
            ) : null}
        </ContextSection>
    );
}
