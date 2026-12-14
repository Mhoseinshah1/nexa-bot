ALTER TABLE "support_ai_jobs" ADD COLUMN "budget_handoff_reason" text;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD COLUMN "budget_handoff_reason" text;--> statement-breakpoint
ALTER TABLE "support_ai_jobs" ADD CONSTRAINT "support_ai_jobs_budget_handoff_reason_check" CHECK (budget_handoff_reason IS NULL OR budget_handoff_reason IN ('LIMIT_REACHED', 'PRICE_UNVERIFIED')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD CONSTRAINT "support_ai_ticket_jobs_budget_handoff_reason_check" CHECK (budget_handoff_reason IS NULL OR budget_handoff_reason IN ('LIMIT_REACHED', 'PRICE_UNVERIFIED')) NOT VALID;
