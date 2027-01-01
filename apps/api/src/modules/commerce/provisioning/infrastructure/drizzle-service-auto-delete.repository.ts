import { sql, type SQL } from 'drizzle-orm';
import {
  serviceLifecyclePageSchema,
  type ServiceLifecyclePage,
  type ServiceLifecycleQuery,
  type AutoDeleteCause,
  type AutoDeleteRunState,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { operationIdFor } from '../../../../infrastructure/crypto/operation-id.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { pendingPayout } from '../../payments/infrastructure/payment-ops-queue-sql.js';
import type { OperationRecord } from '../application/ports.js';
import type {
  AutoDeleteCandidate,
  AutoDeleteDays,
  AutoDeleteExecutionFacts,
  AutoDeletePreviewCounts,
  AutoDeleteRepository,
  AutoDeleteRun,
  AutoDeleteWarningGate,
} from '../application/service-auto-delete.ports.js';

type Row = Record<string, unknown>;

function dateOf(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

/** Both independent clocks remain intact; only the earliest enabled deadline needs a warning. */
function firstDeadline(days: AutoDeleteDays, optional = false): SQL {
  return sql`${optional ? sql`LEFT` : sql`CROSS`} JOIN LATERAL (
     SELECT c.cause, c.days, x.started, x.started + make_interval(days => c.days) AS due_at
       FROM (VALUES ('TRAFFIC', ${days.traffic}::int), ('TIME', ${days.time}::int),
                    ('SUSPENDED', ${days.suspended}::int)) c(cause,days)
       CROSS JOIN LATERAL (SELECT nexa_deletion_clock(s, c.cause) AS started) x
      WHERE c.days > 0 AND x.started IS NOT NULL
      ORDER BY due_at, c.cause LIMIT 1
  ) d${optional ? sql` ON true` : sql``}`;
}

const SAME_CYCLE = sql`nexa_deletion_clock(s, r.cause) = r.cycle_since
  AND r.cycle_state = CASE WHEN r.cause = 'SUSPENDED' THEN 'SUSPENDED' ELSE 'EXPIRED' END
  AND s.provider_username = r.service_label`;

/** The configured day count of a cause expression; `0` is off. */
function daysOf(cause: SQL, days: AutoDeleteDays): SQL {
  return sql`(CASE ${cause} WHEN 'TRAFFIC' THEN ${days.traffic}::int
                            WHEN 'TIME' THEN ${days.time}::int
                            ELSE ${days.suspended}::int END)`;
}

/** Wallet settlement and confirmed supplier work stay protected until fulfillment.
 * Include the originating order as well as subsequent service purchases. */
const FINANCIAL_HOLD = sql`(EXISTS (
    SELECT 1 FROM (
      SELECT s.order_id AS order_id
      UNION ALL SELECT a.order_id FROM service_commercial_actions a
        WHERE a.tenant_id=s.tenant_id AND a.service_id=s.id
    ) related
    JOIN (SELECT * FROM orders WHERE business_domain = 'VPN') o
      ON o.tenant_id=s.tenant_id AND o.id=related.order_id
    WHERE o.state='AWAITING_PAYMENT'
       OR (o.state='PAID' AND o.id<>s.order_id AND NOT EXISTS (
         SELECT 1 FROM provisioning_operations done WHERE done.tenant_id=s.tenant_id
           AND done.service_id=s.id AND done.order_id=o.id
           AND done.state='SUCCEEDED' AND done.type=o.purpose))
       OR EXISTS (SELECT 1 FROM (SELECT * FROM payments WHERE business_domain = 'VPN') payments
          WHERE payments.tenant_id=o.tenant_id AND payments.order_id=o.id
            AND (payments.state IN ('UNKNOWN','PENDING') OR ${pendingPayout()}
                 OR (payments.state='CONFIRMED' AND o.state NOT IN ('PAID','REFUNDED')))))
  OR EXISTS (SELECT 1 FROM service_refund_requests q WHERE q.tenant_id=s.tenant_id
           AND q.service_id=s.id AND q.state IN ('OPEN','EXECUTING'))
  OR EXISTS (SELECT 1 FROM provisioning_operations paid WHERE paid.tenant_id=s.tenant_id AND paid.service_id=s.id
          AND paid.order_id IS NOT NULL AND paid.state IN ('PLANNED','IN_FLIGHT','UNKNOWN')
          AND paid.type IN ('RENEW','ADD_TIME','ADD_TRAFFIC','ADD_TRAFFIC_TIME','ADD_DEVICES','CHANGE_LOCATION')))`;

// A notification superseded before dispatch cannot be used as evidence of
// delivery. Re-arm only with a fresh warning, never for an uncertain send.
const UNSENT_WARNING = sql`(r.state='SCHEDULED' AND r.warned_at IS NOT NULL AND EXISTS (
  SELECT 1 FROM customer_notifications n WHERE n.tenant_id=r.tenant_id AND n.subject_id=r.id
    AND n.customer_id=r.customer_id AND n.kind='SERVICE_AUTO_DELETE_WARNING'
    AND n.state='SUPERSEDED' AND n.send_started_at IS NULL AND n.policy_superseded_at=n.resolved_at))`;

const DRAFT_HOLD = sql`EXISTS (SELECT 1 FROM service_commercial_actions a
        JOIN (SELECT * FROM orders WHERE business_domain = 'VPN') o
          ON o.tenant_id=a.tenant_id AND o.id=a.order_id
        WHERE a.tenant_id=s.tenant_id AND a.service_id=s.id AND o.state='DRAFT')`;

/**
 * What keeps a service, over `services s` (spec §3): an open order for it (a draft or one
 * awaiting payment), a payment of such an order not yet decided — PENDING covers a receipt under
 * review — or UNKNOWN, an operation still open on it (a paid renewal waiting, a resume, an
 * operator's terminate), an uncertain mutation, or an active refund request. A queued read alone cannot hold it
 * indefinitely, but a read already in flight must settle before destructive work.
 */
export function notBlocked(exceptOperationId: string | null): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM provisioning_operations op
     WHERE op.tenant_id = s.tenant_id AND op.service_id = s.id
       AND op.state IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN')
       AND (op.type NOT IN ('SYNC_USAGE', 'RECONCILE') OR op.state = 'IN_FLIGHT')
       ${exceptOperationId === null ? sql`` : sql`AND op.id <> ${exceptOperationId}`})
  AND NOT (${DRAFT_HOLD}) AND NOT ${FINANCIAL_HOLD}`;
}

/**
 * The blockers, over `services s`, as the sweep reads them. P0b's execution check reads the same
 * predicate with the TERMINATE being judged left out, because that operation is itself open.
 */
const NOT_BLOCKED = notBlocked(null);

const RUN_COLUMNS = sql.raw(`r.id, r.service_id, r.customer_id, r.panel_id, r.cycle_state,
  r.cycle_since, r.cause, r.days, r.service_label, r.delete_after, r.warned_at, r.state`);

function runOf(row: Row): AutoDeleteRun {
  return {
    id: String(row['id']),
    serviceId: String(row['service_id']),
    customerId: String(row['customer_id']) as UserId,
    panelId: String(row['panel_id']),
    cycleState: String(row['cycle_state']) as 'EXPIRED' | 'SUSPENDED',
    cycleSince: dateOf(row['cycle_since']),
    cause: String(row['cause']) as AutoDeleteCause,
    days: Number(row['days']),
    serviceLabel: String(row['service_label']),
    deleteAfter: dateOf(row['delete_after']),
    warnedAt: row['warned_at'] === null ? null : dateOf(row['warned_at']),
    state: String(row['state']) as AutoDeleteRunState,
  };
}

/**
 * P0 (2026-12 Telegram delivery audit) — the warning gate, over `service_auto_delete_runs r`
 * (`AutoDeleteWarningGate` states the rule).
 *
 * A run scheduled without a warning (`warned_at` NULL) passes, as before. A warned run passes
 * only on its OWN warning row — same tenant, same customer, `subject_id` = the run — in
 * `DELIVERED`, accepted by Telegram at least the grace period ago. `PENDING`, `FAILED`,
 * `UNCONFIRMED` and `SUPERSEDED`, and a missing row, all hold the deletion. The tenant and
 * customer predicates are belt and braces over RLS: a warning given to somebody else, or in
 * another tenant, never licenses this customer's deletion.
 */
function noWarningExplicit(): SQL {
  return sql`(r.warned_at IS NULL AND (EXISTS (
    SELECT 1 FROM audit_logs a
     WHERE a.tenant_id = r.tenant_id AND a.entity_type = 'Service'
       AND a.entity_id = r.service_id::text AND a.action = 'service.auto_delete.scheduled_without_warning'
       AND a.actor_type = 'SYSTEM_JOB' AND a.actor_id = 'auto-delete' AND a.result = 'SUCCESS'
       AND a.after ->> 'runId' = r.id::text AND a.after -> 'warnHours' = '0'::jsonb
  ) OR EXISTS (
    SELECT 1 FROM outbox_messages e
     WHERE e.tenant_id = r.tenant_id AND e.aggregate_type = 'Service'
       AND e.aggregate_id = r.service_id::text AND e.event_type = 'ServiceAutoDeleteScheduled'
       AND e.payload ->> 'runId' = r.id::text AND e.payload -> 'warned' = 'false'::jsonb
  )) AND NOT EXISTS (
    SELECT 1 FROM customer_notifications w
     WHERE w.tenant_id = r.tenant_id AND w.kind = 'SERVICE_AUTO_DELETE_WARNING'
       AND w.subject_id = r.id
  ))`;
}

function warningVerified(gate: AutoDeleteWarningGate): SQL {
  return sql`((${gate.warnHours}::int = 0 AND ${noWarningExplicit()}) OR EXISTS (
      SELECT 1 FROM customer_notifications w
       WHERE w.tenant_id = r.tenant_id
         AND w.kind = 'SERVICE_AUTO_DELETE_WARNING'
         AND w.subject_id = r.id
         AND w.customer_id = r.customer_id
         AND w.state = 'DELIVERED'
         AND w.resolved_at >= r.warned_at
         AND w.resolved_at + GREATEST(r.delete_after - r.warned_at,
                                      make_interval(hours => ${gate.warnHours}::int))
             <= ${gate.now}))`;
}

/**
 * The run link identifies even malformed legacy rows. The immutable request audit and
 * the planning outbox event independently identify automatic origin if that link is lost.
 */
export function automaticDeleteOrigin(
  tenantId: SQL,
  op: { readonly id: SQL; readonly serviceId: SQL; readonly operationId: SQL },
): SQL {
  return sql`(EXISTS (
    SELECT 1 FROM service_auto_delete_runs r
     WHERE r.tenant_id = ${tenantId} AND r.operation_id = ${op.id}
  ) OR EXISTS (
    SELECT 1 FROM audit_logs a
     WHERE a.tenant_id = ${tenantId} AND a.entity_type = 'Service'
       AND a.entity_id = ${op.serviceId}::text
       AND a.action = 'service.request_terminate' AND a.result = 'SUCCESS'
       AND a.actor_type = 'SYSTEM_JOB' AND a.actor_id = 'auto-delete'
       AND a.after ->> 'operationId' = ${op.operationId}
       AND a.after ->> 'reason' = 'AUTO_DELETE'
  ) OR EXISTS (
    SELECT 1 FROM outbox_messages e
     WHERE e.tenant_id = ${tenantId} AND e.aggregate_type = 'Service'
       AND e.aggregate_id = ${op.serviceId}::text
       AND e.event_type = 'ServiceAutoDeletePlanned'
       AND e.payload ->> 'operationId' = ${op.id}::text
  ))`;
}

/** NEXA-OWNER-BATCH-1 PR-3: the automatic deletion's SQL. */
@ScopeBound()
export class DrizzleServiceAutoDeleteRepository implements AutoDeleteRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  private async rows(tx: unknown, query: SQL): Promise<Row[]> {
    const result = await this.exec(tx).execute(query);
    return result.rows as Row[];
  }

  /** Keyset queue. Audit payloads, panel credentials and provider identities stay private. */
  async lifecycle(
    scope: TenantContext,
    query: ServiceLifecycleQuery,
    options: { now: Date; days: AutoDeleteDays; enabled: boolean },
    tx: TransactionScope,
  ): Promise<ServiceLifecyclePage> {
    const tenantId = requireTenantId(scope);
    const traffic = sql`(s.traffic_limit_bytes > 0 AND s.usage_synced_at IS NOT NULL AND s.traffic_used_bytes >= s.traffic_limit_bytes)`;
    const time = sql`(s.expires_at IS NOT NULL AND s.expires_at <= ${options.now})`;
    const draft = DRAFT_HOLD;
    const financial = FINANCIAL_HOLD;
    const active = sql`s.state IN ('ACTIVE','EXPIRED','SUSPENDED')`;
    const history = query.filter === 'HISTORY';
    const cursor = history ? sql`h.id` : sql`s.id`;
    const filter: Record<ServiceLifecycleQuery['filter'], SQL> = {
      TRAFFIC: sql`${active} AND ${traffic}`,
      TIME: sql`${active} AND ${time}`,
      GRACE: sql`${active} AND (d.due_at > ${options.now} OR r.delete_after > ${options.now})`,
      HISTORICAL: sql`s.auto_delete_legacy AND s.state IN ('ACTIVE','EXPIRED') AND (${traffic} OR ${time})`,
      DRAFT: sql`${active} AND ${draft}`,
      FINANCIAL: sql`${active} AND ${financial}`,
      WARNING: sql`${active} AND r.warned_at IS NOT NULL AND w.state IS DISTINCT FROM 'DELIVERED'`,
      TERMINATED: sql`s.state = 'TERMINATED'`,
      HISTORY: sql`h.id IS NOT NULL`,
    };
    const rows = await this.rows(
      tx,
      sql`
      SELECT ${cursor} AS cursor,s.id,s.code,s.state='TERMINATED' AS terminated,
        s.auto_delete_legacy AND s.state IN ('ACTIVE','EXPIRED') AS legacy,
        ${traffic} AS traffic,${time} AS expired,${draft} AS draft,${financial} AS financial,
        NOT (${NOT_BLOCKED}) AS blocked,d.cause,
        GREATEST(d.due_at,r.delete_after) AS deadline,r.id AS run_id,
        CASE WHEN r.warned_at IS NOT NULL THEN COALESCE(w.state,'MISSING') END AS warning,
        (w.state IN ('FAILED','UNCONFIRMED') AND w.send_started_at IS NULL
          AND ${SAME_CYCLE} AND ${daysOf(sql.raw('r.cause'), options.days)} > 0
          AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id=s.tenant_id
             AND a.entity_type='Service' AND a.entity_id=s.id::text
             AND a.action='service.auto_delete.warning_requeued'
             AND a.after ->> 'runId'=r.id::text AND a.result='SUCCESS')) AS retry,
        op.state AS operation,
        ${
          history
            ? sql`CASE h.action
          WHEN 'service.historical_cleanup.authorized' THEN 'AUTHORIZED'
          WHEN 'service.historical_cleanup.skipped' THEN 'SKIPPED'
          WHEN 'service.historical_cleanup.failed' THEN 'FAILED'
          WHEN 'service.auto_delete.dispatch' THEN 'DISPATCH'
          WHEN 'service.auto_delete.acknowledged' THEN 'ACKNOWLEDGED'
          WHEN 'service.auto_delete_held' THEN 'HELD'
          WHEN 'service.auto_delete.warning_requeued' THEN 'REQUEUED'
        END AS event,h.occurred_at AS event_at`
            : sql`NULL AS event,NULL AS event_at`
        }
      FROM services s
      ${
        history
          ? sql`JOIN audit_logs h ON h.tenant_id=s.tenant_id AND h.entity_type='Service'
        AND h.entity_id=s.id::text AND h.action IN ('service.historical_cleanup.authorized',
        'service.historical_cleanup.skipped','service.historical_cleanup.failed','service.auto_delete.dispatch',
        'service.auto_delete.acknowledged','service.auto_delete_held','service.auto_delete.warning_requeued')`
          : sql``
      }
      ${firstDeadline(options.days, true)}
      LEFT JOIN LATERAL (
        SELECT x.* FROM service_auto_delete_runs x WHERE x.tenant_id=s.tenant_id
          AND x.service_id=s.id AND x.customer_id=s.customer_id AND x.panel_id=s.panel_id
          AND x.state='SCHEDULED' AND (s.auto_delete_legacy OR nexa_deletion_clock(s,x.cause)=x.cycle_since)
        ORDER BY x.warned_at NULLS LAST,x.id LIMIT 1
      ) r ON true
      LEFT JOIN customer_notifications w ON w.tenant_id=r.tenant_id AND w.subject_id=r.id
        AND w.customer_id=r.customer_id AND w.kind='SERVICE_AUTO_DELETE_WARNING'
      LEFT JOIN LATERAL (
        SELECT o.state FROM provisioning_operations o WHERE o.tenant_id=s.tenant_id
          AND o.service_id=s.id AND o.type='TERMINATE'
          ${history ? sql`AND o.id::text = h.after->>'operationId'` : sql``}
        ORDER BY o.id DESC LIMIT 1
      ) op ON true
      WHERE s.tenant_id=${tenantId} AND ${filter[query.filter]}
        ${query.cursor ? sql`AND ${cursor}<${query.cursor}::uuid` : sql``}
      ORDER BY ${cursor} DESC LIMIT 11`,
    );
    return serviceLifecyclePageSchema.parse({
      tenantId,
      enabled: options.enabled,
      next: rows.length > 10 ? rows[9]?.['cursor'] : null,
      items: rows.slice(0, 10).map((row) => ({
        serviceId: row['id'],
        code: row['code'],
        terminated: row['terminated'],
        legacy: row['legacy'],
        traffic: row['traffic'],
        time: row['expired'],
        draft: row['draft'],
        financial: row['financial'],
        blocked: row['blocked'],
        cause: row['cause'],
        deadline: row['deadline'] === null ? null : dateOf(row['deadline']).toISOString(),
        runId: row['run_id'],
        warning: row['warning'],
        retryAvailable: options.enabled && row['retry'] === true && !row['blocked'],
        operation: row['operation'],
        event: row['event'],
        eventAt: row['event_at'] === null ? null : dateOf(row['event_at']).toISOString(),
      })),
    });
  }

  async retryWarning(
    scope: TenantContext,
    runId: string,
    expected: 'FAILED' | 'UNCONFIRMED',
    input: { readonly now: Date; readonly days: AutoDeleteDays; readonly warnHours: number },
    tx: TransactionScope,
  ): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    // Keep the original warning lead as a floor. A resend is never delivery evidence.
    const rows = await this.rows(
      tx,
      sql`
      WITH eligible AS (
        SELECT r.id, r.service_id, r.customer_id, r.tenant_id,
               GREATEST(r.delete_after - r.warned_at, make_interval(hours => ${input.warnHours}::int)) AS lead
        FROM service_auto_delete_runs r
        JOIN services s ON s.tenant_id = r.tenant_id AND s.id = r.service_id
          AND s.customer_id = r.customer_id AND s.panel_id = r.panel_id
        WHERE r.tenant_id = ${tenantId} AND r.id = ${runId} AND r.state = 'SCHEDULED'
          AND r.warned_at IS NOT NULL AND ${SAME_CYCLE} AND ${NOT_BLOCKED}
          AND ${daysOf(sql.raw('r.cause'), input.days)} > 0
          AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tenant_id = r.tenant_id
            AND a.entity_type = 'Service' AND a.entity_id = r.service_id::text
            AND a.action = 'service.auto_delete.warning_requeued'
            AND a.after ->> 'runId' = r.id::text AND a.result = 'SUCCESS')
        FOR UPDATE OF s, r
      ), requeued AS (
        UPDATE customer_notifications n
          SET state = 'PENDING', attempts = 0, resolved_at = NULL, next_attempt_at = ${input.now},
              updated_at = ${input.now}
        FROM eligible e WHERE n.tenant_id = e.tenant_id AND n.subject_id = e.id
          AND n.customer_id = e.customer_id AND n.kind = 'SERVICE_AUTO_DELETE_WARNING'
          AND n.state = ${expected} AND n.send_started_at IS NULL
        RETURNING e.id, e.lead
      )
      UPDATE service_auto_delete_runs r
         SET warned_at = ${input.now}, delete_after = ${input.now}::timestamptz + q.lead,
             updated_at = ${input.now}
       FROM requeued q WHERE r.tenant_id = ${tenantId} AND r.id = q.id
       RETURNING r.service_id`,
    );
    return rows.length === 1 ? String(rows[0]?.['service_id']) : null;
  }

  async stampUnknownClocks(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows(
      tx,
      sql`UPDATE services SET state_since = ${now}
           WHERE tenant_id = ${tenantId}
             AND (NOT auto_delete_legacy OR state = 'SUSPENDED') AND state IN ('EXPIRED', 'SUSPENDED')
             AND state_since IS NULL
             AND id IN (SELECT id FROM services
                         WHERE tenant_id = ${tenantId}
                           AND (NOT auto_delete_legacy OR state = 'SUSPENDED') AND state IN ('EXPIRED', 'SUSPENDED')
                           AND state_since IS NULL
                         ORDER BY id LIMIT ${limit})
         RETURNING id`,
    );
    return rows.length;
  }

  async listToSchedule(
    scope: TenantContext,
    input: { readonly horizon: Date; readonly days: AutoDeleteDays; readonly warn: boolean },
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly AutoDeleteCandidate[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows(
      tx,
      sql`SELECT s.id, s.customer_id, s.panel_id, CASE WHEN d.cause = 'SUSPENDED'
                 THEN 'SUSPENDED' ELSE 'EXPIRED' END AS state,
                 s.provider_username, d.cause, d.days, d.started::text AS cycle_since, d.due_at
            FROM services s
            ${firstDeadline(input.days)}
           WHERE s.tenant_id = ${tenantId} AND (NOT s.auto_delete_legacy OR s.state = 'SUSPENDED')
             AND s.state IN ('ACTIVE', 'EXPIRED', 'SUSPENDED')
             AND d.due_at <= ${input.horizon}
             AND NOT EXISTS (SELECT 1 FROM service_auto_delete_runs r
                              WHERE r.tenant_id = s.tenant_id AND r.service_id = s.id
                                AND r.cycle_since = d.started AND r.state <> 'CANCELLED'
                                AND (r.cause = d.cause OR r.state = 'PLANNED')
                                AND NOT (${input.warn} AND ${UNSENT_WARNING}))
             AND ${NOT_BLOCKED}
           ORDER BY d.due_at, s.id
           LIMIT ${limit}`,
    );
    return rows.map((row) => ({
      serviceId: String(row['id']),
      customerId: String(row['customer_id']) as UserId,
      panelId: String(row['panel_id']),
      cycleState: String(row['state']) as 'EXPIRED' | 'SUSPENDED',
      cycleSince: String(row['cycle_since']),
      cause: String(row['cause']) as AutoDeleteCause,
      days: Number(row['days']),
      serviceLabel: String(row['provider_username']),
      dueAt: dateOf(row['due_at']),
    }));
  }

  async schedule(
    scope: TenantContext,
    input: {
      readonly id: string;
      readonly candidate: AutoDeleteCandidate;
      readonly deleteAfter: Date;
      readonly warnedAt: Date | null;
      readonly now: Date;
    },
    tx: TransactionScope,
  ): Promise<AutoDeleteRun | null> {
    const tenantId = requireTenantId(scope);
    const c = input.candidate;
    // The historical unique key is (tenant, service, instant). If both clocks
    // coincide and the selected policy changes, a still-unplanned run for the
    // other cause must yield its slot. Never reuse its warning as proof.
    const locked = await this.rows(
      tx,
      sql`SELECT 1 FROM services s
      WHERE s.tenant_id = ${tenantId} AND s.id = ${c.serviceId}
        AND s.customer_id = ${c.customerId} AND s.panel_id = ${c.panelId}
        AND s.provider_username = ${c.serviceLabel}
        AND nexa_deletion_clock(s, ${c.cause}) = ${c.cycleSince}::timestamptz
        AND ${NOT_BLOCKED} FOR UPDATE SKIP LOCKED`,
    );
    if (locked.length === 0) return null;
    const retired = await this.rows(
      tx,
      sql`UPDATE service_auto_delete_runs r SET state = 'CANCELLED', updated_at = ${input.now}
      WHERE tenant_id = ${tenantId} AND service_id = ${c.serviceId}
        AND cycle_since = ${c.cycleSince}::timestamptz AND state = 'SCHEDULED'
        AND (cause <> ${c.cause} OR (${input.warnedAt !== null} AND ${UNSENT_WARNING}))
      RETURNING CASE WHEN cause=${c.cause} THEN extract(epoch FROM delete_after-warned_at) ELSE 0 END AS lead`,
    );
    // `cycle_since` is copied in SQL from the row, so the cycle's identity is exact.
    const rows = await this.rows(
      tx,
      sql`INSERT INTO service_auto_delete_runs AS r
            (id, tenant_id, service_id, customer_id, panel_id, cycle_state, cycle_since, cause,
             days, service_label, delete_after, warned_at, state, created_at, updated_at)
          SELECT ${input.id}, s.tenant_id, s.id, s.customer_id, s.panel_id, ${c.cycleState},
                 nexa_deletion_clock(s, ${c.cause}), ${c.cause}, ${c.days}, s.provider_username,
                 greatest(${input.deleteAfter}::timestamptz, ${input.now}::timestamptz +
                   make_interval(secs => ${Number(retired[0]?.['lead'] ?? 0)}::double precision)),
                 ${input.warnedAt}, 'SCHEDULED', ${input.now}, ${input.now}
            FROM services s
           WHERE s.tenant_id = ${tenantId} AND s.id = ${c.serviceId}
             AND nexa_deletion_clock(s, ${c.cause}) = ${c.cycleSince}::timestamptz
             AND s.customer_id = ${c.customerId} AND s.panel_id = ${c.panelId}
             AND s.provider_username = ${c.serviceLabel} AND ${NOT_BLOCKED}
          ON CONFLICT (tenant_id, service_id, cycle_since) WHERE state <> 'CANCELLED' DO NOTHING
          RETURNING ${RUN_COLUMNS}`,
    );
    const row = rows[0];
    return row === undefined ? null : runOf(row);
  }

  /** The deletable cycles' shared predicate, over `service_auto_delete_runs r`. */
  private deletable(
    tenantId: string,
    input: AutoDeleteWarningGate & { readonly days: AutoDeleteDays },
  ): SQL {
    return sql`FROM service_auto_delete_runs r
            JOIN services s
              ON s.tenant_id = r.tenant_id AND s.id = r.service_id
             AND ${SAME_CYCLE}
             AND s.customer_id = r.customer_id AND s.panel_id = r.panel_id
            CROSS JOIN LATERAL (SELECT ${daysOf(sql.raw('r.cause'), input.days)} AS days) d
           WHERE r.tenant_id = ${tenantId}
             AND r.state = 'SCHEDULED'
             AND r.delete_after <= ${input.now}
             AND d.days > 0
             AND r.cycle_since + make_interval(days => d.days) <= ${input.now}
             -- Blocked cycles are left out BEFORE the batch is limited (Codex review of #422):
             -- otherwise a blocked run at the head fills the panel's whole allowance on every
             -- pass and starves the rest. \`plan\` still re-checks under its locks.
             AND ${NOT_BLOCKED}
             -- P0: a warned run only once its warning was accepted and its grace has run.
             AND ${warningVerified(input)}`;
  }

  async deletablePanels(
    scope: TenantContext,
    input: AutoDeleteWarningGate & { readonly days: AutoDeleteDays },
    tx: TransactionScope,
  ): Promise<readonly string[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows(
      tx,
      sql`SELECT DISTINCT r.panel_id ${this.deletable(tenantId, input)} ORDER BY r.panel_id`,
    );
    return rows.map((row) => String(row['panel_id']));
  }

  async lockPanelRate(scope: TenantContext, panelId: string, tx: TransactionScope): Promise<void> {
    const tenantId = requireTenantId(scope);
    await this.rows(
      tx,
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`auto-delete:${tenantId}:${panelId}`}, 0))`,
    );
  }

  async listDeletable(
    scope: TenantContext,
    input: AutoDeleteWarningGate & { readonly days: AutoDeleteDays; readonly panelId: string },
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly AutoDeleteRun[]> {
    const tenantId = requireTenantId(scope);
    /*
     * Judged against the settings NOW, not those it was scheduled under: a day count raised
     * or switched off since the warning holds the deletion back (never brings it forward —
     * `delete_after` is a floor).
     */
    const rows = await this.rows(
      tx,
      sql`SELECT ${RUN_COLUMNS} ${this.deletable(tenantId, input)}
             AND r.panel_id = ${input.panelId}
           ORDER BY r.delete_after, r.id
           LIMIT ${limit}`,
    );
    return rows.map(runOf);
  }

  async stillDeletable(
    scope: TenantContext,
    runId: string,
    gate: AutoDeleteWarningGate & { readonly days: AutoDeleteDays },
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows(
      tx,
      sql`SELECT 1 ${this.deletable(tenantId, gate)} AND r.id = ${runId} LIMIT 1`,
    );
    return rows.length > 0;
  }

  async plannedOnPanelSince(
    scope: TenantContext,
    panelId: string,
    since: Date,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows(
      tx,
      sql`SELECT (SELECT count(*) FROM service_auto_delete_runs
           WHERE tenant_id = ${tenantId} AND panel_id = ${panelId}
             AND state = 'PLANNED' AND planned_at > ${since}) +
            (SELECT count(*) FROM audit_logs a WHERE a.tenant_id=${tenantId}
             AND a.occurred_at > ${since} AND a.action='service.historical_cleanup.authorized'
             AND a.after ->> 'panelId'=${panelId} AND a.result='SUCCESS') AS n`,
    );
    return Number(rows[0]?.['n'] ?? 0);
  }

  async hasAutomaticOrigin(
    scope: TenantContext,
    operation: OperationRecord,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows(
      tx,
      sql`SELECT ${automaticDeleteOrigin(sql`${tenantId}::uuid`, {
        id: sql`${operation.id}::uuid`,
        serviceId: sql`${operation.serviceId}`,
        operationId: sql`${operation.operationId}`,
      })} AS automatic`,
    );
    return row?.['automatic'] === true;
  }

  async hasRemovalReceipt(
    scope: TenantContext,
    operation: OperationRecord,
    tx: TransactionScope,
  ): Promise<boolean> {
    const [row] = await this.rows(
      tx,
      sql`SELECT 1 FROM audit_logs a WHERE a.tenant_id=${requireTenantId(scope)}
        AND a.entity_type='Service' AND a.entity_id=${operation.serviceId}
        AND a.action='service.auto_delete.acknowledged' AND a.result='SUCCESS'
        AND a.actor_type='SYSTEM_JOB' AND a.actor_id='provisioner'
        AND a.after ->> 'operationId' = ${operation.id}
        AND a.after ->> 'attempt' = ${String(operation.attempts)}
        AND a.occurred_at >= ${operation.callStartedAt} LIMIT 1`,
    );
    return row !== undefined;
  }

  async hasDispatchTarget(
    scope: TenantContext,
    operation: OperationRecord,
    fingerprint: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (operation.callStartedAt === null) return false;
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows(
      tx,
      sql`SELECT EXISTS (
        SELECT 1 FROM audit_logs a
         WHERE a.tenant_id = ${tenantId} AND a.entity_type = 'Service'
           AND a.entity_id = ${operation.serviceId} AND a.action = 'service.auto_delete.dispatch'
           AND a.actor_type = 'SYSTEM_JOB' AND a.actor_id = 'provisioner' AND a.result = 'SUCCESS'
           AND a.after ->> 'operationId' = ${operation.id}
           AND a.after ->> 'callStartedAt' = ${operation.callStartedAt.toISOString()}
           AND a.after ->> 'targetFingerprint' = ${fingerprint}
      ) AS matched`,
    );
    return row?.['matched'] === true;
  }

  async executionFacts(
    scope: TenantContext,
    operation: OperationRecord,
    input: { readonly now: Date; readonly days: AutoDeleteDays },
    tx: TransactionScope,
  ): Promise<AutoDeleteExecutionFacts | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows(
      tx,
      sql`SELECT r.id AS run_id, r.state AS run_state, r.customer_id AS run_customer_id,
                 r.service_id, s.customer_id AS service_customer_id,
                 (s.panel_id = r.panel_id AND r.panel_id = ${operation.panelId}) AS same_panel,
                 (${SAME_CYCLE}) AS same_cycle,
                 (d.days > 0 AND r.delete_after <= ${input.now}
                   AND r.cycle_since + make_interval(days => d.days) <= ${input.now}) AS due,
                 (${notBlocked(operation.id)}) AS unblocked,
                 r.warned_at, r.delete_after, ${noWarningExplicit()} AS no_warning_explicit,
                 w.state AS warning_state, w.customer_id AS warning_customer_id,
                 w.resolved_at AS warning_resolved_at
            FROM service_auto_delete_runs r
            LEFT JOIN services s ON s.tenant_id = r.tenant_id AND s.id = r.service_id
            CROSS JOIN LATERAL (SELECT ${daysOf(sql.raw('r.cause'), input.days)} AS days) d
            LEFT JOIN customer_notifications w
                   ON w.tenant_id = r.tenant_id AND w.kind = 'SERVICE_AUTO_DELETE_WARNING'
                  AND w.subject_id = r.id AND w.customer_id = r.customer_id
           WHERE r.tenant_id = ${tenantId} AND r.operation_id = ${operation.id}
           LIMIT 2`,
    );
    const [row] = rows;
    if (
      rows.length !== 1 ||
      row?.['service_id'] !== operation.serviceId ||
      row['same_panel'] !== true ||
      row['service_customer_id'] === null
    )
      return null;
    const runId = String(row['run_id']);
    if (
      operation.operationId !==
      operationIdFor('provider', `${operation.serviceId}:TERMINATE:auto-delete:${runId}`)
    ) {
      return null;
    }
    const optionalDate = (value: unknown): Date | null =>
      value === null || value === undefined ? null : dateOf(value);
    return {
      runId,
      runState: String(row['run_state']) as AutoDeleteRunState,
      runCustomerId: String(row['run_customer_id']),
      serviceId: String(row['service_id']),
      serviceCustomerId: String(row['service_customer_id']),
      sameCycle: row['same_cycle'] === true,
      due: row['due'] === true,
      unblocked: row['unblocked'] === true,
      warnedAt: optionalDate(row['warned_at']),
      noWarningExplicit: row['no_warning_explicit'] === true,
      deleteAfter: dateOf(row['delete_after']),
      warning:
        row['warning_state'] === null || row['warning_state'] === undefined
          ? null
          : {
              state: String(row['warning_state']),
              customerId: String(row['warning_customer_id']),
              resolvedAt: optionalDate(row['warning_resolved_at']),
            },
    };
  }

  async isBlocked(scope: TenantContext, serviceId: string, tx: TransactionScope): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows(
      tx,
      sql`SELECT 1 FROM services s
           WHERE s.tenant_id = ${tenantId} AND s.id = ${serviceId} AND ${NOT_BLOCKED}`,
    );
    return rows.length === 0;
  }

  async markPlanned(
    scope: TenantContext,
    input: { readonly runId: string; readonly operationId: string; readonly now: Date },
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.rows(
      tx,
      sql`UPDATE service_auto_delete_runs
             SET state = 'PLANNED', operation_id = ${input.operationId},
                 planned_at = ${input.now}, updated_at = ${input.now}
           WHERE tenant_id = ${tenantId} AND id = ${input.runId} AND state = 'SCHEDULED'
         RETURNING id`,
    );
    return rows.length === 1;
  }

  async noticeFacts(
    scope: TenantContext,
    runId: string,
  ): Promise<{
    readonly serviceId: string;
    readonly serviceLabel: string;
    readonly deleteAfter: Date;
  } | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows(
      undefined,
      sql`SELECT service_id, service_label, delete_after FROM service_auto_delete_runs
           WHERE tenant_id = ${tenantId} AND id = ${runId}`,
    );
    if (row === undefined) return null;
    return {
      serviceId: String(row['service_id']),
      serviceLabel: String(row['service_label']),
      deleteAfter: dateOf(row['delete_after']),
    };
  }

  async preview(
    scope: TenantContext,
    input: {
      readonly now: Date;
      readonly windowEnd: Date;
      readonly days: AutoDeleteDays;
      readonly warnHours: number;
    },
  ): Promise<AutoDeletePreviewCounts> {
    const tenantId = requireTenantId(scope);
    const eligible = sql`(${NOT_BLOCKED} AND (r.id IS NULL OR (
      s.customer_id = r.customer_id AND s.panel_id = r.panel_id
      AND ${warningVerified({ now: input.windowEnd, warnHours: input.warnHours })}
    )))`;
    const rows = await this.rows(
      undefined,
      sql`SELECT d.cause, count(*) FILTER (WHERE ${eligible})::int AS n,
                 count(*) FILTER (WHERE r.id IS NOT NULL AND NOT ${eligible})::int AS held
            FROM services s
            ${firstDeadline(input.days)}
            LEFT JOIN service_auto_delete_runs r
              ON r.tenant_id = s.tenant_id AND r.service_id = s.id
             AND r.cycle_since = d.started AND r.state <> 'CANCELLED'
             AND (r.cause = d.cause OR r.state = 'PLANNED')
           WHERE s.tenant_id = ${tenantId} AND (NOT s.auto_delete_legacy OR s.state = 'SUSPENDED')
             AND s.state IN ('ACTIVE', 'EXPIRED', 'SUSPENDED')
             -- An ACTIVE service can only have a traffic deadline. Discard
             -- rows with no observation before the three lateral clock calls.
             -- The clock still decides the cause, start, order and ties.
             AND (s.state <> 'ACTIVE' OR s.traffic_exhausted_observed_at IS NOT NULL)
             AND (r.id IS NULL OR r.state = 'SCHEDULED')
             AND GREATEST(
                   d.due_at,
                   COALESCE(r.delete_after, ${input.now}::timestamptz
                                            + make_interval(hours => ${input.warnHours}::int))
                 ) <= ${input.windowEnd}
           GROUP BY d.cause`,
    );
    const count = (cause: AutoDeleteCause): number =>
      Number(rows.find((row) => row['cause'] === cause)?.['n'] ?? 0);
    return {
      traffic: count('TRAFFIC'),
      time: count('TIME'),
      suspended: count('SUSPENDED'),
      held: rows.reduce((total, row) => total + Number(row['held']), 0),
    };
  }
}
