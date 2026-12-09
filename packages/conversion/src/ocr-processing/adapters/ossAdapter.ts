/**
 * OSS OCR Adapter — calls services/document-converter's `POST /convert`
 * (the ADR-004 consolidation of the old ocr-worker), which proxies
 * docling-serve and returns a typed EvidenceDocument.
 *
 * Honesty rules (ADR-004): `confidenceScore` is set ONLY when the
 * EvidenceDocument carries a provider-reported `confidence` ([0,1] scale,
 * kept as-is). The old fabricated worker constant (92) must not reappear.
 */

import { z } from "zod";

import type {
    OCRAdapter,
    OCRAdapterOptions,
    NormalizedDocument,
    PageContent,
    ExtractedTable,
    OCRProvider,
} from "../types";
import { escapeBlockMarkers } from "../../document-tree";
import { getOcrConfig } from "../config";
import { toConverterReachableUrl } from "../converter-url";

/** Wire schemaVersion of the frozen converter contract (packages/protocol). */
const SCHEMA_VERSION = 1;

// Docling on CPU can be slow on first run (model download + inference).
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * A /convert call that failed. `code` is the converter's typed error code
 * (`docling-not-configured`, `docling-failed`, `fetch-failed`, …), or
 * `converter-unreachable` when the service did not answer at all, so callers
 * can tell "this deployment has no Docling" from "this file is bad".
 */
export class DocumentConverterError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly code: string
    ) {
        super(message);
        this.name = "DocumentConverterError";
    }
}

/** The `error.code` of the converter's typed error envelope, if the body is one. */
function converterErrorCode(body: string): string {
    try {
        const code = (JSON.parse(body) as { error?: { code?: unknown } }).error?.code;
        return typeof code === "string" ? code : "unknown";
    } catch {
        return "unknown";
    }
}

/**
 * Local mirror of the frozen EvidenceDocument wire schema
 * (packages/protocol/src/evidence-document.ts), validated on receipt.
 */
const layoutBlockSchema = z.object({
    type: z.enum([
        "heading",
        "paragraph",
        "list",
        "table",
        "figure",
        "caption",
        "code",
        "header",
        "footer",
        "footnote",
        "other",
    ]),
    text: z.string(),
    confidence: z.number().min(0).max(1).optional(),
});

const evidencePageSchema = z.object({
    pageNumber: z.number().int().positive(),
    text: z.string(),
    blocks: z.array(layoutBlockSchema).optional(),
});

const evidenceDocumentSchema = z.object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    provider: z.string().min(1),
    source: z.object({
        filename: z.string().optional(),
        mimeType: z.string().optional(),
        pageCount: z.number().int().nonnegative().optional(),
    }),
    /** Provider-reported document-level confidence in [0,1], when available. */
    confidence: z.number().min(0).max(1).optional(),
    pages: z.array(evidencePageSchema),
    markdown: z.string().optional(),
    warnings: z.array(z.string()),
});

type EvidenceDocument = z.infer<typeof evidenceDocumentSchema>;

/** A markdown-table-separator cell: `---`, `:---`, `---:`, `:---:`. */
const SEPARATOR_CELL = /^:?-+:?$/;

/**
 * Parse a markdown pipe table (the `text` of a "table" layout block) into the
 * ExtractedTable shape downstream chunking reads: `rows` (headers included,
 * separator row dropped), `markdown`, `rowCount`, `columnCount`.
 */
export function parseMarkdownTable(markdown: string): ExtractedTable {
    const rows: string[][] = [];
    for (const rawLine of markdown.split("\n")) {
        const line = rawLine.trim();
        if (line.length < 2 || !line.startsWith("|") || !line.endsWith("|")) {
            continue;
        }
        const cells = line
            .slice(1, -1)
            .split("|")
            .map(cell => cell.trim());
        if (cells.length > 0 && cells.every(cell => SEPARATOR_CELL.test(cell))) {
            continue; // alignment separator row, not data
        }
        rows.push(cells);
    }

    return {
        rows,
        markdown,
        rowCount: rows.length,
        columnCount: rows.reduce((max, row) => Math.max(max, row.length), 0),
    };
}

/** A heading line as the converter recognises one, after trimming. */
const HEADING_LINE = /^(#{1,6})\s+/;
/** A line that opens (or closes) a fenced code block, as the chunker reads one. */
const FENCE_LINE = /^\s*(```|~~~)/;

/** A line the converter made a heading block from. */
interface HeadingSource {
    /** The page's line as written. */
    line: string;
    level: number;
    /**
     * False for a `#` line that Markdown reads as code: inside a fenced block,
     * or indented four columns or more.
     */
    isHeading: boolean;
    inFence: boolean;
}

/** Columns of leading whitespace, a tab running to the next multiple of four. */
function indentWidth(line: string): number {
    let width = 0;
    for (const char of line) {
        if (char === " ") width += 1;
        else if (char === "\t") width += 4 - (width % 4);
        else break;
    }
    return width;
}

/**
 * The lines behind a page's heading blocks, in order. The converter keeps a
 * heading block's words but drops its `#`s, and it reads every `#` line as a
 * heading, a `# comment` in a code listing included. The page's own Markdown
 * still has the line, and its blocks are parsed from those same lines (table
 * rows first), so the n-th heading block is the n-th heading line.
 */
function headingSources(pageText: string): HeadingSource[] {
    const sources: HeadingSource[] = [];
    let fence: string | undefined;
    for (const line of pageText.split("\n")) {
        const stripped = line.trim();
        if (stripped.length > 1 && stripped.startsWith("|") && stripped.endsWith("|")) continue;
        const marker = HEADING_LINE.exec(stripped)?.[1];
        if (marker) {
            const inFence = fence !== undefined;
            sources.push({
                line,
                level: marker.length,
                isHeading: !inFence && indentWidth(line) <= 3,
                inFence,
            });
            continue;
        }
        if (fence !== undefined) {
            if (stripped.startsWith(fence)) fence = undefined;
        } else {
            fence = FENCE_LINE.exec(line)?.[1];
        }
    }
    return sources;
}

/**
 * A heading block as Markdown: a heading at its level again, so the chunker
 * can name the section a chunk is in. A `#` line that is code stays code:
 * inside a fence it is kept as written, and an indented one is escaped so it
 * stays a line of text.
 */
function headingBlockToMarkdown(title: string, source: HeadingSource | undefined): string {
    if (source && !source.isHeading) {
        return source.inFence ? source.line : escapeBlockMarkers(source.line.trim());
    }
    if (!title) return "";
    return `${"#".repeat(source?.level ?? 2)} ${title}`;
}

/**
 * Map the converter's EvidenceDocument into the adapter's internal
 * NormalizedDocument shape: per-page textBlocks (non-table blocks, or the
 * page's full text when no blocks were supplied) and tables parsed from
 * "table" layout blocks. A heading block goes back to being a Markdown
 * heading at its level, so the chunker can name the section a chunk is in,
 * unless its line is code (see headingBlockToMarkdown).
 */
function evidenceToNormalizedDocument(
    evidence: EvidenceDocument,
    processingTimeMs: number
): NormalizedDocument {
    const pages: PageContent[] = evidence.pages.map(page => {
        const blocks = page.blocks ?? [];
        const tables = blocks
            .filter(block => block.type === "table")
            .map(block => parseMarkdownTable(block.text));
        const sources = headingSources(page.text);
        let headingIndex = 0;
        const textBlocks =
            blocks.length > 0
                ? blocks
                      .filter(block => block.type !== "table")
                      .map(block =>
                          block.type === "heading"
                              ? headingBlockToMarkdown(block.text.trim(), sources[headingIndex++])
                              : block.text
                      )
                      .filter(text => text.trim().length > 0)
                : page.text.trim().length > 0
                  ? [page.text]
                  : [];

        return { pageNumber: page.pageNumber, textBlocks, tables };
    });

    return {
        pages,
        metadata: {
            totalPages: evidence.source.pageCount ?? pages.length,
            provider: "DOCLING",
            processingTimeMs,
            // Provider-reported [0,1] confidence only; absent stays absent.
            ...(evidence.confidence !== undefined ? { confidenceScore: evidence.confidence } : {}),
        },
    };
}

class OssOCRAdapter implements OCRAdapter {
    private readonly converterUrl?: string;
    private readonly apiKey: string;
    private readonly timeoutMs: number;

    constructor(converterUrl?: string, timeoutMs?: number) {
        const converter = getOcrConfig().converter;
        this.converterUrl = (converterUrl ?? converter?.url)?.replace(/\/+$/, "");
        this.apiKey = converter?.apiKey ?? "";
        this.timeoutMs = timeoutMs ?? DEFAULT_TIMEOUT_MS;
    }

    getProviderName(): OCRProvider {
        return "DOCLING";
    }

    async uploadDocument(
        documentUrl: string,
        _options?: OCRAdapterOptions
    ): Promise<NormalizedDocument> {
        if (!this.converterUrl) {
            throw new Error(
                "Document converter not configured: set DOCUMENT_CONVERTER_URL (and " +
                    "DOCUMENT_CONVERTER_API_KEY) to reach services/document-converter (ADR-004)."
            );
        }

        const startTime = Date.now();
        // Minted here rather than by the caller: the token is short-lived, so it
        // has to be created on the way into this fetch and not reused by a later
        // retry or a second pass over the same document.
        const absoluteUrl = toConverterReachableUrl(documentUrl);
        const filename = documentUrl.split("/").pop()?.split("?")[0];

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);

        let response: Response;
        try {
            response = await fetch(`${this.converterUrl}/convert`, {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "x-api-key": this.apiKey,
                },
                body: JSON.stringify({
                    schemaVersion: SCHEMA_VERSION,
                    url: absoluteUrl,
                    ...(filename ? { filename } : {}),
                }),
                signal: controller.signal,
            });
        } catch (err) {
            clearTimeout(timer);
            throw new DocumentConverterError(
                `Document converter unreachable at ${this.converterUrl}: ${(err as Error).message}`,
                0,
                "converter-unreachable"
            );
        }
        clearTimeout(timer);

        if (!response.ok) {
            const body = await response.text().catch(() => "");
            throw new DocumentConverterError(
                `Document converter /convert failed: ${response.status} ${response.statusText} — ${body.slice(0, 500)}`,
                response.status,
                converterErrorCode(body)
            );
        }

        const evidence = evidenceDocumentSchema.parse(await response.json());
        for (const warning of evidence.warnings) {
            console.warn(`[OssOCRAdapter] converter warning: ${warning}`);
        }

        return evidenceToNormalizedDocument(evidence, Date.now() - startTime);
    }

    async extractPage(documentUrl: string, pageNumber: number): Promise<PageContent> {
        const doc = await this.uploadDocument(documentUrl);
        const page = doc.pages.find(p => p.pageNumber === pageNumber);
        if (!page) throw new Error(`Page ${pageNumber} not found in document`);
        return page;
    }
}

export function createDoclingAdapter(converterUrl?: string): OssOCRAdapter {
    return new OssOCRAdapter(converterUrl);
}

export { OssOCRAdapter };
