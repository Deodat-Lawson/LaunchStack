-- The marker verifies canonical body bytes. The cache reader separately enforces the active digest contract.
CREATE OR REPLACE FUNCTION pdr_ai_v2_register_digest_source(source_company bigint,source_document bigint,source_version bigint,expected_hash text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE actual_hash text;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pdr_ai_v2_document_versions v JOIN pdr_ai_v2_document d ON d.id=v.document_id
        WHERE v.id=source_version AND d.id=source_document AND d.company_id=source_company
    ) THEN RETURN false; END IF;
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
          AND content_hash=expected_hash AND format_version ~ '^doc-digest/[1-9][0-9]*$'
    ) THEN
        UPDATE pdr_ai_v2_document_digest_sources SET content_hash=actual_hash WHERE version_id=source_version;
        RETURN true;
    END IF;
    RETURN false;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION pdr_ai_v2_publish_digest_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.format_version ~ '^doc-digest/[1-9][0-9]*$' THEN
        PERFORM pdr_ai_v2_register_digest_source(NEW.company_id,NEW.document_id,NEW.version_id,NEW.content_hash);
    END IF;
    RETURN NEW;
END $$;
