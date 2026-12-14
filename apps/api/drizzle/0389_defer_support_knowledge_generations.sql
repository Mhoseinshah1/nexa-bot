-- Existing bulk writers may lock several source rows. Acquire the generation row only
-- when source edits are complete, while keeping the increment in the same transaction.
DROP TRIGGER "nexa_support_knowledge_article_generation" ON "support_knowledge_articles";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "nexa_support_knowledge_article_generation"
  AFTER INSERT OR UPDATE OR DELETE ON "support_knowledge_articles"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexa_advance_support_knowledge_generation"();--> statement-breakpoint
DROP TRIGGER "nexa_support_knowledge_faq_generation" ON "support_faqs";--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "nexa_support_knowledge_faq_generation"
  AFTER INSERT OR UPDATE OR DELETE ON "support_faqs"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "nexa_advance_support_knowledge_generation"();
