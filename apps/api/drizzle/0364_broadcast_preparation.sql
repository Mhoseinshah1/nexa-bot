CREATE TABLE "broadcast_preparation_chunks" (
	"tenant_id" uuid NOT NULL,
	"broadcast_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"destinations" jsonb NOT NULL,
	CONSTRAINT "broadcast_preparation_chunks_pk" PRIMARY KEY("tenant_id","broadcast_id","ordinal")
);
--> statement-breakpoint
ALTER TABLE "broadcasts" DROP CONSTRAINT "broadcasts_state_check";--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "preparation_error" text;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "preparation_cleanup" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "broadcast_preparation_chunks" ADD CONSTRAINT "broadcast_preparation_chunks_broadcast_fk" FOREIGN KEY ("tenant_id","broadcast_id") REFERENCES "public"."broadcasts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "broadcasts_preparation_idx" ON "broadcasts" USING btree ("tenant_id","updated_at","id") WHERE state = 'PREPARING' OR preparation_cleanup;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_preparation_error_check" CHECK (preparation_error IS NULL OR preparation_error IN ('snapshot_mismatch', 'recipient_unavailable'));--> statement-breakpoint
ALTER TABLE "broadcasts" ADD CONSTRAINT "broadcasts_state_check" CHECK (state IN ('DRAFT', 'PREPARING', 'PREPARATION_FAILED', 'SCHEDULED', 'SENDING', 'PAUSED', 'COMPLETED', 'CANCELLED'));