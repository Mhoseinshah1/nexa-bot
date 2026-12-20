-- Each points credit and simulated ledger effect is evidence of one award.
-- The verified system tenant-replacement path remains available to archive restore.
CREATE TRIGGER lucky_wheel_points_no_update
  BEFORE UPDATE ON lucky_wheel_points
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER lucky_wheel_points_no_delete
  BEFORE DELETE ON lucky_wheel_points
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER lucky_wheel_test_effects_no_update
  BEFORE UPDATE ON lucky_wheel_test_effects
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER lucky_wheel_test_effects_no_delete
  BEFORE DELETE ON lucky_wheel_test_effects
  FOR EACH ROW EXECUTE FUNCTION nexa_reject_mutation();
