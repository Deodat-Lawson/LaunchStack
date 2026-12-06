/**
 * Lexical corpora kept between searches.
 *
 * The lexical leg scores every current chunk in scope, so each search used to
 * pull all of their text over the wire — some 3 MB for a workspace of a
 * thousand sections — though a version's chunks never change once written.
 * A kept corpus is reused only while its fingerprint still matches the
 * database: per document, its current version, title and folder, its number
 * of chunks, its highest chunk id and the bytes of its chunk text. Chunks are
 * only ever inserted or deleted, never rewritten, and ids only grow, so any
 * change to a document's chunks moves the count or the highest id (and a
 * rewrite that changed a chunk's length would move the bytes); a re-embed is
 * a new version; a rename or move changes the title or folder the rows carry.
 *
 * A search with a corpus kept asks the database for the fingerprint, one
 * small grouped read, and loads only when it differs. A search with nothing
 * kept loads at once: the loader returns the fingerprint of exactly the rows
 * it read (one statement, one snapshot), so the first search costs the one
 * query it always did, and a change landing mid-load can never leave a
 * fingerprint that matches rows it does not describe. A kept corpus is the
 * rows of the load that kept it, in that load's order (the lexical leg breaks
 * ties by row order, which the query never fixed).
 *
 * Entries are keyed by what was asked for (the document, the document ids, or
 * the company and scope) and evicted least recently used past a budget. The
 * budget counts each row's text, title and folder, a fixed allowance for the
 * row itself, and each entry's key and fingerprint, so empty corpora count
 * too; a corpus larger than the whole budget is never kept. A returned corpus
 * is shared: callers must not modify it.
 */
import type { ChunkRow } from "../../search-types";

/** A corpus as loaded, and the fingerprint of exactly those rows. */
export interface LoadedCorpus {
    chunks: ChunkRow[];
    fingerprint: string;
}

interface Entry extends LoadedCorpus {
    cost: number;
}

/** What a kept row costs beyond its strings, in characters: the row object and its numbers. */
export const ROW_ALLOWANCE = 48;

/** What keeping `corpus` under `key` counts against the budget. */
export function corpusCost(key: string, corpus: LoadedCorpus): number {
    let cost = key.length + corpus.fingerprint.length;
    for (const chunk of corpus.chunks) {
        cost +=
            ROW_ALLOWANCE +
            chunk.content.length +
            (chunk.documentTitle?.length ?? 0) +
            (chunk.category?.length ?? 0);
    }
    return cost;
}

export class CorpusCache {
    private readonly entries = new Map<string, Entry>();
    private cost = 0;

    constructor(private readonly budget: number) {}

    async get(
        key: string,
        fingerprint: () => Promise<string>,
        load: () => Promise<LoadedCorpus>
    ): Promise<ChunkRow[]> {
        if (this.entries.has(key)) {
            const current = await fingerprint();
            // Read again after the wait: another search may have replaced or
            // evicted the entry meanwhile.
            const kept = this.entries.get(key);
            if (kept && kept.fingerprint === current) {
                // Most recently used last, so eviction takes the oldest first.
                this.entries.delete(key);
                this.entries.set(key, kept);
                return kept.chunks;
            }
        }
        const loaded = await load();
        this.keep(key, loaded);
        return loaded.chunks;
    }

    /** Entries kept and the budget they use, for tests and diagnostics. */
    get size(): { entries: number; cost: number } {
        return { entries: this.entries.size, cost: this.cost };
    }

    clear(): void {
        this.entries.clear();
        this.cost = 0;
    }

    private keep(key: string, corpus: LoadedCorpus): void {
        this.drop(key);
        const cost = corpusCost(key, corpus);
        if (cost > this.budget) return;
        for (const [oldest] of this.entries) {
            if (this.cost + cost <= this.budget) break;
            this.drop(oldest);
        }
        this.entries.set(key, { ...corpus, cost });
        this.cost += cost;
    }

    private drop(key: string): void {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.entries.delete(key);
        this.cost -= entry.cost;
    }
}
