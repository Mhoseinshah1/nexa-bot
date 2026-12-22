-- Bring existing seeded owners up to the new domain-specific read capability.
-- Custom roles and the legacy VPN observer remain under explicit assignment.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
FROM "roles" r
JOIN (VALUES ('owner', 'digital.orders.view')) AS p("role_key", "key")
  ON p."role_key" = r."key"
WHERE r."is_system" = true
ON CONFLICT DO NOTHING;
