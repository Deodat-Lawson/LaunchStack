import {
    AcceleratorError,
    hashProfile,
    programFit,
    type ProgramView,
    type RunViewStatus,
} from "@launchstack/pipelines/accelerators";
import { listCatalogue, listCompanyMatches } from "@launchstack/pipelines/accelerators/db";
import { loadOrgProfile } from "@launchstack/pipelines/proposals/db";
import { SchedulerJobBusyError, type SchedulerRunWithChildren } from "@launchstack/scheduler";

import type { AcceleratorRunView, AcceleratorsHome } from "~/app/employer/tools/accelerators/api";

import type { WorkspaceContext } from "~/lib/require-workspace-context";
import { getScheduler } from "~/server/scheduler";

import { companySharedScope } from "./access";
import { loadProgramDetails } from "./details";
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

export async function loadAccelerators(member: WorkspaceContext): Promise<AcceleratorsHome> {
    const sharedScope = await companySharedScope(member.companyId);
    const [catalogue, matches, profile, details] = await Promise.all([
        listCatalogue(),
        listCompanyMatches(member.companyId),
        loadOrgProfile(member.companyId, sharedScope),
        loadProgramDetails(),
    ]);
    const profileHash = profile ? hashProfile(profile) : null;
    // A saved result's notes can quote whatever profile it was scored from. Where the
    // workspace has private sources, only results scored from today's company-shared
    // profile are shown; older ones read as out of date, with no grades or notes.
    const restricted = sharedScope.kind !== "everything";
    // No ranking here: the homepage sorts and filters, and fit is one field among many.
    const programs = catalogue.map(({ program, contentHash }): ProgramView => {
        const saved = matches[program.id] ?? null;
        const view = programFit(saved, { profileHash, programHash: contentHash });
        const fromShared = !saved || saved.profileHash === profileHash;
        return {
            program,
            contentHash,
            ...(restricted && !fromShared ? { ...view, fit: null } : view),
        };
    });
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
    const home = await loadAccelerators(member);
    const program = home.programs.find(view => view.program.id === id);
    if (!program) throw new AcceleratorError("Program not found", 404, "program_not_found");
    return program;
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
                programFit(matches[id] ?? null, {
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

    // No transaction here: each scheduler call takes and returns its own
    // connection, and the publish to Inngest runs after its commit holding
    // none. (Holding a pooled transaction across those calls let ten
    // overlapping clicks take every connection and wait on each other.)
    const scheduler = getScheduler();
    const at = new Date();
    // `exclusive`: the scheduler refuses a second active job of this
    // workflow in the same transaction that inserts it, so of any number
    // of overlapping clicks exactly one starts a run. A one-time job stays
    // active until its run has ended.
    const job = await scheduler.jobs
        .create({
            companyId: member.companyId,
            subapp: FIT_SCORE_SUBAPP,
            workflow: FIT_SCORE_WORKFLOW,
            name: `Score ${ids.length} Program${ids.length === 1 ? "" : "s"}`,
            schedule: { kind: "once", at },
            input: { programIds: ids },
            jobKey: `fit-score:${crypto.randomUUID()}`,
            allowPartialResults: true,
            createdBy: member.authUserId,
            exclusive: true,
        })
        .catch((error: unknown) => {
            if (error instanceof SchedulerJobBusyError) {
                throw new AcceleratorError(
                    "A scoring run is already in progress",
                    409,
                    "run_in_progress"
                );
            }
            throw error;
        });
    // Should this fail, the job is still due at `at` and the worker's tick
    // starts it in the same slot.
    const { run } = await scheduler.jobs.runNow(member.companyId, job.id, { at });
    return loadAcceleratorRun(member, String(run.id));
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
