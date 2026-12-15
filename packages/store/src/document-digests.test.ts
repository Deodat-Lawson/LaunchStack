import { describe, it, expect } from "vitest";
import {
    canonicalVersionText,
    canonicalTextHash,
    groundDigest,
    getDigestsForVersions,
    deterministicDigestProvider,
} from "./document-digests";

describe("canonical document text and digests", () => {
    it("matches ordered reader LF joins including Unicode, NULL lines and numeric IDs", () => {
        const chunks = [
            { id: "10", page_number: 1, line_start: null, content: "\u8ba1\u5212 \ud83d\ude80" },
            { id: "3", page_number: 1, line_start: 2, content: "e\u0301" },
            { id: "2", page_number: 1, line_start: 2, content: "first\r\nline" },
        ];
        const expected = "first\r\nline\ne\u0301\n\u8ba1\u5212 \ud83d\ude80";
        expect(canonicalVersionText(chunks)).toBe(expected);
        expect(canonicalTextHash(canonicalVersionText(chunks))).toBe(canonicalTextHash(expected));
    });
    it("drops invented quotes and locates exact UTF-16 half-open spans", () => {
        expect(
            groundDigest(
                {
                    headline: "h".repeat(250),
                    items: [
                        { kind: "fact", text: "fact", quote: "\ud83d\ude80 yes" },
                        { kind: "fact", text: "wrong", quote: "YES" },
                    ],
                },
                "a\ud83d\ude80 yes"
            )
        ).toEqual({
            headline: "h".repeat(200),
            items: [
                {
                    kind: "fact",
                    text: "fact",
                    quote: "\ud83d\ude80 yes",
                    location: { start: 1, end: 7 },
                },
            ],
        });
    });
    it("never reads cache or calls provider for denied, missing or restricted versions", async () => {
        for (const scenario of ["missing", "denied", "restricted"]) {
            const queries: string[] = [];
            let calls = 0;
            const result = await getDigestsForVersions({
                companyId: "1",
                versionIds: ["1"],
                documentScope: () => scenario !== "denied",
                query: async sql => {
                    queries.push(sql);
                    return scenario === "missing" || scenario === "restricted"
                        ? []
                        : [{ id: "1", category: "a", title: "t" }];
                },
                provider: async () => {
                    calls++;
                    return { headline: "", items: [] };
                },
            });
            expect(result.size).toBe(0);
            expect(calls).toBe(0);
            expect(
                queries.some(sql => sql.includes("FROM pdr_ai_v2_document_version_digests"))
            ).toBe(false);
        }
    });
    it("rechecks current actor scope before serving a cached digest", async () => {
        let checks = 0;
        const result = await getDigestsForVersions({
            companyId: "1",
            versionIds: ["1"],
            documentScope: () => true,
            authorizeDocument: async () => ++checks === 1,
            query: async sql => {
                if (sql.startsWith("SELECT d.id"))
                    return [
                        {
                            id: "7",
                            category: "Shared",
                            title: "Source",
                            head_version: "8:8",
                            content_hash: "hash",
                        },
                    ];
                if (sql.includes("document_settings")) return [];
                if (sql.includes("AS content_hash")) return [{ content_hash: "hash" }];
                if (sql.includes("FROM pdr_ai_v2_document_version_digests"))
                    return [{ id: "2", headline: "secret", items: [] }];
                return [{ id: "1", category: "a", title: "t" }];
            },
        });
        expect(result.size).toBe(0);
        expect(checks).toBe(2);
    });
    it("keeps a late substantive line when repeated numbered templates dominate", async () => {
        const anchor = "The Pilot began with 3 customer accounts and no planned expansion.";
        const lines = Array.from(
            { length: 80 },
            (_, index) =>
                "Record " + index + ": routine housekeeping in the weekly workspace ledger."
        );
        lines.splice(44, 0, anchor);
        const text = lines.join("\n");
        const digest = groundDigest(
            await deterministicDigestProvider({ title: "Fixture", text }),
            text
        );
        expect(digest.items.map(item => item.quote)).toEqual([anchor]);
        expect(digest.items[0]?.location.start).toBe(text.indexOf(anchor));
    });
    it("revalidates an exact cached digest after canonical writes invalidate its source marker", async () => {
        const calls: string[] = [];
        const result = await getDigestsForVersions({
            companyId: "1",
            versionIds: ["8"],
            documentScope: () => true,
            provider: async () => {
                throw Error("cached_digest_must_be_reused");
            },
            query: async (sql, parameters) => {
                calls.push(sql);
                if (sql.startsWith("SELECT d.id"))
                    return [
                        {
                            id: "7",
                            category: "Shared",
                            title: "Source",
                            head_version: "8:8",
                            content_hash: "hash",
                        },
                    ];
                if (sql.includes("document_settings")) return [];
                if (sql.includes("AS content_hash")) return [{ content_hash: "hash" }];
                if (sql.includes("FROM pdr_ai_v2_document_version_digests"))
                    return [
                        { id: "2", headline: "Cached", items: [], source_hash_verified: false },
                    ];
                if (sql.includes("pdr_ai_v2_register_digest_source")) {
                    expect(parameters).toEqual(["1", "7", "8", "hash"]);
                    return [{ ready: true }];
                }
                return [{ id: "7", category: "Shared", title: "Source" }];
            },
        });
        expect(result.get("8")?.headline).toBe("Cached");
        expect(calls.filter(sql => sql.includes("pdr_ai_v2_register_digest_source"))).toHaveLength(
            1
        );
    });
    it("withholds the cached digest if its source changes during re-registration", async () => {
        const result = await getDigestsForVersions({
            companyId: "1",
            versionIds: ["8"],
            documentScope: () => true,
            provider: async () => {
                throw Error("cached_digest_must_be_reused");
            },
            query: async sql => {
                if (sql.startsWith("SELECT d.id"))
                    return [
                        {
                            id: "7",
                            category: "Shared",
                            title: "Source",
                            head_version: "8:8",
                            content_hash: "hash",
                        },
                    ];
                if (sql.includes("document_settings")) return [];
                if (sql.includes("AS content_hash")) return [{ content_hash: "hash" }];
                if (sql.includes("FROM pdr_ai_v2_document_version_digests"))
                    return [
                        { id: "2", headline: "Cached", items: [], source_hash_verified: false },
                    ];
                if (sql.includes("pdr_ai_v2_register_digest_source")) return [{ ready: false }];
                return [{ id: "7", category: "Shared", title: "Source" }];
            },
        });
        expect(result.size).toBe(0);
    });
    it("serves a canonically verified cache hit without writes in provider-free read-only mode", async () => {
        const result = await getDigestsForVersions({
            companyId: "1",
            versionIds: ["8"],
            documentScope: () => true,
            query: async sql => {
                if (sql.includes("register_digest_source") || sql.startsWith("INSERT"))
                    throw Error("read_only_transaction");
                if (sql.startsWith("SELECT d.id"))
                    return [
                        {
                            id: "7",
                            category: "Shared",
                            title: "Source",
                            head_version: "8:8",
                            content_hash: "hash",
                        },
                    ];
                if (sql.includes("document_settings")) return [];
                if (sql.includes("AS content_hash")) return [{ content_hash: "hash" }];
                if (sql.includes("FROM pdr_ai_v2_document_version_digests"))
                    return [
                        { id: "2", headline: "Cached", items: [], source_hash_verified: false },
                    ];
                return [{ id: "7", category: "Shared", title: "Source" }];
            },
        });
        expect(result.get("8")?.headline).toBe("Cached");
    });
    it("fixture provider depends only on supplied document text", async () => {
        const text = "Customer decision includes 29 active paid accounts this week.";
        const digest = await deterministicDigestProvider({ title: "Fixture", text });
        expect(digest.items[0]?.quote).toBe(text);
        expect(groundDigest(digest, text).items).toHaveLength(1);
    });
    it("ephemeral benchmark digests remain grounded without touching the shared cache", async () => {
        const text = "The release decision requires 42 completed checks and a security review.";
        const queries: string[] = [];
        const result = await getDigestsForVersions({
            companyId: "1",
            versionIds: ["8"],
            documentScope: () => true,
            cachePolicy: "ephemeral",
            query: async sql => {
                queries.push(sql);
                if (sql.includes("document_version_digests")) throw Error("shared_cache_touched");
                if (sql.includes("JOIN pdr_ai_v2_document d"))
                    return [
                        {
                            id: "7",
                            category: "Shared",
                            title: "Release",
                            head_version: "8:8",
                            content_hash: canonicalTextHash(text),
                        },
                    ];
                if (sql.startsWith("SELECT d.id"))
                    return [
                        {
                            id: "7",
                            category: "Shared",
                            title: "Source",
                            head_version: "8:8",
                            content_hash: "hash",
                        },
                    ];
                if (sql.includes("document_settings")) return [];
                if (sql.includes("AS content_hash"))
                    return [{ content_hash: canonicalTextHash(text) }];
                if (sql.includes("AS chunk_count"))
                    return [{ chunk_count: 1, text_bytes: Buffer.byteLength(text) }];
                return [{ id: "1", page_number: 1, line_start: null, content: text }];
            },
            provider: async () => ({
                headline: "Injected",
                items: [
                    { kind: "fact", text, quote: text },
                    { kind: "fact", text: "invented", quote: "absent quote" },
                ],
            }),
        });
        expect(result.get("8")?.id).toMatch(/^ephemeral:8:/);
        expect(result.get("8")?.items).toHaveLength(1);
        expect(queries.some(sql => sql.includes("document_version_digests"))).toBe(false);
    });
    it("aborting an ignoring digest provider fences a late cache publication", async () => {
        const text = "The release decision requires 42 completed checks and a security review.";
        const controller = new AbortController();
        const writes: string[] = [];
        await expect(
            getDigestsForVersions({
                companyId: "1",
                versionIds: ["8"],
                documentScope: () => true,
                signal: controller.signal,
                query: async sql => {
                    if (sql.startsWith("INSERT")) writes.push(sql);
                    if (sql.includes("JOIN pdr_ai_v2_document d"))
                        return [
                            {
                                id: "7",
                                category: "Shared",
                                title: "Release",
                                head_version: "8:8",
                                content_hash: canonicalTextHash(text),
                            },
                        ];
                    if (
                        sql.includes("document_settings") ||
                        sql.includes("document_version_digests")
                    )
                        return [];
                    if (sql.includes("AS content_hash"))
                        return [{ content_hash: canonicalTextHash(text) }];
                    if (sql.includes("AS chunk_count"))
                        return [{ chunk_count: 1, text_bytes: Buffer.byteLength(text) }];
                    return [{ id: "1", page_number: 1, line_start: null, content: text }];
                },
                provider: async () => {
                    controller.abort();
                    return { headline: "Late", items: [{ kind: "fact", text, quote: text }] };
                },
            })
        ).rejects.toThrow();
        expect(writes).toHaveLength(0);
    });
    it.each([
        "restriction",
        "folder move",
        "version edit",
        "head change",
        "title change",
        "Beta disabled",
    ])("refuses %s before provider dispatch", async change => {
        const text = "The pilot contains 12 customer accounts this week.";
        let authorizations = 0;
        let sends = 0;
        const result = await getDigestsForVersions({
            companyId: "1",
            versionIds: ["8"],
            documentScope: () => true,
            requireWorkspaceBeta: true,
            query: async (sql, parameters) => {
                if (sql.startsWith("SELECT d.id")) {
                    expect(parameters?.[2]).toBe(true);
                    expect(sql).toContain("settings.key='labs.betaApps'");
                    authorizations++;
                    if (
                        authorizations > 1 &&
                        (change === "restriction" || change === "Beta disabled")
                    )
                        return [];
                    return [
                        {
                            id: "7",
                            category:
                                authorizations > 1 && change === "folder move"
                                    ? "Private"
                                    : "Shared",
                            title:
                                authorizations > 1 && change === "title change"
                                    ? "Renamed"
                                    : "Source",
                            head_version:
                                authorizations > 1 && change === "head change" ? "9:9" : "8:8",
                            content_hash:
                                authorizations > 1 && change === "version edit"
                                    ? "changed"
                                    : canonicalTextHash(text),
                        },
                    ];
                }
                if (sql.includes("AS content_hash"))
                    return [{ content_hash: canonicalTextHash(text) }];
                if (sql.includes("AS chunk_count"))
                    return [{ chunk_count: 1, text_bytes: Buffer.byteLength(text) }];
                if (sql.includes("FROM pdr_ai_v2_document_context_chunks"))
                    return [{ id: "1", page_number: 1, line_start: 1, content: text }];
                return [];
            },
            provider: async () => {
                sends++;
                return { headline: "h", items: [] };
            },
        });
        expect(sends).toBe(0);
        expect(result.size).toBe(0);
    });
    it.each([
        "restriction",
        "folder move",
        "version edit",
        "head change",
        "title change",
        "Beta disabled",
    ])("refuses %s before digest persistence", async change => {
        const text = "The pilot contains 12 customer accounts this week.";
        let authorizations = 0;
        let sends = 0;
        const result = await getDigestsForVersions({
            companyId: "1",
            versionIds: ["8"],
            documentScope: () => true,
            requireWorkspaceBeta: true,
            query: async (sql, parameters) => {
                if (sql.startsWith("SELECT d.id")) {
                    expect(parameters?.[2]).toBe(true);
                    expect(sql).toContain("settings.key='labs.betaApps'");
                    authorizations++;
                    if (
                        authorizations > 2 &&
                        (change === "restriction" || change === "Beta disabled")
                    )
                        return [];
                    return [
                        {
                            id: "7",
                            category:
                                authorizations > 2 && change === "folder move"
                                    ? "Private"
                                    : "Shared",
                            title:
                                authorizations > 2 && change === "title change"
                                    ? "Renamed"
                                    : "Source",
                            head_version:
                                authorizations > 2 && change === "head change" ? "9:9" : "8:8",
                            content_hash:
                                authorizations > 2 && change === "version edit"
                                    ? "changed"
                                    : canonicalTextHash(text),
                        },
                    ];
                }
                if (sql.includes("AS content_hash"))
                    return [{ content_hash: canonicalTextHash(text) }];
                if (sql.includes("AS chunk_count"))
                    return [{ chunk_count: 1, text_bytes: Buffer.byteLength(text) }];
                if (sql.includes("FROM pdr_ai_v2_document_context_chunks"))
                    return [{ id: "1", page_number: 1, line_start: 1, content: text }];
                return [];
            },
            provider: async () => {
                sends++;
                return { headline: "h", items: [] };
            },
        });
        expect(sends).toBe(1);
        expect(result.size).toBe(0);
    });
    it("refuses a scheduled folder identity that has already changed", async () => {
        let sends = 0;
        const result = await getDigestsForVersions({
            companyId: "1",
            versionIds: ["8"],
            expectedCategory: "Shared",
            documentScope: () => true,
            query: async () => [{ id: "7", category: "Moved", title: "Source" }],
            provider: async () => {
                sends++;
                return { headline: "h", items: [] };
            },
        });
        expect(sends).toBe(0);
        expect(result.size).toBe(0);
    });
});
