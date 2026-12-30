CREATE TABLE "dp_inventory_digest_keys" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"digest_ciphertext" text NOT NULL,
	"digest_key_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dp_inventory_digest_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "secret_reentry_items" DROP CONSTRAINT "secret_reentry_items_purpose_check";--> statement-breakpoint
ALTER TABLE "dp_inventory_items" ADD COLUMN "code_digest" text;--> statement-breakpoint
ALTER TABLE "dp_inventory_digest_keys" ADD CONSTRAINT "dp_inventory_digest_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "secret_reentry_items" ADD CONSTRAINT "secret_reentry_items_purpose_check" CHECK (purpose IN ('bot_instance.token', 'panel.username', 'panel.password', 'panel.api_token', 'payment_gateway.api_key', 'payment_gateway.webhook_secret', 'payment_gateway.tonpays_v2_previous_webhook_secret', 'payment_gateway.verify_key', 'payment_gateway.refund_card', 'admin.totp_secret', 'support_ai_provider.api_key', 'legacy_migration.package_key', 'backup.archive_password', 'gift_card.batch_export', 'hosting.totp_secret', 'hosting.archive_password', 'hosting.reseller_bot_token', 'hosting.reseller_activation_link', 'reseller_web.totp_secret', 'digital_inventory.code', 'digital_inventory.digest_key', 'digital_order.input', 'digital_order.delivery', 'digital_gateway.api_key', 'digital_gateway.webhook_secret', 'digital_gateway.previous_webhook_secret', 'digital_gateway.verify_key')) NOT VALID;--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_update" ON "dp_inventory_digest_keys" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_custody_delete" ON "dp_inventory_digest_keys" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_inventory_digest_keys" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));