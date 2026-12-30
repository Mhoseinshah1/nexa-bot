-- Constant fast default quarantines old rows without an UPDATE or a table rewrite.
ALTER TABLE "services" ADD COLUMN "traffic_exhausted_observed_at" timestamp with time zone,
  ADD COLUMN "auto_delete_legacy" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "services" ALTER COLUMN "auto_delete_legacy" SET DEFAULT false;
--> statement-breakpoint
-- Common authority for the scheduler, sender and final execution gate. EXPIRED in a
-- traffic run denotes exhausted allowance, even while the local account remains ACTIVE.
CREATE FUNCTION nexa_deletion_clock(s services, reason text) RETURNS timestamptz
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN reason = 'SUSPENDED' AND s.state = 'SUSPENDED' THEN s.state_since
    WHEN s.auto_delete_legacy THEN NULL
    WHEN reason = 'TIME' AND s.state = 'EXPIRED' THEN s.expires_at
    WHEN reason = 'TRAFFIC' AND s.state IN ('ACTIVE', 'EXPIRED')
      AND s.usage_synced_at IS NOT NULL AND s.traffic_limit_bytes > 0
      AND s.traffic_used_bytes >= s.traffic_limit_bytes THEN s.traffic_exhausted_observed_at
    ELSE NULL END
$$;
--> statement-breakpoint
-- All usage writers, including bulk reads and allowance mutations, share this fence.
-- Never infer an exhaustion instant from a pre-existing sync stamp.
CREATE FUNCTION nexa_observe_exhaustion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  fresh boolean := NEW.usage_synced_at IS NOT NULL AND
    (OLD.usage_synced_at IS NULL OR NEW.usage_synced_at > OLD.usage_synced_at);
  healthy boolean := NEW.traffic_limit_bytes = 0 OR NEW.traffic_used_bytes < NEW.traffic_limit_bytes;
  different_account boolean := (OLD.panel_id, OLD.provider_username)
    IS DISTINCT FROM (NEW.panel_id, NEW.provider_username);
BEGIN
  IF different_account OR NEW.usage_synced_at IS NULL OR healthy OR
      NEW.traffic_used_bytes < OLD.traffic_used_bytes OR
      NEW.traffic_limit_bytes <> OLD.traffic_limit_bytes OR NEW.state = 'TERMINATED' THEN
    NEW.traffic_exhausted_observed_at := NULL;
  END IF;
  -- A post-upgrade expiry of a previously healthy subscription can precede
  -- the next usage poll. It is not part of the expired/exhausted backlog.
  IF OLD.auto_delete_legacy AND OLD.state IN ('ACTIVE','SUSPENDED')
      AND NEW.state = 'EXPIRED' AND NEW.expires_at > TG_ARGV[0]::timestamptz
      AND healthy AND NOT different_account THEN
    NEW.auto_delete_legacy := false;
  END IF;
  IF fresh AND NOT different_account AND NEW.state = 'ACTIVE' AND healthy
      AND (NEW.expires_at IS NULL OR NEW.expires_at > NEW.usage_synced_at) THEN
    NEW.auto_delete_legacy := false;
  END IF;
  IF fresh AND NOT different_account AND NOT healthy
      -- For quarantined accounts a verified counter drop only fences off pre-reset
      -- snapshots. The ordinary scheduler still cannot act on a legacy service.
      AND (NOT NEW.auto_delete_legacy OR NEW.traffic_used_bytes < OLD.traffic_used_bytes)
      AND NEW.state IN ('ACTIVE','EXPIRED') AND NEW.traffic_exhausted_observed_at IS NULL THEN
    NEW.traffic_exhausted_observed_at := NEW.usage_synced_at;
  END IF;
  IF different_account OR (OLD.traffic_exhausted_observed_at, OLD.state, OLD.expires_at)
      IS DISTINCT FROM (NEW.traffic_exhausted_observed_at, NEW.state, NEW.expires_at) THEN
    UPDATE service_auto_delete_runs r SET state = 'CANCELLED', updated_at = statement_timestamp()
    WHERE r.tenant_id = NEW.tenant_id AND r.service_id = NEW.id AND r.state = 'SCHEDULED' AND r.warned_at IS NOT NULL
      AND (different_account OR nexa_deletion_clock(NEW, r.cause) IS DISTINCT FROM r.cycle_since);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Capture the real installation time once, without touching any service or relying
-- on a release build date, process clock, or a changing statement_timestamp().
DO $install$
BEGIN
  EXECUTE format($ddl$
CREATE TRIGGER nexa_service_exhaustion_observation
BEFORE UPDATE OF usage_synced_at, traffic_limit_bytes, traffic_used_bytes, state, expires_at,
  panel_id, provider_username ON services
FOR EACH ROW EXECUTE FUNCTION nexa_observe_exhaustion(%L)
$ddl$, statement_timestamp());
END $install$;
