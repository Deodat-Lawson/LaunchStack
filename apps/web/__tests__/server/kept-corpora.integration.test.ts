/**
 * Kept corpora against a real Postgres. The fingerprint a load takes from its
 * own rows must equal the one the database reports for those rows, or every
 * search after the first would load again; and every change to what a corpus
 * holds (a chunk added, removed or edited, a rename, a move, a new version, a
 * new file) must load again and match a fresh read.
 *
 * A search that reused its corpus returns the very array it kept; one that
 * loaded returns a new one, so identity tells the two apart.
 *
 * Gated like the other integration suites: runs on a throwaway database
 * migrated with both ledgers when LAUNCHSTACK_TEST_DATABASE_URL (or
 * DATABASE_URL) points at a local server.
 */

import { and, eq, max } from "drizzle-orm";

import {
    forgetKeptCorpora,
    getCompanyChunks,
    getDocumentChunks,
    getMultiDocChunks,
    loadCompanyCorpus,
    loadDocumentCorpus,
    loadMultiDocCorpus,
} from "@launchstack/retrieval/algorithms/bm25";
import type { ChunkRow, DocumentScope } from "@launchstack/retrieval/search-types";
import { configureDatabase } from "@launchstack/store/client";
import {
    company,
    document,
    documentContextChunks,
    documentVersions,
} from "@launchstack/store/schema";

import { createFounderWeeklyReviewTestDatabase } from "../founderWeeklyReview/testDb";

const describeDb =
    process.env.LAUNCHSTACK_TEST_DATABASE_URL || process.env.DATABASE_URL
        ? describe
        : describe.skip;

function byId(chunks: readonly ChunkRow[]): ChunkRow[] {
    return [...chunks].sort((a, b) => a.id - b.id);
}

describeDb("kept corpora (integration)", () => {
    jest.setTimeout(120_000);

    let test: Awaited<ReturnType<typeof createFounderWeeklyReviewTestDatabase>>;

    beforeAll(async () => {
        test = await createFounderWeeklyReviewTestDatabase();
        configureDatabase(test.db);
    });

    afterAll(async () => {
        forgetKeptCorpora();
        await test?.close();
    });

    beforeEach(() => forgetKeptCorpora());

    async function addCompany(name: string): Promise<number> {
        const [row] = await test.db
            .insert(company)
            .values({ name, numberOfEmployees: "1" })
            .returning();
        return Number(row!.id);
    }

    async function addChunks(documentId: number, versionId: number, contents: string[]) {
        if (contents.length === 0) return;
        await test.db.insert(documentContextChunks).values(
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

    /** A new current version of the document holding `contents`, as a re-embed leaves it. */
    async function addVersion(documentId: number, contents: string[]): Promise<number> {
        const [last] = await test.db
            .select({ number: max(documentVersions.versionNumber) })
            .from(documentVersions)
            .where(eq(documentVersions.documentId, BigInt(documentId)));
        const number = (last?.number ?? 0) + 1;
        const [version] = await test.db
            .insert(documentVersions)
            .values({
                documentId: BigInt(documentId),
                versionNumber: number,
                url: `local://${documentId}/v${number}`,
                mimeType: "text/plain",
            })
            .returning();
        await addChunks(documentId, Number(version!.id), contents);
        await test.db
            .update(document)
            .set({ currentVersionId: BigInt(version!.id) })
            .where(eq(document.id, documentId));
        return Number(version!.id);
    }

    async function addDocument(
        companyId: number,
        title: string,
        folder: string,
        contents: string[]
    ): Promise<{ id: number; versionId: number }> {
        const [row] = await test.db
            .insert(document)
            .values({
                companyId: BigInt(companyId),
                url: `local://${title}`,
                category: folder,
                title,
            })
            .returning();
        const id = Number(row!.id);
        return { id, versionId: await addVersion(id, contents) };
    }

    /**
     * Searches through a kept corpus. Each call checks the corpus against a
     * fresh read and says whether it was loaded (true) or reused (false).
     */
    function searcher(load: () => Promise<ChunkRow[]>, fresh: () => Promise<ChunkRow[]>) {
        let last: ChunkRow[] | undefined;
        return async (): Promise<boolean> => {
            const chunks = await load();
            const loaded = chunks !== last;
            last = chunks;
            expect(byId(chunks)).toEqual(byId(await fresh()));
            return loaded;
        };
    }

    it("reuses a company's corpus until what it holds changes, then loads it again", async () => {
        const companyId = await addCompany("Kept");
        const otherCompanyId = await addCompany("Other");
        const plan = await addDocument(companyId, "Plan", "Product", [
            "pricing is per seat",
            "the team plan costs more",
            "hosted and self-hosted",
        ]);
        const notes = await addDocument(companyId, "Notes", "Product/Meetings", [
            "the board met on monday",
        ]);
        const elsewhere = await addDocument(otherCompanyId, "Elsewhere", "Product", ["not ours"]);

        const search = searcher(
            () => loadCompanyCorpus(companyId),
            () => getCompanyChunks(companyId)
        );
        expect(await search()).toBe(true);
        // The fingerprint taken from the loaded rows matches the database's.
        expect(await search()).toBe(false);

        // A chunk added to the current version.
        await addChunks(plan.id, plan.versionId, ["a fourth passage"]);
        expect(await search()).toBe(true);
        expect(await search()).toBe(false);

        // A chunk removed (not the newest).
        const [first] = await test.db
            .select({ id: documentContextChunks.id })
            .from(documentContextChunks)
            .where(eq(documentContextChunks.documentId, BigInt(plan.id)))
            .orderBy(documentContextChunks.id)
            .limit(1);
        await test.db.delete(documentContextChunks).where(eq(documentContextChunks.id, first!.id));
        expect(await search()).toBe(true);
        expect(await search()).toBe(false);

        // A chunk's text edited in place to a new length (nothing does this, but
        // if something did, the bytes would show it).
        await test.db
            .update(documentContextChunks)
            .set({ content: "the board met on monday and again on friday" })
            .where(eq(documentContextChunks.documentId, BigInt(notes.id)));
        expect(await search()).toBe(true);
        expect(await search()).toBe(false);

        // A rename: the rows carry the new title.
        await test.db.update(document).set({ title: "Minutes" }).where(eq(document.id, notes.id));
        expect(await search()).toBe(true);
        expect(
            (await loadCompanyCorpus(companyId)).find(c => c.documentId === notes.id)?.documentTitle
        ).toBe("Minutes");
        expect(await search()).toBe(false);

        // A move to another folder: the rows carry the new folder.
        await test.db.update(document).set({ category: "Board" }).where(eq(document.id, notes.id));
        expect(await search()).toBe(true);
        expect(
            (await loadCompanyCorpus(companyId)).find(c => c.documentId === notes.id)?.category
        ).toBe("Board");
        expect(await search()).toBe(false);

        // A new version (a re-embed): only its chunks count.
        const v2 = await addVersion(plan.id, ["pricing changed in december"]);
        expect(await search()).toBe(true);
        const planRows = (await loadCompanyCorpus(companyId)).filter(c => c.documentId === plan.id);
        expect(planRows.map(c => [c.content, c.versionId])).toEqual([
            ["pricing changed in december", v2],
        ]);
        expect(await search()).toBe(false);

        // A new file in the workspace.
        await addDocument(companyId, "Roadmap", "Product", ["q1 ships the scheduler"]);
        expect(await search()).toBe(true);
        expect(await search()).toBe(false);

        // Another workspace's change is not this corpus's.
        await addChunks(elsewhere.id, elsewhere.versionId, ["still not ours"]);
        expect(await search()).toBe(false);
    });

    it("fingerprints only what the scope lets the caller read", async () => {
        const companyId = await addCompany("Scoped");
        await addDocument(companyId, "Open", "Team", ["everyone reads this"]);
        const closed = await addDocument(companyId, "Payroll", "Finance/Payroll", [
            "salaries for december",
        ]);
        const scope: DocumentScope = {
            kind: "except",
            deniedCategories: ["Finance"],
            deniedDocumentIds: [],
            allowedDocumentIds: [],
        };

        const search = searcher(
            () => loadCompanyCorpus(companyId, scope),
            () => getCompanyChunks(companyId, scope)
        );
        expect(await search()).toBe(true);
        expect((await loadCompanyCorpus(companyId, scope)).map(c => c.content)).toEqual([
            "everyone reads this",
        ]);
        expect(await search()).toBe(false);

        // A change the caller cannot see leaves their corpus as it was.
        await addChunks(closed.id, closed.versionId, ["bonuses for december"]);
        expect(await search()).toBe(false);

        // The whole workspace's corpus is kept apart from the scoped one.
        expect((await loadCompanyCorpus(companyId)).map(c => c.content).sort()).toEqual([
            "bonuses for december",
            "everyone reads this",
            "salaries for december",
        ]);
        expect(await search()).toBe(false);
    });

    it("reuses one document's corpus and a set of documents' corpus the same way", async () => {
        const companyId = await addCompany("Documents");
        const a = await addDocument(companyId, "A", "Team", ["first file text", "more of it"]);
        const b = await addDocument(companyId, "B", "Team", ["second file text"]);

        const one = searcher(
            () => loadDocumentCorpus(a.id),
            () => getDocumentChunks(a.id)
        );
        const both = searcher(
            () => loadMultiDocCorpus([b.id, a.id]),
            () => getMultiDocChunks([a.id, b.id])
        );
        expect(await one()).toBe(true);
        expect(await both()).toBe(true);
        expect(await one()).toBe(false);
        expect(await both()).toBe(false);
        // The same set asked for in another order is the same corpus.
        expect(await loadMultiDocCorpus([a.id, b.id])).toBe(await loadMultiDocCorpus([b.id, a.id]));

        // A change to B reloads the set, not A on its own.
        await addChunks(b.id, b.versionId, ["an added passage"]);
        expect(await one()).toBe(false);
        expect(await both()).toBe(true);
        expect(await both()).toBe(false);

        // A document's own corpus never carries titles, as before.
        expect((await loadDocumentCorpus(a.id)).every(c => c.documentTitle === undefined)).toBe(
            true
        );
    });

    it("keeps an empty corpus, and loads when the first chunk lands", async () => {
        const companyId = await addCompany("Empty");
        const search = searcher(
            () => loadCompanyCorpus(companyId),
            () => getCompanyChunks(companyId)
        );
        expect(await search()).toBe(true);
        expect(await search()).toBe(false);

        // A file still being processed has a version and no chunks yet.
        const [row] = await test.db
            .insert(document)
            .values({
                companyId: BigInt(companyId),
                url: "local://pending",
                category: "Team",
                title: "Pending",
            })
            .returning();
        const versionId = await addVersion(Number(row!.id), []);
        expect(await search()).toBe(false);

        await addChunks(Number(row!.id), versionId, ["processing finished"]);
        expect(await search()).toBe(true);
        expect(await search()).toBe(false);

        const kept = await loadCompanyCorpus(companyId);
        expect(kept.map(c => c.content)).toEqual(["processing finished"]);
        const [stored] = await test.db
            .select({ id: documentContextChunks.id })
            .from(documentContextChunks)
            .where(
                and(
                    eq(documentContextChunks.documentId, BigInt(row!.id)),
                    eq(documentContextChunks.versionId, BigInt(versionId))
                )
            );
        expect(kept[0]!.id).toBe(Number(stored!.id));
    });

    // Each term of the fingerprint on its own: a change that leaves every other
    // term as it was must still load again.

    it("loads again when a chunk is swapped for one of the same size (only the highest id moves)", async () => {
        const companyId = await addCompany("Swapped");
        const plan = await addDocument(companyId, "Plan", "Product", [
            "pricing is per seat",
            "the team plan costs more",
        ]);
        const search = searcher(
            () => loadCompanyCorpus(companyId),
            () => getCompanyChunks(companyId)
        );
        expect(await search()).toBe(true);
        expect(await search()).toBe(false);

        // One chunk deleted and one of the same length added: the same count
        // and the same bytes, under a newer id.
        expect(Buffer.byteLength("pricing is per user")).toBe(
            Buffer.byteLength("pricing is per seat")
        );
        await test.db
            .delete(documentContextChunks)
            .where(
                and(
                    eq(documentContextChunks.documentId, BigInt(plan.id)),
                    eq(documentContextChunks.content, "pricing is per seat")
                )
            );
        await addChunks(plan.id, plan.versionId, ["pricing is per user"]);
        expect(await search()).toBe(true);
        expect((await loadCompanyCorpus(companyId)).map(c => c.content).sort()).toEqual([
            "pricing is per user",
            "the team plan costs more",
        ]);
        expect(await search()).toBe(false);
    });

    it("loads again when a chunk goes and another grows by its size (only the count moves)", async () => {
        const companyId = await addCompany("Merged");
        const notes = await addDocument(companyId, "Notes", "Team", [
            "the board met",
            " on monday",
            "and voted",
        ]);
        const search = searcher(
            () => loadCompanyCorpus(companyId),
            () => getCompanyChunks(companyId)
        );
        expect(await search()).toBe(true);
        expect(await search()).toBe(false);

        // The middle chunk deleted and the first grown by its length in place:
        // the same highest id and the same bytes, one chunk fewer. Nothing
        // rewrites chunks today; this keeps the count a term of its own.
        expect(Buffer.byteLength("the board met on monday")).toBe(
            Buffer.byteLength("the board met") + Buffer.byteLength(" on monday")
        );
        const inDocument = (content: string) =>
            and(
                eq(documentContextChunks.documentId, BigInt(notes.id)),
                eq(documentContextChunks.content, content)
            );
        await test.db.delete(documentContextChunks).where(inDocument(" on monday"));
        await test.db
            .update(documentContextChunks)
            .set({ content: "the board met on monday" })
            .where(inDocument("the board met"));
        expect(await search()).toBe(true);
        expect((await loadCompanyCorpus(companyId)).map(c => c.content).sort()).toEqual([
            "and voted",
            "the board met on monday",
        ]);
        expect(await search()).toBe(false);
    });
});
