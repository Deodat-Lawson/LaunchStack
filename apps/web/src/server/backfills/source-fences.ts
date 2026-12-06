import type { Backfill } from "@launchstack/store/backfills";
import { DOCUMENT_DIGEST_FORMAT_VERSION } from "@launchstack/store/document-digests";
import { sql } from "drizzle-orm";

/** Runtime readers also initialize missing fences, so this optimization is optional. */
export const sourceFencesBackfill: Backfill = {
    id: "2026-12-vantage-source-fences",
    description: "Initialize document source fences in bounded keyset batches",
    requiresEngine: false,
    async step({ db, cursor, batchSize }) {
        const after = typeof cursor === "string" ? cursor : "0";
        const rows = await db.execute(sql`
            WITH batch AS (
                SELECT id FROM pdr_ai_v2_document WHERE id > ${after}::bigint
                ORDER BY id LIMIT ${batchSize}
            ), inserted AS (
                INSERT INTO pdr_ai_v2_vantage_source_fences(document_id)
                SELECT id FROM batch ORDER BY id ON CONFLICT DO NOTHING
            ) SELECT id::text FROM batch ORDER BY id
        `);
        const values = Array.isArray(rows) ? rows : (rows as { rows: { id: string }[] }).rows;
        return {
            cursor: values.length ? String(values[values.length - 1]!.id) : null,
            processed: values.length,
        };
    },
};

/** Refresh the canonical marker for previously cached digests without migration DML. */
export const digestSourceMarkersBackfill: Backfill = {
    id: "2026-12-document-digest-source-markers",
    description: "Verify cached digest bodies and register canonical source markers",
    requiresEngine: false,
    async step({ db, cursor, batchSize }) {
        const after = typeof cursor === "string" ? cursor : "0";
        const rows = await db.execute(sql`
            SELECT id::text, pdr_ai_v2_register_digest_source(company_id,document_id,version_id,content_hash)
            FROM pdr_ai_v2_document_version_digests
            WHERE id > ${after}::bigint AND format_version=${DOCUMENT_DIGEST_FORMAT_VERSION}
            ORDER BY id LIMIT ${batchSize}
        `);
        const values = Array.isArray(rows) ? rows : (rows as { rows: { id: string }[] }).rows;
        return {
            cursor: values.length ? String(values[values.length - 1]!.id) : null,
            processed: values.length,
        };
    },
};
