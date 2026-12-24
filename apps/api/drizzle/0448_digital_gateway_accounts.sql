-- The digital shop's own gateway accounts, and the lane that keeps its invoices apart.
-- Nothing is copied from the ordinary configuration, and every digital method stays off.
CREATE TABLE "digital_gateway_credentials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"api_key_ciphertext" text NOT NULL,
	"api_key_key_id" text NOT NULL,
	"api_key_set_at" timestamp with time zone NOT NULL,
	"webhook_secret_ciphertext" text,
	"webhook_secret_key_id" text,
	"webhook_secret_set_at" timestamp with time zone,
	"tonpays_v2_previous_webhook_secret_ciphertext" text,
	"tonpays_v2_previous_webhook_secret_key_id" text,
	"tonpays_v2_previous_webhook_secret_until" timestamp with time zone,
	"last_check_at" timestamp with time zone,
	"last_check_result" text,
	"verify_key_ciphertext" text,
	"verify_key_key_id" text,
	"verify_key_set_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "digital_gateway_credentials_account_key" UNIQUE("tenant_id","provider","id"),
	CONSTRAINT "digital_gateway_credentials_provider_check" CHECK (provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'TONPAYS_V2', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM')),
	CONSTRAINT "digital_gateway_credentials_shape_check" CHECK (num_nonnulls(webhook_secret_ciphertext, webhook_secret_key_id, webhook_secret_set_at) IN (0, 3)
          AND num_nonnulls(tonpays_v2_previous_webhook_secret_ciphertext,
            tonpays_v2_previous_webhook_secret_key_id, tonpays_v2_previous_webhook_secret_until) IN (0, 3)
          AND num_nonnulls(verify_key_ciphertext, verify_key_key_id, verify_key_set_at) IN (0, 3)
          AND (last_check_at IS NULL) = (last_check_result IS NULL)
          AND (last_check_result IS NULL OR length(last_check_result) BETWEEN 1 AND 64))
);
--> statement-breakpoint
ALTER TABLE "digital_gateway_credentials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_payment_destinations" (
	"tenant_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"bank_name" text NOT NULL,
	"holder_name" text NOT NULL,
	"card_number" text NOT NULL,
	"iban" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_payment_destinations_tenant_id_payment_id_pk" PRIMARY KEY("tenant_id","payment_id"),
	CONSTRAINT "dp_payment_destinations_shape_check" CHECK (card_number ~ '^[0-9]{16}$' AND (iban IS NULL OR iban ~ '^IR[0-9]{24}$'))
);
--> statement-breakpoint
ALTER TABLE "dp_payment_destinations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "gateway_invoices" DROP CONSTRAINT "gateway_invoices_tonpays_v2_scope_check";--> statement-breakpoint
ALTER TABLE "payment_gateway_domain_settings" ADD COLUMN "provider_config" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "payment_lane" text DEFAULT 'ORDINARY' NOT NULL;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD COLUMN "digital_account_id" uuid;--> statement-breakpoint
ALTER TABLE "digital_gateway_credentials" ADD CONSTRAINT "digital_gateway_credentials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_payment_destinations" ADD CONSTRAINT "dp_payment_destinations_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "digital_gateway_credentials_tenant_provider_key" ON "digital_gateway_credentials" USING btree ("tenant_id","provider");--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_digital_account_fk" FOREIGN KEY ("tenant_id","provider","digital_account_id") REFERENCES "public"."digital_gateway_credentials"("tenant_id","provider","id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "payment_gateway_domain_settings" ADD CONSTRAINT "payment_gateway_domain_settings_config_check" CHECK (jsonb_typeof(provider_config) = 'object');--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_payment_lane_check" CHECK (payment_lane IN ('ORDINARY', 'DIGITAL')) NOT VALID;--> statement-breakpoint
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_tonpays_v2_scope_check" CHECK ((provider = 'TONPAYS_V2' AND payment_lane = 'ORDINARY') = (tonpays_v2_account_id IS NOT NULL)
          AND (provider = 'TONPAYS_V2' AND payment_lane = 'DIGITAL') = (digital_account_id IS NOT NULL)
          AND (provider = 'TONPAYS_V2') = (tonpays_v2_mode IS NOT NULL)
          AND (provider <> 'TONPAYS_V2' OR
            (provider_unit = 'IRR' AND conversion_policy = 'SAME_UNIT'
             AND provider_order_id ~ '^NX[0-9a-f]{18}$' AND provider_user_id IS NOT NULL
             AND jsonb_typeof(tonpays_v2_mode) = 'object'
             AND COALESCE(tonpays_v2_mode->>'mode' IN ('hosted', 'custom'), false)
             AND (tonpays_v2_mode->>'mode' <> 'custom'
                  OR COALESCE(tonpays_v2_mode->>'source' IN ('telegram', 'web'), false))))) NOT VALID;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "digital_gateway_credentials" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_payment_destinations" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
-- An invoice belongs to the engine instance of its payment for good. The digital shop's Stars
-- invoices stay ORDINARY: the bot's webhook records their charge, and `DigitalStarsLifecycle`
-- alone settles them.
CREATE FUNCTION nexa_gateway_invoices_lane_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.payment_lane IS DISTINCT FROM OLD.payment_lane
       OR NEW.digital_account_id IS DISTINCT FROM OLD.digital_account_id THEN
      RAISE EXCEPTION 'The payment lane of a gateway invoice is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.payment_lane = 'DIGITAL') IS DISTINCT FROM EXISTS (
    SELECT 1 FROM public.payments p
    WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payment_id
      AND p.business_domain = 'DIGITAL' AND NEW.provider <> 'TELEGRAM_STARS'
  ) THEN
    RAISE EXCEPTION 'A gateway invoice must run in the lane of its own payment'
      USING ERRCODE = '23514', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER nexa_gateway_invoices_lane_guard
  BEFORE INSERT OR UPDATE OF payment_lane, digital_account_id ON "gateway_invoices"
  FOR EACH ROW EXECUTE FUNCTION nexa_gateway_invoices_lane_guard();
