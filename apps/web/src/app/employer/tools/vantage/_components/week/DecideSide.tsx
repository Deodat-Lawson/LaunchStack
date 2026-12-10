"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

import { Card, CardText, CardTitle, Mono, Notice, SideHeading, linkClass } from "../look/parts";
import type { WeekPlan } from "./useWeekPlan";

/**
 * Beside the decisions: where the plan stands (none yet, waiting for
 * approval, approved) with the way to it, and last week's unfinished work
 * that can join it.
 */
export function DecideSide({
    plan,
    member,
    onCreate,
    onSeePlan,
}: {
    plan: WeekPlan;
    member: boolean;
    /** Create the plan, on the Plan stage. */
    onCreate: () => void;
    onSeePlan: () => void;
}) {
    const t = useTranslations("vantage.week");
    const tv = useTranslations("vantage.v2");
    const te = useTranslations("vantage.weeklyReview.errors");
    const planId = useId();
    const carryId = useId();
    const see = (label: string) => (
        <button
            type="button"
            className={cn(linkClass, "@max-sm:min-h-10 mt-2")}
            onClick={onSeePlan}
        >
            {label}
            <ArrowRight aria-hidden="true" />
        </button>
    );
    return (
        <>
            <section aria-labelledby={planId}>
                <SideHeading id={planId}>{t("plan.title")}</SideHeading>
                {plan.loading ? (
                    <Skeleton className="h-28 w-full rounded-xl" />
                ) : !plan.plan && plan.error === "regenerate" ? (
                    <Notice tone="bad" compact>
                        {te("sourceSnapshotRegenerate")}
                    </Notice>
                ) : !plan.plan && plan.error === "unavailable" ? (
                    <Notice
                        tone="bad"
                        compact
                        action={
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
                        }
                    >
                        {tv("unavailable")}
                    </Notice>
                ) : !plan.plan ? (
                    <Card proposed>
                        <CardTitle>{t("plan.none")}</CardTitle>
                        <CardText>{t("plan.noneBody")}</CardText>
                        {member ? null : (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="@max-sm:h-10 mt-3"
                                disabled={plan.locked}
                                onClick={onCreate}
                            >
                                {t("plan.create")}
                            </Button>
                        )}
                    </Card>
                ) : (
                    <Card proposed={!plan.approved}>
                        <CardTitle>
                            {plan.approved
                                ? t("plan.approved")
                                : t("steps.tasks", { count: plan.plan.tasks.length })}
                        </CardTitle>
                        <CardText>
                            {plan.approved ? (
                                <Mono>{t("plan.version", { version: plan.plan.version })}</Mono>
                            ) : (
                                t("plan.needsApproval")
                            )}
                        </CardText>
                        {see(t("plan.see"))}
                    </Card>
                )}
            </section>
            {plan.offered.length ? (
                <section aria-labelledby={carryId}>
                    <SideHeading id={carryId}>{t("plan.fromLastWeek")}</SideHeading>
                    <Card>
                        <CardText className="mt-0">
                            {t("plan.teaser", { count: plan.offered.length })}
                        </CardText>
                        {see(t("plan.seeIt"))}
                    </Card>
                </section>
            ) : null}
        </>
    );
}
