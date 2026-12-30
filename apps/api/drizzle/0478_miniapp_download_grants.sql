CREATE TABLE "miniapp_download_grants" (
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"service_id" uuid NOT NULL,
	"ticket_hash" text NOT NULL,
	"proof" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "miniapp_download_grants_tenant_id_session_id_pk" PRIMARY KEY("tenant_id","session_id"),
	CONSTRAINT "miniapp_download_grants_hash_check" CHECK (ticket_hash ~ '^[0-9a-f]{64}$' AND proof ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "miniapp_download_grants" ADD CONSTRAINT "miniapp_download_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "miniapp_download_grants" ADD CONSTRAINT "miniapp_download_grants_session_id_miniapp_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."miniapp_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "miniapp_download_grants_ticket_key" ON "miniapp_download_grants" USING btree ("ticket_hash");--> statement-breakpoint
CREATE INDEX "miniapp_download_grants_expiry_idx" ON "miniapp_download_grants" USING btree ("tenant_id","expires_at");