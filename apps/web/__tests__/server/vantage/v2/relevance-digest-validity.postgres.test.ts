import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { canonicalTextHash } from "@launchstack/store/document-digests";

const fixtureUrl = process.env.VANTAGE_WEEKLY_SLICE_PG_URL;
(fixtureUrl ? describe : describe.skip)("PostgreSQL relevance digest source validity", () => {
    const schema = "relevance_digest_" + randomUUID().replaceAll("-", "");
    let admin: ReturnType<typeof postgres>;
    let reader: ReturnType<typeof postgres>;
    let writer: ReturnType<typeof postgres>;
    let created = false;
    const initialText = "First canonical passage.\nSecond canonical passage.";

    beforeAll(async () => {
        const url = new URL(fixtureUrl!);
        if (
            url.protocol !== "postgres:" ||
            url.hostname !== "127.0.0.1" ||
            url.pathname !== "/vantage_weekly_slice_contract" ||
            url.search ||
            url.hash
        )
            throw Error("Dedicated disposable weekly slice fixture required");
        admin = postgres(fixtureUrl!, { max: 1 });
        await admin.unsafe(`CREATE SCHEMA ${schema}`);
        created = true;
        const options = { max: 1, connection: { search_path: schema } };
        reader = postgres(fixtureUrl!, options);
        writer = postgres(fixtureUrl!, options);
        await reader.unsafe(`
            CREATE TABLE pdr_ai_v2_document (id bigint PRIMARY KEY,company_id bigint);
            CREATE TABLE pdr_ai_v2_document_versions (id bigint PRIMARY KEY,document_id bigint);
            CREATE TABLE pdr_ai_v2_document_context_chunks (
                id bigint PRIMARY KEY,document_id bigint,version_id bigint,
                page_number int,line_start int,content text);
            CREATE TABLE pdr_ai_v2_document_version_digests (
                id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                company_id bigint,document_id bigint,version_id bigint,
                content_hash varchar(64),format_version text,headline text,items jsonb,
                UNIQUE(version_id,content_hash,format_version));
        `);
        await reader.begin(async tx => {
            for (const filename of [
                "20261206000002_document_digest_sources.sql",
                "20261206000004_document_digest_managed_formats.sql",
            ]) {
                const migration = readFileSync(
                    join(process.cwd(), "../../packages/store/drizzle", filename),
                    "utf8"
                ).replaceAll('"public".', `"${schema}".`);
                for (const statement of migration.split("--> statement-breakpoint"))
                    if (statement.trim()) await tx.unsafe(statement);
            }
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

    beforeEach(async () => {
        await reader.unsafe(`
            TRUNCATE pdr_ai_v2_document_digest_sources,pdr_ai_v2_document_version_digests,
                pdr_ai_v2_document_context_chunks,pdr_ai_v2_document_versions,pdr_ai_v2_document;
            INSERT INTO pdr_ai_v2_document VALUES(1,101),(2,101),(3,102);
            INSERT INTO pdr_ai_v2_document_versions VALUES(11,1),(22,2),(33,3);
            INSERT INTO pdr_ai_v2_document_context_chunks VALUES
                (111,1,11,1,1,'First canonical passage.'),
                (112,1,11,1,2,'Second canonical passage.'),
                (221,2,22,1,1,'Other canonical passage.');
        `);
        await cacheDigest(reader, "11", canonicalTextHash(initialText));
        await cacheDigest(reader, "22", canonicalTextHash("Other canonical passage."));
        expect(await sourceHash("11")).toBe(canonicalTextHash(initialText));
    });

    async function cacheDigest(
        sql: ReturnType<typeof postgres>,
        version: string,
        hash: string,
        format = "doc-digest/1"
    ) {
        await sql.unsafe(
            `INSERT INTO pdr_ai_v2_document_version_digests
                (company_id,document_id,version_id,content_hash,format_version,headline,items)
             SELECT 101,document_id,id,$2,$3,'Cached headline','[]'::jsonb
             FROM pdr_ai_v2_document_versions WHERE id=$1::bigint
             ON CONFLICT(version_id,content_hash,format_version) DO UPDATE SET headline=excluded.headline`,
            [version, hash, format]
        );
    }

    async function sourceHash(version: string) {
        const [row] = await reader.unsafe(
            "SELECT content_hash FROM pdr_ai_v2_document_digest_sources WHERE version_id=$1::bigint",
            [version]
        );
        return row?.content_hash ?? null;
    }

    async function register(
        sql: Pick<ReturnType<typeof postgres>, "unsafe">,
        company: string,
        document: string,
        version: string,
        hash: string
    ) {
        const [row] = await sql.unsafe(
            "SELECT pdr_ai_v2_register_digest_source($1::bigint,$2::bigint,$3::bigint,$4) AS registered",
            [company, document, version, hash]
        );
        assert(row, "Registration query must return a result");
        return row.registered as boolean;
    }

    async function canonicalHash(version: string) {
        const [row] = await reader.unsafe(
            `SELECT encode(sha256(convert_to(COALESCE(string_agg(content,E'\n'
               ORDER BY page_number,line_start,id),''),'UTF8')),'hex') AS hash
             FROM pdr_ai_v2_document_context_chunks WHERE version_id=$1::bigint`,
            [version]
        );
        assert(row, "Canonical hash query must return a result");
        return row.hash as string;
    }

    test.each([
        [
            "content update",
            "UPDATE pdr_ai_v2_document_context_chunks SET content='Edited passage.' WHERE id=111",
        ],
        [
            "chunk insert",
            "INSERT INTO pdr_ai_v2_document_context_chunks VALUES(113,1,11,1,3,'Inserted passage.')",
        ],
        ["chunk delete", "DELETE FROM pdr_ai_v2_document_context_chunks WHERE id=112"],
        ["page reorder", "UPDATE pdr_ai_v2_document_context_chunks SET page_number=0 WHERE id=112"],
        ["line reorder", "UPDATE pdr_ai_v2_document_context_chunks SET line_start=0 WHERE id=112"],
        [
            "ID tie-break reorder",
            "UPDATE pdr_ai_v2_document_context_chunks SET line_start=1,id=110 WHERE id=112",
        ],
    ])(
        "invalidates a cached digest after %s and requires its new exact hash",
        async (_, mutation) => {
            await writer.unsafe(mutation);
            expect(await sourceHash("11")).toBeNull();
            expect(await register(reader, "101", "1", "11", canonicalTextHash(initialText))).toBe(
                false
            );
            expect(await sourceHash("11")).toBeNull();
            const changed = await canonicalHash("11");
            expect(changed).not.toBe(canonicalTextHash(initialText));
            expect(await register(reader, "101", "1", "11", changed)).toBe(false);
            await cacheDigest(reader, "11", changed);
            expect(await register(reader, "101", "1", "11", changed)).toBe(true);
            expect(await sourceHash("11")).toBe(changed);
        }
    );

    it("invalidates both source and destination versions when a chunk moves", async () => {
        await writer.unsafe(
            "UPDATE pdr_ai_v2_document_context_chunks SET document_id=2,version_id=22 WHERE id=112"
        );
        expect(await sourceHash("11")).toBeNull();
        expect(await sourceHash("22")).toBeNull();
        expect(await register(reader, "101", "1", "11", canonicalTextHash(initialText))).toBe(
            false
        );
        expect(
            await register(reader, "101", "2", "22", canonicalTextHash("Other canonical passage."))
        ).toBe(false);
        for (const version of ["11", "22"]) {
            const hash = await canonicalHash(version);
            await cacheDigest(reader, version, hash);
            expect(await sourceHash(version)).toBe(hash);
        }
    });

    it("requires the registered company, document and version to belong together", async () => {
        const hash = canonicalTextHash(initialText);
        expect(await register(reader, "102", "1", "11", hash)).toBe(false);
        expect(await register(reader, "101", "2", "11", hash)).toBe(false);
        expect(await register(reader, "101", "1", "999", hash)).toBe(false);
        expect(await register(reader, "101", "1", "11", hash)).toBe(true);
        expect(await sourceHash("11")).toBe(hash);
    });

    it("registers a successor digest format against the same exact canonical source", async () => {
        await writer.unsafe(
            "UPDATE pdr_ai_v2_document_context_chunks SET content='Replacement passage.' WHERE id=111"
        );
        const current = await canonicalHash("11");
        await cacheDigest(reader, "11", canonicalTextHash(initialText), "doc-digest/2");
        expect(await sourceHash("11")).toBeNull();
        await cacheDigest(reader, "11", current, "unrelated/2");
        expect(await sourceHash("11")).toBeNull();
        await cacheDigest(reader, "11", current, "doc-digest/2");
        expect(await sourceHash("11")).toBe(current);
    });

    it("keeps a valid marker when an unrelated stale digest is registered", async () => {
        const current = canonicalTextHash(initialText);
        const stale = canonicalTextHash("Earlier source content.");
        expect(await register(reader, "101", "1", "11", stale)).toBe(false);
        expect(await sourceHash("11")).toBe(current);
        await cacheDigest(reader, "11", stale);
        expect(await sourceHash("11")).toBe(current);
        expect(await register(reader, "101", "1", "11", stale)).toBe(false);
        expect(await sourceHash("11")).toBe(current);
    });

    it("clears every registered source when canonical chunks are truncated", async () => {
        await writer.unsafe("TRUNCATE pdr_ai_v2_document_context_chunks");
        expect(await sourceHash("11")).toBeNull();
        expect(await sourceHash("22")).toBeNull();
        expect(await register(reader, "101", "1", "11", canonicalTextHash(initialText))).toBe(
            false
        );
    });

    async function waitForBlocked(backend: number) {
        for (let attempt = 0; attempt < 500; attempt++) {
            const [row] = await admin.unsafe(
                "SELECT cardinality(pg_blocking_pids($1::int))>0 AS blocked",
                [backend]
            );
            assert(row, "Lock status query must return a result");
            if (row.blocked) return;
            await new Promise(done => setTimeout(done, 10));
        }
        throw Error("Expected concurrent digest transaction to wait for a source lock");
    }

    it("rejects registration of the old hash after an overlapping chunk update commits", async () => {
        const [backend] = await reader`SELECT pg_backend_pid() AS pid`;
        assert(backend, "Reader connection must have a backend PID");
        let wrote!: () => void;
        const written = new Promise<void>(resolve => {
            wrote = resolve;
        });
        let release!: () => void;
        const released = new Promise<void>(resolve => {
            release = resolve;
        });
        const update = writer.begin(async tx => {
            await tx.unsafe(
                "UPDATE pdr_ai_v2_document_context_chunks SET content='Concurrent edit.' WHERE id=111"
            );
            wrote();
            await released;
        });
        await written;
        const registration = register(reader, "101", "1", "11", canonicalTextHash(initialText));
        try {
            await waitForBlocked(backend.pid);
        } finally {
            release();
        }
        await update;
        expect(await registration).toBe(false);
        expect(await sourceHash("11")).toBeNull();
    });

    it("invalidates a registration that holds the source lock before an overlapping write", async () => {
        const [backend] = await writer`SELECT pg_backend_pid() AS pid`;
        assert(backend, "Writer connection must have a backend PID");
        let registered!: () => void;
        const ready = new Promise<void>(resolve => {
            registered = resolve;
        });
        let release!: () => void;
        const released = new Promise<void>(resolve => {
            release = resolve;
        });
        const registration = reader.begin(async tx => {
            expect(await register(tx, "101", "1", "11", canonicalTextHash(initialText))).toBe(true);
            registered();
            await released;
        });
        await ready;
        const update = writer
            .unsafe(
                "UPDATE pdr_ai_v2_document_context_chunks SET content='Later concurrent edit.' WHERE id=111"
            )
            .then(rows => rows);
        try {
            await waitForBlocked(backend.pid);
        } finally {
            release();
        }
        await registration;
        await update;
        expect(await sourceHash("11")).toBeNull();
    });

    test.each(["repeatable read", "serializable"])(
        "%s refuses registration from a snapshot predating a committed chunk mutation",
        async isolation => {
            await expect(
                reader.begin("isolation level " + isolation, async tx => {
                    await tx.unsafe(
                        "SELECT content FROM pdr_ai_v2_document_context_chunks WHERE id=111"
                    );
                    await writer.unsafe(
                        "UPDATE pdr_ai_v2_document_context_chunks SET content='Committed after snapshot.' WHERE id=111"
                    );
                    await register(tx, "101", "1", "11", canonicalTextHash(initialText));
                })
            ).rejects.toMatchObject({ code: "40001" });
            expect(await sourceHash("11")).toBeNull();
        }
    );
});
