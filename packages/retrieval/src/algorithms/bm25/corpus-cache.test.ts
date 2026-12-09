import { describe, expect, it, vi } from "vitest";

import type { ChunkRow } from "../../search-types";
import { CorpusCache, corpusCost, ROW_ALLOWANCE, type LoadedCorpus } from "./corpus-cache";

function rows(...contents: string[]): ChunkRow[] {
    return contents.map((content, i) => ({ id: i + 1, content, page: 1, documentId: 1 }));
}

function corpus(fingerprint: string, ...contents: string[]): LoadedCorpus {
    return { chunks: rows(...contents), fingerprint };
}

/** A promise settled from outside, to hold one search mid-flight. */
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => (resolve = r));
    return { promise, resolve };
}

describe("CorpusCache", () => {
    it("loads at once when nothing is kept, then reuses the corpus while the fingerprint matches", async () => {
        const cache = new CorpusCache(1_000);
        const fingerprint = vi.fn(async () => "v1");
        const load = vi.fn(async () => corpus("v1", "alpha", "beta"));

        const first = await cache.get("documents:1,2", fingerprint, load);
        // Nothing was kept, so nothing was asked before the load.
        expect(fingerprint).not.toHaveBeenCalled();
        const second = await cache.get("documents:1,2", fingerprint, load);

        expect(second).toBe(first);
        expect(load).toHaveBeenCalledTimes(1);
        expect(fingerprint).toHaveBeenCalledTimes(1);
    });

    it("reloads when the fingerprint changes", async () => {
        const cache = new CorpusCache(1_000);
        let version = "v1";
        const load = vi
            .fn<() => Promise<LoadedCorpus>>()
            .mockResolvedValueOnce(corpus("v1", "old"))
            .mockResolvedValueOnce(corpus("v2", "new", "and more"));

        expect((await cache.get("k", async () => version, load)).map(r => r.content)).toEqual([
            "old",
        ]);
        version = "v2";
        expect((await cache.get("k", async () => version, load)).map(r => r.content)).toEqual([
            "new",
            "and more",
        ]);
        expect(await cache.get("k", async () => version, load)).toHaveLength(2);
        expect(load).toHaveBeenCalledTimes(2);
        expect(cache.size).toEqual({
            entries: 1,
            cost: corpusCost("k", corpus("v2", "new", "and more")),
        });
    });

    it("keeps the fingerprint of the rows it loaded, never one read apart from them", async () => {
        const cache = new CorpusCache(1_000);
        let database = "as read before the load";
        const fingerprint = vi.fn(async () => database);
        const load = vi.fn(async () => corpus("as loaded", "text"));

        await cache.get("k", fingerprint, load);
        // A fingerprint that differs from the loaded rows' never counts as a match.
        await cache.get("k", fingerprint, load);
        expect(load).toHaveBeenCalledTimes(2);
        database = "as loaded";
        await cache.get("k", fingerprint, load);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it("keeps different requests apart", async () => {
        const cache = new CorpusCache(1_000);
        const a = await cache.get(
            "documents:1",
            async () => "f",
            async () => corpus("f", "a")
        );
        const b = await cache.get(
            "documents:2",
            async () => "f",
            async () => corpus("f", "b")
        );
        expect(a[0]!.content).toBe("a");
        expect(b[0]!.content).toBe("b");
        expect(cache.size.entries).toBe(2);
    });

    it("counts each row's text, title, folder and allowance, and the key and fingerprint", () => {
        const kept: LoadedCorpus = {
            fingerprint: "fp",
            chunks: [
                {
                    id: 1,
                    content: "twelve chars",
                    page: 1,
                    documentId: 1,
                    documentTitle: "Plan",
                    category: "Finance",
                },
                { id: 2, content: "", page: 1, documentId: 1 },
            ],
        };
        expect(corpusCost("company:1", kept)).toBe(
            "company:1".length +
                "fp".length +
                ROW_ALLOWANCE * 2 +
                12 +
                "Plan".length +
                "Finance".length
        );
        // An empty corpus still costs its key and fingerprint.
        expect(corpusCost("k", { chunks: [], fingerprint: "[]" })).toBe(3);
    });

    it("evicts the least recently used corpus past the budget", async () => {
        const each = corpusCost("a", corpus("f", "1234"));
        const cache = new CorpusCache(each * 2 + 1);
        const loads = { a: 0, b: 0, c: 0 };
        const get = (key: "a" | "b" | "c") =>
            cache.get(
                key,
                async () => "f",
                async () => {
                    loads[key]++;
                    return corpus("f", "1234");
                }
            );

        await get("a");
        await get("b");
        await get("a"); // a is now the most recent
        await get("c"); // three would pass the budget: b goes
        expect(cache.size).toEqual({ entries: 2, cost: each * 2 });
        await get("a");
        await get("c");
        await get("b");
        expect(loads).toEqual({ a: 1, b: 2, c: 1 });
    });

    it("never keeps a corpus larger than the whole budget", async () => {
        const cache = new CorpusCache(ROW_ALLOWANCE);
        const fingerprint = vi.fn(async () => "f");
        const load = vi.fn(async () => corpus("f", "one row is more than the budget"));
        await cache.get("big", fingerprint, load);
        await cache.get("big", fingerprint, load);
        expect(load).toHaveBeenCalledTimes(2);
        expect(fingerprint).not.toHaveBeenCalled();
        expect(cache.size).toEqual({ entries: 0, cost: 0 });
    });

    it("keeps nothing when the load fails, and passes a failed fingerprint on", async () => {
        const cache = new CorpusCache(1_000);
        await expect(
            cache.get(
                "k",
                async () => "f",
                async () => Promise.reject(new Error("db down"))
            )
        ).rejects.toThrow("db down");
        expect(cache.size.entries).toBe(0);

        const load = vi.fn(async () => corpus("f", "text"));
        await cache.get("k", async () => "f", load);
        await expect(
            cache.get("k", async () => Promise.reject(new Error("no fingerprint")), load)
        ).rejects.toThrow("no fingerprint");
        // The kept corpus is not stale because a read failed: the next search uses it.
        expect(await cache.get("k", async () => "f", load)).toHaveLength(1);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it("keeps an empty corpus until something is added", async () => {
        const cache = new CorpusCache(1_000);
        let fingerprint = "[]";
        const load = vi
            .fn<() => Promise<LoadedCorpus>>()
            .mockResolvedValueOnce({ chunks: [], fingerprint: "[]" })
            .mockResolvedValueOnce(corpus('[["1",null,null,null,1,1,11]]', "first chunk"));
        expect(await cache.get("k", async () => fingerprint, load)).toEqual([]);
        expect(cache.size).toEqual({ entries: 1, cost: 3 });
        expect(await cache.get("k", async () => fingerprint, load)).toEqual([]);
        fingerprint = '[["1",null,null,null,1,1,11]]';
        expect(await cache.get("k", async () => fingerprint, load)).toHaveLength(1);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it("uses what is kept after the fingerprint arrives, not what was kept before", async () => {
        const cache = new CorpusCache(1_000);
        await cache.get(
            "k",
            async () => "v1",
            async () => corpus("v1", "old")
        );

        // Search A waits on its fingerprint; meanwhile search B sees v2 and reloads.
        const slow = deferred<string>();
        const loadA = vi.fn(async () => corpus("v2", "loaded by A"));
        const a = cache.get("k", () => slow.promise, loadA);
        const b = await cache.get(
            "k",
            async () => "v2",
            async () => corpus("v2", "loaded by B")
        );
        slow.resolve("v2");
        // A matches what B kept and loads nothing itself.
        expect(await a).toBe(b);
        expect(loadA).not.toHaveBeenCalled();

        // And an entry dropped while a search waits is loaded again.
        const slow2 = deferred<string>();
        const c = cache.get("k", () => slow2.promise, loadA);
        cache.clear();
        slow2.resolve("v2");
        expect((await c)[0]!.content).toBe("loaded by A");
        expect(loadA).toHaveBeenCalledTimes(1);
    });
});
