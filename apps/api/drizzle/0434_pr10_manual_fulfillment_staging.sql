CREATE TABLE "dp_execution_intents" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"claim_version" integer NOT NULL,
	"state" text DEFAULT 'COMMITTED' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"reviewer_id" uuid,
	"decision_reason" text,
	CONSTRAINT "dp_execution_intents_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_execution_intents_claim_key" UNIQUE("tenant_id","step_id","claim_version"),
	CONSTRAINT "dp_execution_intents_state_check" CHECK (state IN ('COMMITTED', 'UNCERTAIN', 'EXECUTED', 'NOT_EXECUTED')),
	CONSTRAINT "dp_execution_intents_shape_check" CHECK ((state IN ('COMMITTED', 'UNCERTAIN') AND resolved_at IS NULL AND reviewer_id IS NULL AND decision_reason IS NULL)
    OR (state IN ('EXECUTED', 'NOT_EXECUTED') AND resolved_at IS NOT NULL AND resolved_at >= created_at AND reviewer_id IS NOT NULL AND decision_reason IS NOT NULL AND char_length(btrim(decision_reason)) BETWEEN 1 AND 300))
);
--> statement-breakpoint
ALTER TABLE "dp_execution_intents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_manual_claims" (
	"tenant_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"operator_id" uuid NOT NULL,
	"state" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"release_reason" text,
	CONSTRAINT "dp_manual_claims_tenant_id_step_id_version_pk" PRIMARY KEY("tenant_id","step_id","version"),
	CONSTRAINT "dp_manual_claims_state_check" CHECK (state IN ('ACTIVE', 'RELEASED_SAFE', 'LAPSED', 'CONCLUDED')),
	CONSTRAINT "dp_manual_claims_shape_check" CHECK (version > 0 AND expires_at > created_at
    AND ((state = 'ACTIVE' AND closed_at IS NULL AND release_reason IS NULL)
      OR (state = 'RELEASED_SAFE' AND closed_at IS NOT NULL AND closed_at >= created_at AND release_reason IS NOT NULL AND char_length(btrim(release_reason)) BETWEEN 1 AND 300)
      OR (state = 'LAPSED' AND closed_at IS NOT NULL AND closed_at >= expires_at AND release_reason IS NULL)
      OR (state = 'CONCLUDED' AND closed_at IS NOT NULL AND closed_at >= created_at AND release_reason IS NULL)))
);
--> statement-breakpoint
ALTER TABLE "dp_manual_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "dp_manual_steps" (
	"tenant_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"business_domain" text DEFAULT 'DIGITAL' NOT NULL,
	"state" text DEFAULT 'QUEUED' NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"lease_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dp_manual_steps_tenant_id_id_pk" PRIMARY KEY("tenant_id","id"),
	CONSTRAINT "dp_manual_steps_line_key" UNIQUE("tenant_id","line_id"),
	CONSTRAINT "dp_manual_steps_domain_check" CHECK (business_domain = 'DIGITAL'),
	CONSTRAINT "dp_manual_steps_state_check" CHECK (state IN ('QUEUED', 'CLAIMED', 'EXECUTING', 'RECONCILING', 'DELIVERED', 'REFUND_REQUESTED', 'REFUNDED')),
	CONSTRAINT "dp_manual_steps_window_check" CHECK (lease_version >= 0 AND deadline > created_at AND updated_at >= created_at)
);
--> statement-breakpoint
ALTER TABLE "dp_manual_steps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "dp_execution_intents" ADD CONSTRAINT "dp_execution_intents_claim_fk" FOREIGN KEY ("tenant_id","step_id","claim_version") REFERENCES "public"."dp_manual_claims"("tenant_id","step_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_execution_intents" ADD CONSTRAINT "dp_execution_intents_reviewer_fk" FOREIGN KEY ("tenant_id","reviewer_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_manual_claims" ADD CONSTRAINT "dp_manual_claims_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."dp_manual_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_manual_claims" ADD CONSTRAINT "dp_manual_claims_operator_fk" FOREIGN KEY ("tenant_id","operator_id") REFERENCES "public"."admins"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_manual_steps" ADD CONSTRAINT "dp_manual_steps_order_fk" FOREIGN KEY ("tenant_id","order_id","business_domain") REFERENCES "public"."orders"("tenant_id","id","business_domain") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_manual_steps" ADD CONSTRAINT "dp_manual_steps_line_fk" FOREIGN KEY ("tenant_id","line_id") REFERENCES "public"."dp_order_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dp_manual_steps" ADD CONSTRAINT "dp_manual_steps_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dp_manual_claims_one_active" ON "dp_manual_claims" USING btree ("tenant_id","step_id") WHERE state = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "dp_manual_steps_order_idx" ON "dp_manual_steps" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "dp_manual_steps_window_idx" ON "dp_manual_steps" USING btree ("tenant_id","state","deadline");--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_execution_intents" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_dp_execution_intent_insert" ON "dp_execution_intents" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_execution_intent_update" ON "dp_execution_intents" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_execution_intent_delete" ON "dp_execution_intents" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_manual_claims" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_claim_insert" ON "dp_manual_claims" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_claim_update" ON "dp_manual_claims" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_claim_delete" ON "dp_manual_claims" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_tenant_isolation" ON "dp_manual_steps" AS PERMISSIVE FOR ALL TO public USING ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id())) WITH CHECK ((SELECT nexa_rls_system_path()) OR tenant_id = (SELECT nexa_current_tenant_id()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_step_insert" ON "dp_manual_steps" AS RESTRICTIVE FOR INSERT TO public WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_step_update" ON "dp_manual_steps" AS RESTRICTIVE FOR UPDATE TO public USING ((SELECT nexa_rls_system_path())) WITH CHECK ((SELECT nexa_rls_system_path()));--> statement-breakpoint
CREATE POLICY "nexa_dp_manual_step_delete" ON "dp_manual_steps" AS RESTRICTIVE FOR DELETE TO public USING ((SELECT nexa_rls_system_path()));
--> statement-breakpoint
-- No staged case is created by a customer or by a normal operator write.
REVOKE INSERT, UPDATE, DELETE ON "dp_manual_steps", "dp_manual_claims", "dp_execution_intents" FROM nexa_app;
--> statement-breakpoint
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
FROM "roles" r
JOIN (VALUES ('owner', 'digital.fulfillment.manage')) AS p("role_key", "key")
  ON p."role_key" = r."key"
WHERE r."is_system" = true
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The verified live copy can insert history only in its confirmed request's transaction.
-- The ordinary application and other system paths cannot activate this branch.
CREATE FUNCTION nexa_manual_archive_copy_allowed(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenant_restores AS r
    WHERE r.id = CASE WHEN current_setting('nexa.tenant_rewrite', true)
                            ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      THEN current_setting('nexa.tenant_rewrite', true)::uuid END
      AND r.hosted_tenant_id = p_tenant AND r.mode IN ('NEW', 'REPLACE')
      AND r.state = 'APPLYING' AND r.confirm_requested_at IS NOT NULL
      AND r.rewrite_xact_id = (pg_current_xact_id()::text)::bigint
  );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION nexa_manual_archive_copy_allowed(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION nexa_manual_archive_copy_allowed(uuid) TO nexa_system;
--> statement-breakpoint
CREATE FUNCTION nexa_manual_staging_evidence_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  archive_copy boolean := false;
  checked_at timestamptz;
  subject public.dp_manual_steps%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'nexa_system' AND current_setting('app.system_reason', true)
         = 'tenant archive: copy reserved digital rows' THEN
      archive_copy := nexa_manual_archive_copy_allowed(NEW.tenant_id);
    ELSIF current_database() ~ '^nexa_tarc_[0-9a-f]{16}$'
      AND current_setting('nexa.tenant_archive_scratch', true) = NEW.tenant_id::text
      AND current_user = (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = TG_RELID) THEN
      -- Only the owner of the verified, isolated scratch may load archived history here.
      archive_copy := true;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'dp_manual_steps' AND TG_OP IN ('INSERT', 'UPDATE') THEN
    subject := NEW;
  ELSIF TG_TABLE_NAME = 'dp_execution_intents' AND TG_OP = 'INSERT' THEN
    SELECT * INTO subject FROM public.dp_manual_steps
    WHERE tenant_id = NEW.tenant_id AND id = NEW.step_id FOR UPDATE;
    PERFORM 1 FROM public.dp_manual_claims
    WHERE tenant_id = NEW.tenant_id AND step_id = NEW.step_id AND version = NEW.claim_version
    FOR UPDATE;
  END IF;
  IF subject.tenant_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.orders AS o
    JOIN public.payments AS p ON p.tenant_id = o.tenant_id AND p.order_id = o.id
      AND p.customer_id = o.customer_id AND p.currency = o.currency AND p.amount = o.total_amount
    JOIN public.dp_order_lines AS l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
    WHERE o.tenant_id = subject.tenant_id AND o.id = subject.order_id AND o.purpose = 'DIGITAL_PRODUCT'
      AND o.business_domain = 'DIGITAL' AND p.id = subject.payment_id AND p.business_domain = 'DIGITAL'
      AND l.id = subject.line_id
      AND (archive_copy OR (o.state = 'PAID' AND p.state = 'CONFIRMED' AND NOT EXISTS (
        SELECT 1 FROM public.refunds AS r WHERE r.tenant_id = p.tenant_id AND r.payment_id = p.id
      )))
  ) THEN
    RAISE EXCEPTION 'manual step lacks matching digital payment, order and line' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'dp_manual_steps' THEN
      RETURN NEW;
    END IF;
    checked_at := clock_timestamp();
    IF NOT EXISTS (
      SELECT 1
      FROM public.dp_manual_steps AS step
      JOIN public.dp_manual_claims AS claim ON claim.tenant_id = step.tenant_id
        AND claim.step_id = step.id AND claim.version = NEW.claim_version
      WHERE step.tenant_id = NEW.tenant_id AND step.id = NEW.step_id
        AND step.lease_version = NEW.claim_version
        AND NEW.created_at >= claim.created_at AND NEW.created_at < LEAST(step.deadline, claim.expires_at)
        AND (
          (archive_copy AND (
            (NEW.state = 'COMMITTED' AND step.state = 'EXECUTING' AND claim.state = 'ACTIVE')
            OR (NEW.state IN ('UNCERTAIN', 'NOT_EXECUTED') AND step.state = 'RECONCILING'
                AND claim.state IN ('LAPSED', 'CONCLUDED'))
            OR (NEW.state = 'EXECUTED' AND step.state = 'DELIVERED'
                AND claim.state IN ('LAPSED', 'CONCLUDED'))
          ))
          OR (NOT archive_copy AND NEW.state = 'COMMITTED' AND step.state = 'CLAIMED'
              AND claim.state = 'ACTIVE' AND NEW.created_at <= checked_at
              AND checked_at < LEAST(step.deadline, claim.expires_at))
        )
    ) THEN
      RAISE EXCEPTION 'execution intent violates the step deadline or lease fence' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF nexa_tenant_rewrite_permits(OLD.tenant_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'manual staging evidence cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_TABLE_NAME = 'dp_manual_steps' THEN
    IF to_jsonb(NEW) - ARRAY['state', 'lease_version', 'updated_at'] <>
       to_jsonb(OLD) - ARRAY['state', 'lease_version', 'updated_at'] OR NOT (
      (OLD.state = 'QUEUED' AND NEW.state = 'CLAIMED' AND NEW.lease_version = OLD.lease_version + 1)
      OR (NEW.lease_version = OLD.lease_version AND (
        (OLD.state = 'CLAIMED' AND NEW.state IN ('QUEUED', 'EXECUTING', 'RECONCILING'))
        OR (OLD.state = 'EXECUTING' AND NEW.state IN ('DELIVERED', 'RECONCILING'))
        OR (OLD.state = 'RECONCILING' AND NEW.state IN ('DELIVERED', 'RECONCILING'))
      ))
    ) THEN
      RAISE EXCEPTION 'manual step identity or transition is invalid' USING ERRCODE = '23514';
    END IF;
  ELSIF TG_TABLE_NAME = 'dp_manual_claims' THEN
    IF to_jsonb(NEW) - ARRAY['state', 'closed_at', 'release_reason'] <>
       to_jsonb(OLD) - ARRAY['state', 'closed_at', 'release_reason']
       OR NOT (
         (OLD.state = 'ACTIVE' AND NEW.state IN ('RELEASED_SAFE', 'LAPSED', 'CONCLUDED'))
         OR (OLD.state = 'LAPSED' AND NEW.state = 'CONCLUDED'
             AND NEW.closed_at = OLD.closed_at AND EXISTS (
               SELECT 1 FROM public.dp_manual_steps
               WHERE tenant_id = OLD.tenant_id AND id = OLD.step_id
                 AND lease_version = OLD.version AND state = 'RECONCILING'
             ) AND NOT EXISTS (
               SELECT 1 FROM public.dp_execution_intents
               WHERE tenant_id = OLD.tenant_id AND step_id = OLD.step_id AND claim_version = OLD.version
             ))
       ) THEN
      RAISE EXCEPTION 'manual claim identity or transition is invalid' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF to_jsonb(NEW) - ARRAY['state', 'resolved_at', 'reviewer_id', 'decision_reason'] <>
       to_jsonb(OLD) - ARRAY['state', 'resolved_at', 'reviewer_id', 'decision_reason'] OR NOT (
      (OLD.state = 'COMMITTED' AND NEW.state IN ('EXECUTED', 'UNCERTAIN'))
      OR (OLD.state = 'UNCERTAIN' AND NEW.state IN ('EXECUTED', 'NOT_EXECUTED'))
    ) THEN
      RAISE EXCEPTION 'execution intent identity or transition is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER nexa_dp_manual_step_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON "dp_manual_steps"
FOR EACH ROW EXECUTE FUNCTION nexa_manual_staging_evidence_guard();
--> statement-breakpoint
CREATE TRIGGER nexa_dp_manual_claim_evidence_guard BEFORE UPDATE OR DELETE ON "dp_manual_claims"
FOR EACH ROW EXECUTE FUNCTION nexa_manual_staging_evidence_guard();
--> statement-breakpoint
CREATE TRIGGER nexa_dp_execution_intent_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON "dp_execution_intents"
FOR EACH ROW EXECUTE FUNCTION nexa_manual_staging_evidence_guard();
