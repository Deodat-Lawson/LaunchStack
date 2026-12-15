"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import {
    ProspectsApiError,
    prospectsApi,
    type Clarification,
    type ClarifyingQuestionDto,
    type RunDto,
    type SegmentSummary,
} from "../api";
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
     * created a moment ago). A live run first asks whether anything in the
     * segment is ambiguous; when it is, the questions open (`clarifying`)
     * and the run starts once they are answered or skipped.
     */
    startRun: (options?: { sample?: boolean; segmentId?: string }) => Promise<void>;
    /** Questions waiting to be answered before a run starts, if any. */
    clarifying: { segmentId: string; questions: ClarifyingQuestionDto[] } | null;
    /** Start the waiting run with these answers (`[]` to skip), or `null` to cancel it. */
    answerClarifying: (answers: Clarification[] | null) => Promise<void>;
    noteRunFinished: () => void;
    /** Remembered per browser: run with sample data instead of live providers. */
    samplePreferred: boolean;
    setSamplePreferred: (value: boolean) => void;
}

const Ctx = createContext<ProspectsContextValue | null>(null);

const SEGMENT_KEY = "prospects:segment";
const SAMPLE_KEY = "prospects:sample";
/** How often a running run is checked: often enough to feel live, without crowding out the screens' own requests. */
const RUN_POLL_MS = 2000;

function readSamplePreference(): boolean {
    try {
        return localStorage.getItem(SAMPLE_KEY) === "1";
    } catch {
        return false;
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
    const [runFinished, setRunFinished] = useState(false);
    const runRes = useResource(
        activeRunId ? `run:${activeRunId}` : null,
        () => prospectsApi.run(activeRunId!),
        // A finished run does not change: stop asking.
        { pollMs: activeRunId && !runFinished ? RUN_POLL_MS : null }
    );
    // A new run is live until it says otherwise.
    useEffect(() => setRunFinished(false), [activeRunId]);
    useEffect(() => {
        const status = runRes.data?.run.status;
        setRunFinished(status === "completed" || status === "failed" || status === "stopped");
    }, [runRes.data]);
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

    const [clarifying, setClarifying] = useState<{
        segmentId: string;
        questions: ClarifyingQuestionDto[];
    } | null>(null);
    const launch = useCallback(
        async (target: string, body: Parameters<typeof prospectsApi.startRun>[1]) => {
            let runId: string;
            try {
                runId = (await prospectsApi.startRun(target, body)).run.id;
            } catch (startError) {
                // The segment already has a run going (one at a time): show
                // that one instead of an error.
                const live = liveRunOf(startError);
                if (!live) throw startError;
                runId = live;
            }
            setActiveRunId(runId);
            setRunSheetOpen(true);
        },
        []
    );
    const startRun = useCallback(
        async (options?: { sample?: boolean; segmentId?: string }) => {
            const target = options?.segmentId ?? segmentId;
            if (!target) return;
            const sample = options?.sample ?? samplePreferred;
            if (sample) return launch(target, { sample: true });
            // Never in the way: no questions, or a failed ask, starts the run.
            const { questions } = await prospectsApi
                .clarify(target)
                .catch(() => ({ questions: [] as ClarifyingQuestionDto[] }));
            if (questions.length > 0) {
                setClarifying({ segmentId: target, questions });
                return;
            }
            return launch(target, {});
        },
        [segmentId, samplePreferred, launch]
    );
    const answerClarifying = useCallback(
        async (answers: Clarification[] | null) => {
            const pending = clarifying;
            setClarifying(null);
            if (!pending || answers === null) return;
            await launch(pending.segmentId, answers.length > 0 ? { clarifications: answers } : {});
        },
        [clarifying, launch]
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
            clarifying,
            answerClarifying,
            noteRunFinished,
            samplePreferred,
            setSamplePreferred,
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
            clarifying,
            answerClarifying,
            noteRunFinished,
            samplePreferred,
            setSamplePreferred,
        ]
    );

    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useProspects(): ProspectsContextValue {
    const value = useContext(Ctx);
    if (!value) throw new Error("useProspects must be used inside ProspectsProvider");
    return value;
}

/** The run already going, when starting another was refused for it (409 `run_in_progress`). */
function liveRunOf(error: unknown): string | null {
    if (!(error instanceof ProspectsApiError) || error.status !== 409) return null;
    const body = error.body as { code?: unknown; runId?: unknown } | null;
    return body?.code === "run_in_progress" && typeof body.runId === "string" ? body.runId : null;
}
