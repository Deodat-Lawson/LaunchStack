ALTER TABLE "pdr_ai_v2_vantage_weekly_review_active" ADD COLUMN "version" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_vantage_weekly_review_provider_attempts" ADD COLUMN "estimate_metered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_vantage_weekly_review_runs" ADD COLUMN "expected_active_version" bigint;