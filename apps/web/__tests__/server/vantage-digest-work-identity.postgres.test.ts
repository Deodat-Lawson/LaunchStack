import postgres from "postgres";
import {
    DOCUMENT_DIGEST_FORMAT_VERSION,
    DOCUMENT_DIGEST_WORK_KEY_SQL,
} from "@launchstack/store/document-digests";
import { claimDocumentDigest, settleDocumentDigest } from "~/server/vantage/document-digest-work";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";
import { assertDisposableAttemptFixture } from "../helpers/vantage-postgres";

const fixture = process.env.VANTAGE_ATTEMPT_PG_URL;
(fixture ? describe : describe.skip)("PostgreSQL digest regeneration lease identity", () => {
    let client: ReturnType<typeof postgres>;
    let query: WeeklyReviewQuery;
    const bodyHash = "a".repeat(64);
    beforeAll(async () => {
        assertDisposableAttemptFixture(fixture!);
        client = postgres(fixture!, { max: 1 });
        await client.unsafe(`CREATE TEMP TABLE pdr_ai_v2_document (
            id bigint PRIMARY KEY, title text, category text,current_version_id bigint);
            CREATE TEMP TABLE pdr_ai_v2_document_versions (id bigint PRIMARY KEY,document_id bigint,created_at timestamptz);
            CREATE TEMP TABLE pdr_ai_v2_vantage_digest_work (
              version_id bigint,content_hash text,lease_token uuid,next_attempt_at timestamptz,attempts int,
              PRIMARY KEY(version_id,content_hash));
            INSERT INTO pdr_ai_v2_document VALUES(1,'Original','Shared',2);
            INSERT INTO pdr_ai_v2_document_versions VALUES(2,1,'2026-11-23');`);
        query = async (text, args = []) => [...(await client.unsafe(text, args as never[]))];
    });
    afterAll(async () => client?.end());
    beforeEach(async () => {
        await client.unsafe("TRUNCATE pdr_ai_v2_vantage_digest_work");
        await client.unsafe("UPDATE pdr_ai_v2_document SET title='Original',category='Shared'");
    });
    test("an exhausted body-only row does not block the current format and metadata", async () => {
        await client.unsafe(
            `INSERT INTO pdr_ai_v2_vantage_digest_work
            VALUES(2,$1,NULL,clock_timestamp()+interval '1 day',3)`,
            [bodyHash]
        );
        const token = await claimDocumentDigest(query, "2", bodyHash);
        expect(token).toEqual(expect.any(String));
        expect(await claimDocumentDigest(query, "2", bodyHash)).toBeNull();
        const rows = await client.unsafe(
            "SELECT content_hash,attempts FROM pdr_ai_v2_vantage_digest_work ORDER BY attempts"
        );
        expect(rows).toHaveLength(2);
        expect(rows[0]!.content_hash).not.toBe(bodyHash);
        expect(rows[0]!.attempts).toBe(1);
        await settleDocumentDigest(query, "2", bodyHash, token!, true);
        expect(await client.unsafe("SELECT attempts FROM pdr_ai_v2_vantage_digest_work")).toEqual([
            { attempts: 3 },
        ]);
    });
    test("only explicit preparation can restart exhausted work after cooldown", async () => {
        const first = await claimDocumentDigest(query, "2", bodyHash);
        expect(first).toEqual(expect.any(String));
        await client.unsafe("UPDATE pdr_ai_v2_vantage_digest_work SET attempts=3");
        await settleDocumentDigest(query, "2", bodyHash, first!, false);
        expect(await claimDocumentDigest(query, "2", bodyHash, true)).toBeNull();
        await client.unsafe(
            "UPDATE pdr_ai_v2_vantage_digest_work SET next_attempt_at=clock_timestamp()-interval '1 sec'"
        );
        expect(await claimDocumentDigest(query, "2", bodyHash)).toBeNull();
        const restarted = await claimDocumentDigest(query, "2", bodyHash, true);
        expect(restarted).toEqual(expect.any(String));
        expect(await claimDocumentDigest(query, "2", bodyHash, true)).toBeNull();
        expect(await client.unsafe("SELECT attempts FROM pdr_ai_v2_vantage_digest_work")).toEqual([
            { attempts: 1 },
        ]);
    });
    test("a stale format and a changed title each admit an independent current claim", async () => {
        const staleFormatKey = DOCUMENT_DIGEST_WORK_KEY_SQL.replace(
            "'" + DOCUMENT_DIGEST_FORMAT_VERSION + "'",
            "'doc-digest/0'"
        );
        await query(
            `INSERT INTO pdr_ai_v2_vantage_digest_work
          SELECT $1::bigint,${staleFormatKey},NULL,clock_timestamp()+interval '1 day',3
          FROM pdr_ai_v2_document_versions v JOIN pdr_ai_v2_document d ON d.id=v.document_id WHERE v.id=$1::bigint`,
            ["2", bodyHash]
        );
        const initial = await claimDocumentDigest(query, "2", bodyHash);
        expect(initial).toEqual(expect.any(String));
        await client.unsafe("UPDATE pdr_ai_v2_document SET title='New title'");
        const renamed = await claimDocumentDigest(query, "2", bodyHash);
        expect(renamed).toEqual(expect.any(String));
        expect(renamed).not.toBe(initial);
        expect(await claimDocumentDigest(query, "2", bodyHash)).toBeNull();
        await settleDocumentDigest(query, "2", bodyHash, initial!, true);
        const rows = await client.unsafe(
            "SELECT lease_token::text FROM pdr_ai_v2_vantage_digest_work WHERE lease_token IS NOT NULL"
        );
        expect(rows).toEqual([{ lease_token: renamed }]);
    });
});
