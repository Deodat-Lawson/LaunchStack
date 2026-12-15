import { NextResponse } from "next/server";
// The second postgres pool (~/server/db/core) was removed — hot routes use
// the engine's shared Drizzle client like everything else.
import { requestTranslator } from "~/i18n/server";
import { db } from "~/server/db";
import { document, documentVersions, fileUploads } from "@launchstack/store/schema";
import { documentSettings } from "~/server/db/schema";
import { and, eq, getTableColumns, inArray } from "drizzle-orm";
import { isPrivateBlobUrl } from "~/server/storage/vercel-blob";
import { isS3Storage } from "~/lib/storage";
import { requireWorkspacePermission } from "~/lib/require-workspace-context";
import { scopedDocumentWhere } from "~/lib/authz/scope";
import { mediaMimeFromName } from "~/lib/media-document";
import { accessSubject } from "~/server/workspace/item-access";
import { documentIdsWithPublicLinks } from "~/server/workspace/public-links";
import { describeDocumentAccess } from "~/server/workspace/source-access";
import { loadSourceProcessing } from "~/server/workspace/source-processing";
import { loadExternalLinkResolver } from "~/server/workspace/source-external-links";

/** Extract file id from /api/files/{id} URL so we can look up mimeType from file_uploads */
const FILE_API_ID_REGEX = /\/api\/files\/(\d+)/;

/** Infer mimeType from a file extension found in the title or URL (zero-cost fallback for cloud docs) */
const EXTENSION_TO_MIME: Record<string, string> = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".tiff": "image/tiff",
    ".tif": "image/tiff",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".odt": "application/vnd.oasis.opendocument.text",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ods": "application/vnd.oasis.opendocument.spreadsheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".odp": "application/vnd.oasis.opendocument.presentation",
    ".txt": "text/plain",
    ".csv": "text/csv",
    ".html": "text/html",
    ".htm": "text/html",
    ".md": "text/markdown",
    ".py": "text/x-python",
    ".js": "text/javascript",
    ".ts": "text/typescript",
    ".jsx": "text/jsx",
    ".tsx": "text/tsx",
    ".css": "text/css",
    ".scss": "text/x-scss",
    ".less": "text/x-less",
    ".json": "application/json",
    ".xml": "text/xml",
    ".yaml": "text/x-yaml",
    ".yml": "text/x-yaml",
    ".toml": "text/x-toml",
    ".ini": "text/plain",
    ".cfg": "text/plain",
    ".env": "text/plain",
    ".log": "text/plain",
    ".rst": "text/x-rst",
    ".java": "text/x-java",
    ".c": "text/x-c",
    ".cpp": "text/x-c++src",
    ".h": "text/x-c",
    ".hpp": "text/x-c++hdr",
    ".go": "text/x-go",
    ".rs": "text/x-rust",
    ".rb": "text/x-ruby",
    ".php": "text/x-php",
    ".swift": "text/x-swift",
    ".kt": "text/x-kotlin",
    ".sh": "text/x-shellscript",
    ".bash": "text/x-shellscript",
    ".sql": "text/x-sql",
    ".r": "text/x-r",
    ".lua": "text/x-lua",
    ".pl": "text/x-perl",
    ".scala": "text/x-scala",
    ".geojson": "application/json",
};

const EXTENSION_REGEX = /(\.[a-z0-9]+)(?:\?|#|$)/i;
function inferMimeFromName(name: string): string | undefined {
    const match = EXTENSION_REGEX.exec(name);
    if (!match?.[1]) return undefined;
    return EXTENSION_TO_MIME[match[1].toLowerCase()] ?? mediaMimeFromName(name);
}

export async function POST(request: Request) {
    try {
        const ctx = await requireWorkspacePermission("documents.read");
        if (!ctx.success) return ctx.response;

        const companyId = ctx.data.companyId;

        // The read scope is part of the WHERE clause, so a restricted folder
        // the caller has no grant to never leaves the database. The settings
        // join says which of the visible documents are individually restricted
        // (the caller sees those only because a grant reaches them).
        const docs = await db
            .select({
                ...getTableColumns(document),
                restricted: documentSettings.restricted,
                currentVersionOcrProcessed: documentVersions.ocrProcessed,
                currentVersionOcrMetadata: documentVersions.ocrMetadata,
                currentVersionOcrJobId: documentVersions.ocrJobId,
            })
            .from(document)
            .leftJoin(documentSettings, eq(documentSettings.documentId, document.id))
            // Document-level OCR fields can still describe an older version.
            // Keep them for existing consumers; readiness follows only the pointer.
            .leftJoin(
                documentVersions,
                and(
                    eq(documentVersions.id, document.currentVersionId),
                    eq(documentVersions.documentId, document.id)
                )
            )
            .where(scopedDocumentWhere(companyId, await ctx.data.documentScope()));

        // Enrich with mimeType from file_uploads when document URL is /api/files/{id}
        // (so preview works for PDFs and other types when stored in DB and url has no extension)
        const fileIds = docs
            .map(d => {
                const m = FILE_API_ID_REGEX.exec(d.url);
                return m ? parseInt(m[1]!, 10) : null;
            })
            .filter((id): id is number => id !== null);
        const uniqueFileIds = [...new Set(fileIds)];

        let mimeByFileId: Record<number, string> = {};
        if (uniqueFileIds.length > 0) {
            const rows = await db
                .select({ id: fileUploads.id, mimeType: fileUploads.mimeType })
                .from(fileUploads)
                .where(inArray(fileUploads.id, uniqueFileIds));
            mimeByFileId = Object.fromEntries(rows.map(r => [r.id, r.mimeType]));
        }

        // Who else can see each one, what the caller may do with it, who
        // added it, and — for a file shared with them on its own — who shared
        // it: the rail's Workspace / Shared / Private sections and the faces
        // on each row (ADR-014). Read once for the whole list.
        const described = await describeDocumentAccess(
            companyId,
            await accessSubject(ctx.data),
            docs.map(doc => ({ id: Number(doc.id), category: doc.category })),
            ctx.data.authUserId
        );

        // Where each source that is not ready yet stands in the pipeline —
        // the rail's progress bar, and the job id a failure report carries.
        // Readiness follows the current version, as the rail's does.
        const pendingJobId = (doc: (typeof docs)[number]): string | null => {
            const versioned = doc.currentVersionId !== null;
            const processed = versioned ? doc.currentVersionOcrProcessed : doc.ocrProcessed;
            if (processed === true) return null;
            return versioned ? doc.currentVersionOcrJobId : doc.ocrJobId;
        };
        const [processing, externalLinks, publicLinks] = await Promise.all([
            loadSourceProcessing(
                companyId,
                docs.map(pendingJobId).filter((id): id is string => id !== null)
            ),
            // Where each one opens outside LaunchStack: its origin, or the
            // stored file at the address the preview loads.
            loadExternalLinkResolver(companyId, ctx.data.userPk),
            // Which ones anyone can open without signing in — the rail's
            // globe (ADR-016). One query for the list; none while the
            // workspace has public links off.
            documentIdsWithPublicLinks(
                companyId,
                docs.map(doc => Number(doc.id))
            ),
        ]);

        // Convert BigInt fields to numbers for JSON serialization; attach mimeType for viewer
        const serializedDocs = docs.map(doc => {
            const fileId = FILE_API_ID_REGEX.exec(doc.url)?.[1];
            const mimeFromFile = fileId ? mimeByFileId[parseInt(fileId, 10)] : undefined;
            const mimeType =
                doc.mimeType ??
                mimeFromFile ??
                inferMimeFromName(doc.title) ??
                inferMimeFromName(doc.url);
            const needsProxy =
                isPrivateBlobUrl(doc.url) || (isS3Storage() && doc.url.startsWith("http"));
            // The proxy answers with whatever version is current, and the
            // browser keeps it for an hour. Naming the version in the address
            // makes a new one (an edit, a Drive sync, an upload) a new URL:
            // the cache cannot hand back the old file, and an open preview
            // sees its address change and loads again.
            const url = needsProxy
                ? `/api/documents/${Number(doc.id)}/content${
                      doc.currentVersionId !== null ? `?v=${Number(doc.currentVersionId)}` : ""
                  }`
                : doc.url;

            return {
                ...doc,
                url,
                id: Number(doc.id),
                companyId: Number(doc.companyId),
                // currentVersionId is a nullable bigint from the versioning
                // schema — convert to number|null so JSON.stringify doesn't
                // choke on the raw BigInt.
                currentVersionId:
                    doc.currentVersionId !== null ? Number(doc.currentVersionId) : null,
                restricted: doc.restricted === true,
                publicLink: publicLinks.has(Number(doc.id)),
                access: described.access.get(Number(doc.id)) ?? null,
                addedBy: described.addedBy.get(Number(doc.id)) ?? null,
                processing: processing.get(pendingJobId(doc) ?? "") ?? null,
                externalLink: externalLinks.linkFor({
                    id: Number(doc.id),
                    ocrMetadata: doc.ocrMetadata,
                    fileUrl: url,
                }),
                ...(mimeType && { mimeType }),
            };
        });

        return NextResponse.json(serializedDocs, { status: 200 });
    } catch (error: unknown) {
        console.error("Error fetching documents:", error);
        return NextResponse.json(
            { error: requestTranslator(request, "sources.server.errors")("fetchDocumentsFailed") },
            { status: 500 }
        );
    }
}
