/**
 * Accelerator fit scoring on the scheduler (ADR-017): one one-time job per Score
 * click, run by the worker. Every phase is code; the model is called only by the
 * grading inside each child.
 *
 *   plan        checks the member and the profile, then splits the chosen Programs
 *               into batches of SCORING_BATCH_SIZE, one child task each.
 *   runChild    grades one batch and saves that batch's results.
 *   synthesize  counts what was scored and closes the run.
 *
 * Every phase re-resolves the job's creator: a member who lost access (or the
 * permission to edit) stops the run. Children that have not started grading fail
 * before any model call, a batch already grading saves nothing, and the last
 * phase fails the run. A cancelled run, or a child past its deadline, makes no
 * further model call and saves nothing.
 *
 * Model usage is recorded the scheduler's way for every run: under the job's
 * creator, as feature `proposals` (`usageFeature`, see server/scheduler/usage.ts).
 * Scoring is deliberately not gated by the creator's AI allowance (the scheduler
 * enforces it only in `plan`, which calls no model) nor charged credits.
 */
import { z } from "zod";

import { AcceleratorError, MAX_PROGRAMS_PER_RUN } from "@launchstack/pipelines/accelerators";
import { listCatalogueByIds } from "@launchstack/pipelines/accelerators/db";
import { loadOrgProfile } from "@launchstack/pipelines/proposals/db";
import {
    defineWorkflow,
    WorkflowError,
    type JsonObject,
    type PlanDecision,
    type WorkflowContext,
} from "@launchstack/scheduler";

import { createProposalPorts } from "~/server/proposals/ports";

import { AcceleratorAccessError, companySharedScope, resolveAcceleratorMember } from "./access";
import { scoreProgramBatch, scoringBatches, validateProgramIds, type BatchScore } from "./run";

export const FIT_SCORE_SUBAPP = "accelerators";
export const FIT_SCORE_WORKFLOW = "fit-score";

/** Batches per run; MAX_PROGRAMS_PER_RUN / SCORING_BATCH_SIZE is 10. */
const MAX_BATCHES = 12;

export const FitScoreInputSchema = z
    .object({
        programIds: z.array(z.string().trim().min(1).max(64)).min(1).max(MAX_PROGRAMS_PER_RUN),
    })
    .strict();

export const BatchScoreSchema = z
    .object({
        // Stored outcomes from before run progress was added contain only the IDs.
        scored: z.union([
            z.array(
                z.object({ programId: z.string(), score: z.number().min(0).max(100).nullable() })
            ),
            z.array(z.string()),
        ]),
        notAssessed: z.array(z.string()),
    })
    .strict();

/** The run's result, counted in Programs. */
export const FitScoreResultSchema = z
    .object({
        scored: z.number().int().nonnegative(),
        notAssessed: z.number().int().nonnegative(),
        unscored: z.number().int().nonnegative(),
    })
    .strict();
export type FitScoreResult = z.infer<typeof FitScoreResultSchema>;

/** Our own refusals end the phase with their code; anything else is retried. */
async function refusalsAsWorkflowErrors<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        if (error instanceof AcceleratorAccessError) {
            throw new WorkflowError("access_revoked", error.message);
        }
        if (error instanceof AcceleratorError) throw new WorkflowError(error.code, error.message);
        throw error;
    }
}

/** The job's creator must still be an active member who may edit. */
async function assertCreatorAccess(context: WorkflowContext): Promise<void> {
    if (!context.createdBy) throw new AcceleratorAccessError();
    await resolveAcceleratorMember(context.createdBy, context.companyId, "documents.edit");
}

export const fitScoreWorkflow = defineWorkflow({
    subapp: FIT_SCORE_SUBAPP,
    name: FIT_SCORE_WORKFLOW,
    version: "1",
    description: "Grades the chosen accelerator Programs against the company-shared profile.",
    usageFeature: "proposals",
    inputSchema: FitScoreInputSchema,
    maxChildren: MAX_BATCHES,
    plan: context =>
        refusalsAsWorkflowErrors(async (): Promise<PlanDecision> => {
            await assertCreatorAccess(context);
            const profile = await loadOrgProfile(
                context.companyId,
                await companySharedScope(context.companyId)
            );
            if (!profile || profile.evidence.length === 0) {
                throw new AcceleratorError(
                    "Build the company profile before matching",
                    409,
                    "profile_required"
                );
            }
            const { programIds } = FitScoreInputSchema.parse(context.input);
            const catalogue = await listCatalogueByIds(programIds);
            const ids = validateProgramIds(
                programIds,
                new Set(catalogue.map(({ program }) => program.id))
            );
            const batches = scoringBatches(ids);
            return {
                kind: "delegate",
                tasks: batches.map((batch, index) => ({
                    id: `batch-${index + 1}`,
                    title: `Programs ${index + 1} of ${batches.length}`,
                    instructions: "Grade these Programs and save their fit results.",
                    input: { programIds: batch },
                })),
            };
        }),
    runChild: (context, task) =>
        refusalsAsWorkflowErrors(async () => {
            const score: BatchScore = await scoreProgramBatch(
                context.companyId,
                task.input.programIds,
                {
                    ports: createProposalPorts(context.companyId),
                    assertAccess: () => assertCreatorAccess(context),
                    checkedAt: context.scheduledInstant,
                    signal: context.signal,
                }
            );
            return { ...score } satisfies JsonObject;
        }),
    synthesize: (context, outcomes) =>
        refusalsAsWorkflowErrors(async () => {
            await assertCreatorAccess(context);
            const { programIds } = FitScoreInputSchema.parse(context.input);
            let scored = 0;
            let notAssessed = 0;
            for (const outcome of outcomes) {
                if (outcome.status !== "succeeded") continue;
                const batch = BatchScoreSchema.safeParse(outcome.result);
                if (!batch.success) continue;
                scored += batch.data.scored.length;
                notAssessed += batch.data.notAssessed.length;
            }
            if (scored === 0) {
                throw new WorkflowError(
                    "nothing_scored",
                    "No chosen Program could be scored; previous results were kept"
                );
            }
            const result: FitScoreResult = {
                scored,
                notAssessed,
                unscored: Math.max(0, programIds.length - scored - notAssessed),
            };
            return result;
        }),
});
