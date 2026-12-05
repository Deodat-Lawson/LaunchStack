CREATE TABLE "pdr_ai_v2_document_digest_sources" (
	"version_id" bigint PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"content_hash" varchar(64)
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_document_digest_sources" ADD CONSTRAINT "pdr_ai_v2_document_digest_sources_version_id_pdr_ai_v2_document_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."pdr_ai_v2_document_versions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Backfill and trigger installation share one write fence. Runtime reviews only
-- read this small marker; they never hash every candidate's canonical body.
LOCK TABLE pdr_ai_v2_document_context_chunks,pdr_ai_v2_document_version_digests IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE FUNCTION pdr_ai_v2_register_digest_source(source_company bigint,source_document bigint,source_version bigint,expected_hash text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE actual_hash text;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pdr_ai_v2_document_versions v JOIN pdr_ai_v2_document d ON d.id=v.document_id
        WHERE v.id=source_version AND d.id=source_document AND d.company_id=source_company
    ) THEN RETURN false; END IF;
    -- Both registration and chunk mutation update this row. Under repeatable
    -- read, an outdated snapshot fails serialization rather than restoring a
    -- marker for old content after an intervening writer has committed.
    INSERT INTO pdr_ai_v2_document_digest_sources(version_id,revision,content_hash)
    VALUES(source_version,1,NULL)
    ON CONFLICT(version_id) DO UPDATE
       SET revision=pdr_ai_v2_document_digest_sources.revision+1;
    SELECT encode(sha256(convert_to(string_agg(content,E'\n' ORDER BY page_number,line_start,id),'UTF8')),'hex')
      INTO actual_hash
      FROM pdr_ai_v2_document_context_chunks
      WHERE version_id=source_version AND document_id=source_document
      HAVING count(*) BETWEEN 1 AND 1024
         AND sum(octet_length(content))+count(*)-1<=140000;
    IF actual_hash=expected_hash AND EXISTS (
        SELECT 1 FROM pdr_ai_v2_document_version_digests
        WHERE company_id=source_company AND document_id=source_document AND version_id=source_version
          AND content_hash=expected_hash AND format_version='doc-digest/1'
    ) THEN
        UPDATE pdr_ai_v2_document_digest_sources SET content_hash=actual_hash WHERE version_id=source_version;
        RETURN true;
    END IF;
    RETURN false;
END $$;
--> statement-breakpoint
CREATE FUNCTION pdr_ai_v2_invalidate_digest_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected_version bigint;
BEGIN
    FOR affected_version IN
        SELECT DISTINCT version_id FROM unnest(
            CASE WHEN TG_OP='INSERT' THEN ARRAY[NEW.version_id]
                 WHEN TG_OP='DELETE' THEN ARRAY[OLD.version_id]
                 ELSE ARRAY[OLD.version_id,NEW.version_id] END
        ) AS affected(version_id) ORDER BY version_id
    LOOP
        INSERT INTO pdr_ai_v2_document_digest_sources(version_id,revision,content_hash)
        SELECT id,1,NULL FROM pdr_ai_v2_document_versions WHERE id=affected_version
        ON CONFLICT(version_id) DO UPDATE
           SET revision=pdr_ai_v2_document_digest_sources.revision+1,content_hash=NULL;
    END LOOP;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER pdr_ai_v2_invalidate_digest_source
BEFORE INSERT OR DELETE OR UPDATE OF content,page_number,line_start,id,version_id,document_id
ON pdr_ai_v2_document_context_chunks FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_invalidate_digest_source();
--> statement-breakpoint
CREATE FUNCTION pdr_ai_v2_invalidate_all_digest_sources() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE pdr_ai_v2_document_digest_sources SET revision=revision+1,content_hash=NULL;
    RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER pdr_ai_v2_invalidate_all_digest_sources AFTER TRUNCATE
ON pdr_ai_v2_document_context_chunks FOR EACH STATEMENT EXECUTE FUNCTION pdr_ai_v2_invalidate_all_digest_sources();
--> statement-breakpoint
CREATE FUNCTION pdr_ai_v2_publish_digest_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.format_version='doc-digest/1' THEN
        PERFORM pdr_ai_v2_register_digest_source(NEW.company_id,NEW.document_id,NEW.version_id,NEW.content_hash);
    END IF;
    RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER pdr_ai_v2_publish_digest_source
AFTER INSERT OR UPDATE OF company_id,document_id,version_id,content_hash,format_version,headline,items
ON pdr_ai_v2_document_version_digests FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_publish_digest_source();
--> statement-breakpoint
-- Existing digests are admitted only after a one-time exact canonical check.
INSERT INTO pdr_ai_v2_document_digest_sources(version_id,revision,content_hash)
        SELECT DISTINCT cached.version_id,1,cached.content_hash
        FROM pdr_ai_v2_document_version_digests cached
        JOIN pdr_ai_v2_document_versions v ON v.id=cached.version_id AND v.document_id=cached.document_id
        JOIN pdr_ai_v2_document d ON d.id=v.document_id AND d.company_id=cached.company_id
        CROSS JOIN LATERAL (
            SELECT encode(sha256(convert_to(string_agg(content,E'\n' ORDER BY page_number,line_start,id),'UTF8')),'hex') AS hash
            FROM pdr_ai_v2_document_context_chunks WHERE version_id=v.id AND document_id=d.id
            HAVING count(*) BETWEEN 1 AND 1024 AND sum(octet_length(content))+count(*)-1<=140000
        ) body
        WHERE cached.content_hash=body.hash AND cached.format_version='doc-digest/1';
