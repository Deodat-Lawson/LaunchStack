CREATE TABLE "pdr_ai_v2_distribution_run_results" (
	"run_id" varchar(256) NOT NULL,
	"relationship_id" varchar(256) NOT NULL,
	"company_id" bigint NOT NULL,
	"org_id" varchar(256) NOT NULL,
	"fit_score" integer,
	"fit_breakdown" jsonb,
	"rationale" text,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_distribution_runs" ADD COLUMN "input" jsonb;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_distribution_runs" ADD COLUMN "end_reason" varchar(32);--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_partner_relationships" ADD COLUMN "researched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_partner_relationships" ADD COLUMN "researched_for" varchar(64);--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_distribution_run_results" ADD CONSTRAINT "pdr_ai_v2_distribution_run_results_run_id_pdr_ai_v2_distribution_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_distribution_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_distribution_run_results" ADD CONSTRAINT "pdr_ai_v2_distribution_run_results_relationship_id_pdr_ai_v2_partner_relationships_id_fk" FOREIGN KEY ("relationship_id") REFERENCES "public"."pdr_ai_v2_partner_relationships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_distribution_run_results" ADD CONSTRAINT "pdr_ai_v2_distribution_run_results_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_distribution_run_results" ADD CONSTRAINT "pdr_ai_v2_distribution_run_results_org_id_pdr_ai_v2_partner_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."pdr_ai_v2_partner_orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "distribution_run_results_run_relationship_unique" ON "pdr_ai_v2_distribution_run_results" USING btree ("run_id","relationship_id");--> statement-breakpoint
CREATE INDEX "distribution_run_results_company_idx" ON "pdr_ai_v2_distribution_run_results" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "distribution_run_results_relationship_idx" ON "pdr_ai_v2_distribution_run_results" USING btree ("relationship_id");--> statement-breakpoint
CREATE INDEX "distribution_run_results_org_idx" ON "pdr_ai_v2_distribution_run_results" USING btree ("org_id");--> statement-breakpoint
-- launchstack:allow-dml — research debited twice for one reference comes from
-- before charges were once-only. The later rows keep their amounts but get a
-- reference of their own, which token_tx_debit_once_unique below needs before
-- it can be built; a backfill runs after migrations, too late for that. On a
-- clean database it changes nothing.
UPDATE "pdr_ai_v2_token_transactions" t SET "reference_id" = t."reference_id" || ':dup:' || t."id"
WHERE t."type" = 'debit' AND t."service" = 'distribution_research' AND t."reference_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "pdr_ai_v2_token_transactions" e
    WHERE e."company_id" = t."company_id" AND e."service" = t."service" AND e."type" = 'debit'
      AND e."reference_id" = t."reference_id" AND e."id" < t."id"
  );--> statement-breakpoint
CREATE UNIQUE INDEX "token_tx_debit_once_unique" ON "pdr_ai_v2_token_transactions" USING btree ("company_id","service","reference_id") WHERE "pdr_ai_v2_token_transactions"."type" = 'debit' AND "pdr_ai_v2_token_transactions"."reference_id" IS NOT NULL AND "pdr_ai_v2_token_transactions"."service" = 'distribution_research';