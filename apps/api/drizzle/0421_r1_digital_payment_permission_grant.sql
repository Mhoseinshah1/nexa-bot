-- Existing seeded roles are deliberately not rewritten at startup. Give each
-- tenant's system owner the new digital payment powers the owner seed has on a
-- fresh install. A tenant can then delegate explicitly without extending any
-- existing VPN role. Custom roles, VPN permissions and DENY overrides stay intact.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
FROM "roles" r
JOIN (VALUES
        ('owner', 'digital.payment_settings.view'),
        ('owner', 'digital.payment_settings.edit'),
        ('owner', 'digital.payments.view'),
        ('owner', 'digital.receipts.view')
     ) AS p("role_key", "key")
  ON p."role_key" = r."key"
WHERE r."is_system" = true
ON CONFLICT DO NOTHING;
