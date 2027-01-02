-- ROLE_SEEDS creates a role once; an installation that already has it needs its own rows.
-- Every capability these keys reach is off until an owner turns it on. Custom roles are left alone.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
FROM "roles" r
JOIN (VALUES
  ('owner', 'support_instructions.view'),
  ('owner', 'support_instructions.manage'),
  ('owner', 'support_instructions.approve_permanent'),
  ('owner', 'rickpanel_support.configure'),
  ('owner', 'services.emergency_recharge'),
  ('operator', 'support_instructions.view'),
  ('operator', 'support_instructions.manage'),
  ('operator', 'services.emergency_recharge'),
  ('support', 'support_instructions.view'),
  ('observer', 'support_instructions.view')
) AS p("role_key", "key")
  ON p."role_key" = r."key"
WHERE r."is_system" = true
ON CONFLICT DO NOTHING;
