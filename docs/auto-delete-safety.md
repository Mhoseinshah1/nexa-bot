# Automatic-deletion safety

A warning-required run becomes eligible only after Telegram accepts the warning for the
same tenant, customer and run, and the full grace period from acceptance expires.
Acceptance does not establish that the customer read the warning. The current retention
settings and an accepted warning's original grace period are both enforced. A run
created with zero warning hours can delete without a Telegram notification when its
durable scheduling audit records that choice and the current warning period is still zero.
Raising the warning period holds those runs for review. The original scheduling event
can also confirm an older run’s no-warning setting while the event is retained. A
positive warning period gives customers time to renew before deletion.

The Settings preview counts eligible services and separately reports scheduled services
held by the warning or service state. Operators with operational-event access can review
`service.auto_delete_held` in the notification center. The event records a reason, service,
operation and run when known. A held queued operation that never dispatched can be
abandoned safely so it does not block renewal. A possibly dispatched operation stays
uncertain until a read verifies that the account is absent on the original panel target or
an operator establishes its outcome. A read that still sees the account leaves the deletion
uncertain. After bounded read attempts, or when the dispatch target cannot be established,
the operation remains open for operator review. RickPanel also returns 404 for accounts
outside the credential’s ownership, so its 404 remains open for operator review. No held
warning or ambiguous provider write is replayed automatically.

## Owner preflight before an upgrade from v1.8.1 or rollback to it

In the Web Admin open **Features → Panel → Automatic deletion of finished services**
and keep it off for every tenant. On v1.8.1 the flag stops scheduling and planning.
An older provisioner can still run an already-planned TERMINATE, even with the flag off.
Before introducing or restoring an older provisioner, establish that every older
automatic writer is fenced and the queue below is empty. Keep the flag off across the
maintenance window. A nonzero open count or any enabled tenant blocks the handoff.
Record the preflight just before the change and run it again after verifying the installed
version. Report counts only. The command assumes the default installation directories.

```bash
sudo docker compose --env-file /etc/nexa/deploy.env -f /opt/nexa/deploy/compose.yml \
  exec -T postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -P pager=off -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '2s';
SELECT count(*) FILTER (WHERE f.enabled) AS tenants_with_auto_delete_enabled
  FROM feature_flag_states f WHERE f.flag_key = 'service_auto_delete';
SELECT o.state, count(*) AS open_automatic_terminations,
       count(*) FILTER (WHERE o.call_started_at IS NOT NULL) AS stamped
  FROM provisioning_operations o
 WHERE o.type = 'TERMINATE' AND o.state IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN')
   AND (
     EXISTS (SELECT 1 FROM service_auto_delete_runs r
              WHERE r.tenant_id = o.tenant_id AND r.operation_id = o.id)
     OR EXISTS (SELECT 1 FROM audit_logs a
                 WHERE a.tenant_id = o.tenant_id AND a.entity_type = 'Service'
                   AND a.entity_id = o.service_id::text AND a.action = 'service.request_terminate'
                   AND a.result = 'SUCCESS' AND a.actor_type = 'SYSTEM_JOB'
                   AND a.actor_id = 'auto-delete' AND a.after ->> 'reason' = 'AUTO_DELETE'
                   AND a.after ->> 'operationId' = o.operation_id)
     OR EXISTS (SELECT 1 FROM outbox_messages e
                 WHERE e.tenant_id = o.tenant_id AND e.aggregate_type = 'Service'
                   AND e.aggregate_id = o.service_id::text
                   AND e.event_type = 'ServiceAutoDeletePlanned'
                   AND e.payload ->> 'operationId' = o.id::text)
   )
 GROUP BY o.state ORDER BY o.state;
COMMIT;
SQL
```

If the query returns open operations, review their state and stamps before the upgrade
or rollback. An in-flight or unknown operation requires evidence from a read of the
provider account. Leave provisioning for unrelated operations available.

## Private reconciliation of past deletions

Run this statement locally in the same read-only PostgreSQL session. Keep the rows on
the owner's host and share aggregate counts only. Review by full tenant, service and run
IDs. The existence of a later order does not establish payment or financial loss.

```sql
SELECT r.tenant_id, r.id AS run_id, r.service_id, r.customer_id, o.id AS operation_id,
       r.cause, r.warned_at, r.planned_at, o.completed_at,
       EXISTS (
         SELECT 1 FROM orders later
          WHERE later.tenant_id = r.tenant_id AND later.customer_id = r.customer_id
            AND later.created_at > o.completed_at
       ) AS has_later_order
  FROM service_auto_delete_runs r
  JOIN provisioning_operations o ON o.tenant_id = r.tenant_id AND o.id = r.operation_id
   AND o.service_id = r.service_id AND o.panel_id = r.panel_id AND o.type = 'TERMINATE'
  JOIN services s ON s.tenant_id = r.tenant_id AND s.id = r.service_id
 WHERE r.warned_at IS NOT NULL AND r.state = 'PLANNED'
   AND o.state = 'SUCCEEDED' AND s.state = 'TERMINATED'
   AND NOT EXISTS (
     SELECT 1 FROM customer_notifications w
      WHERE w.tenant_id = r.tenant_id AND w.customer_id = r.customer_id
        AND w.kind = 'SERVICE_AUTO_DELETE_WARNING' AND w.subject_id = r.id
        AND w.state = 'DELIVERED' AND w.resolved_at >= r.warned_at
   )
 ORDER BY o.completed_at, r.tenant_id, r.id;
```

Use the owner UI and existing read-only provider inquiry to review later orders and
confirmed payments one case at a time. Any service restoration, payment adjustment,
compensation or new warning requires a separate authorized decision.
