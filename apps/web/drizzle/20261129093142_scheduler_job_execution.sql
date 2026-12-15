CREATE TABLE "pdr_ai_v2_scheduler_child_tasks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"company_id" bigint NOT NULL,
	"run_id" bigint NOT NULL,
	"child_key" varchar(80) NOT NULL,
	"position" integer NOT NULL,
	"title" varchar(300) NOT NULL,
	"instructions" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"skills" jsonb,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"claim_token" varchar(128),
	"attempts" integer DEFAULT 0 NOT NULL,
	"timeout_seconds" integer NOT NULL,
	"result" jsonb,
	"error_code" varchar(64),
	"error_message" text,
	"timed_out_at" timestamp with time zone,
	"late" boolean DEFAULT false NOT NULL,
	"usage" jsonb,
	"model_id" varchar(200),
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduler_child_tasks_status_check" CHECK ("pdr_ai_v2_scheduler_child_tasks"."status" IN ('pending', 'running', 'succeeded', 'failed', 'timed_out', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_scheduler_dispatches" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"company_id" bigint NOT NULL,
	"run_id" bigint NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"event_id" varchar(160) NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduler_dispatches_status_check" CHECK ("pdr_ai_v2_scheduler_dispatches"."status" IN ('pending', 'sent', 'abandoned'))
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_scheduler_jobs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"company_id" bigint NOT NULL,
	"subapp" varchar(64) NOT NULL,
	"workflow" varchar(64) NOT NULL,
	"job_key" varchar(160),
	"name" varchar(200) NOT NULL,
	"status" varchar(16) DEFAULT 'active' NOT NULL,
	"schedule_kind" varchar(16) NOT NULL,
	"run_at" timestamp with time zone,
	"interval_seconds" integer,
	"cron_expression" varchar(200),
	"timezone" varchar(64) DEFAULT 'UTC' NOT NULL,
	"next_run_at" timestamp with time zone,
	"missed_run_policy" varchar(16) DEFAULT 'catch_up_once' NOT NULL,
	"misfire_grace_seconds" integer DEFAULT 60 NOT NULL,
	"allow_partial_results" boolean DEFAULT false NOT NULL,
	"run_timeout_seconds" integer DEFAULT 1800 NOT NULL,
	"child_timeout_seconds" integer DEFAULT 600 NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" varchar(256),
	"last_error" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduler_jobs_status_check" CHECK ("pdr_ai_v2_scheduler_jobs"."status" IN ('active', 'paused', 'completed', 'archived')),
	CONSTRAINT "scheduler_jobs_schedule_kind_check" CHECK ("pdr_ai_v2_scheduler_jobs"."schedule_kind" IN ('once', 'interval', 'cron')),
	CONSTRAINT "scheduler_jobs_missed_run_policy_check" CHECK ("pdr_ai_v2_scheduler_jobs"."missed_run_policy" IN ('run_late', 'catch_up_once', 'skip')),
	CONSTRAINT "scheduler_jobs_schedule_shape_check" CHECK (("pdr_ai_v2_scheduler_jobs"."schedule_kind" = 'once' AND "pdr_ai_v2_scheduler_jobs"."run_at" IS NOT NULL AND "pdr_ai_v2_scheduler_jobs"."interval_seconds" IS NULL AND "pdr_ai_v2_scheduler_jobs"."cron_expression" IS NULL) OR ("pdr_ai_v2_scheduler_jobs"."schedule_kind" = 'interval' AND "pdr_ai_v2_scheduler_jobs"."interval_seconds" IS NOT NULL AND "pdr_ai_v2_scheduler_jobs"."interval_seconds" > 0 AND "pdr_ai_v2_scheduler_jobs"."run_at" IS NULL AND "pdr_ai_v2_scheduler_jobs"."cron_expression" IS NULL) OR ("pdr_ai_v2_scheduler_jobs"."schedule_kind" = 'cron' AND "pdr_ai_v2_scheduler_jobs"."cron_expression" IS NOT NULL AND "pdr_ai_v2_scheduler_jobs"."run_at" IS NULL AND "pdr_ai_v2_scheduler_jobs"."interval_seconds" IS NULL)),
	CONSTRAINT "scheduler_jobs_limits_check" CHECK ("pdr_ai_v2_scheduler_jobs"."misfire_grace_seconds" >= 0 AND "pdr_ai_v2_scheduler_jobs"."run_timeout_seconds" > 0 AND "pdr_ai_v2_scheduler_jobs"."child_timeout_seconds" > 0)
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_scheduler_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"company_id" bigint NOT NULL,
	"job_id" bigint NOT NULL,
	"scheduled_instant" timestamp with time zone NOT NULL,
	"trigger" varchar(16) DEFAULT 'schedule' NOT NULL,
	"status" varchar(24) DEFAULT 'queued' NOT NULL,
	"missed_slots" integer DEFAULT 0 NOT NULL,
	"subapp" varchar(64) NOT NULL,
	"workflow" varchar(64) NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"allow_partial_results" boolean DEFAULT false NOT NULL,
	"run_timeout_seconds" integer NOT NULL,
	"child_timeout_seconds" integer NOT NULL,
	"created_by" varchar(256),
	"trace_id" varchar(128) NOT NULL,
	"claim_token" varchar(128),
	"definition_version" varchar(64),
	"definition_hash" varchar(64),
	"model_id" varchar(200),
	"result" jsonb,
	"missing" jsonb,
	"error_code" varchar(64),
	"error_message" text,
	"usage" jsonb,
	"started_at" timestamp with time zone,
	"deadline_at" timestamp with time zone,
	"waiting_since" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scheduler_runs_status_check" CHECK ("pdr_ai_v2_scheduler_runs"."status" IN ('queued', 'running', 'waiting_for_children', 'succeeded', 'partial', 'failed', 'timed_out', 'cancelled', 'skipped')),
	CONSTRAINT "scheduler_runs_trigger_check" CHECK ("pdr_ai_v2_scheduler_runs"."trigger" IN ('schedule', 'catch_up', 'manual'))
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_scheduler_child_tasks" ADD CONSTRAINT "pdr_ai_v2_scheduler_child_tasks_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_scheduler_child_tasks" ADD CONSTRAINT "pdr_ai_v2_scheduler_child_tasks_run_id_pdr_ai_v2_scheduler_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_scheduler_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_scheduler_dispatches" ADD CONSTRAINT "pdr_ai_v2_scheduler_dispatches_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_scheduler_dispatches" ADD CONSTRAINT "pdr_ai_v2_scheduler_dispatches_run_id_pdr_ai_v2_scheduler_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_scheduler_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_scheduler_jobs" ADD CONSTRAINT "pdr_ai_v2_scheduler_jobs_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_scheduler_runs" ADD CONSTRAINT "pdr_ai_v2_scheduler_runs_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_scheduler_runs" ADD CONSTRAINT "pdr_ai_v2_scheduler_runs_job_id_pdr_ai_v2_scheduler_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."pdr_ai_v2_scheduler_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scheduler_child_tasks_run_key_unique" ON "pdr_ai_v2_scheduler_child_tasks" USING btree ("run_id","child_key");--> statement-breakpoint
CREATE INDEX "scheduler_child_tasks_company_idx" ON "pdr_ai_v2_scheduler_child_tasks" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "scheduler_child_tasks_unreported_idx" ON "pdr_ai_v2_scheduler_child_tasks" USING btree ("timed_out_at") WHERE "pdr_ai_v2_scheduler_child_tasks"."status" = 'timed_out' AND "pdr_ai_v2_scheduler_child_tasks"."finished_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "scheduler_dispatches_event_unique" ON "pdr_ai_v2_scheduler_dispatches" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scheduler_dispatches_run_generation_unique" ON "pdr_ai_v2_scheduler_dispatches" USING btree ("run_id","generation");--> statement-breakpoint
CREATE INDEX "scheduler_dispatches_due_idx" ON "pdr_ai_v2_scheduler_dispatches" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "scheduler_dispatches_company_idx" ON "pdr_ai_v2_scheduler_dispatches" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scheduler_jobs_company_subapp_key_unique" ON "pdr_ai_v2_scheduler_jobs" USING btree ("company_id","subapp","job_key");--> statement-breakpoint
CREATE INDEX "scheduler_jobs_due_idx" ON "pdr_ai_v2_scheduler_jobs" USING btree ("status","next_run_at","id");--> statement-breakpoint
CREATE INDEX "scheduler_jobs_company_subapp_idx" ON "pdr_ai_v2_scheduler_jobs" USING btree ("company_id","subapp","id");--> statement-breakpoint
CREATE UNIQUE INDEX "scheduler_runs_job_slot_unique" ON "pdr_ai_v2_scheduler_runs" USING btree ("job_id","scheduled_instant");--> statement-breakpoint
CREATE INDEX "scheduler_runs_company_id_idx" ON "pdr_ai_v2_scheduler_runs" USING btree ("company_id","id");--> statement-breakpoint
CREATE INDEX "scheduler_runs_status_created_idx" ON "pdr_ai_v2_scheduler_runs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "scheduler_runs_status_deadline_idx" ON "pdr_ai_v2_scheduler_runs" USING btree ("status","deadline_at");