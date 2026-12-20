-- Existing seeded owner roles hold every contract permission. The role seeder
-- only creates missing roles, so upgrade existing owners without widening
-- custom roles or granting inventory to a legacy observer automatically.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
FROM "roles" r
JOIN (VALUES
        ('owner', 'digital.inventory.view'),
        ('owner', 'digital.inventory.ingest')
     ) AS p("role_key", "key")
  ON p."role_key" = r."key"
WHERE r."is_system" = true
ON CONFLICT DO NOTHING;
