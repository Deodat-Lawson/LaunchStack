import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Document } from "@langchain/core/documents";

import { getDb } from "@launchstack/store/client";
import { documentSections, document } from "@launchstack/store/schema";
import type { ChunkRow, DocumentScope, SearchScope } from "../../search-types";
import { documentScopeSql } from "../scope";
import { ChunkBM25Retriever, chunkToDocument, forgetWordCounts } from "./chunk-retriever";
import { CorpusCache } from "./corpus-cache";

// What each corpus query selects, as one predicate per corpus, so the
// fingerprint below reads exactly the rows the corpus query does. Joined to
// `document` so only chunks from its current version count.
function documentCorpusWhere(documentId: number): SQL | undefined {
    return and(
        eq(documentSections.documentId, BigInt(documentId)),
        eq(documentSections.versionId, document.currentVersionId)
    );
}

function companyCorpusWhere(companyId: number, scope?: DocumentScope): SQL | undefined {
    return and(
        eq(document.companyId, BigInt(companyId)),
        eq(documentSections.versionId, document.currentVersionId),
        documentScopeSql(scope)
    );
}

function multiDocCorpusWhere(documentIds: number[]): SQL | undefined {
    return and(
        inArray(
            documentSections.documentId,
            documentIds.map(id => BigInt(id))
        ),
        eq(documentSections.versionId, document.currentVersionId)
    );
}

export async function getDocumentChunks(documentId: number): Promise<ChunkRow[]> {
    const rows = await getDb()
        .select({
            id: documentSections.id,
            content: documentSections.content,
            page: documentSections.pageNumber,
            documentId: documentSections.documentId,
            versionId: document.currentVersionId,
            category: document.category,
        })
        .from(documentSections)
        .innerJoin(document, eq(documentSections.documentId, document.id))
        .where(documentCorpusWhere(documentId));

    return rows.map(r => ({
        id: r.id,
        content: r.content,
        page: r.page ?? 0,
        documentId: Number(r.documentId),
        versionId: r.versionId != null ? Number(r.versionId) : undefined,
        documentTitle: undefined,
        category: r.category,
    }));
}

/**
 * Every current-version chunk in the company that the scope allows. The
 * scope is a predicate on the joined `document` row, so a restricted folder
 * or document never reaches the in-memory BM25 index.
 */
export async function getCompanyChunks(
    companyId: number,
    scope?: DocumentScope
): Promise<ChunkRow[]> {
    const rows = await getDb()
        .select({
            id: documentSections.id,
            content: documentSections.content,
            page: documentSections.pageNumber,
            documentId: documentSections.documentId,
            versionId: document.currentVersionId,
            documentTitle: document.title,
            category: document.category,
        })
        .from(documentSections)
        .innerJoin(document, eq(documentSections.documentId, document.id))
        .where(companyCorpusWhere(companyId, scope));

    return rows.map(r => ({
        id: r.id,
        content: r.content,
        page: r.page ?? 0,
        documentId: Number(r.documentId),
        versionId: r.versionId != null ? Number(r.versionId) : undefined,
        documentTitle: r.documentTitle ?? undefined,
        category: r.category,
    }));
}

export async function getMultiDocChunks(documentIds: number[]): Promise<ChunkRow[]> {
    if (documentIds.length === 0) {
        return [];
    }

    const rows = await getDb()
        .select({
            id: documentSections.id,
            content: documentSections.content,
            page: documentSections.pageNumber,
            documentId: documentSections.documentId,
            versionId: document.currentVersionId,
            documentTitle: document.title,
            category: document.category,
        })
        .from(documentSections)
        .innerJoin(document, eq(documentSections.documentId, document.id))
        .where(multiDocCorpusWhere(documentIds));

    return rows.map(r => ({
        id: r.id,
        content: r.content,
        page: r.page ?? 0,
        documentId: Number(r.documentId),
        versionId: r.versionId != null ? Number(r.versionId) : undefined,
        documentTitle: r.documentTitle ?? undefined,
        category: r.category,
    }));
}

/**
 * Kept corpora (see corpus-cache.ts). Prod workspaces run to a few million
 * characters; the budget holds several of those (a string costs one or two
 * bytes a character) and never one big enough to crowd the process.
 */
const corpora = new CorpusCache(16_000_000);

/**
 * Forgets every kept corpus and word count, so the next search loads and
 * counts as the first one after a restart does (benchmarks of a cold process).
 */
export function forgetKeptCorpora(): void {
    corpora.clear();
    forgetWordCounts();
}

/**
 * Per document in a corpus, what changes when its chunks or the labels its
 * rows carry change; read with the corpus query's own predicate.
 */
async function corpusFingerprint(where: SQL | undefined): Promise<string> {
    const rows = await getDb()
        .select({
            documentId: document.id,
            versionId: document.currentVersionId,
            title: document.title,
            category: document.category,
            chunks: sql<number>`count(*)::int`,
            lastChunkId: sql<string>`max(${documentSections.id})::text`,
        })
        .from(documentSections)
        .innerJoin(document, eq(documentSections.documentId, document.id))
        .where(where)
        .groupBy(document.id)
        .orderBy(document.id);
    return JSON.stringify(rows, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value
    );
}

/** `getDocumentChunks`, kept between searches while the document is unchanged. */
export function loadDocumentCorpus(documentId: number): Promise<ChunkRow[]> {
    return corpora.get(
        `document:${documentId}`,
        () => corpusFingerprint(documentCorpusWhere(documentId)),
        () => getDocumentChunks(documentId)
    );
}

/** `getCompanyChunks`, kept between searches while the corpus is unchanged. */
export function loadCompanyCorpus(companyId: number, scope?: DocumentScope): Promise<ChunkRow[]> {
    return corpora.get(
        `company:${companyId}:${JSON.stringify(scope ?? null)}`,
        () => corpusFingerprint(companyCorpusWhere(companyId, scope)),
        () => getCompanyChunks(companyId, scope)
    );
}

/** `getMultiDocChunks`, kept between searches while the corpus is unchanged. */
export async function loadMultiDocCorpus(documentIds: number[]): Promise<ChunkRow[]> {
    if (documentIds.length === 0) {
        return [];
    }
    return corpora.get(
        `documents:${[...documentIds].sort((a, b) => a - b).join(",")}`,
        () => corpusFingerprint(multiDocCorpusWhere(documentIds)),
        () => getMultiDocChunks(documentIds)
    );
}

export function chunksToDocuments(chunks: ChunkRow[], searchScope: SearchScope): Document[] {
    return chunks.map(chunk => chunkToDocument(chunk, searchScope));
}

export async function createDocumentBM25Retriever(
    documentId: number,
    topK = 8
): Promise<ChunkBM25Retriever> {
    const chunks = await loadDocumentCorpus(documentId);
    if (chunks.length === 0) {
        throw new Error(`No chunks found for document ${documentId}`);
    }

    return new ChunkBM25Retriever({ chunks, searchScope: "document", k: topK });
}

export async function createCompanyBM25Retriever(
    companyId: number,
    topK = 10,
    scope?: DocumentScope
): Promise<ChunkBM25Retriever> {
    const chunks = await loadCompanyCorpus(companyId, scope);
    if (chunks.length === 0) {
        throw new Error(`No chunks found for company ${companyId}`);
    }

    return new ChunkBM25Retriever({ chunks, searchScope: "company", k: topK });
}

export async function createMultiDocBM25Retriever(
    documentIds: number[],
    topK = 8
): Promise<ChunkBM25Retriever> {
    const chunks = await loadMultiDocCorpus(documentIds);
    if (chunks.length === 0) {
        throw new Error(`No chunks found for documents ${documentIds.join(", ")}`);
    }

    return new ChunkBM25Retriever({ chunks, searchScope: "multi-document", k: topK });
}
