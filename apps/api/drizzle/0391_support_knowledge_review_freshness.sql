ALTER TABLE "support_knowledge_articles" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "support_knowledge_articles" ADD COLUMN "reviewed_by_admin_id" uuid;--> statement-breakpoint
ALTER TABLE "support_knowledge_articles" ADD COLUMN "reviewed_revision" integer;--> statement-breakpoint
ALTER TABLE "support_knowledge_articles" ADD COLUMN "review_interval_days" integer;--> statement-breakpoint
ALTER TABLE "support_knowledge_articles" ADD COLUMN "review_due_at" timestamp with time zone GENERATED ALWAYS AS (((reviewed_at AT TIME ZONE 'UTC') + (review_interval_days * interval '1 day')) AT TIME ZONE 'UTC') STORED;--> statement-breakpoint
ALTER TABLE "support_knowledge_articles" ADD CONSTRAINT "support_knowledge_articles_review_check" CHECK (
      num_nonnulls(reviewed_at, reviewed_by_admin_id, reviewed_revision, review_interval_days) = 0
      OR (num_nonnulls(reviewed_at, reviewed_by_admin_id, reviewed_revision, review_interval_days) = 4
        AND reviewed_revision BETWEEN 1 AND revision AND review_interval_days BETWEEN 1 AND 365)
    );