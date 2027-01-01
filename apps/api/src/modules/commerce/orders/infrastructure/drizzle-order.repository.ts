import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  money,
  priceQuoteWireSchema,
  type ListSearchTerm,
  type ListTotal,
  type PriceQuote,
  type RecordSource,
  type SourceSurface,
} from '@nexa/contracts';
import { priceQuoteToWire } from '../application/order-pricing.js';
import type {
  CurrencyCode,
  OrderId,
  OrderOrigin,
  OrderPurpose,
  OrderState,
  PanelId,
  ProductCategoryId,
  ProductId,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { dpOrderLines, orders, products } from '../../../../infrastructure/persistence/schema.js';
import {
  customerIdsWithTelegramId,
  customerIdsWithUsernamePrefix,
  escapeLike,
  lowerPrefix,
  orPublicCode,
  readCustomerIdentities,
} from '../../../../infrastructure/persistence/list-search.js';
import { listTotal } from '../../../../infrastructure/persistence/list-total.js';
import type {
  OrderCursor,
  OrderCustomerIdentity,
  OrderDraft,
  OrderPage,
  OrderRecord,
  OrderRepository,
  OrderSearch,
  OrderTotalsRecord,
  UnifiedOrderPage,
} from '../application/ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * The payment states that keep an `AWAITING_PAYMENT` order OPEN past its deadline — ONE list,
 * read by the expiry sweep (`expireDue`) and by `livePaymentOf`, so what the sweep keeps and
 * what a customer is told about it can never be two answers (R12 F3 item 9, OQ-R11-A11-04).
 *
 * `settled`: a confirmed payment (its settlement is the same transaction's business).
 * `live`: a payment still in flight — a transfer whose receipt is under review, a provider
 * attempt pending, an `UNKNOWN` (money very probably sent, waiting for an operator).
 */
export const ORDER_HELD_OPEN_BY_PAYMENT = {
  settled: ['CONFIRMED'],
  live: ['PENDING', 'UNKNOWN'],
} as const;

/** `EXISTS` a payment of the outer `orders` row in one of `states`. */
function orderHasPaymentIn(states: readonly string[]): SQL {
  return sql`EXISTS (
      SELECT 1 FROM (SELECT * FROM payments WHERE business_domain = 'VPN') held
       WHERE held.tenant_id = ${orders.tenantId}
         AND held.order_id = ${orders.id}
         AND held.state IN (${sql.join(
           states.map((state) => sql`${state}`),
           sql`, `,
         )})
    )`;
}

function vpnOrderScope(tenantId: ReturnType<typeof requireTenantId>) {
  return sql`${orders.tenantId} = ${tenantId} AND ${orders.businessDomain} = 'VPN'`;
}

/**
 * Orders, in PostgreSQL.
 *
 * Every query carries `eq(orders.tenantId, …)`, primary-key lookups included, for the
 * reason the customer and product repositories both state: a lookup without the tenant
 * returns another tenant's row and leaves the caller holding something it should never
 * have seen.
 */
@ScopeBound()
export class DrizzleOrderRepository implements OrderRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /**
   * Writes the DRAFT, snapshot and all.
   *
   * `state` is `'DRAFT'` and not a parameter — the same reasoning as a product being
   * created INACTIVE. An order comes into existence as an intention; reaching
   * `AWAITING_PAYMENT` is a transition with its own guard, and making the initial state
   * an argument is what would let one call create an order that already owes money.
   */
  async create(scope: TenantContext, draft: OrderDraft, tx?: unknown): Promise<OrderRecord> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .insert(orders)
      .values({
        id: draft.id,
        tenantId,
        customerId: draft.customerId,
        state: 'DRAFT',
        // `NEW_SERVICE` when the caller did not say, which is what the column defaults
        // to. Stated here so the ordinary purchase path reads as a decision rather than
        // as an omission somebody has to look up.
        purpose: draft.purpose ?? 'NEW_SERVICE',
        productId: draft.line.productId,
        panelId: draft.line.panelId,
        lineTitle: draft.line.title,
        /*
         * The category, COPIED into three columns rather than referenced.
         *
         * Nullable, and a null here is UNKNOWN rather than "uncategorised": the columns
         * exist from migration 0097 and were deliberately not backfilled, so every order
         * older than this release carries three nulls and must be RENDERED as unknown.
         * A read-time join to the product's current category would turn that absence
         * into a fabricated fact, which is exactly what the owner's instruction forbids.
         */
        lineCategoryId: draft.line.category?.categoryId ?? null,
        lineCategoryName: draft.line.category?.name ?? null,
        lineCategoryEmoji: draft.line.category?.emoji ?? null,
        lineDurationDays: draft.line.specification.durationDays,
        lineDurationHours: draft.line.durationHours ?? null,
        lineTrafficBytes: draft.line.specification.trafficBytes,
        lineDeviceLimit: draft.line.specification.deviceLimit,
        lineUnitPriceAmount: draft.line.unitPrice.amountMinor,
        lineQuantity: draft.line.quantity,
        subtotalAmount: draft.totals.subtotal.amountMinor,
        discountAmount: draft.totals.discount.amountMinor,
        totalAmount: draft.totals.total.amountMinor,
        currency: draft.totals.currency,
        quote: priceQuoteToWire(draft.totals.quote),
        expiresAt: draft.expiresAt,
        // Round 9, C5: who created it, by surface; null when the caller did not say.
        sourceSurface: draft.sourceSurface ?? null,
        createdAt: draft.now,
        updatedAt: draft.now,
      })
      .returning();
    const row = rows[0];
    if (row === undefined) throw new Error('orders insert returned no row.');
    return toRecord(row);
  }

  /** Same scope and decoder as findById. One malformed quote must only
   * suppress the advisory action on its own payments. */
  async purposesForGuide(scope: TenantContext, ids: readonly OrderId[]) {
    const tenantId = requireTenantId(scope);
    const result = new Map<OrderId, OrderPurpose | Error>();
    if (!ids.length) return result;
    const rows = await this.exec()
      .select()
      .from(orders)
      .where(and(vpnOrderScope(tenantId), inArray(orders.id, [...ids])));
    for (const row of rows) {
      try {
        result.set(row.id as OrderId, toRecord(row).purpose);
      } catch (error) {
        result.set(row.id as OrderId, error instanceof Error ? error : new Error('Invalid order'));
      }
    }
    return result;
  }

  async findById(scope: TenantContext, id: OrderId, tx?: unknown): Promise<OrderRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(orders)
      .where(and(vpnOrderScope(tenantId), eq(orders.id, id)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /**
   * `SELECT ... FOR UPDATE` on the order, and nothing else.
   *
   * The id alone, not the row: every caller already has the record and wants the
   * LOCK. Selecting the columns would invite a reader to use this as a locking read
   * and then act on a snapshot that the lock does not actually make current — the
   * conditional UPDATE naming its `from` state is still what decides.
   */
  async lock(scope: TenantContext, id: OrderId, tx: unknown): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: orders.id })
      .from(orders)
      .where(and(vpnOrderScope(tenantId), eq(orders.id, id)))
      .for('update')
      .limit(1);
    return rows.length === 1;
  }

  /** One page, by keyset on `(created_at, id)` — both immutable, unlike `state`. */
  async list(
    scope: TenantContext,
    search: OrderSearch,
    limit: number,
    cursor: OrderCursor | null,
    tx?: unknown,
    resolvedProductIds?: readonly string[],
  ): Promise<OrderPage> {
    // The service resolves the product-name arm once for the page and the total; a caller
    // that has not (the Telegram flows, tests) gets it resolved here.
    const productIds =
      resolvedProductIds ??
      (search.text?.kind === 'TEXT'
        ? await this.productIdsTitled(scope, search.text.folded, tx)
        : []);
    const regular = this.listStatement(scope, search, limit, cursor, tx, productIds);
    const rows =
      search.chronology === undefined
        ? await regular
        : (
            await Promise.all([
              regular,
              this.listStatement(scope, search, limit, cursor, tx, productIds, true),
            ])
          )
            .flat()
            .sort((a, b) => {
              const left = `${a.createdAtText}|${a.id}`;
              const right = `${b.createdAtText}|${b.id}`;
              const order = left < right ? -1 : left > right ? 1 : 0;
              return search.chronology === 'newest' ? -order : order;
            });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        ...toRecord(row),
        ...(search.chronology === undefined ? {} : { occurredAt: row.occurredAt }),
      })),
      nextCursor:
        rows.length > limit && last !== undefined
          ? { createdAt: last.createdAtText, id: last.id as OrderId }
          : null,
    };
  }

  async listUnified(
    scope: TenantContext,
    search: OrderSearch,
    limit: number,
    cursor: OrderCursor | null,
    domains: readonly ('VPN' | 'DIGITAL')[],
    mayViewUsers: boolean,
    productIds: readonly string[],
    mayViewDigitalAmounts: boolean,
  ): Promise<UnifiedOrderPage> {
    const opts = { domains, mayViewUsers };
    const rows = (
      await Promise.all([
        this.listStatement(scope, search, limit, cursor, undefined, productIds, false, opts),
        this.listStatement(scope, search, limit, cursor, undefined, productIds, true, opts),
      ])
    )
      .flat()
      .sort((a, b) => {
        const left = `${a.createdAtText}|${a.id}`;
        const right = `${b.createdAtText}|${b.id}`;
        const order = left < right ? -1 : left > right ? 1 : 0;
        return search.chronology === 'newest' ? -order : order;
      });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    // One read each for the whole page, never one per row, and only what the actor may see.
    const digital = page.filter((row) => row.businessDomain === 'DIGITAL');
    const [titles, identities] = await Promise.all([
      this.digitalLineTitles(
        scope,
        digital.map((row) => row.id),
      ),
      mayViewUsers && digital.length > 0
        ? this.customerIdentities(
            scope,
            digital.map((row) => row.customerId as UserId),
          )
        : new Map<UserId, OrderCustomerIdentity>(),
    ]);
    const restricted: ('TOTAL' | 'CUSTOMER')[] = [
      ...(mayViewDigitalAmounts ? [] : (['TOTAL'] as const)),
      ...(mayViewUsers ? [] : (['CUSTOMER'] as const)),
    ];
    return {
      items: page.map((row) =>
        row.businessDomain === 'VPN'
          ? {
              businessDomain: 'VPN' as const,
              order: { ...toRecord(row), occurredAt: row.occurredAt },
            }
          : {
              businessDomain: 'DIGITAL' as const,
              order: {
                id: row.id,
                code: row.code,
                state: row.state as OrderState,
                createdAt: row.createdAt.toISOString(),
                lineTitle: titles.get(row.id) ?? null,
                ...(mayViewDigitalAmounts
                  ? {
                      total: {
                        amountMinor: row.totalAmount.toString(),
                        currency: row.currency as CurrencyCode,
                      },
                    }
                  : {}),
                ...(mayViewUsers
                  ? {
                      customer: {
                        id: row.customerId,
                        telegramUserId:
                          identities.get(row.customerId as UserId)?.telegramUserId ?? null,
                        username: identities.get(row.customerId as UserId)?.username ?? null,
                      },
                    }
                  : {}),
                restricted,
              },
            },
      ),
      nextCursor:
        rows.length > limit && last !== undefined
          ? { createdAt: last.createdAtText, id: last.id as OrderId }
          : null,
    };
  }

  /**
   * The name each digital order was sold under, from `dp_order_lines`: the snapshot the order's
   * own page shows. `orders.line_title` is not used, so nothing is disclosed here that
   * `digital.orders.view` does not already read there. The first line names the order.
   */
  private async digitalLineTitles(
    scope: TenantContext,
    orderIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    if (orderIds.length === 0) return new Map();
    const rows = await this.exec()
      .select({
        orderId: dpOrderLines.orderId,
        product: dpOrderLines.productTitle,
        variant: dpOrderLines.variantTitle,
      })
      .from(dpOrderLines)
      .where(
        and(
          eq(dpOrderLines.tenantId, requireTenantId(scope)),
          inArray(dpOrderLines.orderId, [...orderIds]),
        ),
      )
      .orderBy(asc(dpOrderLines.id));
    const titles = new Map<string, string>();
    for (const row of rows) {
      if (titles.has(row.orderId)) continue;
      titles.set(
        row.orderId,
        row.product === row.variant ? row.product : `${row.product} · ${row.variant}`,
      );
    }
    return titles;
  }

  /**
   * The ids of this tenant's products whose CURRENT title contains the text: the
   * product-name arm of the search box, resolved BEFORE the page statement.
   *
   * An infix match, and the one this search makes, because it runs over the catalogue —
   * tens of rows per tenant — and never over `orders`. Resolved as its own statement
   * rather than as an `ARRAY(SELECT …)` InitPlan inside the page query, and that was
   * measured, not assumed: the planner cannot see an InitPlan's result when it plans, so
   * it guessed the product arm unselective and walked `orders_tenant_created_idx`,
   * discarding 19 980 of 20 000 rows to find a product on one order in a thousand
   * (`list-search-plan.test.ts`). With the ids as literals it estimates them, and reads
   * `orders_tenant_product_created_idx`.
   */
  async productIdsTitled(
    scope: TenantContext,
    folded: string,
    tx?: unknown,
  ): Promise<readonly string[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.tenantId, tenantId),
          sql`lower(${products.title}) like ${`%${escapeLike(folded)}%`}`,
        ),
      );
    return rows.map((row) => row.id);
  }

  /**
   * Exposed so a plan regression can explain the statement production actually sends.
   * `productIds` is `productIdsTitled`'s answer for a text search, and empty otherwise.
   */
  listStatement(
    scope: TenantContext,
    search: OrderSearch,
    limit: number,
    cursor: OrderCursor | null,
    tx?: unknown,
    productIds: readonly string[] = [],
    adopted = false,
    unified?: { domains: readonly ('VPN' | 'DIGITAL')[]; mayViewUsers: boolean },
  ) {
    const tenantId = requireTenantId(scope);
    const conditions = this.searchConditions(tenantId, search, productIds, unified);
    const newest = search.chronology === 'newest';
    if (search.chronology !== undefined)
      conditions.push(
        adopted ? sql`${orders.origin} = 'LEGACY_ADOPTION'` : ne(orders.origin, 'LEGACY_ADOPTION'),
      );
    const occurred = adopted
      ? sql`CASE WHEN ${orders.settledAt} < ${orders.createdAt} THEN ${orders.settledAt} END`
      : orders.createdAt;
    // Unknowns sort at the end in both directions. The sentinel is only a cursor key.
    const ordering = adopted
      ? sql`COALESCE(${occurred}, ${newest ? '0001-01-01' : '9999-12-31T23:59:59.999999Z'}::timestamptz)`
      : orders.createdAt;
    const direction = newest ? desc : asc;
    if (cursor !== null) {
      conditions.push(
        sql`(${ordering}, ${orders.id}) ${sql.raw(newest ? '<' : '>')} (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }

    return this.exec(tx)
      .select({
        ...getTableColumns(orders),
        createdAtText: sql<string>`to_char(${ordering} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        occurredAt: sql<
          string | null
        >`to_char(${occurred} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(orders)
      .where(and(...conditions))
      .orderBy(direction(ordering), direction(orders.id))
      .limit(limit + 1);
  }

  /**
   * The count chip's total for the same filters the list applies, without its cursor
   * (PR-10). Exact when available within the count budget.
   */
  async total(
    scope: TenantContext,
    search: OrderSearch,
    productIds: readonly string[],
  ): Promise<ListTotal | null> {
    try {
      return await listTotal(
        this.db,
        scope,
        orders,
        and(...this.searchConditions(requireTenantId(scope), search, productIds))!,
      );
    } catch {
      // A total never fails the list that asked for it.
      return null;
    }
  }

  /** The list's filters, tenant first — shared by the page statement and the total. */
  private searchConditions(
    tenantId: string,
    search: OrderSearch,
    productIds: readonly string[],
    unified?: { domains: readonly ('VPN' | 'DIGITAL')[]; mayViewUsers: boolean },
  ): SQL[] {
    const conditions: SQL[] = [
      unified === undefined
        ? vpnOrderScope(tenantId)
        : and(eq(orders.tenantId, tenantId), inArray(orders.businessDomain, [...unified.domains]))!,
    ];

    if (search.state !== undefined) conditions.push(eq(orders.state, search.state));
    if (search.customerId !== undefined) {
      conditions.push(eq(orders.customerId, search.customerId));
      if (unified !== undefined && !unified.mayViewUsers)
        conditions.push(eq(orders.businessDomain, 'VPN'));
    }
    if (search.productId !== undefined) conditions.push(eq(orders.productId, search.productId));
    if (search.source !== undefined) conditions.push(eq(orders.source, search.source));
    if (search.text !== undefined) {
      // PR-C: an order's short public code, whatever the box classified it as.
      const term = search.text;
      const ordinary = orPublicCode(
        orderTextCondition(tenantId, term, productIds),
        tenantId,
        term,
        orders.code,
      );
      if (unified === undefined || unified.mayViewUsers || term.kind === 'TEXT') {
        conditions.push(ordinary);
      } else {
        const digitalIdentitySafe = term.kind === 'UUID' ? eq(orders.id, term.value) : sql`false`;
        const digital = orPublicCode(digitalIdentitySafe, tenantId, term, orders.code);
        conditions.push(
          or(
            and(eq(orders.businessDomain, 'VPN'), ordinary),
            and(eq(orders.businessDomain, 'DIGITAL'), digital),
          )!,
        );
      }
    }
    return conditions;
  }

  async customerIdentities(
    scope: TenantContext,
    customerIds: readonly UserId[],
    tx?: unknown,
  ): Promise<ReadonlyMap<UserId, OrderCustomerIdentity>> {
    // The one shared reader (spec §10), so every list names a customer the same way.
    return (await readCustomerIdentities(
      this.exec(tx),
      requireTenantId(scope),
      customerIds,
    )) as ReadonlyMap<UserId, OrderCustomerIdentity>;
  }

  /**
   * A conditional UPDATE naming the state it expects to find.
   *
   * `WHERE state = from` is the entire concurrency story: two confirmations of one
   * draft, a replayed webhook and two replicas all produce exactly one transition and
   * one `true`, without a lock and without a read-then-write window. ADR-0028 records
   * the same mechanism for recovery, and states why there is no `setState` taking only
   * a target — that convenience would remove the guarantee from every caller at once.
   *
   * `confirmedAt` and `settledAt` are written by the SAME statement, because
   * `orders_settled_at_check` and its siblings bind each timestamp to its state:
   * moving the state in one statement and stamping the time in another opens a window
   * in which the row violates its own constraint. A SETTLE that moved the state
   * without `settled_at` would simply be refused by the database.
   */
  async transition(
    scope: TenantContext,
    id: OrderId,
    from: OrderState,
    to: OrderState,
    stamps: {
      readonly confirmedAt?: Date;
      readonly settledAt?: Date;
      readonly cancelledAt?: Date;
      readonly refundedAt?: Date;
    },
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(orders)
      .set({
        state: to,
        ...(stamps.confirmedAt === undefined ? {} : { confirmedAt: stamps.confirmedAt }),
        ...(stamps.settledAt === undefined ? {} : { settledAt: stamps.settledAt }),
        ...(stamps.cancelledAt === undefined ? {} : { cancelledAt: stamps.cancelledAt }),
        ...(stamps.refundedAt === undefined ? {} : { refundedAt: stamps.refundedAt }),
        updatedAt: now,
      })
      .where(and(vpnOrderScope(tenantId), eq(orders.id, id), eq(orders.state, from)))
      .returning({ id: orders.id });
    return rows.length > 0;
  }

  /** R12 F3 item 9: the payment that keeps an order open past its deadline (see the port). */
  async livePaymentOf(
    scope: TenantContext,
    orderId: OrderId,
    tx?: unknown,
  ): Promise<{ readonly paymentId: string } | null> {
    const tenantId = requireTenantId(scope);
    const states = [...ORDER_HELD_OPEN_BY_PAYMENT.settled, ...ORDER_HELD_OPEN_BY_PAYMENT.live];
    // The same states the sweep keeps an order for, newest first: a confirmed payment is the
    // one the order is waiting on, otherwise the latest one still in flight.
    const result = await this.exec(tx).execute(sql`
      SELECT p.id FROM payments p
       WHERE p.business_domain = 'VPN'
         AND p.tenant_id = ${tenantId}
         AND p.order_id = ${orderId}
         AND p.state IN (${sql.join(
           states.map((state) => sql`${state}`),
           sql`, `,
         )})
       ORDER BY (p.state = 'CONFIRMED') DESC, p.created_at DESC, p.id DESC
       LIMIT 1`);
    const row = result.rows[0] as { id: string } | undefined;
    return row === undefined ? null : { paymentId: row.id };
  }

  /**
   * The `EXPIRE` edge from `AWAITING_PAYMENT`, as a bounded set. The sweep's half.
   *
   * Two statements and `FOR UPDATE SKIP LOCKED`, exactly as
   * `PaymentRepository.expireDue` and `ServiceRepository.expireDue`: the sub-select
   * finds the candidates and the UPDATE re-checks every predicate after the row lock
   * is granted, because a scan can find a row another writer is about to move.
   *
   * `NO_CONFIRMED_PAYMENT` is REDUNDANT and kept deliberately. A confirmation settles
   * its order to PAID inside the same transaction, so a row that still reads
   * `AWAITING_PAYMENT` cannot have one — today. What it guards against is the day a
   * second path confirms a payment, because the failure mode is not a stale row: it is
   * an order somebody PAID FOR marked expired, and this installation then owing a
   * service it has no record of owing. A redundant predicate is cheap; that is not.
   */
  async expireDue(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: unknown,
  ): Promise<readonly (OrderRecord & { readonly expiredFrom: 'DRAFT' | 'AWAITING_PAYMENT' })[]> {
    const tenantId = requireTenantId(scope);
    if (limit <= 0) return [];

    const noConfirmedPayment = sql`NOT ${orderHasPaymentIn(ORDER_HELD_OPEN_BY_PAYMENT.settled)}`;

    /*
     * An order with a payment still live is NOT expired, and this is what makes the
     * sweep's stated ordering true rather than nearly true.
     *
     * `PaymentExpiryService` runs the payment half first and says the point of that is
     * that a tick which hits its bound leaves an order with a live payment — the
     * harmless half-state — rather than an expired order with a live instruction to
     * send money for it. The two halves are separately bounded and separately ordered,
     * so without this predicate that sentence is false exactly when it matters: four
     * hundred orders due at one midnight, two hundred payments moved by payment id and
     * two hundred orders moved by order id, and the overlap is chance.
     *
     * The customer on the wrong side of that holds bank instructions for an order that
     * no longer exists, and if they transfer, nobody can record it —
     * `confirmManualTransfer` requires the order to be AWAITING_PAYMENT and
     * `OPERATOR_MAY_CONFIRM_LATE` exempts the deadline, not the state.
     *
     * It costs nothing in the ordinary case: the payment half has already run in this
     * transaction and a payment's deadline is never later than its order's, so the only
     * PENDING payments left on a due order are the ones the bound skipped. This is the
     * one predicate here that is NOT redundant.
     */
    /*
     * `UNKNOWN` is live too (TonPays Telegram, §9.6.3 f): a payment whose provider review
     * ended unresolved is money very probably sent, waiting for an operator to reconcile it,
     * and a reconciled confirmation needs its order still AWAITING_PAYMENT. Expiring the
     * order would release its username hold and leave that confirmation nothing to settle.
     * Nothing else produces `UNKNOWN`, so every other route is unchanged.
     */
    const noLivePayment = sql`NOT ${orderHasPaymentIn(ORDER_HELD_OPEN_BY_PAYMENT.live)}`;

    // The order deadline is also the commercial quote's immutable checkout deadline.
    // Wallet funding creates a payment in the same transaction. Any payment, even a
    // failed one, excludes a draft from this narrow sweep. Never expire product drafts.
    const abandoned = sql`${orders.state} = 'DRAFT' AND ${orders.settledAt} IS NULL
      AND EXISTS (SELECT 1 FROM service_commercial_actions a
        WHERE a.tenant_id = ${orders.tenantId} AND a.order_id = ${orders.id}
          AND a.customer_id = ${orders.customerId} AND a.kind = ${orders.purpose}
          AND NOT EXISTS (SELECT 1 FROM provisioning_operations op
            WHERE op.tenant_id = a.tenant_id AND op.service_id = a.service_id
              AND op.state IN ('PLANNED','IN_FLIGHT','UNKNOWN')
              AND op.type NOT IN ('SYNC_USAGE','RECONCILE')))
      AND NOT EXISTS (SELECT 1 FROM (SELECT * FROM payments WHERE business_domain = 'VPN') p
        WHERE p.tenant_id = ${orders.tenantId} AND p.order_id = ${orders.id})
      AND NOT EXISTS (SELECT 1 FROM discount_code_captures d
        WHERE d.tenant_id = ${orders.tenantId} AND d.order_id = ${orders.id}
          AND d.closed_at IS NULL AND d.expires_at > ${now})
      AND NOT EXISTS (SELECT 1 FROM username_captures u
        WHERE u.tenant_id = ${orders.tenantId} AND u.order_id = ${orders.id}
          AND u.closed_at IS NULL AND u.expires_at > ${now})`;
    const due = this.exec(tx)
      .select({ id: orders.id, before: orders.state })
      .from(orders)
      .where(
        and(
          vpnOrderScope(tenantId),
          or(eq(orders.state, 'AWAITING_PAYMENT'), abandoned),
          isNotNull(orders.expiresAt),
          lte(orders.expiresAt, now),
          noConfirmedPayment,
          noLivePayment,
        ),
      )
      .orderBy(asc(orders.expiresAt), asc(orders.id))
      .limit(limit)
      .for('update', { skipLocked: true });

    const locked = await due;
    if (locked.length === 0) return [];
    // A separate READ COMMITTED statement sees payment/capture rows committed while
    // acquiring the order lock. Both payment creation and confirmation lock this order.
    const rows = await this.exec(tx)
      .update(orders)
      .set({
        state: 'EXPIRED',
        /*
         * No timestamp. `orders` has `cancelled_at`, `settled_at` and `refunded_at` and
         * deliberately no `expired_at`, so `orders_cancelled_at_check` and its siblings
         * have nothing to say about this transition — which is why EXPIRE has always
         * been representable through `transition` while CANCEL was not.
         */
        updatedAt: now,
      })
      .where(
        and(
          vpnOrderScope(tenantId),
          or(eq(orders.state, 'AWAITING_PAYMENT'), abandoned),
          isNotNull(orders.expiresAt),
          lte(orders.expiresAt, now),
          noConfirmedPayment,
          noLivePayment,
          inArray(
            orders.id,
            locked.map((row) => row.id),
          ),
        ),
      )
      .returning();

    const drafts = new Set(locked.filter((row) => row.before === 'DRAFT').map((row) => row.id));
    return rows.map((row) => ({
      ...toRecord(row),
      expiredFrom: drafts.has(row.id) ? 'DRAFT' : 'AWAITING_PAYMENT',
    }));
  }

  async reprice(
    scope: TenantContext,
    id: OrderId,
    input: { readonly totals: OrderTotalsRecord; readonly discountCode: string | null },
    now: Date,
    tx: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(orders)
      .set({
        subtotalAmount: input.totals.subtotal.amountMinor,
        discountAmount: input.totals.discount.amountMinor,
        totalAmount: input.totals.total.amountMinor,
        quote: priceQuoteToWire(input.totals.quote),
        discountCode: input.discountCode,
        updatedAt: now,
      })
      .where(
        and(
          vpnOrderScope(tenantId),
          eq(orders.id, id),
          eq(orders.state, 'DRAFT'),
          isNull(orders.confirmedAt),
        ),
      )
      .returning({ id: orders.id });
    return rows.length === 1;
  }
}

/**
 * The stored quote, parsed rather than cast.
 *
 * A `jsonb` column is the one place a document can come back malformed with nothing
 * having been wrong at write time — a restore, a hand-edit, an older writer. A cast
 * would turn that into a total rendered from `undefined`; the parse turns it into a
 * refusal naming the order.
 */
function quoteFromJson(raw: unknown, orderId: string): PriceQuote {
  const parsed = priceQuoteWireSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Order ${orderId} carries a quote that is not a quote.`);
  }
  const wire = parsed.data;
  return {
    productId: wire.productId as ProductId | null,
    quotedAt: wire.quotedAt,
    currency: wire.currency,
    finalAmount: money(BigInt(wire.finalAmount.amountMinor), wire.finalAmount.currency),
    trace: wire.trace.map((step) => ({
      step: step.step,
      effect: step.effect,
      ruleId: step.ruleId,
      ruleLabel: step.ruleLabel,
      amountBefore: money(BigInt(step.amountBefore.amountMinor), step.amountBefore.currency),
      amountAfter: money(BigInt(step.amountAfter.amountMinor), step.amountAfter.currency),
    })),
    ...(wire.cashback === undefined
      ? {}
      : {
          cashback: {
            ruleId: wire.cashback.ruleId,
            ruleLabel: wire.cashback.ruleLabel,
            percent: wire.cashback.percent,
            amount: money(BigInt(wire.cashback.amount.amountMinor), wire.cashback.amount.currency),
          },
        }),
    ...(wire.personalDiscount === undefined
      ? {}
      : {
          personalDiscount: {
            percent: wire.personalDiscount.percent,
            outcome: wire.personalDiscount.outcome,
            competingTotal: money(
              BigInt(wire.personalDiscount.competingTotal.amountMinor),
              wire.personalDiscount.competingTotal.currency,
            ),
            rule: wire.personalDiscount.rule,
          },
        }),
  };
}

function toRecord(row: typeof orders.$inferSelect): OrderRecord {
  if (
    row.businessDomain !== 'VPN' ||
    row.panelId === null ||
    row.lineDurationDays === null ||
    row.lineTrafficBytes === null
  ) {
    throw new Error('Cannot read an invalid VPN order snapshot.');
  }
  const currency = row.currency as CurrencyCode;
  return {
    id: row.id as OrderId,
    customerId: row.customerId as UserId,
    state: row.state as OrderState,
    code: row.code,
    source: row.source as RecordSource,
    sourceSurface: row.sourceSurface as SourceSurface | null,
    purpose: row.purpose as OrderPurpose,
    origin: row.origin as OrderOrigin,
    line: {
      productId: row.productId as ProductId | null,
      panelId: row.panelId as PanelId,
      title: row.lineTitle,
      /*
       * Rebuilt only when the id is there. A row with an id and no name cannot occur —
       * all three are written together — so the name is asserted rather than defaulted:
       * a `?? ''` would turn a schema violation into a category with a blank label that
       * somebody would later "fix" by joining to the product.
       */
      category:
        row.lineCategoryId === null
          ? null
          : {
              categoryId: row.lineCategoryId as ProductCategoryId,
              name: row.lineCategoryName as string,
              emoji: row.lineCategoryEmoji,
            },
      specification: {
        durationDays: row.lineDurationDays,
        trafficBytes: row.lineTrafficBytes,
        deviceLimit: row.lineDeviceLimit,
      },
      durationHours: row.lineDurationHours,
      unitPrice: money(row.lineUnitPriceAmount, currency),
      quantity: row.lineQuantity,
    },
    totals: {
      subtotal: money(row.subtotalAmount, currency),
      discount: money(row.discountAmount, currency),
      total: money(row.totalAmount, currency),
      currency,
      quote: quoteFromJson(row.quote, row.id),
    },
    discountCode: row.discountCode,
    expiresAt: row.expiresAt,
    confirmedAt: row.confirmedAt,
    settledAt: row.settledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The order list's one search box (spec §10), with an index behind every arm so an `OR` of
 * them is a BitmapOr rather than a walk of the tenant's orders:
 *
 * - a Telegram id / `@username` — the customer's ids, resolved ONCE as an InitPlan (see
 *   `customerIdsWithTelegramId`), then `orders_customer_created_idx`;
 * - a uuid — the primary key, `orders_customer_created_idx`, `orders_tenant_product_created_idx`;
 * - text — the SNAPSHOT title by prefix (`orders_tenant_line_title_idx`), which is what
 *   the customer bought even if the product was renamed since; OR a product whose CURRENT
 *   title contains the text. That one infix match is over `products`, a catalogue of tens
 *   of rows per tenant, resolved to ids first (`productIdsTitled`) and then served by the
 *   product index. It is never applied to `orders` itself, which grows with every sale.
 */
function orderTextCondition(
  tenantId: string,
  term: ListSearchTerm,
  productIds: readonly string[],
): SQL {
  switch (term.kind) {
    case 'TELEGRAM_ID':
      return sql`${orders.customerId} = ANY(${customerIdsWithTelegramId(tenantId, term.value)})`;
    case 'USERNAME':
      return sql`${orders.customerId} = ANY(${customerIdsWithUsernamePrefix(tenantId, term.value)})`;
    case 'UUID':
      return or(
        eq(orders.id, term.value),
        eq(orders.customerId, term.value),
        eq(orders.productId, term.value),
      ) as SQL;
    case 'TEXT': {
      const byTitle = lowerPrefix(sql`${orders.lineTitle}`, term.folded);
      return productIds.length === 0
        ? byTitle
        : (or(byTitle, inArray(orders.productId, [...productIds])) as SQL);
    }
  }
}
