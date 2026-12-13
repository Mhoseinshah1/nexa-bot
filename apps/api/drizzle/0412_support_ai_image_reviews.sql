CREATE TABLE "support_ai_image_reviews" (
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"message_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"bot_instance_id" uuid NOT NULL,
	"revision" text NOT NULL,
	"control_epoch" integer NOT NULL,
	"attachment_reference_sha256" text NOT NULL,
	"sha256" text NOT NULL,
	"byte_size" integer NOT NULL,
	"config_version" integer NOT NULL,
	"consent_revision" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"admin_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"previewed_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"spent_at" timestamp with time zone,
	"attempt_id" uuid,
	"price_id" uuid,
	"job_id" uuid,
	"spend_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "support_ai_image_reviews_tenant_id_channel_message_id_pk" PRIMARY KEY("tenant_id","channel","message_id"),
	CONSTRAINT "support_ai_image_reviews_channel_check" CHECK (channel IN ('BUSINESS', 'TICKET')),
	CONSTRAINT "support_ai_image_reviews_provider_check" CHECK (provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE')),
	CONSTRAINT "support_ai_image_reviews_bounds_check" CHECK (revision ~ '^[1-9][0-9]{0,18}$' AND control_epoch >= 0 AND config_version > 0
        AND attachment_reference_sha256 ~ '^[a-f0-9]{64}$' AND sha256 ~ '^[a-f0-9]{64}$'
        AND byte_size BETWEEN 1 AND 5242880 AND spend_count BETWEEN 0 AND 2
        AND char_length(consent_revision) BETWEEN 1 AND 80 AND char_length(model) BETWEEN 1 AND 128),
	CONSTRAINT "support_ai_image_reviews_lifecycle_check" CHECK (expires_at > previewed_at
        AND (approved_at IS NULL OR (approved_at >= previewed_at AND approved_at < expires_at))
        AND (num_nonnulls(spent_at, attempt_id, price_id, job_id) = 0
          OR (num_nonnulls(spent_at, attempt_id, price_id, job_id) = 4
             AND approved_at IS NOT NULL AND spent_at >= approved_at AND spent_at < expires_at
             AND spend_count > 0)))
);
--> statement-breakpoint
ALTER TABLE "support_ai_image_reviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "support_ai_image_reviews_challenge_idx" ON "support_ai_image_reviews" USING btree ("tenant_id","review_id");--> statement-breakpoint
CREATE INDEX "support_ai_image_reviews_expiry_idx" ON "support_ai_image_reviews" USING btree ("tenant_id","expires_at");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_ai_image_reviews" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));