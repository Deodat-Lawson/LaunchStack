import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { createWeeklyReviewAuthority, sourceHash } from "~/server/vantage/weekly-review-authority";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";
import { assertDisposableAttemptFixture } from "../helpers/vantage-postgres";

// CI and the standalone benchmark each supply a dedicated disposable database.
const attemptFixture = process.env.VANTAGE_ATTEMPT_PG_URL;
const fixture = attemptFixture ?? process.env.VANTAGE_OPTION_C_PG_URL;
(fixture ? describe : describe.skip)("Option C stale source snapshots", () => {
    const schema = "option_c_" + randomUUID().replaceAll("-", "");
    let admin: ReturnType<typeof postgres>;
    let reader: ReturnType<typeof postgres>;
    let writer: ReturnType<typeof postgres>;
    let created = false;
    beforeAll(async () => {
        const url = new URL(fixture!);
        if (attemptFixture) assertDisposableAttemptFixture(attemptFixture);
        else if (
            url.protocol !== "postgres:" ||
            url.hostname !== "127.0.0.1" ||
            ["55575", "55576"].includes(url.port) ||
            url.search ||
            url.hash ||
            !url.pathname.startsWith("/vantage_authority_bench_")
        )
            throw Error("option_c_requires_disposable_benchmark_database");
        admin = postgres(fixture!, { max: 1 });
        await admin.unsafe(`CREATE SCHEMA ${schema}`);
        created = true;
        const options = { max: 1, connection: { search_path: schema } };
        reader = postgres(fixture!, options);
        writer = postgres(fixture!, options);
        await reader.begin(async tx => {
            await tx.unsafe(`
                CREATE TABLE pdr_ai_v2_document(id bigint PRIMARY KEY,company_id bigint,title text,category text,current_version_id bigint);
                CREATE TABLE pdr_ai_v2_document_versions(id bigint PRIMARY KEY,document_id bigint,created_at timestamptz);
                CREATE TABLE pdr_ai_v2_document_context_chunks(id bigint PRIMARY KEY,document_id bigint,version_id bigint,page_number int,line_start int,content text);
                CREATE TABLE pdr_ai_v2_document_settings(document_id bigint,restricted boolean);
                CREATE TABLE pdr_ai_v2_category(id bigint,name text);
                CREATE TABLE pdr_ai_v2_folder_settings(company_id bigint,category_id bigint,visibility text);
                CREATE TABLE pdr_ai_v2_vantage_weekly_review_epochs(company_id bigint PRIMARY KEY,version bigint DEFAULT 1);
                CREATE FUNCTION pdr_ai_v2_vantage_bump_authority() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
                CREATE TRIGGER vantage_authority_change AFTER INSERT OR UPDATE OR DELETE ON pdr_ai_v2_document FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_vantage_bump_authority();
                CREATE TRIGGER vantage_authority_change AFTER INSERT OR UPDATE OR DELETE ON pdr_ai_v2_document_versions FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_vantage_bump_authority();
                CREATE TRIGGER vantage_authority_change AFTER UPDATE OR DELETE ON pdr_ai_v2_document_context_chunks FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_vantage_bump_authority();
                CREATE TRIGGER vantage_authority_chunk_insert AFTER INSERT ON pdr_ai_v2_document_context_chunks FOR EACH STATEMENT EXECUTE FUNCTION pdr_ai_v2_vantage_bump_authority();
                INSERT INTO pdr_ai_v2_document VALUES(1,1,'Source','Shared',2);
                INSERT INTO pdr_ai_v2_document_versions VALUES(2,1,now());
                INSERT INTO pdr_ai_v2_document_context_chunks VALUES(3,1,2,1,1,'original');
                INSERT INTO pdr_ai_v2_vantage_weekly_review_epochs VALUES(1,1);
            `);
            await tx.unsafe(
                readFileSync(
                    join(
                        __dirname,
                        "../../drizzle/20261205080000_vantage_document_authority_fence.sql"
                    ),
                    "utf8"
                )
            );
        });
    });
    afterAll(async () => {
        try {
            await Promise.all([reader?.end(), writer?.end()]);
            if (created) await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
        } finally {
            await admin?.end();
        }
    });
    test.each(["serializable", "repeatable read"] as const)(
        "%s rejects an edit committed after the transaction snapshot and before the source lock",
        async isolation => {
            const actor = {
                companyId: "1",
                userId: "owner",
                role: "OWNER",
                canRead: true,
                canMutate: true,
                documentScope: { kind: "everything" as const },
            };
            const authority = createWeeklyReviewAuthority(
                {
                    transaction: async () => {
                        throw Error("unexpected nested transaction");
                    },
                },
                async () => actor
            );
            await writer.unsafe(
                "UPDATE pdr_ai_v2_document_context_chunks SET content='original' WHERE id=3"
            );
            await expect(
                reader.begin("isolation level " + isolation, async tx => {
                    await tx.unsafe(
                        "SELECT content FROM pdr_ai_v2_document_context_chunks WHERE id=3"
                    );
                    await writer.unsafe(
                        "UPDATE pdr_ai_v2_document_context_chunks SET content='concurrent edit' WHERE id=3"
                    );
                    const query: WeeklyReviewQuery = async (text, args = []) => [
                        ...(await tx.unsafe(text, args as never[])),
                    ];
                    await authority.assertCurrentWeeklyReviewAuthority(
                        query,
                        actor,
                        [
                            {
                                kind: "document",
                                id: "1",
                                version: "2",
                                hash: sourceHash("original"),
                                purpose: "personal-star",
                                audience: "company",
                                headVersion: "2:2",
                            },
                        ],
                        "read"
                    );
                })
            ).rejects.toMatchObject({ code: "40001" });
        }
    );
});
