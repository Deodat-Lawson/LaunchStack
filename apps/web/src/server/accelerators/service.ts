import { sql } from "drizzle-orm";

import {
    AcceleratorError,
    fitInputHash,
    hashProfile,
    programFit,
    type CatalogueProgram,
    type ProgramView,
    type RunProgramProgress,
    type RunViewStatus,
    type StoredFit,
} from "@launchstack/pipelines/accelerators";
import {
    getCatalogueProgram,
    getCompanyMatch,
    listCatalogue,
    listCatalogueNamesByIds,
    listCompanyMatches,
    listFitInputVersions,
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
    BatchScoreSchema,
    FIT_SCORE_SUBAPP,
    FIT_SCORE_WORKFLOW,
    FitScoreInputSchema,
    FitScoreResultSchema,
} from "./fit-workflow";
import { validateProgramIds } from "./run";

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

/** Each Program follows its scheduler child until the batch saves its outcomes. */
function toAcceleratorRunView(
    run: SchedulerRunWithChildren,
    programIds: string[],
    catalogue: { id: string; name: string }[]
): AcceleratorRunView {
    const status = RUN_STATUS_VIEW[run.status];
    const live = status === "queued" || status === "running";
    const names = new Map(catalogue.map(({ id, name }) => [id, name]));
    const programProgress = programIds.map(
        (programId): RunProgramProgress => ({
            programId,
            name: names.get(programId) ?? programId,
            state: live ? "queued" : "failed",
            score: null,
        })
    );
    const byId = new Map(programProgress.map(program => [program.programId, program]));
    for (const child of run.children) {
        const batch = FitScoreInputSchema.safeParse(child.input);
        if (!batch.success) continue;
        const outcome =
            child.status === "succeeded" ? BatchScoreSchema.safeParse(child.result) : null;
        const scores = new Map<string, number | null>();
        const notAssessed = new Set<string>();
        if (outcome?.success) {
            for (const scored of outcome.data.scored) {
                if (typeof scored === "string") scores.set(scored, null);
                else scores.set(scored.programId, scored.score);
            }
            for (const id of outcome.data.notAssessed) notAssessed.add(id);
        }
        for (const id of batch.data.programIds) {
            const program = byId.get(id);
            if (!program) continue;
            const score = scores.get(id);
            if (score !== undefined) {
                program.state = "scored";
                program.score = score;
            } else if (notAssessed.has(id)) {
                program.state = "not_assessed";
            } else if (live && child.status === "running") {
                program.state = "scoring";
            } else if (!live || child.status !== "pending") {
                program.state = "failed";
            }
        }
    }
    let done = 0;
    for (const { state } of programProgress) {
        if (state !== "queued" && state !== "scoring") done++;
    }
    const result = FitScoreResultSchema.safeParse(run.result);
    return {
        id: String(run.id),
        status,
        programs: programIds.length,
        programProgress,
        progress: { done, total: programIds.length },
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

/**
 * One Program and its saved fit, as the browser receives it. `fitHash` is the Program's
 * `fitInputHash`, which the saved result's `programHash` must equal to be current.
 */
function programView(
    {
        program,
        contentHash,
        fitHash,
    }: { program: CatalogueProgram; contentHash: string; fitHash: string },
    saved: StoredFit | null,
    fit: { profileHash: string | null; restricted: boolean }
): ProgramView {
    const view = programFit(saved, { profileHash: fit.profileHash, programHash: fitHash });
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
    const [entry, versions, saved, fitContext] = await Promise.all([
        getCatalogueProgram(id),
        listFitInputVersions([id]),
        getCompanyMatch(member.companyId, id),
        loadFitContext(member.companyId),
    ]);
    if (!entry) throw new AcceleratorError("Program not found", 404, "program_not_found");
    return programView(
        { ...entry, fitHash: fitInputHash(entry.contentHash, versions.get(id)) },
        saved,
        fitContext
    );
}

const LIVE_FIT_SCORE_STATUSES = ["queued", "running", "waiting_for_children"] as const;
const FIT_SCORE_RUN_PAGE_SIZE = 200;

// Scheduler calls use the same pool as the advisory-lock transaction. Wait here
// before taking a connection so other Score requests cannot exhaust that pool.
let matchAdmissionTail: Promise<number | undefined> = Promise.resolve(undefined);

/**
 * Queues scoring of the chosen Programs: one one-time job and run per request.
 * Unless `rescore` is set, Programs whose saved result is current (same profile,
 * Program and rubric) are left out, so the run grades only what would change.
 * A per-company lock across processes admits only one live scoring run at a time.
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
        const [matches, versions] = await Promise.all([
            listCompanyMatches(member.companyId),
            listFitInputVersions(chosen),
        ]);
        const contentHashes = new Map(
            catalogue.map(({ program, contentHash }) => [program.id, contentHash])
        );
        const profileHash = hashProfile(profile);
        ids = chosen.filter(
            id =>
                programFit(Object.hasOwn(matches, id) ? matches[id]! : null, {
                    profileHash,
                    programHash: fitInputHash(contentHashes.get(id)!, versions.get(id)),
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
    const admission = matchAdmissionTail.then(() =>
        db.transaction(async tx => {
            // Hold the cross-process lock until the run is visible to the next request.
            await tx.execute(
                sql`SELECT pg_advisory_xact_lock(hashtextextended(${`accelerators.match:${member.companyId.toString()}`}, 0))`
            );
            for (const status of LIVE_FIT_SCORE_STATUSES) {
                let beforeId: number | undefined;
                for (;;) {
                    const runs = await scheduler.runs.list({
                        companyId: member.companyId,
                        status,
                        limit: FIT_SCORE_RUN_PAGE_SIZE,
                        beforeId,
                    });
                    if (
                        runs.some(
                            run =>
                                run.subapp === FIT_SCORE_SUBAPP &&
                                run.workflow === FIT_SCORE_WORKFLOW
                        )
                    ) {
                        throw new AcceleratorError(
                            "A scoring run is already in progress",
                            409,
                            "run_in_progress"
                        );
                    }
                    if (runs.length < FIT_SCORE_RUN_PAGE_SIZE) break;
                    beforeId = runs[runs.length - 1]!.id;
                }
            }
            // Use the database clock so the late-write fence orders runs on one clock.
            const [clock] = await tx.execute<{ ms: number }>(
                sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::double precision AS ms`
            );
            const at = new Date(clock!.ms);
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
            try {
                // The worker's drain delivers the run; no Inngest call under this lock.
                const { run } = await scheduler.jobs.runNow(member.companyId, job.id, {
                    at,
                    deliver: false,
                });
                return run.id;
            } catch (error) {
                // Best effort: disarm a job whose run could not be queued.
                await scheduler.jobs.archive(member.companyId, job.id).catch(() => undefined);
                throw error;
            }
        })
    );
    matchAdmissionTail = admission.catch(() => undefined);
    return loadAcceleratorRun(member, String(await admission));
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
    const input = FitScoreInputSchema.safeParse(run.input);
    const programIds = input.success ? input.data.programIds : [];
    return toAcceleratorRunView(run, programIds, await listCatalogueNamesByIds(programIds));
}
