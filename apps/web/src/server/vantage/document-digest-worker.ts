import {
    DOCUMENT_DIGEST_FORMAT_VERSION,
    DOCUMENT_DIGEST_WORK_KEY_SQL,
    getDigestsForVersions,
} from "@launchstack/store/document-digests";
import { betaAppsOn } from "~/server/beta-apps";
import { inngest } from "~/server/inngest/client";
import { withWorkspaceChatModels } from "~/server/workspace-models/scope";
import { resolveDocumentDigestProvider } from "./document-digest-provider";
import { DIGEST_SOURCE_INDEXED_EVENT } from "./document-digest-queue";
import {
    claimDocumentDigest,
    digestWorkMayClaimSql,
    DIGEST_WORK_ATTEMPT_MS,
    settleDocumentDigest,
} from "./document-digest-work";
import { weeklyReviewDatabase, weeklyReviewEnabled } from "./weekly-review-service";
import { topicFirstProvider } from "./weekly-review-topic-types";

/** Versions one scan statement inspects (hashing their bodies) per page. */
const SCAN_PAGE_SIZE = 256;
/** Pages one scheduled run may inspect before it stops scanning. */
const MAX_SCAN_PAGES_PER_RUN = 16;
/** Digests one run generates; provider work, not the scan, bounds a run. */
const MAX_DIGESTS_PER_RUN = 24;
/** Exhausted work is retried by the backstop only after this long, so a poison version stays cheap. */
const EXHAUSTED_RETRY_SQL = "existing_work.next_attempt_at<=clock_timestamp()-interval '6 hours'";
const query = (statement: string, args?: unknown[]) =>
    weeklyReviewDatabase.transaction(async execute => {
        await execute("SET LOCAL statement_timeout='10000ms'");
        await execute("SET LOCAL lock_timeout='1000ms'");
        return execute(statement, args);
    });

export type DigestCandidate = {
    companyId: string;
    versionId: string;
    contentHash: string;
    category: string;
    headVersion: string;
    restartExhausted?: boolean;
};

function backgroundDigestsEnabled() {
    return weeklyReviewEnabled() && topicFirstProvider() === "configured";
}

type DigestScanFilter = { companyId?: string; documentId?: string; versionIds?: readonly string[] };

/** The scheduled scan also picks up in-place changes to canonical chunks. */
export async function findBackgroundDigestCandidates(
    filter: DigestScanFilter = {}
): Promise<DigestCandidate[]> {
    return (await scanBackgroundDigestCandidates(filter)).candidates;
}

/**
 * One page of the backstop scan. `wrapped` is true when the cursor went back to
 * the start (or the call was targeted), so a run knows it has seen everything.
 */
export async function scanBackgroundDigestCandidates(
    { companyId, documentId, versionIds }: DigestScanFilter = {},
    limit = MAX_DIGESTS_PER_RUN
): Promise<{ candidates: DigestCandidate[]; wrapped: boolean }> {
    if (!backgroundDigestsEnabled()) return { candidates: [], wrapped: true };
    const take = Math.max(1, Math.min(MAX_DIGESTS_PER_RUN, limit));
    let wrapped = true;
    const rows = await weeklyReviewDatabase.transaction(async execute => {
        await execute("SET LOCAL statement_timeout='10000ms'");
        await execute("SET LOCAL lock_timeout='1000ms'");
        const scope = JSON.stringify([companyId ?? null, documentId ?? null]);
        const targeted = versionIds !== undefined;
        let after = "0";
        let pageEnd: string | undefined;
        if (!targeted) {
            await execute(
                "INSERT INTO pdr_ai_v2_vantage_digest_scan_cursors(scope,last_version_id) VALUES($1,0) ON CONFLICT DO NOTHING",
                [scope]
            );
            const [cursor] = await execute(
                "SELECT last_version_id::text AS last_version_id FROM pdr_ai_v2_vantage_digest_scan_cursors WHERE scope=$1 FOR UPDATE",
                [scope]
            );
            if (typeof cursor?.last_version_id === "string") after = cursor.last_version_id;
            const page = await execute(
                "SELECT v.id FROM pdr_ai_v2_document_versions v JOIN pdr_ai_v2_document d ON d.id=v.document_id WHERE v.id>$1::bigint AND ($2::bigint IS NULL OR d.company_id=$2::bigint) AND ($3::bigint IS NULL OR d.id=$3::bigint) ORDER BY v.id LIMIT $4",
                [after, companyId ?? null, documentId ?? null, SCAN_PAGE_SIZE]
            );
            pageEnd = page.length === SCAN_PAGE_SIZE ? String(page[page.length - 1]!.id) : "0";
        }
        const candidates = await execute(
            `WITH page AS MATERIALIZED (
             SELECT v.id,v.document_id FROM pdr_ai_v2_document_versions v
             JOIN pdr_ai_v2_document d ON d.id=v.document_id
             WHERE v.id>$4::bigint AND ($5::bigint[] IS NULL OR v.id=ANY($5::bigint[])) AND ($1::bigint IS NULL OR d.company_id=$1)
               AND ($2::bigint IS NULL OR d.id=$2)
             ORDER BY v.id LIMIT $6
           ) SELECT d.company_id,v.id,d.category,body.content_hash,
             EXISTS (
                 SELECT 1 FROM pdr_ai_v2_vantage_digest_work existing_work
                 WHERE existing_work.version_id=v.id AND existing_work.attempts>=3
                   AND existing_work.content_hash=${DOCUMENT_DIGEST_WORK_KEY_SQL.replace("$2::text", "body.content_hash::text")}
             ) AS restart_exhausted,
             COALESCE(d.current_version_id::text,'')||':'||(SELECT id::text FROM pdr_ai_v2_document_versions WHERE document_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1) AS head_version
           FROM page v
           JOIN pdr_ai_v2_document d ON d.id=v.document_id
           JOIN pdr_ai_v2_settings_values settings ON settings.company_id=d.company_id
                AND settings.scope_type='workspace' AND settings.scope_id=''
                AND settings.key='labs.betaApps' AND settings.value='true'::jsonb
           CROSS JOIN LATERAL (
               SELECT encode(sha256(convert_to(string_agg(c.content,E'\\n'
                       ORDER BY c.page_number,c.line_start,c.id),'UTF8')),'hex') AS content_hash
               FROM pdr_ai_v2_document_context_chunks c
               WHERE c.version_id=v.id AND c.document_id=d.id
               HAVING count(*) BETWEEN 1 AND 1024
                  AND sum(octet_length(c.content))+count(*)-1<=140000
                  AND sum(length(c.content))+count(*)-1<=120000
           ) body
           WHERE ($1::bigint IS NULL OR d.company_id=$1)
             AND ($2::bigint IS NULL OR d.id=$2)
             AND NOT EXISTS (
                 SELECT 1 FROM pdr_ai_v2_document_settings s
                 WHERE s.document_id=d.id AND s.restricted
             )
             AND NOT EXISTS (
                 SELECT 1 FROM pdr_ai_v2_folder_settings s
                 JOIN pdr_ai_v2_category c ON c.id=s.category_id
                 WHERE s.company_id=d.company_id AND s.visibility='restricted'
                   AND (d.category=c.name OR left(d.category,length(c.name)+1)=c.name||'/')
             )
             AND NOT EXISTS (
                 SELECT 1 FROM pdr_ai_v2_document_version_digests ready
                 WHERE ready.version_id=v.id AND ready.content_hash=body.content_hash
                   AND ready.format_version='${DOCUMENT_DIGEST_FORMAT_VERSION}'
                   AND EXISTS(SELECT 1 FROM pdr_ai_v2_document_digest_sources verified WHERE verified.version_id=v.id AND verified.content_hash=body.content_hash)
                   AND ready.input_title_hash=encode(sha256(convert_to(d.title,'UTF8')),'hex')
             )
             AND NOT EXISTS (
                 SELECT 1 FROM pdr_ai_v2_vantage_digest_work existing_work
                 WHERE existing_work.version_id=v.id AND existing_work.content_hash=${DOCUMENT_DIGEST_WORK_KEY_SQL.replace("$2::text", "body.content_hash::text")}
                   AND NOT (${digestWorkMayClaimSql("$5::bigint[] IS NOT NULL OR " + EXHAUSTED_RETRY_SQL)})
             )
           ORDER BY v.id
           LIMIT $3`,
            [
                companyId ?? null,
                documentId ?? null,
                take,
                after,
                versionIds ?? null,
                targeted ? Math.max(1, versionIds.length) : SCAN_PAGE_SIZE,
            ]
        );
        if (pageEnd !== undefined) {
            // A full batch may stop inside the page: resume right after its last version.
            const next = candidates.length === take ? String(candidates[take - 1]!.id) : pageEnd;
            wrapped = next === "0";
            await execute(
                "UPDATE pdr_ai_v2_vantage_digest_scan_cursors SET last_version_id=$2::bigint WHERE scope=$1",
                [scope, next]
            );
        }
        return candidates;
    });
    const candidates = rows.map(row => ({
        companyId: String(row.company_id),
        versionId: String(row.id),
        contentHash: String(row.content_hash),
        category: String(row.category),
        headVersion: String(row.head_version),
        ...(versionIds !== undefined || row.restart_exhausted === true
            ? { restartExhausted: true }
            : {}),
    }));
    return { candidates, wrapped };
}

export async function generateBackgroundDigest(candidate: DigestCandidate) {
    const { companyId, versionId, contentHash } = candidate;
    const authorized = () => backgroundDigestsEnabled() && betaAppsOn(BigInt(companyId));
    if (!(await authorized())) return "skipped";
    const token = await claimDocumentDigest(
        query,
        versionId,
        contentHash,
        candidate.restartExhausted
    );
    if (!token) return "skipped";
    const signal = AbortSignal.timeout(DIGEST_WORK_ATTEMPT_MS);
    let ready = false;
    try {
        const digests = await withWorkspaceChatModels(companyId, "vantage", () =>
            getDigestsForVersions({
                companyId,
                versionIds: [versionId],
                expectedContentHash: contentHash,
                expectedCategory: candidate.category,
                expectedHeadVersion: candidate.headVersion,
                query,
                documentScope: () => true,
                requireWorkspaceBeta: true,
                authorizeDocument: async () => backgroundDigestsEnabled(),
                provider: resolveDocumentDigestProvider(),
                signal,
            })
        );
        ready = digests.has(versionId);
        return ready ? "ready" : "skipped";
    } finally {
        await settleDocumentDigest(query, versionId, contentHash, token, ready);
    }
}

export const vantageDocumentDigestBackfillJob = inngest.createFunction(
    {
        id: "vantage-document-digests",
        name: "Vantage document digest preparation",
        retries: 0,
        concurrency: [{ limit: 1 }],
    },
    [{ cron: "3-59/5 * * * *" }, { event: DIGEST_SOURCE_INDEXED_EVENT }],
    async ({ event, step }) => {
        const filter = "companyId" in event.data ? event.data : {};
        // Page through the backlog until a run's worth of digests is found or the
        // scan has wrapped, so already-digested versions do not starve the rest.
        const candidates: DigestCandidate[] = [];
        for (let page = 0; page < MAX_SCAN_PAGES_PER_RUN; page++) {
            const found = await step.run(
                page === 0 ? "find-missing-digests" : `find-missing-digests-${page}`,
                () =>
                    scanBackgroundDigestCandidates(filter, MAX_DIGESTS_PER_RUN - candidates.length)
            );
            candidates.push(...found.candidates);
            if (found.wrapped || candidates.length >= MAX_DIGESTS_PER_RUN) break;
        }
        let ready = 0;
        for (let index = 0; index < candidates.length; index += 2) {
            const batch = candidates.slice(index, index + 2);
            const results = await Promise.all(
                batch.map(candidate =>
                    step.run(`digest-${candidate.versionId}`, async () => {
                        try {
                            return await generateBackgroundDigest(candidate);
                        } catch {
                            // The exact version/hash's next attempt is scheduled by the lease row.
                            return "failed";
                        }
                    })
                )
            );
            ready += results.filter(result => result === "ready").length;
        }
        return { scanned: candidates.length, ready };
    }
);
