import { and, eq, sql } from "drizzle-orm";
import { document } from "@launchstack/store/schema";
import { db } from "~/server/db";
import { resolveMemberContext, type WorkspaceContext } from "~/lib/require-workspace-context";
import { scopedDocumentWhere } from "~/lib/authz/scope";
import type { Tx } from "./db-types";

/** Resolve live membership and folder grants while the document and ACL writers are fenced. */
export async function withDocumentRead<T>(
    expected: Pick<WorkspaceContext, "authUserId" | "companyId">,
    documentId: number,
    read: (tx: Tx, doc: typeof document.$inferSelect) => Promise<T>
): Promise<T | null> {
    return db.transaction(async tx => {
        await tx.execute(sql`SET LOCAL statement_timeout='5000ms'`);
        await tx.execute(sql`SET LOCAL lock_timeout='1000ms'`);
        await tx.execute(sql`INSERT INTO pdr_ai_v2_vantage_source_fences(document_id)
            SELECT id FROM pdr_ai_v2_document WHERE id=${documentId} AND company_id=${expected.companyId}
            AND NOT EXISTS (SELECT 1 FROM pdr_ai_v2_vantage_source_fences WHERE document_id=${documentId})
            ON CONFLICT(document_id) DO NOTHING`);
        await tx.execute(sql`SELECT f.document_id FROM pdr_ai_v2_vantage_source_fences f
            JOIN pdr_ai_v2_document d ON d.id=f.document_id
            WHERE f.document_id=${documentId} AND d.company_id=${expected.companyId} FOR SHARE OF f`);
        await tx.execute(sql`INSERT INTO pdr_ai_v2_vantage_weekly_review_epochs(company_id)
            VALUES(${expected.companyId}) ON CONFLICT DO NOTHING`);
        await tx.execute(sql`SELECT version FROM pdr_ai_v2_vantage_weekly_review_epochs
            WHERE company_id=${expected.companyId} FOR SHARE`);
        const current = await resolveMemberContext(expected.authUserId, expected.companyId, tx);
        if (!current?.can("documents.read")) return null;
        const [doc] = await tx
            .select()
            .from(document)
            .where(
                and(
                    eq(document.id, documentId),
                    scopedDocumentWhere(current.companyId, await current.documentScope())
                )
            );
        return doc ? read(tx, doc) : null;
    });
}
