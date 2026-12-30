import { sql } from 'drizzle-orm';
import { OWNER_ROLE_KEY, type CorrelationId, type TenantContext } from '@nexa/contracts';
import { sha256Hex, operationIdFor } from '../../../../infrastructure/crypto/operation-id.js';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  historicalDecision,
  PLAN_LIFETIME_MS,
  type HistoricalFacts,
} from '../application/historical-cleanup.js';
import type { OperationRecord } from '../application/ports.js';
import type { AutoDeleteDays } from '../application/service-auto-delete.ports.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import { archivable } from '../../payments/infrastructure/payment-ops-queue-sql.js';
import { notBlocked } from './drizzle-service-auto-delete.repository.js';

type Row = Record<string, unknown>;
function timestamp(v: unknown) {
  return v == null ? null : v instanceof Date ? v.getTime() : new Date(String(v)).getTime();
}
export function historicalKey(planDigest: string) {
  return 'historical-cleanup:' + planDigest;
}

@ScopeBound()
export class DrizzleHistoricalCleanupRepository {
  constructor(
    private readonly db: Database,
    private readonly guard: Pick<PermissionGuard, 'has'>,
  ) {}

  async owner(
    scope: TenantContext,
    owner: string,
    approval: string,
    now: Date,
    tx?: TransactionScope,
  ) {
    const rows = await (tx?.tx ?? this.db).execute(sql`
      SELECT 1 FROM admins a
      JOIN admin_sessions sess ON sess.tenant_id=a.tenant_id AND sess.admin_id=a.id
      JOIN admin_roles ar ON ar.tenant_id=a.tenant_id AND ar.admin_id=a.id
      JOIN roles r ON r.tenant_id=ar.tenant_id AND r.id=ar.role_id
      WHERE a.tenant_id=${requireTenantId(scope)} AND a.id::text=${owner}
        AND a.kind='OPERATOR' AND a.status='ACTIVE' AND r.key=${OWNER_ROLE_KEY}
        AND sess.id::text=${approval} AND sess.impersonated_by_admin_id IS NULL
        AND sess.revoked_at IS NULL AND sess.expires_at>${now}
        LIMIT 1 ${tx ? sql`FOR SHARE OF a,sess,ar,r` : sql``}`);
    return rows.rows.length === 1;
  }

  async archiveNames(scope: TenantContext) {
    const rows = await this.db
      .execute(sql`SELECT DISTINCT lower(username) AS name FROM legacy_invoice_archive
      WHERE tenant_id=${requireTenantId(scope)} AND username IS NOT NULL`);
    return new Set(rows.rows.map((r) => String(r['name'])));
  }

  /** Match observations to this exact allowance. Work backwards only through a dense,
   * monotonically exhausted suffix. Gaps, resets and settlement start a new evidence window. */
  async facts(
    scope: TenantContext,
    panelId: string,
    now: Date,
    tx?: TransactionScope,
    serviceId?: string,
    exceptId: string | null = null,
  ): Promise<HistoricalFacts[]> {
    const t = requireTenantId(scope);
    const result = await (tx?.tx ?? this.db).execute(sql`
      SELECT s.id,s.customer_id,s.panel_id,s.provider_username,s.provider_user_id,
        s.subscription_ref,s.provider_client_id,s.state,s.state_since,s.expires_at,s.traffic_limit_bytes,
        p.status AS panel_status,p.archived_at,s.traffic_used_bytes,s.auto_delete_legacy,s.usage_synced_at,s.missing_on_panel_at,
        p.base_url,p.updated_at AS panel_revision,c.updated_at AS credential_revision,original.origin,
        financial.draft,financial.payment,financial.awaiting,mutation.last_change,
        CASE WHEN s.traffic_limit_bytes>0 AND s.usage_synced_at IS NOT NULL AND
          s.traffic_used_bytes>=s.traffic_limit_bytes THEN history.first_seen END AS observed,
        NOT (${notBlocked(exceptId)}) AS blocked,
        EXISTS(SELECT 1 FROM service_refund_requests q WHERE q.tenant_id=s.tenant_id AND q.service_id=s.id AND q.state IN ('OPEN','EXECUTING')) AS refund,
        EXISTS(SELECT 1 FROM provisioning_operations op WHERE op.tenant_id=s.tenant_id AND op.service_id=s.id
          AND op.state IN ('PLANNED','IN_FLIGHT','UNKNOWN') AND op.type NOT IN ('SYNC_USAGE','RECONCILE')
          ${exceptId === null ? sql`` : sql`AND op.id<>${exceptId}`}) AS busy,
        EXISTS(SELECT 1 FROM service_auto_delete_runs r JOIN customer_notifications n
          ON n.tenant_id=r.tenant_id AND n.subject_id=r.id AND n.kind='SERVICE_AUTO_DELETE_WARNING'
          WHERE r.tenant_id=s.tenant_id AND r.service_id=s.id AND n.state='PENDING' AND n.send_started_at IS NOT NULL) AS sending
      FROM services s
      JOIN panels p ON p.tenant_id=s.tenant_id AND p.id=s.panel_id AND p.provider_type='rickpanel'
      JOIN panel_credentials c ON c.tenant_id=p.tenant_id AND c.panel_id=p.id
      JOIN (SELECT * FROM orders WHERE business_domain='VPN') original ON original.tenant_id=s.tenant_id AND original.id=s.order_id
      LEFT JOIN LATERAL (
        SELECT max(greatest(o.confirmed_at,o.settled_at)) AS last_paid,
          bool_or(o.state='DRAFT') AS draft,
          bool_or(o.state='AWAITING_PAYMENT' OR EXISTS (
             SELECT 1 FROM (SELECT * FROM payments WHERE business_domain='VPN') payments
             WHERE payments.tenant_id=o.tenant_id AND payments.order_id=o.id
               AND ((${archivable()}) IS NOT TRUE OR (payments.state='CONFIRMED' AND o.state NOT IN ('PAID','REFUNDED')))
          )) AS payment,
          bool_or(o.state='PAID' AND (o.settled_at IS NULL OR (o.id<>s.order_id AND NOT EXISTS (
            SELECT 1 FROM provisioning_operations done WHERE done.tenant_id=s.tenant_id AND done.service_id=s.id
              AND done.order_id=o.id AND done.state='SUCCEEDED' AND done.type=o.purpose)))) AS awaiting
        FROM (SELECT s.order_id UNION ALL SELECT a.order_id FROM service_commercial_actions a
            WHERE a.tenant_id=s.tenant_id AND a.service_id=s.id) related
        JOIN (SELECT * FROM orders WHERE business_domain='VPN') o
          ON o.tenant_id=s.tenant_id AND o.id=related.order_id
      ) financial ON true
      CROSS JOIN LATERAL (SELECT greatest(financial.last_paid,s.absolute_usage_setting_updated_at,
        (SELECT max(ch.completed_at) FROM provisioning_operations ch
         WHERE ch.tenant_id=s.tenant_id AND ch.service_id=s.id AND ch.state='SUCCEEDED'
           AND ch.type NOT IN ('PROVISION','SYNC_USAGE','RECONCILE','TERMINATE'))) AS last_change) mutation
      LEFT JOIN LATERAL (
        SELECT min(at_time) AS first_seen FROM (
          SELECT *,bool_and(valid AND (next_used IS NULL OR next_used>=used) AND
             coalesce(next_at,${now}::timestamptz)-at_time <= interval '24 hours')
             OVER (ORDER BY at_time DESC) AS reliable
          FROM (
            SELECT *,lead(used) OVER w AS next_used,lead(at_time) OVER w AS next_at,
              (used>=s.traffic_limit_bytes AND used<=s.traffic_used_bytes AND total=s.traffic_limit_bytes
              AND expiry IS NOT DISTINCT FROM s.expires_at) IS TRUE AS valid
            FROM (
              SELECT taken_at AS at_time,used_bytes AS used,total_bytes AS total,expires_at AS expiry
                FROM service_usage_snapshots WHERE tenant_id=s.tenant_id AND service_id=s.id
              UNION ALL SELECT baseline_at,used_bytes,basis_traffic_limit_bytes,basis_expires_at
                FROM service_reminder_baselines WHERE tenant_id=s.tenant_id AND service_id=s.id
              UNION ALL SELECT raised_at,snapshot_used_bytes,basis_traffic_limit_bytes,basis_expires_at
                FROM service_reminders WHERE tenant_id=s.tenant_id AND service_id=s.id
            ) events WHERE at_time>coalesce(mutation.last_change,'-infinity') AND at_time<=${now}
            WINDOW w AS (ORDER BY at_time)
          ) ordered
        ) evidence WHERE reliable
      ) history ON s.auto_delete_legacy AND s.traffic_limit_bytes>0 AND s.traffic_used_bytes>=s.traffic_limit_bytes
      WHERE s.tenant_id=${t} AND s.panel_id=${panelId}
        ${serviceId === undefined ? sql`` : sql`AND s.id=${serviceId}`}
      ORDER BY s.id`);
    return (result.rows as Row[]).map((r) => {
      const blockers: string[] = [];
      for (const [field, code] of Object.entries({
        draft: 'DRAFT',
        payment: 'PAYMENT',
        awaiting: 'AWAITING_FULFILMENT',
        refund: 'OPEN_REFUND',
        busy: 'OPERATION',
        sending: 'WARNING_IN_FLIGHT',
      }))
        if (r[field] === true) blockers.push(code);
      if (r['blocked'] === true && !blockers.length) blockers.push('FINANCIAL_OR_OPERATION_HOLD');
      if (r['panel_status'] !== 'ACTIVE' || r['archived_at'] !== null)
        blockers.push('PANEL_INACTIVE');
      if (r['missing_on_panel_at'] !== null) blockers.push('INCONSISTENT_PRESENCE');
      const binding = sha256Hex(
        JSON.stringify([
          t,
          ...[
            'id',
            'customer_id',
            'panel_id',
            'provider_username',
            'provider_user_id',
            'subscription_ref',
            'provider_client_id',
            'state',
            'state_since',
            'expires_at',
            'traffic_limit_bytes',
            'base_url',
            'panel_revision',
            'credential_revision',
            'last_change',
          ].map((k) => (typeof r[k] === 'bigint' ? String(r[k]) : r[k])),
        ]),
      );
      return {
        serviceId: String(r['id']),
        panelId,
        providerUsername: String(r['provider_username']),
        origin: String(r['origin']),
        state: String(r['state']),
        legacy: r['auto_delete_legacy'] === true,
        expiresAt: timestamp(r['expires_at']),
        limit: BigInt(String(r['traffic_limit_bytes'])),
        used: BigInt(String(r['traffic_used_bytes'])),
        observed: timestamp(r['observed']),
        lastMutation: timestamp(r['last_change']),
        blockers,
        binding,
      };
    });
  }

  async unresolved(scope: TenantContext, panelId: string, tx?: TransactionScope) {
    const rows = await (tx?.tx ?? this.db)
      .execute(sql`SELECT op.id,op.service_id FROM provisioning_operations op
      WHERE op.tenant_id=${requireTenantId(scope)} AND op.panel_id=${panelId} AND ${tx ? sql`op.state IN ('UNKNOWN','PLANNED','IN_FLIGHT')` : sql`op.state='UNKNOWN'`}
        AND op.type='TERMINATE' AND EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id=op.tenant_id
          AND a.entity_type='Service' AND a.entity_id=op.service_id::text AND a.action='service.historical_cleanup.authorized'
          AND a.after->>'operationId'=op.id::text AND a.result='SUCCESS')`);
    return rows.rows.map((row) => ({
      serviceId: String(row['service_id']),
      operationId: String(row['id']),
    }));
  }

  async silence(scope: TenantContext, serviceId: string, now: Date, tx: TransactionScope) {
    const t = requireTenantId(scope);
    const pending = await tx.tx
      .execute(sql`SELECT n.id,n.send_started_at FROM customer_notifications n
      JOIN service_auto_delete_runs r ON r.tenant_id=n.tenant_id AND r.id=n.subject_id
      WHERE r.tenant_id=${t} AND r.service_id=${serviceId} AND n.kind='SERVICE_AUTO_DELETE_WARNING'
      AND n.state='PENDING' FOR UPDATE OF n,r`);
    if (pending.rows.some((r) => r['send_started_at'] !== null)) return false;
    for (const row of pending.rows)
      await tx.tx.execute(sql`UPDATE customer_notifications SET state='SUPERSEDED',
      updated_at=${now},resolved_at=${now},next_attempt_at=NULL
      WHERE tenant_id=${t} AND id=${row['id']} AND kind='SERVICE_AUTO_DELETE_WARNING' AND state='PENDING' AND send_started_at IS NULL`);
    await tx.tx.execute(sql`UPDATE service_auto_delete_runs SET state='CANCELLED',updated_at=${now}
      WHERE tenant_id=${t} AND service_id=${serviceId} AND state='SCHEDULED'`);
    return true;
  }

  async outcome(
    scope: TenantContext,
    panelId: string,
    serviceId: string,
    digest: string,
    tx?: TransactionScope,
  ) {
    const [row] = (
      await (tx?.tx ?? this.db).execute(sql`SELECT id,state FROM provisioning_operations
      WHERE tenant_id=${requireTenantId(scope)} AND panel_id=${panelId} AND service_id=${serviceId}
      AND type='TERMINATE' AND operation_id=${operationIdFor('provider', serviceId + ':TERMINATE:' + historicalKey(digest))}`)
    ).rows;
    return row ? { id: String(row['id']), state: String(row['state']) } : null;
  }

  /** Recheck a silent authorization at claim and at the final write boundary. A missing
   * authorization falls through to the ordinary run gate, which refuses a missing run. */
  async authorized(
    scope: TenantContext,
    operation: OperationRecord,
    days: AutoDeleteDays,
    now: Date,
    tx: TransactionScope,
    recovery = false,
  ) {
    const [a] = (
      await tx.tx
        .execute(sql`SELECT actor_id,after FROM audit_logs WHERE tenant_id=${requireTenantId(scope)}
      AND entity_type='Service' AND entity_id=${operation.serviceId} AND action='service.historical_cleanup.authorized'
      AND actor_type='WEB_ADMIN' AND result='SUCCESS' AND after->>'operationId'=${operation.id} LIMIT 1`)
    ).rows;
    if (!a) return null;
    const record = a['after'] as Row;
    if (
      record['silent'] !== true ||
      operation.requestedByCustomerId !== null ||
      operation.operationId !==
        operationIdFor(
          'provider',
          operation.serviceId + ':TERMINATE:' + historicalKey(String(record['planDigest'])),
        )
    )
      return false;
    const [f] = await this.facts(
      scope,
      operation.panelId,
      now,
      tx,
      operation.serviceId,
      operation.id,
    );
    if (!f || !f.legacy || f.binding !== record['binding']) return false;
    // A verified, acknowledged removal can itself make a later sync mark the account
    // missing. Only local recovery may accept that observation, never dispatch. The
    // evidence window may also age out after dispatch, so it is checked separately.
    if (recovery) return f.blockers.every((hold) => hold === 'INCONSISTENT_PRESENCE');
    if (f.observed !== record['observedExhaustion']) return false;
    const decision = historicalDecision(f, days, now.getTime());
    const age = now.getTime() - Number(record['createdAt']);
    return (
      decision.reasons.length === 0 &&
      record['cause'] === decision.deadline?.cause &&
      record['due'] === decision.deadline?.due &&
      age >= 0 &&
      age < PLAN_LIFETIME_MS &&
      (await this.owner(scope, String(a['actor_id']), String(record['approval']), now, tx)) &&
      (await this.guard.has(
        scope,
        {
          type: 'WEB_ADMIN',
          id: String(a['actor_id']),
          label: 'historical-cleanup',
          surface: 'WORKER',
          sessionId: String(record['approval']),
          correlationId: operation.id as CorrelationId,
        },
        'services.terminate',
        tx,
      ))
    );
  }
}
