CREATE FUNCTION "nexa_advance_support_knowledge_generation"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  previous_tenant uuid;
  next_tenant uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN previous_tenant := OLD.tenant_id; END IF;
  IF TG_OP <> 'DELETE' THEN next_tenant := NEW.tenant_id; END IF;

  INSERT INTO public.support_knowledge_generations AS current_generation (tenant_id, generation)
  SELECT DISTINCT changed.tenant_id, 1
    FROM unnest(ARRAY[previous_tenant, next_tenant]) AS changed(tenant_id)
   WHERE changed.tenant_id IS NOT NULL
   ORDER BY changed.tenant_id
  ON CONFLICT (tenant_id)
  DO UPDATE SET generation = current_generation.generation + 1;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "nexa_support_knowledge_article_generation"
  AFTER INSERT OR UPDATE OR DELETE ON "support_knowledge_articles"
  FOR EACH ROW EXECUTE FUNCTION "nexa_advance_support_knowledge_generation"();--> statement-breakpoint
CREATE TRIGGER "nexa_support_knowledge_faq_generation"
  AFTER INSERT OR UPDATE OR DELETE ON "support_faqs"
  FOR EACH ROW EXECUTE FUNCTION "nexa_advance_support_knowledge_generation"();
