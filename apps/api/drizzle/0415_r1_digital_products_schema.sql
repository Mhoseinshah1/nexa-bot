-- Expand only. The outgoing VPN release still writes the same order shape.
-- Fail rather than wait behind traffic. The short statement cap covers all
-- DDL in the block, and CHECK validation runs after the migration commits.
SELECT set_config('nexa.r1_prior_statement_timeout', current_setting('statement_timeout'), true);
SELECT set_config('statement_timeout', LEAST(COALESCE(NULLIF(setting::integer, 0), 1500), 1500)::text, true)
FROM pg_catalog.pg_settings WHERE name = 'statement_timeout';
DO $r1_schema$
BEGIN
  LOCK TABLE public.orders, public.secret_reentry_items IN ACCESS EXCLUSIVE MODE NOWAIT;
  LOCK TABLE public.tenants, public.admins, public.bot_instances, public.refunds
    IN SHARE ROW EXCLUSIVE MODE NOWAIT;

CREATE TABLE "dp_activation_records" (
	"tenant_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"admin_id" uuid NOT NULL,
	"activated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_activation_records_tenant_id_variant_id_revision_pk" PRIMARY KEY("tenant_id","variant_id","revision"),
	CONSTRAINT "dp_activation_records_revision_check" CHECK (revision > 0)
);

ALTER TABLE "dp_activation_records" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "dp_categories" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"parent_id" uuid,
	"parent_depth" integer,
	"depth" integer DEFAULT 0 NOT NULL,
	"title_fa" text NOT NULL,
	"title_en" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_categories_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_categories_depth_key" UNIQUE("tenant_id","id","depth"),
	CONSTRAINT "dp_categories_depth_check" CHECK ((depth = 0 AND parent_id IS NULL AND parent_depth IS NULL)
    OR (depth BETWEEN 1 AND 2 AND parent_id IS NOT NULL AND parent_depth IS NOT NULL AND parent_depth = depth - 1))
);

ALTER TABLE "dp_categories" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "dp_input_schemas" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"version" integer NOT NULL,
	"fields" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_input_schemas_tenant_id_id_version_pk" PRIMARY KEY("tenant_id","id","version"),
	CONSTRAINT "dp_input_schemas_shape_check" CHECK (version > 0 AND jsonb_typeof(fields) = 'array')
);

ALTER TABLE "dp_input_schemas" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "dp_inventory_items" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"state" text DEFAULT 'AVAILABLE' NOT NULL,
	"code_ciphertext" text NOT NULL,
	"code_key_id" text NOT NULL,
	"expires_at" timestamp with time zone,
	"hold_version" integer DEFAULT 0 NOT NULL,
	"reserved_until" timestamp with time zone,
	"reserved_order_line_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_inventory_items_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_inventory_items_state_check" CHECK (state IN ('AVAILABLE', 'RESERVED', 'ALLOCATED', 'INVALID', 'REMOVED')),
	CONSTRAINT "dp_inventory_items_hold_check" CHECK (hold_version >= 0 AND
    ((state = 'RESERVED' AND num_nonnulls(reserved_until, reserved_order_line_id) = 2)
      OR (state <> 'RESERVED' AND num_nonnulls(reserved_until, reserved_order_line_id) = 0)))
);

ALTER TABLE "dp_inventory_items" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "dp_order_lines" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"business_domain" text DEFAULT 'DIGITAL' NOT NULL,
	"variant_id" uuid NOT NULL,
	"variant_revision" integer NOT NULL,
	"product_title" text NOT NULL,
	"variant_title" text NOT NULL,
	"region" text,
	"quantity" integer NOT NULL,
	"unit_price_amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"stars_amount" bigint,
	"fx_snapshot" jsonb,
	"form_id" uuid,
	"form_version" integer,
	"public_identifiers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"inputs_ciphertext" text,
	"inputs_key_id" text,
	"policy" jsonb NOT NULL,
	"fulfillment_plan" jsonb NOT NULL,
	"terms_text_hash" text NOT NULL,
	"bot_instance_id" uuid NOT NULL,
	"sales_channel" text NOT NULL,
	"cost_amount" bigint,
	"cost_currency" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_order_lines_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_order_lines_variant_key" UNIQUE("tenant_id","id","variant_id"),
	CONSTRAINT "dp_order_lines_domain_check" CHECK (business_domain = 'DIGITAL'),
	CONSTRAINT "dp_order_lines_channel_check" CHECK (sales_channel IN ('TELEGRAM_BOT', 'TELEGRAM_MINIAPP', 'EXTERNAL_WEB')),
	CONSTRAINT "dp_order_lines_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "dp_order_lines_cost_currency_check" CHECK (cost_currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "dp_order_lines_shape_check" CHECK (quantity > 0 AND variant_revision > 0 AND unit_price_amount >= 0
    AND (stars_amount IS NULL OR stars_amount > 0)
    AND (cost_amount IS NULL) = (cost_currency IS NULL) AND (cost_amount IS NULL OR cost_amount >= 0)
    AND (form_id IS NULL) = (form_version IS NULL)
    AND (inputs_ciphertext IS NULL) = (inputs_key_id IS NULL)
    AND terms_text_hash ~ '^[a-f0-9]{64}$' AND jsonb_typeof(public_identifiers) = 'object')
);

ALTER TABLE "dp_order_lines" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "dp_products" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"title_fa" text NOT NULL,
	"title_en" text,
	"media_file_ids" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_products_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_products_media_check" CHECK (cardinality(media_file_ids) <= 10 AND array_position(media_file_ids, NULL) IS NULL)
);

ALTER TABLE "dp_products" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "dp_variants" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"title_fa" text NOT NULL,
	"title_en" text,
	"duration_days" integer,
	"denomination" text,
	"region" text,
	"min_quantity" integer DEFAULT 1 NOT NULL,
	"max_quantity" integer DEFAULT 1 NOT NULL,
	"price_amount" bigint NOT NULL,
	"currency" text NOT NULL,
	"fixed_stars" bigint,
	"cost_amount" bigint,
	"cost_currency" text,
	"stock_source" text,
	"availability" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"purchase_limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"form_id" uuid,
	"form_version" integer,
	"policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fulfillment_plan" jsonb NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"publishable" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_variants_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_variants_status_check" CHECK (status IN ('DRAFT', 'PUBLISHED', 'UNPUBLISHED', 'ARCHIVED')),
	CONSTRAINT "dp_variants_currency_check" CHECK (currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "dp_variants_cost_currency_check" CHECK (cost_currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "dp_variants_amounts_check" CHECK (price_amount >= 0 AND (fixed_stars IS NULL OR fixed_stars > 0)
    AND (cost_amount IS NULL) = (cost_currency IS NULL) AND (cost_amount IS NULL OR cost_amount >= 0)),
	CONSTRAINT "dp_variants_shape_check" CHECK (revision > 0 AND min_quantity > 0 AND max_quantity >= min_quantity
    AND (form_id IS NULL) = (form_version IS NULL) AND (status <> 'PUBLISHED' OR publishable)
    AND (duration_days IS NULL OR duration_days > 0))
);

ALTER TABLE "dp_variants" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "payment_gateway_domain_settings" (
	"tenant_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"business_domain" text DEFAULT 'DIGITAL' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"min_amount" bigint DEFAULT 0 NOT NULL,
	"max_amount" bigint DEFAULT 0 NOT NULL,
	"bounds_currency" text NOT NULL,
	"customer_fee_bps" integer DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"pending_lifetime_minutes" integer NOT NULL,
	"late_payment_policy" text NOT NULL,
	"receipt_required" boolean DEFAULT false NOT NULL,
	"activate_after_payments" integer DEFAULT 0 NOT NULL,
	"deactivate_after_payments" integer DEFAULT 0 NOT NULL,
	"activate_after_account_days" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_gateway_domain_settings_pk" PRIMARY KEY("tenant_id","provider","business_domain"),
	CONSTRAINT "payment_gateway_domain_settings_domain_check" CHECK (business_domain = 'DIGITAL'),
	CONSTRAINT "payment_gateway_domain_settings_provider_check" CHECK (provider IN ('MANUAL_TRANSFER', 'TONPAYS', 'TELEGRAM_STARS', 'TONPAYS_TELEGRAM', 'NOWPAYMENTS', 'CENTRALPAY', 'TETRAPAY', 'RIALIT', 'CUSTOM', 'WALLET')),
	CONSTRAINT "payment_gateway_domain_settings_currency_check" CHECK (bounds_currency IN ('IRT', 'IRR', 'USD', 'EUR', 'USDT')),
	CONSTRAINT "payment_gateway_domain_settings_amount_window_check" CHECK (min_amount >= 0 AND max_amount >= 0 AND (max_amount = 0 OR max_amount >= min_amount)),
	CONSTRAINT "payment_gateway_domain_settings_fee_check" CHECK (customer_fee_bps BETWEEN 0 AND 10000),
	CONSTRAINT "payment_gateway_domain_settings_sort_check" CHECK (sort_order BETWEEN 0 AND 100000),
	CONSTRAINT "payment_gateway_domain_settings_lifetime_check" CHECK (pending_lifetime_minutes > 0),
	CONSTRAINT "payment_gateway_domain_settings_late_policy_check" CHECK ((provider = 'TELEGRAM_STARS' AND late_payment_policy = 'NATIVE_REFUND')
          OR (provider <> 'TELEGRAM_STARS' AND late_payment_policy = 'REVIEW')),
	CONSTRAINT "payment_gateway_domain_settings_thresholds_check" CHECK (activate_after_payments BETWEEN 0 AND 100000
          AND deactivate_after_payments BETWEEN 0 AND 100000
          AND activate_after_account_days BETWEEN 0 AND 100000
          AND (activate_after_payments = 0 OR deactivate_after_payments = 0
            OR activate_after_payments < deactivate_after_payments))
);

ALTER TABLE "payment_gateway_domain_settings" ENABLE ROW LEVEL SECURITY;
CREATE TABLE "refund_provider_attempts" (
	"tenant_id" uuid NOT NULL,
	"refund_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"attempt_key" text NOT NULL,
	"state" text DEFAULT 'PLANNED' NOT NULL,
	"request_sent_at" timestamp with time zone,
	"response_received_at" timestamp with time zone,
	"response_http_status" integer,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_provider_attempts_pk" PRIMARY KEY("tenant_id","refund_id","n"),
	CONSTRAINT "refund_provider_attempts_number_check" CHECK (n > 0),
	CONSTRAINT "refund_provider_attempts_key_check" CHECK (char_length(btrim(attempt_key)) BETWEEN 1 AND 160),
	CONSTRAINT "refund_provider_attempts_state_check" CHECK (state IN ('PLANNED', 'IN_FLIGHT', 'SUCCEEDED', 'FAILED', 'UNKNOWN')),
	CONSTRAINT "refund_provider_attempts_response_check" CHECK ((response_received_at IS NULL OR (request_sent_at IS NOT NULL AND response_received_at >= request_sent_at))
          AND (response_http_status IS NULL OR (response_http_status BETWEEN 100 AND 599
            AND response_received_at IS NOT NULL))),
	CONSTRAINT "refund_provider_attempts_execution_check" CHECK ((state NOT IN ('IN_FLIGHT', 'SUCCEEDED', 'UNKNOWN') OR request_sent_at IS NOT NULL)
          AND (state <> 'PLANNED' OR request_sent_at IS NULL)
          AND ((state IN ('SUCCEEDED', 'FAILED')) = (resolved_at IS NOT NULL)))
);

ALTER TABLE "refund_provider_attempts" ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX "bot_instances_tenant_id_id_key" ON "bot_instances" USING btree ("tenant_id","id");
ALTER TABLE "secret_reentry_items" DROP CONSTRAINT "secret_reentry_items_purpose_check";
ALTER TABLE "orders" DROP CONSTRAINT "orders_purpose_check";
ALTER TABLE "orders" DROP CONSTRAINT "orders_product_purpose_check";
ALTER TABLE "orders" ALTER COLUMN "panel_id" DROP NOT NULL;
ALTER TABLE "orders" ALTER COLUMN "line_duration_days" DROP NOT NULL;
ALTER TABLE "orders" ALTER COLUMN "line_traffic_bytes" DROP NOT NULL;
ALTER TABLE "dp_activation_records" ADD CONSTRAINT "dp_activation_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_activation_records" ADD CONSTRAINT "dp_activation_records_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."dp_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_activation_records" ADD CONSTRAINT "dp_activation_records_admin_fk" FOREIGN KEY ("tenant_id","admin_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_categories" ADD CONSTRAINT "dp_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_categories" ADD CONSTRAINT "dp_categories_parent_fk" FOREIGN KEY ("tenant_id","parent_id","parent_depth") REFERENCES "public"."dp_categories"("tenant_id","id","depth") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_input_schemas" ADD CONSTRAINT "dp_input_schemas_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_inventory_items" ADD CONSTRAINT "dp_inventory_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_inventory_items" ADD CONSTRAINT "dp_inventory_items_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."dp_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_inventory_items" ADD CONSTRAINT "dp_inventory_items_reserved_line_fk" FOREIGN KEY ("tenant_id","reserved_order_line_id","variant_id") REFERENCES "public"."dp_order_lines"("tenant_id","id","variant_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_order_lines" ADD CONSTRAINT "dp_order_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_order_lines" ADD CONSTRAINT "dp_order_lines_order_fk" FOREIGN KEY ("tenant_id","order_id","business_domain") REFERENCES "public"."orders"("tenant_id","id","business_domain") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_order_lines" ADD CONSTRAINT "dp_order_lines_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."dp_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_order_lines" ADD CONSTRAINT "dp_order_lines_form_fk" FOREIGN KEY ("tenant_id","form_id","form_version") REFERENCES "public"."dp_input_schemas"("tenant_id","id","version") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_order_lines" ADD CONSTRAINT "dp_order_lines_bot_fk" FOREIGN KEY ("tenant_id","bot_instance_id") REFERENCES "public"."bot_instances"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_products" ADD CONSTRAINT "dp_products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_products" ADD CONSTRAINT "dp_products_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."dp_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_variants" ADD CONSTRAINT "dp_variants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_variants" ADD CONSTRAINT "dp_variants_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."dp_products"("tenant_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "dp_variants" ADD CONSTRAINT "dp_variants_form_fk" FOREIGN KEY ("tenant_id","form_id","form_version") REFERENCES "public"."dp_input_schemas"("tenant_id","id","version") ON DELETE no action ON UPDATE no action;
ALTER TABLE "payment_gateway_domain_settings" ADD CONSTRAINT "payment_gateway_domain_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "refund_provider_attempts" ADD CONSTRAINT "refund_provider_attempts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "refund_provider_attempts" ADD CONSTRAINT "refund_provider_attempts_refund_fk" FOREIGN KEY ("tenant_id","refund_id") REFERENCES "public"."refunds"("tenant_id","id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "dp_categories_browse_idx" ON "dp_categories" USING btree ("tenant_id","parent_id","sort_order","id");
CREATE INDEX "dp_inventory_items_available_idx" ON "dp_inventory_items" USING btree ("tenant_id","variant_id","state","expires_at","id");
CREATE INDEX "dp_order_lines_order_idx" ON "dp_order_lines" USING btree ("tenant_id","order_id","id");
CREATE INDEX "dp_products_browse_idx" ON "dp_products" USING btree ("tenant_id","category_id","sort_order","id");
CREATE INDEX "dp_variants_product_idx" ON "dp_variants" USING btree ("tenant_id","product_id","status","id");
CREATE UNIQUE INDEX "refund_provider_attempts_open_or_succeeded_key" ON "refund_provider_attempts" USING btree ("tenant_id","refund_id") WHERE state IN ('PLANNED', 'IN_FLIGHT', 'SUCCEEDED', 'UNKNOWN');
ALTER TABLE "secret_reentry_items" ADD CONSTRAINT "secret_reentry_items_purpose_check" CHECK (purpose IN ('bot_instance.token', 'panel.username', 'panel.password', 'panel.api_token', 'payment_gateway.api_key', 'payment_gateway.webhook_secret', 'payment_gateway.verify_key', 'payment_gateway.refund_card', 'admin.totp_secret', 'support_ai_provider.api_key', 'legacy_migration.package_key', 'backup.archive_password', 'gift_card.batch_export', 'hosting.totp_secret', 'hosting.archive_password', 'hosting.reseller_bot_token', 'hosting.reseller_activation_link', 'reseller_web.totp_secret', 'digital_inventory.code', 'digital_order.input')) NOT VALID;
ALTER TABLE "orders" ADD CONSTRAINT "orders_domain_line_shape_check" CHECK ((business_domain = 'VPN' AND num_nonnulls(panel_id, line_duration_days, line_traffic_bytes) = 3)
        OR (business_domain = 'DIGITAL' AND num_nonnulls(panel_id, line_duration_days, line_traffic_bytes,
          line_duration_hours, line_device_limit, line_category_id) = 0 AND origin = 'STANDARD')) NOT VALID;
ALTER TABLE "orders" ADD CONSTRAINT "orders_purpose_check" CHECK (purpose IN ('NEW_SERVICE', 'RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'TRIAL', 'CUSTOM_SERVICE', 'ADD_DEVICES', 'CHANGE_LOCATION', 'DIGITAL_PRODUCT')) NOT VALID;
ALTER TABLE "orders" ADD CONSTRAINT "orders_product_purpose_check" CHECK (purpose IN ('TRIAL', 'ADD_TRAFFIC', 'ADD_TIME') OR (product_id IS NULL) = (purpose IN ('CUSTOM_SERVICE', 'DIGITAL_PRODUCT'))) NOT VALID;
CREATE POLICY "nexa_tenant_isolation" ON "dp_activation_records" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_tenant_isolation" ON "dp_categories" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_tenant_isolation" ON "dp_input_schemas" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_tenant_isolation" ON "dp_inventory_items" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_tenant_isolation" ON "dp_order_lines" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_tenant_isolation" ON "dp_products" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_tenant_isolation" ON "dp_variants" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_tenant_isolation" ON "payment_gateway_domain_settings" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));
CREATE POLICY "nexa_tenant_isolation" ON "refund_provider_attempts" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));

  CREATE UNIQUE INDEX "dp_order_lines_id_key" ON "dp_order_lines" USING btree ("id");
  CREATE UNIQUE INDEX "dp_inventory_items_id_key" ON "dp_inventory_items" USING btree ("id");
  CREATE UNIQUE INDEX "refund_provider_attempts_attempt_key" ON "refund_provider_attempts" USING btree ("attempt_key");
  -- The referenced refund's payment identity and the payment's domain are
  -- already immutable. Ordinary VPN refunds never write provider attempts.
  CREATE FUNCTION public.nexa_r1_check_refund_attempt_domain() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM public.refunds r JOIN public.payments p
        ON p.tenant_id = r.tenant_id AND p.id = r.payment_id
      WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.refund_id
        AND p.business_domain = 'DIGITAL'
    ) THEN
      RAISE EXCEPTION 'Refund provider attempts require a same-tenant digital payment'
        USING ERRCODE = '23514', CONSTRAINT = TG_NAME;
    END IF;
    RETURN NEW;
  END;
  $$;
  CREATE TRIGGER refund_provider_attempts_digital_payment_check
    BEFORE INSERT OR UPDATE OF tenant_id, refund_id ON public.refund_provider_attempts
    FOR EACH ROW EXECUTE FUNCTION public.nexa_r1_check_refund_attempt_domain();

  -- Schema-only slots: activation of application writers needs a later migration.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexa_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON public.dp_inventory_items, public.dp_order_lines FROM nexa_app;
  END IF;
END
$r1_schema$;
SELECT set_config('statement_timeout', current_setting('nexa.r1_prior_statement_timeout'), true);
