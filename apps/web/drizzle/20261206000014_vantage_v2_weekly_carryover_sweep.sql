ALTER TABLE "pdr_ai_v2_vantage_v2_tasks" ADD COLUMN "origin_review_id" uuid;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_vantage_v2_tasks" ADD COLUMN "next_dispatch_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_vantage_v2_tasks" ADD COLUMN "automatic_dispatches" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_vantage_v2_tasks" ADD CONSTRAINT "pdr_ai_v2_vantage_v2_tasks_origin_review_id_pdr_ai_v2_vantage_weekly_review_runs_id_fk" FOREIGN KEY ("origin_review_id") REFERENCES "public"."pdr_ai_v2_vantage_weekly_review_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vantage_v2_task_dispatch" ON "pdr_ai_v2_vantage_v2_tasks" USING btree ("status","next_dispatch_at");