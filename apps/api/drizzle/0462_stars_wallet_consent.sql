CREATE TABLE "digital_stars_wallet_consents" (
	"tenant_id" uuid NOT NULL,
	"provider_refund_id" uuid NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "digital_stars_wallet_consents_tenant_id_provider_refund_id_pk" PRIMARY KEY("tenant_id","provider_refund_id")
);
--> statement-breakpoint
ALTER TABLE "digital_stars_wallet_consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "digital_stars_wallet_consents" ADD CONSTRAINT "digital_stars_wallet_consents_refund_fk" FOREIGN KEY ("tenant_id","provider_refund_id") REFERENCES "public"."refunds"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "digital_stars_wallet_consents" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
--> statement-breakpoint
-- Preserve the authenticated consent as recorded. Verified tenant replacement can restore it.
CREATE TRIGGER nexa_digital_stars_wallet_consent_append_only
BEFORE UPDATE OR DELETE ON "digital_stars_wallet_consents"
FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
