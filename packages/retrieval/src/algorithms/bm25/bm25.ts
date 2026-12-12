import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Document } from "@langchain/core/documents";

import { getDb } from "@launchstack/store/client";
import { documentSections, document } from "@launchstack/store/schema";
import type { ChunkRow, DocumentScope, SearchScope } from "../../search-types";
import { documentScopeSql } from "../scope";
import { ChunkBM25Retriever, chunkToDocument, forgetTermCounts } from "./chunk-retriever";
import { CorpusCache, type LoadedCorpus } from "./corpus-cache";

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

/** What every corpus query reads: the chunk rows, and what fingerprints them. */
const corpusColumns = {
    id: documentSections.id,
    content: documentSections.content,
    page: documentSections.pageNumber,
    documentId: documentSections.documentId,
    versionId: document.currentVersionId,
    documentTitle: document.title,
    category: document.category,
    // From the stored size: Postgres reads no text to answer it.
    bytes: sql<number>`octet_length(${documentSections.content})`.mapWith(Number),
};

type CorpusRow = {
    id: number;
    documentId: bigint;
    versionId: bigint | null;
    documentTitle: string | null;
    category: string | null;
    bytes: number;
};

/** One document's part of a fingerprint: id, version, title, folder, chunks, highest chunk id, bytes. */
type FingerprintPart = [
    string,
    string | null,
    string | null,
    string | null,
    number,
    number,
    number,
];

/**
 * Per document in a corpus (in id order), what changes when its chunks or the
 * labels its rows carry change. `corpusFingerprint` reads it from the
 * database; `fingerprintOfRows` computes the same string from loaded rows.
 */
function fingerprintOf(parts: FingerprintPart[]): string {
    return JSON.stringify(parts);
}

function fingerprintOfRows(rows: readonly CorpusRow[]): string {
    const parts = new Map<string, FingerprintPart>();
    for (const row of rows) {
        const id = row.documentId.toString();
        const part = parts.get(id);
        if (part) {
            part[4] += 1;
            if (row.id > part[5]) part[5] = row.id;
            part[6] += row.bytes;
        } else {
            parts.set(id, [
                id,
                row.versionId === null ? null : row.versionId.toString(),
                row.documentTitle,
                row.category,
                1,
                row.id,
                row.bytes,
            ]);
        }
    }
    return fingerprintOf([...parts.values()].sort((a, b) => Number(a[0]) - Number(b[0])));
}

/** The fingerprint of what the corpus query with this predicate would read: one small grouped read. */
async function corpusFingerprint(where: SQL | undefined): Promise<string> {
    const rows = await getDb()
        .select({
            documentId: document.id,
            versionId: document.currentVersionId,
            title: document.title,
            category: document.category,
            chunks: sql<number>`count(*)::int`,
            lastChunkId: sql<number>`max(${documentSections.id})`.mapWith(Number),
            bytes: sql<number>`sum(octet_length(${documentSections.content}))`.mapWith(Number),
        })
        .from(documentSections)
        .innerJoin(document, eq(documentSections.documentId, document.id))
        .where(where)
        .groupBy(document.id)
        .orderBy(document.id);
    return fingerprintOf(
        rows.map(r => [
            String(r.documentId),
            r.versionId === null ? null : r.versionId.toString(),
            r.title,
            r.category,
            r.chunks,
            r.lastChunkId,
            r.bytes,
        ])
    );
}

/**
 * Every current-version chunk the predicate selects, as the lexical leg ranks
 * them, with the fingerprint of exactly these rows. `withTitles` is off for a
 * single document's corpus, whose rows have never carried the title.
 */
async function fetchCorpus(where: SQL | undefined, withTitles: boolean): Promise<LoadedCorpus> {
    const rows = await getDb()
        .select(corpusColumns)
        .from(documentSections)
        .innerJoin(document, eq(documentSections.documentId, document.id))
        .where(where);
    return {
        chunks: rows.map(r => ({
            id: r.id,
            content: r.content,
            page: r.page ?? 0,
            documentId: Number(r.documentId),
            versionId: r.versionId != null ? Number(r.versionId) : undefined,
            documentTitle: withTitles ? (r.documentTitle ?? undefined) : undefined,
            category: r.category,
        })),
        fingerprint: fingerprintOfRows(rows),
    };
}

export async function getDocumentChunks(documentId: number): Promise<ChunkRow[]> {
    return (await fetchCorpus(documentCorpusWhere(documentId), false)).chunks;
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
    return (await fetchCorpus(companyCorpusWhere(companyId, scope), true)).chunks;
}

export async function getMultiDocChunks(documentIds: number[]): Promise<ChunkRow[]> {
    if (documentIds.length === 0) {
        return [];
    }
    return (await fetchCorpus(multiDocCorpusWhere(documentIds), true)).chunks;
}

/**
 * Kept corpora (see corpus-cache.ts). Prod workspaces run to a few million
 * characters; the budget holds several of those (a string costs one or two
 * bytes a character) and never one big enough to crowd the process.
 */
const corpora = new CorpusCache(16_000_000);

/**
 * Forgets every kept corpus and term count, so the next search loads and
 * counts as the first one after a restart does (benchmarks of a cold process).
 */
export function forgetKeptCorpora(): void {
    corpora.clear();
    forgetTermCounts();
}

/** Loads through the kept corpora: fingerprint first only when a corpus is kept. */
function keptCorpus(key: string, where: SQL | undefined, withTitles: boolean): Promise<ChunkRow[]> {
    return corpora.get(
        key,
        () => corpusFingerprint(where),
        () => fetchCorpus(where, withTitles)
    );
}

/** `getDocumentChunks`, kept between searches while the document is unchanged. */
export function loadDocumentCorpus(documentId: number): Promise<ChunkRow[]> {
    return keptCorpus(`document:${documentId}`, documentCorpusWhere(documentId), false);
}

/** `getCompanyChunks`, kept between searches while the corpus is unchanged. */
export function loadCompanyCorpus(companyId: number, scope?: DocumentScope): Promise<ChunkRow[]> {
    return keptCorpus(
        `company:${companyId}:${JSON.stringify(scope ?? null)}`,
        companyCorpusWhere(companyId, scope),
        true
    );
}

/** `getMultiDocChunks`, kept between searches while the corpus is unchanged. */
export async function loadMultiDocCorpus(documentIds: number[]): Promise<ChunkRow[]> {
    if (documentIds.length === 0) {
        return [];
    }
    return keptCorpus(
        `documents:${[...documentIds].sort((a, b) => a - b).join(",")}`,
        multiDocCorpusWhere(documentIds),
        true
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
