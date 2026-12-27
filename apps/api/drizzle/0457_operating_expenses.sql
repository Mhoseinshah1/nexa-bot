CREATE TABLE "operating_expenses" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"title" text NOT NULL,
	"category" text NOT NULL,
	"scope" text NOT NULL,
	"amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"incurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"recorded_by_admin_id" uuid NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by_admin_id" uuid,
	"void_reason" text,
	CONSTRAINT "operating_expenses_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "operating_expenses_category_check" CHECK (category IN ('INFRASTRUCTURE', 'DOMAINS', 'ADVERTISING', 'STAFF', 'SOFTWARE', 'OTHER')),
	CONSTRAINT "operating_expenses_scope_check" CHECK (scope IN ('SHARED', 'VPN', 'DIGITAL')),
	CONSTRAINT "operating_expenses_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "operating_expenses_shape_check" CHECK (amount > 0 AND char_length(btrim(title)) BETWEEN 2 AND 120
          AND (voided_at IS NULL) = (void_reason IS NULL)
          AND (voided_at IS NULL) = (voided_by_admin_id IS NULL))
);
--> statement-breakpoint
ALTER TABLE "operating_expenses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operating_expenses" ADD CONSTRAINT "operating_expenses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operating_expenses" ADD CONSTRAINT "operating_expenses_recorded_admin_fk" FOREIGN KEY ("tenant_id","recorded_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operating_expenses" ADD CONSTRAINT "operating_expenses_voided_admin_fk" FOREIGN KEY ("tenant_id","voided_by_admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operating_expenses_incurred_idx" ON "operating_expenses" USING btree ("tenant_id","incurred_at","id");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "operating_expenses" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));