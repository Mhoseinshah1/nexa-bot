CREATE FUNCTION "nexa_invalidate_support_ai_image_identity"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.support_ai_image_attempts a
    USING public.business_messages m
    WHERE a.tenant_id = NEW.tenant_id AND a.message_id = m.id
      AND m.tenant_id = NEW.tenant_id AND m.conversation_id = NEW.id;
  DELETE FROM public.support_ai_image_notes n
    USING public.business_messages m
    WHERE n.tenant_id = NEW.tenant_id AND n.message_id = m.id
      AND m.tenant_id = NEW.tenant_id AND m.conversation_id = NEW.id;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nexa_support_ai_image_identity_invalidation"
  AFTER UPDATE OF "customer_id" ON "business_conversations"
  FOR EACH ROW
  WHEN (OLD.customer_id IS DISTINCT FROM NEW.customer_id)
  EXECUTE FUNCTION "nexa_invalidate_support_ai_image_identity"();
