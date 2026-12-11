import {
    AcceleratorError,
    hashProfile,
    programFit,
    type CatalogueProgram,
    type ProgramView,
    type StoredFit,
} from "@launchstack/pipelines/accelerators";
import {
    getCatalogueProgram,
    getCompanyMatch,
    listCatalogue,
    listCompanyMatches,
} from "@launchstack/pipelines/accelerators/db";
import {
    PROPOSAL_CREDITS,
    type OrgProfile,
    type RunRecord,
} from "@launchstack/pipelines/proposals";
import { findLiveRun, getRun, loadOrgProfile } from "@launchstack/pipelines/proposals/db";

import type { AcceleratorRunView, AcceleratorsHome } from "~/app/employer/tools/accelerators/api";

import type { WorkspaceContext } from "~/lib/require-workspace-context";
import { startProposalRun } from "~/server/proposals/executor";
import { runCopy } from "~/server/proposals/copy";

import { companySharedScope } from "./access";
import { getCatalogue } from "./catalogue-cache";
import { validateProgramIds } from "./run";

/** Scoring is priced per Program scored; the button's estimate is count × this rate. */
export const ACCELERATOR_COSTS = {
    matchPerProgram: PROPOSAL_CREDITS.programs,
};

export function toAcceleratorRunView(run: RunRecord): AcceleratorRunView {
    if (run.kind !== "programs") {
        throw new AcceleratorError("Run not found", 404, "run_not_found");
    }
    return {
        id: run.id,
        kind: run.kind,
        status: run.status,
        steps: run.steps,
        summary: run.summary,
        error: run.error,
        errorCopy: runCopy({ headline: null, error: run.error }).errorCopy,
        creditsUsed: run.creditsUsed,
        createdAt: run.createdAt.toISOString(),
        startedAt: run.startedAt?.toISOString() ?? null,
        completedAt: run.completedAt?.toISOString() ?? null,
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
        costs: ACCELERATOR_COSTS,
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

async function assertNoLiveRun(companyId: bigint): Promise<void> {
    if (await findLiveRun(companyId, { includeAccelerators: true })) {
        throw new AcceleratorError("A company run is already in progress", 409, "run_in_progress");
    }
}

/**
 * Starts scoring the chosen Programs. Pre-checks consider only those Programs. Unless
 * `rescore` is set, Programs whose saved result is current (same profile, Program and
 * rubric) are left out, so the run sends, and charges for, only what would change.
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
    await assertNoLiveRun(member.companyId);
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
    return toAcceleratorRunView(
        await startProposalRun({
            companyId: member.companyId,
            userId: member.authUserId,
            kind: "programs",
            input: { programs: { programIds: ids } },
        })
    );
}

export async function loadAcceleratorRun(
    member: WorkspaceContext,
    id: string
): Promise<AcceleratorRunView> {
    const run = await getRun(id, member.companyId, { includeAccelerators: true });
    if (!run || run.kind !== "programs") {
        throw new AcceleratorError("Run not found", 404, "run_not_found");
    }
    return toAcceleratorRunView(run);
}
