import { sql } from 'drizzle-orm';
import type { TenantContext } from '@nexa/contracts';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  RickpanelUsageObservation,
  RickpanelUsageRepository,
} from '../application/rickpanel-usage-loop.js';
import { usageBucketOf } from '../application/usage-snapshots.js';
import { boundedLastSeen } from '../domain/last-seen.js';

@ScopeBound()
export class DrizzleRickpanelUsageRepository implements RickpanelUsageRepository {
  async nextPanels(
    scope: TenantContext,
    after: string | null,
    staleBefore: Date,
    tx: TransactionScope,
  ): Promise<string[]> {
    const tenantId = requireTenantId(scope);
    const result = await tx.tx.execute<{ id: string }>(sql`
      SELECT p.id FROM panels p
       WHERE p.tenant_id = ${tenantId}
         AND p.provider_type = 'rickpanel' AND p.status = 'ACTIVE'
         AND (${after}::uuid IS NULL OR p.id > ${after}::uuid)
         AND EXISTS (
           SELECT 1 FROM services s
            WHERE s.tenant_id = p.tenant_id AND s.panel_id = p.id
              AND s.state = 'ACTIVE' AND s.missing_on_panel_at IS NULL
              AND COALESCE(s.usage_synced_at, s.created_at) <= ${staleBefore}
         )
       ORDER BY p.id
       LIMIT 8
    `);
    return result.rows.map(({ id }) => id);
  }

  async recordPage(
    scope: TenantContext,
    panelId: string,
    revisionAt: Date,
    page: readonly RickpanelUsageObservation[],
    observedAt: Date,
    recordedAt: Date,
    history: boolean,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const observations = JSON.stringify(
      page.map(({ providerUsername, usage, state }) => {
        const lastSeen = boundedLastSeen(usage.lastSeen, observedAt);
        return {
          username: providerUsername,
          used: usage.usedBytes.toString(),
          allowance: (usage.totalBytes ?? 0n).toString(),
          expires: usage.expiresAt?.toISOString() ?? null,
          status: state,
          // A grouped null has no verified meaning. Only single-account reads prove NEVER.
          ...(lastSeen.kind === 'AT' ? { last_seen_at: lastSeen.at.toISOString() } : {}),
        };
      }),
    );
    // Limit each observation to its unique live account before joining the page to
    // the update. A newly imported fleet can be much larger than its table statistics.
    const result = await tx.tx.execute<{ written: number }>(sql`
      WITH current_panel AS MATERIALIZED (
        SELECT id FROM panels
         WHERE tenant_id = ${tenantId} AND id = ${panelId}
           AND status = 'ACTIVE' AND provider_type = 'rickpanel' AND updated_at = ${revisionAt}
      ), admitted AS MATERIALIZED (
        SELECT s.row_tid, u.used, u.last_seen_at
          FROM current_panel p
         CROSS JOIN jsonb_to_recordset(${observations}::jsonb)
            AS u(username text, used bigint, allowance bigint, expires timestamptz, status text,
                 last_seen_at timestamptz)
         CROSS JOIN LATERAL (
           SELECT service.ctid AS row_tid FROM services service
            WHERE service.tenant_id = ${tenantId} AND service.panel_id = p.id
              AND service.provider_username = u.username AND service.state <> 'TERMINATED'
              AND service.state = 'ACTIVE' AND service.missing_on_panel_at IS NULL
              AND service.updated_at < ${observedAt}
              AND (service.usage_synced_at IS NULL OR service.usage_synced_at < ${observedAt})
              AND service.traffic_limit_bytes = u.allowance
              AND date_trunc('second', service.expires_at) IS NOT DISTINCT FROM u.expires
              AND NOT COALESCE((
                SELECT true FROM provisioning_operations o
                 WHERE o.tenant_id = service.tenant_id AND o.service_id = service.id
                   AND o.type <> 'SYNC_USAGE'
                   AND (o.state IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN')
                        OR o.completed_at >= ${observedAt})
                 LIMIT 1
              ), false)
            LIMIT 1
             FOR UPDATE OF service SKIP LOCKED
         ) s
         WHERE u.status IN ('active', 'limited', 'expired', 'on_hold', 'disabled')
      ), changed AS (
        UPDATE services s
           SET traffic_used_bytes = a.used, usage_synced_at = ${recordedAt},
               last_seen_at = GREATEST(s.last_seen_at, a.last_seen_at),
               last_seen_state = CASE WHEN a.last_seen_at IS NOT NULL THEN 'AT'
                                      ELSE s.last_seen_state END,
               updated_at = ${recordedAt}
          FROM admitted a
         WHERE s.tenant_id = ${tenantId} AND s.panel_id = ${panelId} AND s.ctid = a.row_tid
        RETURNING s.id, s.tenant_id, s.source, s.created_at, s.expires_at,
                  s.traffic_limit_bytes, s.traffic_used_bytes
      ), baseline AS (
        INSERT INTO service_reminder_baselines (
          tenant_id, service_id, baseline_at, basis_expires_at,
          basis_traffic_limit_bytes, used_bytes, created_at
        )
        SELECT tenant_id, id, created_at, expires_at, traffic_limit_bytes,
               traffic_used_bytes, ${recordedAt}
          FROM changed WHERE source <> 'NEXA'
        ON CONFLICT (tenant_id, service_id) DO UPDATE SET used_bytes = EXCLUDED.used_bytes
          WHERE service_reminder_baselines.used_bytes IS NULL
            AND service_reminder_baselines.basis_expires_at IS NOT DISTINCT FROM EXCLUDED.basis_expires_at
            AND service_reminder_baselines.basis_traffic_limit_bytes = EXCLUDED.basis_traffic_limit_bytes
      ), history AS (
        INSERT INTO service_usage_snapshots (
          tenant_id, service_id, bucket_at, taken_at, used_bytes, total_bytes, expires_at
        )
        SELECT tenant_id, id, ${usageBucketOf(recordedAt)}, ${recordedAt}, traffic_used_bytes,
               NULLIF(traffic_limit_bytes, 0), expires_at
          FROM changed WHERE ${history}
        ON CONFLICT (tenant_id, service_id, bucket_at) DO NOTHING
      )
      SELECT count(*)::int AS written FROM changed
    `);
    return result.rows[0]?.written ?? 0;
  }
}
