import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
    DOCUMENT_DIGEST_WORK_KEY_SQL,
    type DocumentDigest,
} from "@launchstack/store/document-digests";
import { DigestOutputInvalid } from "./document-digest-provider";
import type { WeeklyReviewQuery } from "./weekly-review-types";

export const DIGEST_WORK_ATTEMPT_MS = 65_000;

/** Candidate scans and atomic claims use the same cooldown and retry rules. */
export function digestWorkMayClaimSql(restartExhausted: string) {
    return `existing_work.next_attempt_at<=clock_timestamp()
           AND (existing_work.attempts<3 OR
                ((${restartExhausted}) AND (existing_work.lease_token IS NULL OR
                     existing_work.next_attempt_at<=clock_timestamp()-interval '15 minutes')))`;
}

/** A worker crash leaves only an expiring lease for this exact piece of content. */
export async function claimDocumentDigest(
    query: WeeklyReviewQuery,
    versionId: string,
    contentHash: string,
    restartExhausted = false
) {
    const token = randomUUID();
    const [row] = await query(
        `INSERT INTO pdr_ai_v2_vantage_digest_work AS existing_work
             (version_id,content_hash,lease_token,next_attempt_at,attempts)
         SELECT $1::bigint,${DOCUMENT_DIGEST_WORK_KEY_SQL},$3::uuid,clock_timestamp()+interval '90 seconds',1 FROM pdr_ai_v2_document_versions v JOIN pdr_ai_v2_document d ON d.id=v.document_id WHERE v.id=$1::bigint
         ON CONFLICT (version_id,content_hash) DO UPDATE
             SET lease_token=excluded.lease_token,next_attempt_at=excluded.next_attempt_at,
                 attempts=CASE WHEN existing_work.attempts>=3 THEN 1
                               ELSE existing_work.attempts+1 END
         WHERE ${digestWorkMayClaimSql("$4::boolean")}
         RETURNING lease_token`,
        [versionId, contentHash, token, restartExhausted]
    );
    return row ? token : null;
}

export async function settleDocumentDigest(
    query: WeeklyReviewQuery,
    versionId: string,
    contentHash: string,
    token: string,
    ready: boolean
) {
    await query(
        ready
            ? `DELETE FROM pdr_ai_v2_vantage_digest_work
               WHERE version_id=$1::bigint AND $2::text IS NOT NULL AND lease_token=$3::uuid`
            : `UPDATE pdr_ai_v2_vantage_digest_work
               SET lease_token=NULL,next_attempt_at=clock_timestamp()+
                    CASE WHEN attempts>=3 THEN interval '15 minutes'
                         ELSE attempts*interval '15 seconds' END
               WHERE version_id=$1::bigint AND $2::text IS NOT NULL AND lease_token=$3::uuid`,
        [versionId, contentHash, token]
    );
}

const sharedDigestWorkStatus = async (
    query: WeeklyReviewQuery,
    versionId: string,
    contentHash: string
) => {
    const [row] = await query(
        `SELECT attempts,lease_token,next_attempt_at>clock_timestamp() AS cooling_down
           FROM pdr_ai_v2_vantage_digest_work WHERE version_id=$1::bigint AND content_hash=(SELECT ${DOCUMENT_DIGEST_WORK_KEY_SQL} FROM pdr_ai_v2_document_versions v JOIN pdr_ai_v2_document d ON d.id=v.document_id WHERE v.id=$1::bigint)`,
        [versionId, contentHash]
    );
    return {
        exhausted:
            row !== undefined &&
            Number(row.attempts) >= 3 &&
            (row.lease_token === null || !row.cooling_down),
    };
};

/**
 * Returns the cached digests, with this version's when it could be made. A version
 * whose digest cannot be produced (the model's reply was unusable, or its work gave
 * up after three attempts) comes back without one: the review shows it as
 * "unavailable" rather than failing every owner's review over one document.
 * Cancellation and authority errors still propagate.
 */
export async function prepareSharedDocumentDigest(
    query: WeeklyReviewQuery,
    versionId: string,
    hash: string,
    signal: AbortSignal,
    read: () => Promise<Map<string, DocumentDigest>>,
    generate: (signal: AbortSignal) => Promise<Map<string, DocumentDigest>>
) {
    for (;;) {
        signal.throwIfAborted();
        const cached = await read();
        if (cached.has(versionId)) return cached;
        const token = await claimDocumentDigest(query, versionId, hash, true);
        if (token) {
            let ready = false;
            try {
                const attemptSignal = AbortSignal.any([
                    signal,
                    AbortSignal.timeout(DIGEST_WORK_ATTEMPT_MS),
                ]);
                const result = await generate(attemptSignal);
                ready = result.has(versionId);
                return result;
            } catch (error) {
                if (signal.aborted || !(error instanceof DigestOutputInvalid)) throw error;
                return cached;
            } finally {
                await settleDocumentDigest(query, versionId, hash, token, ready);
            }
        }
        if ((await sharedDigestWorkStatus(query, versionId, hash)).exhausted) return cached;
        await sleep(1000, undefined, { signal });
    }
}
