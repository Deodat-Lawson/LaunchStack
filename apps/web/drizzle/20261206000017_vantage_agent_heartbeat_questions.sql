ALTER TABLE pdr_ai_v2_vantage_v2_tasks ADD COLUMN question_ciphertext text;
--> statement-breakpoint
ALTER TABLE pdr_ai_v2_vantage_v2_tasks ADD COLUMN answer_ciphertext text;
--> statement-breakpoint
ALTER TABLE pdr_ai_v2_vantage_v2_tasks ADD COLUMN question_assignee_id text;
--> statement-breakpoint
ALTER TABLE pdr_ai_v2_vantage_v2_tasks ADD COLUMN question_count integer NOT NULL DEFAULT 0 CONSTRAINT vantage_v2_task_question_cap CHECK(question_count BETWEEN 0 AND 1);
--> statement-breakpoint
ALTER TABLE pdr_ai_v2_vantage_v2_tasks DROP CONSTRAINT vantage_v2_task_status;
--> statement-breakpoint
ALTER TABLE pdr_ai_v2_vantage_v2_tasks ADD CONSTRAINT vantage_v2_task_status CHECK(status IN ('proposed','queued','running','submitted','completed','cancelled','failed','blocked') OR (status='todo' AND assignee_type='owner') OR (status='waiting_input' AND assignee_type='persona'));
--> statement-breakpoint
CREATE TABLE pdr_ai_v2_vantage_v2_heartbeats (company_id bigint NOT NULL, owner_id text NOT NULL, persona_id text NOT NULL, last_heartbeat timestamptz NOT NULL DEFAULT now(), CONSTRAINT pdr_ai_v2_vantage_v2_heartbeats_company_id_owner_id_persona_id_pk PRIMARY KEY(company_id,owner_id,persona_id));
