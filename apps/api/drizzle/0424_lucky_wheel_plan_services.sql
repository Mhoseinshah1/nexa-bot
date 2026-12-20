-- A wheel plan prize creates a VPN service through the same order-backed provisioning lane.
-- Keep the product-link rule and the trial marker from 0142.
CREATE OR REPLACE FUNCTION nexa_service_requires_purchase_order() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  order_purpose text;
  order_product uuid;
BEGIN
  SELECT purpose, product_id INTO order_purpose, order_product
    FROM orders
   WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id;
  IF order_purpose IS NOT NULL AND order_purpose NOT IN ('NEW_SERVICE', 'TRIAL', 'WHEEL_PRIZE', 'CUSTOM_SERVICE') THEN
    RAISE EXCEPTION
      'order % is a % and cannot produce a service', NEW.order_id, order_purpose
      USING ERRCODE = 'raise_exception';
  END IF;
  IF order_purpose IS NOT NULL AND (NEW.product_id IS NULL) <> (order_product IS NULL) THEN
    RAISE EXCEPTION
      'a service of a % order must name a product exactly when the order does', order_purpose
      USING ERRCODE = 'raise_exception';
  END IF;
  NEW.is_trial := COALESCE(order_purpose = 'TRIAL', false);
  RETURN NEW;
END;
$$;
