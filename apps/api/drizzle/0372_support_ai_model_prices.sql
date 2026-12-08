-- Validate these compatible checks after commit so old writers are not blocked by a scan.
CREATE TABLE "support_ai_model_prices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"input_micros_per_million" bigint NOT NULL,
	"output_micros_per_million" bigint NOT NULL,
	"cached_input_micros_per_million" bigint,
	"cache_write_micros_per_million" bigint,
	"cache_write_5m_micros_per_million" bigint,
	"cache_write_1h_micros_per_million" bigint,
	"image_input_tokens" integer,
	"audio_micros_per_minute" bigint,
	"long_prompt_threshold" integer,
	"long_input_micros_per_million" bigint,
	"long_output_micros_per_million" bigint,
	"long_cached_input_micros_per_million" bigint,
	"long_cache_write_micros_per_million" bigint,
	"long_cache_write_5m_micros_per_million" bigint,
	"long_cache_write_1h_micros_per_million" bigint,
	CONSTRAINT "support_ai_model_prices_provider_check" CHECK (provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE')),
	CONSTRAINT "support_ai_model_prices_model_check" CHECK (length(model) BETWEEN 1 AND 128),
	CONSTRAINT "support_ai_model_prices_long_input_check" CHECK (
      (long_prompt_threshold IS NULL AND num_nonnulls(long_input_micros_per_million,
        long_output_micros_per_million, long_cached_input_micros_per_million,
        long_cache_write_micros_per_million, long_cache_write_5m_micros_per_million,
        long_cache_write_1h_micros_per_million) = 0)
      OR (long_prompt_threshold IS NOT NULL AND long_prompt_threshold > 0
        AND long_input_micros_per_million IS NOT NULL AND long_output_micros_per_million IS NOT NULL)
    ),
	CONSTRAINT "support_ai_model_prices_nonnegative_check" CHECK (
      LEAST(input_micros_per_million, output_micros_per_million, cached_input_micros_per_million,
        cache_write_micros_per_million, cache_write_5m_micros_per_million,
        cache_write_1h_micros_per_million, image_input_tokens, audio_micros_per_minute,
        long_input_micros_per_million, long_output_micros_per_million,
        long_cached_input_micros_per_million, long_cache_write_micros_per_million,
        long_cache_write_5m_micros_per_million, long_cache_write_1h_micros_per_million) >= 0
    )
);
--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "est_cost_micros" bigint;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD COLUMN "price_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "support_ai_model_prices_effective_idx" ON "support_ai_model_prices" USING btree ("provider","model","effective_from" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_price_id_support_ai_model_prices_id_fk" FOREIGN KEY ("price_id") REFERENCES "public"."support_ai_model_prices"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "support_ai_runs" ADD CONSTRAINT "support_ai_runs_cost_shape_check" CHECK (est_cost_micros IS NULL OR (price_id IS NOT NULL AND est_cost_micros >= 0)) NOT VALID;
--> statement-breakpoint
-- Application roles may estimate from the registry. Only the installation database owner may edit it.
REVOKE INSERT, UPDATE, DELETE ON "support_ai_model_prices" FROM nexa_app, nexa_system;
