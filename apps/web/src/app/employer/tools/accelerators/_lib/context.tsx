"use client";

import { useTranslations } from "next-intl";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
    type ReactNode,
} from "react";

import {
    AcceleratorsApiError,
    acceleratorsApi,
    type AcceleratorRunView,
    type AcceleratorsHome,
} from "../api";

interface AcceleratorsContextValue {
    home: AcceleratorsHome | null;
    loading: boolean;
    error: unknown;
    denied: boolean;
    refresh: () => Promise<void>;
    activeRun: AcceleratorRunView | null;
    runBusy: boolean;
    pollError: unknown;
    resumePolling: () => void;
    /** Clears a settled run's status from the screen; a live run stays. */
    dismissRun: () => void;
    /** Starts scoring these Programs; the server skips current results unless `rescore`. */
    match: (programIds: string[], rescore: boolean) => Promise<void>;
    /** Stops the live run; results already saved are kept. */
    cancelRun: () => Promise<void>;
}

const Context = createContext<AcceleratorsContextValue | null>(null);

/** How often a live run is read. */
const POLL_MS = 2_000;
/** A read that has not answered by then is abandoned and counts as a failure. */
const REQUEST_TIMEOUT_MS = 10_000;
/** Failed reads tried again (after 4 s, 8 s, 16 s) before the error is shown. */
const POLL_RETRIES = 3;

export function runIsLive(run: AcceleratorRunView | null): boolean {
    return run?.status === "queued" || run?.status === "running";
}

export function AcceleratorsProvider({
    children,
    storageScope,
}: {
    children: ReactNode;
    storageScope?: string | null;
}) {
    const t = useTranslations("accelerators.errors");
    const [home, setHome] = useState<AcceleratorsHome | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<unknown>(null);
    const [denied, setDenied] = useState(false);
    const [activeRun, setActiveRun] = useState<AcceleratorRunView | null>(null);
    const [restoredRunId, setRestoredRunId] = useState<string | null>(null);
    const [pollError, setPollError] = useState<unknown>(null);
    const [pollNonce, setPollNonce] = useState(0);
    const [startingRun, setStartingRun] = useState(false);
    const startingRunRef = useRef(false);
    const runLiveRef = useRef(false);
    const requestSequence = useRef(0);
    const accessDenied = useRef(false);
    const storageKey = storageScope ? `accelerators.match.v2:${storageScope}` : null;

    const clearStoredRun = useCallback(() => {
        if (!storageKey) return;
        try {
            window.sessionStorage.removeItem(storageKey);
        } catch {
            return;
        }
    }, [storageKey]);

    const guardError = useCallback(
        (failure: unknown) => {
            if (failure instanceof AcceleratorsApiError && failure.status === 403) {
                accessDenied.current = true;
                requestSequence.current++;
                setHome(null);
                setDenied(true);
                setError(failure);
                setActiveRun(null);
                setRestoredRunId(null);
                runLiveRef.current = false;
                clearStoredRun();
            }
        },
        [clearStoredRun]
    );

    // The company's live run comes with the page, so a run started in another tab,
    // on another device or by a teammate is shown (and can be cancelled) here too.
    const adoptLiveRun = useCallback((run: AcceleratorRunView | null) => {
        if (!run || !runIsLive(run) || runLiveRef.current || startingRunRef.current) return;
        runLiveRef.current = true;
        setActiveRun(run);
        setRestoredRunId(null);
        setPollError(null);
    }, []);

    const refresh = useCallback(async () => {
        const sequence = ++requestSequence.current;
        try {
            const incoming = await acceleratorsApi.home();
            if (sequence !== requestSequence.current) return;
            accessDenied.current = false;
            setDenied(false);
            setError(null);
            setHome(incoming);
            adoptLiveRun(incoming.activeRun);
        } catch (failure) {
            if (sequence === requestSequence.current) {
                setError(failure);
                guardError(failure);
            }
            throw failure;
        } finally {
            if (sequence === requestSequence.current || accessDenied.current) setLoading(false);
        }
    }, [guardError, adoptLiveRun]);

    useEffect(() => {
        void refresh().catch(() => undefined);
    }, [refresh]);

    // Recover matching progress after a reload, never start paid work on mount.
    useEffect(() => {
        if (!storageKey) return;
        try {
            const id = window.sessionStorage.getItem(storageKey);
            setRestoredRunId(id);
            if (id) runLiveRef.current = true;
        } catch {
            /* Storage is optional. */
        }
    }, [storageKey]);

    const runId = activeRun?.id ?? restoredRunId;
    const live = activeRun ? runIsLive(activeRun) : restoredRunId !== null;
    useEffect(() => {
        if (!runId || !live || denied) return;
        let disposed = false;
        // Settled, or failed for good: nothing more to read until resumePolling.
        let stopped = false;
        let inFlight = false;
        let failures = 0;
        let timer: number | undefined;
        const schedule = (ms: number) => {
            window.clearTimeout(timer);
            timer = window.setTimeout(() => void poll(), ms);
        };
        const poll = async () => {
            if (disposed || stopped || inFlight || document.hidden) return;
            inFlight = true;
            try {
                const { run } = await acceleratorsApi.run(
                    runId,
                    AbortSignal.timeout(REQUEST_TIMEOUT_MS)
                );
                if (disposed || accessDenied.current) return;
                failures = 0;
                const live = runIsLive(run);
                if (!live) {
                    stopped = true;
                    clearStoredRun();
                }
                runLiveRef.current = live;
                setActiveRun(run);
                setRestoredRunId(null);
                setPollError(null);
                // The run-status poll is light; the home (every Program and fit) reloads
                // once, when the run settles.
                if (!live) await refresh();
                if (disposed || accessDenied.current) return;
                if (live) schedule(POLL_MS);
            } catch (failure) {
                if (disposed) return;
                guardError(failure);
                if (failure instanceof AcceleratorsApiError && failure.status === 404) {
                    stopped = true;
                    clearStoredRun();
                    setActiveRun(null);
                    setRestoredRunId(null);
                    runLiveRef.current = false;
                    setPollError(null);
                    setError(failure);
                    return;
                }
                // A network failure, a timeout or a server error may pass; a refusal will not.
                const transient =
                    !(failure instanceof AcceleratorsApiError) || failure.status >= 500;
                if (transient && failures < POLL_RETRIES) {
                    failures++;
                    schedule(POLL_MS * 2 ** failures);
                    return;
                }
                stopped = true;
                setPollError(failure);
            } finally {
                inFlight = false;
            }
        };
        const onVisibility = () => {
            // A wake can skip the delay between reads, but not an in-flight read.
            if (!stopped && !inFlight && !document.hidden) schedule(0);
        };
        document.addEventListener("visibilitychange", onVisibility);
        schedule(800);
        return () => {
            disposed = true;
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisibility);
        };
    }, [runId, live, denied, pollNonce, refresh, guardError, clearStoredRun]);

    const match = useCallback(
        async (programIds: string[], rescore: boolean) => {
            if (startingRunRef.current || runLiveRef.current) throw new Error(t("runInProgress"));
            startingRunRef.current = true;
            setStartingRun(true);
            try {
                const { run } = await acceleratorsApi.match(programIds, rescore);
                if (accessDenied.current) return;
                runLiveRef.current = runIsLive(run);
                setActiveRun(run);
                setRestoredRunId(null);
                setPollError(null);
                if (storageKey && runIsLive(run)) {
                    try {
                        window.sessionStorage.setItem(storageKey, run.id);
                    } catch {
                        /* Storage is optional. */
                    }
                }
                if (!runIsLive(run)) {
                    clearStoredRun();
                    void refresh().catch(() => undefined);
                }
            } catch (failure) {
                guardError(failure);
                // Someone else's run holds Score: read it, so it shows here with its cancel.
                if (failure instanceof AcceleratorsApiError && failure.code === "run_in_progress") {
                    void refresh().catch(() => undefined);
                }
                throw failure;
            } finally {
                startingRunRef.current = false;
                setStartingRun(false);
            }
        },
        [storageKey, clearStoredRun, refresh, guardError, t]
    );

    const dismissRun = useCallback(() => {
        if (runLiveRef.current) return;
        setActiveRun(null);
        setPollError(null);
    }, []);

    const cancelRun = useCallback(async () => {
        const id = activeRun?.id ?? restoredRunId;
        if (!id) return;
        try {
            const { run } = await acceleratorsApi.cancelRun(id);
            if (accessDenied.current) return;
            runLiveRef.current = runIsLive(run);
            setActiveRun(run);
            setRestoredRunId(null);
            setPollError(null);
            if (!runIsLive(run)) {
                clearStoredRun();
                void refresh().catch(() => undefined);
            }
        } catch (failure) {
            guardError(failure);
            throw failure;
        }
    }, [activeRun, restoredRunId, clearStoredRun, refresh, guardError]);

    return (
        <Context.Provider
            value={{
                home,
                loading,
                error,
                denied,
                refresh,
                activeRun,
                pollError,
                runBusy: startingRun || live,
                resumePolling: () => setPollNonce(value => value + 1),
                dismissRun,
                match,
                cancelRun,
            }}
        >
            {children}
        </Context.Provider>
    );
}

export function useAccelerators(): AcceleratorsContextValue {
    const value = useContext(Context);
    if (!value) throw new Error("useAccelerators requires AcceleratorsProvider");
    return value;
}
