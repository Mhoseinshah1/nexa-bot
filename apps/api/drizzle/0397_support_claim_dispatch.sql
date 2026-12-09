ALTER TABLE "support_ai_jobs" ADD COLUMN "dispatch_claim_token" uuid;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD COLUMN "dispatch_claim_token" uuid;--> statement-breakpoint
ALTER TABLE "support_learning_jobs" ADD COLUMN "dispatch_claim_token" uuid;