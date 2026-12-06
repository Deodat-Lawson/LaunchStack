CREATE TABLE "pdr_ai_v2_vantage_digest_work" (
	"version_id" bigint NOT NULL,
	"content_hash" text NOT NULL,
	"lease_token" uuid,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"attempts" integer NOT NULL,
	CONSTRAINT "pdr_ai_v2_vantage_digest_work_version_id_content_hash_pk" PRIMARY KEY("version_id","content_hash")
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_vantage_digest_work" ADD CONSTRAINT "pdr_ai_v2_vantage_digest_work_version_id_pdr_ai_v2_document_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."pdr_ai_v2_document_versions"("id") ON DELETE cascade ON UPDATE no action;