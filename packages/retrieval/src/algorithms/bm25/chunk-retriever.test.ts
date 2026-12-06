import { BM25Retriever } from "@langchain/community/retrievers/bm25";
import { Document } from "@langchain/core/documents";
import { describe, expect, it } from "vitest";

import type { ChunkRow, SearchScope } from "../../search-types";
import {
    ChunkBM25Retriever,
    bm25Scores,
    countOccurrences,
    countWords,
    lexicalTerms,
} from "./chunk-retriever";

/**
 * The lexical leg's own scorer must rank exactly as LangChain's
 * BM25Retriever, which it replaced: the same documents, in the same order,
 * with bit-identical scores. Every case runs both and compares.
 */

/**
 * The Documents the lexical leg handed LangChain's retriever before, written
 * out here rather than imported, so the Documents the new retriever returns
 * are checked against the old shape too (the ensemble, citations and the
 * callers read these fields).
 */
function legacyDocuments(chunks: ChunkRow[], searchScope: SearchScope): Document[] {
    return chunks.map(
        chunk =>
            new Document({
                pageContent: chunk.content,
                metadata: {
                    chunkId: chunk.id,
                    parentChunkId: chunk.id,
                    page: chunk.page,
                    documentId: chunk.documentId,
                    versionId: chunk.versionId,
                    documentTitle: chunk.documentTitle,
                    category: chunk.category,
                    source: "bm25",
                    searchScope,
                },
            })
    );
}

// Chunk ids are never reused in the database, and the retriever caches word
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

async function expectSameAsLangChain(
    chunks: ChunkRow[],
    query: string,
    k: number,
    scope: SearchScope = "company"
) {
    const theirs = await BM25Retriever.fromDocuments(legacyDocuments(chunks, scope), {
        k,
    }).invoke(query);
    const ours = await new ChunkBM25Retriever({ chunks, searchScope: scope, k }).invoke(query);
    expect(ours).toStrictEqual(theirs);

    // Scores, bit for bit (NaN included), for every chunk.
    const scored = await BM25Retriever.fromDocuments(legacyDocuments(chunks, scope), {
        k: chunks.length,
        includeScore: true,
    }).invoke(query);
    const theirScore = new Map(
        scored.map(doc => [doc.metadata.chunkId as number, doc.metadata.bm25Score as number])
    );
    const ourScores = bm25Scores(
        chunks.map(c => c.content),
        chunks.map(c => countWords(c.content)),
        lexicalTerms(query)
    );
    chunks.forEach((chunk, i) => {
        expect(Object.is(ourScores[i], theirScore.get(chunk.id))).toBe(true);
    });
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
    "revenue",
    "q3",
    "c++",
    "$100",
    "(a|b)",
    "a.b",
    "axb",
    "[x]",
    "{1,2}",
    "^start",
    "end$",
    "\\path",
    "?",
    "*",
    "aa",
    "aaa",
    "x_y",
    "_",
    "naïve",
    "café",
    "日本語",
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
    const spaces = ["", " ", "  ", "\t", "\n "];
    let query = spaces[Math.floor(next() * spaces.length)]!;
    const terms = Math.floor(next() * 7);
    for (let i = 0; i < terms; i++) {
        query += VOCABULARY[Math.floor(next() * VOCABULARY.length)];
        query += i < terms - 1 ? " ".repeat(1 + Math.floor(next() * 2)) : "";
    }
    return query + spaces[Math.floor(next() * spaces.length)]!;
}

describe("countWords", () => {
    it("counts \\w+ runs as the old word count did", () => {
        const next = random(11);
        const samples = [
            "",
            "   ",
            "one",
            "one two",
            "x_y z",
            "naïve café 日本語 🚀",
            "a.b,c;d",
            "__",
            "2026-12-06",
        ];
        for (let i = 0; i < 300; i++) samples.push(randomText(next, Math.floor(next() * 40)));
        for (const text of samples) {
            expect(countWords(text)).toBe((text.match(/\w+/g) ?? []).length);
        }
    });
});

describe("countOccurrences", () => {
    it("counts non-overlapping literal matches as an escaped global RegExp does", () => {
        const next = random(12);
        const terms = [...VOCABULARY.map(t => t.toLowerCase()), "", "a", "b", "aa", "aaa"];
        for (let i = 0; i < 200; i++) {
            const text = randomText(next, Math.floor(next() * 30));
            for (const term of terms) {
                const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                const expected = (text.match(new RegExp(escaped, "g")) ?? []).length;
                expect(countOccurrences(text, term)).toBe(expected);
            }
        }
        expect(countOccurrences("aaaa", "aa")).toBe(2);
        expect(countOccurrences("aaa", "aa")).toBe(1);
        expect(countOccurrences("abc", "")).toBe(4);
        expect(countOccurrences("", "")).toBe(1);
    });
});

describe("ChunkBM25Retriever ranks exactly as LangChain's BM25Retriever", () => {
    const tricky = chunksOf([
        "Board update: key metrics for 2026. The board met on Monday.",
        "The keyboard has keys; boards of directors meet quarterly.",
        "BOARD UPDATE KEY METRICS 2026",
        "Revenue grew in Q3 to $100 per seat (a|b) testing.",
        "C++ and c++ and a.b and axb and [x] and {1,2} and ^start and end$",
        "path \\path \\\\path",
        "aaa aa a aaaa",
        "naïve café 日本語 🚀 launch",
        "",
        "   ",
        "board",
        "board",
        "Board update: key metrics for 2026. The board met on Monday.",
        "nothing relevant here at all",
    ]);

    const queries = [
        "",
        "   ",
        "  board update key metrics 2026 ",
        "board",
        "board board",
        "BOARD",
        "c++ $100 (a|b)",
        "a.b [x] {1,2} ^start end$ ? *",
        "\\path",
        "aa",
        "naïve café",
        "日本語 🚀",
        "zzz-not-there",
        "the",
    ];

    it.each(queries)("query %j", async query => {
        for (const k of [1, 3, 8, 14, 40]) {
            await expectSameAsLangChain(tricky, query, k);
        }
    });

    it("pads with zero-score chunks in the order given", async () => {
        const chunks = chunksOf(["alpha", "beta", "gamma", "delta", "alpha beta"]);
        await expectSameAsLangChain(chunks, "gamma", 5);
        const ours = await new ChunkBM25Retriever({
            chunks,
            searchScope: "document",
            k: 5,
        }).invoke("gamma");
        expect(ours.map(d => d.pageContent)).toEqual([
            "gamma",
            "alpha",
            "beta",
            "delta",
            "alpha beta",
        ]);
    });

    it("keeps the given order when no chunk has a single word (every score NaN)", async () => {
        const chunks = chunksOf(["日本語", "!!!", "...", "🚀 🚀", "", "日本語 日本語"]);
        for (const query of ["日本語", "", "🚀", "board"]) {
            await expectSameAsLangChain(chunks, query, 6);
            await expectSameAsLangChain(chunks, query, 2);
        }
    });

    it("returns nothing for no chunks", async () => {
        await expectSameAsLangChain([], "board update", 5);
        expect(
            await new ChunkBM25Retriever({ chunks: [], searchScope: "company", k: 5 }).invoke(
                "board"
            )
        ).toEqual([]);
    });

    it("matches on random corpora and queries", async () => {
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
                const query = randomQuery(next);
                const k = [1, 4, 16, 32, size, size + 5][Math.floor(next() * 6)]!;
                await expectSameAsLangChain(chunks, query, k, "multi-document");
            }
        }
    });

    it("gives the same answer again once word counts are cached", async () => {
        const chunks = chunksOf([
            "board update key metrics",
            "metrics and more metrics",
            "nothing",
        ]);
        await expectSameAsLangChain(chunks, "metrics board", 3);
        await expectSameAsLangChain(chunks, "metrics board", 3);
    });

    it("counts a chunk again when its text changes length under the same id", async () => {
        const [short, other] = chunksOf(["metrics", "metrics and a few other words"]);
        await expectSameAsLangChain([short!, other!], "metrics", 2);
        // The same id with longer text, as an edit in place would leave it: a
        // count kept from before would still rank it first.
        const edited = {
            ...short!,
            content: "metrics among a great many other words that dilute it",
        };
        await expectSameAsLangChain([edited, other!], "metrics", 2);
    });
});
