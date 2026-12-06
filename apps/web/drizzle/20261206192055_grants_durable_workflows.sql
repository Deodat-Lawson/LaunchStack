CREATE TABLE "pdr_ai_v2_grants_service_credential" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"token" text NOT NULL,
	CONSTRAINT "grants_service_singleton" CHECK ("pdr_ai_v2_grants_service_credential"."id")
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_proposal_checkpoints" (
	"run_id" varchar(64) NOT NULL,
	"step_key" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pdr_ai_v2_proposal_checkpoints_run_id_step_key_pk" PRIMARY KEY("run_id","step_key")
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_proposal_dispatch" (
	"run_id" varchar(64) PRIMARY KEY NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" varchar(64),
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_proposal_platform_calls" (
	"run_id" varchar(64) NOT NULL,
	"step_key" text NOT NULL,
	"call_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pdr_ai_v2_proposal_platform_calls_run_id_step_key_call_key_pk" PRIMARY KEY("run_id","step_key","call_key")
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_proposal_review_requests" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"run_id" varchar(64) NOT NULL,
	"revision" integer NOT NULL,
	"assessment" jsonb NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"decision" varchar(16),
	"feedback" text,
	"reviewer" varchar(256),
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_checkpoints" ADD CONSTRAINT "pdr_ai_v2_proposal_checkpoints_run_id_pdr_ai_v2_proposal_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_proposal_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_dispatch" ADD CONSTRAINT "pdr_ai_v2_proposal_dispatch_run_id_pdr_ai_v2_proposal_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_proposal_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_platform_calls" ADD CONSTRAINT "pdr_ai_v2_proposal_platform_calls_run_id_pdr_ai_v2_proposal_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_proposal_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_review_requests" ADD CONSTRAINT "pdr_ai_v2_proposal_review_requests_run_id_pdr_ai_v2_proposal_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_proposal_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "proposal_dispatch_ready_idx" ON "pdr_ai_v2_proposal_dispatch" USING btree ("available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "proposal_review_revision_unique" ON "pdr_ai_v2_proposal_review_requests" USING btree ("run_id","revision");
--> statement-breakpoint
INSERT INTO pdr_ai_v2_grants_service_credential (token)
VALUES (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));
