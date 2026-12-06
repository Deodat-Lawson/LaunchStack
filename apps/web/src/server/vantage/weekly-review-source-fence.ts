import { WeeklyReviewConflict, type WeeklyReviewQuery } from "./weekly-review-types";

/** Lock in writer order before resolving permissions. Historical documents are seeded lazily. */
export async function lockVantageSourceFences(
    query: WeeklyReviewQuery,
    documentIds: readonly string[],
    companyId: string,
    mode: "share" | "update" = "share"
) {
    if (documentIds.some(id => !/^[1-9]\d*$/.test(id)))
        throw new WeeklyReviewConflict("source_access_denied", 403);
    const ids = [...new Set(documentIds)].sort((a, b) =>
        BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0
    );
    if (!ids.length) return;
    await query(
        `INSERT INTO pdr_ai_v2_vantage_source_fences(document_id)
         SELECT d.id FROM pdr_ai_v2_document d
         WHERE d.id=ANY($1::bigint[]) AND d.company_id=$2::bigint AND NOT EXISTS (
             SELECT 1 FROM pdr_ai_v2_vantage_source_fences f WHERE f.document_id=d.id
         ) ORDER BY d.id ON CONFLICT(document_id) DO NOTHING`,
        [ids, companyId]
    );
    const rows = await query(
        "SELECT f.document_id FROM pdr_ai_v2_vantage_source_fences f JOIN pdr_ai_v2_document d ON d.id=f.document_id WHERE f.document_id=ANY($1::bigint[]) AND d.company_id=$2::bigint ORDER BY f.document_id " +
            (mode === "update" ? "FOR UPDATE OF f" : "FOR SHARE OF f"),
        [ids, companyId]
    );
    if (rows.length !== ids.length) throw new WeeklyReviewConflict("source_access_denied", 403);
}
