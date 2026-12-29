CREATE TABLE "miniapp_catalog_art" (
	"tenant_id" uuid NOT NULL,
	"bot_instance_id" uuid NOT NULL,
	"shop" text NOT NULL,
	"version" integer NOT NULL,
	"enabled" boolean NOT NULL,
	"bindings" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "miniapp_catalog_art_tenant_id_bot_instance_id_shop_pk" PRIMARY KEY("tenant_id","bot_instance_id","shop"),
	CONSTRAINT "miniapp_catalog_art_shop_check" CHECK (shop IN ('vpn','digital'))
);
--> statement-breakpoint
ALTER TABLE "miniapp_catalog_art" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "miniapp_catalog_images" (
	"tenant_id" uuid NOT NULL,
	"bot_instance_id" uuid NOT NULL,
	"shop" text NOT NULL,
	"digest" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "miniapp_catalog_images_tenant_id_bot_instance_id_shop_digest_pk" PRIMARY KEY("tenant_id","bot_instance_id","shop","digest"),
	CONSTRAINT "miniapp_catalog_images_shop_check" CHECK (shop IN ('vpn','digital')),
	CONSTRAINT "miniapp_catalog_images_size" CHECK (octet_length(bytes) BETWEEN 1 AND 196608)
);
--> statement-breakpoint
ALTER TABLE "miniapp_catalog_images" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "miniapp_catalog_art" ADD CONSTRAINT "miniapp_catalog_art_bot_fk" FOREIGN KEY ("tenant_id","bot_instance_id") REFERENCES "public"."bot_instances"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "miniapp_catalog_images" ADD CONSTRAINT "miniapp_catalog_images_bot_fk" FOREIGN KEY ("tenant_id","bot_instance_id") REFERENCES "public"."bot_instances"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "miniapp_catalog_art" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "miniapp_catalog_images" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));