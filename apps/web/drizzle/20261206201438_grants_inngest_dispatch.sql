CREATE TABLE "pdr_ai_v2_proposal_outbox" (
	"id" varchar(96) PRIMARY KEY NOT NULL,
	"run_id" varchar(64) NOT NULL,
	"request_id" varchar(64),
	"generation" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"consumed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pdr_ai_v2_proposal_submissions" (
	"company_id" bigint NOT NULL,
	"user_id" varchar(256) NOT NULL,
	"key" varchar(200) NOT NULL,
	"digest" varchar(64) NOT NULL,
	"run_id" varchar(64),
	"application_id" varchar(64),
	CONSTRAINT "pdr_ai_v2_proposal_submissions_company_id_user_id_key_pk" PRIMARY KEY("company_id","user_id","key")
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_runs" ADD COLUMN "executor" varchar(16) DEFAULT 'poller' NOT NULL;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_runs" ADD COLUMN "workflow_revision" varchar(64) DEFAULT 'grants-poller-v1' NOT NULL;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_outbox" ADD CONSTRAINT "pdr_ai_v2_proposal_outbox_run_id_pdr_ai_v2_proposal_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_proposal_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_outbox" ADD CONSTRAINT "pdr_ai_v2_proposal_outbox_request_id_pdr_ai_v2_proposal_review_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."pdr_ai_v2_proposal_review_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_submissions" ADD CONSTRAINT "pdr_ai_v2_proposal_submissions_company_id_pdr_ai_v2_company_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."pdr_ai_v2_company"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_submissions" ADD CONSTRAINT "pdr_ai_v2_proposal_submissions_run_id_pdr_ai_v2_proposal_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pdr_ai_v2_proposal_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_submissions" ADD CONSTRAINT "pdr_ai_v2_proposal_submissions_application_id_pdr_ai_v2_proposal_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."pdr_ai_v2_proposal_applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "proposal_outbox_ready_idx" ON "pdr_ai_v2_proposal_outbox" USING btree ("available_at") WHERE "pdr_ai_v2_proposal_outbox"."consumed_at" IS NULL;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_proposal_runs" ADD CONSTRAINT "proposal_runs_executor_revision" CHECK (("pdr_ai_v2_proposal_runs"."executor" = 'poller' AND "pdr_ai_v2_proposal_runs"."workflow_revision" = 'grants-poller-v1') OR ("pdr_ai_v2_proposal_runs"."executor" = 'inngest' AND "pdr_ai_v2_proposal_runs"."workflow_revision" = 'grants-inngest-v1'));
--> statement-breakpoint
CREATE FUNCTION pdr_ai_v2_grants_fixed_executor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (OLD.executor, OLD.workflow_revision) IS DISTINCT FROM (NEW.executor, NEW.workflow_revision) THEN
        RAISE EXCEPTION 'An accepted Grants run cannot change executor or workflow revision';
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER proposal_runs_fixed_executor BEFORE UPDATE OF executor, workflow_revision ON pdr_ai_v2_proposal_runs
    FOR EACH ROW EXECUTE FUNCTION pdr_ai_v2_grants_fixed_executor();
--> statement-breakpoint
-- Older poller releases select by available_at alone. Their API can also write
-- a finite timestamp after a decision. Keep native jobs invisible to those binaries.
CREATE FUNCTION pdr_ai_v2_grants_poller_isolation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pdr_ai_v2_proposal_runs WHERE id=NEW.run_id AND executor='inngest') THEN
        NEW.available_at := 'infinity';
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER proposal_dispatch_poller_isolation BEFORE INSERT OR UPDATE OF available_at ON pdr_ai_v2_proposal_dispatch
    FOR EACH ROW WHEN (NEW.available_at <> 'infinity'::timestamptz) EXECUTE FUNCTION pdr_ai_v2_grants_poller_isolation();
--> statement-breakpoint
-- Supporting the earlier API during a rolling upgrade requires capturing its
-- authorized decision in this transaction as well as decisions made by the new API.
CREATE FUNCTION pdr_ai_v2_grants_notify_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pdr_ai_v2_proposal_runs WHERE id=NEW.run_id AND executor='inngest') THEN
        INSERT INTO pdr_ai_v2_proposal_outbox (id, run_id, request_id)
        VALUES ('grants-decision-' || NEW.id, NEW.run_id, NEW.id);
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER proposal_review_notify_decision AFTER UPDATE OF decision ON pdr_ai_v2_proposal_review_requests
    FOR EACH ROW WHEN (OLD.decision IS NULL AND NEW.decision IS NOT NULL) EXECUTE FUNCTION pdr_ai_v2_grants_notify_decision();
