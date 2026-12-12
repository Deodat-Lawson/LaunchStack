/**
 * Run the discovery pipeline in keyless mode for one program, in this
 * process. Keyless mode needs no search key: OpenStreetMap gives every real
 * place of the segment's kinds (shops, cafés, workshops, offices) in its area,
 * the run ranks them and reads the best ones' own websites with the page
 * profiler, and persistence, scoring, stages and publishing are the real code. The workspace's embedding model matches
 * companies to the segment by meaning, and its chat model (when there is one)
 * checks the shortlist. It is the path Find companies takes whenever the environment has
 * no model or search provider configured, which is every fresh dev setup.
 *
 * The route calls this through Next's `after()`, so the request returns the
 * queued run at once and the stages update the run row as they go; the UI
 * polls the run like a worker-executed one. Public sources are slow (tens
 * of seconds), which is why this never runs inline in the request.
 */
import {
    INLINE_HEARTBEAT_MS,
    RUN_ERRORS,
    createDbPlacePoolStore,
    createKeylessPorts,
    failRun,
    runDistributionPipeline,
    type PublishDossierInput,
    type RunSummary,
} from "@launchstack/pipelines/distribution";
import {
    STALE_RUNNING_MS,
    getProgram,
    getRun,
    touchRun,
} from "@launchstack/pipelines/distribution/db";

import { uploadFile } from "~/lib/storage";
import { prospectEmbedder, prospectFitJudge } from "~/server/prospects/matching";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";
import { processDocumentUpload } from "~/server/services/document-upload";

/**
 * Where a keyless run executes. `inline` (the default) works with nothing else
 * running; a deployment with the worker attached sets PROSPECTS_EXECUTOR=worker
 * and it runs as the Inngest job live runs use, durable step by step.
 */
export function readProspectsExecutor(
    env: Record<string, string | undefined> = process.env
): "inline" | "worker" {
    return env.PROSPECTS_EXECUTOR?.trim().toLowerCase() === "worker" ? "worker" : "inline";
}

export interface KeylessRunArgs {
    runId: string;
    companyId: bigint;
    programId: string;
    userId: string;
    /** Base URL for storage resolution when publishing profiles. */
    requestUrl: string;
    skipPublish?: boolean;
}

/**
 * Profiles are published into Sources through the ingestion pipeline, which
 * needs FILE_ACCESS_TOKEN_SECRET to read database-backed uploads. A dev
 * environment without it keeps every row and skips only the document.
 */
export function canPublishToSources(): boolean {
    return Boolean(process.env.FILE_ACCESS_TOKEN_SECRET);
}

/**
 * An inline run that is still going after this is ended as "took too long":
 * kept below the worker's silence limit (`STALE_RUNNING_MS`), so a run that
 * hangs while its heartbeat still beats cannot hold the segment for good.
 */
export const INLINE_RUN_DEADLINE_MS = STALE_RUNNING_MS - 5 * 60 * 1000;

/**
 * Runs a keyless run in this process and ends its row however the work ends:
 * the pipeline fails the row for errors inside it, and this does for anything
 * before it (a segment gone, a workspace model key that cannot be opened) and
 * for a run that outlives `INLINE_RUN_DEADLINE_MS`. While it runs, it beats
 * the row every `INLINE_HEARTBEAT_MS`; if this process dies (a deploy, a
 * restart), the beats stop and `failStaleRuns` ends the run within minutes.
 */
export async function runKeylessProspects(
    args: KeylessRunArgs,
    timing: { heartbeatMs?: number; deadlineMs?: number; stopPollMs?: number } = {}
): Promise<RunSummary> {
    const ctx = { runId: args.runId, companyId: args.companyId };
    const beat = () =>
        void touchRun(args.runId, args.companyId).catch(error =>
            console.warn("[prospects] run heartbeat failed:", error)
        );
    beat();
    const heartbeat = setInterval(beat, timing.heartbeatMs ?? INLINE_HEARTBEAT_MS);
    heartbeat.unref?.();
    const stop = watchForStop(args.runId, args.companyId, timing.stopPollMs);
    // Past the deadline the row is ended first, then the work is aborted, so
    // nothing the pipeline writes afterwards changes its status.
    let timedOut = false;
    const deadline = setTimeout(() => {
        timedOut = true;
        void failRun(ctx, RUN_ERRORS.tooLong)
            .catch(error => console.error("[prospects] could not end the run:", error))
            .finally(() => stop.abort(new Error("Run took too long")));
    }, timing.deadlineMs ?? INLINE_RUN_DEADLINE_MS);
    deadline.unref?.();
    try {
        return await keylessPipeline(args, stop.signal);
    } catch (error) {
        // A person's stop, or the deadline, already ended the row.
        if (!stop.signal.aborted && !timedOut)
            await failRun(
                ctx,
                error instanceof Error && error.message ? error.message : RUN_ERRORS.couldNotStart
            ).catch(failError => console.error("[prospects] could not fail the run:", failError));
        throw error;
    } finally {
        clearInterval(heartbeat);
        clearTimeout(deadline);
        stop.dispose();
    }
}

async function keylessPipeline(args: KeylessRunArgs, signal: AbortSignal): Promise<RunSummary> {
    const program = await getProgram(args.programId, args.companyId);
    if (!program) throw new Error("Segment not found");

    if (!args.skipPublish && !canPublishToSources())
        console.warn(
            "[prospects] FILE_ACCESS_TOKEN_SECRET is not set; profiles stay in the database and are not published into Sources."
        );
    const publishDossier =
        args.skipPublish || !canPublishToSources()
            ? null
            : async (input: PublishDossierInput) => {
                  const stored = await uploadFile({
                      filename: input.filename,
                      data: Buffer.from(input.markdown, "utf8"),
                      contentType: "text/markdown",
                      userId: args.userId,
                      companyId: args.companyId,
                  });
                  const upload = await processDocumentUpload({
                      user: { userId: args.userId, companyId: args.companyId },
                      documentName: input.title,
                      rawDocumentUrl: stored.url,
                      creationKey: input.creationKey,
                      category: `Prospects / ${program.name}`,
                      explicitStorageType: stored.provider,
                      mimeType: "text/markdown",
                      originalFilename: input.filename,
                      requestUrl: args.requestUrl,
                  });
                  return { documentId: upload.document.id };
              };

    const ports = createKeylessPorts({
        publishDossier,
        debitCredits: null,
        embed: await prospectEmbedder(args.companyId),
        judgeFit: await prospectFitJudge(args.companyId),
        // What the map servers were asked is kept, so the next run starts from it.
        placePools: createDbPlacePoolStore(),
    });
    // The fit check resolves the workspace's models when it runs.
    const aiUse = { feature: "prospects", userId: args.userId, enforce: false } as const;
    return withWorkspaceChatModels(args.companyId, aiUse, () =>
        runDistributionPipeline(
            {
                runId: args.runId,
                companyId: args.companyId,
                programId: args.programId,
                signal,
            },
            ports
        )
    );
}

/** How often an inline run checks whether someone stopped it. */
export const STOP_POLL_MS = 3_000;

/**
 * Aborts when the run's row says "stopped". The row, not memory: the stop
 * request may reach a different server than the one running the work.
 */
export function watchForStop(
    runId: string,
    companyId: bigint,
    pollMs = STOP_POLL_MS
): { signal: AbortSignal; abort: (reason: Error) => void; dispose: () => void } {
    const controller = new AbortController();
    let checking = false;
    const timer = setInterval(() => {
        if (checking || controller.signal.aborted) return;
        checking = true;
        void getRun(runId, companyId)
            .then(run => {
                if (run?.status === "stopped") controller.abort(new Error("Run stopped"));
            })
            .catch(() => undefined)
            .finally(() => {
                checking = false;
            });
    }, pollMs);
    timer.unref?.();
    return {
        signal: controller.signal,
        abort: reason => controller.abort(reason),
        dispose: () => clearInterval(timer),
    };
}
