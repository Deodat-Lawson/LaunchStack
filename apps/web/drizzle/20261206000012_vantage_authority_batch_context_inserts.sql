-- Each inserted batch invalidates its affected companies in the inserting
-- transaction. Epoch values are freshness markers, not counts of inserted rows.
CREATE FUNCTION pdr_ai_v2_vantage_bump_context_chunk_inserts() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO pdr_ai_v2_vantage_weekly_review_epochs AS epochs (company_id)
    SELECT DISTINCT document.company_id
    FROM inserted_context_chunks AS chunk
    JOIN pdr_ai_v2_document AS document ON document.id = chunk.document_id
    WHERE document.company_id IS NOT NULL
    ORDER BY document.company_id
    ON CONFLICT (company_id) DO UPDATE SET version = epochs.version + 1;
    RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER vantage_authority_change ON pdr_ai_v2_document_context_chunks;
--> statement-breakpoint
CREATE TRIGGER vantage_authority_change AFTER UPDATE OR DELETE
ON pdr_ai_v2_document_context_chunks
FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_vantage_bump_authority();
--> statement-breakpoint
CREATE TRIGGER vantage_authority_chunk_insert AFTER INSERT
ON pdr_ai_v2_document_context_chunks
REFERENCING NEW TABLE AS inserted_context_chunks
FOR EACH STATEMENT EXECUTE FUNCTION pdr_ai_v2_vantage_bump_context_chunk_inserts();
