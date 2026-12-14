ALTER TABLE "support_ai_runs" ADD COLUMN "unbilled_model_lookup" boolean;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_unbilled_lookup_check" CHECK (unbilled_model_lookup IS NOT TRUE OR (
        operation = 'CONNECTION_TEST'
        AND channel IS NOT DISTINCT FROM 'PROBE'
        AND usage_source IS NULL
        AND input_tokens IS NULL AND output_tokens IS NULL
        AND cached_input_tokens IS NULL AND cache_write_tokens IS NULL
        AND cache_write_five_minute_tokens IS NULL AND cache_write_one_hour_tokens IS NULL
        AND reasoning_output_tokens IS NULL AND cache_accounting IS NULL
        AND COALESCE(image_count, 0) = 0 AND audio_ms IS NULL
        AND price_id IS NULL AND est_cost_micros IS NULL
      )) NOT VALID;