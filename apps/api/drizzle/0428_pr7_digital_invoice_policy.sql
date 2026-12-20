-- Fail immediately if a concurrent transaction holds a conflicting lock.
SELECT set_config('nexa.pr7_invoice_policy_prior_statement_timeout', current_setting('statement_timeout'), true);
SELECT set_config('statement_timeout', LEAST(COALESCE(NULLIF(setting::integer, 0), 1500), 1500)::text, true)
FROM pg_catalog.pg_settings WHERE name = 'statement_timeout';
DO $pr7_invoice_policy$
BEGIN
  LOCK TABLE public.gateway_invoices IN ACCESS EXCLUSIVE MODE NOWAIT;
  LOCK TABLE public.dp_order_fulfillments IN SHARE ROW EXCLUSIVE MODE NOWAIT;
ALTER TABLE "gateway_invoices" ADD COLUMN "digital_policy_version" integer;
ALTER TABLE "gateway_invoices" ADD CONSTRAINT "gateway_invoices_digital_policy_check" CHECK ((conversion_policy = 'FIXED_STARS') = (digital_policy_version IS NOT NULL)
        AND (digital_policy_version IS NULL OR (digital_policy_version > 0 AND provider = 'TELEGRAM_STARS'))) NOT VALID;
END $pr7_invoice_policy$;
SELECT set_config('statement_timeout', current_setting('nexa.pr7_invoice_policy_prior_statement_timeout'), true);
--> statement-breakpoint
CREATE FUNCTION nexa_digital_stars_invoice_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.digital_policy_version IS DISTINCT FROM OLD.digital_policy_version
       OR (OLD.provider_charge_id IS NOT NULL
           AND NEW.provider_charge_at IS DISTINCT FROM OLD.provider_charge_at) THEN
      RAISE EXCEPTION 'Digital invoice policy and recorded charge time are immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.provider_charge_at IS NOT NULL AND NEW.provider_charge_id IS NULL THEN
    RAISE EXCEPTION 'A charge timestamp requires a recorded charge' USING ERRCODE = '23514';
  END IF;
  IF NEW.conversion_policy = 'FIXED_STARS' AND NOT EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payment_id
      AND p.business_domain = 'DIGITAL' AND p.method = 'GATEWAY'
      AND p.gateway_provider = 'TELEGRAM_STARS' AND p.order_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A fixed Stars invoice requires its digital Stars payment'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER nexa_digital_stars_invoice_guard
  BEFORE INSERT OR UPDATE OF conversion_policy, digital_policy_version, provider_charge_at ON gateway_invoices
  FOR EACH ROW EXECUTE FUNCTION nexa_digital_stars_invoice_guard();
--> statement-breakpoint
CREATE FUNCTION nexa_digital_fulfillment_identity_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM payments p
    WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payment_id AND p.order_id = NEW.order_id
      AND p.customer_id = NEW.customer_id AND p.business_domain = NEW.business_domain
  ) OR NOT EXISTS (
    SELECT 1 FROM dp_order_lines l
    WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.order_line_id AND l.order_id = NEW.order_id
  ) THEN
    RAISE EXCEPTION 'Digital fulfillment must reference its own payment and order line'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER nexa_digital_fulfillment_identity_guard
  BEFORE INSERT OR UPDATE ON dp_order_fulfillments
  FOR EACH ROW EXECUTE FUNCTION nexa_digital_fulfillment_identity_guard();
