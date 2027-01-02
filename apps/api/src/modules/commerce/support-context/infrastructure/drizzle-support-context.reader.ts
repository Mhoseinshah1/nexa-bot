import { serviceDisplayStatus } from '../../provisioning/domain/service-display-status.js';
import type { ServiceState } from '@nexa/contracts';
import type { ActiveRule } from '../domain/instruction-rules.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import { PAYMENT_GATEWAY_DESCRIPTORS, PAYMENT_GATEWAY_PROVIDERS } from '@nexa/contracts';
import {
  RECENT_RESOLUTION_MS,
  relevantIncidents,
  type IncidentInputs,
} from '../domain/incident-evidence.js';
import { and, desc, eq, gte, ne, sql, type SQL } from 'drizzle-orm';
import type {
  CurrencyCode,
  OrderPurpose,
  OrderState,
  PaymentGatewayProvider,
  PaymentMethod,
  PaymentState,
  ScopeContext,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  customers,
  orders,
  payments,
  services,
} from '../../../../infrastructure/persistence/schema.js';
import { paymentOpsQueueCondition } from '../../payments/infrastructure/payment-ops-queue-sql.js';
import { serviceTitleSql } from '../../provisioning/infrastructure/service-title-sql.js';
import type {
  SupportContextReader,
  SupportIncidentFact,
  SupportOrderFact,
  SupportServiceCardFact,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * Whether a payment is «under review» (ADR-0034 §4): its recorded outcome is ambiguous, or
 * a human or a provider has still to decide it. Built ONLY from the Payment Operations
 * Center's own queue predicates (`paymentOpsQueueCondition`), never a second calculation:
 *
 *  - the `UNKNOWN` queue — the external side may or may not have taken money;
 *  - the `PENDING` queue AND a signal that it is waiting on someone: the customer said
 *    they paid (`customer_signalled_at`) or a provider review is open
 *    (`provider_review_started_at`). A PENDING payment nobody has acted on is just unpaid;
 *  - the `PARTIAL` or `LATE_COMPLETION` queue on a payment that is not CONFIRMED and is
 *    not in the `REFUND_RELATED` queue — money arrived that settled nothing, and no refund
 *    has been started for it yet: an operator decides (`OQ-TB-12`).
 */
export function underReviewCondition(): SQL {
  return sql`(
    ${paymentOpsQueueCondition('UNKNOWN')}
    OR (${paymentOpsQueueCondition('PENDING')}
        AND (${payments.customerSignalledAt} IS NOT NULL
             OR ${payments.providerReviewStartedAt} IS NOT NULL))
    OR ((${paymentOpsQueueCondition('PARTIAL')} OR ${paymentOpsQueueCondition('LATE_COMPLETION')})
        AND ${payments.state} <> 'CONFIRMED'
        AND NOT ${paymentOpsQueueCondition('REFUND_RELATED')})
  )`;
}

/** The newest usage reading an account answer may rely on. */
const ACCOUNT_USAGE_MAX_AGE_MS = 6 * 3600_000;

/**
 * TB3's customer-scoped reads, in PostgreSQL. One statement each; the tenant AND the
 * customer in every WHERE; newest first; bounded. Each SELECT names its columns, so a
 * Payment references are kept in a memory-only reader for provider egress redaction.
 * Notes, order quotes and discount codes are never fetched here.
 */
@ScopeBound()
export class DrizzleSupportContextReader implements SupportContextReader {
  constructor(private readonly db: Database) {}

  async recentOrders(
    scope: TenantContext,
    customerId: UserId,
    limit: number,
  ): Promise<readonly SupportOrderFact[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select({
        id: orders.id,
        state: orders.state,
        purpose: orders.purpose,
        title: orders.lineTitle,
        totalMinor: orders.totalAmount,
        currency: orders.currency,
        createdAt: orders.createdAt,
        settledAt: orders.settledAt,
        expiresAt: orders.expiresAt,
      })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.businessDomain, 'VPN'),
          eq(orders.customerId, customerId),
          // A DRAFT is a quote nobody confirmed (`OQ-TB-13`).
          ne(orders.state, 'DRAFT'),
        ),
      )
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(Math.max(1, limit));
    return rows.map((row) => ({
      ...row,
      state: row.state as OrderState,
      purpose: row.purpose as OrderPurpose,
      currency: row.currency as CurrencyCode,
    }));
  }

  /**
   * L4 — whether ANY of the customer's services is UNRECONCILED, not only the page the payload
   * shows: the same predicate as `autoGuardFlags`. One EXISTS.
   */
  async anyUnreconciledService(
    scope: TenantContext,
    customerId: UserId,
    since?: Date,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const recent = since === undefined ? sql`` : sql`AND ${services.createdAt} >= ${since}`;
    const result = await this.db.execute(sql`SELECT EXISTS (
          SELECT 1 FROM ${services}
           WHERE ${services.tenantId} = ${tenantId}
             AND ${services.customerId} = ${customerId}
             AND ${services.state} = 'UNRECONCILED' ${recent}) AS unreconciled`);
    return (result.rows[0] as { unreconciled?: boolean } | undefined)?.unreconciled === true;
  }

  /**
   * TB7 (substitute review of PR #202, finding 1) — the four flags the automatic-reply guards
   * decide on, read again INSIDE the transaction that enqueues the reply, so a guard never
   * decides on facts that changed during the provider call. The same predicates as the payload's
   * flags (`underReviewCondition`, a service `UNRECONCILED`, a `BLOCKED` customer), but over ALL
   * of the customer's services rather than a page of them: broader is the fail-closed direction.
   */
  async autoGuardFlags(
    scope: ScopeContext,
    customerId: string | null,
    tx?: unknown,
    /**
     * Phase 4 PR-1: payments under review and unreconciled services count only from `since`
     * (`SUPPORT_AI_UNDER_REVIEW_WINDOW_DAYS`); a service the reply cites (`serviceLabels`, its
     * panel username) counts whatever its age. Absent: every one, as before.
     */
    scoping?: { readonly since: Date; readonly serviceLabels: readonly string[] },
    lockCustomer = false,
  ): Promise<{
    readonly identityLinked: boolean;
    readonly customerBlocked: boolean;
    readonly hasUnderReviewPayment: boolean;
    readonly hasUnreconciledService: boolean;
    readonly unreconciledCited: boolean;
  }> {
    const none = {
      identityLinked: false,
      customerBlocked: false,
      hasUnderReviewPayment: false,
      hasUnreconciledService: false,
      unreconciledCited: false,
    };
    if (customerId === null || (lockCustomer && tx === undefined)) return none;
    const tenantId = requireTenantId(scope);
    const executor: Executor = (tx as TransactionScope | undefined)?.tx ?? this.db;
    const query = executor
      .select({
        status: customers.status,
        underReview: sql<boolean>`EXISTS (
          SELECT 1 FROM ${payments}
           WHERE ${payments.tenantId} = ${tenantId}
             AND ${payments.businessDomain} = 'VPN'
             AND ${payments.customerId} = ${customerId}
             ${scoping === undefined ? sql`` : sql`AND ${payments.createdAt} >= ${scoping.since}`}
             AND ${underReviewCondition()})`,
        unreconciled: sql<boolean>`EXISTS (
          SELECT 1 FROM ${services}
           WHERE ${services.tenantId} = ${tenantId}
             AND ${services.customerId} = ${customerId}
             ${scoping === undefined ? sql`` : sql`AND ${services.createdAt} >= ${scoping.since}`}
             AND ${services.state} = 'UNRECONCILED')`,
        cited: sql<boolean>`EXISTS (
          SELECT 1 FROM ${services}
           WHERE ${services.tenantId} = ${tenantId}
             AND ${services.customerId} = ${customerId}
             AND ${services.state} = 'UNRECONCILED'
             AND ${services.providerUsername} = ANY(${sql.param([...(scoping?.serviceLabels ?? [])])}::text[]))`,
      })
      .from(customers)
      .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)));
    // Pin membership through the send stamp. FOR UPDATE excludes new service references;
    // SKIP LOCKED refuses an ongoing customer writer without reversing a commerce lock.
    const [row] = await (lockCustomer
      ? query.for('update', { of: customers, skipLocked: true })
      : query);
    if (row === undefined) return none;
    return {
      identityLinked: true,
      customerBlocked: row.status === 'BLOCKED',
      hasUnderReviewPayment: row.underReview === true,
      hasUnreconciledService: row.unreconciled === true,
      unreconciledCited: row.cited === true,
    };
  }

  async recentPayments(
    scope: TenantContext,
    customerId: UserId,
    limit: number,
    reviewSince?: Date,
  ): ReturnType<SupportContextReader['recentPayments']> {
    const tenantId = requireTenantId(scope);
    const underReview = underReviewCondition();
    const owned = and(
      eq(payments.tenantId, tenantId),
      eq(payments.businessDomain, 'VPN'),
      eq(payments.customerId, customerId),
    );
    const recent = this.db
      .select({
        id: payments.id,
        code: payments.code,
        reference: payments.reference,
        externalReference: payments.externalReference,
        amountMinor: payments.amount,
        currency: payments.currency,
        method: payments.method,
        gatewayProvider: payments.gatewayProvider,
        state: payments.state,
        createdAt: payments.createdAt,
        confirmedAt: payments.confirmedAt,
        underReview: sql<boolean>`${underReview}`,
      })
      .from(payments)
      .where(owned)
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(Math.max(1, limit));
    /*
     * The flag is over EVERY VPN payment of the customer, not only the five returned, so an
     * older payment still under review keeps it a hard handoff topic. Its own statement,
     * `LIMIT 1` over the same predicate: it stops at the first match instead of evaluating
     * the correlated queue subqueries for every payment the customer ever made.
     */
    const flagged = this.db
      .select({ one: sql<number>`1` })
      .from(payments)
      .where(
        and(
          owned,
          underReview,
          reviewSince === undefined ? undefined : gte(payments.createdAt, reviewSince),
        ),
      )
      .limit(1);
    const [rows, anyRows] = await Promise.all([recent, flagged]);
    const privateReferences = rows.flatMap(({ code, reference, externalReference }) =>
      [code, reference, externalReference].filter((value): value is string => value !== null),
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        amountMinor: row.amountMinor,
        currency: row.currency as CurrencyCode,
        method: row.method as PaymentMethod,
        gatewayProvider: row.gatewayProvider as PaymentGatewayProvider | null,
        state: row.state as PaymentState,
        underReview: row.underReview === true,
        createdAt: row.createdAt,
        confirmedAt: row.confirmedAt,
      })),
      anyUnderReview: anyRows.length > 0,
      ...(privateReferences.length === 0 ? {} : { protectedValues: () => privateReferences }),
    };
  }

  async activeIncidentNotices(
    scope: TenantContext,
    customerId: UserId,
    limit: number,
  ): Promise<readonly SupportIncidentFact[]> {
    const now = new Date();
    const evidence = await this.incidentEvidence(scope, customerId, now);
    const active = {
      ...evidence,
      incidents: evidence.incidents.filter((row) => row.resolved === null),
    };
    return relevantIncidents(active, '', now, limit).facts.map((row) => ({
      customerMessage: row.message,
      startedAt: new Date(row.start),
      scheduledEndAt: row.end ? new Date(row.end) : null,
    }));
  }

  /** Rules in force for a store, for a peer whose account is not linked. */
  async activeRules(scope: TenantContext, now: Date, tx?: unknown): Promise<readonly ActiveRule[]> {
    const tenantId = requireTenantId(scope);
    const executor: Executor = (tx as TransactionScope | undefined)?.tx ?? this.db;
    const result = await executor.execute(sql`
      SELECT r.id,r.version,r.kind,r.body,r.terms,r.scope,r.incident_id AS "incidentId",
             r.lifetime='PERMANENT' AS permanent,to_json(r.created_at)#>>'{}' AS "createdAt"
        FROM support_instructions r LEFT JOIN incidents i ON i.tenant_id=r.tenant_id AND i.id=r.incident_id
       WHERE r.tenant_id=${tenantId} AND r.state='ACTIVE' AND (r.expires_at IS NULL OR r.expires_at>${now})
         AND (r.incident_id IS NULL OR i.status='ACTIVE')
       ORDER BY r.created_at DESC,r.id LIMIT 200`);
    return result.rows as unknown as ActiveRule[];
  }

  async incidentEvidence(
    scope: TenantContext,
    customerId: UserId,
    now: Date,
    tx?: unknown,
  ): Promise<IncidentInputs> {
    const tenantId = requireTenantId(scope);
    const executor: Executor = (tx as TransactionScope | undefined)?.tx ?? this.db;
    // A separate statement after this lock sees an incident that committed during the wait.
    if (tx !== undefined)
      await executor.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtextextended('incident:' || ${tenantId}::text,0))`,
      );
    const result = await executor.execute(sql`
      WITH notices AS MATERIALIZED (
        SELECT i.id,i.version,i.customer_message AS message,i.started_at AS start,
               i.scheduled_end_at AS "end", i.resolved_at AS resolved,i.updated_at AS updated,
               i.support_audience AS audience,
               coalesce((SELECT jsonb_agg(jsonb_build_object('kind',t.kind,'ref',t.ref) ORDER BY t.kind,t.ref)
                           FROM incident_targets t WHERE t.tenant_id=i.tenant_id AND t.incident_id=i.id),'[]') AS targets
        FROM incidents i WHERE i.tenant_id=${tenantId} AND i.customer_message IS NOT NULL AND i.started_at IS NOT NULL
          AND (i.status='ACTIVE' OR (i.status='RESOLVED' AND i.resolved_at>${new Date(now.getTime() - RECENT_RESOLUTION_MS)} AND i.resolved_at<=${now}))
      ), rules AS MATERIALIZED (
        SELECT r.id,r.version,r.kind,r.body,r.terms,r.scope,r.incident_id AS "incidentId",
               r.lifetime='PERMANENT' AS permanent,r.created_at AS "createdAt"
        FROM support_instructions r LEFT JOIN incidents i ON i.tenant_id=r.tenant_id AND i.id=r.incident_id
        WHERE r.tenant_id=${tenantId} AND r.state='ACTIVE' AND (r.expires_at IS NULL OR r.expires_at>${now})
          AND (r.incident_id IS NULL OR i.status='ACTIVE')
        ORDER BY r.created_at DESC,r.id LIMIT 200
      )
      SELECT (SELECT jsonb_agg(n ORDER BY (n.resolved IS NULL) DESC,coalesce(n.resolved,n.start) DESC,n.id) FROM notices n) AS incidents,
      (SELECT jsonb_agg(r ORDER BY r."createdAt" DESC,r.id) FROM rules r) AS rules,
      CASE WHEN EXISTS (SELECT 1 FROM notices) OR EXISTS (SELECT 1 FROM rules WHERE jsonb_array_length(scope->'targets')>0) THEN (
        SELECT jsonb_agg(jsonb_build_object('id',s.id,'panel',s.panel_id,'product',s.product_id,
            'name',lower(s.provider_username),'state',s.state,'expires',s.expires_at,
            'limit',s.traffic_limit_bytes::text,'used',s.traffic_used_bytes::text,'synced',s.usage_synced_at,'location',loc.id,'label',coalesce(loc.label,s.location_label,p.service_location_label,''))
            ORDER BY s.id)
        FROM services s
        LEFT JOIN products p ON p.tenant_id=s.tenant_id AND p.id=s.product_id
        LEFT JOIN LATERAL (
          SELECT l.id,l.label FROM service_locations l
          WHERE l.tenant_id=s.tenant_id AND l.panel_id=s.panel_id
            AND (l.product_id=s.product_id OR l.product_id IS NULL)
            AND ((s.location_key IS NULL AND l.is_initial) OR l.location_key=s.location_key)
          ORDER BY (l.product_id IS NOT NULL) DESC,l.id LIMIT 1
        ) loc ON true
        WHERE s.tenant_id=${tenantId} AND s.customer_id=${customerId} AND s.state IN ('ACTIVE','SUSPENDED','EXPIRED')
      ) END AS services,
      CASE WHEN EXISTS (SELECT 1 FROM notices WHERE targets @> '[{"kind":"GATEWAY"}]') THEN (
         SELECT jsonb_agg(jsonb_build_array(p.gateway_provider,p.method,p.code,o.code) ORDER BY p.id)
         FROM payments p JOIN payment_gateways g ON g.tenant_id=p.tenant_id AND g.provider=p.gateway_provider
         LEFT JOIN orders o ON o.tenant_id=p.tenant_id AND o.id=p.order_id AND o.customer_id=p.customer_id
         WHERE p.tenant_id=${tenantId} AND p.customer_id=${customerId} AND p.business_domain='VPN'
           AND p.archived_at IS NULL AND p.state IN ('PENDING','UNKNOWN')
           AND (p.order_id IS NULL OR o.id IS NOT NULL)
      ) END AS routes`);
    const row = result.rows[0] as unknown as Omit<IncidentInputs, 'services'> & {
      services:
        | (IncidentInputs['services'][number] & {
            name: string | null;
            state: ServiceState;
            expires: string | null;
            limit: string;
            used: string;
            synced: string | null;
          })[]
        | null;
      routes: [PaymentGatewayProvider, string, string, string | null][] | null;
    };
    const gateways = (row.routes ?? [])
      .filter(
        ([g, m]) =>
          PAYMENT_GATEWAY_PROVIDERS.includes(g) && PAYMENT_GATEWAY_DESCRIPTORS[g].settlesVia === m,
      )
      .map(([provider, , code, order]) => ({ provider, code, order }));
    const services = (row.services ?? []).map(
      ({ name, state, expires, limit, used, synced, ...s }) => {
        const synchronised = synced === null ? null : new Date(synced);
        const status = serviceDisplayStatus({
          state,
          expiresAt: expires === null ? null : new Date(expires),
          trafficLimitBytes: BigInt(limit),
          trafficUsedBytes: BigInt(used),
          // An old reading proves nothing about now, so it can never say «تمام شده».
          usageSyncedAt:
            synchronised !== null &&
            now.getTime() - synchronised.getTime() <= ACCOUNT_USAGE_MAX_AGE_MS &&
            synchronised.getTime() <= now.getTime()
              ? synchronised
              : null,
          now,
        });
        return {
          ...s,
          ...(name ? { selector: hashRequest({ tenantId, customerId, name }) } : {}),
          ...(status === 'EXPIRED' || status === 'EXHAUSTED' ? { account: status } : {}),
          ...(state === 'EXPIRED' ? { ended: true } : {}),
        };
      },
    );
    return { incidents: row.incidents ?? [], services, gateways, rules: row.rules ?? [] };
  }

  async serviceCardFacts(
    scope: TenantContext,
    customerId: UserId,
    refs: readonly { readonly orderId: string; readonly productId: string | null }[],
  ): Promise<readonly SupportServiceCardFact[]> {
    if (refs.length === 0) return [];
    const tenantId = requireTenantId(scope);
    const result = await this.db.execute(sql`
      SELECT u.ord, ${serviceTitleSql} AS line_title, p.service_location_label
        FROM unnest(${sql.param(refs.map((ref) => ref.orderId))}::uuid[],
                    ${sql.param(refs.map((ref) => ref.productId))}::uuid[])
             WITH ORDINALITY AS u(order_id, product_id, ord)
        LEFT JOIN orders o
          ON o.tenant_id = ${tenantId} AND o.customer_id = ${customerId} AND o.id = u.order_id
          AND o.business_domain = 'VPN'
        LEFT JOIN services s
          ON s.tenant_id = o.tenant_id AND s.order_id = o.id AND s.customer_id = o.customer_id
        LEFT JOIN products p
          ON p.tenant_id = ${tenantId} AND p.id = u.product_id
       ORDER BY u.ord`);
    const rows = result.rows as {
      line_title: string | null;
      service_location_label: string | null;
    }[];
    return rows.map((row) => ({
      title: row.line_title,
      productLocationLabel: row.service_location_label,
    }));
  }
}
