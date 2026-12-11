import { sql } from "drizzle-orm";

import {
    AcceleratorError,
    hashProfile,
    programFit,
    type CatalogueProgram,
    type ProgramView,
    type RunViewStatus,
    type StoredFit,
} from "@launchstack/pipelines/accelerators";
import {
    getCatalogueProgram,
    getCompanyMatch,
    listCatalogue,
    listCompanyMatches,
} from "@launchstack/pipelines/accelerators/db";
import type { OrgProfile } from "@launchstack/pipelines/proposals";
import { loadOrgProfile } from "@launchstack/pipelines/proposals/db";
import type { SchedulerRunWithChildren } from "@launchstack/scheduler";

import type { AcceleratorRunView, AcceleratorsHome } from "~/app/employer/tools/accelerators/api";

import type { WorkspaceContext } from "~/lib/require-workspace-context";
import { db } from "~/server/db";
import { getScheduler } from "~/server/scheduler";

import { companySharedScope } from "./access";
import { getCatalogue } from "./catalogue-cache";
import {
    FIT_SCORE_SUBAPP,
    FIT_SCORE_WORKFLOW,
    FitScoreInputSchema,
    FitScoreResultSchema,
} from "./fit-workflow";
import { SCORING_BATCH_SIZE, validateProgramIds } from "./run";

const RUN_STATUS_VIEW: Record<SchedulerRunWithChildren["status"], RunViewStatus> = {
    queued: "queued",
    running: "running",
    waiting_for_children: "running",
    succeeded: "completed",
    partial: "partial",
    failed: "failed",
    timed_out: "failed",
    skipped: "failed",
    cancelled: "cancelled",
};

/** A scheduler run as the screen reads it: progress counts finished batches. */
export function toAcceleratorRunView(run: SchedulerRunWithChildren): AcceleratorRunView {
    const input = FitScoreInputSchema.safeParse(run.input);
    const programs = input.success ? input.data.programIds.length : 0;
    const total = run.children.length || Math.ceil(programs / SCORING_BATCH_SIZE);
    const done = run.children.filter(
        child => child.status !== "pending" && child.status !== "running"
    ).length;
    const result = FitScoreResultSchema.safeParse(run.result);
    return {
        id: String(run.id),
        status: RUN_STATUS_VIEW[run.status],
        programs,
        progress: { done, total },
        summary: result.success ? result.data : null,
        errorCode: run.errorCode,
        createdAt: run.createdAt.toISOString(),
        startedAt: run.startedAt?.toISOString() ?? null,
        completedAt: run.finishedAt?.toISOString() ?? null,
    };
}

/** Today's company profile and whether saved results must be limited to the shared scope. */
async function loadFitContext(
    companyId: bigint
): Promise<{ profile: OrgProfile | null; profileHash: string | null; restricted: boolean }> {
    const sharedScope = await companySharedScope(companyId);
    const profile = await loadOrgProfile(companyId, sharedScope);
    // A saved result's notes can quote whatever profile it was scored from. Where the
    // workspace has private sources, only results scored from today's company-shared
    // profile are shown; older ones read as out of date, with no grades or notes.
    return {
        profile,
        profileHash: profile ? hashProfile(profile) : null,
        restricted: sharedScope.kind !== "everything",
    };
}

/** One Program and its saved fit, as the browser receives it. */
function programView(
    { program, contentHash }: { program: CatalogueProgram; contentHash: string },
    saved: StoredFit | null,
    fit: { profileHash: string | null; restricted: boolean }
): ProgramView {
    const view = programFit(saved, { profileHash: fit.profileHash, programHash: contentHash });
    const fromShared = !saved || saved.profileHash === fit.profileHash;
    return {
        program,
        contentHash,
        ...(fit.restricted && !fromShared ? { ...view, fit: null } : view),
    };
}

export async function loadAccelerators(member: WorkspaceContext): Promise<AcceleratorsHome> {
    const [{ catalogue, details }, matches, fitContext] = await Promise.all([
        getCatalogue(),
        listCompanyMatches(member.companyId),
        loadFitContext(member.companyId),
    ]);
    const { profile } = fitContext;
    // No ranking here: the homepage sorts and filters, and fit is one field among many.
    // Own keys only: a Program id such as `constructor` must not read Object.prototype.
    const programs = catalogue.map(entry =>
        programView(
            entry,
            Object.hasOwn(matches, entry.program.id) ? matches[entry.program.id]! : null,
            fitContext
        )
    );
    return {
        programs,
        // Every grade must cite the profile, so a profile with nothing citable cannot score.
        profileReady: profile !== null && profile.evidence.length > 0,
        canEdit: member.can("documents.edit"),
        details,
    };
}

export async function loadAcceleratorProgram(
    member: WorkspaceContext,
    id: string
): Promise<ProgramView> {
    // Postgres rejects NUL in text and the column is varchar(64): no such Program can exist.
    if (id.length > 64 || id.includes("\u0000")) {
        throw new AcceleratorError("Program not found", 404, "program_not_found");
    }
    const [entry, saved, fitContext] = await Promise.all([
        getCatalogueProgram(id),
        getCompanyMatch(member.companyId, id),
        loadFitContext(member.companyId),
    ]);
    if (!entry) throw new AcceleratorError("Program not found", 404, "program_not_found");
    return programView(entry, saved, fitContext);
}

/**
 * Starts scoring the chosen Programs on the scheduler: one one-time job per request,
 * run at once. Unless `rescore` is set, Programs whose saved result is current (same
 * profile, Program and rubric) are left out, so the run grades only what would change.
 * One scoring run per company at a time: requests are serialised on a per-company
 * lock, and a company with an accelerators job that has not finished is refused.
 * The run re-validates its Programs, since the catalogue may change before it executes.
 */
export async function matchPrograms(
    member: WorkspaceContext,
    programIds: unknown,
    rescore = false
): Promise<AcceleratorRunView> {
    const profile = await loadOrgProfile(
        member.companyId,
        await companySharedScope(member.companyId)
    );
    if (!profile || profile.evidence.length === 0) {
        throw new AcceleratorError("Build the company profile first", 409, "profile_required");
    }
    const catalogue = await listCatalogue();
    if (!catalogue.length) {
        throw new AcceleratorError("Import Programs before matching", 409, "catalogue_empty");
    }
    const chosen = validateProgramIds(
        programIds,
        new Set(catalogue.map(({ program }) => program.id))
    );
    let ids = chosen;
    if (!rescore) {
        const matches = await listCompanyMatches(member.companyId);
        const programHashes = new Map(
            catalogue.map(({ program, contentHash }) => [program.id, contentHash])
        );
        const profileHash = hashProfile(profile);
        ids = chosen.filter(
            id =>
                programFit(Object.hasOwn(matches, id) ? matches[id]! : null, {
                    profileHash,
                    programHash: programHashes.get(id)!,
                }).freshness.status !== "current"
        );
        if (!ids.length) {
            throw new AcceleratorError(
                "Every chosen Program already has a current result",
                409,
                "all_current"
            );
        }
    }

    const scheduler = getScheduler();
    const runId = await db.transaction(async tx => {
        // Held until the job exists, so two requests cannot both find no live run.
        await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`accelerators.match:${member.companyId.toString()}`}, 0))`
        );
        // A one-time job stays active until its run has ended.
        const live = await scheduler.jobs.list({
            companyId: member.companyId,
            subapp: FIT_SCORE_SUBAPP,
            status: "active",
            limit: 1,
        });
        if (live.length) {
            throw new AcceleratorError(
                "A scoring run is already in progress",
                409,
                "run_in_progress"
            );
        }
        const at = new Date();
        const job = await scheduler.jobs.create({
            companyId: member.companyId,
            subapp: FIT_SCORE_SUBAPP,
            workflow: FIT_SCORE_WORKFLOW,
            name: `Score ${ids.length} Program${ids.length === 1 ? "" : "s"}`,
            schedule: { kind: "once", at },
            input: { programIds: ids },
            jobKey: `fit-score:${crypto.randomUUID()}`,
            allowPartialResults: true,
            createdBy: member.authUserId,
        });
        const { run } = await scheduler.jobs.runNow(member.companyId, job.id, { at });
        return run.id;
    });
    return loadAcceleratorRun(member, String(runId));
}

export async function loadAcceleratorRun(
    member: WorkspaceContext,
    id: string
): Promise<AcceleratorRunView> {
    const runId = Number(id);
    const run =
        Number.isSafeInteger(runId) && runId > 0
            ? await getScheduler().runs.get(member.companyId, runId)
            : null;
    if (!run || run.subapp !== FIT_SCORE_SUBAPP || run.workflow !== FIT_SCORE_WORKFLOW) {
        throw new AcceleratorError("Run not found", 404, "run_not_found");
    }
    return toAcceleratorRunView(run);
}
