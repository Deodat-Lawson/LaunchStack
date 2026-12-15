import { Document } from "@langchain/core/documents";
import { BaseRetriever } from "@langchain/core/retrievers";
import { describe, expect, it } from "vitest";

import {
    COUNT_ONCE,
    LONG_FILE_PASSAGES,
    LONG_FILE_PIECE_SHARE,
    PassageFusionRetriever,
    RANK_CONSTANT,
    WORKSPACE_PIECE_SHARE,
    filePieceCredit,
    fuseRankedLists,
    type PieceCredit,
    workspacePieceCredit,
} from "./fusion";

/**
 * The legs' rankings become one list: a passage earns weight / (rank + 60)
 * from each leg that found it, in full once per leg (its further pieces earn
 * a small share), and shows once.
 */

/** A passage (or a piece of one): parent id and text, as the legs return them. */
function piece(parent: number | undefined, text: string, extra: Record<string, unknown> = {}) {
    return new Document({
        pageContent: text,
        metadata: { ...(parent === undefined ? {} : { parentChunkId: parent }), ...extra },
    });
}

const rrf = (weight: number, rank: number) => weight / (rank + RANK_CONSTANT);

describe("fuseRankedLists", () => {
    it("counts a passage once per leg, at its best rank", () => {
        // Passage 1 is cut into four pieces that all came back; passage 2 has
        // one. The keyword leg put passage 2 first. Adding up pieces would put
        // passage 1 on top on the strength of its length alone.
        const lexical = [piece(2, "short answer"), piece(1, "long passage")];
        const vector = [
            piece(1, "long passage", { chunkId: 11 }),
            piece(2, "short answer", { chunkId: 21 }),
            piece(1, "long passage", { chunkId: 12 }),
            piece(1, "long passage", { chunkId: 13 }),
            piece(1, "long passage", { chunkId: 14 }),
        ];
        const fused = fuseRankedLists([lexical, vector], [0.5, 0.5]);
        // Equal scores (0.5/61 + 0.5/62 each): the first one the legs returned leads.
        expect(fused.map(d => d.metadata.parentChunkId)).toEqual([2, 1]);
    });

    it("gives a passage's further pieces their share when asked to", () => {
        const lexical = [piece(2, "b"), piece(1, "a")];
        const vector = [piece(1, "a"), piece(2, "b"), piece(1, "a")];
        const credit = { share: 0.25, typicalChars: 0 };
        const fused = fuseRankedLists([lexical, vector], [0.5, 0.5], credit);
        const a = rrf(0.5, 2) + rrf(0.5, 1) + 0.25 * rrf(0.5, 3);
        const b = rrf(0.5, 1) + rrf(0.5, 2);
        expect(a).toBeGreaterThan(b);
        expect(fused.map(d => d.pageContent)).toEqual(["a", "b"]);
        const once = fuseRankedLists([lexical, vector], [0.5, 0.5], COUNT_ONCE);
        expect(once.map(d => d.pageContent)).toEqual(["b", "a"]);
    });

    it("gives less to the further pieces of a passage longer than typical", () => {
        // Both passages come back twice. The long one, four times the typical
        // length, has more pieces to match with, so its second piece earns a
        // quarter of the share; the typical one's earns it all.
        const long = "l".repeat(40);
        const typical = "t".repeat(10);
        const vector = [piece(1, long), piece(2, typical), piece(1, long), piece(2, typical)];
        const scaled = fuseRankedLists([vector], [0.6], { share: 0.05, typicalChars: 10 });
        expect(scaled.map(d => d.pageContent)).toEqual([typical, long]);
        const unscaled = fuseRankedLists([vector], [0.6], { share: 0.05, typicalChars: 0 });
        expect(unscaled.map(d => d.pageContent)).toEqual([long, typical]);
    });

    it("ranks by weighted reciprocal rank across legs", () => {
        const lexical = [piece(1, "a"), piece(2, "b"), piece(3, "c")];
        const vector = [piece(3, "c"), piece(4, "d"), piece(1, "a")];
        const fused = fuseRankedLists([lexical, vector], [0.4, 0.6]);
        const scores = new Map([
            ["a", rrf(0.4, 1) + rrf(0.6, 3)],
            ["b", rrf(0.4, 2)],
            ["c", rrf(0.4, 3) + rrf(0.6, 1)],
            ["d", rrf(0.6, 2)],
        ]);
        const expected = [...scores.entries()].sort((x, y) => y[1] - x[1]).map(([text]) => text);
        expect(fused.map(d => d.pageContent)).toEqual(expected);
    });

    it("keeps the first entry the legs returned and says how many fell into it", () => {
        const lexical = [piece(1, "a", { source: "bm25", chunkId: 1 })];
        const vector = [
            piece(1, "a", { source: "vector_ann", chunkId: 11 }),
            piece(1, "a", { source: "vector_ann", chunkId: 12 }),
            piece(2, "b", { source: "vector_ann", chunkId: 21 }),
        ];
        const [first, second] = fuseRankedLists([lexical, vector], [0.4, 0.6]);
        expect(first!.metadata).toEqual({
            parentChunkId: 1,
            source: "bm25",
            chunkId: 1,
            mergedSiblings: 3,
        });
        expect(second!.metadata).toEqual({ parentChunkId: 2, source: "vector_ann", chunkId: 21 });
    });

    it("shows passages with the same text once, as the better-ranked", () => {
        // The same file uploaded twice: two passages, one text.
        const vector = [piece(7, "same words"), piece(8, "same words"), piece(9, "other")];
        const fused = fuseRankedLists([[], vector], [0.4, 0.6]);
        expect(fused.map(d => d.metadata.parentChunkId)).toEqual([7, 9]);
    });

    it("merges entries without a passage id by their text", () => {
        // Notes, company facts and graph rows name no parent chunk.
        const facts = [piece(undefined, "fact"), piece(undefined, "other fact")];
        const notes = [piece(undefined, "fact")];
        const fused = fuseRankedLists([facts, notes], [0.2, 0.15]);
        expect(fused.map(d => d.pageContent)).toEqual(["fact", "other fact"]);
        expect(fused[0]!.metadata.mergedSiblings).toBe(2);
    });

    it("needs one weight per list", () => {
        expect(() => fuseRankedLists([[piece(1, "a")]], [0.4, 0.6])).toThrow();
    });

    it("returns nothing for nothing", () => {
        expect(fuseRankedLists([[], []], [0.4, 0.6])).toEqual([]);
    });
});

/**
 * A binder of contracts, searched for one contract's clause. The question
 * names the contract's parties, so its title page comes first on both legs;
 * the page with the clause comes back in four pieces. Its passages run 1 to
 * 11 characters.
 */
function binderLegs(): [Document[], Document[]] {
    const lexical = [piece(1, "title page"), piece(3, "x"), piece(4, "y"), piece(2, "clause page")];
    const vector = [
        piece(1, "title page"),
        piece(2, "clause page"),
        piece(2, "clause page"),
        piece(3, "x"),
        piece(2, "clause page"),
        piece(2, "clause page"),
    ];
    return [lexical, vector];
}

const topOf = (credit: PieceCredit) =>
    fuseRankedLists(binderLegs(), [0.4, 0.6], credit)[0]!.pageContent;

describe("searching inside one file", () => {
    it("counts further pieces a tenth each from LONG_FILE_PASSAGES on, and not at all before", () => {
        const file = (corpusSize: number) => filePieceCredit({ corpusSize, meanPassageChars: 300 });
        expect(file(1)).toEqual(COUNT_ONCE);
        expect(file(LONG_FILE_PASSAGES - 1)).toEqual(COUNT_ONCE);
        expect(file(LONG_FILE_PASSAGES)).toEqual({ share: 0.1, typicalChars: 300 });
        expect(LONG_FILE_PIECE_SHARE).toBe(0.1);
    });

    it("lets the clause page beat the title page in a long file, not in a short one", () => {
        const file = (corpusSize: number) => filePieceCredit({ corpusSize, meanPassageChars: 11 });
        expect(topOf(file(20))).toBe("title page");
        expect(topOf(file(134))).toBe("clause page");
    });
});

describe("searching across files", () => {
    it("counts further pieces a twentieth each, against the passages' average length", () => {
        expect(workspacePieceCredit({ corpusSize: 5000, meanPassageChars: 300 })).toEqual({
            share: 0.05,
            typicalChars: 300,
        });
        expect(WORKSPACE_PIECE_SHARE).toBe(0.05);
    });

    it("lets a clause page of typical length beat the title page, not a much longer one", () => {
        const across = (meanPassageChars: number) =>
            workspacePieceCredit({ corpusSize: 5000, meanPassageChars });
        expect(topOf(across(11))).toBe("clause page");
        // Passages of 2 characters on average make the 11-character clause
        // page long: its further pieces earn 2/11 of a twentieth, too little.
        expect(topOf(across(2))).toBe("title page");
    });
});

/** A leg that returns a fixed list. */
class FixedLeg extends BaseRetriever {
    lc_namespace = ["test", "fixed"];

    constructor(private readonly docs: Document[]) {
        super();
    }

    async _getRelevantDocuments(): Promise<Document[]> {
        return this.docs;
    }
}

describe("PassageFusionRetriever", () => {
    it("runs every leg and merges with the credit it was given", async () => {
        const [lexical, vector] = binderLegs();
        const retrievers = [new FixedLeg(lexical), new FixedLeg(vector)];
        const plain = await new PassageFusionRetriever({ retrievers, weights: [0.4, 0.6] }).invoke(
            "q"
        );
        const long = await new PassageFusionRetriever({
            retrievers,
            weights: [0.4, 0.6],
            pieceCredit: filePieceCredit({ corpusSize: 134, meanPassageChars: 11 }),
        }).invoke("q");
        expect(plain.map(d => d.pageContent)).toEqual(["title page", "clause page", "x", "y"]);
        expect(long[0]!.pageContent).toBe("clause page");
    });

    it("needs a weight per leg", () => {
        expect(
            () => new PassageFusionRetriever({ retrievers: [new FixedLeg([])], weights: [] })
        ).toThrow();
    });
});
