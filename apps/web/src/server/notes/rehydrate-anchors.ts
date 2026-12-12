/**
 * Re-anchor sticky notes against a newly-processed document version.
 *
 * Anchors use the W3C Web Annotation pattern: a format-native `primary`
 * plus a durable `quote` (exact text with optional prefix/suffix). When a
 * new version is uploaded, the primary anchor (e.g. page + quads) is
 * almost always invalid — pagination shifts, OCR re-extracts, etc. — but
 * the quoted span usually still exists, possibly in a new location.
 *
 * Strategy per note:
 *   1. Already on the new version → skip (idempotent).
 *   2. Exact match against the new version's context chunks, then against
 *      two neighbouring chunks read as one (a quote can cross a chunk
 *      boundary) → mark `resolved`, update `primary.page` to the page the
 *      match starts on.
 *   3. Fuzzy match via `diff-match-patch` (the same library Hypothes.is
 *      uses via dom-anchor-text-quote) with a reflow-tolerant threshold
 *      → mark `drifted`, update `primary.page` to the best match.
 *   4. Neither → mark `orphaned`. We DO NOT move the note's versionId in
 *      this case: keeping it pinned to the original version preserves the
 *      truthful statement "this note was written against v3" and lets
 *      future code re-try rehydration against intervening versions.
 *
 * Both sides are compared in a folded form (`matchKey`): a quote comes from
 * the viewer's text layer and a chunk from OCR, and the two disagree on
 * typography (curly quotes, hyphen code points, a word hyphenated across a
 * line) while saying the same words. When a phrase occurs more than once,
 * the match nearest the note's previous page wins, so a highlight on a
 * heading does not jump to the table of contents.
 *
 * The embedding is regenerated for resolved/drifted notes because
 * `documentNoteEmbeddings.versionId` is a derived field used by retrievers
 * to scope results to the current version.
 */

import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import DiffMatchPatch from "diff-match-patch";

import { quotableText, storedContextHeading } from "@launchstack/conversion/ocr/chunker";
import { db } from "~/server/db";
import { documentContextChunks } from "@launchstack/store/schema";
import { type NoteAnchor, type AnchorStatus } from "~/server/db/schema";
import { documentNotes } from "~/server/db/schema";
import { requestNoteEmbedding } from "./embed-note";

// Fuzzy matcher knobs.
//
//   Match_Threshold lives on [0, 1]: 0 = exact, 1 = anything. 0.3 allows
//   reflow / whitespace changes and minor edits without crossing into
//   "semantically unrelated content" territory.
//
//   Match_Distance is the half-life of the location penalty. Large values
//   make location irrelevant, which is what we want here — the quote may
//   have moved many KB across the doc after re-OCR.
const MATCH_THRESHOLD = 0.3;
const MATCH_DISTANCE = 10_000;

export interface RehydrationResult {
    documentId: number;
    versionId: number;
    considered: number;
    resolved: number;
    drifted: number;
    orphaned: number;
    skipped: number;
    /** Notes the matcher could not process; left as they were and logged. */
    failed: number;
}

interface ChunkRow {
    id: number | bigint;
    pageNumber: number | null;
    content: string;
}

/**
 * Run anchor rehydration for every anchored note on a document, against
 * the chunks already ingested for `newVersionId`. Idempotent: re-running
 * after a successful pass is a no-op.
 *
 * Throws if chunks for the target version are not yet in the DB — this
 * signals to the Inngest retry layer that the OCR pipeline hasn't
 * finished, and we should wait.
 */
export async function rehydrateNotesForDocument(
    documentId: number,
    newVersionId: number
): Promise<RehydrationResult> {
    const notes = await db
        .select()
        .from(documentNotes)
        .where(
            and(eq(documentNotes.documentId, String(documentId)), isNotNull(documentNotes.anchor))
        );

    const result: RehydrationResult = {
        documentId,
        versionId: newVersionId,
        considered: notes.length,
        resolved: 0,
        drifted: 0,
        orphaned: 0,
        skipped: 0,
        failed: 0,
    };

    if (notes.length === 0) return result;

    const chunks = await fetchChunksForVersion(documentId, newVersionId);
    if (chunks.length === 0) {
        // OCR pipeline hasn't populated chunks yet. Let the caller retry.
        throw new Error(
            `[rehydrate] no context chunks for document=${documentId} version=${newVersionId} yet`
        );
    }

    const dmp = new DiffMatchPatch();
    dmp.Match_Threshold = MATCH_THRESHOLD;
    dmp.Match_Distance = MATCH_DISTANCE;

    const newVersionBig = BigInt(newVersionId);

    for (const note of notes) {
        if (note.versionId === newVersionBig) {
            result.skipped += 1;
            continue;
        }
        const anchor = (note.anchor ?? null) as NoteAnchor | null;
        if (!anchor?.quote?.exact) {
            result.skipped += 1;
            continue;
        }

        // One note the matcher cannot handle must not hold back the others:
        // a retry would fail the same way, and every note after it would
        // stay on the old version. Database errors below still throw, so
        // the event retries for those.
        let outcome: MatchOutcome;
        try {
            outcome = matchQuoteInChunks(anchor.quote.exact, chunks, dmp, previousPage(anchor));
        } catch (error) {
            result.failed += 1;
            console.warn(
                `[rehydrate] note ${String(note.id)} on document=${documentId} left as it was:`,
                error
            );
            continue;
        }
        const nextAnchor = rebuildAnchor(anchor, outcome);
        const status: AnchorStatus = outcome.kind;

        // Orphaned notes keep their original versionId — the quote no
        // longer lives in this version, so moving them would be a lie.
        // Resolved/drifted advance to the new version.
        const nextVersionId = status === "orphaned" ? note.versionId : newVersionBig;

        await db
            .update(documentNotes)
            .set({
                anchor: nextAnchor,
                anchorStatus: status,
                versionId: nextVersionId,
            })
            .where(eq(documentNotes.id, note.id));

        if (status === "resolved") result.resolved += 1;
        else if (status === "drifted") result.drifted += 1;
        else result.orphaned += 1;

        // Re-embed so the vector's versionId tag matches what the note now
        // says. Durable via the outbox — the worker retries on failure
        // without reverting the anchor update.
        await requestNoteEmbedding(note.id, "updated");
    }

    return result;
}

async function fetchChunksForVersion(documentId: number, versionId: number): Promise<ChunkRow[]> {
    const rows = await db
        .select({
            id: documentContextChunks.id,
            pageNumber: documentContextChunks.pageNumber,
            content: documentContextChunks.content,
        })
        .from(documentContextChunks)
        .where(
            and(
                eq(documentContextChunks.documentId, BigInt(documentId)),
                eq(documentContextChunks.versionId, BigInt(versionId))
            )
        )
        .orderBy(asc(documentContextChunks.pageNumber), asc(documentContextChunks.id));
    return rows;
}

/**
 * `index` is where the match starts, as an offset into the chunk's searched
 * text: its section heading, then its body, in match-key form. `page` is the
 * page it starts on when that is known more closely than the chunk's first
 * page.
 */
export type MatchOutcome =
    | { kind: "resolved"; chunk: ChunkRow; index: number; page?: number }
    | { kind: "drifted"; chunk: ChunkRow; index: number; page?: number }
    | { kind: "orphaned" };

/**
 * The longest pattern diff-match-patch's Bitap search takes (its
 * `Match_MaxBits`); past it `match_main` throws "Pattern too long for this
 * browser." A longer quote is found by its two ends instead, as the
 * library's own `patch_apply` does.
 */
const MAX_FUZZY_PATTERN = 32;

/** Text searched as one string, and the chunk a match in it belongs to. */
interface SearchWindow {
    chunk: ChunkRow;
    text: string;
    /** A match counts only if it starts before this offset, inside `chunk`. */
    startsBefore: number;
    /** The next chunk's first page: a match in `chunk` starts no later. */
    lastPage: number | null;
}

interface Hit {
    chunk: ChunkRow;
    index: number;
    lastPage: number | null;
}

/**
 * Find a note's quote in a version's chunks. `nearPage` is the page the note
 * was on; when the quote occurs more than once, the occurrence nearest it wins.
 */
export function matchQuoteInChunks(
    quote: string,
    chunks: ChunkRow[],
    dmp: DiffMatchPatch,
    nearPage?: number
): MatchOutcome {
    const key = matchKey(quote);
    if (!key) return { kind: "orphaned" };
    const texts = chunks.map(chunk => documentText(chunk.content));
    const lastPage = (i: number) => chunks[i + 1]?.pageNumber ?? null;
    const single: SearchWindow[] = chunks.map((chunk, i) => ({
        chunk,
        text: texts[i]!.withHeading,
        startsBefore: texts[i]!.withHeading.length,
        lastPage: lastPage(i),
    }));
    // A quote that crosses into the next chunk is found in the two read as
    // one. The next chunk's heading sits between them only when it starts a
    // new section; within a section the page has no heading there.
    const pairs: SearchWindow[] = chunks.slice(0, -1).map((chunk, i) => {
        const here = texts[i]!;
        const next = texts[i + 1]!;
        const nextText = next.heading === here.heading ? next.body : next.withHeading;
        return {
            chunk,
            text: `${here.withHeading} ${nextText}`,
            startsBefore: here.withHeading.length,
            lastPage: lastPage(i),
        };
    });

    // 1) Exact, in the folded form, so line wrapping and typography don't
    //    count as a change.
    for (const windows of [single, pairs]) {
        const hit = nearest(
            findIn(windows, text => text.indexOf(key)),
            nearPage
        );
        if (hit) return { kind: "resolved", ...placed(hit, nearPage) };
    }

    // 2) Fuzzy. `match_main` is Bitap with a score that blends edit distance
    //    and a location penalty; with loc=0 and MATCH_DISTANCE it accepts a
    //    match anywhere in a chunk within MATCH_THRESHOLD.
    for (const windows of [single, pairs]) {
        const hit = nearest(
            findIn(windows, text => fuzzyIndex(text, key, dmp)),
            nearPage
        );
        if (hit) return { kind: "drifted", ...placed(hit, nearPage) };
    }

    return { kind: "orphaned" };
}

/** A chunk's text in match-key form, with and without its section heading. */
interface ChunkText {
    heading: string | undefined;
    body: string;
    withHeading: string;
}

/**
 * A chunk's text as the document has it, for finding a quote in. The quote
 * was selected in the document, so the breadcrumb and escapes the index
 * added are dropped (`quotableText`) — but a section's heading is kept only
 * in that breadcrumb, so it goes back in front of the text, where the page
 * has it. Without it a highlight on a heading is only found in the table of
 * contents.
 */
function documentText(content: string): ChunkText {
    const heading = storedContextHeading(content);
    const body = matchKey(quotableText(content));
    const headingKey = heading ? matchKey(heading) : "";
    return {
        heading,
        body,
        withHeading: [headingKey, body].filter(Boolean).join(" "),
    };
}

/**
 * The form a quote and a chunk are compared in. A PDF's text layer (where a
 * highlight's quote comes from) and the OCR of the same page agree on the
 * words but not on typography: curly or straight quotes, which hyphen code
 * point, a word hyphenated at a line end ("automati‐ cally") or not,
 * ligatures ("ﬁ"). Those are folded away along with runs of whitespace.
 * Hyphens are dropped outright, so "anti- entropy" and "anti-entropy"
 * agree; the key is only ever compared, never shown.
 */
export function matchKey(text: string): string {
    return text
        .normalize("NFKC")
        .replace(/[‘’‚‛]/g, "'")
        .replace(/[“”„‟]/g, '"')
        .replace(/­/g, "")
        .replace(/[-‐‑]\s*/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function fuzzyIndex(text: string, key: string, dmp: DiffMatchPatch): number {
    if (key.length <= MAX_FUZZY_PATTERN) return dmp.match_main(text, key, 0);
    // Both ends must be found, in order, about a quote's length apart.
    const start = dmp.match_main(text, key.slice(0, MAX_FUZZY_PATTERN), 0);
    if (start < 0) return -1;
    const tailAt = start + key.length - MAX_FUZZY_PATTERN;
    const end = dmp.match_main(text, key.slice(-MAX_FUZZY_PATTERN), tailAt);
    if (end < start) return -1;
    const span = end + MAX_FUZZY_PATTERN - start;
    return span >= key.length / 2 && span <= key.length * 1.5 ? start : -1;
}

function findIn(windows: SearchWindow[], find: (text: string) => number): Hit[] {
    const hits: Hit[] = [];
    for (const window of windows) {
        const index = find(window.text);
        if (index >= 0 && index < window.startsBefore) {
            hits.push({ chunk: window.chunk, index, lastPage: window.lastPage });
        }
    }
    return hits;
}

/**
 * The pages a hit can start on: from its chunk's first page to the next
 * chunk's, since a chunk records only the page its text starts on.
 */
function pagesOf(hit: Hit): [number, number] | null {
    const first = hit.chunk.pageNumber;
    if (first == null) return null;
    return [first, Math.max(first, hit.lastPage ?? first)];
}

/** How far `page` is from the pages a hit can start on; 0 when within them. */
function distanceFrom(hit: Hit, page: number): number {
    const pages = pagesOf(hit);
    if (!pages) return Infinity;
    if (page < pages[0]) return pages[0] - page;
    if (page > pages[1]) return page - pages[1];
    return 0;
}

/**
 * The hit nearest `page`; the first hit when there is no page to go by. Two
 * hits that can both start on it (a chunk followed by a gap in the pages
 * claims the whole gap) go to the one whose own first page is nearer.
 */
function nearest(hits: Hit[], page: number | undefined): Hit | undefined {
    if (page === undefined) return hits[0];
    const firstPageDistance = (hit: Hit) =>
        hit.chunk.pageNumber == null ? Infinity : Math.abs(hit.chunk.pageNumber - page);
    let best: Hit | undefined;
    for (const hit of hits) {
        if (!best) {
            best = hit;
            continue;
        }
        const byRange = distanceFrom(hit, page) - distanceFrom(best, page);
        if (byRange < 0 || (byRange === 0 && firstPageDistance(hit) < firstPageDistance(best))) {
            best = hit;
        }
    }
    return best;
}

/**
 * The outcome's fields for a hit. A note's previous page is kept when the
 * hit can start on it: re-reading the same file must not move a highlight
 * to the page its chunk happens to begin on.
 */
function placed(hit: Hit, nearPage: number | undefined) {
    const page = nearPage !== undefined && distanceFrom(hit, nearPage) === 0 ? nearPage : undefined;
    return { chunk: hit.chunk, index: hit.index, ...(page === undefined ? {} : { page }) };
}

/** The page a note was on before this version, when its anchor says. */
function previousPage(anchor: NoteAnchor): number | undefined {
    return anchor.primary?.kind === "pdf" ? anchor.primary.page : undefined;
}

/**
 * Return a new anchor with the `primary` updated to reflect the new
 * version's layout. For PDFs, we update the page number to the matched
 * chunk's page (quads require the viewer; we recompute them when the
 * user next opens the note in a PDF.js-capable renderer).
 */
export function rebuildAnchor(anchor: NoteAnchor, outcome: MatchOutcome): NoteAnchor {
    if (outcome.kind === "orphaned") {
        // Drop primary — it no longer points anywhere truthful.
        const rest: NoteAnchor = { ...anchor };
        delete rest.primary;
        return rest;
    }

    const page = outcome.page ?? outcome.chunk.pageNumber ?? undefined;
    if (anchor.type === "pdf" && typeof page === "number") {
        // Everything else the primary carries rides along — a highlight's
        // colour is stored there, and a re-embed turned every pink one
        // yellow when this rebuilt the primary from nothing.
        const previous = anchor.primary?.kind === "pdf" ? anchor.primary : undefined;
        return {
            ...anchor,
            primary: { ...previous, kind: "pdf", page, quads: [] },
        };
    }
    return anchor;
}

/**
 * Wait for at least one context chunk for `(documentId, versionId)` to
 * exist, polling with exponential backoff. Used by the Inngest handler to
 * bridge the gap between the "new version inserted" event and the OCR
 * pipeline actually finishing — without coupling the two functions
 * directly. Returns `true` if chunks appeared, `false` if the budget
 * elapsed.
 */
export async function waitForVersionChunks(
    documentId: number,
    versionId: number,
    opts: { maxWaitMs?: number; initialDelayMs?: number } = {}
): Promise<boolean> {
    const maxWait = opts.maxWaitMs ?? 180_000; // 3 min default
    let delay = opts.initialDelayMs ?? 2_000;
    const start = Date.now();

    while (Date.now() - start < maxWait) {
        const [row] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(documentContextChunks)
            .where(
                and(
                    eq(documentContextChunks.documentId, BigInt(documentId)),
                    eq(documentContextChunks.versionId, BigInt(versionId))
                )
            );
        if ((row?.n ?? 0) > 0) return true;
        await new Promise(r => setTimeout(r, delay));
        delay = Math.min(delay * 1.6, 15_000);
    }
    return false;
}
