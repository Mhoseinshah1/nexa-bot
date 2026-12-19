-- A refund's order and customer are immutable snapshots. Bind them to the
-- confirmed payment so an attempt cannot use a different order or customer.
CREATE OR REPLACE FUNCTION public.nexa_r1_check_refund_attempt_domain() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.refunds r JOIN public.payments p
      ON p.tenant_id = r.tenant_id AND p.id = r.payment_id
    WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.refund_id
      AND p.business_domain = 'DIGITAL' AND p.state = 'CONFIRMED'
      AND r.order_id = p.order_id AND r.customer_id = p.customer_id
  ) THEN
    RAISE EXCEPTION 'Refund provider attempts require a matching confirmed digital payment'
      USING ERRCODE = '23514', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;
