/**
 * Merging the legs' rankings into one: weighted reciprocal-rank fusion, one
 * entry per passage.
 *
 * Every leg ranks what it found, best first. A passage earns
 * `weight / (rank + 60)` from each leg that found it, so a passage two legs
 * agree on beats one that only a single leg ranked highly.
 *
 * A passage counts in full once per leg, at its best rank. The vector leg
 * ranks pieces of passages (a passage cut into eight pieces can come back
 * eight times), and LangChain's ensemble, which this replaces, added up every
 * piece in full: a long passage that matched loosely in many pieces then beat
 * the short passage that answered the question.
 *
 * Further pieces still say something, so each earns a small share
 * (`PieceCredit`): a twentieth across files, a tenth inside one long file,
 * nothing inside a short file, and less for a passage longer than the
 * searched passages' average, which has more pieces to match with. In a
 * short file the vector list holds much of the file, so a passage turns up
 * several times just by being long. Across a workspace or in a long file (a
 * binder of contracts, a manual) it holds a few percent, and turning up
 * several times means matching in several places: the page with the
 * asked-about clause then beats the contract's title page, which only shares
 * the party names the question used to say which contract.
 *
 * What a passage is: its parent (context) chunk id when the leg names one
 * (keyword, vector and graph legs do), otherwise its text (notes and company
 * facts). Two passages with
 * the same text (a file uploaded twice) show once, as the better-ranked.
 * The entry kept for a passage is the first one the legs returned, legs in
 * order (lexical first), each best first; `mergedSiblings` says how many leg
 * entries fell into it. Equal scores keep that same order.
 */
import type { CallbackManagerForRetrieverRun } from "@langchain/core/callbacks/manager";
import { Document } from "@langchain/core/documents";
import { BaseRetriever } from "@langchain/core/retrievers";

/** The reciprocal-rank constant (Cormack et al.'s 60, as LangChain used). */
export const RANK_CONSTANT = 60;

/**
 * How a passage's further pieces in one leg's list count. Each earns `share`
 * of what it would earn alone, scaled by `typicalChars / length` for a
 * passage longer than `typicalChars` (the searched passages' average length;
 * 0 leaves the share unscaled).
 */
export interface PieceCredit {
    share: number;
    typicalChars: number;
}

/** Count each passage once per leg: further pieces earn nothing. */
export const COUNT_ONCE: PieceCredit = { share: 0, typicalChars: 0 };

/*
 * The shares were set on the accuracy tests of 2026-12-08: 8,000+ searches
 * over finance posts, single contracts, contract binders and a real
 * workspace, scored before and after.
 */

/**
 * Searching across files (a workspace, a folder, a selection). Counting once
 * cost binder questions asked across their workspace 6 points of first place;
 * a twentieth gains them 3, and keeps all but 2 to 7 of the 25 to 38 points
 * the other tests gain. Unscaled by length, long finance posts win on length
 * (first place 60% instead of 64.5%).
 */
export const WORKSPACE_PIECE_SHARE = 0.05;

/**
 * Searching inside one file, a file this many passages long or longer is
 * long. Single contracts run 1–89 passages (median 9), contract binders
 * 63–206. 50 and 60 rank alike; 15 cost single contracts 3 points of first
 * place.
 */
export const LONG_FILE_PASSAGES = 50;

/** Inside one long file, a tenth (0.05 to 0.1 all keep binders level). Inside a short file, nothing. */
export const LONG_FILE_PIECE_SHARE = 0.1;

/** The searched passages, as the lexical leg (which holds all of them) knows them. */
export interface SearchedPassages {
    /** How many there are. */
    readonly corpusSize: number;
    /** Their average length in characters. */
    readonly meanPassageChars: number;
}

/** The credit for a search across files: a workspace, a folder, a selection. */
export function workspacePieceCredit(passages: SearchedPassages): PieceCredit {
    return { share: WORKSPACE_PIECE_SHARE, typicalChars: passages.meanPassageChars };
}

/** The credit for a search inside one file. */
export function filePieceCredit(passages: SearchedPassages): PieceCredit {
    return passages.corpusSize >= LONG_FILE_PASSAGES
        ? { share: LONG_FILE_PIECE_SHARE, typicalChars: passages.meanPassageChars }
        : COUNT_ONCE;
}

/** What a further piece of this passage earns, relative to counting in full. */
function furtherPieceShare(credit: PieceCredit, doc: Document): number {
    if (credit.share <= 0) return 0;
    const length = doc.pageContent.length;
    return credit.typicalChars > 0 && length > credit.typicalChars
        ? (credit.share * credit.typicalChars) / length
        : credit.share;
}

/** The passage an entry belongs to. */
function passageKey(doc: Document): string {
    const raw = (doc.metadata as { parentChunkId?: unknown } | undefined)?.parentChunkId;
    return typeof raw === "number" && Number.isFinite(raw) ? `p:${raw}` : `t:${doc.pageContent}`;
}

interface Passage {
    doc: Document;
    score: number;
    entries: number;
    order: number;
}

/**
 * Fuse ranked lists (one per leg, best first) with these weights: one entry
 * per passage, best first.
 */
export function fuseRankedLists(
    lists: Document[][],
    weights: number[],
    credit: PieceCredit = COUNT_ONCE
): Document[] {
    if (lists.length !== weights.length) {
        throw new Error(
            "Number of retrieved document lists must be equal to the number of weights."
        );
    }
    const passages = new Map<string, Passage>();
    lists.forEach((list, leg) => {
        const weight = weights[leg]!;
        const counted = new Set<string>();
        list.forEach((doc, index) => {
            const key = passageKey(doc);
            let passage = passages.get(key);
            if (!passage) {
                passage = { doc, score: 0, entries: 0, order: passages.size };
                passages.set(key, passage);
            }
            passage.entries++;
            const share = counted.has(key) ? furtherPieceShare(credit, doc) : 1;
            counted.add(key);
            if (share > 0) passage.score += (share * weight) / (index + 1 + RANK_CONSTANT);
        });
    });

    const ranked = [...passages.values()].sort((a, b) => b.score - a.score || a.order - b.order);
    const texts = new Set<string>();
    const fused: Document[] = [];
    for (const passage of ranked) {
        if (texts.has(passage.doc.pageContent)) continue;
        texts.add(passage.doc.pageContent);
        fused.push(
            passage.entries > 1
                ? new Document({
                      pageContent: passage.doc.pageContent,
                      metadata: { ...passage.doc.metadata, mergedSiblings: passage.entries },
                      ...(passage.doc.id === undefined ? {} : { id: passage.doc.id }),
                  })
                : passage.doc
        );
    }
    return fused;
}

export interface PassageFusionRetrieverFields {
    retrievers: BaseRetriever[];
    weights: number[];
    /** How further pieces count (`fuseRankedLists`); `COUNT_ONCE` if left out. */
    pieceCredit?: PieceCredit;
}

/**
 * Runs every leg on the query and fuses their rankings (`fuseRankedLists`).
 * Each leg reports as a child of this retriever's run, so a search is one
 * trace with one run per leg.
 */
export class PassageFusionRetriever extends BaseRetriever {
    lc_namespace = ["launchstack", "retrievers", "passage_fusion"];

    static lc_name() {
        return "PassageFusionRetriever";
    }

    readonly retrievers: BaseRetriever[];
    readonly weights: number[];
    readonly pieceCredit: PieceCredit;

    constructor(fields: PassageFusionRetrieverFields) {
        super();
        if (fields.retrievers.length !== fields.weights.length) {
            throw new Error("Each retriever needs a weight.");
        }
        this.retrievers = fields.retrievers;
        this.weights = fields.weights;
        this.pieceCredit = fields.pieceCredit ?? COUNT_ONCE;
    }

    async _getRelevantDocuments(
        query: string,
        runManager?: CallbackManagerForRetrieverRun
    ): Promise<Document[]> {
        const lists = await Promise.all(
            this.retrievers.map((retriever, i) =>
                retriever.invoke(query, { callbacks: runManager?.getChild(`retriever_${i + 1}`) })
            )
        );
        return fuseRankedLists(lists, this.weights, this.pieceCredit);
    }
}
