"use client";

import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
    type ReactNode,
} from "react";

import {
    acceleratorsApi,
    type TrackerOpportunity,
    type TrackerPriority,
    type UpdateTrackerOpportunity,
} from "../api";

interface TrackerContextValue {
    /** Null until the first load finishes. */
    opportunities: TrackerOpportunity[] | null;
    error: unknown;
    /** The newest saved item for each Program, by `updatedAt`; empty until the first load. */
    latestByProgram: ReadonlyMap<string, TrackerOpportunity>;
    reload: () => Promise<void>;
    track: (programId: string, cycleId?: string | null) => Promise<TrackerOpportunity>;
    update: (id: string, patch: UpdateTrackerOpportunity) => Promise<void>;
    untrack: (id: string) => Promise<void>;
    addTask: (
        id: string,
        input: { title: string; dueOn?: string | null; priority?: TrackerPriority }
    ) => Promise<void>;
    setTaskDone: (id: string, taskId: string, done: boolean) => Promise<void>;
    removeTask: (id: string, taskId: string) => Promise<void>;
}

/**
 * The newest item per Program by `updatedAt`. When two share a time, the earlier one in
 * the list wins, as it did when each lookup sorted a copy and took the first.
 */
export function latestByProgram(
    opportunities: readonly TrackerOpportunity[]
): ReadonlyMap<string, TrackerOpportunity> {
    const latest = new Map<string, TrackerOpportunity>();
    for (const item of opportunities) {
        const current = latest.get(item.programId);
        if (!current || item.updatedAt.localeCompare(current.updatedAt) > 0)
            latest.set(item.programId, item);
    }
    return latest;
}

const Context = createContext<TrackerContextValue | null>(null);

/**
 * The company's saved tracker. Every change goes to the server first and the
 * screen shows the server's answer, so colleagues' edits are never overwritten
 * by a stale local copy.
 */
export function TrackerProvider({ children }: { children: ReactNode }) {
    const [opportunities, setOpportunities] = useState<TrackerOpportunity[] | null>(null);
    const [error, setError] = useState<unknown>(null);

    const replace = useCallback((next: TrackerOpportunity) => {
        setOpportunities(current => {
            const list = current ?? [];
            return list.some(item => item.id === next.id)
                ? list.map(item => (item.id === next.id ? next : item))
                : [...list, next];
        });
    }, []);

    const reload = useCallback(async () => {
        try {
            const { opportunities: incoming } = await acceleratorsApi.tracker.list();
            setOpportunities(incoming);
            setError(null);
        } catch (failure) {
            setError(failure);
        }
    }, []);

    useEffect(() => {
        void reload();
    }, [reload]);

    const refetch = useCallback(
        async (id: string) => replace((await acceleratorsApi.tracker.get(id)).opportunity),
        [replace]
    );

    const track = useCallback<TrackerContextValue["track"]>(
        async (programId, cycleId) => {
            const { opportunity } = await acceleratorsApi.tracker.save({
                programId,
                ...(cycleId !== undefined ? { cycleId } : {}),
            });
            replace(opportunity);
            return opportunity;
        },
        [replace]
    );
    const update = useCallback<TrackerContextValue["update"]>(
        async (id, patch) => {
            replace((await acceleratorsApi.tracker.update(id, patch)).opportunity);
        },
        [replace]
    );
    const untrack = useCallback<TrackerContextValue["untrack"]>(async id => {
        await acceleratorsApi.tracker.remove(id);
        setOpportunities(current => current?.filter(item => item.id !== id) ?? null);
    }, []);
    const addTask = useCallback<TrackerContextValue["addTask"]>(
        async (id, input) => {
            await acceleratorsApi.tracker.addTask(id, input);
            await refetch(id);
        },
        [refetch]
    );
    const setTaskDone = useCallback<TrackerContextValue["setTaskDone"]>(
        async (id, taskId, done) => {
            await acceleratorsApi.tracker.updateTask(id, taskId, { done });
            await refetch(id);
        },
        [refetch]
    );
    const removeTask = useCallback<TrackerContextValue["removeTask"]>(
        async (id, taskId) => {
            await acceleratorsApi.tracker.removeTask(id, taskId);
            await refetch(id);
        },
        [refetch]
    );
    const latest = useMemo(() => latestByProgram(opportunities ?? []), [opportunities]);

    const value = useMemo<TrackerContextValue>(
        () => ({
            opportunities,
            error,
            latestByProgram: latest,
            reload,
            track,
            update,
            untrack,
            addTask,
            setTaskDone,
            removeTask,
        }),
        [
            opportunities,
            error,
            latest,
            reload,
            track,
            update,
            untrack,
            addTask,
            setTaskDone,
            removeTask,
        ]
    );

    return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useTracker(): TrackerContextValue {
    const value = useContext(Context);
    if (!value) throw new Error("useTracker requires TrackerProvider");
    return value;
}
