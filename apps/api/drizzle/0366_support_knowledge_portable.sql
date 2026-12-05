ALTER TABLE "support_knowledge_articles" ADD COLUMN "external_ref" text;--> statement-breakpoint
ALTER TABLE "support_knowledge_articles" ADD COLUMN "portable_metadata" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "support_knowledge_articles_external_ref_key" ON "support_knowledge_articles" USING btree ("tenant_id","external_ref") WHERE external_ref IS NOT NULL;--> statement-breakpoint
ALTER TABLE "support_knowledge_articles" ADD CONSTRAINT "support_knowledge_articles_portable_check" CHECK ((external_ref IS NULL AND portable_metadata IS NULL) OR (
        source = 'MANUAL' AND external_ref IS NOT NULL AND portable_metadata IS NOT NULL
        AND external_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'
        AND (portable_metadata->>'automation' IN ('AUTOMATIC','HUMAN_REVIEW','OPERATOR_ONLY')) IS TRUE
        AND (NOT enabled OR portable_metadata->>'automation' = 'AUTOMATIC')
      ));