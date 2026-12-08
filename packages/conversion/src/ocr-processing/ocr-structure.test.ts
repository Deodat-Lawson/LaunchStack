/**
 * OCR'd documents get their sections from real headings, never from a body
 * line that only looks like one.
 *
 * The tree chunker names each chunk's section from the Markdown headings
 * above it. Azure Document Intelligence, Docling and a PDF's text layer used
 * to hand it no headings at all, so a whole book was one section, and a code
 * listing's `# SPARQL` comment parsed as an H1: every chunk after it was
 * filed under "SPARQL". Each test runs the real adapter (its service faked)
 * and then the real chunker.
 */
import { configureStorage } from "@launchstack/runtime";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAzureAdapter } from "./adapters/azureAdapter";
import { createDoclingAdapter } from "./adapters/ossAdapter";
import { chunkDocument, quotableText, stripContextHeader } from "./chunker";
import { configureOcr } from "./config";
import { processNativePDF, visualDescriptionBlock } from "./processor";
import type { DocumentChunk, PageContent } from "./types";

const CFG = { parentMaxTokens: 200, childMaxTokens: 60, overlapTokens: 10 };
const FILLER = "The log keeps every write in order and the replicas follow it. ";

function allChunks(chunks: DocumentChunk[]): DocumentChunk[] {
    return [...chunks, ...chunks.flatMap(chunk => chunk.children ?? [])];
}

/** The folio a chunk's own text starts on: the first one its body names. */
function firstFolio(chunk: DocumentChunk): number {
    const body = stripContextHeader(chunk.content, chunk.metadata);
    return Number(/Folio (\d+)/.exec(body)?.[1] ?? Number.NaN);
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("a book read by Azure Document Intelligence", () => {
    const RUNNING_HEAD = "Running head of the example guide";

    const paragraph = (pageNumber: number, content: string, role?: string) => ({
        content,
        ...(role ? { role } : {}),
        boundingRegions: [{ pageNumber, boundingBox: [] }],
        spans: [],
    });

    /** Six pages: a title, two chapters, a code listing on page 2, furniture on every page. */
    function fakeBook() {
        const paragraphs: ReturnType<typeof paragraph>[] = [];
        for (let folio = 1; folio <= 6; folio++) {
            paragraphs.push(paragraph(folio, RUNNING_HEAD, "pageHeader"));
            if (folio === 1) {
                paragraphs.push(paragraph(1, "Example Field Guide", "title"));
                paragraphs.push(paragraph(1, "Chapter One", "sectionHeading"));
            }
            if (folio === 4) paragraphs.push(paragraph(4, "Chapter Two", "sectionHeading"));
            for (let p = 1; p <= 2; p++) {
                paragraphs.push(paragraph(folio, `Folio ${folio} paragraph ${p}. ${FILLER}`));
            }
            if (folio === 2) {
                paragraphs.push(paragraph(2, "Folio 2 listing: PREFIX ex: <http://example.test/>"));
                paragraphs.push(paragraph(2, "# SPARQL"));
                paragraphs.push(paragraph(2, "SELECT ?s WHERE { ?s ?p ?o }"));
            }
            paragraphs.push(paragraph(folio, String(folio), "pageNumber"));
        }
        return {
            pages: Array.from({ length: 6 }, (_, i) => ({ pageNumber: i + 1, spans: [] })),
            paragraphs,
        };
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, "log").mockImplementation(() => undefined);
        configureStorage({
            provider: "test",
            upload: vi.fn(),
            download: vi.fn(
                async () =>
                    new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } })
            ),
        });
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init?: RequestInit) =>
                init?.method === "POST"
                    ? new Response(null, {
                          status: 202,
                          headers: { "Operation-Location": "https://azure.test/op/1" },
                      })
                    : Response.json({ status: "succeeded", analyzeResult: fakeBook() })
            )
        );
    });

    afterEach(() => vi.useRealTimers());

    async function chunkTheBook(): Promise<DocumentChunk[]> {
        const pending = createAzureAdapter("https://azure.test", "test-key").uploadDocument(
            "https://files.test/guide.pdf"
        );
        await vi.advanceTimersByTimeAsync(2000);
        const { pages } = await pending;
        return chunkDocument(pages, { ...CFG, documentTitle: "Example Field Guide" });
    }

    it("never files a chunk under a code comment", async () => {
        const chunks = await chunkTheBook();

        const underComment = allChunks(chunks).filter(chunk =>
            chunk.metadata.ancestors?.includes("SPARQL")
        );
        expect(underComment).toEqual([]);
    });

    it("files each chunk under the chapter its text is in", async () => {
        const chunks = allChunks(await chunkTheBook());

        expect(chunks.length).toBeGreaterThan(6);
        for (const chunk of chunks) {
            const chapter = firstFolio(chunk) >= 4 ? "Chapter Two" : "Chapter One";
            expect(chunk.metadata.ancestors).toEqual(["Example Field Guide", chapter]);
            expect(chunk.content.startsWith(`Example Field Guide › ${chapter}\n\n`)).toBe(true);
        }
    });

    it("keeps the comment as text a citation can quote, and leaves page furniture out", async () => {
        const chunks = allChunks(await chunkTheBook());

        const listing = chunks.find(chunk => chunk.content.includes("SELECT ?s"))!;
        expect(listing.content).toContain("\\# SPARQL\nSELECT ?s WHERE { ?s ?p ?o }");
        expect(quotableText(listing.content)).toContain("# SPARQL\nSELECT ?s WHERE");
        expect(quotableText(listing.content)).not.toContain("\\#");

        for (const chunk of chunks) {
            expect(chunk.content).not.toContain(RUNNING_HEAD);
            expect(stripContextHeader(chunk.content, chunk.metadata)).not.toMatch(/^\d+$/m);
        }
    });
});

describe("a PDF read from its own text layer", () => {
    const BOOK_URL = "https://files.test/listing.pdf";

    async function makePdf(pages: string[][]): Promise<Uint8Array> {
        const doc = await PDFDocument.create();
        const font = await doc.embedFont(StandardFonts.Helvetica);
        for (const lines of pages) {
            const page = doc.addPage([500, 300]);
            lines.forEach((line, i) =>
                page.drawText(line, { x: 40, y: 250 - i * 16, size: 11, font })
            );
        }
        return doc.save();
    }

    beforeEach(() => {
        vi.spyOn(console, "log").mockImplementation(() => undefined);
    });

    it("does not read a page that opens with # as a heading", async () => {
        const pdf = await makePdf([
            [
                "Folio 1 opens the example listing with a few words of prose,",
                "enough to fill one retrieval chunk of its own.",
                "It says nothing else of note.",
            ],
            [
                "# SPARQL",
                "SELECT ?s WHERE { ?s ?p ?o }",
                "Folio 2 closes the listing and explains what the query",
                "returns, in a sentence or two of plain prose.",
            ],
            [
                "Folio 3 is plain prose after the listing, long enough",
                "to be a chunk of its own and not merge with the page",
                "before it. Nothing more.",
            ],
        ]);
        configureStorage({
            provider: "test",
            upload: vi.fn(),
            download: vi.fn(
                async () =>
                    new Response(Buffer.from(pdf), {
                        headers: { "content-type": "application/pdf" },
                    })
            ),
        });

        const { pages } = await processNativePDF(BOOK_URL);
        expect(pages[1]!.textBlocks[0]).toMatch(/^\\# SPARQL/);

        const chunks = await chunkDocument(pages, { ...CFG, documentTitle: "Example listing" });
        for (const chunk of allChunks(chunks)) expect(chunk.metadata.ancestors).toEqual([]);

        // Page 2's words are still a chunk on page 2, not a breadcrumb over page 3.
        const children = chunks.flatMap(chunk => chunk.children ?? []);
        expect(children.map(firstFolio)).toEqual([1, 2, 3]);
        expect(children.map(child => child.metadata.pageNumber)).toEqual([1, 2, 3]);
        expect(children[1]!.content).toMatch(/\\# SPARQL +SELECT \?s WHERE/);
        expect(quotableText(children[1]!.content)).toMatch(/^# SPARQL +SELECT/m);
    });
});

describe("a document read by Docling through the document converter", () => {
    /** What services/document-converter returns: each page's Markdown and its blocks. */
    function evidence() {
        const page1 = [
            "# Example Field Guide",
            "",
            "## Chapter One",
            "",
            `Folio 1 paragraph 1. ${FILLER}`,
            "",
            "### Section One A",
            "",
            `Folio 1 paragraph 2. ${FILLER}`,
        ].join("\n");
        const page2 = [
            "## Chapter Two",
            "",
            `Folio 2 paragraph 1. ${FILLER}`,
            "",
            "| # | Name |",
            "| --- | --- |",
            "| 1 | Example |",
        ].join("\n");
        return {
            schemaVersion: 1,
            provider: "docling",
            source: { pageCount: 2 },
            pages: [
                {
                    pageNumber: 1,
                    text: page1,
                    blocks: [
                        { type: "heading", text: "Example Field Guide" },
                        { type: "heading", text: "Chapter One" },
                        { type: "paragraph", text: `Folio 1 paragraph 1. ${FILLER}`.trim() },
                        { type: "heading", text: "Section One A" },
                        { type: "paragraph", text: `Folio 1 paragraph 2. ${FILLER}`.trim() },
                    ],
                },
                {
                    pageNumber: 2,
                    text: page2,
                    blocks: [
                        { type: "heading", text: "Chapter Two" },
                        { type: "paragraph", text: `Folio 2 paragraph 1. ${FILLER}`.trim() },
                        { type: "table", text: "| # | Name |\n| --- | --- |\n| 1 | Example |" },
                    ],
                },
            ],
            markdown: `${page1}\n<!-- page break -->\n${page2}`,
            warnings: [],
        };
    }

    beforeEach(() => {
        configureOcr({ converter: { url: "http://converter.test", apiKey: "k" } });
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => Response.json(evidence()))
        );
    });

    afterEach(() => configureOcr({}));

    it("hands the chunker each heading at its level", async () => {
        const { pages } = await createDoclingAdapter().uploadDocument(
            "https://files.test/guide.pdf"
        );

        expect(pages.map(page => page.textBlocks.map(block => block.slice(0, 22)))).toEqual([
            [
                "# Example Field Guide",
                "## Chapter One",
                "Folio 1 paragraph 1. T",
                "### Section One A",
                "Folio 1 paragraph 2. T",
            ],
            ["## Chapter Two", "Folio 2 paragraph 1. T"],
        ]);
        expect(pages[1]!.tables).toHaveLength(1);

        // Tables are chunked on their own; only the text's structure is under test.
        const textOnly: PageContent[] = pages.map(page => ({ ...page, tables: [] }));
        const chunks = allChunks(
            await chunkDocument(textOnly, { ...CFG, documentTitle: "Example Field Guide" })
        );
        const ancestorsOf = (needle: string) =>
            chunks.find(chunk => chunk.content.includes(needle))?.metadata.ancestors;
        expect(ancestorsOf("Folio 1 paragraph 1")).toEqual(["Example Field Guide", "Chapter One"]);
        expect(ancestorsOf("Folio 1 paragraph 2")).toEqual([
            "Example Field Guide",
            "Chapter One",
            "Section One A",
        ]);
        expect(ancestorsOf("Folio 2 paragraph 1")).toEqual(["Example Field Guide", "Chapter Two"]);
    });
});

describe("a Docling page whose code listing has # lines", () => {
    /** The converter reads every `#` line as a heading, a comment in code included. */
    function evidence() {
        const text = [
            "# Example Field Guide",
            "",
            "```python",
            "def handler():",
            "    # inside a fence",
            "    return 1",
            "```",
            "",
            "    # indented as code",
            "",
            `Text after the listing. ${FILLER}`,
        ].join("\n");
        return {
            schemaVersion: 1,
            provider: "docling",
            source: { pageCount: 1 },
            pages: [
                {
                    pageNumber: 1,
                    text,
                    blocks: [
                        { type: "heading", text: "Example Field Guide" },
                        { type: "paragraph", text: "```python\ndef handler():" },
                        { type: "heading", text: "inside a fence" },
                        { type: "paragraph", text: "return 1\n```" },
                        { type: "heading", text: "indented as code" },
                        { type: "paragraph", text: `Text after the listing. ${FILLER}`.trim() },
                    ],
                },
            ],
            markdown: text,
            warnings: [],
        };
    }

    beforeEach(() => {
        configureOcr({ converter: { url: "http://converter.test", apiKey: "k" } });
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => Response.json(evidence()))
        );
    });

    afterEach(() => configureOcr({}));

    it("keeps a # line that is code as code, not a section", async () => {
        const { pages } = await createDoclingAdapter().uploadDocument(
            "https://files.test/listing.pdf"
        );

        expect(pages[0]!.textBlocks.slice(0, 5)).toEqual([
            "# Example Field Guide",
            "```python\ndef handler():",
            "    # inside a fence",
            "return 1\n```",
            "\\# indented as code",
        ]);

        const chunks = allChunks(
            await chunkDocument(pages, { ...CFG, documentTitle: "Example Field Guide" })
        );
        for (const chunk of chunks) {
            expect(chunk.metadata.ancestors ?? []).not.toContain("inside a fence");
            expect(chunk.metadata.ancestors ?? []).not.toContain("indented as code");
        }
        const after = chunks.find(chunk => chunk.content.includes("Text after the listing"));
        expect(after?.metadata.ancestors).toEqual(["Example Field Guide"]);
    });
});

describe("a page's picture description", () => {
    it("is escaped only where its lines start, so a quote gives it back whole", () => {
        const description = "# Chart\nA bar chart of reads per day.\n## Legend";
        const block = visualDescriptionBlock(description);

        // The first line follows the label, so it opens no heading and needs no escape.
        expect(block).toBe(
            "\n[Visual Description]: # Chart\nA bar chart of reads per day.\n\\## Legend"
        );
        expect(quotableText(block)).toBe(`\n[Visual Description]: ${description}`);
    });
});
