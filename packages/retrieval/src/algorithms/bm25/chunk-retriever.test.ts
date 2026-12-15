import { Document } from "@langchain/core/documents";
import { describe, expect, it } from "vitest";

import type { ChunkRow, SearchScope } from "../../search-types";
import { ChunkBM25Retriever, rankChunks } from "./chunk-retriever";
import { lexicalTokens, queryTerms } from "./terms";

/**
 * The lexical leg ranks by scanning each chunk for each query term instead of
 * building an index. These tests check it against BM25 computed the textbook
 * way, from each chunk's list of words, and check what it hands the ensemble.
 */

const K1 = 1.2;
const B = 0.75;

/** BM25 from term lists: the same formula, terms in the same order. */
function referenceScores(contents: string[], query: string): number[] {
    const docs = contents.map(content => lexicalTokens(content));
    const n = docs.length;
    const total = docs.reduce((sum, doc) => sum + doc.length, 0);
    const average = total / n;
    return docs.map(doc => {
        let score = 0;
        if (total === 0) return score;
        for (const term of queryTerms(query)) {
            const tf = doc.filter(word => word === term).length;
            if (tf === 0) continue;
            const df = docs.filter(other => other.includes(term)).length;
            const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
            score += (idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / average));
        }
        return score;
    });
}

/** The ids and scores the leg should return: matches only, best first, ties lowest id first. */
function expected(chunks: ChunkRow[], query: string, k: number) {
    const scores = referenceScores(
        chunks.map(chunk => chunk.content),
        query
    );
    return chunks
        .map((chunk, i) => ({ id: chunk.id, score: scores[i]! }))
        .filter(entry => entry.score > 0)
        .sort((a, b) => b.score - a.score || a.id - b.id)
        .slice(0, k)
        .map(({ id, score }) => ({ id, score }));
}

function expectReferenceRanking(chunks: ChunkRow[], query: string, k: number) {
    const ours = rankChunks(chunks, query, k).map(({ chunk, score }) => ({ id: chunk.id, score }));
    expect(ours).toEqual(expected(chunks, query, k));
}

// Chunk ids are never reused in the database, and the retriever keeps term
// counts by id, so every chunk made here gets an id no other test has used.
let nextId = 1;

function chunksOf(contents: string[], documentId = 7): ChunkRow[] {
    return contents.map((content, i) => ({
        id: nextId++,
        content,
        page: (i % 4) + 1,
        documentId: documentId + (i % 3),
        versionId: 100 + (i % 3),
        documentTitle: `Doc ${i % 3}`,
        category: i % 2 === 0 ? "Finance" : "General",
    }));
}

async function ids(chunks: ChunkRow[], query: string, k = 10, scope: SearchScope = "company") {
    const found = await new ChunkBM25Retriever({ chunks, searchScope: scope, k }).invoke(query);
    return found.map(doc => chunks.findIndex(chunk => chunk.id === doc.metadata.chunkId));
}

/** Deterministic pseudo-random numbers (mulberry32). */
function random(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const VOCABULARY = [
    "board",
    "Board",
    "BOARD",
    "boards",
    "keyboard",
    "update",
    "key",
    "metrics",
    "2026",
    "12.3.1",
    "1,000",
    "revenue",
    "Q3",
    "c++",
    "$100",
    "(a|b)",
    "a.b",
    "state's",
    "the",
    "of",
    "which",
    "x_y",
    "naïve",
    "café",
    "日本語",
    "合同",
    "🚀",
    "...",
    "!!!",
    "-",
];
const SEPARATORS = [" ", "  ", "\n", "\t", ", ", ". ", "", "-", "/"];

function randomText(next: () => number, words: number): string {
    let text = "";
    for (let i = 0; i < words; i++) {
        text += VOCABULARY[Math.floor(next() * VOCABULARY.length)];
        text += SEPARATORS[Math.floor(next() * SEPARATORS.length)];
    }
    return text;
}

function randomQuery(next: () => number): string {
    const terms = Math.floor(next() * 7);
    const words: string[] = [];
    for (let i = 0; i < terms; i++) words.push(VOCABULARY[Math.floor(next() * VOCABULARY.length)]!);
    return words.join(next() < 0.5 ? " " : "  ");
}

describe("ChunkBM25Retriever", () => {
    it("matches whole words, whatever their case or the punctuation around them", async () => {
        const chunks = chunksOf([
            "The lawyer's fee was agreed.",
            "LAW and order",
            "An outlaw rode in.",
            "Which law? Delaware law.",
            "Lawful conduct only.",
        ]);
        expect(await ids(chunks, "law")).toEqual([3, 1]);
        expect(await ids(chunks, "Law?")).toEqual([3, 1]);
        expect(await ids(chunks, "LAWYER")).toEqual([0]);
    });

    it("finds capitalised names and numbers as written in the question", async () => {
        const chunks = chunksOf([
            "This Agreement is between AbbVie Biotechnology Ltd and Harpoon Therapeutics, Inc.",
            "Section 12.3.1 sets the cap at 1,000 units.",
            "Nothing to see.",
        ]);
        expect(await ids(chunks, "the agreement between AbbVie and Harpoon")).toEqual([0]);
        expect(await ids(chunks, "what does section 12.3.1 say")).toEqual([1]);
        expect(await ids(chunks, "12.3")).toEqual([]);
    });

    it("returns only chunks holding a query term, ties lowest id first", async () => {
        const chunks = chunksOf(["alpha", "beta", "alpha", "gamma", "beta gamma"]);
        expect(await ids(chunks, "alpha")).toEqual([0, 2]);
        expect(await ids(chunks, "alpha", 1)).toEqual([0]);
        expect(await ids(chunks, "delta")).toEqual([]);
    });

    it("keeps the same chunks whatever order the rows came in", () => {
        // Four equal scores and room for two: the database promises no row order.
        const chunks = chunksOf(["alpha bravo", "alpha kilo", "alpha lima", "alpha oscar", "beta"]);
        const top = (rows: ChunkRow[]) => rankChunks(rows, "alpha", 2).map(({ chunk }) => chunk.id);
        const expectedIds = [chunks[0]!.id, chunks[1]!.id];
        expect(top(chunks)).toEqual(expectedIds);
        expect(top([...chunks].reverse())).toEqual(expectedIds);
        expect(top([chunks[3]!, chunks[1]!, chunks[4]!, chunks[0]!, chunks[2]!])).toEqual(
            expectedIds
        );
    });

    it("returns nothing for a question made only of common words, or of no words", async () => {
        const chunks = chunksOf(["What is the board doing?", "the of and"]);
        for (const query of ["", "   ", "what is the", "?!", "🚀"]) {
            expect(await ids(chunks, query)).toEqual([]);
        }
        expect(await ids([], "board")).toEqual([]);
    });

    it("hands the ensemble each chunk's fields and its score", async () => {
        const [chunk] = chunksOf(["Board update: key metrics for 2026."]);
        const found = await new ChunkBM25Retriever({
            chunks: [chunk!],
            searchScope: "multi-document",
            k: 3,
        }).invoke("board metrics");
        const score = rankChunks([chunk!], "board metrics", 3)[0]!.score;
        expect(found).toStrictEqual([
            new Document({
                pageContent: chunk!.content,
                metadata: {
                    chunkId: chunk!.id,
                    parentChunkId: chunk!.id,
                    page: chunk!.page,
                    documentId: chunk!.documentId,
                    versionId: chunk!.versionId,
                    documentTitle: chunk!.documentTitle,
                    category: chunk!.category,
                    source: "bm25",
                    searchScope: "multi-document",
                    score,
                },
            }),
        ]);
        expect(score).toBeGreaterThan(0);
    });

    it("says how many passages it searches and how long they run on average", () => {
        const of = (contents: string[]) =>
            new ChunkBM25Retriever({ chunks: chunksOf(contents), searchScope: "company", k: 3 });
        const three = of(["ab", "abcd", "abcdefghijkl"]);
        expect(three.corpusSize).toBe(3);
        expect(three.meanPassageChars).toBe(6);
        expect(of([]).corpusSize).toBe(0);
        expect(of([]).meanPassageChars).toBe(0);
    });
});

describe("rankChunks scores as BM25 over whole words", () => {
    const tricky = chunksOf([
        "Board update: key metrics for 2026. The board met on Monday.",
        "The keyboard has keys; boards of directors meet quarterly.",
        "BOARD UPDATE KEY METRICS 2026",
        "Revenue grew in Q3 to $100 per seat (a|b) testing.",
        "C++ and c++ and a.b and axb and [x] and {1,2}",
        "Clause 12.3.1 caps it at 1,000; clause 3.1 does not.",
        "naïve café 日本語 🚀 launch 合同期限",
        "",
        "   ",
        "board",
        "board",
        "Board update: key metrics for 2026. The board met on Monday.",
        "nothing relevant here at all",
    ]);
    const queries = [
        "board update key metrics 2026",
        "board",
        "board board BOARD",
        "c++ $100 (a|b)",
        "12.3.1 3.1 1,000",
        "naïve café 日本語 合同",
        "zzz-not-there",
        "the",
    ];

    it.each(queries)("query %j", query => {
        for (const k of [1, 3, 8, 40]) expectReferenceRanking(tricky, query, k);
    });

    it("scores nothing when no chunk has a single word", () => {
        const chunks = chunksOf(["!!!", "...", "🚀 🚀", ""]);
        expect(rankChunks(chunks, "board", 4)).toEqual([]);
    });

    it("agrees on random corpora and queries", () => {
        const next = random(2026);
        for (let corpus = 0; corpus < 12; corpus++) {
            const size = 1 + Math.floor(next() * 120);
            const contents: string[] = [];
            for (let i = 0; i < size; i++) {
                // Some empty chunks and some exact duplicates, as real corpora have.
                const roll = next();
                if (roll < 0.04) contents.push("");
                else if (roll < 0.1 && contents.length > 0) {
                    contents.push(contents[Math.floor(next() * contents.length)]!);
                } else contents.push(randomText(next, 1 + Math.floor(next() * 60)));
            }
            const chunks = chunksOf(contents, corpus * 10);
            for (let q = 0; q < 15; q++) {
                const k = [1, 4, 16, 32, size, size + 5][Math.floor(next() * 6)]!;
                expectReferenceRanking(chunks, randomQuery(next), k);
            }
        }
    });

    it("gives the same answer again once term counts are kept", () => {
        const chunks = chunksOf([
            "board update key metrics",
            "metrics and more metrics",
            "nothing",
        ]);
        expectReferenceRanking(chunks, "metrics board", 3);
        expectReferenceRanking(chunks, "metrics board", 3);
        // A new array with the same chunks (a corpus loaded again) ranks the same.
        expectReferenceRanking([...chunks], "metrics board", 3);
    });

    it("counts a chunk again when its text changes length under the same id", () => {
        const [short, other] = chunksOf(["metrics", "metrics and a few other words"]);
        expectReferenceRanking([short!, other!], "metrics", 2);
        // The same id with longer text, as an edit in place would leave it: a
        // count kept from before would still rank it first.
        const edited = {
            ...short!,
            content: "metrics among a great many other words that dilute it",
        };
        expectReferenceRanking([edited, other!], "metrics", 2);
    });
});
