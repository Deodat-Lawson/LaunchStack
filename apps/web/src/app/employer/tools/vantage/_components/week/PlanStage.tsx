"use client";

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
    Bot,
    CircleX,
    FileText,
    Pencil,
    RefreshCw,
    Trash2,
    TriangleAlert,
    UserRound,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import { ConfirmDialog } from "~/components/ui/confirm-dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";

import type { WeeklyReviewContextDto, WeeklyReviewDto } from "../../api";
import { useVantageFormat } from "../../_lib/format";
import type { V2Carryover, V2Task } from "../../v2-api";
import { ReviewCitationChips, type ReviewSource } from "../ReviewCitationChips";
import { TextAction } from "../context/fields";
import { MoreMenu } from "../look/MoreMenu";
import { Card, Columns, EmptyBlock, Mono, SideHeading, Who } from "../look/parts";
import { tasksByTopic } from "./plan-logic";
import { AgentsSide, CarryDetails, PlanHeading, PlanNotices, Priority, useTaskWho } from "./parts";
import type { TaskDraft, WeekPlan } from "./useWeekPlan";

const WORK_TYPES = ["analysis", "comparison", "draft", "human_action"] as const;
const PRIORITIES = ["low", "medium", "high"] as const;

type Shared = {
    review: WeeklyReviewDto;
    plan: WeekPlan;
    /** Can look but not change: no edit, remove, include or approve. */
    member: boolean;
    sources: ReviewSource[];
    documents?: WeeklyReviewContextDto["documents"];
    onInspect: (ref: string) => void;
};

/**
 * The Plan stage: the decisions as tasks for you and your agents, grouped
 * by topic, dashed until approved. Each task edits in place; Approve the
 * plan binds this exact version. Last week's unfinished tasks wait on the
 * side until included, and the agents say what they will start on approval.
 */
export function PlanStage({
    degraded,
    onChangeDecision,
    onApproved,
    ...shared
}: Shared & {
    degraded: boolean;
    /** Open a topic on the Decide stage with its decision ready to change. */
    onChangeDecision: (topicId: string) => void;
    onApproved: () => void;
}) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const { review, plan, member } = shared;
    const headingId = useId();
    const [details, setDetails] = useState(false);
    const current = plan.plan;

    let main;
    if (plan.loading)
        main = (
            <div aria-busy="true" className="space-y-3">
                <p role="status" className="text-ink-3 text-[13px] leading-[19px]">
                    {tv("loading")}
                </p>
                <Skeleton className="h-8 w-60" />
                <Skeleton className="h-20 w-full rounded-[10px]" />
                <Skeleton className="h-20 w-full rounded-[10px]" />
            </div>
        );
    else if (!current)
        main =
            plan.error === "unavailable" || plan.error === "regenerate" ? null : (
                <EmptyBlock
                    title={t("plan.none")}
                    body={t("plan.noneBody")}
                    action={
                        member ? null : (
                            <Button
                                type="button"
                                size="sm"
                                className="@max-sm:h-10"
                                disabled={plan.locked}
                                onClick={() => void plan.create()}
                            >
                                {t("plan.create")}
                            </Button>
                        )
                    }
                />
            );
    else {
        const groups = [...tasksByTopic(current)];
        main = (
            <section aria-labelledby={headingId}>
                <PlanHeading
                    id={headingId}
                    approved={plan.approved}
                    detail={<Mono>{t("plan.version", { version: current.version })}</Mono>}
                    actions={
                        <>
                            {member || plan.approved ? null : (
                                <Button
                                    type="button"
                                    size="sm"
                                    className="@max-sm:h-10"
                                    disabled={plan.approveBlocked}
                                    onClick={() =>
                                        void plan.approve().then(done => done && onApproved())
                                    }
                                >
                                    {t("plan.approve")}
                                </Button>
                            )}
                            <MoreMenu
                                label={t("plan.more")}
                                items={[
                                    {
                                        key: "refresh",
                                        label: tv("refresh"),
                                        icon: <RefreshCw aria-hidden="true" />,
                                        disabled:
                                            plan.busy || (plan.dirty && !plan.refreshRequired),
                                        onSelect: () => void plan.refreshPlan(),
                                    },
                                    {
                                        key: "details",
                                        label: t("plan.details"),
                                        icon: <FileText aria-hidden="true" />,
                                        onSelect: () => setDetails(previous => !previous),
                                    },
                                ]}
                            />
                        </>
                    }
                />
                {details ? (
                    <p className="text-ink-3 mt-1.5 break-all text-[12px] leading-[17px]">
                        {t.rich("plan.detailsLine", {
                            hash: current.hash,
                            mono: chunks => <Mono className="text-ink-2">{chunks}</Mono>,
                        })}
                    </p>
                ) : null}
                <p className="text-ink-2 mt-1.5 max-w-[680px] text-[13px] leading-[19px]">
                    {t("plan.hint")}
                </p>
                {groups.map(([key, tasks]) => {
                    const carried = key.startsWith("carried:");
                    const index = review.report.topics.findIndex(topic => topic.id === key);
                    const topic = index >= 0 ? review.report.topics[index] : undefined;
                    return (
                        <section key={key} className="mt-5">
                            <GroupHeading
                                number={topic ? index + 1 : null}
                                title={carried ? tv("carriedTasks") : (topic?.title ?? null)}
                                action={
                                    topic && !member ? (
                                        <TextAction
                                            className="ml-1.5"
                                            aria-label={t("plan.changeDecisionLabel", {
                                                topic: topic.title,
                                            })}
                                            onClick={() => onChangeDecision(topic.id)}
                                        >
                                            {t("plan.changeDecision")}
                                        </TextAction>
                                    ) : null
                                }
                            />
                            <ol className="@max-sm:ml-0 ml-[34px] flex flex-col gap-2">
                                {tasks.map(task =>
                                    plan.drafts[task.id] ? (
                                        <TaskEditor
                                            key={`${task.id}:${plan.resetEpoch}`}
                                            task={task}
                                            draft={plan.drafts[task.id]!}
                                            plan={plan}
                                        />
                                    ) : (
                                        <TaskRow key={task.id} task={task} {...shared} />
                                    )
                                )}
                            </ol>
                        </section>
                    );
                })}
                {plan.included.length ? (
                    <section className="mt-5">
                        <GroupHeading number={null} title={t("plan.fromLastWeek")} />
                        <ol className="@max-sm:ml-0 ml-[34px] flex flex-col gap-2">
                            {plan.included.map(item => (
                                <IncludedRow key={item.task.id} item={item} {...shared} />
                            ))}
                        </ol>
                    </section>
                ) : null}
                {current.discarded.length ? (
                    <p className="text-ink-3 @max-sm:ml-0 ml-[34px] mt-4 flex items-center gap-2 text-[13px] leading-[19px]">
                        <CircleX aria-hidden="true" className="size-3.5 shrink-0" />
                        {t("plan.withheld", { count: current.discarded.length })}
                    </p>
                ) : null}
            </section>
        );
    }

    return (
        <Columns
            main={
                <>
                    <PlanNotices plan={plan} degraded={degraded} member={member} />
                    {main}
                </>
            }
            side={
                <>
                    {plan.offered.length ? <OfferedCarryover {...shared} /> : null}
                    <AgentsSide plan={plan} stage="plan" />
                </>
            }
        />
    );
}

/** A topic's group: its number, its title in bold, Change decision. */
function GroupHeading({
    number,
    title,
    action,
}: {
    number: number | null;
    title: string | null;
    action?: ReactNode;
}) {
    return (
        <div className="@max-sm:grid-cols-[18px_minmax(0,1fr)] grid grid-cols-[24px_minmax(0,1fr)] items-baseline gap-2.5 pb-2">
            <span className="text-ink-3 text-right font-mono text-[12px] tabular-nums">
                {number ?? ""}
            </span>
            <h3 className="text-ink-2 text-[13px] leading-[19px]">
                {title ? <b className="text-ink font-semibold">{title}</b> : null}
                {action}
            </h3>
        </div>
    );
}

/** "Research analyst · Comparison", "You · Human action". */
function useAssignment(plan: WeekPlan) {
    const t = useTranslations("vantage.week");
    const who = useTaskWho(plan);
    return (task: Pick<V2Task, "assigneeType" | "assigneeId" | "workType">) => {
        const name = who(task as V2Task);
        if (task.workType)
            return t("work.meta.kind", { who: name, kind: t(`plan.kinds.${task.workType}`) });
        return task.assigneeType === "owner"
            ? name
            : t("work.meta.kind", { who: name, kind: t("plan.noKind") });
    };
}

/** Where a task's evidence comes from: its sources, or a warning that it cites none. */
function TaskSources({
    task,
    sources,
    documents,
    onInspect,
}: Pick<Shared, "sources" | "documents" | "onInspect"> & { task: V2Task }) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    if (task.provenance !== "grounded" || !task.refs.length)
        return <span className="text-warn-ink">{t("plan.noSource")}</span>;
    if (task.originReviewId) return <span>{tv("carriedEvidence")}</span>;
    return (
        <ReviewCitationChips
            refs={task.refs}
            sources={sources}
            documents={documents}
            onInspect={onInspect}
        />
    );
}

/** "May overlap with “…”. Keep one." */
function Overlap({ titles }: { titles: Set<string> | undefined }) {
    const t = useTranslations("vantage.week");
    const tl = useTranslations("vantage.look.source");
    const fmt = useVantageFormat();
    if (!titles?.size) return null;
    return (
        <p className="text-warn-ink mt-1.5 flex gap-2 text-[13px] leading-[19px]">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>
                {t("plan.overlap", {
                    tasks: fmt.list([...titles].map(title => tl("quoted", { text: title }))),
                })}
            </span>
        </p>
    );
}

/** What a task asks for, under its title: its details in full, as written. */
function TaskDetails({ text }: { text: string }) {
    const details = text.trim();
    return details ? (
        <p className="text-ink-2 mt-1 whitespace-pre-wrap break-words text-[13px] leading-[19px]">
            {details}
        </p>
    ) : null;
}

/**
 * One task of the plan: who, what it asks for, when it is done, its sources
 * and priority, then edit and remove.
 */
function TaskRow({ task, plan, member, sources, documents, onInspect }: Shared & { task: V2Task }) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const fmt = useVantageFormat();
    const assignment = useAssignment(plan);
    const who = useTaskWho(plan);
    const [removing, setRemoving] = useState(false);
    const persona = task.assigneeType === "persona";
    return (
        <li
            className={cn(
                "@max-sm:grid-cols-[28px_minmax(0,1fr)_auto] @max-sm:gap-y-2 grid grid-cols-[28px_minmax(0,1fr)_auto_auto] items-start gap-x-3 rounded-[10px] border px-3.5 py-3",
                task.status === "proposed"
                    ? "border-ink-4 border-dashed bg-transparent"
                    : "border-line bg-panel"
            )}
        >
            <Who kind={persona ? "agent" : "you"} label={who(task)} />
            <div className="min-w-0">
                <p className="text-ink text-[14px] font-medium leading-5">{task.title}</p>
                {task.originWeek ? (
                    <p className="text-ink-3 mt-0.5 text-[12px] leading-[17px]">
                        {task.originTopicTitle
                            ? t("plan.carriedTopic", {
                                  topic: task.originTopicTitle,
                                  week: fmt.date(task.originWeek),
                              })
                            : t("plan.carriedWeek", { week: fmt.date(task.originWeek) })}
                    </p>
                ) : null}
                <TaskDetails text={task.description} />
                <p className="text-ink-2 mt-0.5 text-[13px] leading-[19px]">
                    {t("plan.doneWhen", { criterion: task.acceptanceCriterion })}
                </p>
                <Overlap titles={plan.overlaps.get(task.id)} />
                <div className="text-ink-3 mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] leading-[17px]">
                    <span className={cn(persona && !task.workType && "text-warn-ink")}>
                        {assignment(task)}
                    </span>
                    <TaskSources
                        task={task}
                        sources={sources}
                        documents={documents}
                        onInspect={onInspect}
                    />
                </div>
                {task.originReviewId ? (
                    <CarryDetails briefId={task.originReviewId} taskId={task.id} />
                ) : null}
            </div>
            <Priority
                level={task.priority}
                className="@max-sm:col-start-2 @max-sm:row-start-2 @max-sm:justify-self-start"
            />
            {member ? (
                <span className="@max-sm:hidden" />
            ) : (
                <span className="@max-sm:col-start-3 @max-sm:row-start-1 -mr-1.5 -mt-0.5 flex items-center gap-0.5">
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="text-ink-2 @max-sm:size-10 size-7"
                        aria-label={t("plan.edit", { title: task.title })}
                        disabled={plan.locked}
                        onClick={() => plan.openDraft(task)}
                    >
                        <Pencil aria-hidden="true" className="size-3.5" />
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="text-ink-2 @max-sm:size-10 size-7"
                        aria-label={t("plan.remove", { title: task.title })}
                        disabled={plan.locked}
                        onClick={() => setRemoving(true)}
                    >
                        <Trash2 aria-hidden="true" className="size-3.5" />
                    </Button>
                    <ConfirmDialog
                        open={removing}
                        onOpenChange={setRemoving}
                        title={t("plan.removeTitle")}
                        description={t("plan.removeBody", { title: task.title })}
                        confirmLabel={tv("deleteTask")}
                        onConfirm={() => void plan.remove(task)}
                    />
                </span>
            )}
        </li>
    );
}

/** A task being edited in place: its words, who does it, the kind of work and its priority. */
function TaskEditor({ task, draft, plan }: { task: V2Task; draft: TaskDraft; plan: WeekPlan }) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const tc = useTranslations("common");
    const who = useTaskWho(plan);
    const id = useId();
    const update = (patch: Partial<TaskDraft>) => plan.updateDraft(task.id, patch);
    const agent = draft.assignee !== "owner";
    const valid =
        draft.changed &&
        draft.title.trim() !== "" &&
        draft.description.trim() !== "" &&
        draft.acceptanceCriterion.trim() !== "" &&
        !(agent && (!draft.workType || draft.workType === "human_action"));
    const label = "text-ink-2 text-[13px] font-medium";
    return (
        <li
            aria-label={t("plan.editing")}
            className="border-brand bg-panel @max-sm:grid-cols-1 grid grid-cols-[28px_minmax(0,1fr)] items-start gap-x-3 rounded-[10px] border px-3.5 py-3"
        >
            <Who
                kind={task.assigneeType === "persona" ? "agent" : "you"}
                label={who(task)}
                className="@max-sm:hidden"
            />
            <div className="min-w-0">
                <p className="text-ink text-[14px] font-medium leading-5">{t("plan.editing")}</p>
                <fieldset
                    disabled={plan.locked}
                    className="@max-sm:grid-cols-1 mt-2.5 grid min-w-0 grid-cols-2 gap-x-4 gap-y-3"
                >
                    <div className="@max-sm:col-span-1 col-span-2 min-w-0 space-y-1.5">
                        <Label htmlFor={`${id}-title`} className={label}>
                            {t("plan.field.task")}
                        </Label>
                        <Input
                            id={`${id}-title`}
                            className="@max-sm:h-10"
                            value={draft.title}
                            maxLength={200}
                            onChange={event => update({ title: event.target.value })}
                        />
                    </div>
                    <div className="@max-sm:col-span-1 col-span-2 min-w-0 space-y-1.5">
                        <Label htmlFor={`${id}-details`} className={label}>
                            {t("plan.field.details")}
                        </Label>
                        <Textarea
                            id={`${id}-details`}
                            rows={2}
                            value={draft.description}
                            maxLength={3000}
                            className="min-h-[60px] text-[14px] leading-[21px]"
                            onChange={event => update({ description: event.target.value })}
                        />
                    </div>
                    <div className="@max-sm:col-span-1 col-span-2 min-w-0 space-y-1.5">
                        <Label htmlFor={`${id}-done`} className={label}>
                            {t("plan.field.doneWhen")}
                        </Label>
                        <Textarea
                            id={`${id}-done`}
                            rows={2}
                            value={draft.acceptanceCriterion}
                            maxLength={1000}
                            className="min-h-[60px] text-[14px] leading-[21px]"
                            onChange={event =>
                                update({
                                    acceptanceCriterion: event.target.value,
                                    // An agent's kind of work answers this criterion: choose it again.
                                    ...(agent ? { workType: undefined } : {}),
                                })
                            }
                        />
                    </div>
                    <div className="min-w-0 space-y-1.5">
                        <Label htmlFor={`${id}-who`} className={label}>
                            {t("plan.field.who")}
                        </Label>
                        <Select
                            value={draft.assignee}
                            onValueChange={value =>
                                update({
                                    assignee: value,
                                    ...(value !== "owner" ? { workType: undefined } : {}),
                                })
                            }
                        >
                            <SelectTrigger
                                id={`${id}-who`}
                                className="@max-sm:data-[size=default]:h-10 bg-panel w-full"
                            >
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="owner">{t("plan.you")}</SelectItem>
                                {plan.chosenPersonas.map(persona => (
                                    <SelectItem key={persona.id} value={persona.id}>
                                        {persona.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="min-w-0 space-y-1.5">
                        <Label htmlFor={`${id}-kind`} className={label}>
                            {t("plan.field.kind")}
                        </Label>
                        <Select
                            value={draft.workType ?? ""}
                            onValueChange={value =>
                                update({
                                    workType: value as TaskDraft["workType"],
                                    ...(value === "human_action" ? { assignee: "owner" } : {}),
                                })
                            }
                        >
                            <SelectTrigger
                                id={`${id}-kind`}
                                className="@max-sm:data-[size=default]:h-10 bg-panel w-full"
                            >
                                <SelectValue placeholder={tv("chooseWorkType")} />
                            </SelectTrigger>
                            <SelectContent>
                                {WORK_TYPES.map(value => (
                                    <SelectItem key={value} value={value}>
                                        {tv(`workTypes.${value}`)}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="@max-sm:col-span-1 col-span-2 min-w-0 space-y-1.5">
                        <p id={`${id}-priority`} className={label}>
                            {t("plan.field.priority")}
                        </p>
                        <ToggleGroup
                            type="single"
                            value={draft.priority}
                            onValueChange={value => {
                                if (value) update({ priority: value as TaskDraft["priority"] });
                            }}
                            aria-labelledby={`${id}-priority`}
                            className="border-line bg-panel dark:bg-line/30 @max-sm:flex @max-sm:w-full inline-flex justify-start gap-0.5 rounded-lg border p-0.5"
                        >
                            {PRIORITIES.map(value => (
                                <ToggleGroupItem
                                    key={value}
                                    value={value}
                                    className="text-ink-2 data-[state=on]:bg-brand-soft data-[state=on]:text-brand-ink @max-sm:h-10 @max-sm:flex-1 h-7 px-3 text-[13px] font-normal data-[state=on]:font-medium"
                                >
                                    {tv(`priorities.${value}`)}
                                </ToggleGroupItem>
                            ))}
                        </ToggleGroup>
                    </div>
                    {agent && !draft.workType ? (
                        <p className="text-ink-2 @max-sm:col-span-1 col-span-2 text-[13px] leading-[19px]">
                            {tv("confirmReadOnlyWork")}
                        </p>
                    ) : null}
                </fieldset>
                <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="@max-sm:h-10"
                        disabled={!valid || plan.locked}
                        onClick={() => void plan.save(task)}
                    >
                        {tv("saveTask")}
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="@max-sm:h-10"
                        disabled={plan.busy}
                        onClick={() => plan.closeDraft(task.id)}
                    >
                        {tc("actions.cancel")}
                    </Button>
                </div>
            </div>
        </li>
    );
}

/** Last week's task once included: it moves into this plan when the plan is approved. */
function IncludedRow({ item, plan, member }: Shared & { item: V2Carryover }) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const fmt = useVantageFormat();
    const assignment = useAssignment(plan);
    const who = useTaskWho(plan);
    const { task } = item;
    return (
        <li className="border-ink-4 @max-sm:grid-cols-[28px_minmax(0,1fr)] @max-sm:gap-y-2 grid grid-cols-[28px_minmax(0,1fr)_auto] items-start gap-x-3 rounded-[10px] border border-dashed px-3.5 py-3">
            <Who kind={task.assigneeType === "persona" ? "agent" : "you"} label={who(task)} />
            <div className="min-w-0">
                <p className="text-ink text-[14px] font-medium leading-5">{task.title}</p>
                <p className="text-ink-2 mt-0.5 text-[13px] leading-[19px]">
                    {t("plan.carryFrom", { week: fmt.date(item.sourceWeek), status: task.status })}
                </p>
                <TaskDetails text={task.description} />
                <Overlap titles={plan.overlaps.get(task.id)} />
                <p className="text-ink-3 mt-1.5 text-[12px] leading-[17px]">{assignment(task)}</p>
                <CarryDetails briefId={item.sourceReviewId} taskId={task.id} />
            </div>
            {member ? (
                <span />
            ) : (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="@max-sm:col-start-2 @max-sm:h-10 @max-sm:justify-self-start"
                    disabled={plan.locked || plan.approved || plan.dirty}
                    onClick={() => void plan.include(item, false)}
                >
                    {tv("carryoverRemove")}
                </Button>
            )}
        </li>
    );
}

/** "From last week" on the side: tasks that did not finish, read-only until included. */
function OfferedCarryover({ plan, member }: Shared) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const fmt = useVantageFormat();
    const id = useId();
    return (
        <section aria-labelledby={id}>
            <SideHeading id={id} aside={t("plan.unfinished", { count: plan.offered.length })}>
                {t("plan.fromLastWeek")}
            </SideHeading>
            <p className="text-ink-2 mb-2.5 text-[13px] leading-[19px]">{t("plan.carryHint")}</p>
            <ul className="space-y-2.5">
                {plan.offered.map(item => (
                    <Card key={item.task.id} as="li" proposed>
                        <p className="text-ink flex items-start gap-2 text-[14px] font-medium leading-5">
                            {item.task.assigneeType === "persona" ? (
                                <Bot
                                    aria-hidden="true"
                                    className="text-brand-ink mt-[3px] size-3.5 shrink-0"
                                />
                            ) : (
                                <UserRound
                                    aria-hidden="true"
                                    className="text-ink-3 mt-[3px] size-3.5 shrink-0"
                                />
                            )}
                            <span className="min-w-0">{item.task.title}</span>
                        </p>
                        <p className="text-ink-3 mt-0.5 text-[12px] leading-[17px]">
                            {t("plan.carryWeek", {
                                week: fmt.date(item.sourceWeek),
                                status: item.task.status,
                            })}
                        </p>
                        {item.task.description ? (
                            <p className="text-ink-2 mt-1.5 line-clamp-3 text-[13px] leading-[19px]">
                                {item.task.description}
                            </p>
                        ) : null}
                        <Overlap titles={plan.overlaps.get(item.task.id)} />
                        {member ? null : (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="@max-sm:h-10 mt-3"
                                disabled={!plan.plan || plan.locked || plan.approved || plan.dirty}
                                onClick={() => void plan.include(item, true)}
                            >
                                {tv("carryoverInclude")}
                            </Button>
                        )}
                        <CarryDetails briefId={item.sourceReviewId} taskId={item.task.id} />
                    </Card>
                ))}
            </ul>
        </section>
    );
}
