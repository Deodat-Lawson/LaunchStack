"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { addDays, parseIsoDate, weekStartOf } from "@launchstack/pipelines/vantage/week";
import { CircleDashed, FlaskConical, History, RefreshCw } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "~/components/ui/tooltip";
import { useOptionalToolNav } from "~/components/tool-app/nav";

import { briefVersions } from "../_lib/briefVersions";
import { useWeeklyReviewData } from "../_lib/useWeeklyReviewData";
import {
    useWeeklyReviewErrorText,
    useWeeklyReviewFailureText,
    weeklyReviewErrorCode,
} from "../_lib/weekly-review-errors";
import { useVantageFormat } from "../_lib/format";
import { weeklyBriefPath } from "../_lib/paths";
import { WeeklyReviewTopicCard } from "../_components/WeeklyReviewTopicCard";
import { ReviewCitationDialog } from "../_components/ReviewCitationDialog";
import { reviewSources } from "../_components/ReviewCitationChips";
import { ReviewGenerationProgress } from "../_components/ReviewGenerationProgress";
import { StepStrip, type Step, type StepState } from "../_components/look/StepStrip";
import {
    Columns,
    EmptyBlock,
    Mono,
    Notice,
    Page,
    PageHeader,
    SectionHeading,
    WeekTitle,
} from "../_components/look/parts";
import { BriefSummary } from "../_components/week/BriefSummary";
import { DecideSide } from "../_components/week/DecideSide";
import { PlanStage } from "../_components/week/PlanStage";
import { ScreenLink } from "../_components/look/ScreenLink";
import { WorkStage } from "../_components/week/WorkStage";
import type { StageKey } from "../_components/week/parts";
import { workCounts } from "../_components/week/plan-logic";
import { useWeekPlan } from "../_components/week/useWeekPlan";
import { useWhen } from "../_components/week/useWhen";

type Draft = { text: string };

/** The new brief failed the checks: the one before it stays. */
const NOT_ADMITTED = new Set([
    "candidate_not_admitted",
    "candidate_admission_invalid",
    "unjudged_candidate",
    "review_failed_use_new_key",
]);
/** The stream dropped while it was writing: History says whether it finished. */
const INTERRUPTED = new Set(["review_stream_incomplete", "review_stream_invalid"]);

const normalizedWeek = (value?: string | null) => weekStartOf(parseIsoDate(value) ?? new Date());
const bold = { b: (chunks: ReactNode) => <b>{chunks}</b> };

/**
 * This week: the brief, the decisions it asks for, the plan they become and
 * the work under way, as four steps in a strip under the week's title. One
 * stage shows at a time, opening on the first that needs you (decide, then
 * plan, then work); without V2 only the brief and the decisions.
 *
 * Decisions save only on a click (Agree records the suggestion exactly as
 * shown), drafts are kept per brief and topic while you move around, and
 * the plan (`useWeekPlan`) reloads after every change, never replays an
 * approval after a conflict, and polls while agents work.
 */
export function ThisWeekScreen({ week: initialWeek }: { week?: string | null }) {
    const t = useTranslations("vantage.week");
    const tr = useTranslations("vantage.weeklyReview");
    const tl = useTranslations("vantage.look");
    const tc = useTranslations("common");
    const fmt = useVantageFormat();
    const when = useWhen();
    const errorText = useWeeklyReviewErrorText();
    const failureText = useWeeklyReviewFailureText();
    const nav = useOptionalToolNav();
    const [week, setWeek] = useState(() => normalizedWeek(initialWeek));
    useEffect(() => {
        setWeek(normalizedWeek(initialWeek));
    }, [initialWeek]);
    function moveWeek(days: number) {
        const selected = addDays(week, days);
        setWeek(selected);
        nav?.navigate("?week=" + encodeURIComponent(selected), { replace: true });
    }
    const data = useWeeklyReviewData(week);
    const { review, context, generation } = data;
    const v2 = context?.v2Enabled === true;
    const plan = useWeekPlan({
        review: v2 ? review : null,
        canEdit: data.ready && !generation.running && data.roleContext?.canEdit === true,
    });
    /** A member who can read the week but not change it. */
    const readOnly = data.roleContext?.canEdit === false;
    const latestRun = data.runs[0];
    const failure = generation.error
        ? generation.failure
        : !generation.running && !generation.complete && latestRun?.status === "failed"
          ? latestRun.failureRecord
          : null;
    const [drafts, setDrafts] = useState<Record<string, Draft>>({});
    const [saving, setSaving] = useState<Record<string, boolean>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [expanded, setExpanded] = useState<Record<string, string | null>>({});
    /** The stage chosen for each brief; until one is chosen the week opens where it needs you. */
    const [pins, setPins] = useState<Record<string, StageKey>>({});
    const [citation, setCitation] = useState<{ reportId: string; ref: string } | null>(null);
    const pending = useRef(new Set<string>());
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    const sources = review ? reviewSources(review) : [];
    const topics = review?.report.topics ?? [];
    const decidedIds = new Set(review?.decisions.map(decision => decision.topicId));
    const decided = topics.filter(topic => decidedIds.has(topic.id)).length;
    const undecided = decided < topics.length;
    const firstUndecided = topics.find(topic => !decidedIds.has(topic.id))?.id ?? null;
    const openTopic =
        review && Object.prototype.hasOwnProperty.call(expanded, review.id)
            ? expanded[review.id]
            : firstUndecided;
    const needsSetup = context?.canConfigure === true && !context.policy?.architecture_document_id;
    const canGenerate =
        data.enabled === true &&
        data.ready &&
        !generation.running &&
        !needsSetup &&
        data.roleContext?.canEdit !== false;
    const decideDisabled = !data.ready || generation.running || data.roleContext?.canEdit === false;
    const inspect = (ref: string) => {
        if (review) setCitation({ reportId: review.id, ref });
    };
    const contextHref = "/context?week=" + encodeURIComponent(week);
    const briefHref = review ? weeklyBriefPath(week, review.id) : null;
    const retrieval = review?.evidence.topicRetrieval;
    const degradation =
        retrieval && typeof retrieval === "object" && "degradation" in retrieval
            ? retrieval.degradation
            : null;
    const degraded =
        v2 && degradation !== null && typeof degradation === "object" && "reason" in degradation;

    // Where the week stands, and the stage it opens on. "unread": the plan could
    // not be loaded, so whether there is one is not known.
    const counts = workCounts(plan.plan);
    const planState = !v2
        ? "off"
        : plan.loading
          ? "loading"
          : plan.unread
            ? "unread"
            : !plan.plan
              ? "none"
              : plan.approved
                ? "approved"
                : "proposed";
    const autoStage: StageKey =
        undecided || planState === "off" ? "decide" : planState === "approved" ? "work" : "plan";
    const pinned = review ? pins[review.id] : undefined;
    const stage: StageKey =
        pinned && (v2 || pinned === "brief" || pinned === "decide") ? pinned : autoStage;
    const pin = (next: StageKey) => {
        if (review) setPins(previous => ({ ...previous, [review.id]: next }));
    };
    const needsYou: StageKey | null = undecided
        ? "decide"
        : planState === "none" ||
            planState === "proposed" ||
            planState === "loading" ||
            planState === "unread"
          ? "plan"
          : planState === "approved" && counts.unfinished > 0
            ? "work"
            : null;
    // Every agent task for one agent: the header names it ("3 for Research analyst").
    const agentIds = new Set(
        plan.plan?.tasks
            .filter(task => task.assigneeType === "persona")
            .map(task => task.assigneeId) ?? []
    );
    const soleAgent = agentIds.size === 1 ? plan.personaName([...agentIds][0]!) : null;
    const order: StageKey[] = v2 ? ["brief", "decide", "plan", "work"] : ["brief", "decide"];
    const reached = needsYou ? order.indexOf(needsYou) : order.length;
    const stepState = (key: StageKey): StepState => {
        const index = order.indexOf(key);
        return index < reached ? "done" : index === reached ? "current" : "later";
    };

    /**
     * A topic's header: opens it (closing the one that was open), or closes it
     * when it is the open one. What was typed in it stays.
     */
    function toggleTopic(topicId: string) {
        if (!review) return;
        const next = openTopic === topicId ? null : topicId;
        setExpanded(previous => ({ ...previous, [review.id]: next }));
    }

    /** Opens a decided topic again with its latest decision in the box. */
    function startChange(topicId: string) {
        if (!review) return;
        const latest = review.decisions
            .filter(decision => decision.topicId === topicId)
            .sort((a, b) => b.version - a.version)[0];
        const key = `${review.id}:${topicId}`;
        if (latest) setDrafts(previous => ({ ...previous, [key]: { text: latest.decision } }));
        setExpanded(previous => ({ ...previous, [review.id]: topicId }));
    }

    /**
     * Saves a topic's decision. When it lands, the next undecided topic opens,
     * unless you have moved on meanwhile (`stillHere` is false): then the page
     * stays as you have it.
     */
    async function record(topicId: string, stillHere: () => boolean = () => true) {
        if (!review) return;
        const topic = review.report.topics.find(item => item.id === topicId);
        if (!topic) return;
        const key = `${review.id}:${topicId}`;
        const submitted = drafts[key];
        const text = submitted === undefined ? (topic.recommendation?.call ?? "") : submitted.text;
        if (!text.trim() || pending.current.has(key)) return;
        pending.current.add(key);
        setSaving(previous => ({ ...previous, [key]: true }));
        setErrors(previous => ({ ...previous, [key]: "" }));
        try {
            // Keep the visible text verbatim; only an explicit click calls this endpoint.
            const current = await data.recordDecision(topicId, text);
            if (current && mounted.current) {
                setDrafts(previous => {
                    if (previous[key] !== submitted) return previous;
                    const next = { ...previous };
                    delete next[key];
                    return next;
                });
                // Someone who moved on meanwhile keeps the page as they have it:
                // the topic they opened stays open, and none opens by itself (not
                // even the one that has just become the first undecided).
                const here = stillHere();
                const index = review.report.topics.findIndex(item => item.id === topicId);
                const next = [
                    ...review.report.topics.slice(index + 1),
                    ...review.report.topics.slice(0, index),
                ].find(item => !decidedIds.has(item.id));
                setExpanded(previous => {
                    if (here) return { ...previous, [review.id]: next?.id ?? null };
                    if (Object.prototype.hasOwnProperty.call(previous, review.id)) return previous;
                    return { ...previous, [review.id]: null };
                });
                // Stay on the decisions: the last one decided does not move the page.
                pin("decide");
            }
        } catch (error) {
            if (mounted.current) setErrors(previous => ({ ...previous, [key]: errorText(error) }));
        } finally {
            pending.current.delete(key);
            if (mounted.current) setSaving(previous => ({ ...previous, [key]: false }));
        }
    }

    if (data.enabled === false && !review && data.runs.length === 0)
        return (
            <Page>
                <EmptyBlock title={tr("founder.disabledTitle")} body={tr("founder.disabledBody")} />
            </Page>
        );

    // The sentence under the week's title: what waits for you now.
    let status: ReactNode = null;
    if (review) {
        const decidedAll = topics.length
            ? t("header.status.decided", { count: topics.length })
            : null;
        if (undecided)
            status = t.rich("header.status.waiting", { count: topics.length - decided, ...bold });
        else if (planState === "none")
            status = (
                <>
                    {decidedAll} {t("header.status.planNext")}
                </>
            );
        else if (planState === "proposed")
            status = (
                <>
                    {decidedAll}{" "}
                    {soleAgent
                        ? t.rich("header.status.planReadyAgent", {
                              tasks: counts.tasks,
                              agents: counts.agentTasks,
                              agent: soleAgent,
                              all: counts.agentTasks === counts.tasks ? "yes" : "no",
                              ...bold,
                          })
                        : t.rich("header.status.planReady", {
                              tasks: counts.tasks,
                              agents: counts.agentTasks,
                              ...bold,
                          })}
                </>
            );
        else if (planState === "approved") {
            const forYou = counts.questions + counts.drafts;
            const waiting = [
                counts.questions ? t("header.status.question", { count: counts.questions }) : "",
                counts.drafts ? t("header.status.draft", { count: counts.drafts }) : "",
            ].filter(Boolean);
            status = forYou
                ? t.rich("header.status.forYou", {
                      count: forYou,
                      list: fmt.list(waiting),
                      ...bold,
                  })
                : counts.ownerTodo
                  ? t.rich("header.status.yours", { count: counts.ownerTodo, ...bold })
                  : counts.running + counts.queued
                    ? t("header.status.working")
                    : t("header.status.quiet");
        }
        // Loading, or not loaded: what the plan holds is not known, so the sentence says no more.
        else status = decidedAll;
    }

    // The strip: one step per stage, with where each stands.
    const steps: Step[] = [];
    if (review) {
        const run = data.runs.find(item => item.id === review.id);
        const writtenAt = run?.created_at ?? review.evidence.inputSnapshot?.asOf ?? null;
        const timed = writtenAt !== null && writtenAt.length > 10;
        steps.push(
            {
                key: "brief",
                label: t("steps.brief"),
                value: t("steps.ready"),
                meta: !writtenAt
                    ? t("steps.sources", { count: sources.length })
                    : timed && when.isToday(writtenAt)
                      ? t("steps.briefToday", { time: when.time(writtenAt), count: sources.length })
                      : t("steps.briefMeta", { date: when.day(writtenAt), count: sources.length }),
                state: stepState("brief"),
            },
            {
                key: "decide",
                label: t("steps.decide"),
                value: t("steps.decided", { decided, total: topics.length }),
                ticks: topics.length ? { done: decided, total: topics.length } : undefined,
                state: stepState("decide"),
            }
        );
        if (v2) {
            const running = counts.running - counts.stalled;
            const parts = [
                running ? t("steps.running", { count: running }) : "",
                counts.stalled ? t("steps.stalled", { count: counts.stalled }) : "",
                counts.ownerTodo ? t("steps.toDo", { count: counts.ownerTodo }) : "",
                counts.queued ? t("steps.queued", { count: counts.queued }) : "",
                counts.done ? t("steps.done", { count: counts.done }) : "",
            ].filter(Boolean);
            steps.push(
                {
                    key: "plan",
                    label: t("steps.plan"),
                    value:
                        planState === "loading"
                            ? "…"
                            : planState === "unread"
                              ? t("steps.notLoaded")
                              : planState === "none"
                                ? t("steps.notYet")
                                : planState === "approved"
                                  ? t("plan.approved")
                                  : t("steps.tasks", { count: counts.tasks }),
                    meta:
                        planState === "proposed" ? (
                            t("plan.needsApproval")
                        ) : planState === "approved" && plan.plan ? (
                            <Mono>{t("plan.version", { version: plan.plan.version })}</Mono>
                        ) : undefined,
                    state: stepState("plan"),
                },
                {
                    key: "work",
                    label: t("steps.work"),
                    value:
                        planState === "loading"
                            ? "…"
                            : planState === "unread"
                              ? t("steps.notLoaded")
                              : planState !== "approved"
                                ? t("steps.notYet")
                                : counts.unfinished === 0
                                  ? t("steps.allDone")
                                  : t("steps.forYou", { count: counts.questions + counts.drafts }),
                    meta:
                        planState === "approved" && parts.length ? (
                            <Mono>{parts.join(" · ")}</Mono>
                        ) : undefined,
                    state: stepState("work"),
                }
            );
        }
    }

    /** No brief this week and none being written: the body offers Generate (or Context first). */
    const emptyState =
        !data.loading && data.ready && !review && !data.loadError && !generation.running;
    const acceptedRuns = data.runs.filter(run => run.status === "accepted");
    const { numbers, newest } = briefVersions(data.runs);
    const mono = (chunks: ReactNode) => <Mono>{chunks}</Mono>;
    // Radix keeps a class off the value and lines its children up in a column, so the
    // words sit in one span and the icon stays outside.
    const historyLabel = (
        <span>
            {t("header.history")}
            {review && newest && review.id !== newest.id && numbers.has(review.id) ? (
                <span className="text-ink-3">
                    {" "}
                    {t.rich("header.versionShort", { version: numbers.get(review.id)!, mono })}
                </span>
            ) : null}
        </span>
    );
    const actions = (
        <>
            {review?.evidence.qualityEvidence === "injected-deterministic" ? (
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Badge variant="warn" tabIndex={0} aria-label={tr("synthetic")}>
                            <FlaskConical aria-hidden="true" />
                            {tr("founder.injectedBadge")}
                        </Badge>
                    </TooltipTrigger>
                    <TooltipContent>{tr("synthetic")}</TooltipContent>
                </Tooltip>
            ) : null}
            {review || acceptedRuns.length ? (
                <Select
                    value={review?.id ?? undefined}
                    disabled={!data.ready || generation.running}
                    onValueChange={id => void data.selectReport(id)}
                >
                    <SelectTrigger
                        size="sm"
                        aria-label={tr("history")}
                        className="text-ink-2 hover:bg-line-2 hover:text-ink @max-sm:data-[size=sm]:h-10 w-auto gap-1.5 border-transparent bg-transparent px-2.5 text-[13px] font-medium shadow-none dark:bg-transparent [&>svg:last-child]:hidden"
                    >
                        <History aria-hidden="true" className="size-3.5" />
                        <SelectValue placeholder={historyLabel}>{historyLabel}</SelectValue>
                    </SelectTrigger>
                    <SelectContent align="end">
                        {acceptedRuns.map(run => (
                            <SelectItem
                                key={run.id}
                                value={run.id}
                                className="min-h-[var(--radix-select-trigger-height)] text-[13px]"
                            >
                                <span>
                                    {t.rich("header.versionItem", {
                                        version: numbers.get(run.id) ?? 1,
                                        date: when.stamp(run.created_at),
                                        mono,
                                    })}
                                </span>
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            ) : null}
            {emptyState ? null : (
                // Also while a week loads, and when its brief cannot be read: a new one can replace it.
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="@max-sm:h-10"
                    disabled={!canGenerate}
                    onClick={() => void data.generate()}
                >
                    <RefreshCw aria-hidden="true" />
                    {review || acceptedRuns.length || data.loadError
                        ? tr("founder.regenerate")
                        : t("header.generate")}
                </Button>
            )}
        </>
    );

    // What happened to the last brief that was asked for.
    const code = generation.error ? weeklyReviewErrorCode(generation.error) : null;
    const kept = code !== null && (NOT_ADMITTED.has(code) || INTERRUPTED.has(code));
    let outcome: ReactNode = null;
    // Amber when the brief before it stays; red when nothing was kept.
    if (failure) outcome = <Notice tone={kept ? "warn" : "bad"}>{failureText(failure)}</Notice>;
    else if (code && NOT_ADMITTED.has(code))
        outcome = (
            <Notice tone="warn">
                {t(review ? "generation.notAdmitted" : "generation.notAdmittedFirst")}
            </Notice>
        );
    else if (code && INTERRUPTED.has(code))
        outcome = (
            <Notice tone="warn">
                {t(review ? "generation.interrupted" : "generation.interruptedFirst")}
            </Notice>
        );
    else if (code && !generation.failedStage)
        outcome = (
            <Notice tone="bad">
                {t.rich("generation.notStarted", { reason: errorText(code), ...bold })}
            </Notice>
        );
    else if (code) outcome = <Notice tone="bad">{errorText(code)}</Notice>;

    const retry = (onClick: () => void) => (
        <Button
            type="button"
            variant="outline"
            size="sm"
            className="@max-sm:h-10"
            onClick={onClick}
        >
            {tc("actions.retry")}
        </Button>
    );
    const notices = [
        kept ? null : <ReviewGenerationProgress key="progress" generation={generation} />,
        outcome ? <div key="outcome">{outcome}</div> : null,
        data.loadError ? (
            <Notice
                key="load"
                tone="bad"
                action={
                    data.loadError === "source_snapshot_regeneration_required"
                        ? undefined
                        : retry(() => void data.reload())
                }
            >
                {errorText(data.loadError)}
            </Notice>
        ) : null,
        data.contextError ? (
            <Notice key="context" tone="bad" action={retry(() => void data.reloadContext())}>
                {errorText(data.contextError)}
            </Notice>
        ) : null,
    ];

    return (
        <Page>
            <PageHeader
                title={
                    <WeekTitle
                        previousLabel={tr("founder.previousWeek")}
                        nextLabel={tr("founder.nextWeek")}
                        onPrevious={() => moveWeek(-7)}
                        onNext={() => moveWeek(7)}
                    >
                        {tr("founder.weekOf", { date: fmt.weekRange(week, addDays(week, 6)) })}
                    </WeekTitle>
                }
                sub={status}
                actions={actions}
            />
            <div className="mt-5 space-y-3 empty:hidden">{notices}</div>
            {data.loading && !review ? (
                <div aria-busy="true" className="mt-7 space-y-4">
                    <Skeleton className="h-[78px] w-full rounded-xl" />
                    <Skeleton className="h-36 w-full rounded-xl" />
                    <Skeleton className="h-52 w-full rounded-xl" />
                </div>
            ) : null}
            {emptyState ? (
                needsSetup ? (
                    <EmptyBlock
                        className="mt-7 max-w-[720px]"
                        title={tr("founder.setupTitle")}
                        body={t("empty.setupBody")}
                        action={
                            <Button asChild variant="outline" size="sm" className="@max-sm:h-10">
                                <ScreenLink href={contextHref}>{tr("openContext")}</ScreenLink>
                            </Button>
                        }
                    />
                ) : !data.contextLoading ? (
                    <EmptyBlock
                        className="mt-7 max-w-[720px]"
                        title={tr("founder.emptyTitle")}
                        body={t("empty.body")}
                        action={
                            <Button
                                type="button"
                                size="sm"
                                className="@max-sm:h-10"
                                disabled={!canGenerate}
                                onClick={() => void data.generate()}
                            >
                                {t("header.generate")}
                            </Button>
                        }
                    />
                ) : null
            ) : null}
            {review && briefHref ? (
                <>
                    <StepStrip
                        steps={steps}
                        label={tl("stepsLabel")}
                        selected={stage}
                        onSelect={key => pin(key as StageKey)}
                        stepNumberLabel={number => tl("stepNumber", { number })}
                        className={v2 ? undefined : "@max-sm:grid-cols-2 max-w-[880px] grid-cols-2"}
                    />
                    {stage === "brief" ? (
                        <Columns
                            className="max-w-[880px]"
                            main={
                                <BriefSummary
                                    full
                                    review={review}
                                    sources={sources}
                                    documents={context?.documents}
                                    onInspect={inspect}
                                    briefHref={briefHref}
                                />
                            }
                        />
                    ) : null}
                    {stage === "decide" ? (
                        <Columns
                            className={v2 ? undefined : "max-w-[880px]"}
                            main={
                                <>
                                    {degraded ? (
                                        <Notice
                                            tone="info"
                                            icon={<CircleDashed aria-hidden="true" />}
                                            className="mb-6"
                                        >
                                            {t("plan.degraded")}
                                        </Notice>
                                    ) : null}
                                    <BriefSummary
                                        review={review}
                                        sources={sources}
                                        documents={context?.documents}
                                        onInspect={inspect}
                                        briefHref={briefHref}
                                    />
                                    <section
                                        className="mt-8"
                                        aria-label={tr("founder.decisionCount", {
                                            decided,
                                            total: topics.length,
                                        })}
                                    >
                                        <SectionHeading
                                            aside={t("decide.done", {
                                                decided,
                                                total: topics.length,
                                            })}
                                        >
                                            {t("decide.title")}
                                        </SectionHeading>
                                        <ol className="flex flex-col gap-2.5">
                                            {topics.map((topic, index) => {
                                                const key = `${review.id}:${topic.id}`;
                                                return (
                                                    <WeeklyReviewTopicCard
                                                        key={key}
                                                        topic={topic}
                                                        number={index + 1}
                                                        open={openTopic === topic.id}
                                                        onOpen={() => toggleTopic(topic.id)}
                                                        decisions={review.decisions}
                                                        draft={drafts[key]?.text}
                                                        onDraft={text =>
                                                            setDrafts(previous => ({
                                                                ...previous,
                                                                [key]: { text },
                                                            }))
                                                        }
                                                        onReset={() =>
                                                            setDrafts(previous => {
                                                                const next = { ...previous };
                                                                delete next[key];
                                                                return next;
                                                            })
                                                        }
                                                        onRecord={stillHere =>
                                                            void record(topic.id, stillHere)
                                                        }
                                                        onChange={() => startChange(topic.id)}
                                                        saving={saving[key] ?? false}
                                                        disabled={decideDisabled}
                                                        error={errors[key]}
                                                        sources={sources}
                                                        documents={context?.documents}
                                                        onInspect={inspect}
                                                    />
                                                );
                                            })}
                                        </ol>
                                    </section>
                                </>
                            }
                            side={
                                v2 ? (
                                    <DecideSide
                                        key={review.id}
                                        plan={plan}
                                        member={readOnly}
                                        onCreate={() => {
                                            pin("plan");
                                            void plan.create();
                                        }}
                                        onSeePlan={() => pin("plan")}
                                    />
                                ) : undefined
                            }
                        />
                    ) : null}
                    {/* Keyed by brief: an open dialog, menu or row of one week never acts on another's plan. */}
                    {stage === "plan" ? (
                        <PlanStage
                            key={review.id}
                            review={review}
                            plan={plan}
                            member={readOnly}
                            sources={sources}
                            documents={context?.documents}
                            onInspect={inspect}
                            degraded={degraded}
                            onChangeDecision={topicId => {
                                startChange(topicId);
                                pin("decide");
                            }}
                            onApproved={() => pin("work")}
                        />
                    ) : null}
                    {stage === "work" ? (
                        <WorkStage
                            key={review.id}
                            plan={plan}
                            member={readOnly}
                            sources={sources}
                            documents={context?.documents}
                            onInspect={inspect}
                            onChangePlan={() => pin("plan")}
                            onSeePlan={() => pin("plan")}
                        />
                    ) : null}
                    <ReviewCitationDialog
                        reportId={review.id}
                        reference={citation?.reportId === review.id ? citation.ref : null}
                        onClose={() => setCitation(null)}
                    />
                </>
            ) : null}
        </Page>
    );
}
