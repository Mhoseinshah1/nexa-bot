ALTER TABLE "support_ai_jobs" ADD COLUMN "knowledge_cited" jsonb;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "knowledge_offered" jsonb;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD COLUMN "knowledge_cited" jsonb;