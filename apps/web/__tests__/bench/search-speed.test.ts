/**
 * Workspace search speed benchmark. Opt-in (RUN_SPEED_BENCH=1): it never runs
 * in a normal test run or in CI.
 *
 *   RUN_SPEED_BENCH=1 DATABASE_URL=<database with a real corpus> \
 *   BENCH_OUT=<file.json> pnpm exec jest __tests__/bench/search-speed --runInBand
 *
 * It times each caller's own entry point into retrieval, on the same queries,
 * and writes every ordered result list so two runs can be compared:
 *   chat      findWorkspacePassages, topK 16          chat's search_sources tool
 *   mcp       searchWorkspace, limit 8                 the MCP search tool
 *   ask       multiDocEnsembleSearch, topK 10          Ask's pre-search over readable files
 *   company   companyEnsembleSearch, topK 8            Proposals / Grants drafting (RagPort)
 *   document  documentEnsembleSearch, topK 5           Ask on one file
 *
 * BENCH_EMBEDDINGS=replay (default) answers every query embedding from a file
 * (BENCH_EMBED_FILE; a query not in it is embedded live once and added), so
 * the timings are this code's own work and the result lists must match
 * exactly between two runs. BENCH_EMBEDDINGS=live calls the configured model
 * on every search, as production does.
 *
 * BENCH_CORPORA=cold forgets every kept corpus and word count before each
 * timed search, so each one loads and counts its text as the first search
 * after a restart does. (A checkout without kept corpora ignores it.)
 *
 * BENCH_COMPARE=<an earlier BENCH_OUT> fails the run if any result list differs.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

import { eq, sql } from "drizzle-orm";

import { getCompanyEmbeddingConfig, resolveEmbeddingIndex } from "@launchstack/llm/embeddings";
import { forgetKeptCorpora } from "@launchstack/retrieval/algorithms/bm25";
import type { EmbeddingsProvider, SearchResult } from "@launchstack/retrieval/search-types";

import { getEmbeddings } from "~/lib/models";
import { resolveMemberContext } from "~/lib/require-workspace-context";
import { db } from "~/server/db";
import { users } from "~/server/db/schema";
import { findWorkspacePassages, searchWorkspace } from "~/server/mcp/workspace-search";
import {
    companyEnsembleSearch,
    documentEnsembleSearch,
    multiDocEnsembleSearch,
} from "~/server/rag/ensemble";
import { createAppRagPort } from "~/server/rag/port";
import { scopedDocumentWhere } from "~/lib/authz/scope";
import { document } from "@launchstack/store/schema";

const enabled = process.env.RUN_SPEED_BENCH === "1" && !!process.env.DATABASE_URL;
const benchDescribe = enabled ? describe : describe.skip;

const COMPANY_ID = BigInt(process.env.BENCH_COMPANY_ID ?? "50");
const OWNER_EMAIL = process.env.BENCH_USER_EMAIL ?? "owner@launchstack.test";
const SINGLE_DOCUMENT_ID = Number(process.env.BENCH_DOCUMENT_ID ?? "167");
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? "5");
const MODE = process.env.BENCH_EMBEDDINGS === "live" ? "live" : "replay";
const EMBED_FILE = process.env.BENCH_EMBED_FILE ?? "";
const OUT = process.env.BENCH_OUT ?? "";
const CORPORA = process.env.BENCH_CORPORA === "cold" ? "cold" : "kept";

/**
 * Fixed queries over the benchmark workspace. Mixed case and stray spaces on
 * purpose: the lexical leg lowercases the query but not the text, and splits
 * on whitespace, so both shapes reach real users.
 */
const QUERIES = [
    "What is the expense reimbursement policy?",
    "How should field technicians report a safety incident?",
    "Northwind warehouse inventory procedures",
    "proposition retrieval granularity for dense retrieval",
    "Globex pilot pricing per seat",
    "cap table ownership founders investors",
    "Q4 cash forecast and runway",
    "term sheet valuation liquidation preference",
    "what did customers say about onboarding in interviews",
    "How do I self-host LaunchStack with Docker?",
    "unit economics CAC payback",
    "  board update key metrics 2026 ",
];

type Entry = "chat" | "mcp" | "ask" | "company" | "document";
const ENTRIES: Entry[] = ["chat", "mcp", "ask", "company", "document"];

function hash(text: string | undefined): string {
    return createHash("sha1")
        .update(text ?? "")
        .digest("hex")
        .slice(0, 12);
}

/** What a result list is compared on: identity, order and text, never timestamps. */
function resultKey(r: SearchResult): string {
    const m = (r.metadata ?? {}) as unknown as Record<string, unknown>;
    return [
        m.documentId ?? r.documentId,
        m.chunkId,
        m.parentChunkId,
        m.source ?? r.source,
        m.page ?? r.pageNumber,
        hash(r.pageContent),
    ].join(":");
}

function pct(sorted: number[], p: number): number {
    const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return +sorted[i]!.toFixed(1);
}

function summarise(samples: number[]) {
    const s = [...samples].sort((a, b) => a - b);
    return {
        n: s.length,
        p50: pct(s, 50),
        p95: pct(s, 95),
        mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(1),
        min: +s[0]!.toFixed(1),
        max: +s[s.length - 1]!.toFixed(1),
    };
}

benchDescribe("workspace search speed", () => {
    jest.setTimeout(30 * 60 * 1000);

    let authUserId: string;
    let indexKey: string | undefined;
    let liveEmbeddings: EmbeddingsProvider | undefined;
    let readableIds: number[] = [];
    const recorded: Record<string, number[]> =
        EMBED_FILE && existsSync(EMBED_FILE)
            ? (JSON.parse(readFileSync(EMBED_FILE, "utf8")) as Record<string, number[]>)
            : {};
    let recordedChanged = false;
    const legErrors: string[] = [];

    /** Recorded vectors, embedding live (once) only for a query not seen before. */
    const replay: EmbeddingsProvider = {
        async embedQuery(query: string) {
            let vector = recorded[query];
            if (!vector) {
                if (!liveEmbeddings) throw new Error("no live embedder to record with");
                vector = await liveEmbeddings.embedQuery(query);
                recorded[query] = vector;
                recordedChanged = true;
            }
            return [...vector];
        },
    };

    beforeAll(async () => {
        jest.spyOn(console, "log").mockImplementation(() => {});
        jest.spyOn(console, "info").mockImplementation(() => {});
        // A leg that fails is logged and skipped by the ensemble; a benchmark
        // that quietly timed the fallback would be meaningless, so any error fails it.
        jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
            legErrors.push(args.map(String).join(" ").slice(0, 300));
        });
        jest.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
            legErrors.push(args.map(String).join(" ").slice(0, 300));
        });

        const [owner] = await db
            .select({ userId: users.userId })
            .from(users)
            .where(eq(users.email, OWNER_EMAIL));
        if (!owner) throw new Error(`no user ${OWNER_EMAIL}`);
        authUserId = owner.userId;

        const config = (await getCompanyEmbeddingConfig(Number(COMPANY_ID))) ?? undefined;
        indexKey = resolveEmbeddingIndex(undefined, config).indexKey;
        liveEmbeddings = getEmbeddings(indexKey, config);

        const ctx = await resolveMemberContext(authUserId, COMPANY_ID);
        if (!ctx) throw new Error("owner has no active membership");
        const scope = await ctx.documentScope();
        const readable = await db
            .select({ id: document.id })
            .from(document)
            .where(scopedDocumentWhere(COMPANY_ID, scope));
        readableIds = readable.map(r => Number(r.id));
    });

    it("times every entry point and records its results", async () => {
        const embeddingsFor = (): EmbeddingsProvider =>
            MODE === "replay" ? replay : liveEmbeddings!;

        async function run(entry: Entry, query: string): Promise<string[]> {
            switch (entry) {
                case "chat": {
                    const ctx = (await resolveMemberContext(authUserId, COMPANY_ID))!;
                    const passages = await findWorkspacePassages(
                        ctx,
                        { query, topK: 16 },
                        MODE === "replay"
                            ? { embeddingsFor: async () => ({ indexKey, embeddings: replay }) }
                            : {}
                    );
                    return passages.map(p => `${p.documentId}|${resultKey(p.chunk)}`);
                }
                case "mcp": {
                    const ctx = (await resolveMemberContext(authUserId, COMPANY_ID))!;
                    const hits = await searchWorkspace(
                        ctx,
                        { query, limit: 8 },
                        MODE === "replay"
                            ? { embeddingsFor: async () => ({ indexKey, embeddings: replay }) }
                            : {}
                    );
                    return hits.map(
                        h => `${h.documentId}:${h.page ?? ""}:${h.snippets.map(hash).join(",")}`
                    );
                }
                case "ask": {
                    const found = await multiDocEnsembleSearch(
                        query,
                        {
                            weights: [0.4, 0.6],
                            topK: 10,
                            documentIds: readableIds,
                            companyId: Number(COMPANY_ID),
                            embeddingIndexKey: indexKey,
                        },
                        embeddingsFor()
                    );
                    return found.map(resultKey);
                }
                case "company": {
                    const options = { companyId: Number(COMPANY_ID), topK: 8 };
                    const found =
                        MODE === "replay"
                            ? await companyEnsembleSearch(query, options, replay)
                            : await createAppRagPort().companyEnsembleSearch(query, options);
                    return (found as SearchResult[]).map(resultKey);
                }
                case "document": {
                    const found = await documentEnsembleSearch(
                        query,
                        {
                            topK: 5,
                            documentId: SINGLE_DOCUMENT_ID,
                            companyId: Number(COMPANY_ID),
                            embeddingIndexKey: indexKey,
                        },
                        embeddingsFor()
                    );
                    return found.map(resultKey);
                }
            }
        }

        // Warm up (and record any query vector not on file yet).
        for (const entry of ENTRIES) for (const query of QUERIES) await run(entry, query);

        const samples: Record<Entry, number[]> = {
            chat: [],
            mcp: [],
            ask: [],
            company: [],
            document: [],
        };
        const results: Record<string, Record<string, string[]>> = {};
        for (let round = 0; round < ROUNDS; round++) {
            for (const entry of ENTRIES) {
                for (const query of QUERIES) {
                    if (CORPORA === "cold") forgetKeptCorpora();
                    const t0 = performance.now();
                    const keys = await run(entry, query);
                    samples[entry].push(performance.now() - t0);
                    (results[entry] ??= {})[query] = keys;
                }
            }
        }

        const [corpus] = await db.execute<{ docs: number; context: number; retrieval: number }>(
            sql`SELECT
                  (SELECT count(*)::int FROM pdr_ai_v2_document WHERE company_id = ${COMPANY_ID}) AS docs,
                  (SELECT count(*)::int FROM pdr_ai_v2_document_context_chunks c
                     JOIN pdr_ai_v2_document d ON d.id = c.document_id AND c.version_id = d.current_version_id
                    WHERE d.company_id = ${COMPANY_ID}) AS context,
                  (SELECT count(*)::int FROM pdr_ai_v2_document_retrieval_chunks r
                     JOIN pdr_ai_v2_document d ON d.id = r.document_id AND r.version_id = d.current_version_id
                    WHERE d.company_id = ${COMPANY_ID}) AS retrieval`
        );

        const report = {
            label: process.env.BENCH_LABEL ?? "",
            mode: MODE,
            corpora: CORPORA,
            rounds: ROUNDS,
            queries: QUERIES.length,
            readableDocuments: readableIds.length,
            corpus,
            timings: Object.fromEntries(ENTRIES.map(e => [e, summarise(samples[e])])),
            samples,
            results,
        };
        if (legErrors.length > 0) {
            throw new Error(`search legs logged errors:\n${[...new Set(legErrors)].join("\n")}`);
        }
        const sources = new Set(
            Object.values(results)
                .flatMap(byQuery => Object.values(byQuery).flat())
                .map(key => key.split(":")[3])
        );
        if (!sources.has("bm25") || sources.size < 2) {
            throw new Error(
                `expected lexical and vector results, saw sources ${[...sources].join(", ")}`
            );
        }
        if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2));
        if (recordedChanged && EMBED_FILE) writeFileSync(EMBED_FILE, JSON.stringify(recorded));
        process.stdout.write(`\n${JSON.stringify(report.timings, null, 2)}\n`);

        const compareWith = process.env.BENCH_COMPARE;
        if (compareWith) {
            const before = JSON.parse(readFileSync(compareWith, "utf8")) as typeof report;
            const differences: string[] = [];
            for (const entry of ENTRIES) {
                for (const query of QUERIES) {
                    const a = JSON.stringify(before.results[entry]?.[query]);
                    const b = JSON.stringify(results[entry]?.[query]);
                    if (a !== b) differences.push(`${entry} / "${query}"`);
                }
            }
            process.stdout.write(
                differences.length === 0
                    ? `\nResult lists: all ${ENTRIES.length * QUERIES.length} identical to ${compareWith}\n`
                    : `\nResult lists that differ:\n${differences.join("\n")}\n`
            );
            expect(differences).toEqual([]);
        }
    });
});
