"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { RewriteWorkflowStateSnapshot } from "~/app/employer/documents/components/marketing-pipeline/RewriteWorkflow";
import {
    MARKETING_ACTIVE_SESSION_KEY,
    MARKETING_SESSIONS_STORAGE_KEY,
    MAX_MARKETING_SESSIONS,
    PIPELINE_STEP_ORDER,
    PLATFORM_OPTIONS,
    markdownToHtml,
    markdownToPlainText,
    type ContentType,
    type FormalityLevel,
    type MarketingSession,
    type MessageVariant,
    type PipelineData,
    type PipelineSSEEvent,
    type PipelineStepState,
    type PlatformMeta,
    type ThinkingEntry,
    type ClaimGateClaimUI,
    isPublishPlatform,
    rendersMarkdown,
} from "./shared";

/** How often the screen asks a run for new progress. */
const RUN_POLL_MS = 1000;

/** What a run was started with (the route's MarketingPipelineInput). */
interface RunInput {
    platform: NonNullable<MarketingSession["platform"]>;
    prompt: string;
    platformMeta?: PlatformMeta;
    toneOverride?: FormalityLevel;
    targetAudience?: string;
    contentType?: ContentType;
}

/** The poll's view of a run (server/marketing/run-view.ts). */
interface MarketingRunView {
    id: string;
    createdAt: string;
    status: "queued" | "running" | "completed" | "failed";
    input: RunInput;
    events: PipelineSSEEvent[];
    eventCount: number;
    result: PipelineData | null;
    error: string | null;
}

function buildInitialSteps(): PipelineStepState[] {
    // The label is the server's, filled in by `step_start`; the screen names
    // a step by its id.
    return PIPELINE_STEP_ORDER.map(s => ({
        id: s.id,
        label: "",
        status: "pending" as const,
    }));
}

/**
 * Reddit and Discord render Markdown natively; every other platform gets plain text.
 * Used by both the copy flow and publishPost so what we publish matches what
 * the user would have pasted.
 */
export function toPlatformText(
    platform: MarketingSession["platform"] | undefined,
    text: string
): string {
    return rendersMarkdown(platform) ? text : markdownToPlainText(text);
}

/* ── Quality evaluation (LLM-as-judge; raw scores, no rewrite) ── */

export interface EvalScore {
    criterion: string;
    score: number;
    rationale: string;
}

export interface EvalResult {
    overall: number;
    summary: string;
    scores: EvalScore[];
    judgeModel: string;
    rubricVersion: string;
}

export function useMarketingPipelineController(options: { debug: boolean }) {
    const { debug } = options;
    const t = useTranslations("growth.marketingPipeline");
    const [platform, setPlatform] = useState<MarketingSession["platform"]>(null);
    const [prompt, setPrompt] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<PipelineData | null>(null);
    const [editableMessage, setEditableMessage] = useState("");
    const [showRewriteSheet, setShowRewriteSheet] = useState(false);
    const [copySuccess, setCopySuccess] = useState(false);
    const [viewMode, setViewMode] = useState<"preview" | "edit">("preview");
    const [sessions, setSessions] = useState<MarketingSession[]>([]);
    const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
    const [pipelineSteps, setPipelineSteps] = useState<PipelineStepState[]>([]);
    const [generationStartTime, setGenerationStartTime] = useState<number | null>(null);
    const [platformMeta, setPlatformMeta] = useState<PlatformMeta>({});
    const [messageVariants, setMessageVariants] = useState<MessageVariant[]>([]);
    const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
    const [toneOverride, setToneOverride] = useState<FormalityLevel | undefined>(undefined);
    const [targetAudience, setTargetAudience] = useState("");
    const [contentType, setContentType] = useState<ContentType | undefined>(undefined);
    const [thinkingLog, setThinkingLog] = useState<ThinkingEntry[]>([]);
    const [publishing, setPublishing] = useState(false);
    /** Claims the documents don't back, waiting on "Post anyway" (null: no question open). */
    const [claimGate, setClaimGate] = useState<{
        unavailable: boolean;
        claims: ClaimGateClaimUI[];
    } | null>(null);
    const [publishResult, setPublishResult] = useState<{
        success: boolean;
        postUrl?: string;
        /** The Brand channel it went out as ("LaunchStack", a Page). */
        channel?: string;
        error?: string;
    } | null>(null);
    const [evaluating, setEvaluating] = useState(false);
    const [evalResult, setEvalResult] = useState<EvalResult | null>(null);
    const [evalError, setEvalError] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    // Bumped whenever the displayed post changes (variant selection, session
    // switch, pipeline rerun, message edit). In-flight evaluate/publish
    // responses check it so they never paint feedback for a previous post.
    const postFeedbackEpochRef = useRef(0);

    // Set once someone picks a network or writes in the brief on this screen.
    // Recovery below answers after a round trip to the server, and must not
    // swap a finished draft (and its network) in over what they have started:
    // the brief they then type would be sent for the wrong network.
    const startedHereRef = useRef(false);
    const pickPlatform = useCallback((next: MarketingSession["platform"]) => {
        startedHereRef.current = true;
        setPlatform(next);
    }, []);
    const writePrompt = useCallback((next: string) => {
        startedHereRef.current = true;
        setPrompt(next);
    }, []);

    const selectedPlatform = PLATFORM_OPTIONS.find(option => option.id === platform) ?? null;

    /** Clear per-post feedback (eval scores + publish status) on post change. */
    const resetPostFeedback = useCallback(() => {
        postFeedbackEpochRef.current += 1;
        setEvaluating(false);
        setEvalResult(null);
        setEvalError(null);
        setPublishing(false);
        setPublishResult(null);
        setClaimGate(null);
    }, []);

    const applySession = useCallback(
        (session: MarketingSession) => {
            setPlatform(session.platform);
            setPrompt(session.prompt);
            setResult(session.result);
            setEditableMessage(session.editableMessage);
            setViewMode(session.viewMode);
            setPlatformMeta(session.platformMeta ?? {});
            setMessageVariants(session.messageVariants ?? []);
            setActiveVariantId(session.activeVariantId ?? null);
            setToneOverride(session.toneOverride);
            setTargetAudience(session.targetAudience ?? "");
            setContentType(session.contentType);
            setError(null);
            setShowRewriteSheet(false);
            resetPostFeedback();
        },
        [resetPostFeedback]
    );

    useEffect(() => {
        try {
            const rawSessions = sessionStorage.getItem(MARKETING_SESSIONS_STORAGE_KEY);
            if (!rawSessions) return;

            const parsed = JSON.parse(rawSessions) as MarketingSession[];
            if (!Array.isArray(parsed) || parsed.length === 0) return;

            setSessions(parsed);
            const storedActiveSessionId = sessionStorage.getItem(MARKETING_ACTIVE_SESSION_KEY);
            const targetSession = storedActiveSessionId
                ? parsed.find(session => session.id === storedActiveSessionId)
                : parsed[0];

            if (targetSession) {
                setActiveSessionId(targetSession.id);
                applySession(targetSession);
            }
        } catch {
            // Ignore malformed cached sessions.
        }
    }, [applySession]);

    useEffect(() => {
        try {
            sessionStorage.setItem(MARKETING_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
            if (activeSessionId) {
                sessionStorage.setItem(MARKETING_ACTIVE_SESSION_KEY, activeSessionId);
            } else {
                sessionStorage.removeItem(MARKETING_ACTIVE_SESSION_KEY);
            }
        } catch {
            // Ignore storage write failures.
        }
    }, [activeSessionId, sessions]);

    useEffect(() => {
        if (!activeSessionId || !result) return;

        setSessions(prev =>
            prev.map(session =>
                session.id === activeSessionId
                    ? {
                          ...session,
                          prompt,
                          platform: result.platform,
                          result,
                          editableMessage,
                          viewMode,
                          platformMeta,
                          messageVariants,
                          activeVariantId: activeVariantId ?? undefined,
                          updatedAt: Date.now(),
                      }
                    : session
            )
        );
    }, [
        activeSessionId,
        activeVariantId,
        editableMessage,
        messageVariants,
        platform,
        platformMeta,
        prompt,
        result,
        viewMode,
    ]);

    const handleSelectSession = useCallback(
        (session: MarketingSession) => {
            setActiveSessionId(session.id);
            applySession(session);
        },
        [applySession]
    );

    const handleStartNewSession = useCallback(() => {
        const now = Date.now();
        const newSession: MarketingSession = {
            id:
                typeof crypto !== "undefined" && "randomUUID" in crypto
                    ? crypto.randomUUID()
                    : `session-${now}`,
            createdAt: now,
            updatedAt: now,
            platform: null,
            prompt: "",
            result: null,
            editableMessage: "",
            viewMode: "preview",
            rewriteWorkflowState: undefined,
            platformMeta: undefined,
            messageVariants: undefined,
            activeVariantId: undefined,
        };
        setActiveSessionId(newSession.id);
        setSessions(prev => [newSession, ...prev].slice(0, MAX_MARKETING_SESSIONS));
        setPlatform(null);
        setPrompt("");
        setResult(null);
        setEditableMessage("");
        setViewMode("preview");
        setError(null);
        setShowRewriteSheet(false);
        setPipelineSteps([]);
        setPlatformMeta({});
        setMessageVariants([]);
        setActiveVariantId(null);
        setToneOverride(undefined);
        setTargetAudience("");
        setContentType(undefined);
        resetPostFeedback();
    }, [resetPostFeedback]);

    const handleRewriteComplete = useCallback(
        (rewrittenText: string) => {
            const variantId =
                typeof crypto !== "undefined" && "randomUUID" in crypto
                    ? crypto.randomUUID()
                    : `variant-${Date.now()}`;

            setMessageVariants(prev => {
                const newVariant: MessageVariant = {
                    id: variantId,
                    label: t("variants.rewrite", { n: prev.length }),
                    text: rewrittenText,
                    createdAt: Date.now(),
                };
                return [...prev, newVariant];
            });
            setActiveVariantId(variantId);
            setEditableMessage(rewrittenText);
            setShowRewriteSheet(false);
            resetPostFeedback();

            if (activeSessionId) {
                setSessions(prev =>
                    prev.map(session =>
                        session.id === activeSessionId
                            ? { ...session, editableMessage: rewrittenText, updatedAt: Date.now() }
                            : session
                    )
                );
            }
        },
        [activeSessionId, resetPostFeedback, t]
    );

    const selectVariant = useCallback(
        (variantId: string) => {
            resetPostFeedback();
            setActiveVariantId(variantId);
            setMessageVariants(prev => {
                const variant = prev.find(v => v.id === variantId);
                if (variant) setEditableMessage(variant.text);
                return prev;
            });
        },
        [resetPostFeedback]
    );

    /**
     * Message edits go through this wrapper (instead of the raw setter) so any
     * eval scores or publish status from the previous text are cleared.
     */
    const handleEditableMessageChange = useCallback(
        (next: string) => {
            resetPostFeedback();
            setEditableMessage(next);
        },
        [resetPostFeedback]
    );

    const handleRewriteWorkflowStateChange = useCallback(
        (state: RewriteWorkflowStateSnapshot) => {
            if (!activeSessionId) return;
            setSessions(prev =>
                prev.map(session =>
                    session.id === activeSessionId
                        ? { ...session, rewriteWorkflowState: state, updatedAt: Date.now() }
                        : session
                )
            );
        },
        [activeSessionId]
    );

    const handleCopy = useCallback(async () => {
        if (!editableMessage.trim()) return;
        try {
            const plainText = toPlatformText(result?.platform, editableMessage);
            const html = markdownToHtml(editableMessage);

            if (typeof navigator.clipboard.write === "function") {
                await navigator.clipboard.write([
                    new ClipboardItem({
                        "text/plain": new Blob([plainText], { type: "text/plain" }),
                        "text/html": new Blob([html], { type: "text/html" }),
                    }),
                ]);
            } else {
                await navigator.clipboard.writeText(plainText);
            }
            setCopySuccess(true);
            setTimeout(() => setCopySuccess(false), 2000);
        } catch {
            setCopySuccess(false);
        }
    }, [editableMessage, result?.platform]);

    const handleSSEEvent = useCallback((event: PipelineSSEEvent) => {
        switch (event.type) {
            case "step_start":
                setPipelineSteps(prev =>
                    prev.map(s =>
                        s.id === event.step
                            ? {
                                  ...s,
                                  status: "active" as const,
                                  label: event.label,
                                  parallelGroup: event.parallelGroup,
                              }
                            : s
                    )
                );
                break;
            case "step_complete":
                setPipelineSteps(prev =>
                    prev.map(s =>
                        s.id === event.step
                            ? {
                                  ...s,
                                  status: (event.status ??
                                      "completed") as PipelineStepState["status"],
                                  durationMs: event.durationMs,
                                  detail: event.detail,
                              }
                            : s
                    )
                );
                break;
            case "step_data":
                setPipelineSteps(prev =>
                    prev.map(s => (s.id === event.step ? { ...s, stepData: event.data } : s))
                );
                break;
            case "step_thinking":
                // A retried run replays the stages it restored; say each thing once.
                setThinkingLog(prev =>
                    prev.some(e => e.step === event.step && e.text === event.text)
                        ? prev
                        : [...prev, { step: event.step, text: event.text, timestamp: Date.now() }]
                );
                break;
        }
    }, []);

    /** A server run has one stable history id, including after a fresh browser tab. */
    const sessionForRun = useCallback(
        (run: MarketingRunView): MarketingSession | null => {
            const pipelineResult = run.result;
            if (run.status !== "completed" || !pipelineResult) return null;
            const now = Date.now();
            const createdAt = Date.parse(run.createdAt) || now;
            const runId = run.id;
            const input = run.input;
            const pipelineVariants = pipelineResult.variants;
            let initialVariants: MessageVariant[];
            let initialActiveId: string;

            if (pipelineVariants && pipelineVariants.length > 0) {
                initialVariants = pipelineVariants.map((v, i) => ({
                    id: v.variantId,
                    label:
                        i === 0
                            ? t("variants.best")
                            : t("variants.numbered", {
                                  n: i + 1,
                                  name: v.variantId.replace(/-/g, " "),
                              }),
                    text: v.message,
                    createdAt: now + i,
                }));
                initialActiveId = initialVariants[0]!.id;
            } else {
                const originalVariantId = `${runId}-original`;
                initialVariants = [
                    {
                        id: originalVariantId,
                        label: t("variants.original"),
                        text: pipelineResult.message,
                        createdAt: now,
                    },
                ];
                initialActiveId = originalVariantId;
            }

            return {
                id: runId,
                createdAt,
                updatedAt: now,
                platform: input.platform,
                prompt: input.prompt,
                result: pipelineResult,
                editableMessage: pipelineResult.message,
                viewMode: "preview",
                rewriteWorkflowState: undefined,
                platformMeta: input.platformMeta,
                messageVariants: initialVariants,
                activeVariantId: initialActiveId,
                toneOverride: input.toneOverride,
                targetAudience: input.targetAudience,
                contentType: input.contentType,
            };
        },
        [t]
    );

    /**
     * Follow a queued run to its end: poll its progress events (the same
     * events the stepper always consumed) after a cursor, then take its
     * result. The run lives on the server, so closing the tab loses nothing;
     * a reload finds it again (see the effect below) and replays its events.
     */
    const followRun = useCallback(
        async (runId: string, signal: AbortSignal) => {
            let cursor = 0;
            let completedRun: MarketingRunView | null = null;
            while (!signal.aborted) {
                const response = await fetch(
                    `/api/marketing-pipeline/runs/${encodeURIComponent(runId)}?after=${cursor}`,
                    { signal, cache: "no-store" }
                );
                if (!response.ok) {
                    setError(t("errors.generateFailed"));
                    return;
                }
                const { data } = (await response.json()) as { data: { run: MarketingRunView } };
                const run = data.run;
                for (const event of run.events) handleSSEEvent(event);
                cursor = run.eventCount;
                if (run.status === "failed") {
                    setError(run.error ?? t("errors.pipelineFailed"));
                    return;
                }
                if (run.status === "completed") {
                    completedRun = run;
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, RUN_POLL_MS));
            }
            if (signal.aborted) return;

            const nextSession = completedRun && sessionForRun(completedRun);
            if (!nextSession) {
                setError(t("errors.incomplete"));
                return;
            }

            applySession(nextSession);
            setActiveSessionId(nextSession.id);
            setSessions(prev =>
                [
                    nextSession,
                    ...prev.filter(
                        session =>
                            session.id !== nextSession.id &&
                            (session.id !== activeSessionId || session.result !== null)
                    ),
                ].slice(0, MAX_MARKETING_SESSIONS)
            );
        },
        [activeSessionId, applySession, handleSSEEvent, sessionForRun, t]
    );

    /** Watch a run from the start or, after a reload, from wherever it got to. */
    const watchRun = useCallback(
        async (runId: string, input: RunInput) => {
            abortRef.current?.abort();
            const controller = new AbortController();
            abortRef.current = controller;
            setPlatform(input.platform);
            setPrompt(input.prompt ?? "");
            setPlatformMeta(input.platformMeta ?? {});
            setToneOverride(input.toneOverride);
            setTargetAudience(input.targetAudience ?? "");
            setContentType(input.contentType);
            setLoading(true);
            setPipelineSteps(buildInitialSteps());
            setThinkingLog([]);
            setGenerationStartTime(Date.now());
            try {
                await followRun(runId, controller.signal);
            } catch (requestError) {
                if (requestError instanceof DOMException && requestError.name === "AbortError")
                    return;
                console.error("[marketing-pipeline] request error:", requestError);
                setError(t("errors.engine"));
            } finally {
                if (abortRef.current === controller) {
                    setLoading(false);
                    setGenerationStartTime(null);
                }
                // Pipeline steps are intentionally NOT cleared here so the stepper
                // remains visible after generation completes (transparency).
            }
        },
        [followRun, t]
    );

    // Restore active work and results that finished while this screen was closed.
    useEffect(() => {
        let cancelled = false;
        const feedbackEpoch = postFeedbackEpochRef.current;
        void (async () => {
            try {
                const response = await fetch("/api/marketing-pipeline/runs", { cache: "no-store" });
                if (!response.ok || cancelled) return;
                const { data } = (await response.json()) as {
                    data: { runs: MarketingRunView[]; completedRuns?: MarketingRunView[] };
                };
                if (cancelled) return;
                const completed = (data.completedRuns ?? [])
                    .map(sessionForRun)
                    .filter((session): session is MarketingSession => session !== null);
                // Preserve this tab's edits. Server results only fill missing history entries.
                let cached: MarketingSession[] = [];
                try {
                    const parsed: unknown = JSON.parse(
                        sessionStorage.getItem(MARKETING_SESSIONS_STORAGE_KEY) ?? "[]"
                    );
                    if (Array.isArray(parsed)) cached = parsed as MarketingSession[];
                } catch {
                    // A blocked or malformed cache does not prevent server recovery.
                }
                setSessions(prev => {
                    const ids = new Set(prev.map(session => session.id));
                    const byId = new Map(completed.map(session => [session.id, session]));
                    const saved = prev.map(session =>
                        session.result ? session : (byId.get(session.id) ?? session)
                    );
                    return [...saved, ...completed.filter(session => !ids.has(session.id))]
                        .sort((a, b) => b.createdAt - a.createdAt)
                        .slice(0, MAX_MARKETING_SESSIONS);
                });
                // An interaction while the lookup was in flight takes precedence.
                if (postFeedbackEpochRef.current !== feedbackEpoch || startedHereRef.current)
                    return;
                const active = data.runs[0];
                if (active) {
                    void watchRun(active.id, active.input);
                    return;
                }
                const latest = completed[0];
                const newestSavedAt = Math.max(0, ...cached.map(session => session.createdAt));
                if (
                    latest &&
                    latest.createdAt >= newestSavedAt &&
                    !cached.some(session => session.id === latest.id && session.result !== null)
                ) {
                    applySession(latest);
                    setActiveSessionId(latest.id);
                }
            } catch {
                // Cached sessions still work when the server cannot be reached.
            }
        })();
        return () => {
            cancelled = true;
            abortRef.current?.abort();
        };
        // Once per mount: later callback identities must not restart recovery.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const runPipeline = useCallback(async () => {
        setError(null);
        setResult(null);
        resetPostFeedback();

        if (!platform) {
            setError(t("errors.choosePlatform"));
            return;
        }

        const normalizedPrompt = prompt.trim();
        if (!normalizedPrompt) {
            setError(t("errors.addDescription"));
            return;
        }

        const input: RunInput = {
            platform,
            prompt: normalizedPrompt,
            platformMeta: Object.keys(platformMeta).length > 0 ? platformMeta : undefined,
            toneOverride: toneOverride ?? undefined,
            targetAudience: targetAudience.trim() || undefined,
            contentType: contentType ?? undefined,
        };

        try {
            const apiUrl = debug
                ? "/api/marketing-pipeline/runs?debug=true"
                : "/api/marketing-pipeline/runs";
            const response = await fetch(apiUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            });
            if (!response.ok) {
                const text = await response.text();
                let message = t("errors.generateFailed");
                try {
                    const payload = JSON.parse(text) as { message?: string; error?: string };
                    message = payload.message ?? message;
                    if (payload.error) message += ` ${payload.error}`;
                } catch {
                    if (text) message = text.slice(0, 200);
                }
                setError(message);
                return;
            }
            const { data } = (await response.json()) as { data: { run: MarketingRunView } };
            const now = Date.now();
            const pending: MarketingSession = {
                ...input,
                id: data.run.id,
                createdAt: Date.parse(data.run.createdAt) || now,
                updatedAt: now,
                result: null,
                editableMessage: "",
                viewMode: "preview",
            };
            setSessions(prev =>
                [
                    pending,
                    ...prev.filter(
                        session =>
                            session.id !== pending.id &&
                            (session.id !== activeSessionId || session.result !== null)
                    ),
                ].slice(0, MAX_MARKETING_SESSIONS)
            );
            setActiveSessionId(pending.id);
            await watchRun(data.run.id, input);
        } catch (requestError) {
            console.error("[marketing-pipeline] request error:", requestError);
            setError(t("errors.engine"));
        }
    }, [
        activeSessionId,
        contentType,
        debug,
        platform,
        platformMeta,
        prompt,
        resetPostFeedback,
        t,
        targetAudience,
        toneOverride,
        watchRun,
    ]);

    const cancelPipeline = useCallback(() => {
        abortRef.current?.abort();
        setLoading(false);
        setPipelineSteps([]);
        setThinkingLog([]);
        setGenerationStartTime(null);
    }, []);

    const sendPublish = useCallback(
        async (acknowledgeUnsupportedClaims: boolean) => {
            // Publish the currently-visible/edited post to its platform. Reddit posts
            // default to the user's own profile (`u_me`) server-side; no subreddit is
            // required here. Uses the existing /api/marketing-pipeline/publish route.
            // Non-Reddit platforms don't render Markdown, so publish the same
            // plain-text conversion the copy flow produces.
            const targetPlatform = result?.platform ?? platform;
            const message = toPlatformText(targetPlatform, editableMessage).trim();
            // A copy-only network has no Publish button; this keeps it true
            // for any other caller too.
            if (!isPublishPlatform(targetPlatform) || !message) return;

            const epoch = postFeedbackEpochRef.current;
            setPublishing(true);
            setPublishResult(null);
            try {
                const response = await fetch("/api/marketing-pipeline/publish", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        platform: targetPlatform,
                        message,
                        ...(acknowledgeUnsupportedClaims ? { acknowledgeUnsupportedClaims } : {}),
                    }),
                });
                // The route answers `{ success, data: { postUrl, channel } }`, or a 409
                // with the claims it would not post unacknowledged.
                const payload = (await response.json()) as {
                    success: boolean;
                    data?: { postUrl?: string | null; channel?: string };
                    message?: string;
                    error?: string;
                    code?: string;
                    unavailable?: boolean;
                    claims?: ClaimGateClaimUI[];
                };
                if (epoch !== postFeedbackEpochRef.current) return; // displayed post changed
                if (response.status === 409 && payload.code === "unsupported_claims") {
                    setClaimGate({
                        unavailable: payload.unavailable === true,
                        claims: payload.claims ?? [],
                    });
                    return;
                }
                if (response.ok && payload.success) {
                    setPublishResult({
                        success: true,
                        postUrl: payload.data?.postUrl ?? undefined,
                        channel: payload.data?.channel,
                    });
                } else {
                    setPublishResult({
                        success: false,
                        error: payload.message ?? payload.error ?? t("errors.publishFailed"),
                    });
                }
            } catch (err) {
                if (epoch !== postFeedbackEpochRef.current) return;
                setPublishResult({
                    success: false,
                    error: err instanceof Error ? err.message : t("errors.publishNetwork"),
                });
            } finally {
                if (epoch === postFeedbackEpochRef.current) setPublishing(false);
            }
        },
        [editableMessage, platform, result?.platform, t]
    );

    /**
     * Publish, unless the generated post's claims need a person to look first:
     * then ask (the gate dialog), and post only once they confirm. The server
     * checks the final text too, so an edit that adds a claim is caught there.
     */
    const publishPost = useCallback(async () => {
        const review = (result?.claimSources ?? []).filter(c => c.support !== "supported");
        if (review.length > 0 || result?.claimCheckUnavailable) {
            setClaimGate({
                unavailable: result?.claimCheckUnavailable === true,
                claims: review.map(c => ({
                    claim: c.claim,
                    support: c.support,
                    reason: c.reason ?? null,
                    source: c.match?.source ?? null,
                    sourceDoc: c.match?.sourceDoc ?? null,
                })),
            });
            return;
        }
        await sendPublish(false);
    }, [result?.claimCheckUnavailable, result?.claimSources, sendPublish]);

    const confirmClaimGate = useCallback(async () => {
        setClaimGate(null);
        await sendPublish(true);
    }, [sendPublish]);

    const dismissClaimGate = useCallback(() => setClaimGate(null), []);

    const evaluatePost = useCallback(async () => {
        // Score the currently-visible/edited post with the LLM-as-judge pipeline
        // (raw scores, no rewrite), against the exact context generation used.
        if (!editableMessage.trim() || !result) return;

        const epoch = postFeedbackEpochRef.current;
        setEvaluating(true);
        setEvalError(null);
        setEvalResult(null);
        try {
            const res = await fetch("/api/marketing-pipeline/evaluate", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    message: editableMessage,
                    platform: result.platform,
                    // Score against the exact context generation used (not a re-derivation).
                    companyContext: result.pipelineStages?.companyContext,
                    prompt: result.normalizedInput?.prompt,
                    dna: result.pipelineStages?.dna,
                    brandVoice: result.pipelineStages?.brandVoice,
                    targetPersona: result.pipelineStages?.targetPersona,
                }),
            });
            const json = (await res.json()) as {
                success?: boolean;
                data?: EvalResult;
                message?: string;
                error?: string;
            };
            if (!res.ok || !json.success || !json.data) {
                throw new Error(json.error ?? json.message ?? t("errors.evaluationFailed"));
            }
            if (epoch !== postFeedbackEpochRef.current) return; // displayed post changed
            setEvalResult(json.data);
        } catch (err) {
            if (epoch !== postFeedbackEpochRef.current) return;
            setEvalError(err instanceof Error ? err.message : t("errors.evaluationFailed"));
        } finally {
            if (epoch === postFeedbackEpochRef.current) setEvaluating(false);
        }
    }, [editableMessage, result, t]);

    /**
     * Context-aware rewrite backend for the Refine sheet (unification P3):
     * calls /api/marketing-pipeline/refine — grounded in the company knowledge
     * context server-side, steered by the run's extracted brand voice —
     * instead of the generic document rewriter.
     */
    const refineWithCompanyContext = useCallback(
        async ({ text, prompt: feedback }: { text: string; prompt: string }): Promise<string> => {
            const res = await fetch("/api/marketing-pipeline/refine", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    platform: result?.platform ?? platform,
                    originalMessage: text,
                    feedback: feedback.trim().slice(0, 1000) || "Improve this post.",
                    brandVoice: result?.pipelineStages?.brandVoice,
                }),
            });
            const json = (await res.json()) as {
                success?: boolean;
                data?: { message?: string };
                message?: string;
            };
            if (!res.ok || !json.success || !json.data?.message) {
                throw new Error(json.message ?? t("errors.refinementFailed"));
            }
            return json.data.message;
        },
        [platform, result, t]
    );

    const activeSession = sessions.find(session => session.id === activeSessionId) ?? null;

    return {
        platform,
        setPlatform: pickPlatform,
        prompt,
        setPrompt: writePrompt,
        loading,
        error,
        setError,
        result,
        setResult,
        editableMessage,
        // Message edits must clear stale eval/publish feedback — expose the
        // wrapping handler under the setter's name so callers stay unchanged.
        setEditableMessage: handleEditableMessageChange,
        showRewriteSheet,
        setShowRewriteSheet,
        copySuccess,
        viewMode,
        setViewMode,
        sessions,
        activeSessionId,
        setActiveSessionId,
        selectedPlatform,
        activeSession,
        pipelineSteps,
        thinkingLog,
        generationStartTime,
        platformMeta,
        setPlatformMeta,
        messageVariants,
        activeVariantId,
        selectVariant,
        toneOverride,
        setToneOverride,
        targetAudience,
        setTargetAudience,
        contentType,
        setContentType,
        handleSelectSession,
        handleStartNewSession,
        handleRewriteComplete,
        handleRewriteWorkflowStateChange,
        refineWithCompanyContext,
        handleCopy,
        runPipeline,
        cancelPipeline,
        publishing,
        publishResult,
        publishPost,
        claimGate,
        confirmClaimGate,
        dismissClaimGate,
        evaluating,
        evalResult,
        evalError,
        evaluatePost,
    };
}
