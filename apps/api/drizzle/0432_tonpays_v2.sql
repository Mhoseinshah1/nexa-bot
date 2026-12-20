CREATE TABLE "tonpays_v2_callback_inbox" (
	"tenant_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"provider" text DEFAULT 'TONPAYS_V2' NOT NULL,
	"provider_account_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"invoice_id" text NOT NULL,
	"order_id" text NOT NULL,
	"payer" text NOT NULL,
	"currency" text NOT NULL,
	"request_amount" bigint NOT NULL,
	"final_amount" bigint NOT NULL,
	"paid_amount" bigint NOT NULL,
	"payer_fee_amount" bigint NOT NULL,
	"merchant_fee_amount" bigint NOT NULL,
	"provider_created_at" timestamp with time zone NOT NULL,
	"provider_updated_at" timestamp with time zone NOT NULL,
	"evidence_digest" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"scheduled_at" timestamp with time zone,
	"review_at" timestamp with time zone,
	"review_reason" text,
	CONSTRAINT "tonpays_v2_callback_inbox_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "tonpays_v2_callback_delivery_key" UNIQUE("tenant_id","provider_account_id","delivery_id"),
	CONSTRAINT "tonpays_v2_callback_event_key" UNIQUE("tenant_id","provider_account_id","invoice_id","event"),
	CONSTRAINT "tonpays_v2_callback_provider_check" CHECK (provider = 'TONPAYS_V2'),
	CONSTRAINT "tonpays_v2_callback_event_check" CHECK (event IN ('invoice.processing', 'invoice.approved', 'invoice.rejected', 'invoice.need_action_less', 'invoice.need_action_more', 'invoice.cancelled', 'invoice.expired')),
	CONSTRAINT "tonpays_v2_callback_currency_check" CHECK (currency = 'IRR'),
	CONSTRAINT "tonpays_v2_callback_figures_check" CHECK (request_amount > 0 AND final_amount > 0 AND paid_amount >= 0
        AND payer_fee_amount >= 0 AND merchant_fee_amount >= 0),
	CONSTRAINT "tonpays_v2_callback_fields_check" CHECK (length(delivery_id) BETWEEN 1 AND 128
        AND length(invoice_id) BETWEEN 1 AND 128
        AND length(order_id) BETWEEN 1 AND 20
        AND length(payer) BETWEEN 3 AND 64
        AND evidence_digest ~ '^[0-9a-f]{64}$'
        AND provider_updated_at >= provider_created_at),
	CONSTRAINT "tonpays_v2_callback_lease_check" CHECK (attempts >= 0 AND (lease_until IS NULL OR (attempts > 0 AND scheduled_at IS NULL AND review_at IS NULL))
        AND (scheduled_at IS NULL OR review_at IS NULL)),
	CONSTRAINT "tonpays_v2_callback_review_check" CHECK ((review_at IS NULL) = (review_reason IS NULL)
        AND (review_reason IS NULL OR review_reason IN ('ATTEMPT_NOT_FOUND','IDENTITY_MISMATCH','RETRY_EXHAUSTED')))
);
--> statement-breakpoint
ALTER TABLE "tonpays_v2_callback_inbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tonpays_v2_refund_reconciliations" (
	"tenant_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"provider" text DEFAULT 'TONPAYS_V2' NOT NULL,
	"provider_account_id" uuid NOT NULL,
	"invoice_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"source" text,
	"web_origin" text,
	"status" text DEFAULT 'unknown' NOT NULL,
	"provider_public_id" bigint,
	"destination_registered" boolean DEFAULT false NOT NULL,
	"provider_status" text,
	"provider_updated_at" timestamp with time zone,
	"uncertainty" text,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"next_inquiry_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	CONSTRAINT "tonpays_v2_refund_reconciliations_tenant_id_payment_id_pk" PRIMARY KEY("tenant_id","payment_id"),
	CONSTRAINT "tonpays_v2_refunds_invoice_key" UNIQUE("tenant_id","provider_account_id","invoice_id"),
	CONSTRAINT "tonpays_v2_refunds_public_key" UNIQUE("tenant_id","provider_account_id","provider_public_id"),
	CONSTRAINT "tonpays_v2_refunds_provider_check" CHECK (provider = 'TONPAYS_V2'),
	CONSTRAINT "tonpays_v2_refunds_identity_check" CHECK (amount > 0 AND currency = 'IRR' AND length(invoice_id) BETWEEN 1 AND 128
        AND (provider_public_id IS NULL OR provider_public_id > 0)),
	CONSTRAINT "tonpays_v2_refunds_source_check" CHECK ((source IS NULL OR source IN ('telegram','web'))
        AND (source IS NOT DISTINCT FROM 'web') = (web_origin IS NOT NULL)),
	CONSTRAINT "tonpays_v2_refunds_status_check" CHECK (status IN ('unknown', 'pending', 'processing', 'paid', 'rejected', 'cancelled')),
	CONSTRAINT "tonpays_v2_refunds_provider_status_check" CHECK (provider_status IS NULL OR provider_status IN ('pending', 'processing', 'paid', 'rejected', 'cancelled')),
	CONSTRAINT "tonpays_v2_refunds_uncertainty_check" CHECK (uncertainty IS NULL OR uncertainty IN ('NOT_FOUND', 'ACCOUNT_UNAVAILABLE', 'RATE_LIMITED', 'INQUIRY_FAILED', 'IDENTITY_MISMATCH', 'STALE_OBSERVATION')),
	CONSTRAINT "tonpays_v2_refunds_worker_check" CHECK (attempts >= 0
        AND (provider_status IS NULL) = (provider_updated_at IS NULL)
        AND (provider_status IS NULL OR provider_public_id IS NOT NULL)
        AND (NOT destination_registered OR provider_public_id IS NOT NULL)
        AND (status = 'unknown' OR status IS NOT DISTINCT FROM provider_status)
        AND (lease_until IS NULL OR next_inquiry_at IS NOT NULL)
        AND (status NOT IN ('paid','rejected','cancelled') OR next_inquiry_at IS NULL)
        AND (NOT needs_review OR next_inquiry_at IS NULL))
);
--> statement-breakpoint
ALTER TABLE "tonpays_v2_refund_reconciliations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "secret_reentry_items" DROP CONSTRAINT "secret_reentry_items_purpose_check";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_gateway_provider_check";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_provider_review_check";--> statement-breakpoint
ALTER TABLE "payment_gateway_domain_settings" DROP CONSTRAINT "payment_gateway_domain_settings_provider_check";--> statement-breakpoint
ALTER TABLE "gateway_invoices" DROP CONSTRAINT "gateway_invoices_provider_check";--> statement-breakpoint
ALTER TABLE "gateway_invoices" DROP CONSTRAINT "gateway_invoices_provider_user_id_check";--> statement-breakpoint
ALTER TABLE "gateway_invoices" DROP CONSTRAINT "gateway_invoices_card_check";--> statement-breakpoint
ALTER TABLE "gateway_receipt_captures" DROP CONSTRAINT "gateway_receipt_captures_provider_check";--> statement-breakpoint
ALTER TABLE "gateway_customer_numbers" DROP CONSTRAINT "gateway_customer_numbers_provider_check";--> statement-breakpoint
ALTER TABLE "payment_gateway_call_budgets" DROP CONSTRAINT "payment_gateway_call_budgets_provider_check";--> statement-breakpoint
ALTER TABLE "payment_gateway_credentials" DROP CONSTRAINT "payment_gateway_credentials_provider_check";--> statement-breakpoint
ALTER TABLE "payment_gateways" DROP CONSTRAINT "payment_gateways_provider_check";--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_account_id" uuid;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_mode" jsonb;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_paid_amount" bigint;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_remaining_amount" bigint;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_payer_fee" bigint;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_merchant_fee" bigint;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_unique_amount" bigint;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_overpayment_amount" bigint;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "tonpays_v2_card_bank_name" text;--> statement-breakpoint
ALTER TABLE "payment_gateway_credentials" ADD COLUMN "tonpays_v2_previous_webhook_secret_ciphertext" text;--> statement-breakpoint
ALTER TABLE "payment_gateway_credentials" ADD COLUMN "tonpays_v2_previous_webhook_secret_key_id" text;--> statement-breakpoint
ALTER TABLE "payment_gateway_credentials" ADD COLUMN "tonpays_v2_previous_webhook_secret_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD COLUMN "tonpays_v2_mode" text DEFAULT 'HOSTED' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD COLUMN "tonpays_v2_source" text DEFAULT 'TELEGRAM' NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD COLUMN "tonpays_v2_web_origin" text;--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD COLUMN "tonpays_v2_return_url" text;--> statement-breakpoint
ALTER TABLE "payment_gateway_credentials" ADD CONSTRAINT "payment_gateway_credentials_account_key" UNIQUE("tenant_id","provider","id");--> statement-breakpoint
ALTER TABLE "tonpays_v2_callback_inbox" ADD CONSTRAINT "tonpays_v2_callback_account_fk" FOREIGN KEY ("tenant_id","provider","provider_account_id") REFERENCES "public"."payment_gateway_credentials"("tenant_id","provider","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tonpays_v2_refund_reconciliations" ADD CONSTRAINT "tonpays_v2_refunds_invoice_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."gateway_invoices"("payment_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tonpays_v2_refund_reconciliations" ADD CONSTRAINT "tonpays_v2_refunds_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tonpays_v2_refund_reconciliations" ADD CONSTRAINT "tonpays_v2_refunds_account_fk" FOREIGN KEY ("tenant_id","provider","provider_account_id") REFERENCES "public"."payment_gateway_credentials"("tenant_id","provider","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tonpays_v2_callback_received_idx" ON "tonpays_v2_callback_inbox" USING btree ("tenant_id","received_at");--> statement-breakpoint
CREATE INDEX "tonpays_v2_callback_due_idx" ON "tonpays_v2_callback_inbox" USING btree ("tenant_id","next_attempt_at","id") WHERE scheduled_at IS NULL AND review_at IS NULL;--> statement-breakpoint
CREATE INDEX "tonpays_v2_refunds_due_idx" ON "tonpays_v2_refund_reconciliations" USING btree ("tenant_id","next_inquiry_at","payment_id") WHERE next_inquiry_at IS NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_tonpays_v2_account_fk" FOREIGN KEY ("tenant_id","provider","tonpays_v2_account_id") REFERENCES "public"."payment_gateway_credentials"("tenant_id","provider","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_invoices_tonpays_v2_order_id_key" ON "gateway_invoices" USING btree ("provider_order_id") WHERE provider = 'TONPAYS_V2';--> statement-breakpoint
ALTER TABLE "secret_reentry_items" ADD CONSTRAINT "secret_reentry_items_purpose_check" CHECK (purpose IN ('bot_instance.token', 'panel.username', 'panel.password', 'panel.api_token', 'payment_gateway.api_key', 'payment_gateway.webhook_secret', 'payment_gateway.tonpays_v2_previous_webhook_secret', 'payment_gateway.verify_key', 'payment_gateway.refund_card', 'admin.totp_secret', 'support_ai_provider.api_key', 'legacy_migration.package_key', 'backup.archive_password', 'gift_card.batch_export', 'hosting.totp_secret', 'hosting.archive_password', 'hosting.reseller_bot_token', 'hosting.reseller_activation_link', 'reseller_web.totp_secret', 'digital_inventory.code', 'digital_order.input'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_gateway_provider_check" CHECK (gateway_provider IS NULL OR gateway_provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_review_check" CHECK ((provider_review_started_at IS NULL) = (provider_review_until IS NULL) AND (provider_review_until IS NULL OR (method = 'GATEWAY' AND gateway_provider IN ('TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS') AND expires_at IS NOT NULL AND provider_review_started_at < expires_at AND provider_review_until = provider_review_started_at + interval '24 hours')));--> statement-breakpoint
ALTER TABLE "payment_gateway_domain_settings" ADD CONSTRAINT "payment_gateway_domain_settings_provider_check" CHECK (provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM', 'WALLET'));--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_tonpays_v2_scope_check" CHECK ((provider = 'TONPAYS_V2') = (tonpays_v2_account_id IS NOT NULL)
          AND (provider = 'TONPAYS_V2') = (tonpays_v2_mode IS NOT NULL)
          AND (provider <> 'TONPAYS_V2' OR
            (provider_unit = 'IRR' AND conversion_policy = 'SAME_UNIT'
             AND provider_order_id ~ '^NX[0-9a-f]{18}$' AND provider_user_id IS NOT NULL
             AND jsonb_typeof(tonpays_v2_mode) = 'object'
             AND COALESCE(tonpays_v2_mode->>'mode' IN ('hosted', 'custom'), false)
             AND (tonpays_v2_mode->>'mode' <> 'custom'
                  OR COALESCE(tonpays_v2_mode->>'source' IN ('telegram', 'web'), false)))));--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_provider_check" CHECK (provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM'));--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_provider_user_id_check" CHECK (provider_user_id IS NULL OR (provider IN ('CENTRALPAY', 'CUSTOM', 'TONPAYS_V2') AND provider_user_id ~ '^[0-9]{10}$'));--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_card_check" CHECK ((card_seq IS NULL) = (card_number IS NULL)
          AND (card_seq IS NULL) = (card_received_at IS NULL)
          AND (card_name IS NULL OR card_number IS NOT NULL)
          AND (card_number IS NULL OR provider = 'TONPAYS_TELEGRAM'
               OR (provider = 'TONPAYS_V2' AND tonpays_v2_mode->>'mode' = 'custom'))
          AND (card_seq IS NULL OR card_seq >= 1)
          AND (card_number IS NULL OR length(card_number) BETWEEN 1 AND 64)
          AND (card_name IS NULL OR length(card_name) BETWEEN 1 AND 128));--> statement-breakpoint
ALTER TABLE "gateway_receipt_captures" ADD CONSTRAINT "gateway_receipt_captures_provider_check" CHECK (provider IN ('TONPAYS_TELEGRAM', 'TONPAYS_V2'));--> statement-breakpoint
ALTER TABLE "gateway_customer_numbers" ADD CONSTRAINT "gateway_customer_numbers_provider_check" CHECK (provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM'));--> statement-breakpoint
ALTER TABLE "payment_gateway_call_budgets" ADD CONSTRAINT "payment_gateway_call_budgets_provider_check" CHECK (provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM'));--> statement-breakpoint
ALTER TABLE "payment_gateway_credentials" ADD CONSTRAINT "payment_gateway_credentials_tonpays_v2_previous_secret_check" CHECK ((tonpays_v2_previous_webhook_secret_ciphertext IS NULL) = (tonpays_v2_previous_webhook_secret_key_id IS NULL)
          AND (tonpays_v2_previous_webhook_secret_ciphertext IS NULL) = (tonpays_v2_previous_webhook_secret_until IS NULL)
          AND (tonpays_v2_previous_webhook_secret_ciphertext IS NULL OR provider = 'TONPAYS_V2'));--> statement-breakpoint
ALTER TABLE "payment_gateway_credentials" ADD CONSTRAINT "payment_gateway_credentials_provider_check" CHECK (provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM'));--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_tonpays_v2_mode_check" CHECK (tonpays_v2_mode IN ('HOSTED', 'CUSTOM'));--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_tonpays_v2_source_check" CHECK (tonpays_v2_source IN ('TELEGRAM', 'WEB'));--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_tonpays_v2_config_check" CHECK ((provider = 'TONPAYS_V2' OR (tonpays_v2_mode = 'HOSTED' AND tonpays_v2_source = 'TELEGRAM'
              AND tonpays_v2_web_origin IS NULL AND tonpays_v2_return_url IS NULL))
          AND (tonpays_v2_mode <> 'CUSTOM' OR tonpays_v2_source <> 'WEB' OR tonpays_v2_web_origin IS NOT NULL)
          AND (tonpays_v2_web_origin IS NULL OR (length(tonpays_v2_web_origin) <= 500
              AND tonpays_v2_web_origin ~ '^https://[^/?#@[:space:]]+$'))
          AND (tonpays_v2_return_url IS NULL OR (length(tonpays_v2_return_url) <= 500
              AND tonpays_v2_return_url ~ '^https://[^/?#@[:space:]]+([/?#][^[:space:]]*)?$')));--> statement-breakpoint
ALTER TABLE "payment_gateways" ADD CONSTRAINT "payment_gateways_provider_check" CHECK (provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM'));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "tonpays_v2_callback_inbox" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "tonpays_v2_refund_reconciliations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
--> statement-breakpoint
-- Existing stores get an independent disabled route. The two legacy TonPays rows are untouched.
INSERT INTO payment_gateways
  (tenant_id, provider, status, bounds_currency, allow_service_purchase, allow_wallet_topup)
SELECT tenant.id, 'TONPAYS_V2', 'DISABLED',
       CASE WHEN settings.value IN ('"IRT"'::jsonb, '"IRR"'::jsonb)
            THEN settings.value #>> '{}' ELSE 'IRT' END,
       true, true
FROM tenants AS tenant
LEFT JOIN setting_values AS settings
  ON settings.tenant_id = tenant.id AND settings.setting_key = 'sales.currency'
ON CONFLICT (tenant_id, provider) DO NOTHING;
--> statement-breakpoint
-- The credential row identifies the configured provider account. Its API and signing keys
-- may rotate. Altering the account/mode of an existing attempt is a different operation.
CREATE OR REPLACE FUNCTION nexa_gateway_invoices_tonpays_v2_snapshot_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.provider = 'TONPAYS_V2' AND (
    NEW.tonpays_v2_account_id IS DISTINCT FROM OLD.tonpays_v2_account_id
    OR NEW.tonpays_v2_mode IS DISTINCT FROM OLD.tonpays_v2_mode
    OR (OLD.provider_invoice_id IS NOT NULL AND NEW.provider_invoice_id IS DISTINCT FROM OLD.provider_invoice_id)
    OR (OLD.request_amount IS NOT NULL AND NEW.request_amount IS DISTINCT FROM OLD.request_amount)
    OR (OLD.final_amount IS NOT NULL AND NEW.final_amount IS DISTINCT FROM OLD.final_amount)
  ) THEN
    RAISE EXCEPTION 'TonPays V2 attempt identity and quoted payable are immutable.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER nexa_gateway_invoices_tonpays_v2_snapshot_guard
  BEFORE UPDATE ON gateway_invoices
  FOR EACH ROW EXECUTE FUNCTION nexa_gateway_invoices_tonpays_v2_snapshot_guard();
