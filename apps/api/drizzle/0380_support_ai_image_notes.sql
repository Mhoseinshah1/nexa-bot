CREATE TABLE "support_ai_image_notes" (
	"tenant_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"content_version" integer NOT NULL,
	"note" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_ai_image_notes_tenant_id_message_id_pk" PRIMARY KEY("tenant_id","message_id"),
	CONSTRAINT "support_ai_image_notes_version_check" CHECK (content_version >= 1),
	CONSTRAINT "support_ai_image_notes_text_check" CHECK (char_length(note) BETWEEN 1 AND 300),
	CONSTRAINT "support_ai_image_notes_provider_check" CHECK (provider IN ('OPENAI', 'ANTHROPIC', 'ZAI', 'GOOGLE')),
	CONSTRAINT "support_ai_image_notes_model_check" CHECK (char_length(model) BETWEEN 1 AND 64)
);
--> statement-breakpoint
ALTER TABLE "support_ai_image_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_ai_image_notes" ADD CONSTRAINT "support_ai_image_notes_tenant_id_message_id_business_messages_tenant_id_id_fk" FOREIGN KEY ("tenant_id","message_id") REFERENCES "public"."business_messages"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_ai_image_notes" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));