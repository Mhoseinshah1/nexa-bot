-- A quoted price must have time to become visible before its effective instant.
-- The budget-aware owner command sets a local marker for its new version. Historical
-- restores and the preceding reader can still load their original price rows.
CREATE FUNCTION nexa_check_support_ai_price_commit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('nexa.reviewed_ai_price_id', true) = NEW.id::text
     AND NEW.effective_from <= clock_timestamp() + interval '15 seconds' THEN
    RAISE EXCEPTION 'Support AI price version did not retain its activation window'
      USING ERRCODE = '23514', CONSTRAINT = 'support_ai_price_activation_window';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER support_ai_price_activation_window
  AFTER INSERT ON support_ai_model_prices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION nexa_check_support_ai_price_commit();
