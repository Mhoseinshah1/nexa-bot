ALTER TABLE "lucky_wheel_awards" ADD COLUMN "resolution" text;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD COLUMN "resolution_note" text;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD COLUMN "resolved_by_admin_id" uuid;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_resolver_fk" FOREIGN KEY ("tenant_id","resolved_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lucky_wheel_awards_attention_idx" ON "lucky_wheel_awards" USING btree ("tenant_id","id") WHERE status = 'NEEDS_ATTENTION' AND resolution IS NULL;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_resolution_check" CHECK (resolution IS NULL OR resolution IN ('DELIVERED_BY_HAND', 'CLOSED'));--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_resolved_check" CHECK ((resolution IS NULL) = (resolved_at IS NULL)
        AND (resolution IS NULL) = (resolved_by_admin_id IS NULL)
        AND (resolution IS NULL) = (resolution_note IS NULL));