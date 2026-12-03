-- The old checks already covered all stored values. Enforce the wider checks on writes
-- without scanning the two large tables while their constraints are being replaced.
ALTER TABLE "support_ai_configs" DROP CONSTRAINT "support_ai_configs_primary_provider_check";--> statement-breakpoint
ALTER TABLE "support_ai_jobs" DROP CONSTRAINT "support_ai_jobs_provider_check";--> statement-breakpoint
ALTER TABLE "support_ai_provider_credentials" DROP CONSTRAINT "support_ai_provider_credentials_provider_check";--> statement-breakpoint
ALTER TABLE "support_ai_runs" DROP CONSTRAINT "support_ai_runs_provider_check";--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" DROP CONSTRAINT "support_ai_ticket_jobs_provider_check";--> statement-breakpoint
ALTER TABLE "support_learning_candidates" DROP CONSTRAINT "support_learning_candidates_provider_check";--> statement-breakpoint
ALTER TABLE "support_ai_configs" ADD CONSTRAINT "support_ai_configs_primary_provider_check" CHECK (primary_provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE'));--> statement-breakpoint
ALTER TABLE "support_ai_jobs" ADD CONSTRAINT "support_ai_jobs_provider_check" CHECK (provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_provider_credentials" ADD CONSTRAINT "support_ai_provider_credentials_provider_check" CHECK (provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE'));--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_provider_check" CHECK (provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_jobs" ADD CONSTRAINT "support_ai_ticket_jobs_provider_check" CHECK (provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE'));--> statement-breakpoint
ALTER TABLE "support_learning_candidates" ADD CONSTRAINT "support_learning_candidates_provider_check" CHECK (provider IS NULL OR provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE'));