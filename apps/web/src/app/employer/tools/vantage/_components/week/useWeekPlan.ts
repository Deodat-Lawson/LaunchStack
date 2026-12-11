"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { WeeklyReviewDto } from "../../api";
import { VantageApiError } from "../../api";
import {
    v2Api,
    type V2Action,
    type V2Carryover,
    type V2Plan,
    type V2Settings,
    type V2Task,
} from "../../v2-api";
import { availableCarryover, findOverlaps, isApproved, isIncluded } from "./plan-logic";

/**
 * Which notice the plan shows. `regenerate` is the frozen-source refusal: the
 * plan is cleared and the brief has to be written again.
 */
export type PlanError =
    | "stale"
    | "temporarilyUnavailable"
    | "refreshFailed"
    | "unavailable"
    | "regenerate";

/** An open task editor: the values being edited and the task version they started from. */
export type TaskDraft = {
    version: number;
    title: string;
    description: string;
    acceptanceCriterion: string;
    workType: V2Task["workType"];
    priority: V2Task["priority"];
    /** "owner", or a persona's ID. */
    assignee: string;
    /** Something was typed or chosen. Approval and the task's actions wait until it is saved or cancelled. */
    changed: boolean;
};

export const freshDraft = (task: V2Task): TaskDraft => ({
    version: task.version,
    title: task.title,
    description: task.description,
    acceptanceCriterion: task.acceptanceCriterion,
    workType: task.workType,
    priority: task.priority,
    assignee: task.assigneeType === "owner" ? "owner" : task.assigneeId,
    changed: false,
});

/**
 * The week's plan: its settings, the plan itself, last week's unfinished
 * work, and every change to them. The server is the only authority: each
 * change is sent with the version it was made against and the plan is read
 * again afterwards; a conflict reloads and never re-sends (approval least of
 * all); a 503 asks for a manual refresh before anything else is sent.
 *
 * Everything belongs to one brief: when the brief changes (another week, an
 * older version from History) the plan, its notices and every open task
 * editor start again, and answers still in flight for the old brief are
 * dropped. Open editors live here, keyed by task, so moving between the Plan
 * and Work stages keeps them, and a reload keeps every editor whose task did
 * not change underneath it.
 */
export function useWeekPlan({
    review,
    canEdit,
}: {
    /** The accepted brief, or null when V2 is off or there is no brief. */
    review: WeeklyReviewDto | null;
    canEdit: boolean;
}) {
    const reviewId = review?.id ?? null;
    const [settings, setSettings] = useState<V2Settings | null>(null);
    const [plan, setPlan] = useState<V2Plan | null>(null);
    const [carryover, setCarryover] = useState<V2Carryover[]>([]);
    const [hasUnavailableCarryover, setHasUnavailableCarryover] = useState(false);
    const [loading, setLoading] = useState(reviewId !== null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<PlanError | null>(null);
    const [refreshRequired, setRefreshRequired] = useState(false);
    const [drafts, setDrafts] = useState<Record<string, TaskDraft>>({});
    /** Bumped when a conflict discards every draft, so rows drop their typed text too. */
    const [resetEpoch, setResetEpoch] = useState(0);
    /** Answers and completion notes being typed, by task and version, so moving between stages keeps them. */
    const [texts, setTexts] = useState<Record<string, string>>({});
    /**
     * Which brief's answers are still wanted; every change of brief (and unmounting) moves it
     * on. A box rather than a number, so the effect's cleanup can hold the box itself.
     */
    const epoch = useRef({ value: 0 });
    const pending = useRef(false);
    // Another brief: start again before anything of the old one is drawn with it.
    const [loadedFor, setLoadedFor] = useState(reviewId);
    if (loadedFor !== reviewId) {
        epoch.current.value++;
        setLoadedFor(reviewId);
        setSettings(null);
        setPlan(null);
        setCarryover([]);
        setHasUnavailableCarryover(false);
        setLoading(reviewId !== null);
        setBusy(false);
        setError(null);
        setRefreshRequired(false);
        setDrafts({});
        setTexts({});
    }

    const requireRegeneration = useCallback((cause: unknown) => {
        if (
            !(cause instanceof VantageApiError) ||
            cause.status !== 409 ||
            cause.message !== "source_snapshot_regeneration_required"
        )
            return false;
        setPlan(null);
        setCarryover([]);
        setError("regenerate");
        return true;
    }, []);

    /**
     * Reads the plan again for the brief `mine` belongs to: the epoch taken
     * when the change, the manual refresh or the polling started, never the
     * one current when this runs. False, with nothing read or drawn, once
     * that brief is no longer shown, so an answer for one week cannot land
     * on another.
     */
    const refresh = useCallback(
        async (mine: number, discardDrafts = false) => {
            if (epoch.current.value !== mine) return false;
            const response = reviewId ? await v2Api.plan(reviewId) : null;
            if (epoch.current.value !== mine) return false;
            const next = response?.plan ?? null;
            setPlan(next);
            setCarryover(response?.carryover ?? []);
            setHasUnavailableCarryover((response?.unavailableCarryoverCount ?? 0) > 0);
            const tasks = new Map(next?.tasks.map(task => [task.id, task]) ?? []);
            setDrafts(previous => {
                const kept: Record<string, TaskDraft> = {};
                for (const [id, draft] of Object.entries(previous)) {
                    const task = tasks.get(id);
                    if (!task) continue;
                    // A task that changed underneath its editor starts again from the saved values.
                    kept[id] =
                        discardDrafts || task.version !== draft.version ? freshDraft(task) : draft;
                }
                return kept;
            });
            if (discardDrafts) {
                setResetEpoch(previous => previous + 1);
                setTexts({});
            }
            return true;
        },
        [reviewId]
    );

    useEffect(() => {
        const counter = epoch.current;
        const mine = ++counter.value;
        pending.current = false;
        if (!reviewId) return () => void ++counter.value;
        Promise.all([v2Api.settings(), v2Api.plan(reviewId)])
            .then(([nextSettings, response]) => {
                if (epoch.current.value !== mine) return;
                setSettings(nextSettings);
                setPlan(response?.plan ?? null);
                setCarryover(response?.carryover ?? []);
                setHasUnavailableCarryover((response?.unavailableCarryoverCount ?? 0) > 0);
            })
            .catch(cause => {
                if (epoch.current.value === mine && !requireRegeneration(cause))
                    setError("unavailable");
            })
            .finally(() => {
                if (epoch.current.value === mine) setLoading(false);
            });
        return () => void ++counter.value;
    }, [reviewId, requireRegeneration]);

    const closeDraft = (taskId: string) =>
        setDrafts(previous => {
            if (!previous[taskId]) return previous;
            const next = { ...previous };
            delete next[taskId];
            return next;
        });

    /**
     * Sends one change; true once the server accepted it and the plan was read
     * again. The change belongs to the brief shown when it started: if the
     * brief changes before the server answers, the answer, the reload and
     * `accepted` (what follows a success) are all dropped, and it says false.
     */
    async function mutate(
        operation: () => Promise<unknown>,
        accepted?: () => void
    ): Promise<boolean> {
        if (!canEdit || pending.current || refreshRequired) return false;
        const mine = epoch.current.value;
        pending.current = true;
        setBusy(true);
        setError(null);
        try {
            await operation();
            if (epoch.current.value !== mine) return false;
            accepted?.();
            return await refresh(mine);
        } catch (cause) {
            if (epoch.current.value !== mine || requireRegeneration(cause)) return false;
            if (cause instanceof VantageApiError && cause.status === 409) {
                // Approval is never replayed automatically against a newly fetched version.
                setError("stale");
                try {
                    await refresh(mine, true);
                } catch (refreshCause) {
                    if (epoch.current.value === mine && !requireRegeneration(refreshCause))
                        setError("refreshFailed");
                }
            } else if (cause instanceof VantageApiError && cause.status === 503 && plan) {
                setRefreshRequired(true);
                setError("temporarilyUnavailable");
            } else setError("unavailable");
            return false;
        } finally {
            if (epoch.current.value === mine) {
                pending.current = false;
                setBusy(false);
            }
        }
    }

    async function refreshPlan() {
        if (pending.current) return;
        const mine = epoch.current.value;
        pending.current = true;
        setBusy(true);
        try {
            if (!(await refresh(mine))) return;
            setError(null);
            setRefreshRequired(false);
        } catch (cause) {
            if (epoch.current.value === mine && !requireRegeneration(cause))
                setError(refreshRequired ? "temporarilyUnavailable" : "unavailable");
        } finally {
            if (epoch.current.value === mine) {
                pending.current = false;
                setBusy(false);
            }
        }
    }

    const approved = isApproved(plan);
    const dirty = Object.values(drafts).some(draft => draft.changed);
    const active =
        plan?.tasks.some(task => task.status === "queued" || task.status === "running") === true;
    useEffect(() => {
        if (!active || busy || refreshRequired || dirty) return;
        // The brief polling started for: a tick that fires after it changed reads nothing.
        const mine = epoch.current.value;
        const timer = setInterval(() => {
            void refresh(mine).catch(cause => {
                if (epoch.current.value === mine && !requireRegeneration(cause))
                    setError("unavailable");
            });
        }, 5000);
        return () => clearInterval(timer);
    }, [active, busy, refreshRequired, dirty, refresh, requireRegeneration]);

    const items = availableCarryover(carryover, plan);
    const personas = settings?.personas ?? [];
    return {
        settings,
        plan,
        loading,
        busy,
        error,
        refreshRequired,
        approved,
        /**
         * The plan could not be read (or its brief must be written again): there
         * may be one, so nothing may say "not yet" or offer to create it.
         */
        unread: !loading && plan === null && (error === "unavailable" || error === "regenerate"),
        hasUnavailableCarryover,
        /** Last week's tasks still to choose from. */
        offered: items.filter(item => !isIncluded(plan, item.task.id)),
        /** Last week's tasks chosen for this plan; they move into it on approval. */
        included: items.filter(item => isIncluded(plan, item.task.id)),
        /** Task ID → the titles it may duplicate. */
        overlaps: findOverlaps(review, plan, items, approved),
        /** The agents chosen in Context; only they can be given work. */
        chosenPersonas: personas.filter(persona => settings?.personaIds.includes(persona.id)),
        personaName: (id: string) => personas.find(persona => persona.id === id)?.name ?? null,
        drafts,
        dirty,
        resetEpoch,
        /** The answer or note being typed for a task: `kind` is "answer" or "notes". */
        text: (kind: "answer" | "notes", task: V2Task) =>
            texts[`${kind}:${task.id}:${task.version}`] ?? "",
        setText: (kind: "answer" | "notes", task: V2Task, value: string) =>
            setTexts(previous => ({ ...previous, [`${kind}:${task.id}:${task.version}`]: value })),
        canEdit,
        /** Nothing may change: no permission, a change in flight, or a refresh is owed. */
        locked: !canEdit || busy || refreshRequired,
        /** Approval waits for unsaved edits, inaccessible carried work and unclassified agent work. */
        approveBlocked:
            !canEdit ||
            busy ||
            refreshRequired ||
            approved ||
            hasUnavailableCarryover ||
            dirty ||
            plan?.tasks.some(task => task.assigneeType === "persona" && !task.workType) === true,
        openDraft: (task: V2Task) =>
            setDrafts(previous =>
                previous[task.id] ? previous : { ...previous, [task.id]: freshDraft(task) }
            ),
        updateDraft: (taskId: string, patch: Partial<TaskDraft>) =>
            setDrafts(previous =>
                previous[taskId]
                    ? { ...previous, [taskId]: { ...previous[taskId], ...patch, changed: true } }
                    : previous
            ),
        closeDraft,
        refreshPlan,
        create: () => (review ? mutate(() => v2Api.create(review.id)) : Promise.resolve(false)),
        approve: () => (plan ? mutate(() => v2Api.approve(plan)) : Promise.resolve(false)),
        include: (item: V2Carryover, included: boolean) =>
            plan
                ? mutate(() => v2Api.includeCarryover(plan, { taskId: item.task.id, included }))
                : Promise.resolve(false),
        clearUnavailable: () =>
            plan
                ? mutate(() => v2Api.includeCarryover(plan, { clearUnavailable: true }))
                : Promise.resolve(false),
        save: (task: V2Task) => {
            const draft = drafts[task.id];
            if (!draft) return Promise.resolve(false);
            return mutate(
                () =>
                    v2Api.edit(task, {
                        title: draft.title,
                        description: draft.description,
                        acceptanceCriterion: draft.acceptanceCriterion,
                        workType: draft.workType,
                        priority: draft.priority,
                        assigneeType: draft.assignee === "owner" ? "owner" : "persona",
                        assigneeId: draft.assignee === "owner" ? "" : draft.assignee,
                    }),
                // Saved: the editor closes before the plan is read again.
                () => closeDraft(task.id)
            );
        },
        remove: (task: V2Task) => mutate(() => v2Api.remove(task)),
        act: (task: V2Task, action: V2Action, result?: string) =>
            mutate(() => v2Api.action(task, action, result)),
        answer: (task: V2Task, text: string) => mutate(() => v2Api.answer(task, text)),
    };
}

export type WeekPlan = ReturnType<typeof useWeekPlan>;
