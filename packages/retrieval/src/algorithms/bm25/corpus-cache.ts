/**
 * Lexical corpora kept between searches.
 *
 * The lexical leg scores every current chunk in scope, so each search used to
 * pull all of their text over the wire — some 3 MB for a workspace of a
 * thousand sections — though a version's chunks never change once written.
 * A kept corpus is reused only while its fingerprint still matches the
 * database: per document, its current version, title and folder, its number
 * of chunks and its highest chunk id. Chunks are only ever inserted or
 * deleted, never rewritten, and ids only grow, so any change to a document's
 * chunks moves the count or the highest id; a re-embed is a new version; a
 * rename or move changes the title or folder the rows carry. The fingerprint
 * is one small grouped read. On a miss the corpus loads with the same query
 * as before, so a corpus, and the order of its rows (which the lexical leg's
 * tie-breaking follows), is what a fresh load returns.
 *
 * Entries are keyed by what was asked for (the document, the document ids, or
 * the company and scope) and evicted least recently used past a character
 * budget; a corpus larger than the whole budget is never kept. A returned
 * corpus is shared: callers must not modify it.
 */
import type { ChunkRow } from "../../search-types";

interface Entry {
    fingerprint: string;
    chunks: ChunkRow[];
    chars: number;
}

export class CorpusCache {
    private readonly entries = new Map<string, Entry>();
    private chars = 0;

    constructor(private readonly maxChars: number) {}

    async get(
        key: string,
        fingerprint: () => Promise<string>,
        load: () => Promise<ChunkRow[]>
    ): Promise<ChunkRow[]> {
        const current = await fingerprint();
        const kept = this.entries.get(key);
        if (kept && kept.fingerprint === current) {
            // Most recently used last, so eviction takes the oldest first.
            this.entries.delete(key);
            this.entries.set(key, kept);
            return kept.chunks;
        }
        // Fingerprint first, then load: a change landing in between leaves an
        // entry whose fingerprint is older than its rows, which the next
        // search sees as a mismatch and reloads.
        const chunks = await load();
        this.keep(key, current, chunks);
        return chunks;
    }

    /** Characters held, for tests and diagnostics. */
    get size(): { entries: number; chars: number } {
        return { entries: this.entries.size, chars: this.chars };
    }

    clear(): void {
        this.entries.clear();
        this.chars = 0;
    }

    private keep(key: string, fingerprint: string, chunks: ChunkRow[]): void {
        this.drop(key);
        let chars = 0;
        for (const chunk of chunks) chars += chunk.content.length;
        if (chars > this.maxChars) return;
        for (const [oldest] of this.entries) {
            if (this.chars + chars <= this.maxChars) break;
            this.drop(oldest);
        }
        this.entries.set(key, { fingerprint, chunks, chars });
        this.chars += chars;
    }

    private drop(key: string): void {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.entries.delete(key);
        this.chars -= entry.chars;
    }
}
