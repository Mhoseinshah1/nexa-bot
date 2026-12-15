-- Existing writers omit business_domain and retain VPN. R0 leaves orders_purpose_check intact.
-- The NOT VALID constraints protect new rows immediately. The online registry
-- validates historical rows only after the migration releases its stronger locks.
-- Keep the setup, DO and restore in one query, including when replayed without
-- an explicit transaction. Milliseconds in pg_settings are independent
-- of the formatting of SHOW statement_timeout. Preserve a stricter caller cap.
SELECT set_config('nexa.r0_prior_statement_timeout', current_setting('statement_timeout'), true);
SELECT set_config('statement_timeout', LEAST(COALESCE(NULLIF(setting::integer, 0), 1500), 1500)::text, true)
FROM pg_catalog.pg_settings WHERE name = 'statement_timeout';
-- Drizzle commits the journal row and this DDL together. NOWAIT keeps the
-- migration out of the wait queue even if a later table is busy. One DO
-- statement shares the cap across all lock-holding DDL. Journal insertion,
-- commit and rollback run outside that statement and are not covered by its cap.
DO $r0_business_domains$
BEGIN
  LOCK TABLE public.orders, public.payments IN ACCESS EXCLUSIVE MODE NOWAIT;
  LOCK TABLE public.wallet_entries, public.services, public.provisioning_operations,
    public.order_panel_placements, public.panel_capacity_reservations,
    public.service_commercial_actions IN SHARE ROW EXCLUSIVE MODE NOWAIT;

  ALTER TABLE "orders" ADD COLUMN "business_domain" text DEFAULT 'VPN' NOT NULL;
  ALTER TABLE "payments" ADD COLUMN "business_domain" text DEFAULT 'VPN' NOT NULL;
  ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_domain_key" UNIQUE("tenant_id","id","business_domain");
  ALTER TABLE "orders" ADD CONSTRAINT "orders_business_domain_check" CHECK (business_domain IN ('VPN', 'DIGITAL')) NOT VALID;
  ALTER TABLE "orders" ADD CONSTRAINT "orders_business_domain_purpose_check" CHECK ((business_domain = 'DIGITAL') = (purpose = 'DIGITAL_PRODUCT')) NOT VALID;
  ALTER TABLE "payments" ADD CONSTRAINT "payments_business_domain_check" CHECK (business_domain IN ('VPN', 'DIGITAL')) NOT VALID;
  ALTER TABLE "payments" ADD CONSTRAINT "payments_digital_order_required_check" CHECK (business_domain <> 'DIGITAL' OR order_id IS NOT NULL) NOT VALID;
  ALTER TABLE "payments" ADD CONSTRAINT "payments_order_business_domain_fk" FOREIGN KEY ("tenant_id","order_id","business_domain") REFERENCES "public"."orders"("tenant_id","id","business_domain") ON DELETE no action ON UPDATE no action NOT VALID;
  -- Domain is part of the order/payment identity. A later update must not turn a
  -- previously valid VPN reference or wallet entry into a cross-domain one.
  CREATE FUNCTION nexa_preserve_business_domain() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.business_domain IS DISTINCT FROM OLD.business_domain THEN
      RAISE EXCEPTION 'Business domain is immutable'
        USING ERRCODE = '23514', CONSTRAINT = TG_NAME;
    END IF;
    RETURN NEW;
  END;
  $$;

  CREATE TRIGGER orders_business_domain_immutable
    BEFORE UPDATE OF business_domain ON orders
    FOR EACH ROW EXECUTE FUNCTION nexa_preserve_business_domain();

  CREATE TRIGGER payments_business_domain_immutable
    BEFORE UPDATE OF business_domain ON payments
    FOR EACH ROW EXECUTE FUNCTION nexa_preserve_business_domain();

  CREATE FUNCTION nexa_wallet_reject_digital_topup() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.payment_id IS NOT NULL AND NEW.reason IN (
      'TOPUP_GATEWAY', 'TOPUP_RECEIPT', 'TOPUP_STARS', 'TOPUP_CRYPTO',
      'RECEIPT_CREDIT', 'GATEWAY_LATE_CREDIT', 'CASHBACK_TOPUP'
    ) AND EXISTS (
      SELECT 1 FROM public.payments
      WHERE tenant_id = NEW.tenant_id AND id = NEW.payment_id AND business_domain = 'DIGITAL'
    ) THEN
      RAISE EXCEPTION 'Digital order payments cannot be credited as wallet top-ups'
        USING ERRCODE = '23514', CONSTRAINT = TG_NAME;
    END IF;
    RETURN NEW;
  END;
  $$;

  CREATE TRIGGER wallet_entries_no_digital_topup
    BEFORE INSERT ON wallet_entries
    FOR EACH ROW EXECUTE FUNCTION nexa_wallet_reject_digital_topup();

  CREATE FUNCTION nexa_check_vpn_order_reference() RETURNS trigger
  LANGUAGE plpgsql AS $$
  DECLARE
    referenced_order uuid;
  BEGIN
    -- Services may also have an order that converted a trial.
    IF TG_ARGV[0] = 'trial_conversion_order_id' THEN
      referenced_order := NEW.trial_conversion_order_id;
    ELSE
      referenced_order := NEW.order_id;
    END IF;

    IF referenced_order IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.orders
      WHERE tenant_id = NEW.tenant_id AND id = referenced_order AND business_domain = 'DIGITAL'
    ) THEN
      RAISE EXCEPTION 'VPN operations require a same-tenant VPN order'
        USING ERRCODE = '23514', CONSTRAINT = TG_NAME;
    END IF;
    RETURN NEW;
  END;
  $$;

  -- PostgreSQL runs same-kind triggers in name order. Check business domain before
  -- the older service-purpose trigger so a digital order fails at this boundary.
  CREATE TRIGGER nexa_business_domain_services_vpn_order_reference
    BEFORE INSERT OR UPDATE OF tenant_id, order_id ON services
    FOR EACH ROW EXECUTE FUNCTION nexa_check_vpn_order_reference();

  CREATE TRIGGER services_vpn_trial_conversion_order_reference
    BEFORE INSERT OR UPDATE OF tenant_id, trial_conversion_order_id ON services
    FOR EACH ROW EXECUTE FUNCTION nexa_check_vpn_order_reference('trial_conversion_order_id');

  CREATE TRIGGER provisioning_operations_vpn_order_reference
    BEFORE INSERT OR UPDATE OF tenant_id, order_id ON provisioning_operations
    FOR EACH ROW EXECUTE FUNCTION nexa_check_vpn_order_reference();

  CREATE TRIGGER order_panel_placements_vpn_order_reference
    BEFORE INSERT OR UPDATE OF tenant_id, order_id ON order_panel_placements
    FOR EACH ROW EXECUTE FUNCTION nexa_check_vpn_order_reference();

  CREATE TRIGGER panel_capacity_reservations_vpn_order_reference
    BEFORE INSERT OR UPDATE OF tenant_id, order_id ON panel_capacity_reservations
    FOR EACH ROW EXECUTE FUNCTION nexa_check_vpn_order_reference();

  CREATE TRIGGER service_commercial_actions_vpn_order_reference
    BEFORE INSERT OR UPDATE OF tenant_id, order_id ON service_commercial_actions
    FOR EACH ROW EXECUTE FUNCTION nexa_check_vpn_order_reference();
END;
$r0_business_domains$;
SELECT set_config('statement_timeout', current_setting('nexa.r0_prior_statement_timeout'), true);
