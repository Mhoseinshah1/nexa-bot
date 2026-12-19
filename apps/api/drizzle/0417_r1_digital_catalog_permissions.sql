-- Existing seeded owners must be able to manage and delegate the private
-- digital catalog. Other seeded roles and explicit actor overrides are unchanged.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
FROM "roles" r
JOIN (VALUES
        ('owner', 'digital.catalog.view'),
        ('owner', 'digital.catalog.edit')
     ) AS p("role_key", "key")
  ON p."role_key" = r."key"
WHERE r."is_system" = true
ON CONFLICT DO NOTHING;
