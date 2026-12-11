-- The unique index already backs accelerator_tracker_tasks_opportunity_company_fk.
-- DROP INDEX would fail while that foreign key depends on it, so promote the index in place.
ALTER TABLE "pdr_ai_v2_accelerator_tracker_opportunities" ADD CONSTRAINT "accelerator_tracker_id_company_unique" UNIQUE USING INDEX "accelerator_tracker_id_company_unique";