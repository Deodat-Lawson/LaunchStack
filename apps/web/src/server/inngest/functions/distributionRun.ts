/**
 * Distribution discovery run on the worker (design §4.6 "Background jobs").
 *
 * Stages 1–4 are one step; every candidate's research is its own step so a
 * retry replays completed candidates instead of re-researching them; the
 * summary is the last step. Candidates are researched ENRICH_BATCH at a time
 * (parallel steps), so a run of 100 takes about as long as one of 25 did.
 * Publishing dossiers into Sources and metering are host ports because they
 * need apps/web's storage and ledger.
 */
import {
    DistributionRunEventDataSchema,
    createDbPlacePoolStore,
    createDefaultPorts,
    createKeylessPorts,
    enrichCandidate,
    failRun,
    finalizeRun,
    prepareRun,
    type EnrichCandidateResult,
    type PublishDossierInput,
} from "@launchstack/pipelines/distribution";

import { inngest } from "../client";
import { uploadFile } from "~/lib/storage";
import { debitTokens } from "~/lib/credits";
import { canPublishToSources } from "~/server/prospects/keyless-run";
import { prospectEmbedder, prospectFitJudge } from "~/server/prospects/matching";
import { processDocumentUpload } from "~/server/services/document-upload";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";

/**
 * Candidates researched at once. Inngest's concurrency limits count steps,
 * so the per-workspace limit below is at least this, or a batch would wait
 * on itself.
 */
const ENRICH_BATCH = 4;

/**
 * `work` over `items`, `size` at a time: each batch starts together and the
 * next waits for it. Results stay in the items' order.
 */
async function inBatches<T, R>(
    items: readonly T[],
    size: number,
    work: (item: T, index: number) => Promise<R>
): Promise<R[]> {
    const out: R[] = [];
    for (let start = 0; start < items.length; start += size) {
        const batch = items.slice(start, start + size);
        out.push(...(await Promise.all(batch.map((item, i) => work(item, start + i)))));
    }
    return out;
}

function toErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === "string" && error.length > 0) return error;
    try {
        return JSON.stringify(error);
    } catch {
        return "Unknown distribution pipeline error";
    }
}

export const distributionRunJob = inngest.createFunction(
    {
        id: "distribution-run",
        name: "Distribution Discovery Run",
        retries: 1,
        // Steps, not runs: one workspace's batch of research runs at once.
        concurrency: [{ key: "event.data.companyId", limit: ENRICH_BATCH }, { limit: 8 }],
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

        // Same step ids as one at a time, so a run that was mid-way on retry
        // replays what it finished.
        const results: EnrichCandidateResult[] = await inBatches(
            prepared.candidateRelationshipIds,
            ENRICH_BATCH,
            (relationshipId, index) =>
                step.run(`enrich-${index}`, () =>
                    inWorkspace(async () =>
                        enrichCandidate(ctx, await ports(), {
                            relationshipId,
                            profile: prepared.profile,
                        })
                    )
                )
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
