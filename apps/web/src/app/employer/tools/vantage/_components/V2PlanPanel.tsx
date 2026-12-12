"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "~/components/ui/button";
import { Card } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
import type { WeeklyReviewDto } from "../api";
import { VantageApiError } from "../api";
import {
    v2Api,
    type V2Action,
    type V2Plan,
    type V2Settings,
    type V2Task,
    type V2TaskPatch,
    type V2Carryover,
} from "../v2-api";
import { Field, FormError, StatusWord } from "./Primitives";
import { ReviewCitationChips, reviewSources } from "./ReviewCitationChips";
import { useVantageFormat } from "../_lib/format";

const SAFE_REASONS = [
    "task_authority_revoked",
    "task_authority_unavailable",
    "task_deadline",
    "task_execution_failed",
    "task_output_limit",
    "task_result_refs_invalid",
    "task_result_size",
    "task_read_failed",
    "task_source_unavailable",
    "task_provider_unavailable",
    "provider_input_budget_exceeded",
    "provider_attempt_timeout",
    "task_journal_refused",
    "task_journal_unavailable",
    "task_retrying_automatically",
    "task_retry_exhausted",
] as const;

function textSignature(text: string) {
    const normalized = text.normalize("NFKC").toLowerCase();
    return {
        exact: normalized.replace(/[^\p{L}\p{N}]/gu, ""),
        words: new Set(normalized.match(/\p{Script=Han}|[\p{L}\p{N}]+/gu) ?? []),
    };
}

function similarText(left: string, right: string) {
    const a = textSignature(left);
    const b = textSignature(right);
    if (a.exact && a.exact === b.exact) return true;
    const shared = [...a.words].filter(word => b.words.has(word)).length;
    return shared >= 2 && (2 * shared) / (a.words.size + b.words.size) >= 0.72;
}

function CarryoverDetails({ reviewId, taskId }: { reviewId: string; taskId: string }) {
    const t = useTranslations("vantage.v2");
    return (
        <details className="text-ink-3 text-sm">
            <summary className="cursor-pointer">{t("carryoverDetails")}</summary>
            <p className="break-all">{t("carryoverBriefId", { id: reviewId })}</p>
            <p className="break-all">{t("carryoverTaskId", { id: taskId })}</p>
        </details>
    );
}

/** Mounted only after the server confirms V2 visibility; no client-side env gate. */
export function V2PlanPanel({
    review,
    canEdit,
    onInspect,
}: {
    review: WeeklyReviewDto | null;
    canEdit: boolean;
    onInspect: (ref: string) => void;
}) {
    const t = useTranslations("vantage.v2");
    const reviewErrors = useTranslations("vantage.weeklyReview.errors");
    const fmt = useVantageFormat();
    const [settings, setSettings] = useState<V2Settings | null>(null);
    const [plan, setPlan] = useState<V2Plan | null>(null);
    const [carryover, setCarryover] = useState<V2Carryover[]>([]);
    const [hasUnavailableCarryover, setHasUnavailableCarryover] = useState(false);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [refreshRequired, setRefreshRequired] = useState(false);
    const [dirty, setDirty] = useState<Set<string>>(new Set());
    const [resetEpoch, setResetEpoch] = useState(0);
    const loadedVersions = useRef(new Map<string, number>());
    const alive = useRef(false);
    const pending = useRef(false);
    const reviewId = review?.id;
    const requireRegeneration = useCallback(
        (cause: unknown) => {
            if (
                !(cause instanceof VantageApiError) ||
                cause.status !== 409 ||
                cause.message !== "source_snapshot_regeneration_required"
            )
                return false;
            setPlan(null);
            setCarryover([]);
            setError(reviewErrors("sourceSnapshotRegenerate"));
            return true;
        },
        [reviewErrors]
    );
    const refresh = useCallback(
        async (discardDrafts = false) => {
            const response = reviewId ? await v2Api.plan(reviewId) : null;
            if (alive.current) {
                setPlan(response?.plan ?? null);
                setCarryover(response?.carryover ?? []);
                setHasUnavailableCarryover((response?.unavailableCarryoverCount ?? 0) > 0);
                const previousVersions = loadedVersions.current;
                const versions = new Map(
                    response?.plan?.tasks.map(task => [task.id, task.version]) ?? []
                );
                setDirty(previous =>
                    discardDrafts
                        ? new Set()
                        : new Set(
                              [...previous].filter(
                                  id =>
                                      versions.has(id) &&
                                      versions.get(id) === previousVersions.get(id)
                              )
                          )
                );
                loadedVersions.current = versions;
                if (discardDrafts) setResetEpoch(previous => previous + 1);
            }
        },
        [reviewId]
    );
    useEffect(() => {
        alive.current = true;
        let cancelled = false;
        setLoading(true);
        Promise.all([
            reviewId ? v2Api.settings() : Promise.resolve(null),
            reviewId ? v2Api.plan(reviewId) : Promise.resolve(null),
        ])
            .then(([nextSettings, response]) => {
                if (cancelled) return;
                setSettings(nextSettings);
                setPlan(response?.plan ?? null);
                setCarryover(response?.carryover ?? []);
                setHasUnavailableCarryover((response?.unavailableCarryoverCount ?? 0) > 0);
                loadedVersions.current = new Map(
                    response?.plan?.tasks.map(task => [task.id, task.version]) ?? []
                );
            })
            .catch(cause => {
                if (!cancelled && !requireRegeneration(cause)) setError(t("unavailable"));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
            alive.current = false;
        };
    }, [reviewId, t, requireRegeneration]);

    async function mutate(operation: () => Promise<unknown>) {
        if (!canEdit || pending.current || refreshRequired) return;
        pending.current = true;
        setBusy(true);
        setError(null);
        try {
            await operation();
            await refresh();
        } catch (cause) {
            if (!alive.current) return;
            if (requireRegeneration(cause)) return;
            if (cause instanceof VantageApiError && cause.status === 409) {
                // Approval is never replayed automatically against a newly fetched version.
                setError(t("stale"));
                try {
                    await refresh(true);
                } catch (refreshCause) {
                    if (!requireRegeneration(refreshCause)) setError(t("refreshFailed"));
                }
            } else if (
                cause instanceof VantageApiError &&
                cause.message === "plan_decomposition_empty"
            ) {
                setError(t("noTasksProposed"));
            } else if (cause instanceof VantageApiError && cause.status === 503 && plan) {
                setRefreshRequired(true);
                setError(t("temporarilyUnavailable"));
            } else setError(t("unavailable"));
        } finally {
            pending.current = false;
            if (alive.current) setBusy(false);
        }
    }
    async function refreshPlan() {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        try {
            await refresh();
            if (!alive.current) return;
            setError(null);
            setRefreshRequired(false);
        } catch (cause) {
            if (alive.current && !requireRegeneration(cause))
                setError(t(refreshRequired ? "temporarilyUnavailable" : "unavailable"));
        } finally {
            pending.current = false;
            if (alive.current) setBusy(false);
        }
    }
    const approved =
        plan !== null && plan.approvedVersion === plan.version && plan.approvedHash === plan.hash;
    const active =
        plan?.tasks.some(task => task.status === "queued" || task.status === "running") === true;
    useEffect(() => {
        if (!active || busy || refreshRequired || dirty.size > 0) return;
        const timer = setInterval(() => {
            void refresh().catch(cause => {
                if (alive.current && !requireRegeneration(cause)) setError(t("unavailable"));
            });
        }, 5000);
        return () => clearInterval(timer);
    }, [active, busy, refreshRequired, dirty.size, refresh, t, requireRegeneration]);
    const retrieval = review?.evidence.topicRetrieval;
    const degradation =
        retrieval && typeof retrieval === "object" && "degradation" in retrieval
            ? retrieval.degradation
            : null;
    const degraded =
        degradation !== null && typeof degradation === "object" && "reason" in degradation;
    const tasksByTopic = new Map<string, V2Task[]>();
    for (const task of plan?.tasks ?? []) {
        const key = task.originReviewId ? "carried:" + task.originReviewId : task.topicId;
        const tasks = tasksByTopic.get(key);
        if (tasks) tasks.push(task);
        else tasksByTopic.set(key, [task]);
    }
    const availableCarryover = [...carryover];
    for (const item of plan?.includedCarryover ?? [])
        if (!availableCarryover.some(candidate => candidate.task.id === item.taskId))
            availableCarryover.push({
                task: item.task,
                sourcePlanId: item.sourcePlanId,
                sourceReviewId: item.sourceReviewId,
                sourceWeek: item.sourceWeek,
                included: true,
            });
    const overlaps = new Map<string, Set<string>>();
    function addOverlap(task: V2Task, other: V2Task) {
        const titles = overlaps.get(task.id) ?? new Set<string>();
        titles.add(other.title);
        overlaps.set(task.id, titles);
    }
    if (!approved) {
        for (const item of availableCarryover) {
            const sourceTitle = item.topicTitle && textSignature(item.topicTitle).exact;
            // Generated report topic IDs are positions within that week's brief.
            const sameTopics = sourceTitle
                ? (review?.report.topics
                      .filter(topic => textSignature(topic.title).exact === sourceTitle)
                      .map(topic => topic.id) ?? [])
                : /^topic-\d+$/.test(item.task.topicId)
                  ? []
                  : [item.task.topicId];
            for (const task of sameTopics.flatMap(topicId => tasksByTopic.get(topicId) ?? [])) {
                if (
                    similarText(task.title, item.task.title) ||
                    similarText(task.description, item.task.description)
                ) {
                    addOverlap(task, item.task);
                    addOverlap(item.task, task);
                }
            }
        }
    }
    function overlapHint(taskId: string) {
        const titles = overlaps.get(taskId);
        return titles ? t("carryoverOverlap", { tasks: fmt.list([...titles]) }) : null;
    }
    return (
        <Card className="space-y-5 p-5" aria-busy={loading || busy}>
            <header className="space-y-1">
                <h2 className="text-ink font-semibold">{t("title")}</h2>
                <p className="text-ink-2 text-sm">{t("description")}</p>
            </header>
            {degraded ? (
                <p role="status" className="text-warn-ink text-sm">
                    {t("degraded")}
                </p>
            ) : null}
            <FormError message={error} />
            {loading ? (
                <p role="status" className="text-ink-3 text-sm">
                    {t("loading")}
                </p>
            ) : review ? (
                plan ? (
                    <section className="space-y-4" aria-label={t("tree")}>
                        <div className="flex flex-wrap items-center gap-3">
                            <p className="text-ink-2 text-sm">
                                {t("version", { version: plan.version })}
                            </p>
                            <StatusWord tone={approved ? "success" : "quiet"}>
                                {t(approved ? "approved" : "unapproved")}
                            </StatusWord>
                            <Button
                                disabled={
                                    !canEdit ||
                                    busy ||
                                    refreshRequired ||
                                    approved ||
                                    hasUnavailableCarryover ||
                                    dirty.size > 0 ||
                                    plan.tasks.some(
                                        task => task.assigneeType === "persona" && !task.workType
                                    )
                                }
                                onClick={() => void mutate(() => v2Api.approve(plan))}
                            >
                                {t("approve")}
                            </Button>
                            <Button
                                variant="ghost"
                                disabled={busy || (dirty.size > 0 && !refreshRequired)}
                                onClick={() => void refreshPlan()}
                            >
                                {t("refresh")}
                            </Button>
                        </div>
                        <p className="text-ink-3 text-sm">{t("approvalHint")}</p>
                        <p className="text-ink-3 break-all font-mono text-xs">
                            {t("hash", { hash: plan.hash })}
                        </p>
                        {availableCarryover.length || hasUnavailableCarryover ? (
                            <section
                                className="border-line space-y-3 rounded-md border p-4"
                                aria-label={t("carryoverTitle")}
                            >
                                <h3 className="font-semibold">{t("carryoverTitle")}</h3>
                                <p className="text-ink-2 text-sm">{t("carryoverHint")}</p>
                                {hasUnavailableCarryover ? (
                                    <div className="space-y-2">
                                        <p role="status" className="text-warn-ink text-sm">
                                            {t("carryoverUnavailable")}
                                        </p>
                                        <Button
                                            variant="outline"
                                            disabled={
                                                !canEdit ||
                                                busy ||
                                                refreshRequired ||
                                                dirty.size > 0
                                            }
                                            onClick={() =>
                                                void mutate(() =>
                                                    v2Api.includeCarryover(plan, {
                                                        clearUnavailable: true,
                                                    })
                                                )
                                            }
                                        >
                                            {t("carryoverClearUnavailable")}
                                        </Button>
                                    </div>
                                ) : null}
                                {availableCarryover.map(item => {
                                    const included =
                                        plan.includedCarryover?.some(
                                            selected => selected.taskId === item.task.id
                                        ) === true;
                                    return (
                                        <article
                                            key={item.task.id}
                                            className="border-line space-y-2 border-t pt-3"
                                        >
                                            <h4 className="font-medium">{item.task.title}</h4>
                                            <p className="text-ink-2 whitespace-pre-wrap text-sm">
                                                {item.task.description}
                                            </p>
                                            <p className="text-ink-3 text-sm">
                                                {t("carryoverFrom", {
                                                    week: fmt.dateLong(item.sourceWeek),
                                                })}
                                            </p>
                                            <CarryoverDetails
                                                reviewId={item.sourceReviewId}
                                                taskId={item.task.id}
                                            />
                                            {overlaps.has(item.task.id) ? (
                                                <p className="text-warn-ink text-sm">
                                                    {overlapHint(item.task.id)}
                                                </p>
                                            ) : null}
                                            <p className="text-ink-2 text-sm">
                                                {t(`status.${item.task.status}`)}
                                            </p>
                                            <Button
                                                variant={included ? "outline" : "secondary"}
                                                disabled={
                                                    !canEdit ||
                                                    busy ||
                                                    refreshRequired ||
                                                    approved ||
                                                    dirty.size > 0
                                                }
                                                onClick={() => {
                                                    void mutate(() =>
                                                        v2Api.includeCarryover(plan, {
                                                            taskId: item.task.id,
                                                            included: !included,
                                                        })
                                                    );
                                                }}
                                            >
                                                {t(
                                                    included
                                                        ? "carryoverRemove"
                                                        : "carryoverInclude"
                                                )}
                                            </Button>
                                        </article>
                                    );
                                })}
                            </section>
                        ) : null}
                        {[...tasksByTopic].map(([topicId, tasks]) => {
                            const topic = review.report.topics.find(item => item.id === topicId);
                            return (
                                <div
                                    key={topicId}
                                    className="border-line space-y-3 border-l-2 pl-4"
                                >
                                    {topicId.startsWith("carried:") ? (
                                        <h3 className="font-semibold">{t("carriedTasks")}</h3>
                                    ) : topic ? (
                                        <h3 className="font-semibold">{topic.title}</h3>
                                    ) : null}
                                    {tasks.map(task => (
                                        <V2TaskEditor
                                            key={`${task.id}:${task.version}:${resetEpoch}`}
                                            task={task}
                                            settings={settings}
                                            review={review}
                                            overlapHint={overlapHint(task.id)}
                                            onAnswer={answer =>
                                                void mutate(() => v2Api.answer(task, answer))
                                            }
                                            approved={approved}
                                            disabled={!canEdit || busy || refreshRequired}
                                            onInspect={onInspect}
                                            onDirty={value =>
                                                setDirty(previous => {
                                                    const next = new Set(previous);
                                                    if (value) next.add(task.id);
                                                    else next.delete(task.id);
                                                    return next;
                                                })
                                            }
                                            onSave={patch =>
                                                void mutate(() => v2Api.edit(task, patch))
                                            }
                                            onDelete={() => void mutate(() => v2Api.remove(task))}
                                            onAction={(action, result) =>
                                                void mutate(() =>
                                                    v2Api.action(task, action, result)
                                                )
                                            }
                                        />
                                    ))}
                                </div>
                            );
                        })}
                        {plan.discarded.length ? (
                            <p className="text-ink-3 text-sm">
                                {t("discarded", { count: plan.discarded.length })}
                            </p>
                        ) : null}
                    </section>
                ) : (
                    <Button
                        disabled={!canEdit || busy}
                        onClick={() => void mutate(() => v2Api.create(review.id))}
                    >
                        {t("create")}
                    </Button>
                )
            ) : (
                <p className="text-ink-3 text-sm">{t("needsBrief")}</p>
            )}
        </Card>
    );
}

function V2TaskEditor({
    task,
    settings,
    review,
    overlapHint,
    onAnswer,
    approved,
    disabled,
    onInspect,
    onDirty,
    onSave,
    onDelete,
    onAction,
}: {
    task: V2Task;
    settings: V2Settings | null;
    review: WeeklyReviewDto;
    overlapHint: string | null;
    onAnswer: (answer: string) => void;
    approved: boolean;
    disabled: boolean;
    onInspect: (ref: string) => void;
    onDirty: (dirty: boolean) => void;
    onSave: (patch: V2TaskPatch) => void;
    onDelete: () => void;
    onAction: (action: V2Action, result?: string) => void;
}) {
    const t = useTranslations("vantage.v2");
    const fmt = useVantageFormat();
    const reasonText = (reason: string) => {
        const known = SAFE_REASONS.find(code => code === reason);
        return known ? t(`reasons.${known}`) : t("reasons.unknown");
    };
    const [title, setTitle] = useState(task.title);
    const [description, setDescription] = useState(task.description);
    const [acceptanceCriterion, setAcceptanceCriterion] = useState(task.acceptanceCriterion);
    const [workType, setWorkType] = useState(task.workType);
    const [priority, setPriority] = useState(task.priority);
    const [assignee, setAssignee] = useState(
        task.assigneeType === "owner" ? "owner" : task.assigneeId
    );
    const [notes, setNotes] = useState("");
    const [answer, setAnswer] = useState("");
    const completionNote = notes.trim();
    const [changed, setChanged] = useState(false);
    function change() {
        setChanged(true);
        onDirty(true);
    }
    const terminal = task.status === "completed" || task.status === "cancelled";
    const ownerTodo = task.assigneeType === "owner" && task.status === "todo";
    const canAct = approved && (ownerTodo || (task.assigneeType === "persona" && !terminal));
    const expired =
        task.status === "running" &&
        !!task.latestAttempt?.leaseUntil &&
        Date.parse(task.latestAttempt.leaseUntil) <= Date.now();
    const selectedPersonas =
        settings?.personas.filter(persona => settings.personaIds.includes(persona.id)) ?? [];
    const topic = review.report.topics.find(item => item.id === task.topicId);
    const topicTitle = task.originReviewId ? task.originTopicTitle : topic?.title;
    return (
        <article className="border-line space-y-3 rounded-lg border p-4" aria-label={task.title}>
            {topicTitle ? <p className="text-ink-3 text-sm">{topicTitle}</p> : null}
            {task.originWeek ? (
                <p className="text-ink-3 text-sm">
                    {t("carryoverFrom", { week: fmt.dateLong(task.originWeek) })}
                </p>
            ) : null}
            {task.originReviewId ? (
                <CarryoverDetails reviewId={task.originReviewId} taskId={task.id} />
            ) : null}
            {overlapHint ? <p className="text-warn-ink text-sm">{overlapHint}</p> : null}
            {task.status === "waiting_input" && task.question ? (
                <fieldset disabled={disabled || changed} className="space-y-2">
                    <p className="whitespace-pre-wrap text-sm">{task.question}</p>
                    <Field label={t("ownerAnswer")} htmlFor={`${task.id}-answer`}>
                        <Textarea
                            id={`${task.id}-answer`}
                            value={answer}
                            maxLength={2000}
                            onChange={event => setAnswer(event.target.value)}
                        />
                    </Field>
                    <Button disabled={!answer.trim()} onClick={() => onAnswer(answer.trim())}>
                        {t("answerAndResume")}
                    </Button>
                </fieldset>
            ) : null}
            <StatusWord
                tone={
                    task.status === "failed"
                        ? "danger"
                        : task.status === "completed"
                          ? "success"
                          : "quiet"
                }
            >
                {t(`status.${task.status}`)}
            </StatusWord>
            {task.reason || expired ? (
                <p className="text-ink-2 text-sm">
                    {t("reason", { reason: reasonText(task.reason ?? "task_deadline") })}
                </p>
            ) : null}
            {task.latestAttempt ? (
                <div className="text-ink-3 space-y-1 text-sm">
                    <p>
                        {t("latestAttempt", {
                            number: task.latestAttempt.number,
                            status: t(`status.${task.latestAttempt.status}`),
                        })}
                    </p>
                    {task.latestAttempt.reason ? (
                        <p>{t("reason", { reason: reasonText(task.latestAttempt.reason) })}</p>
                    ) : null}
                    {task.latestAttempt.leaseUntil ? (
                        <p>
                            {t("attemptLease", {
                                date: fmt.dateTime(task.latestAttempt.leaseUntil),
                            })}
                        </p>
                    ) : null}
                </div>
            ) : null}
            <fieldset disabled={disabled} className="space-y-3">
                <Field label={t("taskTitle")} htmlFor={`${task.id}-title`}>
                    <Input
                        id={`${task.id}-title`}
                        value={title}
                        maxLength={200}
                        onChange={event => {
                            setTitle(event.target.value);
                            change();
                        }}
                    />
                </Field>
                <Field label={t("taskDescription")} htmlFor={`${task.id}-description`}>
                    <Textarea
                        id={`${task.id}-description`}
                        value={description}
                        maxLength={3000}
                        onChange={event => {
                            setDescription(event.target.value);
                            change();
                        }}
                    />
                </Field>
                <Field label={t("acceptanceCriterion")} htmlFor={`${task.id}-acceptance`}>
                    <Textarea
                        id={`${task.id}-acceptance`}
                        value={acceptanceCriterion}
                        maxLength={1000}
                        onChange={event => {
                            setAcceptanceCriterion(event.target.value);
                            if (assignee !== "owner") setWorkType(undefined);
                            change();
                        }}
                    />
                </Field>
                <Field label={t("priority")}>
                    <Select
                        value={priority}
                        onValueChange={value => {
                            setPriority(value as V2Task["priority"]);
                            change();
                        }}
                    >
                        <SelectTrigger aria-label={t("priority")}>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {(["low", "medium", "high"] as const).map(value => (
                                <SelectItem key={value} value={value}>
                                    {t(`priorities.${value}`)}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </Field>
                <Field label={t("assignee")}>
                    <Select
                        value={assignee}
                        onValueChange={value => {
                            setAssignee(value);
                            if (value !== "owner") setWorkType(undefined);
                            change();
                        }}
                    >
                        <SelectTrigger aria-label={t("assignee")}>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="owner">{t("owner")}</SelectItem>
                            {selectedPersonas.map(persona => (
                                <SelectItem key={persona.id} value={persona.id}>
                                    {persona.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </Field>
                <Field label={t("workType")}>
                    <Select
                        value={workType ?? ""}
                        onValueChange={value => {
                            setWorkType(value as V2Task["workType"]);
                            if (value === "human_action") setAssignee("owner");
                            change();
                        }}
                    >
                        <SelectTrigger aria-label={t("workType")}>
                            <SelectValue placeholder={t("chooseWorkType")} />
                        </SelectTrigger>
                        <SelectContent>
                            {(["analysis", "comparison", "draft", "human_action"] as const).map(
                                value => (
                                    <SelectItem key={value} value={value}>
                                        {t(`workTypes.${value}`)}
                                    </SelectItem>
                                )
                            )}
                        </SelectContent>
                    </Select>
                </Field>
                {assignee !== "owner" && !workType ? (
                    <p className="text-ink-2 text-sm">{t("confirmReadOnlyWork")}</p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                    <Button
                        variant="outline"
                        disabled={
                            !changed ||
                            !title.trim() ||
                            !description.trim() ||
                            !acceptanceCriterion.trim() ||
                            (assignee !== "owner" && (!workType || workType === "human_action"))
                        }
                        onClick={() =>
                            onSave({
                                title,
                                description,
                                acceptanceCriterion,
                                workType,
                                priority,
                                assigneeType: assignee === "owner" ? "owner" : "persona",
                                assigneeId: assignee === "owner" ? "" : assignee,
                            })
                        }
                    >
                        {t("saveTask")}
                    </Button>
                    <Button variant="ghost" onClick={onDelete}>
                        {t("deleteTask")}
                    </Button>
                </div>
            </fieldset>
            {task.provenance === "grounded" && task.refs.length ? (
                task.originReviewId ? (
                    <p className="text-ink-3 text-sm">{t("carriedEvidence")}</p>
                ) : (
                    <ReviewCitationChips
                        refs={task.refs}
                        sources={reviewSources(review)}
                        onInspect={onInspect}
                    />
                )
            ) : (
                <p className="text-ink-3 text-sm">{t("uncited")}</p>
            )}
            {task.structuredResult ? (
                <section className="bg-panel-2 space-y-3 rounded-md p-3" aria-label={t("result")}>
                    <h4>{t("result")}</h4>
                    <p className="whitespace-pre-wrap text-sm">{task.structuredResult.summary}</p>
                    {task.structuredResult.claims.length ? (
                        <div className="space-y-2">
                            <h5>{t("findings")}</h5>
                            {task.structuredResult.claims.map((claim, index) => (
                                <div key={index} className="space-y-1">
                                    <p className="whitespace-pre-wrap text-sm">{claim.text}</p>
                                    {task.originReviewId ? (
                                        <p className="text-ink-3 text-sm">{t("carriedEvidence")}</p>
                                    ) : (
                                        <ReviewCitationChips
                                            refs={claim.refs}
                                            sources={reviewSources(review)}
                                            onInspect={onInspect}
                                        />
                                    )}
                                </div>
                            ))}
                        </div>
                    ) : null}
                    {task.structuredResult.unknowns.length ? (
                        <div>
                            <h5>{t("openQuestions")}</h5>
                            <ul className="list-disc space-y-1 pl-5 text-sm">
                                {task.structuredResult.unknowns.map((question, index) => (
                                    <li key={index}>{question}</li>
                                ))}
                            </ul>
                        </div>
                    ) : null}
                    {task.structuredResult.disposition === "blocked" ||
                    task.status === "submitted" ? (
                        <p className="text-ink-3 text-sm">
                            {t(
                                task.structuredResult.disposition === "blocked"
                                    ? "resultBlocked"
                                    : "resultReview"
                            )}
                        </p>
                    ) : null}
                </section>
            ) : task.result ? (
                <div className="bg-panel-2 space-y-1 rounded-md p-3">
                    <h4>{t(task.assigneeType === "owner" ? "notes" : "result")}</h4>
                    <p className="whitespace-pre-wrap text-sm">{task.result}</p>
                </div>
            ) : null}
            {canAct ? (
                <fieldset disabled={disabled || changed} className="space-y-3">
                    {ownerTodo ? (
                        <Field
                            label={t("notes")}
                            htmlFor={`${task.id}-notes`}
                            hint={t("manualHint")}
                        >
                            <Textarea
                                id={`${task.id}-notes`}
                                value={notes}
                                maxLength={12000}
                                onChange={event => setNotes(event.target.value)}
                            />
                        </Field>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                        {task.assigneeType === "persona" &&
                        (task.status === "queued" ||
                            task.status === "failed" ||
                            task.status === "blocked" ||
                            expired) ? (
                            <Button onClick={() => onAction("run")}>{t("run")}</Button>
                        ) : null}
                        {task.status === "submitted" ? (
                            <>
                                <Button onClick={() => onAction("accept")}>{t("accept")}</Button>
                                <Button variant="outline" onClick={() => onAction("rework")}>
                                    {t("rework")}
                                </Button>
                            </>
                        ) : null}
                        {ownerTodo ? (
                            <Button
                                disabled={!completionNote}
                                onClick={() => onAction("complete", completionNote)}
                            >
                                {t("complete")}
                            </Button>
                        ) : null}
                        <Button variant="ghost" onClick={() => onAction("cancel")}>
                            {t("cancel")}
                        </Button>
                    </div>
                </fieldset>
            ) : null}
        </article>
    );
}
