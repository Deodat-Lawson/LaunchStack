import { inngest } from "~/server/inngest/client";
import { topicFirstProvider } from "./weekly-review-topic-types";

export const DIGEST_SOURCE_INDEXED_EVENT = "vantage/document-digest.source-indexed";

export async function wakeDocumentDigest(companyId: string, documentId: string) {
    if (process.env.VANTAGE_WEEKLY_REVIEW_ENABLED !== "true" || topicFirstProvider() !== "configured")
        return;
    await inngest.send({
        name: DIGEST_SOURCE_INDEXED_EVENT,
        data: { companyId, documentId },
    });
}

/** Emit bounded exact-version batches after the caller's read transaction ends. */
export async function enqueueRankingDocumentDigests(
    companyId: string,
    versionIds: readonly string[]
) {
    if (!/^[1-9]\d*$/.test(companyId) || versionIds.some(id => !/^[1-9]\d*$/.test(id)))
        throw new Error("invalid_digest_identity");
    const ids = [...new Set(versionIds)];
    for (let index = 0; index < ids.length; index += 24)
        await inngest.send({
            name: DIGEST_SOURCE_INDEXED_EVENT,
            data: { companyId, versionIds: ids.slice(index, index + 24) },
        });
}
