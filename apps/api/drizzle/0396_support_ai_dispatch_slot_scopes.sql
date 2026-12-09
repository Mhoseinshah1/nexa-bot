ALTER TABLE "support_ai_slots" DROP CONSTRAINT "support_ai_slots_scope_check";--> statement-breakpoint
ALTER TABLE "support_ai_slots" ADD CONSTRAINT "support_ai_slots_scope_check" CHECK (
      (scope_kind IN ('INSTALLATION', 'DISPATCH_INSTALLATION') AND scope_key = 'installation')
      OR (scope_kind IN ('TENANT', 'DISPATCH_TENANT') AND scope_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
      OR (scope_kind = 'PROVIDER' AND scope_key ~ '^[0-9a-f]{64}$')
    );