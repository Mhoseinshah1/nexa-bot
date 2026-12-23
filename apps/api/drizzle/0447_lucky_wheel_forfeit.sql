ALTER TABLE "lucky_wheel_awards" DROP CONSTRAINT "lucky_wheel_awards_status_check";--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_awards" DROP CONSTRAINT "lucky_wheel_test_awards_status_check";--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_forfeited_check" CHECK (status <> 'FORFEITED'
        OR (cardinality(operation_ids) = 0 AND service_id IS NULL AND resolution IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "lucky_wheel_awards" ADD CONSTRAINT "lucky_wheel_awards_status_check" CHECK (status IN ('AWAITING_SERVICE', 'DELIVERING', 'DELIVERED', 'NEEDS_ATTENTION', 'FORFEITED')) NOT VALID;--> statement-breakpoint
ALTER TABLE "lucky_wheel_test_awards" ADD CONSTRAINT "lucky_wheel_test_awards_status_check" CHECK (status IN ('AWAITING_SERVICE', 'DELIVERING', 'DELIVERED', 'NEEDS_ATTENTION', 'FORFEITED')) NOT VALID;