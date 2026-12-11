"use client";

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
    Ban,
    Check,
    ChevronDown,
    Circle,
    CircleCheck,
    CircleDashed,
    CircleHelp,
    CirclePause,
    CircleX,
    Eye,
    Hourglass,
    LoaderCircle,
    Pencil,
    Timer,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import type { WeeklyReviewContextDto } from "../../api";
import type { V2Task } from "../../v2-api";
import { ReviewCitationChips, type ReviewSource } from "../ReviewCitationChips";
import { TextAction } from "../context/fields";
import { MoreMenu } from "../look/MoreMenu";
import { Columns, EmptyBlock, Missing, Mono, Who } from "../look/parts";
import { safeReason, workOrder, workState, type WorkState } from "./plan-logic";
import { AgentsSide, PlanHeading, PlanNotices, useTaskWho } from "./parts";
import type { WeekPlan } from "./useWeekPlan";
import { useWhen } from "./useWhen";

type Tone = "plain" | "you" | "run" | "bad" | "ok";

const STATUS: Record<WorkState, { icon: typeof Circle; tone: Tone }> = {
    waiting_input: { icon: CircleHelp, tone: "you" },
    submitted: { icon: Eye, tone: "you" },
    running: { icon: LoaderCircle, tone: "run" },
    stalled: { icon: Timer, tone: "plain" },
    todo: { icon: Circle, tone: "plain" },
    queued: { icon: Hourglass, tone: "plain" },
    proposed: { icon: CircleDashed, tone: "plain" },
    failed: { icon: CircleX, tone: "bad" },
    blocked: { icon: CirclePause, tone: "you" },
    completed: { icon: CircleCheck, tone: "ok" },
    cancelled: { icon: Ban, tone: "plain" },
};

const TONE: Record<Tone, string> = {
    plain: "text-ink-2",
    you: "text-warn-ink",
    run: "text-info-ink",
    bad: "text-danger-ink",
    ok: "text-success-ink",
};

type Shared = {
    plan: WeekPlan;
    /** Can look but not act. */
    member: boolean;
    sources: ReviewSource[];
    documents?: WeeklyReviewContextDto["documents"];
    onInspect: (ref: string) => void;
};

/**
 * The Work stage: the approved plan's tasks in the order they need you —
 * a question, a draft to review, what is running, your own tasks, the
 * queue, what failed, then what is done. One task opens at a time, in
 * place, with what it needs (an answer, a review, your completion notes).
 * Every unfinished task keeps Cancel task in its … menu.
 */
export function WorkStage({
    onChangePlan,
    onSeePlan,
    ...shared
}: Shared & {
    onChangePlan: () => void;
    onSeePlan: () => void;
}) {
    const t = useTranslations("vantage.week");
    const { plan, member } = shared;
    const headingId = useId();
    const now = Date.now();
    const current = plan.plan;
    const [opened, setOpened] = useState<string | null | undefined>(undefined);

    if (plan.loading || !current || !plan.approved)
        return (
            <Columns
                main={
                    <>
                        <PlanNotices plan={plan} member={member} />
                        {plan.loading ||
                        (!current &&
                            (plan.error === "unavailable" ||
                                plan.error === "regenerate")) ? null : (
                            <EmptyBlock
                                title={t("work.notYet")}
                                body={t("work.notYetBody")}
                                action={
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="@max-sm:h-10"
                                        onClick={onSeePlan}
                                    >
                                        {t("plan.see")}
                                    </Button>
                                }
                            />
                        )}
                    </>
                }
                side={<AgentsSide plan={plan} stage="work" />}
            />
        );

    const tasks = workOrder(current.tasks, now);
    const firstForYou =
        tasks.find(task => task.status === "waiting_input" || task.status === "submitted")?.id ??
        null;
    const open = opened === undefined ? firstForYou : opened;
    return (
        <Columns
            main={
                <>
                    <PlanNotices plan={plan} member={member} />
                    <section aria-labelledby={headingId}>
                        <PlanHeading
                            id={headingId}
                            approved
                            detail={
                                <Mono>
                                    {t("plan.versionTasks", {
                                        version: current.version,
                                        count: current.tasks.length,
                                    })}
                                </Mono>
                            }
                            actions={
                                member ? null : (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="@max-sm:h-10"
                                        onClick={onChangePlan}
                                    >
                                        <Pencil aria-hidden="true" />
                                        {t("work.changePlan")}
                                    </Button>
                                )
                            }
                        />
                        <ol className="mt-3.5 flex flex-col gap-2">
                            {tasks.map(task => (
                                <WorkRow
                                    key={task.id}
                                    task={task}
                                    state={workState(task, now)}
                                    open={open === task.id}
                                    onOpen={() => setOpened(task.id)}
                                    onClose={() => setOpened(null)}
                                    onSeePlan={onSeePlan}
                                    {...shared}
                                />
                            ))}
                        </ol>
                    </section>
                </>
            }
            side={<AgentsSide plan={plan} stage="work" />}
        />
    );
}

/**
 * One task at work: its status, who has it, what is happening, and what it
 * needs from you. Its title opens what the task asks for (its details), and
 * then the question, the draft or your completion notes. While the task has
 * an unsaved edit on Plan its buttons wait, and the row says so with the way
 * back to Plan.
 */
function WorkRow({
    task,
    state,
    open,
    onOpen,
    onClose,
    onSeePlan,
    plan,
    member,
    sources,
    documents,
    onInspect,
}: Shared & {
    task: V2Task;
    state: WorkState;
    open: boolean;
    onOpen: () => void;
    onClose: () => void;
    onSeePlan: () => void;
}) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const tc = useTranslations("common");
    const who = useTaskWho(plan);
    const { when } = useWhen();
    const bodyId = useId();
    const persona = task.assigneeType === "persona";
    const name = who(task);
    const ownerTodo = !persona && task.status === "todo";
    const finished = task.status === "completed" || task.status === "cancelled";
    const canAct = !member && plan.approved && (ownerTodo || (persona && !finished));
    // Approval and this task's buttons wait while its editor has unsaved changes.
    const unsaved = plan.drafts[task.id]?.changed === true;
    const disabled = plan.locked || unsaved;
    const runnable =
        canAct &&
        persona &&
        (task.status === "queued" ||
            task.status === "failed" ||
            task.status === "blocked" ||
            state === "stalled");
    const question = task.status === "waiting_input" && task.question ? task.question : null;
    const hasResult = Boolean(task.structuredResult ?? (persona && task.result));
    const details = task.description.trim();
    // What the open row holds after the details: a question, a draft, your notes.
    const needs =
        question !== null || task.status === "submitted" || (ownerTodo && canAct) || hasResult;
    const hasBody = details !== "" || needs;
    const { icon: Icon, tone } = STATUS[state];
    const attempt = task.latestAttempt?.number;

    const meta = (() => {
        if (!persona) return t("work.meta.you", { priority: task.priority });
        if (state === "waiting_input") return t("work.meta.asked", { who: name });
        if (state === "submitted") return t("work.meta.draft", { who: name });
        if (state === "blocked") return t("work.meta.blocker", { who: name });
        if (state === "queued") return t("work.meta.waits", { who: name });
        if (state === "proposed") return t("work.meta.notApproved", { who: name });
        if (state === "stalled" && attempt)
            return t("work.meta.stalled", {
                who: name,
                number: attempt,
                time: when(task.latestAttempt?.leaseUntil),
            });
        if (state === "running" && attempt)
            return t("work.meta.attempt", { who: name, number: attempt });
        if (state === "failed" && attempt)
            return t("work.meta.stopped", { who: name, number: attempt });
        return task.workType
            ? t("work.meta.kind", { who: name, kind: t(`plan.kinds.${task.workType}`) })
            : name;
    })();

    const reasonCode = task.reason ?? task.latestAttempt?.reason;
    const reason = (code: string) => tv(`reasons.${safeReason(code)}`);
    const notes: ReactNode[] = [];
    if (state === "stalled") notes.push(task.reason ? reason(task.reason) : t("work.stalledBody"));
    // Why it stopped, waits or retries; a draft or a question needs no reason under it.
    else if (
        reasonCode &&
        (state === "failed" || state === "blocked" || state === "queued" || state === "running")
    )
        notes.push(reason(reasonCode));
    if (task.status === "completed")
        notes.push(
            persona
                ? t("work.accepted")
                : task.result
                  ? t("work.yourNote", { note: task.result })
                  : null
        );

    const inline: ReactNode[] = [];
    if (ownerTodo && canAct && !open)
        inline.push(
            <Button
                key="done"
                type="button"
                variant="outline"
                size="sm"
                className="@max-sm:h-10"
                disabled={disabled}
                onClick={onOpen}
            >
                {tv("complete")}
            </Button>
        );
    if (runnable)
        inline.push(
            <Button
                key="run"
                type="button"
                variant="outline"
                size="sm"
                className="@max-sm:h-10"
                disabled={disabled}
                onClick={() => void plan.act(task, "run")}
            >
                {state === "queued"
                    ? t("work.runNow")
                    : state === "stalled"
                      ? tv("run")
                      : tc("actions.tryAgain")}
            </Button>
        );

    const draftLike = task.status === "submitted" || task.status === "proposed";
    return (
        <li
            data-task={task.id}
            data-state={state}
            className={cn(
                "@max-sm:grid-cols-[28px_minmax(0,1fr)_auto] @max-sm:gap-y-1 grid grid-cols-[132px_28px_minmax(0,1fr)_auto] items-start gap-x-3 rounded-[10px] border px-3.5 py-3",
                finished
                    ? "border-line-2 bg-transparent"
                    : draftLike
                      ? "border-ink-4 border-dashed bg-transparent"
                      : "border-line bg-panel",
                open && "border-brand"
            )}
        >
            <span
                className={cn(
                    "@max-sm:col-start-2 @max-sm:row-start-1 inline-flex h-7 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium",
                    TONE[tone]
                )}
            >
                <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
                {t(`work.status.${state}`)}
            </span>
            <Who
                kind={persona ? "agent" : "you"}
                label={name}
                className="@max-sm:col-start-1 @max-sm:row-start-1"
            />
            <div className="@max-sm:col-span-2 @max-sm:col-start-2 @max-sm:row-start-2 min-w-0">
                {hasBody ? (
                    <Button
                        type="button"
                        variant="link"
                        aria-expanded={open}
                        aria-controls={bodyId}
                        onClick={open ? onClose : onOpen}
                        className={cn(
                            // 24px to press on a desktop, a 40px row on a phone; the layout keeps its place.
                            "@max-sm:my-0 @max-sm:flex @max-sm:min-h-10 @max-sm:w-full @max-sm:items-center @max-sm:justify-between @max-sm:py-0 group -mx-1 -my-0.5 h-auto min-h-6 max-w-full items-start justify-start gap-1 whitespace-normal rounded px-1 py-0.5 text-left text-[14px] font-medium leading-5 hover:no-underline has-[>svg]:px-1",
                            finished ? "text-ink-2" : "text-ink"
                        )}
                    >
                        <span className="min-w-0 underline-offset-4 group-hover:underline">
                            {task.title}
                        </span>
                        <ChevronDown
                            aria-hidden="true"
                            className={cn(
                                "text-ink-3 @max-sm:mt-0 mt-[3px] size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
                                open && "rotate-180"
                            )}
                        />
                    </Button>
                ) : (
                    <p
                        className={cn(
                            "text-[14px] font-medium leading-5",
                            finished ? "text-ink-2" : "text-ink"
                        )}
                    >
                        {task.title}
                    </p>
                )}
                <p className="text-ink-3 mt-1 text-[12px] leading-[17px]">{meta}</p>
                {notes.filter(Boolean).map((note, index) => (
                    <p
                        key={index}
                        className="text-ink-2 mt-0.5 line-clamp-3 text-[13px] leading-[19px]"
                    >
                        {note}
                    </p>
                ))}
                {unsaved && canAct ? (
                    <p className="text-ink-2 mt-1 flex flex-wrap items-center gap-x-2 text-[13px] leading-[19px]">
                        <span className="inline-flex min-w-0 items-start gap-1.5">
                            <Pencil
                                aria-hidden="true"
                                className="text-warn-ink mt-[3px] size-3.5 shrink-0"
                            />
                            {t("work.unsaved")}
                        </span>
                        <TextAction onClick={onSeePlan}>{t("work.goToPlan")}</TextAction>
                    </p>
                ) : null}
                {open && hasBody ? (
                    <div id={bodyId} className="border-line-2 mt-2.5 border-t pt-3">
                        {details ? (
                            <p
                                className={cn(
                                    "text-ink-2 whitespace-pre-wrap break-words text-[13px] leading-[19px]",
                                    needs && "mb-3"
                                )}
                            >
                                {details}
                            </p>
                        ) : null}
                        {question !== null ? (
                            <Answer
                                task={task}
                                question={question}
                                plan={plan}
                                disabled={disabled}
                                member={member}
                            />
                        ) : null}
                        {hasResult ? (
                            <TaskResult
                                task={task}
                                sources={sources}
                                documents={documents}
                                onInspect={onInspect}
                            />
                        ) : null}
                        {task.status === "submitted" ? (
                            <>
                                <p className="border-line-2 text-ink-2 mt-3 flex gap-2 border-t pt-2.5 text-[13px] leading-[19px]">
                                    <Check
                                        aria-hidden="true"
                                        className="text-success-ink mt-0.5 size-3.5 shrink-0"
                                    />
                                    <span>
                                        {t("plan.doneWhen", {
                                            criterion: task.acceptanceCriterion,
                                        })}
                                    </span>
                                </p>
                                {canAct ? (
                                    <div className="mt-3 flex flex-wrap gap-2">
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            className="@max-sm:h-10"
                                            disabled={disabled}
                                            onClick={() => void plan.act(task, "accept")}
                                        >
                                            {tv("accept")}
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="@max-sm:h-10"
                                            disabled={disabled}
                                            onClick={() => void plan.act(task, "rework")}
                                        >
                                            {tv("rework")}
                                        </Button>
                                    </div>
                                ) : null}
                            </>
                        ) : null}
                        {ownerTodo && canAct ? (
                            <CompletionNotes
                                task={task}
                                plan={plan}
                                disabled={disabled}
                                onCancel={onClose}
                            />
                        ) : null}
                    </div>
                ) : null}
            </div>
            <span className="@max-sm:col-start-3 @max-sm:row-start-1 -mr-1.5 flex items-center gap-1.5">
                {inline}
                {canAct ? (
                    <MoreMenu
                        label={t("work.more")}
                        disabled={disabled}
                        items={[
                            {
                                key: "cancel",
                                label: tv("cancel"),
                                icon: <Ban aria-hidden="true" />,
                                destructive: true,
                                onSelect: () => void plan.act(task, "cancel"),
                            },
                        ]}
                    />
                ) : null}
            </span>
        </li>
    );
}

/** An agent's question, and the answer that lets it carry on. */
function Answer({
    task,
    question,
    plan,
    disabled,
    member,
}: {
    task: V2Task;
    question: string;
    plan: WeekPlan;
    disabled: boolean;
    member: boolean;
}) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const id = useId();
    const answer = plan.text("answer", task);
    return (
        <div>
            <p className="text-ink whitespace-pre-wrap text-[16px] font-semibold leading-[23px]">
                {question}
            </p>
            {member ? null : (
                <>
                    <div className="mt-2.5 max-w-[560px] space-y-1.5">
                        <Label htmlFor={id} className="text-ink-2 text-[13px] font-medium">
                            {tv("ownerAnswer")}
                        </Label>
                        <Textarea
                            id={id}
                            rows={2}
                            value={answer}
                            maxLength={2000}
                            disabled={disabled}
                            className="min-h-[60px] text-[14px] leading-[21px]"
                            onChange={event => plan.setText("answer", task, event.target.value)}
                        />
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                        <Button
                            type="button"
                            size="sm"
                            className="@max-sm:h-10"
                            disabled={disabled || !answer.trim()}
                            onClick={() => void plan.answer(task, answer.trim())}
                        >
                            {tv("answerAndResume")}
                        </Button>
                    </div>
                    <p className="text-ink-3 mt-2 text-[12px] leading-[17px]">
                        {t("work.answerHint")}
                    </p>
                </>
            )}
        </div>
    );
}

/** Your account of a task you did yourself: Mark done saves it with the task. */
function CompletionNotes({
    task,
    plan,
    disabled,
    onCancel,
}: {
    task: V2Task;
    plan: WeekPlan;
    disabled: boolean;
    onCancel: () => void;
}) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const tc = useTranslations("common");
    const id = useId();
    const notes = plan.text("notes", task);
    return (
        <div>
            <div className="max-w-[560px] space-y-1.5">
                <Label htmlFor={id} className="text-ink-2 text-[13px] font-medium">
                    {tv("notes")}
                </Label>
                <Textarea
                    id={id}
                    rows={2}
                    value={notes}
                    maxLength={12000}
                    disabled={disabled}
                    className="min-h-[60px] text-[14px] leading-[21px]"
                    onChange={event => plan.setText("notes", task, event.target.value)}
                />
            </div>
            <p className="text-ink-3 mt-2 text-[12px] leading-[17px]">{t("work.notesHint")}</p>
            <div className="mt-3 flex flex-wrap gap-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="@max-sm:h-10"
                    disabled={disabled || !notes.trim()}
                    onClick={() => void plan.act(task, "complete", notes.trim())}
                >
                    {tv("complete")}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="@max-sm:h-10"
                    onClick={onCancel}
                >
                    {tc("actions.cancel")}
                </Button>
            </div>
        </div>
    );
}

/** What an agent handed back: its summary, each finding with its sources, and what it could not answer. */
function TaskResult({
    task,
    sources,
    documents,
    onInspect,
}: Pick<Shared, "sources" | "documents" | "onInspect"> & { task: V2Task }) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const result = task.structuredResult;
    if (!result)
        return task.result ? (
            <p className="text-ink whitespace-pre-wrap text-[14px] leading-[21px]">{task.result}</p>
        ) : null;
    const bullet = (
        <span
            aria-hidden="true"
            className="bg-ink-3 absolute left-0 top-2 size-[5px] rounded-full"
        />
    );
    const items = [
        ...result.claims.map((claim, index) => (
            <li key={`claim-${index}`} className="relative pl-3.5">
                {bullet}
                <span className="whitespace-pre-wrap">{claim.text}</span>{" "}
                {task.originReviewId ? (
                    <span className="text-ink-3 text-[13px]">{tv("carriedEvidence")}</span>
                ) : (
                    <ReviewCitationChips
                        refs={claim.refs}
                        sources={sources}
                        documents={documents}
                        onInspect={onInspect}
                    />
                )}
            </li>
        )),
        ...result.unknowns.map((question, index) => (
            <li key={`unknown-${index}`} className="relative pl-3.5">
                {bullet}
                <Missing>{t("work.openQuestion", { question })}</Missing>
            </li>
        )),
    ];
    return (
        <div className="space-y-2">
            {result.summary ? (
                <p className="text-ink whitespace-pre-wrap text-[14px] leading-[21px]">
                    {result.summary}
                </p>
            ) : null}
            {items.length ? (
                <ul className="text-ink flex flex-col gap-2 text-[14px] leading-[21px]">{items}</ul>
            ) : null}
        </div>
    );
}
