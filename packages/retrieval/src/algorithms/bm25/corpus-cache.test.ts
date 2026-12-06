import { describe, expect, it, vi } from "vitest";

import type { ChunkRow } from "../../search-types";
import { CorpusCache } from "./corpus-cache";

function rows(...contents: string[]): ChunkRow[] {
    return contents.map((content, i) => ({ id: i + 1, content, page: 1, documentId: 1 }));
}

describe("CorpusCache", () => {
    it("loads once and reuses the corpus while the fingerprint matches", async () => {
        const cache = new CorpusCache(1_000);
        const fingerprint = vi.fn(async () => "v1");
        const load = vi.fn(async () => rows("alpha", "beta"));

        const first = await cache.get("documents:1,2", fingerprint, load);
        const second = await cache.get("documents:1,2", fingerprint, load);

        expect(second).toBe(first);
        expect(load).toHaveBeenCalledTimes(1);
        // The database is asked on every search; only the text is kept.
        expect(fingerprint).toHaveBeenCalledTimes(2);
    });

    it("reloads when the fingerprint changes", async () => {
        const cache = new CorpusCache(1_000);
        let version = "v1";
        const load = vi
            .fn<() => Promise<ChunkRow[]>>()
            .mockResolvedValueOnce(rows("old"))
            .mockResolvedValueOnce(rows("new", "and more"));

        expect((await cache.get("k", async () => version, load)).map(r => r.content)).toEqual([
            "old",
        ]);
        version = "v2";
        expect((await cache.get("k", async () => version, load)).map(r => r.content)).toEqual([
            "new",
            "and more",
        ]);
        expect(cache.size).toEqual({ entries: 1, chars: "new".length + "and more".length });
    });

    it("keeps different requests apart", async () => {
        const cache = new CorpusCache(1_000);
        const a = await cache.get(
            "documents:1",
            async () => "f",
            async () => rows("a")
        );
        const b = await cache.get(
            "documents:2",
            async () => "f",
            async () => rows("b")
        );
        expect(a[0]!.content).toBe("a");
        expect(b[0]!.content).toBe("b");
        expect(cache.size.entries).toBe(2);
    });

    it("evicts the least recently used corpus past the budget", async () => {
        const cache = new CorpusCache(10);
        const loads = { a: 0, b: 0, c: 0 };
        const get = (key: "a" | "b" | "c") =>
            cache.get(
                key,
                async () => "f",
                async () => {
                    loads[key]++;
                    return rows("1234");
                }
            );

        await get("a");
        await get("b");
        await get("a"); // a is now the most recent
        await get("c"); // 12 chars > 10: b goes
        expect(cache.size).toEqual({ entries: 2, chars: 8 });
        await get("a");
        await get("c");
        await get("b");
        expect(loads).toEqual({ a: 1, b: 2, c: 1 });
    });

    it("never keeps a corpus larger than the whole budget", async () => {
        const cache = new CorpusCache(5);
        const load = vi.fn(async () => rows("more than five"));
        await cache.get("big", async () => "f", load);
        await cache.get("big", async () => "f", load);
        expect(load).toHaveBeenCalledTimes(2);
        expect(cache.size).toEqual({ entries: 0, chars: 0 });
    });

    it("keeps nothing when the load fails, and passes the failure on", async () => {
        const cache = new CorpusCache(100);
        await expect(
            cache.get(
                "k",
                async () => "f",
                async () => Promise.reject(new Error("db down"))
            )
        ).rejects.toThrow("db down");
        expect(cache.size.entries).toBe(0);
        await expect(
            cache.get(
                "k",
                async () => Promise.reject(new Error("no fingerprint")),
                async () => []
            )
        ).rejects.toThrow("no fingerprint");
    });

    it("keeps an empty corpus until something is added", async () => {
        const cache = new CorpusCache(100);
        let fingerprint = "[]";
        const load = vi
            .fn<() => Promise<ChunkRow[]>>()
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce(rows("first chunk"));
        expect(await cache.get("k", async () => fingerprint, load)).toEqual([]);
        expect(await cache.get("k", async () => fingerprint, load)).toEqual([]);
        fingerprint = '[{"documentId":"1","chunks":1}]';
        expect(await cache.get("k", async () => fingerprint, load)).toHaveLength(1);
        expect(load).toHaveBeenCalledTimes(2);
    });
});
