CREATE TABLE "support_ai_ticket_image_notes" (
	"tenant_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"revision" text NOT NULL,
	"control_epoch" integer NOT NULL,
	"attachment_reference_sha256" text NOT NULL,
	"note" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_ai_ticket_image_notes_tenant_id_message_id_pk" PRIMARY KEY("tenant_id","message_id"),
	CONSTRAINT "support_ai_ticket_image_notes_revision_check" CHECK (revision ~ '^[1-9][0-9]{0,18}$'),
	CONSTRAINT "support_ai_ticket_image_notes_epoch_check" CHECK (control_epoch >= 0),
	CONSTRAINT "support_ai_ticket_image_notes_digest_check" CHECK (attachment_reference_sha256 ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "support_ai_ticket_image_notes_text_check" CHECK (char_length(note) BETWEEN 1 AND 300)
);
--> statement-breakpoint
ALTER TABLE "support_ai_ticket_image_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_ai_ticket_image_notes" ADD CONSTRAINT "support_ai_ticket_image_notes_message_fk" FOREIGN KEY ("tenant_id","message_id") REFERENCES "public"."ticket_messages"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_ai_ticket_image_notes_expiry_idx" ON "support_ai_ticket_image_notes" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_ai_ticket_image_notes" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));