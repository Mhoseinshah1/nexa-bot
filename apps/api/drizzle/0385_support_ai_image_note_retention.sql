CREATE FUNCTION "nexa_purge_obsolete_support_ai_image_note"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.support_ai_image_notes
    WHERE tenant_id = NEW.tenant_id AND message_id = NEW.id;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nexa_support_ai_image_note_retention"
  AFTER UPDATE OF "content_version", "deleted_at", "text_purged_at", "photo_file_id"
  ON "business_messages"
  FOR EACH ROW
  WHEN (
    OLD.content_version IS DISTINCT FROM NEW.content_version OR
    OLD.deleted_at IS DISTINCT FROM NEW.deleted_at OR
    OLD.text_purged_at IS DISTINCT FROM NEW.text_purged_at OR
    OLD.photo_file_id IS DISTINCT FROM NEW.photo_file_id
  )
  EXECUTE FUNCTION "nexa_purge_obsolete_support_ai_image_note"();
