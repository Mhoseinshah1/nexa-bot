import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  providerUsernameLookupSchema,
  isSystemContext,
  SERVICE_REFUND_REQUEST_ACTIVE_STATES,
  SERVICE_TERMINAL_STATES,
  UNLIMITED_TRAFFIC_BYTES,
  type ListSearchTerm,
  type ListTotal,
} from '@nexa/contracts';
import type {
  OrderId,
  PanelId,
  ProductId,
  ProviderLastSeen,
  RecordSource,
  ServiceDeliveryState,
  ServiceExpiryCause,
  ServiceLastSeenState,
  ServiceState,
  TenantContext,
  SystemContext,
  UserId,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { boundedLastSeen } from '../domain/last-seen.js';
import { serviceTitleSql } from './service-title-sql.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  customers,
  orders,
  panels,
  provisioningOperations,
  serviceRefundRequests,
  services,
} from '../../../../infrastructure/persistence/schema.js';
import { listTotal } from '../../../../infrastructure/persistence/list-total.js';
import {
  customerIdsWithTelegramId,
  customerIdsWithUsernamePrefix,
  orPublicCode,
  readCustomerIdentities,
} from '../../../../infrastructure/persistence/list-search.js';
import type {
  ProvisionOutcome,
  ServiceCursor,
  ServiceCustomerIdentity,
  ServiceDraft,
  ServicePage,
  ServiceRecord,
  ServiceRepository,
  ServiceSearch,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * The advisory-lock CLASS for `lockLifecycle` ("SL"): a refund request's deletion and a paid
 * commercial action serialise on it, per service. Distinct from every other class in use.
 */
export const SERVICE_LIFECYCLE_LOCK_CLASS = 0x534c;

type Row = typeof services.$inferSelect;

/**
 * WP19 (T5): a service whose customer refund request COMPLETED was paid back and deleted
 * at the customer's own request, and leaves the customer's view entirely — the list, the
 * count, the search and the detail. Only the customer's: the operator's queries and every
 * lane that works on services keep seeing it, because it is still a row with a history.
 *
 * `NOT EXISTS` over the request table's own `(tenant, service)` lookup, so a service with
 * no request — nearly all of them — costs one index probe.
 */
function notRefundedAway(): SQL {
  return sql`NOT EXISTS (
    SELECT 1 FROM ${serviceRefundRequests}
    WHERE ${serviceRefundRequests.tenantId} = ${services.tenantId}
      AND ${serviceRefundRequests.serviceId} = ${services.id}
      AND ${serviceRefundRequests.state} = 'COMPLETED'
  )`;
}

function customerServiceMatches(query: string): SQL {
  const escaped = query.replace(/[\\%_]/gu, (character) => `\\${character}`);
  return sql`(
    lower(${services.providerUsername}) LIKE ${`${escaped.toLowerCase()}%`} ESCAPE '\\'
    OR ${services.customerNote} ILIKE ${`%${escaped}%`} ESCAPE '\\'
  )`;
}

/**
 * FIX-10 (batch 2026-10-10): what the customer's "my services" LIST shows — the page, its
 * count (so `page/pages` agrees with the pages) and the search. A service ended for good
 * (`TERMINATED`, the one `SERVICE_TERMINAL_STATES` member) used to stay behind as a broken
 * «حذف شده» row after an operator deleted it; it now leaves the list as a refunded-away one
 * does.
 *
 * Only `TERMINATED`, and that is the whole rule. A service reaches it only AFTER the
 * provider's outcome is known — a delete that succeeded (or found nothing), a terminate with
 * no create provenance, or an undeliverable order's refund — never on a terminate whose
 * answer was lost: that operation is UNKNOWN and the service keeps the state it had, so it
 * stays listed. `UNRECONCILED` stays listed too: a READ decides it, and the customer may be
 * holding the account. Nothing is deleted: `findForCustomer` still answers the card by id
 * (an old `sv:` button), and the operator's queries and the support context still see it.
 */
function listedForCustomer(): SQL {
  /*
   * R4 A2: and not MISSING on its panel. A service a live check found gone from its panel
   * leaves the customer's list, its count and its pages together — the same one predicate —
   * and comes back by itself when a read finds the account again (`recordUsage` clears the
   * flag). The card still answers by id (an old message, a deep link), with the not-found
   * notice; the operator's queries and the support context still see it.
   */
  return sql`${ne(services.state, 'TERMINATED')} AND ${services.missingOnPanelAt} IS NULL AND ${notRefundedAway()}`;
}

/**
 * The instant the operator's services list pages by (Track 3 §3): the ORIGINAL purchase.
 *
 * ONE spelling, used by the ORDER BY, the keyset comparison and the cursor's text — and
 * matched character for character by the three `services_*_started_page_idx` online indexes,
 * because the planner matches an index EXPRESSION to the query's expression, not to what it
 * means. A second spelling (`coalesce` over a cast, the columns swapped) is a sequential scan
 * and a sort of every service on every page.
 */
const SERVICE_STARTED_AT = sql`COALESCE(${services.originalStartedAt}, ${services.createdAt})`;

/*
 * The list's tabs, derived from the state machine's terminal list. The predicate is written as
 * the same LITERAL `services_tenant_live_started_page_idx` is partial on (`state <> 'TERMINATED'`),
 * so the planner can prove the query implies the index's predicate from the statement text alone,
 * whatever plan caching a driver does; `services-started-plan.test.ts` asserts the index is taken.
 * This line fails to compile the day `SERVICE_TERMINAL_STATES` stops being exactly `TERMINATED`,
 * so the literal and the machine cannot disagree quietly.
 */
const TERMINAL_IS_TERMINATED: readonly ['TERMINATED'] = SERVICE_TERMINAL_STATES;
void TERMINAL_IS_TERMINATED;

function lifecycleCondition(lifecycle: 'LIVE' | 'ENDED'): SQL {
  return lifecycle === 'LIVE'
    ? sql`${services.state} <> 'TERMINATED'`
    : sql`${services.state} = 'TERMINATED'`;
}

function toRecord(row: Row): ServiceRecord {
  return {
    id: row.id,
    code: row.code,
    tenantId: row.tenantId,
    source: row.source as RecordSource,
    customerId: row.customerId as UserId,
    orderId: row.orderId as OrderId,
    panelId: row.panelId as PanelId,
    productId: row.productId as ProductId | null,
    isTrial: row.isTrial && row.trialConversionOrderId === null,
    trialConversionOrderId: row.trialConversionOrderId as OrderId | null,
    state: row.state as ServiceState,
    stateSince: row.stateSince,
    providerUsername: row.providerUsername,
    subscriptionRef: row.subscriptionRef,
    providerClientId: row.providerClientId,
    providerUserId: row.providerUserId,
    subscriptionUrl: row.subscriptionUrl,
    expiresAt: row.expiresAt,
    trafficLimitBytes: row.trafficLimitBytes,
    trafficUsedBytes: row.trafficUsedBytes,
    deviceLimit: row.deviceLimit,
    locationKey: row.locationKey,
    locationLabel: row.locationLabel,
    usageSyncedAt: row.usageSyncedAt,
    missingOnPanelAt: row.missingOnPanelAt,
    deliveryState: row.deliveryState as ServiceDeliveryState,
    deliveryAttempts: row.deliveryAttempts,
    deliveredAt: row.deliveredAt,
    deliveryNextAttemptAt: row.deliveryNextAttemptAt,
    deliverySendStartedAt: row.deliverySendStartedAt,
    provisionedAt: row.provisionedAt,
    terminatedAt: row.terminatedAt,
    lastSeenAt: row.lastSeenAt,
    lastSeenState: row.lastSeenState as ServiceLastSeenState | null,
    customerNote: row.customerNote,
    originalStartedAt: row.originalStartedAt ?? row.createdAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Services, in PostgreSQL.
 *
 * Every query carries `eq(services.tenantId, …)`, primary-key lookups included, for
 * the reason every other repository here states: a lookup without the tenant returns
 * another tenant's row and leaves the caller holding something it should never have
 * seen. On this table that row is a subscription URL, which is a bearer capability.
 */
/**
 * Let a commercial operation already underway record its outcome before the expiry
 * sweep moves the service.
 */
const NO_PAID_ACTION_WAITING = sql`NOT EXISTS (
  SELECT 1 FROM provisioning_operations waiting
   WHERE waiting.tenant_id = ${services.tenantId}
     AND waiting.service_id = ${services.id}
     AND waiting.type IN ('RENEW', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME', 'ADD_DEVICES', 'CHANGE_LOCATION')
     -- A FREE location change is no paid action (Codex review #2 on PR #101): it has no
     -- order, and one left waiting must not hold a service past its expiry.
     AND (waiting.type <> 'CHANGE_LOCATION' OR waiting.order_id IS NOT NULL)
     AND waiting.state IN ('PLANNED', 'IN_FLIGHT')
)`;

/**
 * NEXA-OWNER-BATCH-1 PR-3: why a service expires, from data it already has — its traffic used
 * had reached a FINITE limit (a read usage, `UNLIMITED_TRAFFIC_BYTES` = 0 is no limit) →
 * TRAFFIC; otherwise TIME. The same rule `isAllowanceUsedUp` applies on the card, and the
 * automatic deletion's `CAUSE` applies for a row expired before the column existed.
 */
const SERVICE_EXPIRY_CAUSE_SQL = sql<string>`CASE
  WHEN ${services.usageSyncedAt} IS NOT NULL
   AND ${services.trafficLimitBytes} <> ${sql.raw(String(UNLIMITED_TRAFFIC_BYTES))}
   AND ${services.trafficUsedBytes} >= ${services.trafficLimitBytes}
  THEN 'TRAFFIC' ELSE 'TIME' END`;

@ScopeBound()
export class DrizzleServiceRepository implements ServiceRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /** Only a boolean crosses the scope boundary. Host aliases can share an account. */
  async ambiguousRickpanelUsername(
    scope: SystemContext,
    serviceId: string | null,
    username: string,
  ): Promise<boolean> {
    if (!isSystemContext(scope)) throw new Error('A RickPanel ownership check needs system scope.');
    const [conflict] = await this.db
      .select({ id: services.id })
      .from(panels)
      .innerJoin(services, eq(services.panelId, panels.id))
      .where(
        and(
          inArray(panels.providerType, ['rickpanel', 'marzban']),
          sql`lower(${services.providerUsername}) = lower(${username})`,
          serviceId === null ? undefined : ne(services.id, serviceId),
          serviceId === null ? undefined : sql`${services.state} <> 'TERMINATED'`,
        ),
      )
      .limit(1);
    return conflict !== undefined;
  }

  async purchaseTitles(
    scope: TenantContext,
    orderIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const tenantId = requireTenantId(scope);
    if (orderIds.length === 0) return new Map();
    const result = await this.db.execute<{ id: string; title: string }>(sql`
      SELECT o.id, ${serviceTitleSql} AS title
        FROM orders o
        LEFT JOIN services s
          ON s.tenant_id = o.tenant_id AND s.order_id = o.id AND s.customer_id = o.customer_id
        LEFT JOIN products p ON p.tenant_id = s.tenant_id AND p.id = s.product_id
       WHERE o.tenant_id = ${tenantId} AND o.business_domain = 'VPN'
         AND o.id = ANY(${sql.param([...orderIds])}::uuid[])`);
    return new Map(result.rows.map(({ id, title }) => [id, title]));
  }

  /**
   * Writes the service a settled order produced, or reports that one already exists.
   *
   * `ON CONFLICT DO NOTHING` against `services_tenant_order_key`, and a null return
   * when it fired. Losing is a NORMAL outcome of a correct system — a replayed
   * settlement, a second replica, a double-tapped button — so it is reported as a
   * value rather than thrown. The caller reads the winner's row; nothing here decides
   * which of them was first, because nothing needs to.
   */
  async create(
    scope: TenantContext,
    draft: ServiceDraft,
    now: Date,
    tx: TransactionScope,
  ): Promise<ServiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .insert(services)
      .values({
        id: draft.id,
        tenantId,
        customerId: draft.customerId,
        orderId: draft.orderId,
        panelId: draft.panelId,
        productId: draft.productId,
        state: 'PENDING_PROVISION',
        providerUsername: draft.providerUsername,
        subscriptionRef: draft.subscriptionRef,
        providerClientId: draft.providerClientId,
        trafficLimitBytes: draft.trafficLimitBytes,
        deviceLimit: draft.deviceLimit,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async findById(scope: TenantContext, id: string, tx?: unknown): Promise<ServiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(services)
      .where(and(eq(services.tenantId, tenantId), eq(services.id, id)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /**
   * R12 F1 (Codex on #360): `lockForUpdate`'s row lock, taken only if nobody holds it —
   * `SKIP LOCKED`, never a wait. True when this transaction now holds the row; false when the
   * row is held elsewhere (or absent). For a caller that already holds locks a holder of this
   * row may want next, where waiting would be a cycle.
   */
  async tryLockForUpdate(scope: TenantContext, id: string, tx: TransactionScope): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: services.id })
      .from(services)
      .where(and(eq(services.tenantId, tenantId), eq(services.id, id)))
      .for('no key update', { skipLocked: true });
    return rows.length > 0;
  }

  async legacyNameHeld(
    scope: TenantContext,
    service: ServiceRecord,
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await tx.tx.execute<{ held: boolean }>(sql`
      SELECT public.nexa_legacy_name_held_anywhere(lower(${service.providerUsername})) AS held
        FROM orders
       WHERE tenant_id = ${requireTenantId(scope)}
         AND id = ${service.orderId}
         AND origin <> 'LEGACY_ADOPTION'`);
    return rows.rows[0]?.held === true;
  }

  async lockForUpdate(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
  ): Promise<ServiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(services)
      .where(and(eq(services.tenantId, tenantId), eq(services.id, id)))
      /*
       * `NO KEY UPDATE`, not `UPDATE` (Codex review of #83, round 11), for the reason
       * `lockPayment` gives: it excludes every other locker and every write of this row
       * exactly as before, and does NOT conflict with the `FOR KEY SHARE` a foreign-key check
       * takes. That difference is a deadlock: a commercial settlement holds the service's
       * lifecycle lock and then inserts an operation naming this service, whose FK check
       * waited on a `FOR UPDATE` here while this transaction — a filing, an approval or an
       * operator's deletion — waited on that lifecycle lock.
       */
      .for('no key update')
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async lockLifecycle(scope: TenantContext, id: string, tx: TransactionScope): Promise<void> {
    const tenantId = requireTenantId(scope);
    await this.exec(tx).execute(
      sql`SELECT pg_advisory_xact_lock(${SERVICE_LIFECYCLE_LOCK_CLASS}, hashtext(${`${tenantId}:${id}`}))`,
    );
  }

  async hasActiveRefundRequest(scope: TenantContext, id: string, tx?: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: serviceRefundRequests.id })
      .from(serviceRefundRequests)
      .where(
        and(
          eq(serviceRefundRequests.tenantId, tenantId),
          eq(serviceRefundRequests.serviceId, id),
          inArray(serviceRefundRequests.state, [...SERVICE_REFUND_REQUEST_ACTIVE_STATES]),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async hasOpenRefundRequest(scope: TenantContext, id: string, tx?: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: serviceRefundRequests.id })
      .from(serviceRefundRequests)
      .where(
        and(
          eq(serviceRefundRequests.tenantId, tenantId),
          eq(serviceRefundRequests.serviceId, id),
          eq(serviceRefundRequests.state, 'OPEN'),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async findByOrderId(
    scope: TenantContext,
    orderId: OrderId,
    tx?: unknown,
  ): Promise<ServiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(services)
      .where(and(eq(services.tenantId, tenantId), eq(services.orderId, orderId)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async list(
    scope: TenantContext,
    search: ServiceSearch,
    limit: number,
    cursor: ServiceCursor | null,
    tx?: unknown,
  ): Promise<ServicePage> {
    const regular = this.listStatement(scope, search, limit, cursor, tx);
    const rows =
      search.chronology === undefined
        ? await regular
        : (await Promise.all([regular, this.listStatement(scope, search, limit, cursor, tx, true)]))
            .flat()
            .sort((a, b) => {
              const left = `${a.keysetAtText}|${a.id}`;
              const right = `${b.keysetAtText}|${b.id}`;
              const order = left < right ? -1 : left > right ? 1 : 0;
              return search.chronology === 'newest' ? -order : order;
            });

    const page = rows.slice(0, limit).map((row) => ({
      ...toRecord(row),
      ...(search.chronology === undefined ? {} : { occurredAt: row.occurredAt }),
    }));
    const lastRow = rows[limit - 1];
    return {
      items: page,
      nextCursor:
        rows.length > limit && lastRow !== undefined
          ? { createdAt: lastRow.keysetAtText, id: lastRow.id }
          : null,
    };
  }

  async customerIdentities(
    scope: TenantContext,
    customerIds: readonly UserId[],
    tx?: unknown,
  ): Promise<ReadonlyMap<UserId, ServiceCustomerIdentity>> {
    // The one shared reader (spec §10), so every list names a customer the same way.
    return (await readCustomerIdentities(
      this.exec(tx),
      requireTenantId(scope),
      customerIds,
    )) as ReadonlyMap<UserId, ServiceCustomerIdentity>;
  }

  /**
   * The page statement, exposed so a PLAN regression can explain it.
   *
   * Public for the reason `DrizzleCustomerRepository.listStatement` gives: the plan test
   * has to explain the statement this code issues, and a retyped equivalent in a test
   * proves a plan for a query nobody runs — the failure `panel-monitor-scale.test.ts`
   * records in full.
   */
  listStatement(
    scope: TenantContext,
    search: ServiceSearch,
    limit: number,
    cursor: ServiceCursor | null,
    tx?: unknown,
    missingOriginal = false,
  ) {
    const tenantId = requireTenantId(scope);
    const filters = this.searchConditions(tenantId, search);
    const newest = search.chronology !== 'oldest';
    const direction = newest ? desc : asc;
    const needsOrigin = sql`${services.source} = 'MIRZA' AND ${services.originalStartedAt} IS NULL`;
    if (search.chronology !== undefined)
      filters.push(missingOriginal ? sql`(${needsOrigin})` : sql`NOT (${needsOrigin})`);
    const occurred = missingOriginal
      ? sql`(SELECT CASE WHEN ${orders.origin} = 'LEGACY_ADOPTION' THEN
           CASE WHEN ${orders.settledAt} < ${orders.createdAt} THEN ${orders.settledAt} END
         WHEN ${orders.origin} = 'LEGACY_HISTORY' THEN ${services.createdAt} END
         FROM ${orders} WHERE ${orders.tenantId} = ${services.tenantId} AND ${orders.id} = ${services.orderId})`
      : SERVICE_STARTED_AT;
    const position = missingOriginal
      ? sql`COALESCE(${occurred}, ${newest ? '0001-01-01' : '9999-12-31T23:59:59.999999Z'}::timestamptz)`
      : SERVICE_STARTED_AT;
    if (cursor !== null) {
      // The tuple can use the normal chronology index and keeps timestamp ties stable.
      filters.push(
        sql`(${position}, ${services.id}) ${sql.raw(newest ? '<' : '>')} (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }

    return this.exec(tx)
      .select({
        ...getTableColumns(services),
        /**
         * The cursor's own half of the key, in the one spelling the cursor carries.
         *
         * `to_char` rather than the driver's parse, and explicit rather than `::text`,
         * because `::text` follows the session's `DateStyle` and this has to be the
         * same string on every connection.
         */
        keysetAtText: sql<string>`to_char(${position} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        occurredAt: sql<
          string | null
        >`to_char(${occurred} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(services)
      .where(and(...filters))
      .orderBy(direction(position), direction(services.id))
      .limit(limit + 1);
  }

  /**
   * The count chip's total for the same filters the list applies, without its cursor
   * (PR-10). Exact when available within the count budget.
   */
  total(scope: TenantContext, search: ServiceSearch): Promise<ListTotal | null> {
    return listTotal(
      this.db,
      scope,
      services,
      and(...this.searchConditions(requireTenantId(scope), search))!,
    );
  }

  /** The list's filters, tenant first — shared by the page statement and the total. */
  private searchConditions(tenantId: string, search: ServiceSearch): SQL[] {
    const filters: SQL[] = [eq(services.tenantId, tenantId)];
    if (search.customerId !== undefined) filters.push(eq(services.customerId, search.customerId));
    /*
     * At most one row: `services_tenant_order_key` is unique on
     * `(tenant_id, order_id)` and serves this without a scan.
     */
    if (search.orderId !== undefined) filters.push(eq(services.orderId, search.orderId));
    if (search.panelId !== undefined) filters.push(eq(services.panelId, search.panelId));
    if (search.state !== undefined) filters.push(eq(services.state, search.state));
    if (search.lifecycle !== undefined) filters.push(lifecycleCondition(search.lifecycle));
    if (search.source !== undefined) filters.push(eq(services.source, search.source));
    // Program §13: the workspace's product, location and expiry filters.
    if (search.productId !== undefined) filters.push(eq(services.productId, search.productId));
    if (search.locationKey !== undefined) {
      filters.push(eq(services.locationKey, search.locationKey));
    }
    if (search.expiresWithin !== undefined) {
      filters.push(gte(services.expiresAt, search.expiresWithin.from));
      filters.push(lt(services.expiresAt, search.expiresWithin.to));
    }
    if (search.deliveryState !== undefined) {
      filters.push(eq(services.deliveryState, search.deliveryState));
    }
    if (search.providerUsername !== undefined) {
      /*
       * EQUALITY, never `like`, and never `lower(...)` around the column.
       *
       * Equality because a prefix match over account names enumerates a
       * panel's accounts, and every row carries a `subscriptionUrl` that is a
       * bearer capability. No caller wants "services whose name starts with";
       * the caller that wants browsing pages with the cursor above.
       *
       * The column is compared AS STORED. `providerUsernameLookupSchema` has
       * already folded the caller's text to lowercase, and every write path
       * goes through the same canonicalisation, so a `lower()` here would only
       * make the value non-indexable while asserting a second, quieter opinion
       * about what a username is. `services_tenant_provider_username_idx`
       * serves this as an index cond with `tenant_id` leading.
       */
      filters.push(eq(services.providerUsername, search.providerUsername));
    }
    if (search.text !== undefined) {
      // PR-C: the service's own short code, or the code of the order that created it.
      filters.push(
        orPublicCode(
          serviceTextCondition(tenantId, search.text),
          tenantId,
          search.text,
          services.code,
          services.orderId,
        ),
      );
    }
    return filters;
  }

  /**
   * Moves a service between two states, and reports whether the row moved.
   *
   * The outcome fields are written by the SAME statement as the state, because
   * `services_provisioned_at_check` binds them: `(state = 'PENDING_PROVISION' OR
   * state = 'UNRECONCILED') = (provisioned_at IS NULL)`. A transition that set the
   * state alone would be refused by the database, which is the point of the
   * constraint and the reason this takes a struct rather than exposing setters.
   */
  async transition(
    scope: TenantContext,
    id: string,
    from: ServiceState,
    to: ServiceState,
    outcome: ProvisionOutcome | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const becomingLive = to === 'ACTIVE';
    const rows = await this.exec(tx)
      .update(services)
      .set({
        state: to,
        ...(outcome === null
          ? {}
          : {
              providerUserId: outcome.providerUserId,
              subscriptionUrl: outcome.subscriptionUrl,
              expiresAt: outcome.expiresAt,
              ...(outcome.trafficUsedBytes === null
                ? {}
                : { trafficUsedBytes: outcome.trafficUsedBytes }),
              ...(outcome.usageSyncedAt === null ? {} : { usageSyncedAt: outcome.usageSyncedAt }),
            }),
        // The constraint's two halves, both written here so neither can be forgotten.
        ...(becomingLive ? { provisionedAt: now } : {}),
        ...(to === 'TERMINATED' ? { terminatedAt: now } : {}),
        // PR-3: the clock of the state it now holds (`state_since`), only when it moved.
        ...(to === from ? {} : { stateSince: now }),
        updatedAt: now,
      })
      .where(and(eq(services.tenantId, tenantId), eq(services.id, id), eq(services.state, from)))
      .returning({ id: services.id });
    return rows.length > 0;
  }

  /**
   * Records what a delivery attempt did, conditionally on the state it was tried from.
   *
   * The attempt counter advances in the same statement, by SQL rather than by a value
   * the caller computed: two workers that both read `2` and both wrote `3` would leave
   * a service one attempt short of the ceiling for ever.
   */
  async recordDelivery(
    scope: TenantContext,
    id: string,
    from: ServiceDeliveryState,
    to: ServiceDeliveryState,
    stamps: {
      readonly deliveredAt: Date | null;
      readonly nextAttemptAt: Date | null;
      readonly sentUrl: string | null;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({
        deliveryState: to,
        deliveryAttempts: sql`${services.deliveryAttempts} + 1`,
        deliveredAt: stamps.deliveredAt,
        deliveryNextAttemptAt: stamps.nextAttemptAt,
        /*
         * The send is resolved, so the "a send is in flight" stamp goes.
         *
         * Cleared by the SAME statement that records the outcome, so the two can never
         * disagree: a row with a stamp is a send nobody has accounted for, and that is
         * the only thing `reapStrandedSends` is allowed to act on.
         */
        deliverySendStartedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          eq(services.deliveryState, from),
          // The row still holds the link this attempt was about. A rotation that
          // replaced it in the meantime wins, and this record is dropped.
          stamps.sentUrl === null ? undefined : eq(services.subscriptionUrl, stamps.sentUrl),
        ),
      )
      .returning({ id: services.id });
    return rows.length > 0;
  }

  /**
   * Records that a send is about to be handed to Telegram, in the caller's transaction.
   *
   * `markCallStarted` for the announcement half, and the caller's obligation is the
   * same: this must commit BEFORE the send and in a transaction that holds nothing
   * else, because a crash rolling it back is exactly the case it records.
   *
   * Conditional on the delivery state the caller read AND on there being no stamp
   * already, so two sweeps or a sweep racing a customer's own re-request produce one
   * sender: the loser is told `false` and sends nothing.
   */
  async markSendStarted(
    scope: TenantContext,
    id: string,
    from: ServiceDeliveryState,
    sentUrl: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({ deliverySendStartedAt: now, updatedAt: now })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          eq(services.deliveryState, from),
          isNull(services.deliverySendStartedAt),
          eq(services.subscriptionUrl, sentUrl),
        ),
      )
      .returning({ id: services.id });
    return rows.length > 0;
  }

  /**
   * Rate-limited: back on the queue at Telegram's own time, with no attempt spent.
   *
   * The one delivery write that does NOT touch `delivery_attempts`. See
   * `ServiceRepository.recordRateLimited` and ADR 0030 §2 for why that separation is
   * the point rather than an optimisation.
   */
  async recordRateLimited(
    scope: TenantContext,
    id: string,
    from: ServiceDeliveryState,
    retryAt: Date,
    sentUrl: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({ deliveryNextAttemptAt: retryAt, deliverySendStartedAt: null, updatedAt: now })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          eq(services.deliveryState, from),
          eq(services.subscriptionUrl, sentUrl),
        ),
      )
      .returning({ id: services.id });
    return rows.length > 0;
  }

  async recordRotation(
    scope: TenantContext,
    id: string,
    subscriptionUrl: string,
    legalFrom: readonly ServiceState[],
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({
        subscriptionUrl,
        deliveryState: 'PENDING',
        deliveryAttempts: 0,
        deliveredAt: null,
        deliveryNextAttemptAt: null,
        deliverySendStartedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          inArray(services.state, [...legalFrom]),
        ),
      )
      .returning({ id: services.id });
    return rows.length === 1;
  }

  async recordLocation(
    scope: TenantContext,
    id: string,
    location: { readonly key: string; readonly label: string },
    legalFrom: readonly ServiceState[],
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({ locationKey: location.key, locationLabel: location.label, updatedAt: now })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          inArray(services.state, [...legalFrom]),
        ),
      )
      .returning({ id: services.id });
    return rows.length === 1;
  }

  async recordLocationForUnmoved(
    scope: TenantContext,
    panelId: string,
    location: { readonly key: string; readonly label: string },
    legalFrom: readonly ServiceState[],
    now: Date,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const candidates = [...legalFrom, 'PENDING_PROVISION' as const];
    /*
     * LOCK the candidates first, then decide in a NEW statement (Codex review #2 on
     * PR #101). A `PENDING_PROVISION` service whose create has STARTED may already have
     * its account at the old initial location; one whose create has not started will be
     * made wherever the panel places accounts from now on. The provisioner stamps a
     * create's start under this same row lock (`lockForUpdate`, then `markCallStarted`,
     * one transaction), so once these locks are held every stamp is either committed —
     * and the statement below, a fresh READ COMMITTED snapshot, sees it — or waits for
     * this transaction, and then starts its create under the NEW initial location.
     * Deciding inside one UPDATE would not be enough: a row re-checked after a lock wait
     * re-evaluates its sub-select against the statement's OLD snapshot.
     */
    const locked = await this.exec(tx)
      .select({ id: services.id })
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.panelId, panelId),
          isNull(services.locationKey),
          inArray(services.state, candidates),
        ),
      )
      // In id order, and `NO KEY UPDATE` as `lockForUpdate` takes it: the same lock the
      // create's stamp waits on, without the foreign-key conflict `FOR UPDATE` would add.
      .orderBy(asc(services.id))
      .for('no key update');
    if (locked.length === 0) return 0;
    const rows = await this.exec(tx)
      .update(services)
      .set({ locationKey: location.key, locationLabel: location.label, updatedAt: now })
      .where(
        and(
          eq(services.tenantId, tenantId),
          inArray(
            services.id,
            locked.map((row) => row.id),
          ),
          isNull(services.locationKey),
          or(
            inArray(services.state, [...legalFrom]),
            and(
              eq(services.state, 'PENDING_PROVISION'),
              sql`EXISTS (
                SELECT 1 FROM provisioning_operations started
                 WHERE started.tenant_id = ${services.tenantId}
                   AND started.service_id = ${services.id}
                   AND started.type = 'PROVISION'
                   AND started.call_started_at IS NOT NULL
                   AND started.state IN ('IN_FLIGHT', 'UNKNOWN')
              )`,
            ),
          ),
        ),
      )
      .returning({ id: services.id });
    return rows.length;
  }

  /**
   * Resolves sends that were handed to Telegram by a process that then died.
   *
   * A stamped row whose lease has run out is a message that MAY have arrived, and the
   * rule `deliveryStateAfter` states — an unknown send is never retried automatically —
   * is the whole reason this exists. Before it, such a row stayed `PENDING` behind
   * nothing but a lease, so the next sweep announced again and an ordinary container
   * restart could send a customer their configuration twice.
   *
   * `PENDING` becomes `UNCONFIRMED`: the state that holds the fact where an operator can
   * see it, out of the automatic lane, still reachable by the customer asking. Any other
   * state simply loses the stamp — a re-request that died mid-send left one on a row
   * whose state was already settled, and clearing it is all that is owed, because the
   * automatic lane never looks at those states anyway.
   *
   * No attempt is spent either way. An attempt means an outcome somebody observed, and
   * nobody observed this one.
   */
  async reapStrandedSends(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const stranded = this.exec(tx)
      .select({ id: services.id })
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          sql`${services.deliverySendStartedAt} IS NOT NULL`,
          or(isNull(services.deliveryNextAttemptAt), lte(services.deliveryNextAttemptAt, now)),
        ),
      )
      .limit(limit);

    const rows = await this.exec(tx)
      .update(services)
      .set({
        deliveryState: sql`CASE WHEN ${services.deliveryState} = 'PENDING' THEN 'UNCONFIRMED' ELSE ${services.deliveryState} END`,
        deliveryNextAttemptAt: null,
        deliverySendStartedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(services.tenantId, tenantId),
          sql`${services.deliverySendStartedAt} IS NOT NULL`,
          or(isNull(services.deliveryNextAttemptAt), lte(services.deliveryNextAttemptAt, now)),
          sql`${services.id} IN ${stranded}`,
        ),
      )
      .returning({ id: services.id });
    return rows.length;
  }

  /**
   * Takes the services whose announcement is due, and leases them to this sweep.
   *
   * A sub-select of the candidates and a conditional UPDATE that re-checks the same
   * predicates — the shape `OperationRepository.claimDue` already uses, and for the same
   * reason. Two replicas racing the same row produce one winner: the loser blocks on the
   * row lock, re-evaluates `delivery_next_attempt_at` after the winner committed, finds
   * it in the future and updates nothing. No `SKIP LOCKED` and no advisory lock, because
   * nothing about a claim is decided in a process.
   *
   * The lease is the ONLY thing written. `delivery_attempts` is untouched here and
   * advanced by `recordDelivery`, so an attempt always means an outcome somebody saw: a
   * sweep that died holding a lease would otherwise spend one of a service's three
   * attempts on a message that was never submitted.
   *
   * `PENDING` only — `DELIVERY_AUTO_RETRY_STATES` is that one value, and the other
   * three are deliberately never swept: `DELIVERED` is done, and `UNCONFIRMED` and
   * `FAILED` both need a person, for reasons `provisioning.ts` records.
   *
   * Only ACTIVE services, because a service that has no provider account yet has
   * nothing to announce, and announcing one would be the false success this codebase
   * exists to end.
   */
  async claimDeliveryDue(
    scope: TenantContext,
    now: Date,
    leaseUntil: Date,
    limit: number,
    tx?: unknown,
  ): Promise<readonly ServiceRecord[]> {
    const tenantId = requireTenantId(scope);
    const ready = or(
      isNull(services.deliveryNextAttemptAt),
      lte(services.deliveryNextAttemptAt, now),
    );
    const due = this.exec(tx)
      .select({ id: services.id })
      .from(services)
      /*
       * Joined to the customer so a BLOCKED one is not due AT THE QUERY.
       *
       * Not checked in the sweep afterwards, and the difference matters. A service the
       * sweep picked up and then declined would either burn an attempt against the
       * ceiling — punishing a customer for a moderation decision that may be reversed
       * — or be skipped without one, which returns the same row on every tick for ever
       * and crowds out deliveries that could actually be made.
       *
       * Excluding it here means a block pauses delivery and an unblock resumes it, with
       * no attempt spent either way and nothing to remember.
       *
       * An INNER join, so a service whose customer row is somehow absent is not due
       * either: there is nobody to send to, and the composite foreign key says that
       * cannot happen anyway.
       */
      .innerJoin(
        customers,
        and(eq(customers.tenantId, services.tenantId), eq(customers.id, services.customerId)),
      )
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.deliveryState, 'PENDING'),
          eq(services.state, 'ACTIVE'),
          eq(customers.status, 'ACTIVE'),
          /*
           * A send nobody has accounted for is NOT due, whatever its lease says.
           *
           * `reapStrandedSends` is what resolves such a row, to `UNCONFIRMED`, and this
           * predicate is what stops the claim racing it: without it an expired lease
           * would make a row whose message may already have reached Telegram due again,
           * which is the duplicate announcement the stamp exists to prevent.
           */
          isNull(services.deliverySendStartedAt),
          ready,
        ),
      )
      .orderBy(asc(services.createdAt), asc(services.id))
      .limit(limit);

    const rows = await this.exec(tx)
      .update(services)
      .set({ deliveryNextAttemptAt: leaseUntil, updatedAt: now })
      .where(
        and(
          eq(services.tenantId, tenantId),
          // Re-checked in the UPDATE, not only in the sub-select. The sub-select alone
          // is satisfied by a caller whose scan simply found nothing; it is this
          // predicate, evaluated after the row lock is granted, that refuses a row a
          // concurrent sweep leased while this caller was blocked on it.
          eq(services.deliveryState, 'PENDING'),
          ready,
          sql`${services.id} IN ${due}`,
        ),
      )
      .returning();
    return rows.map(toRecord);
  }

  async listUsageSyncDue(
    scope: TenantContext,
    staleBefore: Date,
    limit: number,
    tx?: unknown,
    rickpanelStaleBefore?: Date,
  ): Promise<readonly ServiceRecord[]> {
    const tenantId = requireTenantId(scope);
    const usageTimestamp = sql`COALESCE(${services.usageSyncedAt}, ${services.createdAt})`;
    const rows = await this.exec(tx)
      .select()
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          /*
           * ACTIVE only, and the predicate is here rather than in the caller.
           *
           * The same rule the panel monitor enforces in its discovery query AND again
           * in the probe core, for the reason CLAUDE.md gives: a background lane that
           * decides in a process what it should be dialling is a lane that will one day
           * dial something an operator turned off. `OPERATION_LEGAL_FROM` says the same
           * thing at the executor, and neither is a substitute for the other — a
           * service can leave ACTIVE between this query and that check.
           */
          eq(services.state, 'ACTIVE'),
          rickpanelStaleBefore === undefined
            ? undefined
            : sql`(${services.missingOnPanelAt} IS NOT NULL
              OR ${usageTimestamp} <= ${rickpanelStaleBefore}
              OR NOT EXISTS (
                SELECT 1 FROM panels usage_panel
                 WHERE usage_panel.tenant_id = ${services.tenantId}
                   AND usage_panel.id = ${services.panelId}
                   AND usage_panel.provider_type = 'rickpanel'
              ))`,
          /*
           * NOT `provider_user_id IS NOT NULL` — Migration P1 (H5) removed that predicate.
           *
           * It read "only an account that exists can be read", and confused an OPTIONAL
           * provider id with the account's existence. RickPanel and Marzban key an account
           * by its username and answer `providerUserId: null` by contract, and every
           * adapter's `readUsage` is addressed by `providerRefFor` — the stored username,
           * subscription reference and client id, all NOT NULL — never by this column. So
           * the predicate silently excluded every live RickPanel and Marzban service (and
           * every reconciled 3X-UI one) from background refresh, which is the fleet a
           * legacy migration brings. ACTIVE is what says an account exists: a service is
           * ACTIVE only after a create or a reconcile found it. No fake provider id is
           * needed or written.
           */
          /*
           * Not a service that already has a usage read open, or one attempted within the
           * cadence (Migration P1).
           *
           * Open: a second scheduled read of a figure still waiting to be read is a
           * request spent for nothing, and so is one queued beside a customer's own.
           *
           * Attempted within the cadence, whatever became of it: a read that FAILED terminally — an account deleted on the panel, a panel
           * now refusing — leaves the figure stale, so without this the same services sat
           * at the top of this stalest-first page every tick, their window-derived ids
           * conflicted, nothing was planned, and every other service of the tenant waited
           * behind fifty broken ones for good. Skipping them for one cadence lets the page
           * move on, and they are asked again in the next window.
           *
           * "Within the cadence" is measured from the read's LAST activity — its completion
           * or its last transition — not from when it was planned. Measured from
           * `created_at`, a read that spent a whole cadence queued and retrying (15-minute
           * cadence, five attempts with back-off) was already "old" the moment it failed
           * for good, so the same broken services were planned again at once, every time,
           * and kept the healthy fleet behind them (Codex review of #172).
           */
          sql`NOT EXISTS (
            SELECT 1 FROM ${provisioningOperations} AS sync
             WHERE sync.tenant_id = ${services.tenantId}
               AND sync.service_id = ${services.id}
               AND sync.type = 'SYNC_USAGE'
               AND (sync.state IN ('PLANNED', 'IN_FLIGHT')
                    OR GREATEST(sync.created_at, sync.updated_at,
                                COALESCE(sync.completed_at, sync.created_at)) > ${staleBefore})
          )`,
          /*
           * A service that has never been synced is measured from when it was CREATED.
           *
           * `usage_synced_at` is NULL for a service whose create returned no usage, and
           * that is the ordinary case rather than an edge one: 3X-UI's `clients/add`
           * answers `obj: null`, so every Sanaei service starts this way.
           *
           * Treating NULL as "infinitely stale" was the first version and it is wrong
           * in a way worth writing down: it makes every newly provisioned service due
           * on the very next tick, so the executor spends a provider call re-reading an
           * account created seconds earlier by the call before it. `COALESCE` starts
           * the clock at creation instead, which gives the answer an operator would
           * expect from a cadence — the first refresh is one cadence after the service
           * exists — and leaves no row uncovered, because `created_at` is NOT NULL.
           */
          lte(usageTimestamp, staleBefore),
        ),
      )
      /*
       * Stalest first, NULLs before everything.
       *
       * This ordering is what makes `USAGE_SYNC_PLAN_LIMIT` safe: the next tick resumes
       * where this one stopped, so no service at the back of a large tenant's queue
       * waits for ever. `id` breaks the tie so the order is total and two replicas
       * reading concurrently see the same page.
       */
      .orderBy(asc(usageTimestamp), asc(services.id))
      .limit(limit);
    return rows.map(toRecord);
  }

  async pageForCustomer(
    scope: TenantContext,
    customerId: UserId,
    page: { readonly number: number; readonly size: number; readonly query?: string },
    tx?: unknown,
  ): Promise<{ readonly items: readonly ServiceRecord[]; readonly count: number }> {
    const tenantId = requireTenantId(scope);
    const owned = and(
      eq(services.tenantId, tenantId),
      eq(services.customerId, customerId),
      listedForCustomer(),
      page.query === undefined ? undefined : customerServiceMatches(page.query),
    );
    const [counted] = await this.exec(tx)
      .select({ total: sql<number>`count(*)::int` })
      .from(services)
      .where(owned);
    const total = Number(counted?.total ?? 0);
    const size = Math.max(1, page.size);
    const number = Math.max(1, page.number);
    const rows = await this.exec(tx)
      .select()
      .from(services)
      .where(owned)
      .orderBy(desc(services.createdAt), desc(services.id))
      .limit(size)
      .offset((number - 1) * size);
    return { items: rows.map(toRecord), count: total };
  }

  /**
   * R4 A6: what a broadcast's `{servicesTotal}` and `{servicesActive}` say — the services the
   * customer's own list shows (the SAME `listedForCustomer` predicate as the page and its
   * count), and how many of them serve at `now`: ACTIVE, inside their window (half-open, as
   * `isPastDeadline`), and not out of a finite allowance that has been read — exactly the
   * `serviceDisplayStatus` ACTIVE row.
   */
  async listedCountsForCustomer(
    scope: TenantContext,
    customerId: string,
    now: Date,
  ): Promise<{
    readonly listed: number;
    readonly serving: number;
    readonly nearestExpiresAt: Date | null;
  }> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.db
      .select({
        listed: sql<number>`count(*)::int`,
        serving: sql<number>`count(*) FILTER (WHERE ${services.state} = 'ACTIVE'
          AND (${services.expiresAt} IS NULL OR ${services.expiresAt} > ${now})
          AND NOT (${services.usageSyncedAt} IS NOT NULL
                   AND ${services.trafficLimitBytes} <> 0
                   AND ${services.trafficUsedBytes} >= ${services.trafficLimitBytes}))::int`,
        // R6 item 3: the soonest deadline among the SERVING services (the same predicate), for
        // the /start greeting's «نزدیک‌ترین انقضا». Null when none serves or none has a deadline.
        nearestExpiresAt: sql<Date | null>`min(${services.expiresAt}) FILTER (WHERE ${services.state} = 'ACTIVE'
          AND ${services.expiresAt} IS NOT NULL AND ${services.expiresAt} > ${now}
          AND NOT (${services.usageSyncedAt} IS NOT NULL
                   AND ${services.trafficLimitBytes} <> 0
                   AND ${services.trafficUsedBytes} >= ${services.trafficLimitBytes}))`,
      })
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.customerId, customerId),
          listedForCustomer(),
        ),
      );
    const nearest = row?.nearestExpiresAt ?? null;
    return {
      listed: Number(row?.listed ?? 0),
      serving: Number(row?.serving ?? 0),
      nearestExpiresAt: nearest === null ? null : new Date(nearest),
    };
  }

  async supportServicesForCustomer(
    scope: TenantContext,
    customerId: UserId,
    limit: number,
  ): Promise<readonly ServiceRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select()
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.customerId, customerId),
          notRefundedAway(),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${services.state} = 'TERMINATED' THEN 1 ELSE 0 END`,
        desc(services.createdAt),
        desc(services.id),
      )
      .limit(Math.max(1, limit));
    return rows.map(toRecord);
  }

  async searchForCustomer(
    scope: TenantContext,
    customerId: UserId,
    query: string,
    limit: number,
    tx?: unknown,
  ): Promise<readonly ServiceRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.customerId, customerId),
          listedForCustomer(),
          customerServiceMatches(query),
        ),
      )
      .orderBy(desc(services.createdAt), desc(services.id))
      .limit(Math.max(1, limit));
    return rows.map(toRecord);
  }

  async countForCustomer(scope: TenantContext, customerId: UserId, tx?: unknown): Promise<number> {
    const tenantId = requireTenantId(scope);
    const [counted] = await this.exec(tx)
      .select({ total: sql<number>`count(*)::int` })
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.customerId, customerId),
          notRefundedAway(),
        ),
      );
    return Number(counted?.total ?? 0);
  }

  async findForCustomer(
    scope: TenantContext,
    customerId: UserId,
    id: string,
    tx?: unknown,
    options: { readonly forUpdate?: boolean } = {},
  ): Promise<ServiceRecord | null> {
    const tenantId = requireTenantId(scope);
    const query = this.exec(tx)
      .select()
      .from(services)
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          eq(services.customerId, customerId),
          notRefundedAway(),
        ),
      )
      .limit(1);
    const rows = options.forUpdate === true ? await query.for('no key update') : await query;
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async setCustomerNote(
    scope: TenantContext,
    customerId: UserId,
    id: string,
    note: string | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({ customerNote: note, updatedAt: now })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          // Ownership in the WRITE, not only in the read before it: a service that
          // changed hands between the two is not written.
          eq(services.customerId, customerId),
        ),
      )
      .returning({ id: services.id });
    return rows.length === 1;
  }

  /** R3 item 7: `UsageRefreshReservations.reserveUsageRefresh`. A conditional UPDATE. */
  async reserveUsageRefresh(
    scope: TenantContext,
    id: string,
    at: { readonly now: Date; readonly syncedBefore: Date; readonly inFlightBefore: Date },
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({ usageRefreshStartedAt: at.now })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          eq(services.state, 'ACTIVE'),
          or(
            isNull(services.usageRefreshStartedAt),
            lt(services.usageRefreshStartedAt, at.inFlightBefore),
          ),
          or(isNull(services.usageSyncedAt), lte(services.usageSyncedAt, at.syncedBefore)),
        ),
      )
      .returning({ id: services.id });
    return rows.length === 1;
  }

  /** R3 item 7: clears the reservation that started at `startedAt`, and no later one. */
  async endUsageRefresh(
    scope: TenantContext,
    id: string,
    startedAt: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await this.exec(tx)
      .update(services)
      .set({ usageRefreshStartedAt: null })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          eq(services.usageRefreshStartedAt, startedAt),
        ),
      );
  }

  /**
   * Round 5A item 1 — the silent first sync of an imported service.
   *
   * CHOICE: the first usage figure read after an import is the service's BASELINE, written
   * here (before the figure replaces the row's own) as `service_reminder_baselines.used_bytes`.
   * The reminder sweep already records every threshold a baseline figure had reached and
   * announces none (`importedReminderKinds`), so nothing the import left behind — a service
   * already used, near its limit, or expired — becomes a customer message, and a crossing
   * observed by any LATER sync is announced exactly as for a service Nexa sold. The
   * alternative, "only transitions after the import's completion time", would need a second
   * clock beside the baseline the expiry half already uses, and could not tell a figure the
   * import carried from one the first sync read.
   *
   * The statement is a no-op for a native service and for a service that is not ACTIVE (the
   * update below would not write it either). It locks the service row first, so the decision
   * and the figure belong to one version of it.
   *   - No baseline row (an earlier release's adoption, or a package import that seeded none):
   *     one is written for the service's current period from THIS read's figure (round 5C-2:
   *     it used to take the import's own, weeks-old figure when that looked like a
   *     measurement, and the next sweep announced the difference as a crossing). The first
   *     figure recorded after a takeover is always silent.
   *   - A row with no figure, for the period the service is still in (the backfill's, or an
   *     unmeasured import's): the figure of THIS read is set — silent, and every threshold it has
   *     reached is recorded as passed by the sweep (round 5C-2: it used to take the row's own,
   *     weeks-old figure when that looked like the import's). A row
   *     for an earlier period (a renewal or added traffic since) says nothing about this one
   *     and is left alone, as is a row that already holds a figure — the import measured it.
   * Never a message, never a panel call.
   */
  private async baselineImportedUsage(
    tenantId: string,
    id: string,
    usage: { readonly usedBytes: bigint; readonly syncedAt: Date },
    fresh: SQL,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx).execute(sql`
      WITH s AS (
        SELECT tenant_id, id, created_at, expires_at, traffic_limit_bytes, traffic_used_bytes,
               usage_synced_at
        FROM services
        WHERE tenant_id = ${tenantId} AND id = ${id}
          AND state = 'ACTIVE' AND source <> 'NEXA' AND ${fresh}
        FOR UPDATE
      )
      INSERT INTO service_reminder_baselines (tenant_id, service_id, baseline_at,
                                              basis_expires_at, basis_traffic_limit_bytes,
                                              used_bytes, created_at)
      SELECT s.tenant_id, s.id, s.created_at, s.expires_at, s.traffic_limit_bytes,
             ${usage.usedBytes},
             ${usage.syncedAt}
      FROM s
      ON CONFLICT (tenant_id, service_id) DO UPDATE
        -- Round 5C-2: the figure THIS read returned, on both paths. The row's own figure is
        -- the import's, weeks old, and recording it as the baseline made the first read after
        -- the takeover look like a crossing.
        SET used_bytes = ${usage.usedBytes}
        WHERE service_reminder_baselines.used_bytes IS NULL
          AND service_reminder_baselines.basis_expires_at IS NOT DISTINCT FROM EXCLUDED.basis_expires_at
          AND service_reminder_baselines.basis_traffic_limit_bytes = EXCLUDED.basis_traffic_limit_bytes
    `);
  }

  async recordUsage(
    scope: TenantContext,
    id: string,
    usage: {
      readonly usedBytes: bigint;
      readonly syncedAt: Date;
      readonly lastSeen?: ProviderLastSeen;
      readonly readStartedAt?: Date;
    },
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const fresh =
      usage.readStartedAt === undefined
        ? sql`true`
        : sql`(${services.usageSyncedAt} IS NULL OR ${services.usageSyncedAt} <= ${usage.readStartedAt})`;
    await this.baselineImportedUsage(tenantId, id, usage, fresh, tx);
    const rows = await this.exec(tx)
      .update(services)
      .set({
        trafficUsedBytes: usage.usedBytes,
        usageSyncedAt: usage.syncedAt,
        updatedAt: usage.syncedAt,
        ...lastSeenColumns(usage.lastSeen, usage.syncedAt, usage.readStartedAt),
        // R4 A2: a usage the panel answered proves the account is there again.
        missingOnPanelAt: null,
      })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          /*
           * Conditional on ACTIVE, which is what makes this safe to run after a
           * provider call that took time.
           *
           * A service suspended, expired or terminated while the read was in flight
           * keeps whatever that transition wrote. There is no `setUsage`, for the
           * reason ADR-0028 gives about `setState`: one convenience setter removes the
           * guarantee from every caller at once.
           */
          eq(services.state, 'ACTIVE'),
          fresh,
        ),
      )
      .returning({ id: services.id });
    return rows.length === 1;
  }

  async markMissingOnPanel(
    scope: TenantContext,
    id: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({
        missingOnPanelAt: at,
        // Confirmed absence ends the RickPanel account's history. A later account
        // using that username must establish its own history even if its first read is silent.
        lastSeenAt: sql`CASE WHEN ${rickpanelAccount()} THEN NULL ELSE ${services.lastSeenAt} END`,
        lastSeenState: sql`CASE WHEN ${rickpanelAccount()} THEN NULL ELSE ${services.lastSeenState} END`,
      })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          isNull(services.missingOnPanelAt),
        ),
      )
      .returning({ id: services.id });
    return rows.length === 1;
  }

  async clearMissingOnPanel(
    scope: TenantContext,
    id: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(services)
      .set({ missingOnPanelAt: null })
      .where(
        and(
          eq(services.tenantId, tenantId),
          eq(services.id, id),
          isNotNull(services.missingOnPanelAt),
        ),
      )
      .returning({ id: services.id });
    return rows.length === 1;
  }

  /**
   * The allowance a commercial operation bought, on a service still in the state it was
   * planned from.
   *
   * One UPDATE, naming `from`, so a service suspended, expired or terminated while the
   * provider call was on the wire keeps whatever that transition wrote and this returns
   * false. The caller treats that as a successful operation whose service moved, which
   * it is.
   *
   * A null field is skipped rather than written as null: null on the operation row
   * means "this operation did not buy that", and writing it would clear a window the
   * customer still has. `traffic_limit_bytes` is NOT NULL in any case, so a null there
   * could not be written at all — the skip is what makes the two fields behave the
   * same way rather than one of them throwing.
   */
  async recordAllowance(
    scope: TenantContext,
    id: string,
    from: ServiceState,
    to: ServiceState,
    allowance: {
      readonly expiresAt: Date | null;
      readonly trafficLimitBytes: bigint | null;
      readonly deviceLimit?: number | null;
      readonly trialConversionOrderId?: OrderId;
      readonly addon?: {
        readonly expiryCause: ServiceExpiryCause | null;
        readonly usedBytes: bigint;
      };
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const patch: Record<string, unknown> = { state: to, updatedAt: now };
    // PR-3: a renewal that revives an EXPIRED service starts its new state's clock.
    if (to !== from) patch['stateSince'] = now;
    if (allowance.trialConversionOrderId !== undefined) {
      patch['trialConversionOrderId'] =
        sql`COALESCE(${services.trialConversionOrderId}, ${allowance.trialConversionOrderId}::uuid)`;
      // Invalidate an expired trial's previously scheduled cleanup cycle.
      patch['stateSince'] = now;
    }
    if (allowance.expiresAt !== null) patch['expiresAt'] = allowance.expiresAt;
    if (allowance.trafficLimitBytes !== null) {
      patch['trafficLimitBytes'] = allowance.trafficLimitBytes;
    }
    // WP-A5: the entitlement an `ADD_DEVICES` applied, from its absolute target.
    if (allowance.deviceLimit !== undefined && allowance.deviceLimit !== null) {
      patch['deviceLimit'] = allowance.deviceLimit;
    }
    if (allowance.addon !== undefined) {
      const { expiryCause, usedBytes } = allowance.addon;
      patch['trafficUsedBytes'] = sql`GREATEST(${services.trafficUsedBytes}, ${usedBytes})`;
      patch['missingOnPanelAt'] = null;
      patch['expiryCause'] = expiryCause;
      if (from === 'EXPIRED' && to === from && allowance.trialConversionOrderId === undefined) {
        // Start a new deletion cycle only when the actual reason changes.
        const previousCause = sql`COALESCE(${services.expiryCause}, ${SERVICE_EXPIRY_CAUSE_SQL})`;
        patch['stateSince'] = sql`CASE WHEN ${previousCause} IS DISTINCT FROM ${expiryCause}::text
                                     THEN ${now} ELSE ${services.stateSince} END`;
      }
    }
    const rows = await this.exec(tx)
      .update(services)
      .set(patch)
      .where(and(eq(services.tenantId, tenantId), eq(services.id, id), eq(services.state, from)))
      .returning({ id: services.id });
    return rows.length === 1;
  }

  async expireDue(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly ServiceRecord[]> {
    /*
     * ONE conditional UPDATE PER SOURCE STATE, not one naming a set.
     *
     * `SERVICE_MACHINE` has `EXPIRE` from `ACTIVE` and from `SUSPENDED`, and an audit
     * record has to say which one a service was in. A single UPDATE over both cannot:
     * `RETURNING` hands back the NEW row, so every result would read `EXPIRED` and the
     * `before` would be a record of nothing. `RETURNING OLD.state` would answer it and
     * is PostgreSQL 18; this runs on 16.
     *
     * Reading the candidates first and writing afterwards would answer it too, and
     * would be wrong for the ordinary reason: between the read and the write a service
     * can move from ACTIVE to SUSPENDED and still be expirable, so the `before` would
     * name a state the row had already left. Naming the `from` in each statement makes
     * each one exact by construction — the same discipline `transition` uses, and
     * ADR-0028's reason for there being no `setState`.
     *
     * The bound is shared across the two, so a tenant whose plans all lapse on one
     * midnight still moves at most `limit` rows in a tick.
     */
    const tenantId = requireTenantId(scope);
    const expired: ServiceRecord[] = [];

    for (const from of ['ACTIVE', 'SUSPENDED'] as const) {
      const remaining = limit - expired.length;
      if (remaining <= 0) break;

      const due = this.exec(tx)
        .select({ id: services.id })
        .from(services)
        .where(
          and(
            eq(services.tenantId, tenantId),
            eq(services.state, from),
            // Let PostgreSQL use the online expiry index with a generic state parameter.
            sql`(${services.state} = 'ACTIVE' OR ${services.state} = 'SUSPENDED')`,
            /*
             * NULL is an unlimited plan and is never due.
             *
             * This predicate is REDUNDANT and is kept deliberately. `expires_at <= now`
             * is already NULL — not true — for an unlimited plan, so SQL's three-valued
             * logic excludes the row without any help; mutating both copies of this
             * line to TRUE was measured and the unlimited service still survived.
             *
             * It stays because it is the one place the intent is written down, and the
             * predicate that DOES carry it is easy to rewrite: `COALESCE(expires_at,
             * <anything>) <= now` would expire every unlimited service on the next
             * tick, and nothing else in this query would object. Recorded as F4E-14.
             */
            isNotNull(services.expiresAt),
            lte(services.expiresAt, now),
            NO_PAID_ACTION_WAITING,
          ),
        )
        .orderBy(asc(services.expiresAt), asc(services.id))
        .limit(remaining);

      const rows = await this.exec(tx)
        .update(services)
        .set({
          state: 'EXPIRED',
          /*
           * PR-3: the moment and the cause, written by the statement that expires it, so
           * neither is ever inferred later. TRAFFIC when the READ usage had reached a FINITE
           * limit — `isAllowanceUsedUp`'s rule, in SQL — and TIME otherwise.
           */
          stateSince: now,
          expiryCause: SERVICE_EXPIRY_CAUSE_SQL,
          updatedAt: now,
        })
        .where(
          and(
            eq(services.tenantId, tenantId),
            // Re-checked after the row lock is granted, not only in the sub-select:
            // the sub-select alone is satisfied by a scan that found the row before
            // another writer moved it.
            eq(services.state, from),
            // Redundant in the same way and kept for the same reason; see the
            // sub-select above. `lte` is what excludes an unlimited plan.
            isNotNull(services.expiresAt),
            lte(services.expiresAt, now),
            // Re-checked after the lock too: an order can settle between the sub-select
            // and this UPDATE, and the row it plans is exactly the one this must spare.
            NO_PAID_ACTION_WAITING,
            sql`${services.id} IN ${due}`,
          ),
        )
        .returning();

      // The state each row was in is known from the statement that moved it, not read
      // back from a row that now says EXPIRED.
      expired.push(...rows.map((row) => ({ ...toRecord(row), state: from })));
    }

    return expired;
  }
}

/**
 * What a usage read says about the last connection, as columns. UNSUPPORTED (and an
 * absent value) writes nothing: a panel that cannot say must not erase what another
 * read proved, and must never be stored as "never connected". So the card shows the LAST
 * KNOWN value until a read proves a new one. A time more than five minutes after the read
 * (`syncedAt`, the Clock's) is UNSUPPORTED too (`boundedLastSeen`, C1 N3).
 */
function lastSeenColumns(
  reported: ProviderLastSeen | undefined,
  readAt: Date,
  readStartedAt: Date | undefined,
): { lastSeenAt: SQL; lastSeenState: SQL } | Record<string, never> {
  if (reported === undefined) return {};
  const lastSeen = boundedLastSeen(reported, readAt);
  if (lastSeen.kind === 'UNSUPPORTED') return {};
  const at = lastSeen.kind === 'AT' ? lastSeen.at : null;
  // RickPanel's existing grouped and individual reads can overlap. Apply the
  // historical timestamp high-water mark to the row under its usage write lock.
  // Allowance verification has no read-start fence. The usage paths own this history.
  const keep = sql`(
      (${services.lastSeenAt} IS NOT NULL AND
        (${at}::timestamptz IS NULL OR ${services.lastSeenAt} >= ${at}::timestamptz))
      OR ${
        readStartedAt === undefined
          ? sql`true`
          : sql`${services.stateSince} > ${readStartedAt}
              OR ${services.missingOnPanelAt} >= ${readStartedAt}`
      }
    ) AND ${rickpanelAccount()}`;
  return {
    lastSeenAt: sql`CASE WHEN ${keep} THEN ${services.lastSeenAt} ELSE ${at}::timestamptz END`,
    lastSeenState: sql`CASE WHEN ${keep} THEN ${services.lastSeenState} ELSE ${lastSeen.kind} END`,
  };
}

function rickpanelAccount(): SQL {
  return sql`EXISTS (
    SELECT 1 FROM panels p
     WHERE p.tenant_id = ${services.tenantId} AND p.id = ${services.panelId}
       AND p.provider_type = 'rickpanel'
  )`;
}

/**
 * The service list's one search box (spec §10), with an index behind every arm so an `OR`
 * of them is a BitmapOr rather than a walk of the tenant's services: the customer's ids
 * resolved once as an InitPlan, then `services_customer_created_idx`; the primary key,
 * `services_tenant_order_key` and `services_tenant_panel_idx` for a uuid; and
 * `services_tenant_provider_username_idx` for a provider username, EXACT — see
 * `ServiceSearch.providerUsername` for why never a prefix.
 */
function serviceTextCondition(tenantId: string, term: ListSearchTerm): SQL {
  const accountName = (raw: string): SQL | null => {
    const parsed = providerUsernameLookupSchema.safeParse(raw);
    return parsed.success ? eq(services.providerUsername, parsed.data) : null;
  };
  switch (term.kind) {
    case 'TELEGRAM_ID': {
      const byCustomer = sql`${services.customerId} = ANY(${customerIdsWithTelegramId(tenantId, term.value)})`;
      const byName = accountName(term.value);
      return byName === null ? byCustomer : (or(byCustomer, byName) as SQL);
    }
    case 'USERNAME':
      return sql`${services.customerId} = ANY(${customerIdsWithUsernamePrefix(tenantId, term.value)})`;
    case 'UUID':
      return or(
        eq(services.id, term.value),
        eq(services.customerId, term.value),
        eq(services.orderId, term.value),
        eq(services.panelId, term.value),
      ) as SQL;
    case 'TEXT':
      // Text that is not a name this product stores matches nothing, by statement rather
      // than by a query that scans to find so.
      return accountName(term.value) ?? sql`false`;
  }
}
