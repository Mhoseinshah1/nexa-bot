ALTER TABLE "orders" DROP CONSTRAINT "orders_product_purpose_check";--> statement-breakpoint
ALTER TABLE "services" ADD COLUMN "trial_conversion_order_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_product_purpose_check"
  CHECK (purpose IN ('TRIAL', 'ADD_TRAFFIC', 'ADD_TIME') OR (product_id IS NULL) = (purpose = 'CUSTOM_SERVICE')) NOT VALID;--> statement-breakpoint
-- Preserve the creating trial and its quota grant. The first paid, proved operation
-- permanently ends trial mode without replacing the service or its provider account.
CREATE FUNCTION nexa_guard_trial_conversion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT OLD.is_trial OR OLD.trial_conversion_order_id IS NOT NULL
     OR NOT EXISTS (
       SELECT 1
       FROM provisioning_operations op
       JOIN orders o ON o.tenant_id = op.tenant_id AND o.id = op.order_id
       JOIN payments p ON p.tenant_id = o.tenant_id AND p.order_id = o.id
       WHERE op.tenant_id = OLD.tenant_id AND op.service_id = OLD.id
         AND op.order_id = NEW.trial_conversion_order_id
         AND o.customer_id = OLD.customer_id
         AND op.type IN ('RENEW', 'ADD_TRAFFIC', 'ADD_TIME')
         AND o.purpose = op.type AND op.state = 'SUCCEEDED'
         AND p.state = 'CONFIRMED' AND p.amount > 0
     ) THEN
    RAISE EXCEPTION 'A trial conversion requires a successful paid service operation'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER nexa_guard_trial_conversion BEFORE UPDATE OF trial_conversion_order_id ON services
  FOR EACH ROW WHEN (OLD.trial_conversion_order_id IS DISTINCT FROM NEW.trial_conversion_order_id)
  EXECUTE FUNCTION nexa_guard_trial_conversion();
