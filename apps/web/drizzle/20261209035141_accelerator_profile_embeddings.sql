CREATE TABLE "pdr_ai_v2_accelerator_profile_embeddings" (
	"company_id" bigint NOT NULL,
	"profile_hash" varchar(64) NOT NULL,
	"model" varchar(256) NOT NULL,
	"embedding" vector(1536) NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "pdr_ai_v2_accelerator_profile_embeddings_company_id_profile_hash_model_pk" PRIMARY KEY("company_id","profile_hash","model")
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_profile_embeddings" ADD CONSTRAINT "pdr_ai_v2_accelerator_profile_embeddings_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;