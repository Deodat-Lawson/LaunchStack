"use client";

import { useMemo } from "react";

import { useResource } from "~/lib/tools/useResource";

import { weeklyReviewApi, type WeeklyReviewListDto } from "../api";

/** A week's weekly brief: its Monday, and when the accepted version was written. */
export interface BriefRun {
    week: string;
    id: string;
    createdAt: string;
}

/**
 * The weeks that have a weekly brief, oldest first, each once: the newest
 * accepted run of every week. A brief still being written, or one that
 * failed, is not a brief yet. Nothing when weekly briefs are off.
 */
export function acceptedBriefRuns(list: WeeklyReviewListDto | null | undefined): BriefRun[] {
    if (!list?.enabled) return [];
    const byWeek = new Map<string, BriefRun>();
    for (const run of list.runs) {
        if (run.status !== "accepted") continue;
        const week = run.week_start.slice(0, 10);
        const seen = byWeek.get(week);
        if (!seen || run.created_at > seen.createdAt) {
            byWeek.set(week, { week, id: run.id, createdAt: run.created_at });
        }
    }
    return [...byWeek.values()].sort((a, b) => (a.week < b.week ? -1 : a.week > b.week ? 1 : 0));
}

export function acceptedBriefWeeks(list: WeeklyReviewListDto | null | undefined): string[] {
    return acceptedBriefRuns(list).map(run => run.week);
}

/**
 * The weekly briefs, read once for the capture screens' marks (a dashed line
 * per brief on the Commitments timeline and on every metric). Read only; when
 * the list cannot be read the marks are simply not drawn.
 */
export function useBriefRuns(): BriefRun[] {
    const runs = useResource("vantage:review-runs", () => weeklyReviewApi.list());
    return useMemo(() => acceptedBriefRuns(runs.data), [runs.data]);
}

export function useBriefWeeks(): string[] {
    const runs = useBriefRuns();
    return useMemo(() => runs.map(run => run.week), [runs]);
}
