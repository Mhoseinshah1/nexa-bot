CREATE TRIGGER traffic_gift_estimates_no_update BEFORE UPDATE ON "traffic_gift_estimates"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER traffic_gift_estimates_no_delete BEFORE DELETE ON "traffic_gift_estimates"
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
