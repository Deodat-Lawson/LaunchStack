/**
 * The lexical leg's retriever: Okapi BM25 over a set of chunks, returning the
 * k best. It ranks exactly as LangChain's `BM25Retriever` (which it replaces)
 * ranks — the same scores to the last bit, the same order, ties included —
 * at a fraction of the cost.
 *
 * LangChain's version builds a RegExp for every query term against every
 * chunk, scans each chunk twice per term (document frequency, then term
 * frequency), counts words with a regex that allocates every word, and wraps
 * every chunk in a Document before sorting. This one counts each distinct
 * term once per chunk with indexOf, remembers word counts by chunk id (stored
 * chunk text is never rewritten, and a length check catches one that was),
 * sorts indices, and builds Documents only for the k it returns.
 *
 * What "exactly" rests on — keep all of it if you change this file:
 * - Terms are the query lowercased and split on whitespace, empty strings and
 *   repeats included. A repeated term counts twice; an empty term matches
 *   length + 1 times, as an empty RegExp does.
 * - Matching is case-sensitive against the chunk as stored and counts
 *   non-overlapping occurrences, left to right.
 * - A chunk's length is its number of \w+ runs (ASCII letters, digits, _).
 * - Each term's share is the same expression evaluated in the same order, and
 *   shares are added in query order. A term a chunk lacks adds exactly +0, so
 *   it is skipped — unless the length norm is NaN (no chunk has a single
 *   word), where the share is NaN, as it always was.
 * - The sort is the same stable sort with the same comparator over chunks in
 *   the order they were given (database row order), so equal scores and the
 *   zero-score padding come out in the same order.
 * `chunk-retriever.test.ts` checks all of this against LangChain's.
 */
import { Document } from "@langchain/core/documents";
import { BaseRetriever } from "@langchain/core/retrievers";

import type { ChunkRow, SearchScope } from "../../search-types";

const K1 = 1.2;
const B = 0.75;

/**
 * Word counts by chunk id (`document_context_chunks.id`, the only table the
 * lexical leg reads), with the length of the text each was counted from. A
 * stored chunk's text is never rewritten (a new version gets new chunks), so
 * a count stays right for as long as the id exists; the length is a cheap
 * check that it still does, so a chunk edited in place to a new length is
 * counted again. Cleared wholesale past the limit: a recount is cheap,
 * unbounded growth is not.
 */
const wordCountsById = new Map<number, { length: number; words: number }>();
const WORD_COUNT_LIMIT = 200_000;

/** Forgets every kept word count (benchmarks measuring a cold process). */
export function forgetWordCounts(): void {
    wordCountsById.clear();
}

/** How many \w+ runs `text` has — what `(text.match(/\w+/g) || []).length` counts. */
export function countWords(text: string): number {
    let count = 0;
    let inWord = false;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        const isWord =
            (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95;
        if (isWord && !inWord) count++;
        inWord = isWord;
    }
    return count;
}

function wordCountOf(chunk: ChunkRow): number {
    const known = wordCountsById.get(chunk.id);
    if (known !== undefined && known.length === chunk.content.length) return known.words;
    const words = countWords(chunk.content);
    if (wordCountsById.size >= WORD_COUNT_LIMIT) wordCountsById.clear();
    wordCountsById.set(chunk.id, { length: chunk.content.length, words });
    return words;
}

/** Non-overlapping occurrences of `term` in `text`, as a global RegExp of it counts them. */
export function countOccurrences(text: string, term: string): number {
    if (term.length === 0) return text.length + 1;
    let count = 0;
    let at = text.indexOf(term);
    while (at !== -1) {
        count++;
        at = text.indexOf(term, at + term.length);
    }
    return count;
}

/**
 * BM25 scores of `texts` for `terms`, in the order given: what
 * `BM25(texts, terms)` from LangChain's bundled okapi implementation returns.
 */
export function bm25Scores(
    texts: readonly string[],
    lengths: readonly number[],
    terms: readonly string[]
): number[] {
    const n = texts.length;
    if (n === 0) return [];
    const averageLength = lengths.reduce((a, b) => a + b, 0) / n;
    const norms = lengths.map(length => K1 * (1 - B + (B * length) / averageLength));
    // The norm is NaN only when no chunk has a single \w word (0 / 0). Then
    // every term's share is NaN for every chunk — the denominator is — so
    // every score is NaN, and the sort below keeps the given order.
    if (Number.isNaN(averageLength) || averageLength === 0) {
        return terms.length > 0 ? new Array<number>(n).fill(NaN) : new Array<number>(n).fill(0);
    }

    // Each distinct term's frequency in every chunk that has it, and its IDF.
    const byTerm = new Map<string, { idf: number; hits: Array<[number, number]> }>();
    for (const term of terms) {
        if (byTerm.has(term)) continue;
        const hits: Array<[number, number]> = [];
        for (let i = 0; i < n; i++) {
            const frequency = countOccurrences(texts[i]!, term);
            if (frequency > 0) hits.push([i, frequency]);
        }
        const idf = Math.log((n - hits.length + 0.5) / (hits.length + 0.5) + 1);
        byTerm.set(term, { idf, hits });
    }

    const scores = new Array<number>(n).fill(0);
    for (const term of terms) {
        const { idf, hits } = byTerm.get(term)!;
        // A chunk without the term would add (idf * 0) / (0 + norm) = +0: skipped.
        for (const [i, frequency] of hits) {
            scores[i] = scores[i]! + (idf * (frequency * (K1 + 1))) / (frequency + norms[i]!);
        }
    }
    return scores;
}

/** The query as the lexical leg splits it. */
export function lexicalTerms(query: string): string[] {
    return query.toLowerCase().split(/\s+/);
}

/** The Document a chunk becomes, as the ensemble and its callers expect it. */
export function chunkToDocument(chunk: ChunkRow, searchScope: SearchScope): Document {
    return new Document({
        pageContent: chunk.content,
        metadata: {
            chunkId: chunk.id,
            // BM25 ranks context (parent) chunks directly, so the chunk id
            // *is* the parent id. Naming it lets the ensemble collapse a
            // vector hit and a lexical hit on the same section into one result.
            parentChunkId: chunk.id,
            page: chunk.page,
            documentId: chunk.documentId,
            versionId: chunk.versionId,
            documentTitle: chunk.documentTitle,
            category: chunk.category,
            source: "bm25",
            searchScope,
        },
    });
}

export interface ChunkBM25RetrieverFields {
    chunks: ChunkRow[];
    searchScope: SearchScope;
    /** How many chunks to return; padded with zero scores when fewer match. */
    k: number;
}

export class ChunkBM25Retriever extends BaseRetriever {
    lc_namespace = ["launchstack", "retrievers", "bm25"];

    private readonly chunks: ChunkRow[];
    private readonly searchScope: SearchScope;
    private readonly k: number;

    constructor(fields: ChunkBM25RetrieverFields) {
        super();
        this.chunks = fields.chunks;
        this.searchScope = fields.searchScope;
        this.k = fields.k;
    }

    async _getRelevantDocuments(query: string): Promise<Document[]> {
        const texts = this.chunks.map(chunk => chunk.content);
        const lengths = this.chunks.map(wordCountOf);
        const scores = bm25Scores(texts, lengths, lexicalTerms(query));
        const order = this.chunks.map((_, i) => i);
        order.sort((a, b) => scores[b]! - scores[a]!);
        return order.slice(0, this.k).map(i => chunkToDocument(this.chunks[i]!, this.searchScope));
    }
}
