CREATE TABLE "pdr_ai_v2_accelerator_application_responses" (
	"id" varchar(160) PRIMARY KEY NOT NULL,
	"program_id" varchar(64) NOT NULL,
	"company_id" varchar(160),
	"response" jsonb NOT NULL,
	"content_hash" varchar(64) NOT NULL,
	"collected_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_accelerator_company_matches" (
	"company_id" bigint NOT NULL,
	"program_id" varchar(64) NOT NULL,
	"assessment" jsonb NOT NULL,
	"profile_hash" text NOT NULL,
	"program_hash" varchar(64) NOT NULL,
	"rubric_version" varchar(32),
	"checked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_accelerator_portfolio_companies" (
	"id" varchar(160) PRIMARY KEY NOT NULL,
	"program_id" varchar(64) NOT NULL,
	"company" jsonb NOT NULL,
	"batch_starts_on" date NOT NULL,
	"content_hash" varchar(64) NOT NULL,
	"embedding" vector(1536),
	"embedding_hash" varchar(64),
	"collected_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_accelerator_program_intelligence" (
	"program_id" varchar(64) PRIMARY KEY NOT NULL,
	"dossier" jsonb NOT NULL,
	"content_hash" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_accelerator_tracker_opportunities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" bigint NOT NULL,
	"program_id" varchar(64) NOT NULL,
	"cycle_id" varchar(64),
	"priority" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'shortlisted' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"submitted_on" date,
	"next_action" text,
	"planned_deadline" timestamp with time zone,
	"planned_deadline_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_accelerator_tracker_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" bigint NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"title" text NOT NULL,
	"due_on" date,
	"priority" text DEFAULT 'medium' NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_applications" ADD COLUMN "kind" varchar(16) DEFAULT 'grant' NOT NULL;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_applications" ADD COLUMN "program_id" text;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_applications" ADD COLUMN "cycle_id" text;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_applications" ADD COLUMN "form_hash" text;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_runs" ADD COLUMN "result" jsonb;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_sections" ADD COLUMN "form_field" jsonb;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_sections" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_application_responses" ADD CONSTRAINT "pdr_ai_v2_accelerator_application_responses_program_id_pdr_ai_v2_accelerator_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."pdr_ai_v2_accelerator_programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_application_responses" ADD CONSTRAINT "pdr_ai_v2_accelerator_application_responses_company_id_pdr_ai_v2_accelerator_portfolio_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_accelerator_portfolio_companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_company_matches" ADD CONSTRAINT "pdr_ai_v2_accelerator_company_matches_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_company_matches" ADD CONSTRAINT "pdr_ai_v2_accelerator_company_matches_program_id_pdr_ai_v2_accelerator_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."pdr_ai_v2_accelerator_programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_portfolio_companies" ADD CONSTRAINT "pdr_ai_v2_accelerator_portfolio_companies_program_id_pdr_ai_v2_accelerator_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."pdr_ai_v2_accelerator_programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_program_intelligence" ADD CONSTRAINT "pdr_ai_v2_accelerator_program_intelligence_program_id_pdr_ai_v2_accelerator_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."pdr_ai_v2_accelerator_programs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_tracker_opportunities" ADD CONSTRAINT "pdr_ai_v2_accelerator_tracker_opportunities_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_tracker_opportunities" ADD CONSTRAINT "pdr_ai_v2_accelerator_tracker_opportunities_program_id_pdr_ai_v2_accelerator_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."pdr_ai_v2_accelerator_programs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accelerator_tracker_id_company_unique" ON "pdr_ai_v2_accelerator_tracker_opportunities" USING btree ("id","company_id");--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_accelerator_tracker_tasks" ADD CONSTRAINT "accelerator_tracker_tasks_opportunity_company_fk" FOREIGN KEY ("opportunity_id","company_id") REFERENCES "public"."pdr_ai_v2_accelerator_tracker_opportunities"("id","company_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accelerator_applications_company_idx" ON "pdr_ai_v2_accelerator_application_responses" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accelerator_matches_company_program_unique" ON "pdr_ai_v2_accelerator_company_matches" USING btree ("company_id","program_id");--> statement-breakpoint
CREATE INDEX "accelerator_portfolio_program_idx" ON "pdr_ai_v2_accelerator_portfolio_companies" USING btree ("program_id","batch_starts_on");--> statement-breakpoint
CREATE UNIQUE INDEX "accelerator_tracker_company_program_cycle_unique" ON "pdr_ai_v2_accelerator_tracker_opportunities" USING btree ("company_id","program_id","cycle_id") WHERE "pdr_ai_v2_accelerator_tracker_opportunities"."cycle_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "accelerator_tracker_company_program_only_unique" ON "pdr_ai_v2_accelerator_tracker_opportunities" USING btree ("company_id","program_id") WHERE "pdr_ai_v2_accelerator_tracker_opportunities"."cycle_id" IS NULL;--> statement-breakpoint
CREATE INDEX "accelerator_tracker_tasks_company_opportunity_idx" ON "pdr_ai_v2_accelerator_tracker_tasks" USING btree ("company_id","opportunity_id");--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_applications" ADD CONSTRAINT "pdr_ai_v2_proposal_applications_program_id_pdr_ai_v2_accelerator_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."pdr_ai_v2_accelerator_programs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "proposal_applications_accelerator_company_cycle_unique" ON "pdr_ai_v2_proposal_applications" USING btree ("company_id","program_id","cycle_id") WHERE "pdr_ai_v2_proposal_applications"."kind" = 'accelerator';--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_applications" ADD CONSTRAINT "proposal_applications_kind_check" CHECK ("pdr_ai_v2_proposal_applications"."kind" in ('grant', 'accelerator'));--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_applications" ADD CONSTRAINT "proposal_applications_program_check" CHECK ((
            ("pdr_ai_v2_proposal_applications"."kind" = 'grant' and "pdr_ai_v2_proposal_applications"."program_id" is null and "pdr_ai_v2_proposal_applications"."cycle_id" is null and "pdr_ai_v2_proposal_applications"."form_hash" is null)
            or ("pdr_ai_v2_proposal_applications"."kind" = 'accelerator' and "pdr_ai_v2_proposal_applications"."program_id" is not null and "pdr_ai_v2_proposal_applications"."cycle_id" is not null and "pdr_ai_v2_proposal_applications"."form_hash" is not null)
        ));--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_sections" ADD CONSTRAINT "proposal_sections_revision_check" CHECK ("pdr_ai_v2_proposal_sections"."revision" >= 0);