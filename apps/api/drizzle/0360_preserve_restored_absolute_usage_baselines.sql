CREATE OR REPLACE FUNCTION nexa_capture_absolute_usage_baseline() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  configured_at timestamptz;
BEGIN
  -- Tenant archive restore supplies the measured value, including its setting epoch.
  IF TG_OP = 'INSERT' AND NEW.absolute_usage_setting_updated_at IS NOT NULL
     AND NEW.absolute_usage_baseline_remaining_bytes IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- A legacy installation has no row for this setting. An empty array keeps legacy mode.
  SELECT updated_at INTO configured_at
    FROM setting_values
   WHERE tenant_id = NEW.tenant_id AND setting_key = 'reminders.usage_remaining_gb'
     AND CASE WHEN jsonb_typeof(value) = 'array' THEN jsonb_array_length(value) > 0 ELSE false END;

  IF configured_at IS NULL OR NEW.usage_synced_at IS NULL OR NEW.traffic_limit_bytes = 0 THEN
    NEW.absolute_usage_setting_updated_at := NULL;
    NEW.absolute_usage_baseline_remaining_bytes := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.absolute_usage_setting_updated_at = configured_at
       AND NEW.traffic_limit_bytes = OLD.traffic_limit_bytes
       AND NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at THEN
      RETURN NEW;
    END IF;

    IF OLD.usage_synced_at IS NOT NULL AND NEW.traffic_limit_bytes = OLD.traffic_limit_bytes
       AND NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at THEN
      -- First sync after a setting edit: compare with the reading already on file.
      NEW.absolute_usage_setting_updated_at := configured_at;
      NEW.absolute_usage_baseline_remaining_bytes := GREATEST(OLD.traffic_limit_bytes - OLD.traffic_used_bytes, 0);
      RETURN NEW;
    END IF;
  END IF;

  -- New period or first measured value: thresholds already below this point are armed.
  NEW.absolute_usage_setting_updated_at := configured_at;
  NEW.absolute_usage_baseline_remaining_bytes := GREATEST(NEW.traffic_limit_bytes - NEW.traffic_used_bytes, 0);
  RETURN NEW;
END;
$$;
