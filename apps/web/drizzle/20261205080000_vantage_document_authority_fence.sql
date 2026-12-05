-- Document source writes use ordered document fences. Permission and configuration epoch triggers stay active.
LOCK TABLE pdr_ai_v2_document,pdr_ai_v2_document_versions,pdr_ai_v2_document_context_chunks IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE pdr_ai_v2_vantage_source_fences (document_id bigint PRIMARY KEY,version bigint NOT NULL DEFAULT 1);
--> statement-breakpoint
INSERT INTO pdr_ai_v2_vantage_source_fences(document_id) SELECT id FROM pdr_ai_v2_document;
--> statement-breakpoint
CREATE FUNCTION pdr_ai_v2_vantage_fence_source_write() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    previous_id bigint;
    next_id bigint;
    source_id bigint;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        IF TG_TABLE_NAME='pdr_ai_v2_document' THEN previous_id := OLD.id;
        ELSE previous_id := OLD.document_id; END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        IF TG_TABLE_NAME='pdr_ai_v2_document' THEN next_id := NEW.id;
        ELSE next_id := NEW.document_id; END IF;
    END IF;
    FOR source_id IN SELECT DISTINCT id FROM unnest(ARRAY[previous_id,next_id]) AS ids(id) WHERE id IS NOT NULL ORDER BY id
    LOOP
        INSERT INTO pdr_ai_v2_vantage_source_fences(document_id) VALUES(source_id)
        ON CONFLICT(document_id) DO UPDATE SET version=pdr_ai_v2_vantage_source_fences.version+1;
    END LOOP;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER vantage_authority_change ON pdr_ai_v2_document;
--> statement-breakpoint
DROP TRIGGER vantage_authority_change ON pdr_ai_v2_document_versions;
--> statement-breakpoint
DROP TRIGGER vantage_authority_change ON pdr_ai_v2_document_context_chunks;
--> statement-breakpoint
DROP TRIGGER vantage_authority_chunk_insert ON pdr_ai_v2_document_context_chunks;
--> statement-breakpoint
CREATE TRIGGER vantage_source_fence BEFORE INSERT OR UPDATE OR DELETE ON pdr_ai_v2_document FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_vantage_fence_source_write();
--> statement-breakpoint
CREATE TRIGGER vantage_source_fence BEFORE INSERT OR UPDATE OR DELETE ON pdr_ai_v2_document_versions FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_vantage_fence_source_write();
--> statement-breakpoint
CREATE TRIGGER vantage_source_fence BEFORE INSERT OR UPDATE OR DELETE ON pdr_ai_v2_document_context_chunks FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_vantage_fence_source_write();
