ALTER TABLE "pdr_ai_v2_distribution_runs" ADD COLUMN "end_reason" varchar(32);--> statement-breakpoint
-- Research debited twice for one reference before charges were once-only:
-- the later rows keep their amounts but get a reference of their own, so the
-- unique index below can be built. The ledger stays append-only otherwise.
UPDATE "pdr_ai_v2_token_transactions" t SET "reference_id" = t."reference_id" || ':dup:' || t."id"
WHERE t."type" = 'debit' AND t."service" = 'distribution_research' AND t."reference_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "pdr_ai_v2_token_transactions" e
    WHERE e."company_id" = t."company_id" AND e."service" = t."service" AND e."type" = 'debit'
      AND e."reference_id" = t."reference_id" AND e."id" < t."id"
  );--> statement-breakpoint
CREATE UNIQUE INDEX "token_tx_debit_once_unique" ON "pdr_ai_v2_token_transactions" USING btree ("company_id","service","reference_id") WHERE "pdr_ai_v2_token_transactions"."type" = 'debit' AND "pdr_ai_v2_token_transactions"."reference_id" IS NOT NULL AND "pdr_ai_v2_token_transactions"."service" = 'distribution_research';
