ALTER TABLE "support_ai_jobs" ADD COLUMN "incident_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD COLUMN "incident_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "incidents" ADD COLUMN "support_audience" jsonb;