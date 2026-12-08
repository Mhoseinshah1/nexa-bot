-- Validate these compatible checks after commit so old writers are not blocked by a scan.
ALTER TABLE "support_ai_runs" ADD COLUMN "cached_input_tokens" integer;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "cache_write_tokens" integer;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "cache_write_five_minute_tokens" integer;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "cache_write_one_hour_tokens" integer;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "reasoning_output_tokens" integer;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "cache_accounting" text;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "image_count" integer;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "audio_ms" integer;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "usage_source" text;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "channel" text;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "route" text;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_cache_accounting_check" CHECK (cache_accounting IS NULL OR cache_accounting IN ('INPUT_SUBSET', 'SEPARATE_INPUT')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_usage_source_check" CHECK (usage_source IS NULL OR usage_source IN ('REPORTED', 'ESTIMATED', 'UNKNOWN')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_channel_check" CHECK (channel IS NULL OR channel IN ('CHAT', 'TICKET', 'CONSOLE', 'LEARNING', 'PROBE')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_route_check" CHECK (route IS NULL OR route IN ('PRIMARY', 'FALLBACK', 'PROBE')) NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_usage_detail_nonnegative_check" CHECK (
      (cached_input_tokens IS NULL OR cached_input_tokens >= 0)
      AND (cache_write_tokens IS NULL OR cache_write_tokens >= 0)
      AND (cache_write_five_minute_tokens IS NULL OR cache_write_five_minute_tokens >= 0)
      AND (cache_write_one_hour_tokens IS NULL OR cache_write_one_hour_tokens >= 0)
      AND (reasoning_output_tokens IS NULL OR reasoning_output_tokens >= 0)
      AND (image_count IS NULL OR image_count >= 0)
      AND (audio_ms IS NULL OR audio_ms >= 0)
    ) NOT VALID;