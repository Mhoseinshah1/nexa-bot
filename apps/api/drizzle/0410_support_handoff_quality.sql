ALTER TABLE "business_conversation_escalations" ADD COLUMN "quality_label" text;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD COLUMN "quality_label" text;--> statement-breakpoint
ALTER TABLE "business_conversation_escalations" ADD CONSTRAINT "business_conversation_escalations_quality_label_check" CHECK (quality_label IS NULL OR quality_label IN ('CORRECT_HANDOFF', 'UNNECESSARY_HANDOFF')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD CONSTRAINT "support_ai_ticket_jobs_quality_label_check" CHECK (quality_label IS NULL OR (state = 'DONE' AND handoff_reason IS NOT NULL AND quality_label IN ('CORRECT_HANDOFF', 'UNNECESSARY_HANDOFF'))) NOT VALID;
