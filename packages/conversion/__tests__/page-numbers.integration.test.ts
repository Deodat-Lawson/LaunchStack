/**
 * A long PDF is stored with the page each chunk's text starts on.
 *
 * Neither an OCR engine nor a PDF's text layer hands back Markdown headings,
 * so a book arrives as hundreds of pages of plain paragraphs. The tree
 * chunker used to stamp every chunk of a run of same-heading text with the
 * page that run started on, which for an unstructured book is the whole book:
 * every text chunk was stored as page 1, and a citation could only ever say
 * "page 1". This drives a generated 300-page text PDF through the real path
 * (router, text layer, chunker, structure tree, storeBatch) into Postgres and
 * reads the stored rows back.
 *
 * Needs a migrated database: TEST_DATABASE_URL, else DATABASE_URL (CI's
 * check job sets it). Skipped without one.
 */
import { configureStorage } from "@launchstack/runtime";
import { resolveEmbeddingIndex } from "@launchstack/llm/embeddings";
import { createDocumentLifecycle } from "@launchstack/orchestration";
import { configureDatabase, createDb, type Db } from "@launchstack/store/client";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { mergeWithEmbeddings, prepareForEmbedding } from "../src/ocr-processing/chunker";
import { configureOcr } from "../src/ocr-processing/config";
import {
    chunkPages,
    createStructureTree,
    normalizeDocument,
    routeDocument,
    storeBatch,
} from "../src/ocr-processing/processor";

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

const BOOK_URL = "https://files.test/long-book.pdf";
const PAGE_COUNT = 300;

/** Every page names its own folio in each sentence, so a chunk says which page it began on. */
function sentencesFor(folio: number): string[] {
    // Every 25th page is a short chapter opener; the rest are full pages, too
    // long for one retrieval chunk, so both packing and splitting are exercised.
    const count = folio % 25 === 1 ? 2 : 16;
    return Array.from(
        { length: count },
        (_, i) =>
            `Folio ${folio} sentence ${i + 1} says the log keeps every write in order for replicas.`
    );
}

async function makeBook(): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let folio = 1; folio <= PAGE_COUNT; folio++) {
        const page = doc.addPage();
        sentencesFor(folio).forEach((sentence, line) => {
            page.drawText(sentence, { x: 40, y: 740 - line * 14, size: 9, font });
        });
    }
    return doc.save();
}

/** The folio the chunk's own text starts on: the first one it names. */
function firstFolio(content: string): number {
    return Number(/Folio (\d+)/.exec(content)?.[1] ?? Number.NaN);
}

describe.skipIf(!url)("a long PDF's stored chunks (integration)", () => {
    let handle: Db;
    let companyId: bigint;
    let documentId: number;
    let versionId: number;

    beforeAll(async () => {
        handle = createDb({ url: url! });
        configureDatabase(handle.db);
        const rows = await handle.client`
      INSERT INTO pdr_ai_v2_company (name, "numberOfEmployees")
      VALUES ('page-numbers-test-co', '1') RETURNING id
    `;
        companyId = BigInt(rows[0]!.id as number);

        const created = await createDocumentLifecycle({
            companyId,
            userId: "user_test",
            title: "Long book",
            category: "General",
            url: "/api/files/page-numbers-test",
            creationKey: "upload:/api/files/page-numbers-test",
            mimeType: "application/pdf",
        });
        documentId = created.documentId;
        versionId = created.versionId;

        const pdf = await makeBook();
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
        configureOcr({});
    });

    beforeEach(() => {
        vi.spyOn(console, "log").mockImplementation(() => undefined);
    });

    afterAll(async () => {
        if (!handle) return;
        await handle.client`DELETE FROM pdr_ai_v2_company WHERE id = ${String(companyId)}`;
        await handle.close();
    });

    it("stores every text chunk on the page its text starts on", async () => {
        const decision = await routeDocument(BOOK_URL, { preferredProvider: "NATIVE_PDF" });
        const { pages } = await normalizeDocument(BOOK_URL, decision);
        expect(pages).toHaveLength(PAGE_COUNT);

        const chunks = await chunkPages(pages, "long-book.pdf", { documentTitle: "Long book" });
        const index = resolveEmbeddingIndex("legacy-openai-1536");
        // The vectors are not under test; any well-formed one will do.
        const vector = Array.from({ length: index.dimension }, (_, i) => (i === 0 ? 1 : 0));
        const vectorized = mergeWithEmbeddings(
            chunks,
            prepareForEmbedding(chunks).map(() => vector),
            { shortDimension: index.shortDimension, supportsMatryoshka: index.supportsMatryoshka }
        );
        const structure = await createStructureTree(documentId, pages.length, versionId, chunks);
        await storeBatch(documentId, structure, vectorized, index, versionId);

        const rows = await handle.client<{ page_number: number; content: string }[]>`
      SELECT page_number, content FROM pdr_ai_v2_document_context_chunks
      WHERE document_id = ${documentId} AND version_id = ${versionId}
      ORDER BY id
    `;
        expect(rows.length).toBeGreaterThan(50);

        const misplaced = rows.filter(row => row.page_number !== firstFolio(row.content));
        const example = misplaced[0];
        expect(
            misplaced.length,
            example
                ? `${misplaced.length} of ${rows.length} chunks stored on the wrong page, ` +
                      `e.g. stored as page ${example.page_number} but starting on page ${firstFolio(example.content)}`
                : undefined
        ).toBe(0);
        // The book is covered to its last pages, not collapsed onto the first.
        expect(Math.max(...rows.map(row => row.page_number))).toBeGreaterThan(PAGE_COUNT - 5);
    }, 120_000);
});
