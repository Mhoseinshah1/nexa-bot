ALTER TABLE "support_ai_jobs" ADD COLUMN "first_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD COLUMN "first_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD COLUMN "decided_at" timestamp with time zone;