/**
 * One loader per kind of history.
 *
 * A loader's whole job is to turn its own vertical's rows into `HistoryEntry`
 * — the sidebar knows nothing about `trend_search_jobs` or `distribution_runs`
 * and must not have to. Adding a vertical to the feed is adding a loader here
 * and a kind to `~/lib/workspace-history`; no UI change.
 *
 * Two rules every loader follows:
 *
 * 1. **Scope by company.** These rows are workspace work, visible to the
 *    workspace — unlike chat sessions, which are personal and live in
 *    `~/server/sessions`. The `where` clause is not optional.
 * 2. **Ask for a bounded window.** Each loader takes its own `limit` and the
 *    merge trims afterwards; a workspace with 50k email campaigns must not
 *    pull 50k rows to render twenty.
 *
 * `href` is left undefined for verticals that have no surface to open yet
 * (trend search, prospector, weekly review are API-only today). Those rows
 * still appear — a run that happened is history whether or not there is a
 * page for it — they just do not pretend to be links.
 */

import { listVisibleLegacyAgendas } from "~/server/vantage/legacy-agenda-list";
import type { VantageCtx } from "~/app/api/vantage/_http";

import { and, desc, eq, inArray, lt } from "drizzle-orm";

import type { Locale } from "~/i18n/locales";
import { translatorFor } from "~/i18n/translate";
import type { HistoryEntry, HistoryStatus } from "~/lib/workspace-history";
import { db } from "~/server/db";
import {
    clientProspectorJobs,
    distributionPrograms,
    distributionRuns,
    emailCampaigns,
    founderWeeklyReviewRuns,
    proposalApplications,
    proposalRuns,
    repoExplainerJobs,
    repoWorkspaces,
    trendSearchJobs,
    vantageAgendas,
} from "~/server/db/schema";

export interface HistoryLoaderContext {
    can?: VantageCtx["can"];
    companyId: bigint;
    /** Auth subject id for personal history and creator-restricted loaders. */
    userId: string;
    /** Per-loader row cap, before the merge trims to the request's limit. */
    limit: number;
    /** The reader's language for the titles and subtitles a loader makes up; English when absent. */
    locale?: Locale;
}

/** The words a loader makes up when a row has none of its own. */
function historyWords(locale: Locale | undefined) {
    return translatorFor(locale ?? "en", "workspace.server.history");
}

export interface HistoryLoader {
    kind: HistoryEntry["kind"];
    /**
     * The rows belong to a beta app (Vantage), so they are left out while
     * the workspace's beta switch is off, like the app (`~/server/beta-apps`).
     */
    beta?: boolean;
    load(ctx: HistoryLoaderContext): Promise<HistoryEntry[]>;
    /**
     * Remove one row, scoped to the workspace. Returns false when nothing
     * matched, which is how a caller tells "already gone" from "not yours" —
     * both answer 404, and neither leaks whether the id exists elsewhere.
     *
     * Optional: a kind that has no safe delete simply omits it and the rail
     * offers no delete for its rows, the same way a kind with no `href`
     * offers no open.
     */
    remove?(ctx: HistoryRemoveContext, refId: string): Promise<boolean>;
}

export interface HistoryRemoveContext {
    companyId: bigint;
    userId: string;
}

/**
 * Every vertical spells its pipeline differently — `completed`, `published`,
 * `sent`, `scoring`, `enriching`. The sidebar only distinguishes the four
 * states a reader acts on, so each loader hands its own vocabulary to this.
 */
export function normalizeStatus(
    status: string,
    spec: { done: readonly string[]; failed?: readonly string[]; queued?: readonly string[] }
): HistoryStatus {
    if (spec.done.includes(status)) return "done";
    if ((spec.failed ?? ["failed"]).includes(status)) return "failed";
    if ((spec.queued ?? ["queued"]).includes(status)) return "queued";
    return "running";
}

/** Newest meaningful moment: when it finished, else when it last moved. */
function activityAt(...candidates: (Date | string | null | undefined)[]): string {
    for (const candidate of candidates) {
        if (candidate)
            return candidate instanceof Date
                ? candidate.toISOString()
                : new Date(candidate).toISOString();
    }
    return new Date(0).toISOString();
}

/** Collapse a free-text prompt onto one line so it fits a sidebar subtitle. */
function oneLine(value: string | null | undefined, max = 120): string | undefined {
    const flat = value?.replace(/\s+/g, " ").trim();
    if (!flat) return undefined;
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const trendSearchLoader: HistoryLoader = {
    kind: "trend-search",
    async load({ companyId, limit, locale }) {
        const t = historyWords(locale);
        const rows = await db
            .select({
                id: trendSearchJobs.id,
                status: trendSearchJobs.status,
                query: trendSearchJobs.query,
                createdAt: trendSearchJobs.createdAt,
                completedAt: trendSearchJobs.completedAt,
                updatedAt: trendSearchJobs.updatedAt,
            })
            .from(trendSearchJobs)
            .where(eq(trendSearchJobs.companyId, companyId))
            .orderBy(desc(trendSearchJobs.createdAt))
            .limit(limit);

        return rows.map(row => ({
            id: `trend-search:${row.id}`,
            kind: "trend-search" as const,
            refId: row.id,
            title: oneLine(row.query) ?? t("trendSearch"),
            subtitle: t("trendSearch"),
            status: normalizeStatus(row.status, { done: ["completed"] }),
            at: activityAt(row.completedAt, row.updatedAt, row.createdAt),
        }));
    },
    async remove({ companyId }, refId) {
        const deleted = await db
            .delete(trendSearchJobs)
            .where(and(eq(trendSearchJobs.id, refId), eq(trendSearchJobs.companyId, companyId)))
            .returning({ id: trendSearchJobs.id });
        return deleted.length > 0;
    },
};

const prospectorLoader: HistoryLoader = {
    kind: "prospector",
    async load({ companyId, limit, locale }) {
        const t = historyWords(locale);
        const rows = await db
            .select({
                id: clientProspectorJobs.id,
                status: clientProspectorJobs.status,
                query: clientProspectorJobs.query,
                createdAt: clientProspectorJobs.createdAt,
                completedAt: clientProspectorJobs.completedAt,
                updatedAt: clientProspectorJobs.updatedAt,
            })
            .from(clientProspectorJobs)
            .where(eq(clientProspectorJobs.companyId, companyId))
            .orderBy(desc(clientProspectorJobs.createdAt))
            .limit(limit);

        return rows.map(row => ({
            id: `prospector:${row.id}`,
            kind: "prospector" as const,
            refId: row.id,
            title: oneLine(row.query) ?? t("prospectSearch"),
            subtitle: t("clientProspector"),
            status: normalizeStatus(row.status, { done: ["completed"] }),
            at: activityAt(row.completedAt, row.updatedAt, row.createdAt),
        }));
    },
    async remove({ companyId }, refId) {
        const deleted = await db
            .delete(clientProspectorJobs)
            .where(
                and(
                    eq(clientProspectorJobs.id, refId),
                    eq(clientProspectorJobs.companyId, companyId)
                )
            )
            .returning({ id: clientProspectorJobs.id });
        return deleted.length > 0;
    },
};

const repoExplainerLoader: HistoryLoader = {
    kind: "repo-explainer",
    async load({ companyId, limit, locale }) {
        const t = historyWords(locale);
        const rows = await db
            .select({
                id: repoExplainerJobs.id,
                status: repoExplainerJobs.status,
                diagramType: repoExplainerJobs.diagramType,
                instructions: repoExplainerJobs.instructions,
                owner: repoWorkspaces.owner,
                repo: repoWorkspaces.repo,
                createdAt: repoExplainerJobs.createdAt,
                completedAt: repoExplainerJobs.completedAt,
                updatedAt: repoExplainerJobs.updatedAt,
            })
            .from(repoExplainerJobs)
            .leftJoin(repoWorkspaces, eq(repoExplainerJobs.workspaceId, repoWorkspaces.id))
            .where(eq(repoExplainerJobs.companyId, companyId))
            .orderBy(desc(repoExplainerJobs.createdAt))
            .limit(limit);

        return rows.map(row => {
            const repo = row.owner && row.repo ? `${row.owner}/${row.repo}` : t("repository");
            return {
                id: `repo-explainer:${row.id}`,
                kind: "repo-explainer" as const,
                refId: row.id,
                title: `${repo} — ${row.diagramType}`,
                subtitle: oneLine(row.instructions) ?? t("repoExplainer"),
                status: normalizeStatus(row.status, { done: ["completed"] }),
                at: activityAt(row.completedAt, row.updatedAt, row.createdAt),
                href: "/employer/tools/repo-explainer",
            };
        });
    },
    async remove({ companyId }, refId) {
        const deleted = await db
            .delete(repoExplainerJobs)
            .where(and(eq(repoExplainerJobs.id, refId), eq(repoExplainerJobs.companyId, companyId)))
            .returning({ id: repoExplainerJobs.id });
        return deleted.length > 0;
    },
};

const distributionLoader: HistoryLoader = {
    kind: "distribution",
    // Prospects' older runs; the link lands in Growth › Prospects, which
    // every workspace has.
    async load({ companyId, limit, locale }) {
        const t = historyWords(locale);
        const rows = await db
            .select({
                id: distributionRuns.id,
                status: distributionRuns.status,
                programName: distributionPrograms.name,
                createdAt: distributionRuns.createdAt,
                completedAt: distributionRuns.completedAt,
                updatedAt: distributionRuns.updatedAt,
            })
            .from(distributionRuns)
            .leftJoin(distributionPrograms, eq(distributionRuns.programId, distributionPrograms.id))
            .where(eq(distributionRuns.companyId, companyId))
            .orderBy(desc(distributionRuns.createdAt))
            .limit(limit);

        return rows.map(row => ({
            id: `distribution:${row.id}`,
            kind: "distribution" as const,
            refId: row.id,
            title: row.programName ?? t("distributionRun"),
            subtitle: t("partnerDiscovery"),
            status: normalizeStatus(row.status, { done: ["completed"] }),
            at: activityAt(row.completedAt, row.updatedAt, row.createdAt),
            href: "/employer/tools/distribution",
        }));
    },
    async remove({ companyId }, refId) {
        const deleted = await db
            .delete(distributionRuns)
            .where(and(eq(distributionRuns.id, refId), eq(distributionRuns.companyId, companyId)))
            .returning({ id: distributionRuns.id });
        return deleted.length > 0;
    },
};

const emailLoader: HistoryLoader = {
    kind: "email",
    async load({ companyId, limit, locale }) {
        const t = historyWords(locale);
        const rows = await db
            .select({
                id: emailCampaigns.id,
                name: emailCampaigns.name,
                goal: emailCampaigns.goal,
                status: emailCampaigns.status,
                createdAt: emailCampaigns.createdAt,
                updatedAt: emailCampaigns.updatedAt,
            })
            .from(emailCampaigns)
            .where(eq(emailCampaigns.companyId, companyId))
            .orderBy(desc(emailCampaigns.createdAt))
            .limit(limit);

        return rows.map(row => ({
            id: `email:${row.id}`,
            kind: "email" as const,
            refId: String(row.id),
            title: row.name,
            subtitle: oneLine(row.goal) ?? t("emailCampaign"),
            status: normalizeStatus(row.status, {
                done: ["sent"],
                // A campaign waiting on a human is not "running" — nothing is
                // happening to it until someone approves.
                queued: ["draft", "needs_revision", "pending_approval", "approved"],
            }),
            at: activityAt(row.updatedAt, row.createdAt),
            href: "/employer/tools/email-pipeline",
        }));
    },
    async remove({ companyId }, refId) {
        // The only kind keyed by a serial, so its refId is a stringified
        // number and has to be turned back before it can match.
        const id = Number(refId);
        if (!Number.isInteger(id)) return false;
        const deleted = await db
            .delete(emailCampaigns)
            .where(and(eq(emailCampaigns.id, id), eq(emailCampaigns.companyId, companyId)))
            .returning({ id: emailCampaigns.id });
        return deleted.length > 0;
    },
};

const weeklyReviewLoader: HistoryLoader = {
    kind: "weekly-review",
    async load({ companyId, limit, locale }) {
        const t = historyWords(locale);
        const rows = await db
            .select({
                id: founderWeeklyReviewRuns.id,
                status: founderWeeklyReviewRuns.status,
                periodStart: founderWeeklyReviewRuns.reportingPeriodStart,
                periodEnd: founderWeeklyReviewRuns.reportingPeriodEnd,
                createdAt: founderWeeklyReviewRuns.createdAt,
                generatedAt: founderWeeklyReviewRuns.generatedAt,
                publishedAt: founderWeeklyReviewRuns.publishedAt,
                updatedAt: founderWeeklyReviewRuns.updatedAt,
            })
            .from(founderWeeklyReviewRuns)
            .where(eq(founderWeeklyReviewRuns.companyId, companyId))
            .orderBy(desc(founderWeeklyReviewRuns.createdAt))
            .limit(limit);

        return rows.map(row => ({
            id: `weekly-review:${row.id}`,
            kind: "weekly-review" as const,
            refId: row.id,
            title: t("weekOf", { date: row.periodStart }),
            subtitle: `${row.periodStart} → ${row.periodEnd}`,
            // A generated-but-unpublished review is finished work someone can
            // read, so `draft` counts as done here.
            status: normalizeStatus(row.status, { done: ["published", "draft"] }),
            at: activityAt(row.publishedAt, row.generatedAt, row.updatedAt, row.createdAt),
        }));
    },
    async remove({ companyId }, refId) {
        const deleted = await db
            .delete(founderWeeklyReviewRuns)
            .where(
                and(
                    eq(founderWeeklyReviewRuns.id, refId),
                    eq(founderWeeklyReviewRuns.companyId, companyId)
                )
            )
            .returning({ id: founderWeeklyReviewRuns.id });
        return deleted.length > 0;
    },
};

const vantageLoader: HistoryLoader = {
    kind: "vantage",
    beta: true,
    async load({ companyId, userId, can, limit, locale }) {
        if (!can?.("documents.read")) return [];
        const t = historyWords(locale);
        const visible = await listVisibleLegacyAgendas(
            { companyId, userId, can },
            limit,
            (beforeWeek, pageSize) =>
                db
                    .select({
                        id: vantageAgendas.id,
                        status: vantageAgendas.status,
                        weekStart: vantageAgendas.weekStart,
                        summary: vantageAgendas.summary,
                        createdAt: vantageAgendas.createdAt,
                        generatedAt: vantageAgendas.generatedAt,
                        heldAt: vantageAgendas.heldAt,
                        updatedAt: vantageAgendas.updatedAt,
                    })
                    .from(vantageAgendas)
                    .where(
                        and(
                            eq(vantageAgendas.companyId, companyId),
                            eq(vantageAgendas.createdByUserId, userId),
                            beforeWeek === undefined
                                ? undefined
                                : lt(vantageAgendas.weekStart, beforeWeek)
                        )
                    )
                    .orderBy(desc(vantageAgendas.weekStart))
                    .limit(pageSize)
        );
        return visible.map(row => ({
            id: `vantage:${row.id}`,
            kind: "vantage" as const,
            refId: row.id,
            title: t("agendaWeekOf", { date: row.weekStart }),
            subtitle: oneLine(row.summary) ?? t("vantage"),
            // Historical agendas are retained work rather than runs in flight.
            status: normalizeStatus(row.status, {
                done: ["draft", "ready", "held", "closed"],
            }),
            at: activityAt(row.heldAt, row.generatedAt, row.updatedAt, row.createdAt),
            // No supported historical UI opener; direct API reads reauthorize.
        }));
    },
};

/** Each run kind's name, as its key in `workspace.server.history`. */
const PROPOSAL_RUN_TITLE = {
    funders: "funderSearch",
    extract: "requirements",
    draft: "drafts",
    rewrite: "rewrite",
    review: "review",
} as const;

const proposalsLoader: HistoryLoader = {
    kind: "proposals",
    async load({ companyId, limit, locale }) {
        const t = historyWords(locale);
        const runTitle = (kind: string): string => {
            const key = (
                PROPOSAL_RUN_TITLE as Record<
                    string,
                    (typeof PROPOSAL_RUN_TITLE)[keyof typeof PROPOSAL_RUN_TITLE]
                >
            )[kind];
            return key ? t(key) : kind;
        };
        const rows = await db
            .select({
                id: proposalRuns.id,
                kind: proposalRuns.kind,
                status: proposalRuns.status,
                applicationId: proposalRuns.applicationId,
                applicationTitle: proposalApplications.title,
                summary: proposalRuns.summary,
                createdAt: proposalRuns.createdAt,
                completedAt: proposalRuns.completedAt,
                updatedAt: proposalRuns.updatedAt,
            })
            .from(proposalRuns)
            .leftJoin(proposalApplications, eq(proposalRuns.applicationId, proposalApplications.id))
            .where(
                and(
                    eq(proposalRuns.companyId, companyId),
                    inArray(proposalRuns.kind, ["funders", "extract", "draft", "rewrite", "review"])
                )
            )
            .orderBy(desc(proposalRuns.createdAt))
            .limit(limit);

        return rows.map(row => ({
            id: `proposals:${row.id}`,
            kind: "proposals" as const,
            refId: row.id,
            title: row.applicationTitle
                ? `${runTitle(row.kind)} — ${row.applicationTitle}`
                : runTitle(row.kind),
            subtitle: oneLine(row.summary?.headline) ?? t("proposals"),
            status: normalizeStatus(row.status, { done: ["completed"] }),
            at: activityAt(row.completedAt, row.updatedAt, row.createdAt),
            href: row.applicationId
                ? `/employer/tools/proposals/write/${row.applicationId}`
                : row.kind === "funders"
                  ? "/employer/tools/proposals/funders"
                  : "/employer/tools/proposals",
        }));
    },
    async remove({ companyId }, refId) {
        const deleted = await db
            .delete(proposalRuns)
            .where(
                and(
                    eq(proposalRuns.id, refId),
                    eq(proposalRuns.companyId, companyId),
                    inArray(proposalRuns.kind, ["funders", "extract", "draft", "rewrite", "review"])
                )
            )
            .returning({ id: proposalRuns.id });
        return deleted.length > 0;
    },
};

/** Every non-chat loader. Chat lives in `~/server/sessions` and joins at merge time. */
export const PIPELINE_LOADERS: readonly HistoryLoader[] = [
    trendSearchLoader,
    prospectorLoader,
    repoExplainerLoader,
    distributionLoader,
    emailLoader,
    weeklyReviewLoader,
    vantageLoader,
    proposalsLoader,
];
