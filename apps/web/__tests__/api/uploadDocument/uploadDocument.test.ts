import type * as MockRequireWorkspaceContext from "../../helpers/mock-require-workspace-context";
import type * as Validation from "~/lib/validation";

import { POST } from "~/app/api/uploadDocument/route";
import { validateRequestBody } from "~/lib/validation";
import type { WorkspaceContext } from "~/lib/require-workspace-context";
import {
    processDocumentUpload,
    type DocumentUploadResult,
} from "~/server/services/document-upload";
import { FolderError } from "~/server/folders";
import { prepareUploadPlacement } from "~/server/workspace/upload-placement";
import { UploadAuthorizationError } from "~/server/services/internal-file-ref";
import { TranscriptionError } from "@launchstack/conversion";

import {
    makeWorkspaceContext,
    type WorkspaceContextOverrides,
} from "../../helpers/workspace-context";

const mockRequireWorkspaceContext = jest.fn();

jest.mock("~/lib/require-workspace-context", () =>
    jest
        .requireActual<
            typeof MockRequireWorkspaceContext
        >("../../helpers/mock-require-workspace-context")
        .workspaceContextModuleMock(() => mockRequireWorkspaceContext())
);

jest.mock("~/server/workspace/upload-placement", () => ({
    prepareUploadPlacement: jest.fn(),
}));

jest.mock("~/lib/validation", () => {
    const actual = jest.requireActual("~/lib/validation");
    return {
        ...actual,
        validateRequestBody: jest.fn(),
    };
});

jest.mock("~/lib/rate-limit-middleware", () => ({
    withRateLimit: (_request: Request, _config: unknown, handler: () => Promise<Response>) =>
        handler(),
}));

jest.mock("~/lib/rate-limiter", () => ({
    RateLimitPresets: { strict: {} },
}));

jest.mock("~/server/db", () => ({
    db: {
        select: jest.fn(),
    },
}));

jest.mock("~/server/engine", () => ({
    getEngine: jest.fn().mockReturnValue({}),
}));

jest.mock("~/server/services/document-upload", () => ({
    processDocumentUpload: jest.fn(),
}));

type UploadResult = DocumentUploadResult;

const processDocumentUploadMock = processDocumentUpload as jest.MockedFunction<
    typeof processDocumentUpload
>;

const preparePlacement = jest.mocked(prepareUploadPlacement);
const placement = { beforeInsert: jest.fn(), afterInsert: jest.fn() };

function mockAuthenticatedContext(overrides?: WorkspaceContextOverrides): WorkspaceContext {
    const data = makeWorkspaceContext({ authUserId: "user-1", ...overrides });
    mockRequireWorkspaceContext.mockResolvedValue({ success: true, data });
    return data;
}

function mockUnauthenticated() {
    mockRequireWorkspaceContext.mockResolvedValue({
        success: false,
        response: new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
        }),
    });
}

function mockValidRequest(data: Record<string, unknown>) {
    (validateRequestBody as jest.Mock).mockResolvedValue({
        success: true,
        data,
    });
}

function requestFor(body: Record<string, unknown>) {
    return new Request("http://localhost/api/uploadDocument", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
}

function mockUploadResult(overrides: Partial<UploadResult> = {}): UploadResult {
    return {
        jobId: "ocr-test-job",
        eventIds: ["event-1"],
        storageType: "s3",
        document: {
            id: 42,
            url: "https://example.com/doc.pdf",
            title: "Example Document",
            category: "contracts",
        },
        createdDocuments: [
            {
                id: 42,
                url: "https://example.com/doc.pdf",
                title: "Example Document",
                category: "contracts",
            },
        ],
        resolvedDocumentUrl: "https://example.com/doc.pdf",
        ...overrides,
    };
}

describe("POST /api/uploadDocument", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        preparePlacement.mockResolvedValue(placement);
    });

    it("records a Claude artifact so the viewer renders it in a sandbox", async () => {
        mockAuthenticatedContext({ role: "member" });
        const body = {
            documentName: "Revenue dashboard",
            documentUrl: "/api/files/9",
            category: "Unfiled",
            mimeType: "text/html",
            originalFilename: "Revenue-dashboard.html",
            artifact: { artifactType: "html", sourceUrl: "https://claude.ai/share/abc" },
        };
        mockValidRequest(body);
        processDocumentUploadMock.mockResolvedValue(mockUploadResult());

        const response = await POST(requestFor(body));

        expect(response.status).toBe(202);
        const call = processDocumentUploadMock.mock.calls[0]![0];
        expect(call.ocrMetadata).toMatchObject({
            kind: "claude-artifact",
            artifactType: "html",
            sourceUrl: "https://claude.ai/share/abc",
        });
        expect(call.documentName).toBe("Revenue dashboard");
    });

    it("hands the uploader’s placement policy to the document transaction", async () => {
        const ctx = mockAuthenticatedContext({ role: "member" });
        const body = { documentName: "Plan", documentUrl: "/api/files/3" };
        mockValidRequest(body);
        const result = mockUploadResult();
        processDocumentUploadMock.mockResolvedValue(result);

        const response = await POST(requestFor(body));

        expect(response.status).toBe(202);
        expect(preparePlacement).toHaveBeenCalledWith(ctx, undefined, {});
        const beforeInsert = processDocumentUploadMock.mock.calls[0]![0].intake?.beforeInsert;
        expect(beforeInsert).toEqual(expect.any(Function));
        const tx = {} as Parameters<NonNullable<typeof beforeInsert>>[0];
        await beforeInsert?.(tx, ["upload:/api/files/3"]);
        expect(placement.beforeInsert).toHaveBeenCalledWith(tx, ["upload:/api/files/3"]);
    });

    it("leaves an ordinary upload unmarked", async () => {
        mockAuthenticatedContext({ role: "member" });
        const body = { documentName: "Plan", documentUrl: "/api/files/3", category: "Unfiled" };
        mockValidRequest(body);
        processDocumentUploadMock.mockResolvedValue(mockUploadResult());

        await POST(requestFor(body));

        expect(processDocumentUploadMock.mock.calls[0]![0].ocrMetadata).toBeUndefined();
    });

    it("refuses an artifact whose link to the original is not http(s)", async () => {
        mockAuthenticatedContext({ role: "member" });
        // The real validator, for once: this is the schema's job.
        (validateRequestBody as jest.Mock).mockImplementationOnce(
            jest.requireActual<typeof Validation>("~/lib/validation").validateRequestBody
        );

        const response = await POST(
            requestFor({
                documentName: "Sneaky",
                documentUrl: "/api/files/4",
                artifact: { artifactType: "html", sourceUrl: "javascript:alert(1)" },
            })
        );

        expect(response.status).toBe(400);
        expect(processDocumentUploadMock).not.toHaveBeenCalled();
    });

    it("returns 403 for a viewer (no documents.upload)", async () => {
        mockAuthenticatedContext({ role: "viewer" });

        const response = await POST(
            requestFor({
                documentName: "Example Document",
                documentUrl: "https://example.com/doc.pdf",
            })
        );
        const json = await response.json();

        expect(response.status).toBe(403);
        expect(json.permission).toBe("documents.upload");
        expect(processDocumentUploadMock).not.toHaveBeenCalled();
    });

    it("refuses a restricted folder the member has no edit grant for", async () => {
        const ctx = mockAuthenticatedContext({ role: "member" });
        const body = {
            documentName: "Board pack",
            documentUrl: "https://example.com/board.pdf",
            category: "Board",
        };
        mockValidRequest(body);
        preparePlacement.mockRejectedValueOnce(
            new FolderError("forbidden", 403, { key: "sources.server.errors.folderEditDenied" })
        );

        const response = await POST(requestFor(body));
        const json = await response.json();

        expect(response.status).toBe(403);
        expect(json.error).toBe("You do not have edit access to this folder.");
        expect(preparePlacement).toHaveBeenCalledWith(ctx, "Board", {});
        expect(processDocumentUploadMock).not.toHaveBeenCalled();
    });

    it("lets a member with an edit grant upload into a restricted folder", async () => {
        mockAuthenticatedContext({ role: "member" });
        const body = {
            documentName: "Board pack",
            documentUrl: "https://example.com/board.pdf",
            category: "Board",
        };
        mockValidRequest(body);
        preparePlacement.mockResolvedValue(placement);
        processDocumentUploadMock.mockResolvedValue(mockUploadResult());

        const response = await POST(requestFor(body));

        expect(response.status).toBe(202);
        expect(processDocumentUploadMock).toHaveBeenCalled();
    });

    it("uploads and processes a document successfully", async () => {
        const ctx = mockAuthenticatedContext();
        const body = {
            documentName: "Example Document",
            documentUrl: "https://example.com/doc.pdf",
            category: "contracts",
        };
        mockValidRequest(body);

        const uploadResult = mockUploadResult({
            jobId: "ocr-test-job-123",
            eventIds: ["event-1", "event-2"],
            document: {
                id: 42,
                url: body.documentUrl,
                title: body.documentName,
                category: body.category,
            },
        });
        processDocumentUploadMock.mockResolvedValue(uploadResult);

        const response = await POST(requestFor(body));
        const json = await response.json();

        expect(response.status).toBe(202);
        expect(json).toMatchObject({
            success: true,
            jobId: uploadResult.jobId,
            eventIds: uploadResult.eventIds,
            message: "Document processing started",
            storageType: "s3",
            document: uploadResult.document,
        });
        expect(processDocumentUploadMock).toHaveBeenCalledWith(
            expect.objectContaining({
                user: { userId: ctx.authUserId, companyId: ctx.companyId },
                documentName: body.documentName,
                rawDocumentUrl: body.documentUrl,
                category: body.category,
                creationKey: `upload:${body.documentUrl}`,
                requestUrl: "http://localhost/api/uploadDocument",
            })
        );
    });

    it("handles document with preferred provider", async () => {
        const ctx = mockAuthenticatedContext({ companyId: BigInt(9) });
        const body = {
            documentName: "Example Document",
            documentUrl: "https://example.com/doc.pdf",
            category: "policies",
            preferredProvider: "azure",
        };
        mockValidRequest(body);
        processDocumentUploadMock.mockResolvedValue(
            mockUploadResult({
                jobId: "ocr-test-job-456",
                eventIds: ["event-3"],
                document: {
                    id: 77,
                    url: body.documentUrl,
                    title: body.documentName,
                    category: body.category,
                },
            })
        );

        const response = await POST(requestFor(body));
        const json = await response.json();

        expect(response.status).toBe(202);
        expect(json).toMatchObject({
            success: true,
            jobId: "ocr-test-job-456",
            eventIds: ["event-3"],
            message: "Document processing started",
        });
        expect(processDocumentUploadMock).toHaveBeenCalledWith(
            expect.objectContaining({
                user: { userId: ctx.authUserId, companyId: ctx.companyId },
                preferredProvider: "azure",
                creationKey: `upload:${body.documentUrl}`,
            })
        );
    });

    it("returns 500 when document processing fails", async () => {
        const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
        const ctx = mockAuthenticatedContext({ companyId: BigInt(7) });
        const body = {
            documentName: "Broken Document",
            documentUrl: "https://example.com/broken.pdf",
            category: "finance",
        };
        const processingError = new Error("Inngest API Error: 401 Event key not found");

        try {
            mockValidRequest(body);
            processDocumentUploadMock.mockRejectedValue(processingError);

            const response = await POST(requestFor(body));
            const json = await response.json();

            expect(response.status).toBe(500);
            expect(json.error).toBe("Failed to start document processing");
            expect(processDocumentUploadMock).toHaveBeenCalledWith(
                expect.objectContaining({
                    user: { userId: ctx.authUserId, companyId: ctx.companyId },
                    creationKey: `upload:${body.documentUrl}`,
                })
            );
            expect(consoleErrorSpy).toHaveBeenCalledWith(
                expect.stringContaining("Error triggering document processing"),
                processingError
            );
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });

    it("says why a recording could not be transcribed instead of a generic 500", async () => {
        const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
        mockAuthenticatedContext({ companyId: BigInt(7) });
        const body = {
            documentName: "oct_15_3_pm_HT.m4a",
            documentUrl: "https://files.test/oct_15_3_pm_HT.m4a",
            mimeType: "audio/x-m4a",
        };

        try {
            mockValidRequest(body);
            processDocumentUploadMock.mockRejectedValue(
                new TranscriptionError(
                    "Gemini transcription failed (429): Resource exhausted",
                    "The transcription service is busy (rate limit). Try again in a minute.",
                    502
                )
            );

            const response = await POST(requestFor(body));
            const json = await response.json();

            expect(response.status).toBe(502);
            expect(json).toEqual({
                error: "The transcription service is busy (rate limit). Try again in a minute.",
                code: "transcription_failed",
            });
            expect(placement.afterInsert).not.toHaveBeenCalled();
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });

    it("returns 401 when workspace context fails (unauthenticated)", async () => {
        mockUnauthenticated();

        const response = await POST(
            requestFor({
                documentName: "Example Document",
                documentUrl: "https://example.com/doc.pdf",
            })
        );
        const json = await response.json();

        expect(response.status).toBe(401);
        expect(json.error).toBe("Unauthorized");
        expect(validateRequestBody).not.toHaveBeenCalled();
        expect(processDocumentUploadMock).not.toHaveBeenCalled();
    });

    // Declaring s3 storage used to keep a foreign /api/files path intact all the
    // way to the OCR token signer. The service throws UploadAuthorizationError;
    // the route must surface that status instead of a generic 500.
    it("maps UploadAuthorizationError for a foreign internal file", async () => {
        mockAuthenticatedContext({ companyId: BigInt(5) });
        const body = {
            documentName: "Someone else's file",
            documentUrl: "/api/files/123",
            storageType: "s3",
        };
        mockValidRequest(body);
        processDocumentUploadMock.mockRejectedValue(
            new UploadAuthorizationError("File not found in this workspace", 404)
        );

        const response = await POST(requestFor(body));
        const json = await response.json();

        expect(response.status).toBe(404);
        expect(json.error).toBe("File not found in this workspace");
        expect(processDocumentUploadMock).toHaveBeenCalledWith(
            expect.objectContaining({
                user: { userId: "user-1", companyId: BigInt(5) },
                rawDocumentUrl: body.documentUrl,
                explicitStorageType: "s3",
                creationKey: `upload:${body.documentUrl}`,
            })
        );
    });

    it("accepts an internal file id scoped to the active workspace", async () => {
        const ctx = mockAuthenticatedContext({ companyId: BigInt(5) });
        const body = {
            documentName: "Our file",
            documentUrl: "/api/files/123",
        };
        mockValidRequest(body);
        processDocumentUploadMock.mockResolvedValue(
            mockUploadResult({
                jobId: "job-1",
                eventIds: [],
                document: {
                    id: 5,
                    url: body.documentUrl,
                    title: body.documentName,
                    category: "Unfiled",
                },
                resolvedDocumentUrl: "http://localhost/api/files/123",
            })
        );

        const response = await POST(requestFor(body));
        const json = await response.json();

        expect(response.status).toBe(202);
        expect(json.success).toBe(true);
        expect(processDocumentUploadMock).toHaveBeenCalledWith(
            expect.objectContaining({
                user: { userId: ctx.authUserId, companyId: ctx.companyId },
                rawDocumentUrl: body.documentUrl,
                creationKey: `upload:${body.documentUrl}`,
            })
        );
    });

    it("maps UploadAuthorizationError when OSS signing is unavailable", async () => {
        mockAuthenticatedContext({ companyId: BigInt(5) });
        const body = {
            documentName: "Needs OSS signing",
            documentUrl: "/api/files/123",
            preferredProvider: "DOCLING",
        };
        mockValidRequest(body);
        processDocumentUploadMock.mockRejectedValue(
            new UploadAuthorizationError(
                "FILE_ACCESS_TOKEN_SECRET is not configured; the OCR worker cannot read database-backed documents.",
                503
            )
        );

        const response = await POST(requestFor(body));
        const json = await response.json();

        expect(response.status).toBe(503);
        expect(json.error).toMatch(/FILE_ACCESS_TOKEN_SECRET/);
        expect(processDocumentUploadMock).toHaveBeenCalledWith(
            expect.objectContaining({
                user: { userId: "user-1", companyId: BigInt(5) },
                preferredProvider: "DOCLING",
                creationKey: `upload:${body.documentUrl}`,
            })
        );
    });

    it("returns validation response when request body is invalid", async () => {
        mockAuthenticatedContext();

        const validationResponse = new Response(JSON.stringify({ error: "Invalid request" }), {
            status: 400,
        });
        (validateRequestBody as jest.Mock).mockResolvedValue({
            success: false,
            response: validationResponse,
        });

        const response = await POST(requestFor({}));
        const json = await response.json();

        expect(response.status).toBe(400);
        expect(json).toEqual({ error: "Invalid request" });
        expect(processDocumentUploadMock).not.toHaveBeenCalled();
    });
});
