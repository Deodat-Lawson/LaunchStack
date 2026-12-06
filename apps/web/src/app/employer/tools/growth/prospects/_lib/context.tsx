"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { prospectsApi, type RunDto, type SegmentSummary } from "../api";
import { DEFAULT_RUN_SIZE, isRunSize, type RunSize } from "~/lib/prospects/run-size";
import { useResource } from "~/lib/tools/useResource";

export interface ProspectsContextValue {
    /**
     * Where Prospects sits inside the Growth tab: "/prospects". Paths are
     * app-relative to the tab (see components/tool-app), so the same value
     * serves the workspace and the /dev harness.
     */
    basePath: string;
    /** `href("/companies")` → "/prospects/companies", for `ToolLink` and `useToolRouter`. */
    href: (path?: string) => string;
    segments: SegmentSummary[];
    segmentsLoading: boolean;
    segmentId: string | null;
    segment: SegmentSummary | null;
    setSegmentId: (id: string) => void;
    reloadSegments: () => Promise<void>;
    /** The run currently in progress for this segment, if any. */
    activeRun: RunDto | null;
    runSheetOpen: boolean;
    openRunSheet: (runId?: string) => void;
    closeRunSheet: () => void;
    /**
     * Start a run on the selected segment, or on `segmentId` (a segment
     * created a moment ago), of `runSize` companies.
     */
    startRun: (options?: { sample?: boolean; segmentId?: string }) => Promise<void>;
    noteRunFinished: () => void;
    /** Remembered per browser: run with sample data instead of live providers. */
    samplePreferred: boolean;
    setSamplePreferred: (value: boolean) => void;
    /** Remembered per browser: how many companies a run shortlists and profiles. */
    runSize: RunSize;
    setRunSize: (value: RunSize) => void;
}

const Ctx = createContext<ProspectsContextValue | null>(null);

const SEGMENT_KEY = "prospects:segment";
const SAMPLE_KEY = "prospects:sample";
const RUN_SIZE_KEY = "prospects:run-size";
/** How often a running run is checked: often enough to feel live, without crowding out the screens' own requests. */
const RUN_POLL_MS = 2000;

function readSamplePreference(): boolean {
    try {
        return localStorage.getItem(SAMPLE_KEY) === "1";
    } catch {
        return false;
    }
}

function readRunSizePreference(): RunSize {
    try {
        const stored = Number(localStorage.getItem(RUN_SIZE_KEY));
        return isRunSize(stored) ? stored : DEFAULT_RUN_SIZE;
    } catch {
        return DEFAULT_RUN_SIZE;
    }
}

export function ProspectsProvider({
    basePath,
    children,
}: {
    basePath: string;
    children: React.ReactNode;
}) {
    const segmentsRes = useResource("segments", () => prospectsApi.segments());
    const segments = useMemo(() => segmentsRes.data?.segments ?? [], [segmentsRes.data]);

    const [segmentId, setSegmentIdState] = useState<string | null>(null);
    useEffect(() => {
        if (segments.length === 0) return;
        let remembered: string | null = null;
        try {
            remembered = localStorage.getItem(SEGMENT_KEY);
        } catch {
            remembered = null;
        }
        setSegmentIdState(current => {
            if (current && segments.some(s => s.id === current)) return current;
            if (remembered && segments.some(s => s.id === remembered)) return remembered;
            return segments[0]!.id;
        });
    }, [segments]);

    const setSegmentId = useCallback((id: string) => {
        setSegmentIdState(id);
        try {
            localStorage.setItem(SEGMENT_KEY, id);
        } catch {
            /* fine */
        }
    }, []);

    const segment = segments.find(s => s.id === segmentId) ?? null;

    // Active run: polled while running so the bar's run indicator and any open
    // sheet stay live. The sheet reads the same object.
    const [activeRunId, setActiveRunId] = useState<string | null>(null);
    const [runSheetOpen, setRunSheetOpen] = useState(false);
    const runRes = useResource(
        activeRunId ? `run:${activeRunId}` : null,
        () => prospectsApi.run(activeRunId!),
        { pollMs: activeRunId ? RUN_POLL_MS : null }
    );
    const activeRun = runRes.data?.run ?? null;

    // Discover a run already in progress when the segment loads (page refresh).
    useEffect(() => {
        if (!segmentId) return;
        let cancelled = false;
        void prospectsApi
            .runs(segmentId)
            .then(({ runs }) => {
                if (cancelled) return;
                const live = runs.find(r => r.status === "running" || r.status === "queued");
                if (live) setActiveRunId(live.id);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [segmentId]);

    const finished =
        activeRun !== null &&
        (activeRun.status === "completed" ||
            activeRun.status === "failed" ||
            activeRun.status === "stopped");
    const reloadSegments = segmentsRes.reload;
    useEffect(() => {
        if (finished) void reloadSegments();
    }, [finished, reloadSegments]);

    const [samplePreferred, setSamplePreferredState] = useState(false);
    useEffect(() => setSamplePreferredState(readSamplePreference()), []);
    const setSamplePreferred = useCallback((value: boolean) => {
        setSamplePreferredState(value);
        try {
            localStorage.setItem(SAMPLE_KEY, value ? "1" : "0");
        } catch {
            /* fine */
        }
    }, []);

    const [runSize, setRunSizeState] = useState<RunSize>(DEFAULT_RUN_SIZE);
    useEffect(() => setRunSizeState(readRunSizePreference()), []);
    const setRunSize = useCallback((value: RunSize) => {
        setRunSizeState(value);
        try {
            localStorage.setItem(RUN_SIZE_KEY, String(value));
        } catch {
            /* fine */
        }
    }, []);

    const startRun = useCallback(
        async (options?: { sample?: boolean; segmentId?: string }) => {
            const target = options?.segmentId ?? segmentId;
            if (!target) return;
            const sample = options?.sample ?? samplePreferred;
            const { run } = await prospectsApi.startRun(
                target,
                sample ? { sample: true, size: runSize } : { size: runSize }
            );
            setActiveRunId(run.id);
            setRunSheetOpen(true);
        },
        [segmentId, samplePreferred, runSize]
    );

    const openRunSheet = useCallback((runId?: string) => {
        if (runId) setActiveRunId(runId);
        setRunSheetOpen(true);
    }, []);
    const closeRunSheet = useCallback(() => setRunSheetOpen(false), []);
    const noteRunFinished = useCallback(() => {
        setActiveRunId(null);
        setRunSheetOpen(false);
    }, []);

    const value = useMemo<ProspectsContextValue>(
        () => ({
            basePath,
            href: (path = "") => `${basePath}${path}`,
            segments,
            segmentsLoading: segmentsRes.loading,
            segmentId,
            segment,
            setSegmentId,
            reloadSegments,
            activeRun: finished ? activeRun : activeRun,
            runSheetOpen,
            openRunSheet,
            closeRunSheet,
            startRun,
            noteRunFinished,
            samplePreferred,
            setSamplePreferred,
            runSize,
            setRunSize,
        }),
        [
            basePath,
            segments,
            segmentsRes.loading,
            segmentId,
            segment,
            setSegmentId,
            reloadSegments,
            activeRun,
            finished,
            runSheetOpen,
            openRunSheet,
            closeRunSheet,
            startRun,
            noteRunFinished,
            samplePreferred,
            setSamplePreferred,
            runSize,
            setRunSize,
        ]
    );

    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useProspects(): ProspectsContextValue {
    const value = useContext(Ctx);
    if (!value) throw new Error("useProspects must be used inside ProspectsProvider");
    return value;
}
