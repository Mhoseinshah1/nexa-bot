CREATE TABLE "miniapp_appearances" (
	"tenant_id" uuid NOT NULL,
	"bot_instance_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"design" jsonb NOT NULL,
	"images" jsonb NOT NULL,
	"banner_image" "bytea",
	"vpn_image" "bytea",
	"digital_image" "bytea",
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "miniapp_appearances_tenant_id_bot_instance_id_pk" PRIMARY KEY("tenant_id","bot_instance_id"),
	CONSTRAINT "miniapp_appearances_version_check" CHECK ("miniapp_appearances"."version" >= 1),
	CONSTRAINT "miniapp_appearances_image_size_check" CHECK (coalesce(octet_length("miniapp_appearances"."banner_image"), 0) <= 196608
          AND coalesce(octet_length("miniapp_appearances"."vpn_image"), 0) <= 196608
          AND coalesce(octet_length("miniapp_appearances"."digital_image"), 0) <= 196608)
);
--> statement-breakpoint
ALTER TABLE "miniapp_appearances" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "miniapp_appearances" ADD CONSTRAINT "miniapp_appearances_bot_fk" FOREIGN KEY ("tenant_id","bot_instance_id") REFERENCES "public"."bot_instances"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "miniapp_appearances" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));