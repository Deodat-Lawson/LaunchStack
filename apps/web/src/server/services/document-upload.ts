import { randomUUID } from "node:crypto";
import { normalizeFolderPath } from "~/lib/folders/path";
import {
    shouldTranscribeFile,
    transcribeAudioFromUrl,
} from "@launchstack/conversion/audio-transcription";
import { isVideoUrl, transcribeVideoFromUrl } from "@launchstack/conversion/video-transcription";
import { resolveIngestIndexKey } from "@launchstack/llm/embeddings";
import { getEngine } from "~/server/engine";
import { uploadFile } from "~/lib/storage";
import { putFile } from "~/server/storage/vercel-blob";
import { parseProvider } from "@launchstack/conversion/ocr/trigger";
import { detectStorageType, toAbsoluteUrl, type StorageType } from "./detect-storage-type";
import { authorizeInternalFileRef } from "./internal-file-ref";
import {
    createDocumentLifecycle,
    type CreateDocumentLifecycleParams,
    type CreatedDocumentLifecycle,
    type DocumentIntake,
} from "./document-creation";
import type { Tx } from "~/server/workspace/db-types";
import { deleteDocumentCore } from "./document-delete";
import { planObjectDeletion } from "~/server/storage/deletion/plan";
import { db } from "~/server/db";
import { hasTokens } from "~/lib/credits";
import { isMeteringEnforced } from "@launchstack/store/credits";
import { buildInternalFileUrl } from "@launchstack/store/crypto";
import { getOcrConfig } from "@launchstack/conversion/ocr/config";
import type { Copy } from "~/i18n/copy";
import { englishCopy } from "~/i18n/translate";

/**
 * An upload refused for a reason the person can act on (out of credits, a
 * video host we cannot read). `message` is the English; a route words `copy`
 * in its reader's language.
 */
export class UploadRefusedError extends Error {
    readonly copy: Copy;

    constructor(copy: Copy) {
        super(englishCopy(copy));
        this.name = "UploadRefusedError";
        this.copy = copy;
    }
}

export type { StorageType } from "./detect-storage-type";
export { detectStorageType, toAbsoluteUrl } from "./detect-storage-type";

function uploadedDocumentOf(lifecycle: CreatedDocumentLifecycle): UploadedDocument {
    return {
        id: lifecycle.document.id,
        title: lifecycle.document.title,
        url: lifecycle.document.url,
        category: lifecycle.document.category,
    };
}

/** The rows these lifecycles inserted — a retry that converged on an earlier row is not new. */
function createdDocumentsOf(...lifecycles: CreatedDocumentLifecycle[]): UploadedDocument[] {
    return lifecycles.filter(l => l.created).map(uploadedDocumentOf);
}

function toDocumentUploadResult(
    lifecycle: CreatedDocumentLifecycle,
    storageType: StorageType,
    resolvedDocumentUrl: string
): DocumentUploadResult {
    return {
        jobId: lifecycle.jobId ?? "",
        eventIds: lifecycle.eventIds,
        storageType,
        document: uploadedDocumentOf(lifecycle),
        createdDocuments: createdDocumentsOf(lifecycle),
        resolvedDocumentUrl,
    };
}

export interface DocumentUploadUserContext {
    userId: string;
    companyId: bigint;
}

export interface DocumentUploadParams {
    intake?: DocumentIntake;
    user: DocumentUploadUserContext;
    documentName: string;
    rawDocumentUrl: string;
    requestUrl: string;
    category?: string;
    preferredProvider?: string;
    explicitStorageType?: StorageType;
    mimeType?: string;
    originalFilename?: string;
    isWebsite?: boolean;
    /** Links crawled pages together for UI grouping */
    crawlGroupId?: string;
    /** Stable idempotency key for this logical upload. */
    creationKey?: string;
    embeddingIndexKey?: string;
    /**
     * Provenance stored on the document row — a published mindmap's marker,
     * for instance. OCR completion merges its own keys into this rather than
     * replacing it.
     */
    ocrMetadata?: Record<string, unknown>;
}

export interface UploadedDocument {
    id: number;
    title: string;
    url: string;
    category: string;
}

export interface DocumentUploadResult {
    jobId: string;
    eventIds: string[];
    storageType: StorageType;
    document: UploadedDocument;
    /**
     * Every document row this call inserted — empty when a retried creation
     * key converged on rows an earlier call made. An audio upload inserts two
     * (the recording and its transcript). Routes acting for a person give
     * these their ADR-014 defaults (`~/server/workspace/added-documents`).
     */
    createdDocuments: UploadedDocument[];
    resolvedDocumentUrl: string;
}

/**
 * Core document upload handler shared by single-file and batch commits.
 */
export async function processDocumentUpload({
    intake,
    user,
    documentName,
    rawDocumentUrl,
    requestUrl,
    category,
    preferredProvider,
    explicitStorageType,
    mimeType,
    originalFilename,
    isWebsite,
    creationKey,
    embeddingIndexKey,
    ocrMetadata,
}: DocumentUploadParams): Promise<DocumentUploadResult> {
    // Populate OCR (and provider) config before reading getOcrConfig() or
    // authorizing internal file refs. On a cold process, an empty slot makes
    // effectiveProvider / workerUrl / FILE_ACCESS_TOKEN_SECRET look unset and
    // skips the ingress rejection for unsigned OSS fetches. Idempotent/cached.
    // Also required before isMeteringEnforced() below: the metering slot is
    // populated by createEngine, and an unbuilt engine reads as "off".
    getEngine();

    const effectiveProvider = parseProvider(preferredProvider) ?? getOcrConfig().defaultProvider;

    // Throws before anything is created when the URL names a file this
    // workspace does not own. An internal reference is always database-backed
    // regardless of what the caller declared — otherwise `storageType: "s3"`
    // would keep the path unresolved and hand it straight to the token signer.
    const internalFileId = await authorizeInternalFileRef(
        rawDocumentUrl,
        user.companyId,
        effectiveProvider
    );
    const storedDocumentUrl =
        internalFileId !== null ? `/api/files/${internalFileId}` : rawDocumentUrl;
    const storageType: StorageType =
        internalFileId !== null
            ? "database"
            : (explicitStorageType ?? detectStorageType(rawDocumentUrl));
    const resolvedDocumentUrl =
        internalFileId !== null
            ? buildInternalFileUrl(
                  getOcrConfig().appPublicUrl ?? new URL(requestUrl).origin,
                  internalFileId
              )
            : storageType === "database"
              ? toAbsoluteUrl(rawDocumentUrl, requestUrl)
              : rawDocumentUrl;

    // The workspace's root bucket; a caller that names no folder lands there,
    // not in a folder of its own that then needs tidying away.
    const documentCategory = normalizeFolderPath(category);

    // ------------------------------------------------------------------
    // Credit pre-check. Only a deployment that actually bills gates on the
    // balance: a self-hosted instance records usage but must never refuse
    // work, because nothing in the product can add credits and the refusal
    // would be permanent.
    // ------------------------------------------------------------------
    if (isMeteringEnforced()) {
        // Rough estimate: 20 credits covers a typical document (OCR + embeddings)
        const estimatedCredits = shouldTranscribeFile(mimeType, originalFilename) ? 30 : 20;
        const sufficient = await hasTokens(user.companyId, estimatedCredits);
        if (!sufficient) {
            throw new UploadRefusedError({ key: "upload.server.errors.outOfCredits" });
        }
    }

    // Resolve the embedding index key ONCE at enqueue time and thread it through
    // the Inngest event payload. The worker must never re-resolve from DB — that
    // would race against a mid-flight `updateCompany` index switch and produce
    // embeddings under the wrong index_key. Prefer `pending` during an active
    // reindex so new docs end up in the in-flight target.
    const resolvedEmbeddingIndexKey =
        embeddingIndexKey ?? (await resolveIngestIndexKey(user.companyId)) ?? undefined;

    // ------------------------------------------------------------------
    // Audio file: transcribe first, then save the original audio as a
    // document and a separate transcript document that goes through the
    // embedding pipeline. Transcribing before any row exists means a failed
    // transcription leaves nothing behind: no recording without a transcript,
    // and a retry starts clean.
    // ------------------------------------------------------------------
    if (shouldTranscribeFile(mimeType, originalFilename)) {
        console.log(`[DocumentUpload] Audio file detected: ${documentName}, transcribing...`);

        const baseCreationKey = creationKey ?? `upload:${rawDocumentUrl}`;
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Empty filenames must fall back to the document name.
        const audioFilename = originalFilename || documentName;

        let transcriptionResult: Awaited<ReturnType<typeof transcribeAudioFromUrl>>;
        try {
            getEngine();
            transcriptionResult = await transcribeAudioFromUrl(
                resolvedDocumentUrl,
                audioFilename,
                user.companyId,
                mimeType
            );
        } catch (error) {
            console.error(
                `[DocumentUpload] Audio transcription failed for ${documentName}:`,
                error
            );
            throw error;
        }

        // Stage the transcript bytes before taking folder or document locks.
        const textBlob = await uploadFile({
            filename: `${documentName}-transcription.txt`,
            data: Buffer.from(transcriptionResult.text, "utf-8"),
            contentType: "text/plain",
            userId: user.userId,
            companyId: user.companyId,
        });

        // The guarded upload publishes both rows together. Transcription and blob
        // storage stay outside the transaction. Legacy callers keep their original lifecycle.
        let recordingToRemove: number | undefined;
        const audioKey = `${baseCreationKey}:audio-source`;
        const transcriptKey = `${baseCreationKey}:audio-transcript`;
        const createPair = async (tx?: Tx) => {
            if (tx) await intake?.beforeInsert?.(tx);
            const create = (params: CreateDocumentLifecycleParams) =>
                tx ? createDocumentLifecycle(params, tx) : createDocumentLifecycle(params);
            const audioLifecycle = await create({
                companyId: user.companyId,
                userId: user.userId,
                title: documentName,
                category: documentCategory,
                url: storedDocumentUrl,
                creationKey: audioKey,
                mimeType: mimeType ?? null,
                ocrEnabled: false,
                ocrProcessed: true,
            });

            if (!tx && audioLifecycle.created) recordingToRemove = audioLifecycle.document.id;

            const transcriptionMetadata = {
                source: "transcription",
                audioFilename,
                audioDocumentId: audioLifecycle.document.id,
                // Persist the recording's canonical reference, not its processing URL.
                audioUrl: audioLifecycle.document.url,
                // Tells the viewer whether the recording has a picture.
                mediaMimeType: mimeType ?? null,
                language: transcriptionResult.language,
                ...(transcriptionResult.languages
                    ? { languages: transcriptionResult.languages }
                    : {}),
                confidence: transcriptionResult.confidence,
                ...(transcriptionResult.durationSeconds
                    ? { durationSeconds: transcriptionResult.durationSeconds }
                    : {}),
                segments: transcriptionResult.segments,
                transcribedAt: new Date().toISOString(),
            };

            const transcriptName = `${documentName} (Transcription)`;
            const transcriptLifecycle = await create({
                companyId: user.companyId,
                userId: user.userId,
                title: transcriptName,
                category: documentCategory,
                url: textBlob.url,
                processingUrl: textBlob.url,
                creationKey: transcriptKey,
                mimeType: "text/plain",
                ocrEnabled: true,
                ocrProcessed: false,
                ocrMetadata: transcriptionMetadata,
                processing: {
                    preferredProvider,
                    originalFilename: `${documentName}-transcription.txt`,
                    transcriptionMetadata,
                    embeddingIndexKey: resolvedEmbeddingIndexKey,
                },
            });
            const createdDocuments = createdDocumentsOf(audioLifecycle, transcriptLifecycle);
            if (tx && intake) {
                // Acquire both document rows before touching grants, settings or the activity feed.
                const newDocIds = createdDocuments.map(doc => doc.id);
                for (const row of [audioLifecycle, transcriptLifecycle]) {
                    if (row.created) await intake.afterInsert(tx, row.document, newDocIds);
                    else
                        await intake.onReuse?.(
                            tx,
                            row.document,
                            newDocIds.length === 0 && row === audioLifecycle
                        );
                }
            }
            return {
                ...toDocumentUploadResult(audioLifecycle, storageType, resolvedDocumentUrl),
                jobId: transcriptLifecycle.jobId ?? "",
                eventIds: transcriptLifecycle.eventIds,
                createdDocuments,
            };
        };
        try {
            return intake ? await db.transaction(createPair) : await createPair();
        } catch (error) {
            // The source upload belongs to the caller and may be reused on retry.
            // Only the transcript bytes were created by this attempt.
            await db
                .transaction(async tx => {
                    const deletionContext = {
                        requestedBy: user.userId,
                        reason: "transcript_rollback",
                        traceId: randomUUID(),
                    };
                    await planObjectDeletion(tx, {
                        ...deletionContext,
                        companyId: user.companyId,
                        urls: [textBlob.url],
                    });
                    if (recordingToRemove !== undefined) {
                        await deleteDocumentCore(tx, recordingToRemove, {
                            ...deletionContext,
                            planStorageDeletion: false,
                        });
                    }
                })
                .catch((cleanupError: unknown) =>
                    console.error(
                        `[DocumentUpload] Could not roll back failed audio upload:`,
                        cleanupError
                    )
                );
            throw error;
        }
    }

    // ------------------------------------------------------------------
    // Normal (non-audio) document processing
    // ------------------------------------------------------------------
    const baseCreationKey = creationKey ?? `upload:${rawDocumentUrl}`;
    const lifecycle = await createDocumentLifecycle({
        intake,
        companyId: user.companyId,
        userId: user.userId,
        title: documentName,
        category: documentCategory,
        url: storedDocumentUrl,
        processingUrl: resolvedDocumentUrl,
        creationKey: baseCreationKey,
        mimeType: mimeType ?? null,
        ocrEnabled: true,
        ocrProcessed: false,
        ocrMetadata: ocrMetadata ?? null,
        processing: {
            preferredProvider,
            originalFilename,
            isWebsite,
            embeddingIndexKey: resolvedEmbeddingIndexKey,
        },
    });

    return toDocumentUploadResult(lifecycle, storageType, resolvedDocumentUrl);
}

// ------------------------------------------------------------------
// Video URL upload — download + transcribe via sidecar, then embed
// ------------------------------------------------------------------

export interface VideoUrlUploadParams {
    user: DocumentUploadUserContext;
    videoUrl: string;
    requestUrl: string;
    category: string;
    title?: string;
    preferredProvider?: string;
    creationKey?: string;
    embeddingIndexKey?: string;
}

export async function processVideoUrlUpload({
    user,
    videoUrl,
    category,
    title,
    preferredProvider,
    creationKey,
    embeddingIndexKey,
}: VideoUrlUploadParams): Promise<DocumentUploadResult> {
    if (!isVideoUrl(videoUrl)) {
        throw new UploadRefusedError({ key: "upload.server.errors.unsupportedVideoUrl" });
    }

    const documentCategory = category;

    const resolvedEmbeddingIndexKey =
        embeddingIndexKey ?? (await resolveIngestIndexKey(user.companyId)) ?? undefined;

    console.log(`[DocumentUpload] Video URL detected: ${videoUrl}, downloading & transcribing...`);

    // 1. Transcribe via the self-hosted sidecar (downloads audio with yt-dlp)
    const transcriptionResult = await transcribeVideoFromUrl(videoUrl);

    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- Empty titles must fall back to a usable title.
    const documentName = title || transcriptionResult.title || "Video Transcription";

    // 2. Store the transcript as a text file in blob storage
    const textBlob = await putFile({
        filename: `${documentName}-transcription.txt`,
        data: Buffer.from(transcriptionResult.text, "utf-8"),
        companyId: user.companyId,
        contentType: "text/plain",
    });

    const transcriptionMetadata = {
        source: "sidecar-ytdlp",
        videoTitle: transcriptionResult.title,
        videoDuration: transcriptionResult.duration,
        videoUrl,
        language: transcriptionResult.language,
        confidence: transcriptionResult.confidence,
        segments: transcriptionResult.segments,
        transcribedAt: new Date().toISOString(),
    };

    const transcriptName = `${documentName} (Transcription)`;

    // Initialize the configured dispatcher before the lifecycle dispatch.
    getEngine();

    // 3. Create the transcript document record and dispatch its processing job.
    const transcriptLifecycle = await createDocumentLifecycle({
        companyId: user.companyId,
        userId: user.userId,
        title: transcriptName,
        category: documentCategory,
        url: textBlob.url,
        processingUrl: textBlob.url,
        creationKey: creationKey ?? `video:${videoUrl}:transcript`,
        mimeType: "text/plain",
        ocrEnabled: true,
        ocrProcessed: false,
        ocrMetadata: transcriptionMetadata,
        processing: {
            preferredProvider,
            originalFilename: `${documentName}-transcription.txt`,
            transcriptionMetadata,
            embeddingIndexKey: resolvedEmbeddingIndexKey,
        },
    });

    console.log(
        `[DocumentUpload] Video transcript saved: docId=${transcriptLifecycle.document.id}, title="${documentName}"`
    );

    return toDocumentUploadResult(
        transcriptLifecycle,
        detectStorageType(textBlob.url),
        textBlob.url
    );
}
