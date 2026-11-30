/**
 * Distribution discovery run on the worker (design §4.6 "Background jobs").
 *
 * Stages 1–4 are one step; every candidate's research is its own step so a
 * retry replays completed candidates instead of re-researching them; the
 * summary is the last step. Publishing dossiers into Sources and metering
 * are host ports because they need apps/web's storage and ledger.
 */
import {
    DistributionRunEventDataSchema,
    createDbPlacePoolStore,
    createDefaultPorts,
    createKeylessPorts,
    enrichCandidate,
    failRun,
    fillPicturesAfterRun,
    finalizeRun,
    isFinished,
    prepareRun,
    type EnrichCandidateResult,
    type PublishDossierInput,
} from "@launchstack/pipelines/distribution";

import { getRun } from "@launchstack/pipelines/distribution/db";

import { inngest } from "../client";
import { uploadFile } from "~/lib/storage";
import { debitTokens } from "~/lib/credits";
import { canPublishToSources } from "~/server/prospects/keyless-run";
import { prospectEmbedder, prospectFitJudge } from "~/server/prospects/matching";
import { processDocumentUpload } from "~/server/services/document-upload";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";

function toErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === "string" && error.length > 0) return error;
    try {
        return JSON.stringify(error);
    } catch {
        return "Unknown distribution pipeline error";
    }
}

/** Candidates researched at once in a live run (a model call and page reads each). */
const ENRICH_PARALLEL = 5;

export const distributionRunJob = inngest.createFunction(
    {
        id: "distribution-run",
        name: "Distribution Discovery Run",
        // Steps are memoised and their writes repeatable (results upsert, a
        // company's research fails on its own), so a retry only repeats the
        // step that hit a passing database or network error.
        retries: 2,
        // A person's Stop: the stop route marks the row and sends this.
        cancelOn: [{ event: "distribution/run.cancel", match: "data.runId" }],
        // A run nobody picked up, or one that hangs, ends instead of sitting
        // "queued" or "enriching" for days; `failStaleRuns` then says so on
        // the row. Keep both below its STALE_QUEUED_MS (20m) and measured
        // silence (each company bumps the row). Worst case: 100 companies,
        // 5 at a time, RESEARCH_TIMEOUT_MS (3m) each = 60m, plus queueing.
        timeouts: { start: "15m", finish: "90m" },
        // Inngest counts running steps, not runs: two runs per workspace, each
        // researching ENRICH_PARALLEL companies at once. At "2" a single run
        // only ever researched two companies at a time.
        concurrency: [
            { key: "event.data.companyId", limit: 2 * ENRICH_PARALLEL },
            { limit: 4 * ENRICH_PARALLEL },
        ],
        onFailure: async ({ error, event }) => {
            const parsed = DistributionRunEventDataSchema.safeParse(event.data.event.data);
            if (!parsed.success) {
                console.error("[distribution] Failed run with invalid payload:", parsed.error);
                return;
            }
            try {
                await failRun(
                    { runId: parsed.data.runId, companyId: BigInt(parsed.data.companyId) },
                    toErrorMessage(error)
                );
            } catch (failureError) {
                console.error("[distribution] Could not mark run failed:", failureError);
            }
        },
    },
    { event: "distribution/run.requested" },
    async ({ event, step }) => {
        const data = DistributionRunEventDataSchema.parse(event.data);
        const companyId = BigInt(data.companyId);
        const ctx = { runId: data.runId, companyId, programId: data.programId };

        const publishDossier = async (input: PublishDossierInput) => {
            const stored = await uploadFile({
                filename: input.filename,
                data: Buffer.from(input.markdown, "utf8"),
                contentType: "text/markdown",
                userId: data.userId,
                companyId,
            });
            const upload = await processDocumentUpload({
                user: { userId: data.userId, companyId },
                documentName: input.title,
                rawDocumentUrl: stored.url,
                creationKey: input.creationKey,
                category: input.category,
                explicitStorageType: stored.provider,
                mimeType: "text/markdown",
                originalFilename: input.filename,
                requestUrl: data.requestUrl,
            });
            return { documentId: upload.document.id };
        };

        // createDefaultPorts resolves its models when called, and a step body runs
        // outside the handler's async context: each step that builds ports or
        // calls a model enters the workspace's models itself.
        const aiUse = { feature: "distribution", userId: data.userId, enforce: false } as const;
        const inWorkspace = <T>(work: () => Promise<T>) =>
            withWorkspaceChatModels(companyId, aiUse, work);
        const ports = async () => {
            const embed = await prospectEmbedder(companyId);
            // Same job, same steps; what differs is where companies come from.
            if (data.mode === "keyless")
                return createKeylessPorts({
                    publishDossier: canPublishToSources() ? publishDossier : null,
                    debitCredits: null,
                    embed,
                    judgeFit: await prospectFitJudge(companyId),
                    placePools: createDbPlacePoolStore(),
                });
            return createDefaultPorts({
                publishDossier,
                embed,
                debitCredits: async ({ amount, description, referenceId }) => {
                    await debitTokens({
                        companyId,
                        amount,
                        service: "distribution_research",
                        description,
                        referenceId,
                    });
                },
            });
        };

        const startedAtIso = await step.run("start", async () => new Date().toISOString());

        const prepared = await step.run("prepare", () =>
            inWorkspace(async () => prepareRun(ctx, await ports()))
        );
        // Finished before it got going (stopped, ended as stale): leave the row as it is.
        if (prepared.finished) return { status: "finished", enriched: 0, shortlisted: 0 };

        // Candidates are researched ENRICH_PARALLEL at a time: each is a model
        // and a few page reads (~30s), so one by one a 25-company run took
        // over ten minutes. Step ids stay `enrich-<index>`, so a retried run
        // replays finished candidates instead of researching them again.
        const ids = prepared.candidateRelationshipIds;
        const results: EnrichCandidateResult[] = [];
        for (let start = 0; start < ids.length; start += ENRICH_PARALLEL) {
            const group = ids.slice(start, start + ENRICH_PARALLEL);
            results.push(
                ...(await Promise.all(
                    group.map((relationshipId, offset) =>
                        step.run(`enrich-${start + offset}`, () =>
                            inWorkspace(async () =>
                                enrichCandidate(ctx, await ports(), {
                                    relationshipId,
                                    profile: prepared.profile,
                                })
                            )
                        )
                    )
                ))
            );
        }

        // A picture for every company saved, not only the ones researched; a
        // stopped run (a cancel that never arrived) reads no more websites.
        await step.run("pictures", () =>
            inWorkspace(async () => {
                const run = await getRun(ctx.runId, ctx.companyId);
                if (!run || isFinished(run.status)) return { checked: 0, found: 0 };
                return fillPicturesAfterRun(ctx, await ports());
            })
        );

        const summary = await step.run("finalize", () =>
            finalizeRun(ctx, prepared, results, new Date(startedAtIso))
        );
        return {
            status: "completed",
            enriched: summary.enriched,
            shortlisted: summary.shortlisted,
        };
    }
);
