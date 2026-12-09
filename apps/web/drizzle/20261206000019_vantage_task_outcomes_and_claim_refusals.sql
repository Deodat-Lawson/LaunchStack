CREATE TABLE "pdr_ai_v2_vantage_v2_task_claim_refusals" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"refused_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_vantage_v2_tasks" ADD COLUMN "outcome_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pdr_ai_v2_vantage_v2_task_claim_refusals" ADD CONSTRAINT "pdr_ai_v2_vantage_v2_task_claim_refusals_task_id_pdr_ai_v2_vantage_v2_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."pdr_ai_v2_vantage_v2_tasks"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION vantage_v2_stamp_task_outcome() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.status = NEW.status THEN RETURN NEW; END IF;
    END IF;
    IF NEW.status IN ('submitted','completed','cancelled','failed','blocked','waiting_input') THEN
        NEW.outcome_at := clock_timestamp();
    ELSE
        NEW.outcome_at := NULL;
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER vantage_v2_task_outcome_time
BEFORE INSERT OR UPDATE OF status ON pdr_ai_v2_vantage_v2_tasks
FOR EACH ROW EXECUTE FUNCTION vantage_v2_stamp_task_outcome();
