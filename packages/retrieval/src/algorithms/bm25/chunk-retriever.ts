/**
 * The lexical leg's retriever: Okapi BM25 (k1 1.2, b 0.75) over a set of
 * chunks, returning the k best chunks that share a term with the query.
 *
 * Terms are words as `terms.ts` defines them: case and punctuation do not
 * matter, a word matches only a whole word ("law" is not found inside
 * "lawyer"), and common English words are left out. A chunk's length is its
 * number of terms; a query term counts once however often the query repeats
 * it; IDF is Lucene's, ln(1 + (N - df + 0.5) / (df + 0.5)). Equal scores keep
 * the corpus's order (database row order). A chunk with none of the query's
 * terms is never returned, so a question made only of common words returns
 * nothing and leaves the ranking to the other legs.
 *
 * It ranks without an index: each distinct query term is found by scanning
 * the chunks' folded text with `indexOf` (`countTerm`), the way the leg
 * always worked, so a corpus too big to keep costs no index build per search.
 * A kept corpus is the same array on every search, so its folded text is kept
 * beside it; a chunk's term count is kept by chunk id (stored chunk text is
 * never rewritten, and a length check catches one that was).
 */
import { Document } from "@langchain/core/documents";
import { BaseRetriever } from "@langchain/core/retrievers";

import type { ChunkRow, SearchScope } from "../../search-types";
import { countTerm, foldText, queryTerms, termCount, type TermOptions } from "./terms";

const K1 = 1.2;
const B = 0.75;

/** How the lexical leg cuts text into terms. */
export const LEXICAL_TERM_OPTIONS: TermOptions = { stem: false };

/**
 * Term counts by chunk id (`document_context_chunks.id`, the only table the
 * lexical leg reads), with the length of the text each was counted from.
 * Cleared wholesale past the limit: a recount is cheap, unbounded growth is
 * not.
 */
const termCountsById = new Map<number, { length: number; terms: number }>();
const TERM_COUNT_LIMIT = 200_000;

/** Forgets every kept term count (benchmarks measuring a cold process). */
export function forgetTermCounts(): void {
    termCountsById.clear();
}

function termCountOf(chunk: ChunkRow): number {
    const known = termCountsById.get(chunk.id);
    if (known !== undefined && known.length === chunk.content.length) return known.terms;
    const terms = termCount(chunk.content);
    if (termCountsById.size >= TERM_COUNT_LIMIT) termCountsById.clear();
    termCountsById.set(chunk.id, { length: chunk.content.length, terms });
    return terms;
}

/** Folded text per corpus array: a kept corpus is the same array on every search. */
const foldedCorpora = new WeakMap<readonly ChunkRow[], string[]>();

function foldedTextOf(chunks: readonly ChunkRow[]): string[] {
    let folded = foldedCorpora.get(chunks);
    if (!folded) {
        folded = chunks.map(chunk => foldText(chunk.content));
        foldedCorpora.set(chunks, folded);
    }
    return folded;
}

/**
 * BM25 score of every text (already folded) for the query's distinct terms,
 * in the order given; 0 for a text with none of them.
 */
export function bm25Scores(
    folded: readonly string[],
    lengths: readonly number[],
    terms: readonly string[],
    options: TermOptions = LEXICAL_TERM_OPTIONS
): Float64Array {
    const n = folded.length;
    const scores = new Float64Array(n);
    if (n === 0 || terms.length === 0) return scores;
    let total = 0;
    for (const length of lengths) total += length;
    // No text has a single term: nothing can match.
    if (total === 0) return scores;
    const average = total / n;

    const hits: number[] = [];
    const frequencies: number[] = [];
    for (const term of terms) {
        hits.length = 0;
        frequencies.length = 0;
        for (let i = 0; i < n; i++) {
            const frequency = countTerm(folded[i]!, term, options);
            if (frequency > 0) {
                hits.push(i);
                frequencies.push(frequency);
            }
        }
        if (hits.length === 0) continue;
        const idf = Math.log(1 + (n - hits.length + 0.5) / (hits.length + 0.5));
        for (let h = 0; h < hits.length; h++) {
            const i = hits[h]!;
            const frequency = frequencies[h]!;
            scores[i] =
                scores[i]! +
                (idf * frequency * (K1 + 1)) /
                    (frequency + K1 * (1 - B + (B * lengths[i]!) / average));
        }
    }
    return scores;
}

/**
 * The k best chunks for `query`, best first, with their scores; only chunks
 * with a query term. Equal scores go lowest chunk id first: the corpus comes
 * from the database in no promised order, and a tie at the cut-off would
 * otherwise keep a different chunk from one load to the next.
 */
export function rankChunks(
    chunks: readonly ChunkRow[],
    query: string,
    k: number,
    options: TermOptions = LEXICAL_TERM_OPTIONS
): Array<{ chunk: ChunkRow; score: number }> {
    const terms = queryTerms(query, options);
    if (terms.length === 0 || chunks.length === 0 || k <= 0) return [];
    const scores = bm25Scores(foldedTextOf(chunks), chunks.map(termCountOf), terms, options);
    const order: number[] = [];
    for (let i = 0; i < scores.length; i++) if (scores[i]! > 0) order.push(i);
    order.sort((a, b) => scores[b]! - scores[a]! || chunks[a]!.id - chunks[b]!.id);
    return order.slice(0, k).map(i => ({ chunk: chunks[i]!, score: scores[i]! }));
}

/** The Document a chunk becomes, as the ensemble and its callers expect it. */
export function chunkToDocument(
    chunk: ChunkRow,
    searchScope: SearchScope,
    score?: number
): Document {
    return new Document({
        pageContent: chunk.content,
        metadata: {
            chunkId: chunk.id,
            // BM25 ranks context (parent) chunks directly, so the chunk id
            // *is* the parent id. Naming it lets the ensemble merge a vector
            // hit and a lexical hit on the same section into one result.
            parentChunkId: chunk.id,
            page: chunk.page,
            documentId: chunk.documentId,
            versionId: chunk.versionId,
            documentTitle: chunk.documentTitle,
            category: chunk.category,
            source: "bm25",
            searchScope,
            ...(score === undefined ? {} : { score }),
        },
    });
}

export interface ChunkBM25RetrieverFields {
    chunks: ChunkRow[];
    searchScope: SearchScope;
    /** At most how many chunks to return. */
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

    /** How many chunks (passages) it ranks: the size of the searched scope. */
    get corpusSize(): number {
        return this.chunks.length;
    }

    /** The average length of their text in characters (0 for no chunks). */
    get meanPassageChars(): number {
        if (this.chunks.length === 0) return 0;
        let total = 0;
        for (const chunk of this.chunks) total += chunk.content.length;
        return total / this.chunks.length;
    }

    async _getRelevantDocuments(query: string): Promise<Document[]> {
        return rankChunks(this.chunks, query, this.k).map(({ chunk, score }) =>
            chunkToDocument(chunk, this.searchScope, score)
        );
    }
}
