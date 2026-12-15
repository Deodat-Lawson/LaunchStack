import postgres from "postgres";
import { inspectContextSource } from "~/server/vantage/weekly-review-evidence-inspection";
import {
    assertBatchedSourceSnapshots,
    sourceHash,
    type WeeklyReviewAuthorityActor,
} from "~/server/vantage/weekly-review-authority";
import type { WeeklyReviewDatabase, WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";
import { assertDisposableAttemptFixture } from "../helpers/vantage-postgres";

const fixture = process.env.VANTAGE_ATTEMPT_PG_URL;
(fixture ? describe : describe.skip)("PostgreSQL document read access after folder changes", () => {
    let sql: ReturnType<typeof postgres>;
    const expected = { companyId: "1", userId: "reader" };
    const actor: WeeklyReviewAuthorityActor = {
        ...expected,
        role: "member",
        canRead: true,
        canMutate: true,
        documentScope: { kind: "everything" },
    };
    let database: WeeklyReviewDatabase;
    const queryOf =
        (tx: postgres.TransactionSql): WeeklyReviewQuery =>
        async (text, args = []) => [...(await tx.unsafe(text, args as never[]))];
    // This synthetic membership has no restricted-folder grant. Resolve its
    // effective folder scope through the transaction that reads the source.
    async function currentActor(query: WeeklyReviewQuery): Promise<WeeklyReviewAuthorityActor> {
        const restrictions = await query(`SELECT c.name FROM pdr_ai_v2_category c
            JOIN pdr_ai_v2_folder_settings f ON f.category_id=c.id
            WHERE f.company_id=1 AND f.visibility='restricted'`);
        return {
            ...actor,
            documentScope: {
                kind: "except",
                deniedCategories: restrictions.map(row => String(row.name)),
                deniedDocumentIds: [],
                allowedDocumentIds: [],
            },
        };
    }
    beforeAll(async () => {
        assertDisposableAttemptFixture(fixture!);
        sql = postgres(fixture!, { max: 1 });
        await sql`SET search_path TO pg_temp`;
        await sql.unsafe(`
            CREATE TEMP TABLE pdr_ai_v2_document(id bigint PRIMARY KEY,company_id bigint,title text,category text,current_version_id bigint);
            CREATE TEMP TABLE pdr_ai_v2_document_versions(id bigint PRIMARY KEY,document_id bigint,created_at timestamptz);
            CREATE TEMP TABLE pdr_ai_v2_document_context_chunks(id bigint PRIMARY KEY,document_id bigint,version_id bigint,page_number int,line_start int,content text);
            CREATE TEMP TABLE pdr_ai_v2_document_settings(document_id bigint,restricted boolean);
            CREATE TEMP TABLE pdr_ai_v2_category(id bigint,name text);
            CREATE TEMP TABLE pdr_ai_v2_folder_settings(company_id bigint,category_id bigint,visibility text);
            CREATE TEMP TABLE pdr_ai_v2_vantage_source_fences(document_id bigint PRIMARY KEY,version bigint DEFAULT 1);
            CREATE TEMP TABLE pdr_ai_v2_vantage_weekly_review_epochs(company_id bigint PRIMARY KEY,version bigint DEFAULT 1);
            CREATE TEMP TABLE pdr_ai_v2_vantage_weekly_review_preferences(company_id bigint,actor_id text,star_document_ids jsonb,star_source_scopes jsonb,version int);
            INSERT INTO pdr_ai_v2_document VALUES(1,1,'Source','Shared',2);
            INSERT INTO pdr_ai_v2_document_versions VALUES(2,1,'2026-11-23');
            INSERT INTO pdr_ai_v2_document_context_chunks VALUES(3,1,2,1,1,'original');
            INSERT INTO pdr_ai_v2_category VALUES(1,'Shared'),(2,'Private');
            INSERT INTO pdr_ai_v2_folder_settings VALUES(1,1,'company'),(1,2,'restricted');
            INSERT INTO pdr_ai_v2_vantage_weekly_review_preferences VALUES(1,'reader','["1"]','{}',1);
        `);
        database = { transaction: work => sql.begin(tx => work(queryOf(tx))) as Promise<never> };
    });
    afterAll(async () => {
        await sql?.end();
    });
    beforeEach(async () => {
        await sql`UPDATE pdr_ai_v2_document SET category='Shared' WHERE id=1`;
        await sql`UPDATE pdr_ai_v2_folder_settings SET visibility='company' WHERE category_id=1`;
    });
    test.each(["move", "permission"] as const)(
        "preview, history and frozen evidence refuse a committed folder %s change",
        async change => {
            const inspect = () =>
                inspectContextSource(database, expected, currentActor, {
                    documentId: "1",
                    purpose: "personal-star",
                    version: "2",
                });
            const before = await inspect();
            expect(before.preview?.text).toBe("original");
            expect(before.versions.map(version => version.version)).toEqual(["2"]);
            const snapshot = {
                id: "1",
                version: "2",
                hash: sourceHash("original"),
                audience: "company",
                headVersion: "2:2",
                metadataHash: sourceHash('["Source", "Shared"]'),
                selectionCutoff: "2026-11-30T00:00:00.000Z",
                cutoffVersion: "2",
            };
            await database.transaction(async query =>
                assertBatchedSourceSnapshots(query, await currentActor(query), [snapshot])
            );
            if (change === "move")
                await sql`UPDATE pdr_ai_v2_document SET category='Private' WHERE id=1`;
            else
                await sql`UPDATE pdr_ai_v2_folder_settings SET visibility='restricted' WHERE category_id=1`;
            await expect(inspect()).rejects.toMatchObject({
                code: "source_access_denied",
                status: 403,
            });
            await expect(
                database.transaction(async query =>
                    assertBatchedSourceSnapshots(query, await currentActor(query), [snapshot])
                )
            ).rejects.toMatchObject({ code: "topic_authority_revoked", status: 403 });
        }
    );
});
