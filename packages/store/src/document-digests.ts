import { createHash } from "node:crypto";

/** Bump whenever the digest format, provider contract, or required input fields change. */
export const DOCUMENT_DIGEST_FORMAT_VERSION = "doc-digest/1";
export const DOCUMENT_DIGEST_WORK_KEY_SQL = `encode(sha256(convert_to(jsonb_build_array(
    $2::text,'${DOCUMENT_DIGEST_FORMAT_VERSION}',d.title,d.category,
    COALESCE(d.current_version_id::text,''),
    (SELECT id::text FROM pdr_ai_v2_document_versions WHERE document_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1)
)::text,'UTF8')),'hex')`;

export type DocumentQuery = (
    sql: string,
    parameters?: unknown[]
) => Promise<Record<string, unknown>[]>;
export type CanonicalChunk = {
    id: string | number | bigint;
    page_number: number | null;
    line_start: number | null;
    content: string;
};
/** PostgreSQL ascending ordering puts NULL last. Text is preserved byte for byte. */
export function canonicalVersionText(chunks: readonly CanonicalChunk[]): string {
    const compareNullable = (a: number | null, b: number | null) =>
        a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b;
    return [...chunks]
        .sort(
            (a, b) =>
                compareNullable(a.page_number, b.page_number) ||
                compareNullable(a.line_start, b.line_start) ||
                (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0)
        )
        .map(chunk => chunk.content)
        .join("\n");
}
export const canonicalTextHash = (text: string): string =>
    createHash("sha256").update(text, "utf8").digest("hex");
export const CANONICAL_VERSION_HASH_SQL =
    "SELECT encode(sha256(convert_to(COALESCE(string_agg(content,E'\\n' ORDER BY page_number,line_start,id),''),'UTF8')),'hex') AS content_hash FROM pdr_ai_v2_document_context_chunks WHERE version_id=$1::bigint";
export async function canonicalVersionHash(
    query: DocumentQuery,
    versionId: string
): Promise<string> {
    const [row] = await query(CANONICAL_VERSION_HASH_SQL, [versionId]);
    return String(row?.content_hash);
}
export type DigestItem = {
    kind: "fact" | "number" | "open_item" | "decision" | "date" | "person";
    text: string;
    quote: string;
    location: { start: number; end: number };
};
export type DocumentDigest = {
    id: string;
    versionId: string;
    contentHash: string;
    formatVersion: typeof DOCUMENT_DIGEST_FORMAT_VERSION;
    headline: string;
    items: DigestItem[];
};
export type DigestProvider = (input: {
    title: string;
    text: string;
    signal?: AbortSignal;
}) => Promise<{ headline: string; items: Array<Omit<DigestItem, "location">> }>;
const kinds = new Set(["fact", "number", "open_item", "decision", "date", "person"]);
export function groundDigest(value: Awaited<ReturnType<DigestProvider>>, text: string) {
    let previousEnd = 0;
    const items: DigestItem[] = [];
    for (const item of value.items.slice(0, 24)) {
        if (
            !kinds.has(item.kind) ||
            typeof item.text !== "string" ||
            typeof item.quote !== "string" ||
            !item.quote
        )
            continue;
        let start = text.indexOf(item.quote, previousEnd);
        if (start < 0) start = text.indexOf(item.quote);
        if (start < 0) continue;
        previousEnd = start + item.quote.length;
        items.push({ ...item, location: { start, end: previousEnd } });
    }
    return { headline: String(value.headline).slice(0, 200), items };
}
/** Deterministic content-only fixture provider. No evaluator inputs are accepted. */
export const deterministicDigestProvider: DigestProvider = async ({ title, text }) => {
    const lines = text
        .split("\n")
        .map(line => line.trim())
        .filter(line => line.length >= 30 && line.length <= 600);
    // Repeated numbered templates can dominate long documents without adding facts.
    const signature = (line: string) => line.toLowerCase().replace(/\d+/g, "#");
    const frequency = new Map<string, number>();
    for (const line of lines) {
        const key = signature(line);
        frequency.set(key, (frequency.get(key) ?? 0) + 1);
    }
    const substantive = lines.filter(line => (frequency.get(signature(line)) ?? 0) < 3);
    const candidates = substantive.length ? substantive : lines;
    const important = candidates.filter(line =>
        /[0-9]|decision|risk|blocked|rollback|customer|security|revenue|metric/i.test(line)
    );
    return {
        headline: title.slice(0, 200),
        items: [...new Set([...important, ...candidates])]
            .slice(0, 24)
            .map(quote => ({ kind: /[0-9]/.test(quote) ? "number" : "fact", text: quote, quote })),
    };
};
/** ACL and restriction checks precede every cache read, body transfer and provider call. */
export async function getDigestsForVersions(input: {
    companyId: string;
    versionIds: string[];
    documentScope: (document: { id: number; category: string }) => boolean;
    query: DocumentQuery;
    provider?: DigestProvider;
    /** Ephemeral benchmark digests retain ACL/grounding and never touch the shared digest table. */
    cachePolicy?: "shared" | "ephemeral";
    /** A queued job can only generate the content it actually claimed. */
    expectedContentHash?: string;
    expectedCategory?: string;
    expectedHeadVersion?: string;
    /** Background jobs require the live workspace Beta gate in the source statement. */
    requireWorkspaceBeta?: boolean;
    signal?: AbortSignal;
    /** Refresh the actor's current ACL when independent short transactions are used. */
    authorizeDocument?: (document: { id: number; category: string }) => Promise<boolean>;
}): Promise<Map<string, DocumentDigest>> {
    const result = new Map<string, DocumentDigest>();
    for (const versionId of [...new Set(input.versionIds)].slice(0, 50)) {
        input.signal?.throwIfAborted();
        const authorize = async () => {
            const [document] = await input.query(
                `SELECT d.id,d.category,d.title,
                  COALESCE(d.current_version_id::text,'')||':'||(SELECT id::text FROM pdr_ai_v2_document_versions WHERE document_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1) AS head_version,
                  (SELECT encode(sha256(convert_to(COALESCE(string_agg(content,E'\\n' ORDER BY page_number,line_start,id),''),'UTF8')),'hex') FROM pdr_ai_v2_document_context_chunks WHERE document_id=d.id AND version_id=v.id) AS content_hash
                 FROM pdr_ai_v2_document_versions v JOIN pdr_ai_v2_document d ON d.id=v.document_id
                 WHERE v.id=$1::bigint AND d.company_id=$2::bigint
                  AND (NOT $3::boolean OR EXISTS(SELECT 1 FROM pdr_ai_v2_settings_values settings WHERE settings.company_id=d.company_id AND settings.scope_type='workspace' AND settings.scope_id='' AND settings.key='labs.betaApps' AND settings.value='true'::jsonb))
                  AND NOT EXISTS(SELECT 1 FROM pdr_ai_v2_document_settings WHERE document_id=d.id AND restricted=true)
                  AND NOT EXISTS(SELECT 1 FROM pdr_ai_v2_folder_settings f JOIN pdr_ai_v2_category c ON c.id=f.category_id WHERE f.company_id=d.company_id AND f.visibility='restricted' AND (d.category=c.name OR left(d.category,length(c.name)+1)=c.name||'/'))`,
                [versionId, input.companyId, input.requireWorkspaceBeta ?? false]
            );
            if (!document) return undefined;
            const identity = { id: Number(document.id), category: String(document.category) };
            if (
                !input.documentScope(identity) ||
                (input.authorizeDocument && !(await input.authorizeDocument(identity)))
            )
                return undefined;
            return document;
        };
        const document = await authorize();
        if (
            !document ||
            (input.expectedCategory !== undefined &&
                document.category !== input.expectedCategory) ||
            (input.expectedHeadVersion !== undefined &&
                document.head_version !== input.expectedHeadVersion)
        )
            continue;
        const contentHash = await canonicalVersionHash(input.query, versionId);
        if (input.expectedContentHash && input.expectedContentHash !== contentHash) continue;
        const titleHash = canonicalTextHash(String(document.title));
        const sameSource = async () => {
            const current = await authorize();
            return (
                current !== undefined &&
                current.category === document.category &&
                current.title === document.title &&
                current.head_version === document.head_version &&
                current.content_hash === contentHash
            );
        };
        const read = () =>
            input.query(
                `SELECT id,headline,items,EXISTS(SELECT 1 FROM pdr_ai_v2_document_digest_sources verified WHERE verified.version_id=$3::bigint AND verified.content_hash=$4) AS source_hash_verified FROM pdr_ai_v2_document_version_digests WHERE company_id=$1::bigint AND document_id=$2::bigint AND version_id=$3::bigint AND content_hash=$4 AND format_version='${DOCUMENT_DIGEST_FORMAT_VERSION}' AND input_title_hash=$5`,
                [input.companyId, document.id, versionId, contentHash, titleHash]
            );
        let [cached] = input.cachePolicy === "ephemeral" ? [] : await read();
        if (!cached && input.provider) {
            const [stats] = await input.query(
                "SELECT count(*) AS chunk_count,COALESCE(sum(octet_length(content)),0)+GREATEST(count(*)-1,0) AS text_bytes FROM pdr_ai_v2_document_context_chunks WHERE document_id=$1::bigint AND version_id=$2::bigint",
                [document.id, versionId]
            );
            if (
                !stats ||
                Number(stats.chunk_count) < 1 ||
                Number(stats.chunk_count) > 1024 ||
                Number(stats.text_bytes) > 140000
            )
                continue;
            const chunks = await input.query(
                "SELECT id,page_number,line_start,content FROM pdr_ai_v2_document_context_chunks WHERE document_id=$1::bigint AND version_id=$2::bigint ORDER BY page_number,line_start,id LIMIT 1025",
                [document.id, versionId]
            );
            const text = canonicalVersionText(chunks as CanonicalChunk[]);
            if (
                chunks.length > 1024 ||
                Buffer.byteLength(text) > 140000 ||
                text.length > 120000 ||
                canonicalTextHash(text) !== contentHash ||
                !(await sameSource())
            )
                continue;
            input.signal?.throwIfAborted();
            const digest = groundDigest(
                await input.provider({ title: String(document.title), text, signal: input.signal }),
                text
            );
            input.signal?.throwIfAborted();
            if (
                !(await sameSource()) ||
                (await canonicalVersionHash(input.query, versionId)) !== contentHash
            )
                continue;
            if (input.cachePolicy === "ephemeral") {
                result.set(versionId, {
                    id: "ephemeral:" + versionId + ":" + contentHash,
                    versionId,
                    contentHash,
                    formatVersion: DOCUMENT_DIGEST_FORMAT_VERSION,
                    ...digest,
                });
                continue;
            }
            await input.query(
                `INSERT INTO pdr_ai_v2_document_version_digests (company_id,document_id,version_id,content_hash,format_version,headline,items,input_title_hash)
                 SELECT $1::bigint,$2::bigint,$3::bigint,$4,'${DOCUMENT_DIGEST_FORMAT_VERSION}',$5,$6::jsonb,$7
                 FROM pdr_ai_v2_document d JOIN pdr_ai_v2_document_versions v ON v.document_id=d.id AND v.id=$3::bigint
                 WHERE d.company_id=$1::bigint AND d.id=$2::bigint AND d.category=$8
                   AND (NOT $10::boolean OR EXISTS(SELECT 1 FROM pdr_ai_v2_settings_values settings WHERE settings.company_id=d.company_id AND settings.scope_type='workspace' AND settings.scope_id='' AND settings.key='labs.betaApps' AND settings.value='true'::jsonb))
                   AND encode(sha256(convert_to(d.title,'UTF8')),'hex')=$7
                   AND COALESCE(d.current_version_id::text,'')||':'||(SELECT id::text FROM pdr_ai_v2_document_versions WHERE document_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1)=$9
                   AND NOT EXISTS(SELECT 1 FROM pdr_ai_v2_document_settings WHERE document_id=d.id AND restricted=true)
                   AND NOT EXISTS(SELECT 1 FROM pdr_ai_v2_folder_settings f JOIN pdr_ai_v2_category c ON c.id=f.category_id WHERE f.company_id=d.company_id AND f.visibility='restricted' AND (d.category=c.name OR left(d.category,length(c.name)+1)=c.name||'/'))
                   AND (SELECT encode(sha256(convert_to(COALESCE(string_agg(content,E'\\n' ORDER BY page_number,line_start,id),''),'UTF8')),'hex') FROM pdr_ai_v2_document_context_chunks WHERE document_id=d.id AND version_id=v.id)=$4
                 ON CONFLICT (version_id,content_hash,format_version) DO UPDATE SET headline=excluded.headline,items=excluded.items,input_title_hash=excluded.input_title_hash`,
                [
                    input.companyId,
                    document.id,
                    versionId,
                    contentHash,
                    digest.headline,
                    JSON.stringify(digest.items),
                    titleHash,
                    document.category,
                    document.head_version,
                    input.requireWorkspaceBeta ?? false,
                ]
            );
            [cached] = await read();
        }
        if (
            cached &&
            (await sameSource()) &&
            (await canonicalVersionHash(input.query, versionId)) === contentHash
        ) {
            // Provider-free lookups also run in read-only transactions. Only
            // the existing writable cache-generation mode refreshes markers.
            if (cached.source_hash_verified === false && input.provider) {
                const [registered] = await input.query(
                    "SELECT pdr_ai_v2_register_digest_source($1::bigint,$2::bigint,$3::bigint,$4) AS ready",
                    [input.companyId, document.id, versionId, contentHash]
                );
                if (registered?.ready !== true) continue;
            }
            result.set(versionId, {
                id: String(cached.id),
                versionId,
                contentHash,
                formatVersion: DOCUMENT_DIGEST_FORMAT_VERSION,
                headline: String(cached.headline),
                items: cached.items as DigestItem[],
            });
        }
    }
    return result;
}
