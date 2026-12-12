ALTER TABLE "support_ai_runs" ADD COLUMN "ticket_job_id" uuid;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_ticket_job_fk" FOREIGN KEY ("tenant_id","ticket_job_id") REFERENCES "public"."support_ai_ticket_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_ticket_job_shape" CHECK (ticket_job_id IS NULL OR (
        job_id IS NULL AND conversation_id IS NULL AND operation = 'AUTO_DECISION'
        AND channel IS NOT DISTINCT FROM 'TICKET'
      )) NOT VALID;