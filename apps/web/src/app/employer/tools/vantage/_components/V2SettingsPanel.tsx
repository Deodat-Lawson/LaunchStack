"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "~/components/ui/button";
import { Card } from "~/components/ui/card";
import { Checkbox } from "~/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Textarea } from "~/components/ui/textarea";
import { v2Api, type V2Settings } from "../v2-api";
import { Field, FormError } from "./Primitives";
import { AgentCard } from "./look/AgentCard";

export function V2SettingsPanel({ canEdit }: { canEdit: boolean }) {
    const t = useTranslations("vantage.v2");
    const id = useId();
    const [settings, setSettings] = useState<V2Settings | null>(null);
    const [goals, setGoals] = useState("");
    const [personaIds, setPersonaIds] = useState<string[]>([]);
    const [opened, setOpened] = useState(false);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [feedback, setFeedback] = useState<
        "settingsSaved" | "settingsLoadFailed" | "settingsSaveFailed" | null
    >(null);
    const mounted = useRef(false);
    const savePending = useRef(false);

    function applySettings(next: V2Settings) {
        setSettings(next);
        setGoals(next.goals.join("\n"));
        setPersonaIds(next.personaIds);
    }

    useEffect(() => {
        if (!opened) return;
        mounted.current = true;
        let cancelled = false;
        void v2Api.settings().then(
            next => {
                if (cancelled) return;
                applySettings(next);
                setLoading(false);
            },
            () => {
                if (cancelled) return;
                setFeedback("settingsLoadFailed");
                setLoading(false);
            }
        );
        return () => {
            cancelled = true;
            mounted.current = false;
        };
    }, [opened]);

    const goalLines = goals
        .split("\n")
        .map(goal => goal.trim())
        .filter(Boolean);
    const validSettings =
        goalLines.length <= 10 &&
        goalLines.every(goal => goal.length <= 600) &&
        personaIds.length <= 12;

    async function saveSettings() {
        if (!canEdit || !validSettings || savePending.current) return;
        savePending.current = true;
        setSaving(true);
        setFeedback(null);
        try {
            const saved = await v2Api.saveSettings({ goals: goalLines, personaIds });
            if (mounted.current) {
                applySettings(saved);
                setFeedback("settingsSaved");
            }
        } catch {
            if (mounted.current) setFeedback("settingsSaveFailed");
        } finally {
            savePending.current = false;
            if (mounted.current) setSaving(false);
        }
    }

    return (
        <Card
            role="region"
            aria-labelledby={`${id}-settings`}
            aria-busy={opened && (loading || saving)}
            className="p-5"
        >
            <Collapsible
                onOpenChange={open => {
                    if (open) setOpened(true);
                }}
            >
                <h2 id={`${id}-settings`}>
                    <CollapsibleTrigger asChild>
                        <Button
                            variant="ghost"
                            className="group w-full justify-between text-base font-semibold"
                        >
                            {t("settingsTitle")}
                            <ChevronDown
                                aria-hidden="true"
                                className="group-data-[state=open]:rotate-180"
                            />
                        </Button>
                    </CollapsibleTrigger>
                </h2>
                <CollapsibleContent className="space-y-4 pt-4">
                    {loading ? (
                        <p role="status" className="text-ink-3 text-sm">
                            {t("settingsLoading")}
                        </p>
                    ) : null}
                    <FormError
                        message={feedback && feedback !== "settingsSaved" ? t(feedback) : null}
                    />
                    {settings ? (
                        <fieldset disabled={!canEdit || saving} className="space-y-3">
                            <Field label={t("goals")} htmlFor={`${id}-goals`} hint={t("goalsHint")}>
                                <Textarea
                                    id={`${id}-goals`}
                                    value={goals}
                                    onChange={event => {
                                        setGoals(event.target.value);
                                        setFeedback(null);
                                    }}
                                />
                            </Field>
                            <fieldset className="space-y-2">
                                <legend className="text-ink-2 mb-2 text-sm">{t("agents")}</legend>
                                {settings.personas.map(persona => (
                                    <label
                                        key={persona.id}
                                        className="flex items-center gap-2 text-sm"
                                    >
                                        <Checkbox
                                            checked={personaIds.includes(persona.id)}
                                            onCheckedChange={checked => {
                                                setPersonaIds(previous =>
                                                    checked === true
                                                        ? [...previous, persona.id]
                                                        : previous.filter(id => id !== persona.id)
                                                );
                                                setFeedback(null);
                                            }}
                                        />
                                        <span className="min-w-0 break-words">
                                            {persona.name}{" "}
                                            <span className="text-ink-3">({persona.role})</span>
                                        </span>
                                    </label>
                                ))}
                                {!settings.personas.length ? (
                                    <p className="text-ink-3 text-sm">{t("noAgents")}</p>
                                ) : null}
                            </fieldset>
                            <Button
                                variant="outline"
                                disabled={!validSettings}
                                onClick={() => void saveSettings()}
                            >
                                {t("saveSettings")}
                            </Button>
                        </fieldset>
                    ) : null}
                    {feedback === "settingsSaved" ? (
                        <p role="status" className="text-success-ink text-sm">
                            {t("settingsSaved")}
                        </p>
                    ) : null}
                    {settings?.personas
                        .filter(persona => settings.personaIds.includes(persona.id))
                        .map(persona => (
                            <AgentCard
                                key={persona.id}
                                personaId={persona.id}
                                name={persona.name}
                                description={persona.role}
                                canEdit={canEdit}
                            />
                        ))}
                </CollapsibleContent>
            </Collapsible>
        </Card>
    );
}
