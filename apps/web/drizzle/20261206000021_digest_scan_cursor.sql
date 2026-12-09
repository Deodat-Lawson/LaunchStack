CREATE TABLE "pdr_ai_v2_vantage_digest_scan_cursors" (
	"scope" text PRIMARY KEY NOT NULL,
	"last_version_id" bigint DEFAULT 0 NOT NULL
);

--> statement-breakpoint
DROP FUNCTION pdr_ai_v2_vantage_bump_context_chunk_inserts();
