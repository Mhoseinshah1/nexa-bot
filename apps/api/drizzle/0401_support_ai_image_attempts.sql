CREATE TABLE "support_ai_image_attempts" (
	"tenant_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"control_epoch" integer NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "support_ai_image_attempts_tenant_id_message_id_pk" PRIMARY KEY("tenant_id","message_id"),
	CONSTRAINT "support_ai_image_attempts_epoch_check" CHECK (control_epoch >= 0),
	CONSTRAINT "support_ai_image_attempts_count_check" CHECK (attempts BETWEEN 0 AND 2)
);
--> statement-breakpoint
ALTER TABLE "support_ai_image_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_ai_image_attempts" ADD CONSTRAINT "support_ai_image_attempts_tenant_id_message_id_business_messages_tenant_id_id_fk" FOREIGN KEY ("tenant_id","message_id") REFERENCES "public"."business_messages"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "support_ai_image_attempts" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE FUNCTION "nexa_purge_support_ai_image_attempt"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.support_ai_image_attempts
    WHERE tenant_id = NEW.tenant_id AND message_id = NEW.id;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nexa_support_ai_image_attempt_retention"
  AFTER UPDATE OF "deleted_at", "text_purged_at", "photo_file_id"
  ON "business_messages"
  FOR EACH ROW
  WHEN (
    NEW.kind = 'PHOTO'
    AND (NEW.deleted_at IS NOT NULL OR NEW.text_purged_at IS NOT NULL OR NEW.photo_file_id IS NULL)
  )
  EXECUTE FUNCTION "nexa_purge_support_ai_image_attempt"();
