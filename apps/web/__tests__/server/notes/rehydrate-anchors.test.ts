import DiffMatchPatch from "diff-match-patch";

import {
    matchKey,
    matchQuoteInChunks,
    rebuildAnchor,
    rehydrateNotesForDocument,
} from "~/server/notes/rehydrate-anchors";
import type { NoteAnchor } from "~/server/db/schema";

const mockDb = { select: jest.fn(), update: jest.fn() };
jest.mock("~/server/db", () => ({
    get db() {
        return mockDb;
    },
}));
jest.mock("~/server/notes/embed-note", () => ({ requestNoteEmbedding: jest.fn() }));

/** The matcher as the job sets it up. */
function matcher(): DiffMatchPatch {
    const dmp = new DiffMatchPatch();
    dmp.Match_Threshold = 0.3;
    dmp.Match_Distance = 10_000;
    return dmp;
}

/**
 * What a note's anchor becomes on a new version of its document. The page
 * follows the matched chunk and the quads are dropped (the viewer finds the
 * quote again); everything else on the anchor stays.
 */
describe("rebuildAnchor", () => {
    const chunk = { id: 9, pageNumber: 4, content: "net revenue fell" };
    const highlight: NoteAnchor = {
        type: "pdf",
        primary: {
            kind: "pdf",
            page: 1,
            quads: [[0.1, 0.2, 0.5, 0.24]],
            color: "pink",
        },
        quote: { exact: "net revenue fell" },
    };

    it("keeps a highlight's colour when the passage is found again", () => {
        expect(rebuildAnchor(highlight, { kind: "resolved", chunk, index: 0 })).toEqual({
            type: "pdf",
            primary: { kind: "pdf", page: 4, quads: [], color: "pink" },
            quote: { exact: "net revenue fell" },
        });
        expect(rebuildAnchor(highlight, { kind: "drifted", chunk, index: 3 }).primary).toEqual({
            kind: "pdf",
            page: 4,
            quads: [],
            color: "pink",
        });
    });

    it("leaves an ordinary note without a colour", () => {
        const note: NoteAnchor = { ...highlight, primary: { kind: "pdf", page: 1, quads: [] } };
        expect(rebuildAnchor(note, { kind: "resolved", chunk, index: 0 }).primary).toEqual({
            kind: "pdf",
            page: 4,
            quads: [],
        });
    });

    it("puts the note on the page the match starts on when that is known", () => {
        expect(
            rebuildAnchor(highlight, { kind: "resolved", chunk, index: 0, page: 5 }).primary
        ).toMatchObject({ kind: "pdf", page: 5 });
    });

    it("drops the primary of an orphaned note, keeping its quote", () => {
        expect(rebuildAnchor(highlight, { kind: "orphaned" })).toEqual({
            type: "pdf",
            quote: { exact: "net revenue fell" },
        });
    });
});

/**
 * A note's quote was selected in the document, so it is found again in the
 * document's own words: the chunk's breadcrumb and the escape on an OCR'd
 * line that opens like a heading are the index's, not the document's.
 */
describe("matchQuoteInChunks", () => {
    const chunk = {
        id: 3,
        pageNumber: 2,
        content: "Example guide › Chapter One\n\nThe listing.\n\\# SPARQL\nSELECT ?s",
    };

    it("finds a quote across an escaped line exactly, not as drift", () => {
        const outcome = matchQuoteInChunks("listing. # SPARQL SELECT", [chunk], matcher());
        expect(outcome).toMatchObject({ kind: "resolved", chunk });
    });

    it("reads past typography the text layer and the OCR disagree on", () => {
        // A highlight's quote comes from the PDF's text layer: curly quotes,
        // a hyphen code point, a word broken at a line end.
        const ocr = {
            id: 4,
            pageNumber: 7,
            content:
                'Guide › Storage\n\nOn restart the "write-ahead log" is replayed automatically.',
        };
        const quote = "the \u201Cwrite\u2010ahead log\u201D is replayed automati\u2010 cally";
        expect(matchQuoteInChunks(quote, [ocr], matcher())).toMatchObject({
            kind: "resolved",
            chunk: ocr,
        });
    });

    it("finds a long quote with an edit as drift instead of throwing", () => {
        // diff-match-patch takes at most 32 characters of pattern; a longer
        // quote used to throw "Pattern too long for this browser." and stop
        // every note after it from moving.
        const report = {
            id: 5,
            pageNumber: 3,
            content:
                "Report › Results\n\nIn the third quarter net revenue fell by twelve percent against the prior year, driven by lower volumes in every region.",
        };
        const quote =
            "net revenue fell by 12 percent against the prior year, driven by lower volumes in every region";
        expect(quote.length).toBeGreaterThan(32);
        expect(matchQuoteInChunks(quote, [report], matcher())).toMatchObject({
            kind: "drifted",
            chunk: report,
        });
    });

    it("does not take a long quote whose two ends are far apart", () => {
        const scattered = {
            id: 6,
            pageNumber: 3,
            content: `Report › Results\n\nNet revenue fell by twelve percent. ${"The log keeps every write in order and the replicas follow it. ".repeat(10)}That was driven by lower volumes in every region.`,
        };
        const quote =
            "Net revenue fell by twelve percent, driven by lower volumes in every region.";
        expect(matchQuoteInChunks(quote, [scattered], matcher())).toEqual({ kind: "orphaned" });
    });

    it("finds a quote that crosses into the next chunk, on the page it starts on", () => {
        const first = {
            id: 7,
            pageNumber: 4,
            content:
                "Guide › Replication\n\nEvery write goes to the leader first, and the followers",
        };
        const second = {
            id: 8,
            pageNumber: 5,
            content: "Guide › Replication\n\napply it in the same order as the leader.",
        };
        const quote = "and the followers apply it in the same order";
        expect(matchQuoteInChunks(quote, [first, second], matcher(), 5)).toEqual({
            kind: "resolved",
            chunk: first,
            index: expect.any(Number),
            page: 5,
        });
        // With no page to go by, the chunk's own first page stands.
        expect(matchQuoteInChunks(quote, [first, second], matcher())).not.toHaveProperty("page");
    });

    it("finds a section heading, and the one nearest the note's page", () => {
        // The heading is kept only in each chunk's breadcrumb; the contents
        // page has it as text.
        const contents = {
            id: 9,
            pageNumber: 2,
            content: "Guide\n\nSecondary Indexes 206\nRebalancing 209",
        };
        const section = {
            id: 10,
            pageNumber: 206,
            content:
                "Guide › Partitioning › Secondary Indexes\n\nThe schemes so far rely on a key.",
        };
        const chunks = [contents, section];
        expect(matchQuoteInChunks("Secondary Indexes", chunks, matcher(), 206)).toMatchObject({
            kind: "resolved",
            chunk: section,
            page: 206,
        });
        expect(matchQuoteInChunks("Secondary Indexes", chunks, matcher(), 3)).toMatchObject({
            kind: "resolved",
            chunk: contents,
        });
    });

    it("orphans a quote this version does not have", () => {
        expect(
            matchQuoteInChunks(
                "a passage that was cut from this edition entirely",
                [chunk],
                matcher()
            )
        ).toEqual({ kind: "orphaned" });
    });
});

describe("matchKey", () => {
    it("folds quotes, hyphens, ligatures and whitespace", () => {
        expect(matchKey("\u201Cof\uFB01ce\u201D  anti\u2010 entropy\nit\u2019s")).toBe(
            '"office" antientropy it\'s'
        );
    });
});

/**
 * The job over a document's notes. One note the matcher cannot handle is
 * counted and left as it was; the others still move to the new version.
 */
describe("rehydrateNotesForDocument", () => {
    const chunks = [
        {
            id: 1,
            pageNumber: 12,
            content: "Guide › Replication\n\nEvery write goes to the leader first.",
        },
    ];

    function note(id: number, quote: string) {
        return {
            id,
            versionId: 1n,
            anchor: {
                type: "pdf",
                primary: { kind: "pdf", page: 12, quads: [] },
                quote: { exact: quote },
            },
        };
    }

    afterEach(() => jest.restoreAllMocks());

    it("moves the notes it can and counts the one it cannot", async () => {
        mockDb.select
            .mockReturnValueOnce({
                from: () => ({
                    where: async () => [
                        note(1, "the matcher cannot handle this one"),
                        note(2, "Every write goes to the leader first"),
                    ],
                }),
            })
            .mockReturnValueOnce({
                from: () => ({ where: () => ({ orderBy: async () => chunks }) }),
            });
        const updates: unknown[] = [];
        mockDb.update.mockReturnValue({
            set: (values: unknown) => ({
                where: async () => {
                    updates.push(values);
                },
            }),
        });
        const matchMain = DiffMatchPatch.prototype.match_main;
        jest.spyOn(DiffMatchPatch.prototype, "match_main").mockImplementation(function (
            this: DiffMatchPatch,
            text: string,
            pattern: string,
            loc: number
        ) {
            if (pattern.includes("cannot handle")) throw new Error("matcher failed");
            return matchMain.call(this, text, pattern, loc);
        });
        jest.spyOn(console, "warn").mockImplementation(() => {});

        const result = await rehydrateNotesForDocument(174, 2);

        expect(result).toMatchObject({ considered: 2, resolved: 1, failed: 1, orphaned: 0 });
        expect(updates).toEqual([
            expect.objectContaining({ anchorStatus: "resolved", versionId: 2n }),
        ]);
    });
});
