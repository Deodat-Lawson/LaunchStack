/**
 * The profile's two document lists against a real Postgres. Each is one
 * query: every document the profile reads, in id order, with its source row
 * (or none), and for the build the number of chunks in the current version.
 * Saved assistant conversations and other workspaces' documents are never
 * listed. Gated on TEST_DATABASE_URL (a local server whose role may CREATE
 * DATABASE, e.g. the retrieval-test-pg container on :5434); each run creates
 * a throwaway database with the real migration runner and drops it after.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { configureDatabase, createDb, type Db } from "@launchstack/store/client";
import {
    company,
    document,
    documentContextChunks,
    documentVersions,
} from "@launchstack/store/schema";
import { companyProfileSources } from "@launchstack/tools/company-context/schema";

import { listDocumentSources, listSourceStates, loadVersionChunks } from "./db";

const url = process.env.TEST_DATABASE_URL;
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..");
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

describe.skipIf(!url)("company profile document lists (Postgres)", () => {
    let maintenance: Db;
    let databaseName: string;
    let handle: Db;

    let ours: bigint;
    let plan: number;
    let planV1: number;
    let planV2: number;
    let deck: number;
    let deckV1: number;
    let draft: number;
    let savedChat: number;
    let theirs: number;
    const readAt = new Date("2026-12-01T09:30:00.000Z");

    async function addCompany(name: string): Promise<bigint> {
        const [row] = await handle.db
            .insert(company)
            .values({ name, numberOfEmployees: "1" })
            .returning({ id: company.id });
        return BigInt(row!.id);
    }

    async function addDocument(
        companyId: bigint,
        title: string,
        folder: string,
        ocrMetadata: Record<string, unknown> | null = null
    ): Promise<number> {
        const [row] = await handle.db
            .insert(document)
            .values({ companyId, url: `local://${title}`, category: folder, title, ocrMetadata })
            .returning({ id: document.id });
        return Number(row!.id);
    }

    /** A version holding `contents`; made current unless told otherwise. */
    async function addVersion(
        documentId: number,
        versionNumber: number,
        contents: string[],
        current = true
    ): Promise<number> {
        const [row] = await handle.db
            .insert(documentVersions)
            .values({
                documentId: BigInt(documentId),
                versionNumber,
                url: `local://${documentId}/v${versionNumber}`,
                mimeType: "text/plain",
            })
            .returning({ id: documentVersions.id });
        const versionId = Number(row!.id);
        if (contents.length > 0) {
            await handle.db.insert(documentContextChunks).values(
                contents.map((content, i) => ({
                    documentId: BigInt(documentId),
                    versionId: BigInt(versionId),
                    content,
                    tokenCount: 1,
                    charCount: content.length,
                    pageNumber: i + 1,
                }))
            );
        }
        if (current) {
            await handle.db
                .update(document)
                .set({ currentVersionId: BigInt(versionId) })
                .where(eq(document.id, documentId));
        }
        return versionId;
    }

    beforeAll(async () => {
        const host = new URL(url!).hostname;
        if (!LOCAL.has(host) && process.env.LAUNCHSTACK_ALLOW_NON_LOCAL_TEST_DATABASE !== "1")
            throw new Error(`Refusing to create test databases on non-local host ${host}`);
        databaseName = `profile_lists_${randomUUID().replace(/-/g, "")}`;
        maintenance = createDb({ url: url!, maxConnections: 1 });
        await maintenance.client.unsafe(`CREATE DATABASE "${databaseName}"`);
        const testUrl = new URL(url!);
        testUrl.pathname = `/${databaseName}`;
        const env = { ...process.env, MIGRATE_DATABASE_URL: testUrl.toString() };
        const migrate = join(REPO, "packages", "store", "scripts", "migrate.mjs");
        execFileSync("node", [migrate], { cwd: REPO, env, stdio: "pipe" });
        execFileSync("node", [migrate, "--set=product"], { cwd: REPO, env, stdio: "pipe" });
        handle = createDb({ url: testUrl.toString(), maxConnections: 4 });
        configureDatabase(handle.db);

        ours = await addCompany("Ours");
        const other = await addCompany("Other");

        // Read at v1, since re-embedded: three chunks now, plus a legacy chunk
        // with no version that never counts.
        plan = await addDocument(ours, "Plan", "Product");
        planV1 = await addVersion(plan, 1, ["old pricing", "old team"], false);
        planV2 = await addVersion(plan, 2, ["pricing", "team", "hosting"]);
        await handle.db.insert(documentContextChunks).values({
            documentId: BigInt(plan),
            versionId: null,
            content: "legacy",
            tokenCount: 1,
            charCount: 6,
            pageNumber: 0,
        });
        // A version with nothing to read, set aside by a person after a failed read.
        deck = await addDocument(ours, "Deck", "Sales");
        deckV1 = await addVersion(deck, 1, []);
        // Uploaded, not yet given a version: no source row.
        draft = await addDocument(ours, "Draft", "Product");
        // A member's saved conversation: theirs alone, never the profile's.
        savedChat = await addDocument(ours, "Saved chat", "Chats", {
            connector: "assistant-conversations",
        });
        await addVersion(savedChat, 1, ["a private chat"]);
        // Another workspace's document, with its own source row.
        theirs = await addDocument(other, "Theirs", "Product");
        await addVersion(theirs, 1, ["their text"]);

        await handle.db.insert(companyProfileSources).values([
            {
                companyId: ours,
                documentId: BigInt(plan),
                versionId: BigInt(planV1),
                role: "about_us",
                roleBy: "rules",
                reason: "Written by the company.",
                status: "done",
                facts: {},
                factCount: 4,
                readerVersion: "reader-test-1",
                readAt,
            },
            {
                companyId: ours,
                documentId: BigInt(deck),
                versionId: BigInt(deckV1),
                override: "set_aside",
                overrideBy: "owner",
                status: "failed",
                error: "the read timed out",
                readerVersion: "reader-test-1",
            },
            {
                companyId: other,
                documentId: BigInt(theirs),
                status: "done",
                factCount: 9,
            },
        ]);
    }, 240_000);

    afterAll(async () => {
        await handle?.close();
        if (maintenance) {
            await maintenance.client.unsafe(
                `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`
            );
            await maintenance.close();
        }
    });

    it("lists every document the profile reads, in id order, with its source row or none", async () => {
        expect(await listDocumentSources(ours)).toEqual([
            {
                id: plan,
                title: "Plan",
                folder: "Product",
                currentVersionId: planV2,
                source: {
                    documentId: BigInt(plan),
                    versionId: BigInt(planV1),
                    readerVersion: "reader-test-1",
                    status: "done",
                    readAt,
                    role: "about_us",
                    roleBy: "rules",
                    reason: "Written by the company.",
                    override: null,
                    error: null,
                    factCount: 4,
                },
            },
            {
                id: deck,
                title: "Deck",
                folder: "Sales",
                currentVersionId: deckV1,
                source: {
                    documentId: BigInt(deck),
                    versionId: BigInt(deckV1),
                    readerVersion: "reader-test-1",
                    status: "failed",
                    readAt: null,
                    role: null,
                    roleBy: null,
                    reason: null,
                    override: "set_aside",
                    error: "the read timed out",
                    factCount: 0,
                },
            },
            { id: draft, title: "Draft", folder: "Product", currentVersionId: null, source: null },
        ]);
    });

    it("gives each document's state with its current version's chunk count", async () => {
        const states = await listSourceStates(ours);
        expect(states.map(s => [s.id, s.currentVersionId, s.chunkCount])).toEqual([
            [plan, planV2, 3],
            [deck, deckV1, 0],
            [draft, null, 0],
        ]);
        // The count is of the rows a read of the current version takes.
        expect(states[0]!.chunkCount).toBe((await loadVersionChunks(plan, planV2)).length);
        expect(states[0]!.row).toMatchObject({
            companyId: ours,
            documentId: BigInt(plan),
            versionId: BigInt(planV1),
            status: "done",
            facts: {},
            factCount: 4,
        });
        expect(states[1]!.row).toMatchObject({
            documentId: BigInt(deck),
            override: "set_aside",
            overrideBy: "owner",
            status: "failed",
        });
        expect(states[2]!.row).toBeNull();
    });

    it("gives one document's state, and nothing for one the profile does not read", async () => {
        expect((await listSourceStates(ours, deck)).map(s => [s.id, s.chunkCount])).toEqual([
            [deck, 0],
        ]);
        expect(await listSourceStates(ours, savedChat)).toEqual([]);
        expect(await listSourceStates(ours, theirs)).toEqual([]);
    });
});
