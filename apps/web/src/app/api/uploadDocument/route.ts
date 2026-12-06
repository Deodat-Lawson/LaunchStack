/**
 * Process Document API Route
 * Triggers the OCR-to-Vector pipeline via Inngest.
 * Supports both cloud storage (UploadThing) and database storage.
 * Accepts any file type: known types use dedicated adapters; unknown types use best-effort text extraction.
 */

import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { z } from "zod";

import { isTranscriptionError } from "@launchstack/conversion/audio-transcription";
import { localeOfRequest } from "~/i18n/server";
import { translatorFor, wordEnglish, wordOr } from "~/i18n/translate";
import { V } from "~/i18n/validation";
import { db } from "~/server/db";
import { ocrJobs } from "@launchstack/store/schema";
import { processDocumentUpload } from "~/server/services/document-upload";
import { validateRequestBody } from "~/lib/validation";
import { withRateLimit } from "~/lib/rate-limit-middleware";
import { RateLimitPresets } from "~/lib/rate-limiter";
import {
    requireWorkspaceContext,
    requireWorkspacePermission,
} from "~/lib/require-workspace-context";
import { UploadAuthorizationError } from "~/server/services/internal-file-ref";
import { FolderError } from "~/server/folders";
import { folderErrorText } from "~/server/folders/words";
import { prepareUploadPlacement } from "~/server/workspace/upload-placement";
import { recordUploadIntake } from "~/server/workspace/added-documents";
import { ARTIFACT_TYPES } from "~/lib/artifact-content";
import { artifactDocumentMarker } from "~/lib/artifact-document";

const UploadDocumentSchema = z.object({
    documentUrl: z.string().min(1, V.documentUrlOrPathRequired),
    documentName: z.string().min(1, V.documentNameRequired),
    category: z.string().optional(),
    expectedFolderId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    expectedFolderPath: z.string().optional(),
    expectExistingFolder: z.boolean().optional(),
    preferredProvider: z.string().optional(),
    storageType: z.enum(["s3", "database"]).optional(),
    mimeType: z.string().optional(),
    originalFilename: z.string().optional(),
    storageProvider: z.string().optional(),
    storagePathname: z.string().optional(),
    embeddingIndexKey: z.string().min(1).optional(),
    /**
     * Set by Add a source → Claude artifact. The file is an ordinary upload;
     * this only records what it is, so the viewer renders it in a sandbox
     * rather than as text (see ~/lib/artifact-document).
     */
    artifact: z
        .object({
            artifactType: z.enum(ARTIFACT_TYPES),
            // http(s) only: the viewer turns this into a link, and a
            // `javascript:` URL is a valid URL too.
            sourceUrl: z
                .string()
                .url()
                .max(2048)
                .refine(url => /^https?:\/\//i.test(url), V.linkMustBeHttp)
                .nullish(),
        })
        .optional(),
});

export async function POST(request: Request) {
    const locale = localeOfRequest(request);
    const t = translatorFor(locale, "upload.server.errors");
    return withRateLimit(request, RateLimitPresets.strict, async () => {
        const ctx = await requireWorkspacePermission("documents.upload");
        if (!ctx.success) return ctx.response;

        try {
            const validation = await validateRequestBody(request, UploadDocumentSchema);
            if (!validation.success) {
                return validation.response;
            }

            const {
                documentUrl: rawDocumentUrl,
                documentName,
                category,
                expectedFolderId,
                expectedFolderPath,
                expectExistingFolder,
                preferredProvider,
                storageType: explicitStorageType,
                mimeType,
                originalFilename,
                embeddingIndexKey,
                artifact,
            } = validation.data;

            const placement = await prepareUploadPlacement(ctx.data, category, {
                expectedFolderId,
                expectedFolderPath,
                expectExistingFolder,
            });
            const uploadResult = await processDocumentUpload({
                intake: recordUploadIntake(ctx.data, category, placement),
                user: {
                    userId: ctx.data.authUserId,
                    companyId: ctx.data.companyId,
                },
                documentName,
                rawDocumentUrl,
                creationKey: `upload:${rawDocumentUrl}`,
                category,
                preferredProvider,
                explicitStorageType,
                mimeType,
                originalFilename,
                embeddingIndexKey,
                requestUrl: request.url,
                ocrMetadata: artifact
                    ? {
                          ...artifactDocumentMarker({
                              artifactType: artifact.artifactType,
                              sourceUrl: artifact.sourceUrl,
                          }),
                      }
                    : undefined,
            });
            return NextResponse.json(
                {
                    success: true,
                    jobId: uploadResult.jobId,
                    eventIds: uploadResult.eventIds,
                    message: t("processingStarted"),
                    storageType: uploadResult.storageType,
                    document: uploadResult.document,
                },
                { status: 202 }
            );
        } catch (error) {
            if (error instanceof FolderError) {
                return NextResponse.json(
                    { error: folderErrorText(error, locale), code: error.code },
                    { status: error.status }
                );
            }
            if (error instanceof UploadAuthorizationError) {
                return NextResponse.json(
                    { error: wordOr(error.copy, error.message, locale) },
                    { status: error.status }
                );
            }
            // A recording that could not be transcribed: say why, in words the
            // uploader can act on, rather than "failed to start processing".
            if (isTranscriptionError(error)) {
                console.error(`[UploadDocument] Transcription failed: ${error.message}`);
                return NextResponse.json(
                    {
                        // The provider's English, worded from the catalogue when it is one we know.
                        error: wordEnglish(
                            error.userMessage,
                            "chat.server.voice.transcription",
                            locale
                        ),
                        code: "transcription_failed",
                    },
                    { status: error.status }
                );
            }
            console.error("[UploadDocument] Error triggering document processing:", error);
            return NextResponse.json({ error: t("startProcessingFailed") }, { status: 500 });
        }
    });
}

export async function GET(request: Request) {
    const t = translatorFor(localeOfRequest(request), "upload.server.errors");
    const ctx = await requireWorkspaceContext();
    if (!ctx.success) return ctx.response;

    try {
        const { searchParams } = new URL(request.url);
        const jobId = searchParams.get("jobId");

        if (!jobId) {
            return NextResponse.json({ error: t("jobIdRequired") }, { status: 400 });
        }

        const [job] = await db
            .select()
            .from(ocrJobs)
            .where(and(eq(ocrJobs.id, jobId), eq(ocrJobs.companyId, ctx.data.companyId)));

        if (!job) {
            return NextResponse.json({ error: t("jobNotFound") }, { status: 404 });
        }

        return NextResponse.json({
            jobId: job.id,
            status: job.status,
            documentName: job.documentName,
            provider: job.actualProvider ?? job.primaryProvider,
            pageCount: job.pageCount,
            confidenceScore: job.confidenceScore,
            startedAt: job.startedAt,
            completedAt: job.completedAt,
            processingDurationMs: job.processingDurationMs,
            error: job.errorMessage,
        });
    } catch (error) {
        console.error("Error fetching job status:", error);
        return NextResponse.json({ error: t("jobStatusFailed") }, { status: 500 });
    }
}
