"use client";

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Bot, ChevronDown, CircleDashed, Lock, RefreshCw } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import type { V2Task } from "../../v2-api";
import { AgentCard } from "../look/AgentCard";
import { Mono, Notice, SideHeading } from "../look/parts";
import type { WeekPlan } from "./useWeekPlan";

/** The stages of the week, in order. */
export type StageKey = "brief" | "decide" | "plan" | "work";

/** Who does a task, in words: "You", the agent's name, or "Agent" when its name is unknown. */
export function useTaskWho(plan: WeekPlan) {
    const t = useTranslations("vantage.week");
    return (task: V2Task) =>
        task.assigneeType === "owner"
            ? t("plan.you")
            : (plan.personaName(task.assigneeId) ?? t("plan.agent"));
}

/** "Plan · Needs your approval · Version 3" with the stage's buttons on the right. */
export function PlanHeading({
    id,
    approved,
    detail,
    actions,
}: {
    id: string;
    approved: boolean;
    detail: ReactNode;
    actions?: ReactNode;
}) {
    const t = useTranslations("vantage.week");
    return (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                <h2 id={id} className="text-ink text-[16px] font-semibold leading-[22px]">
                    {t("plan.title")}
                </h2>
                <Badge variant={approved ? "success" : "warn"} className="text-[12px]">
                    {t(approved ? "plan.approved" : "plan.needsApproval")}
                </Badge>
                <span className="text-ink-3 text-[13px] leading-[18px]">{detail}</span>
            </div>
            {actions ? <div className="flex items-center gap-1.5">{actions}</div> : null}
        </div>
    );
}

/**
 * What went wrong with the plan, above it: a change that conflicted (the
 * newer plan is shown), one that may or may not have been saved, a refresh
 * that failed, carried-over work that can no longer be read, and research
 * that was unavailable for the brief.
 */
export function PlanNotices({
    plan,
    degraded = false,
    member,
}: {
    plan: WeekPlan;
    degraded?: boolean;
    member: boolean;
}) {
    const tv = useTranslations("vantage.v2");
    const t = useTranslations("vantage.week");
    const te = useTranslations("vantage.weeklyReview.errors");
    const refresh = (
        <Button
            type="button"
            variant="outline"
            size="sm"
            className="@max-sm:h-10"
            disabled={plan.busy}
            onClick={() => void plan.refreshPlan()}
        >
            {tv("refresh")}
        </Button>
    );
    const notices: ReactNode[] = [];
    if (plan.error === "stale")
        notices.push(
            <Notice key="stale" tone="info" icon={<RefreshCw aria-hidden="true" />}>
                {tv("stale")}
            </Notice>
        );
    if (plan.error === "temporarilyUnavailable" || plan.error === "refreshFailed")
        notices.push(
            <Notice key="refresh" tone="warn" action={refresh}>
                {tv(plan.error)}
            </Notice>
        );
    if (plan.error === "unavailable")
        notices.push(
            <Notice key="unavailable" tone="bad" action={plan.plan ? undefined : refresh}>
                {tv("unavailable")}
            </Notice>
        );
    if (plan.error === "regenerate")
        notices.push(
            <Notice key="regenerate" tone="bad">
                {te("sourceSnapshotRegenerate")}
            </Notice>
        );
    if (plan.hasUnavailableCarryover && plan.plan)
        notices.push(
            <Notice
                key="carryover"
                tone="bad"
                icon={<Lock aria-hidden="true" />}
                action={
                    member ? undefined : (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="@max-sm:h-10"
                            disabled={plan.locked || plan.dirty}
                            onClick={() => void plan.clearUnavailable()}
                        >
                            {tv("carryoverClearUnavailable")}
                        </Button>
                    )
                }
            >
                {tv("carryoverUnavailable")}
            </Notice>
        );
    if (degraded)
        notices.push(
            <Notice key="degraded" tone="info" icon={<CircleDashed aria-hidden="true" />}>
                {t("plan.degraded")}
            </Notice>
        );
    return notices.length ? <div className="mb-5 space-y-2">{notices}</div> : null;
}

/** The priority as C's pill: high on the accent, medium quiet, low outlined. */
export function Priority({ level, className }: { level: V2Task["priority"]; className?: string }) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    return (
        <span
            className={cn(
                "inline-flex h-[22px] items-center whitespace-nowrap rounded-md px-2 text-[12px] font-medium",
                level === "high" && "bg-brand-soft text-brand-ink",
                level === "medium" && "bg-line-2 text-ink-2 dark:bg-line",
                level === "low" && "border-line text-ink-3 border bg-transparent",
                className
            )}
        >
            <span className="sr-only">
                {t("plan.priorityIs", { level: tv(`priorities.${level}`) })}
            </span>
            <span aria-hidden="true">{tv(`priorities.${level}`)}</span>
        </span>
    );
}

/** "Carryover details": the brief and task a carried-over task came from, for support. */
export function CarryDetails({ briefId, taskId }: { briefId: string; taskId: string }) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const [open, setOpen] = useState(false);
    const id = useId();
    return (
        <div className="mt-1.5">
            <Button
                type="button"
                variant="ghost"
                aria-expanded={open}
                aria-controls={id}
                onClick={() => setOpen(previous => !previous)}
                className="text-ink-3 hover:text-ink @max-sm:min-h-10 -ml-1 h-auto min-h-6 gap-1 rounded px-1 py-0 text-[12px] font-normal hover:bg-transparent has-[>svg]:px-1 dark:hover:bg-transparent"
            >
                <ChevronDown
                    aria-hidden="true"
                    className={cn(
                        "size-3.5 transition-transform motion-reduce:transition-none",
                        open && "rotate-180"
                    )}
                />
                {tv("carryoverDetails")}
            </Button>
            {open ? (
                <p id={id} className="text-ink-3 break-all text-[12px] leading-[17px]">
                    {t.rich("plan.carryIds", {
                        brief: briefId,
                        task: taskId,
                        mono: chunks => <Mono>{chunks}</Mono>,
                    })}
                </p>
            ) : null}
        </div>
    );
}

/**
 * The agents chosen in Context, on the side: on the plan, what each will
 * start on approval; at work, what each is doing, with Wake the agent.
 */
export function AgentsSide({ plan, stage }: { plan: WeekPlan; stage: "plan" | "work" }) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const id = useId();
    if (!plan.settings) return null;
    const personas = plan.chosenPersonas;
    const waiting = (personaId: string) =>
        plan.plan?.tasks.filter(
            task =>
                task.assigneeType === "persona" &&
                task.assigneeId === personaId &&
                task.status === "proposed"
        ).length ?? 0;
    return (
        <section aria-labelledby={id}>
            <SideHeading id={id}>{t("plan.agents")}</SideHeading>
            {personas.length === 0 ? (
                <Notice tone="info" compact icon={<Bot aria-hidden="true" />}>
                    {tv("noAgents")}
                </Notice>
            ) : (
                <div className="space-y-3">
                    {personas.map(persona => (
                        <AgentCard
                            key={persona.id}
                            personaId={persona.id}
                            name={persona.name}
                            description={persona.role}
                            canEdit={plan.canEdit}
                            rows={stage === "plan" ? ["now"] : ["now", "lastActive", "queue"]}
                            extra={
                                stage === "plan" && !plan.approved
                                    ? [
                                          {
                                              label: t("plan.onApproval"),
                                              value: t("plan.onApprovalTasks", {
                                                  count: waiting(persona.id),
                                              }),
                                          },
                                      ]
                                    : []
                            }
                            wake={stage === "work"}
                        />
                    ))}
                </div>
            )}
        </section>
    );
}
