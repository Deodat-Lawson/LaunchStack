import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

const migrations = join(__dirname, "../../drizzle");
const migration = "20261129075212_vantage_authority_batch_context_inserts";
const snapshot = "20261129075212";
const sqlFile = (name: string) =>
    readFileSync(join(migrations, name + ".sql"), "utf8")
        .split("--> statement-breakpoint")
        .map(sql => sql.trim())
        .filter(Boolean);
const original = sqlFile("20261123171354_vantage_topic_first").find(sql =>
    sql.includes("CREATE FUNCTION pdr_ai_v2_vantage_bump_authority()")
)!;
const upgrade = sqlFile(migration);

test("journal and snapshot continue the owner migration without a table schema change", () => {
    const journal = JSON.parse(readFileSync(join(migrations, "meta/_journal.json"), "utf8"));
    expect(journal.entries.slice(63, 65)).toEqual([
        expect.objectContaining({ idx: 63, tag: "20261129071748_vantage_v2_owner_todo" }),
        expect.objectContaining({ idx: 64, tag: migration }),
    ]);
    const readSnapshot = (stamp: string) =>
        JSON.parse(readFileSync(join(migrations, `meta/${stamp}_snapshot.json`), "utf8"));
    const current = readSnapshot(snapshot);
    const prior = readSnapshot("20261129071748");
    expect(current.id).not.toBe(prior.id);
    expect(current).toEqual({ ...prior, id: expect.any(String), prevId: prior.id });
    expect(upgrade).toHaveLength(4);
});

const fixture = process.env.VANTAGE_ATTEMPT_PG_URL;
(fixture ? describe : describe.skip)("batched context chunk authority invalidation", () => {
    const schema = "vantage_chunk_batch_" + randomUUID().replaceAll("-", "");
    let db: ReturnType<typeof postgres>;
    let schemaCreated = false;
    let legacyEpochs: [number, number];
    const transact = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) =>
        db.begin(async tx => {
            await tx.unsafe("SET LOCAL search_path = " + schema);
            return work(tx);
        });
    const epoch = async (q: postgres.TransactionSql, companyId: number) => {
        const [row] = await q`SELECT version FROM pdr_ai_v2_vantage_weekly_review_epochs
                              WHERE company_id = ${companyId}`;
        return Number(row?.version ?? 0);
    };
    const epochs = (...companies: number[]) =>
        transact(async tx => Promise.all(companies.map(company => epoch(tx, company))));

    beforeAll(async () => {
        const { protocol, hostname, port, pathname, search } = new URL(fixture!);
        if (
            protocol !== "postgres:" ||
            hostname !== "127.0.0.1" ||
            port !== "55439" ||
            pathname !== "/vantage_followup_concurrency" ||
            search !== ""
        )
            throw new Error("The Vantage authority batching test requires disposable PostgreSQL");
        db = postgres(fixture!, { max: 4 });
        await db.unsafe("CREATE SCHEMA " + schema);
        schemaCreated = true;
        legacyEpochs = await transact(async tx => {
            await tx`CREATE TABLE pdr_ai_v2_document (id bigint PRIMARY KEY, company_id bigint)`;
            await tx`CREATE TABLE pdr_ai_v2_document_context_chunks (
                id bigint PRIMARY KEY, content text NOT NULL DEFAULT '',
                document_id bigint NOT NULL REFERENCES pdr_ai_v2_document(id) ON DELETE CASCADE
            )`;
            await tx`CREATE TABLE pdr_ai_v2_vantage_weekly_review_epochs (
                company_id bigint PRIMARY KEY, version bigint NOT NULL DEFAULT 1
            )`;
            await tx.unsafe(original);
            await tx`CREATE TRIGGER vantage_authority_change AFTER INSERT OR UPDATE OR DELETE
                ON pdr_ai_v2_document FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_vantage_bump_authority()`;
            await tx`CREATE TRIGGER vantage_authority_change AFTER INSERT OR UPDATE OR DELETE
                ON pdr_ai_v2_document_context_chunks FOR EACH ROW
                EXECUTE FUNCTION pdr_ai_v2_vantage_bump_authority()`;
            await tx`INSERT INTO pdr_ai_v2_document VALUES
                (11, 1), (12, 1), (21, 2), (31, 3), (41, 4), (51, 5), (61, NULL), (71, 7)`;
            const before = await epoch(tx, 1);
            await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                      VALUES (1, 11), (2, 12)`;
            const after = await epoch(tx, 1);
            for (const sql of upgrade) await tx.unsafe(sql);
            return [after - before, after] as [number, number];
        });
    });
    afterAll(async () => {
        if (!db) return;
        try {
            if (schemaCreated) await db.unsafe("DROP SCHEMA " + schema + " CASCADE");
        } finally {
            await db.end();
        }
    });

    it("replaces only chunk INSERT, preserving legacy rows and per-row update/delete", async () => {
        expect(legacyEpochs[0]).toBe(2);
        await transact(async tx => {
            expect(await epoch(tx, 1)).toBe(legacyEpochs[1]);
            const [chunks] = await tx`SELECT count(*)::int AS count
                                      FROM pdr_ai_v2_document_context_chunks WHERE id IN (1, 2)`;
            expect(chunks?.count).toBe(2);
            const triggers = await tx`
                SELECT tgname, tgtype, tgnewtable, prosecdef, proname
                FROM pg_trigger JOIN pg_proc ON pg_proc.oid = tgfoid
                WHERE NOT tgisinternal AND tgrelid = 'pdr_ai_v2_document_context_chunks'::regclass
                ORDER BY tgname`;
            expect(triggers).toEqual([
                {
                    tgname: "vantage_authority_change",
                    tgtype: 25,
                    tgnewtable: null,
                    prosecdef: false,
                    proname: "pdr_ai_v2_vantage_bump_authority",
                },
                {
                    tgname: "vantage_authority_chunk_insert",
                    tgtype: 4,
                    tgnewtable: "inserted_context_chunks",
                    prosecdef: false,
                    proname: "pdr_ai_v2_vantage_bump_context_chunk_inserts",
                },
            ]);
        });
    });
    it("bumps one epoch per affected tenant, initializes missing epochs and ignores null tenants", async () => {
        await transact(async tx => {
            await tx`DELETE FROM pdr_ai_v2_vantage_weekly_review_epochs WHERE company_id = 7`;
            const before = await Promise.all([1, 2, 3].map(company => epoch(tx, company)));
            await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id) VALUES
                (10, 21), (11, 12), (12, 11), (13, 21), (14, 61), (15, 71), (16, 71)`;
            expect(await Promise.all([1, 2, 3, 7].map(company => epoch(tx, company)))).toEqual([
                before[0]! + 1,
                before[1]! + 1,
                before[2],
                1,
            ]);
        });
    });
    it("ignores zero inserts and skipped conflicts while preserving the row update path", async () => {
        await transact(async tx => {
            const before = await epoch(tx, 3);
            await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                      SELECT 30, 31 WHERE false`;
            expect(await epoch(tx, 3)).toBe(before);
            await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                      VALUES (30, 31), (31, 31)`;
            await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                      VALUES (30, 31), (31, 31) ON CONFLICT DO NOTHING`;
            expect(await epoch(tx, 3)).toBe(before + 1);
            await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id, content)
                      VALUES (30, 31, 'updated'), (32, 31, 'inserted')
                      ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content`;
            expect(await epoch(tx, 3)).toBe(before + 4);
        });
    });
    it("rolls back inserted chunks and epoch bumps together", async () => {
        const before = await epochs(4, 5);
        const rollback = new Error("rollback expected");
        await expect(
            transact(async tx => {
                await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                          VALUES (40, 41), (41, 41), (50, 51)`;
                expect(await Promise.all([4, 5].map(company => epoch(tx, company)))).toEqual(
                    before.map(value => value + 1)
                );
                throw rollback;
            })
        ).rejects.toBe(rollback);
        expect(await epochs(4, 5)).toEqual(before);
        await transact(async tx => {
            expect(
                await tx`SELECT id FROM pdr_ai_v2_document_context_chunks
                             WHERE id IN (40, 41, 50)`
            ).toHaveLength(0);
        });
    });
    it("keeps chunk moves, parent company moves and cascading deletes covered", async () => {
        await transact(async tx => {
            const a = await epoch(tx, 4);
            const b = await epoch(tx, 5);
            await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                      VALUES (40, 41), (41, 41)`;
            await tx`UPDATE pdr_ai_v2_document_context_chunks SET document_id = 51 WHERE id = 40`;
            expect(await epoch(tx, 4)).toBe(a + 2);
            expect(await epoch(tx, 5)).toBe(b + 1);
            await tx`DELETE FROM pdr_ai_v2_document_context_chunks WHERE id = 40`;
            expect(await epoch(tx, 5)).toBe(b + 2);
            await tx`UPDATE pdr_ai_v2_document SET company_id = 5 WHERE id = 41`;
            expect(await epoch(tx, 4)).toBe(a + 3);
            expect(await epoch(tx, 5)).toBe(b + 3);
            await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                      VALUES (42, 41), (43, 41)`;
            expect(await epoch(tx, 4)).toBe(a + 3);
            expect(await epoch(tx, 5)).toBe(b + 4);
            await tx`DELETE FROM pdr_ai_v2_document WHERE id = 41`;
            expect(await epoch(tx, 5)).toBe(b + 5);
            expect(
                await tx`SELECT id FROM pdr_ai_v2_document_context_chunks WHERE document_id = 41`
            ).toHaveLength(0);
        });
    });
    it("waits for a same-tenant authority reader and lets the other tenant commit", async () => {
        let release!: () => void;
        let locked!: () => void;
        let writerPid = 0;
        let readerPid = 0;
        const readerReleased = new Promise<void>(resolve => {
            release = resolve;
        });
        const readerLocked = new Promise<void>(resolve => {
            locked = resolve;
        });
        const before = await epochs(1, 2);
        const reader = transact(async tx => {
            const [row] = await tx`SELECT version, pg_backend_pid() AS pid
                                  FROM pdr_ai_v2_vantage_weekly_review_epochs
                                  WHERE company_id = 1 FOR SHARE`;
            readerPid = Number(row?.pid);
            locked();
            await readerReleased;
            expect(await epoch(tx, 1)).toBe(before[0]);
            expect(
                await tx`SELECT id FROM pdr_ai_v2_document_context_chunks WHERE id = 100`
            ).toHaveLength(0);
        });
        let writer: Promise<unknown> | undefined;
        try {
            await Promise.race([reader, readerLocked]);
            writer = transact(async tx => {
                const [row] = await tx`SELECT pg_backend_pid() AS pid`;
                writerPid = Number(row?.pid);
                await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                          VALUES (100, 11), (101, 12)`;
            });
            const deadline = Date.now() + 2000;
            let blockedByReader = false;
            while (!blockedByReader && Date.now() < deadline) {
                if (writerPid) {
                    const [row] =
                        await db`SELECT ${readerPid}::int = ANY(pg_blocking_pids(${writerPid}::int))
                                         AS blocked`;
                    blockedByReader = row?.blocked === true;
                }
                if (!blockedByReader) await delay(15);
            }
            expect(blockedByReader).toBe(true);
            await transact(async tx => {
                await tx`SET LOCAL lock_timeout = '500ms'`;
                await tx`INSERT INTO pdr_ai_v2_document_context_chunks (id, document_id)
                          VALUES (110, 21), (111, 21)`;
                expect(await epoch(tx, 2)).toBe(before[1]! + 1);
            });
        } finally {
            release();
            await Promise.all([reader, writer]);
        }
        expect(await epochs(1, 2)).toEqual(before.map(value => value + 1));
    });
});
