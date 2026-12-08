CREATE TABLE "support_ai_slots" (
	"scope_kind" text NOT NULL,
	"scope_key" text NOT NULL,
	"slot" integer NOT NULL,
	"holder" uuid,
	"job_id" uuid,
	"claim_token" uuid,
	"lease_until" timestamp with time zone,
	"last_dispatch_at" timestamp with time zone,
	CONSTRAINT "support_ai_slots_scope_kind_scope_key_slot_pk" PRIMARY KEY("scope_kind","scope_key","slot"),
	CONSTRAINT "support_ai_slots_scope_check" CHECK (
      (scope_kind = 'INSTALLATION' AND scope_key = 'installation')
      OR (scope_kind = 'TENANT' AND scope_key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
      OR (scope_kind = 'PROVIDER' AND scope_key ~ '^[0-9a-f]{64}$')
    ),
	CONSTRAINT "support_ai_slots_slot_check" CHECK (slot BETWEEN 1 AND 32),
	CONSTRAINT "support_ai_slots_lease_shape_check" CHECK (num_nonnulls(holder, job_id, claim_token, lease_until) IN (0, 4))
);

--> statement-breakpoint
REVOKE SELECT, INSERT, UPDATE, DELETE ON "support_ai_slots" FROM nexa_app;
