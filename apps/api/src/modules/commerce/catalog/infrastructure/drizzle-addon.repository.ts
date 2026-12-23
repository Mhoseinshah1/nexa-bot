import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { money } from '@nexa/contracts';
import type {
  CurrencyCode,
  PanelId,
  ProductId,
  ServiceAddonId,
  ServiceAddonKind,
  ServiceAddonStatus,
  TenantContext,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { serviceAddons } from '../../../../infrastructure/persistence/schema.js';
import {
  initialAddonStatus,
  type AddonCap,
  type ServiceAddonCursor,
  type ServiceAddonDraft,
  type ServiceAddonEdit,
  type ServiceAddonPage,
  type ServiceAddonRecord,
  type ServiceAddonRepository,
  type ServiceAddonSearch,
} from '../application/addon-ports.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * Service add-ons, in PostgreSQL.
 *
 * Every query carries `eq(serviceAddons.tenantId, …)`, the primary-key lookups
 * included, for the reason the product repository states: a primary-key lookup without
 * the tenant returns another tenant's row and leaves the caller holding something it
 * should never have seen.
 */
@ScopeBound()
export class DrizzleServiceAddonRepository implements ServiceAddonRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  async create(
    scope: TenantContext,
    input: { readonly id: ServiceAddonId; readonly draft: ServiceAddonDraft; readonly now: Date },
    tx?: unknown,
  ): Promise<ServiceAddonRecord> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .insert(serviceAddons)
      .values({
        id: input.id,
        tenantId,
        kind: input.draft.kind,
        ...columnsFor(input.draft),
        // Stated rather than left to the default, so the rule is visible where the row is
        // made: INACTIVE unless the operator asked for it live AND it has a price.
        status: initialAddonStatus(input.draft),
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning();
    const row = rows[0];
    if (row === undefined) throw new Error('service_addons insert returned no row.');
    return toRecord(row);
  }

  async findById(
    scope: TenantContext,
    id: ServiceAddonId,
    tx?: unknown,
  ): Promise<ServiceAddonRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(serviceAddons)
      .where(and(eq(serviceAddons.tenantId, tenantId), eq(serviceAddons.id, id)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async list(
    scope: TenantContext,
    search: ServiceAddonSearch,
    limit: number,
    cursor: ServiceAddonCursor | null,
    tx?: unknown,
  ): Promise<ServiceAddonPage> {
    const tenantId = requireTenantId(scope);
    const conditions: SQL[] = [
      eq(serviceAddons.tenantId, tenantId),
      isNull(serviceAddons.deletedAt),
    ];
    if (search.kind !== undefined) conditions.push(eq(serviceAddons.kind, search.kind));
    if (search.status !== undefined) conditions.push(eq(serviceAddons.status, search.status));
    if (cursor !== null) {
      conditions.push(
        sql`(${serviceAddons.createdAt}, ${serviceAddons.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
      );
    }

    const rows = await this.exec(tx)
      .select({
        ...getTableColumns(serviceAddons),
        createdAtText: sql<string>`to_char(${serviceAddons.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(serviceAddons)
      .where(and(...conditions))
      .orderBy(asc(serviceAddons.createdAt), asc(serviceAddons.id))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toRecord),
      nextCursor:
        rows.length > limit && last !== undefined
          ? { createdAt: last.createdAtText, id: last.id as ServiceAddonId }
          : null,
    };
  }

  async update(
    scope: TenantContext,
    id: ServiceAddonId,
    edit: ServiceAddonEdit,
    now: Date,
    tx?: unknown,
  ): Promise<ServiceAddonRecord | null> {
    const tenantId = requireTenantId(scope);
    /*
     * `kind` is not in `columnsFor`'s output for an edit, and that is the enforcement.
     *
     * `ServiceAddonEdit` omits it at the type level and this UPDATE never names the
     * column, so there is no path — typed or untyped — by which an edit changes what an
     * add-on IS. Every `service_commercial_actions` row that already bought this one is
     * append-only evidence describing a quantity in its unit.
     */
    const rows = await this.exec(tx)
      .update(serviceAddons)
      // Every edit is a new version of the rule (WP-A5): a purchase names the one it saw.
      .set({ ...columnsFor(edit), version: sql`${serviceAddons.version} + 1`, updatedAt: now })
      .where(
        and(
          eq(serviceAddons.tenantId, tenantId),
          eq(serviceAddons.id, id),
          isNull(serviceAddons.deletedAt),
        ),
      )
      .returning();
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async delete(scope: TenantContext, id: ServiceAddonId, now: Date, tx: unknown): Promise<boolean> {
    const rows = await this.exec(tx)
      .update(serviceAddons)
      .set({ status: 'INACTIVE', deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(serviceAddons.tenantId, requireTenantId(scope)),
          eq(serviceAddons.id, id),
          isNull(serviceAddons.deletedAt),
        ),
      )
      .returning({ id: serviceAddons.id });
    return rows.length > 0;
  }

  async setStatus(
    scope: TenantContext,
    id: ServiceAddonId,
    from: ServiceAddonStatus,
    to: ServiceAddonStatus,
    now: Date,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(serviceAddons)
      .set({ status: to, updatedAt: now })
      .where(
        and(
          eq(serviceAddons.tenantId, tenantId),
          eq(serviceAddons.id, id),
          eq(serviceAddons.status, from),
          isNull(serviceAddons.deletedAt),
        ),
      )
      .returning({ id: serviceAddons.id });
    return rows.length > 0;
  }

  /**
   * ACTIVE and priced, of one kind, in the operator's order.
   *
   * Both predicates are in the WHERE clause so an unpriced add-on never leaves the
   * database — `catalog.ts` is explicit that an absent price means unsellable rather
   * than free, and a surface handed one would have to invent something to render beside
   * it. There is no panel predicate here on purpose: whether the SERVICE's panel can
   * perform the operation is a different question, asked by `decideOperability` against
   * that service's own panel, and an add-on is not bound to a panel at all.
   */
  async listOfferable(
    scope: TenantContext,
    kind: ServiceAddonKind,
    currency: CurrencyCode,
    limit: number,
    within?: AddonCap,
    tx?: unknown,
  ): Promise<{ readonly items: readonly ServiceAddonRecord[]; readonly hasMore: boolean }> {
    const tenantId = requireTenantId(scope);
    /*
     * Each cap binds only the kind whose amount it measures. A time package has no bytes
     * and a traffic package no days, and `NULL <= x` is not true — so applying both to
     * every kind hid every time package behind a traffic cap, and the reverse (Codex #2
     * on PR #102).
     */
    const maxBytes = kind === 'ADD_TRAFFIC' ? (within?.maxTrafficBytes ?? null) : null;
    const maxDays = kind === 'ADD_TIME' ? (within?.maxDurationDays ?? null) : null;
    const rows = await this.exec(tx)
      .select()
      .from(serviceAddons)
      .where(
        and(
          eq(serviceAddons.tenantId, tenantId),
          eq(serviceAddons.kind, kind),
          eq(serviceAddons.status, 'ACTIVE'),
          isNotNull(serviceAddons.priceAmount),
          // The tenant's own selling unit. A row priced in what this store no longer
          // sells is one `quoteAddon` would refuse, so it is not offered either.
          eq(serviceAddons.priceCurrency, currency),
          // WP-A8: the panel's per-purchase cap, before the limit, so a page is never
          // spent on packages the panel will not sell. An ADD_TRAFFIC row always has
          // bytes and an ADD_TIME row always has days (`service_addons_amount_matches_kind`),
          // and each cap is applied only to its own kind (above).
          maxBytes === null ? undefined : lte(serviceAddons.trafficBytes, maxBytes),
          maxDays === null ? undefined : lte(serviceAddons.durationDays, maxDays),
        ),
      )
      .orderBy(asc(serviceAddons.sortOrder), asc(serviceAddons.createdAt), asc(serviceAddons.id))
      .limit(limit + 1);

    return { items: rows.slice(0, limit).map(toRecord), hasMore: rows.length > limit };
  }

  async deviceRateFor(
    scope: TenantContext,
    service: { readonly panelId: string; readonly productId: string | null },
    currency: CurrencyCode,
    tx?: unknown,
  ): Promise<ServiceAddonRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(serviceAddons)
      .where(
        and(
          eq(serviceAddons.tenantId, tenantId),
          eq(serviceAddons.kind, 'ADD_DEVICES'),
          eq(serviceAddons.status, 'ACTIVE'),
          isNotNull(serviceAddons.priceAmount),
          eq(serviceAddons.priceCurrency, currency),
          or(isNull(serviceAddons.panelId), eq(serviceAddons.panelId, service.panelId)),
          // A service with no product (a custom service) matches only an unscoped product.
          service.productId === null
            ? isNull(serviceAddons.productId)
            : or(isNull(serviceAddons.productId), eq(serviceAddons.productId, service.productId)),
        ),
      )
      .orderBy(
        // The most specific rule first: a product match, then a panel match.
        desc(sql`(${serviceAddons.productId} IS NOT NULL)`),
        desc(sql`(${serviceAddons.panelId} IS NOT NULL)`),
        asc(serviceAddons.sortOrder),
        asc(serviceAddons.createdAt),
        asc(serviceAddons.id),
      )
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }
}

/** The draft's mutable fields as columns. One place, so create and update agree. */
function columnsFor(draft: ServiceAddonEdit) {
  return {
    title: draft.title,
    sortOrder: draft.sortOrder,
    trafficBytes: draft.specification.trafficBytes,
    durationDays: draft.specification.durationDays,
    maxQuantity: draft.specification.maxQuantity ?? null,
    panelId: draft.panelId ?? null,
    productId: draft.productId ?? null,
    // Both halves of the price, or both null, written from ONE nullable value.
    priceAmount: draft.price === null ? null : draft.price.amountMinor,
    priceCurrency: draft.price === null ? null : draft.price.currency,
  };
}

function toRecord(row: typeof serviceAddons.$inferSelect): ServiceAddonRecord {
  const kind = row.kind as ServiceAddonKind;
  return {
    id: row.id as ServiceAddonId,
    kind,
    title: row.title,
    status: row.status as ServiceAddonStatus,
    sortOrder: row.sortOrder,
    /*
     * Read back as the union its kind decides, which is what
     * `service_addons_amount_matches_kind` guarantees: the field this kind reads is
     * NOT NULL and positive, and the other is NULL. The narrowing below therefore
     * describes the constraint rather than defending against it — and it throws rather
     * than defaulting, because a zero substituted here would be `UNLIMITED_TRAFFIC_BYTES`
     * and would offer a customer an unlimited allowance for the price of a package.
     */
    specification: specificationOf(row, kind),
    price:
      row.priceAmount === null || row.priceCurrency === null
        ? null
        : money(row.priceAmount, row.priceCurrency as CurrencyCode),
    panelId: row.panelId as PanelId | null,
    productId: row.productId as ProductId | null,
    version: row.version,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function specificationOf(row: typeof serviceAddons.$inferSelect, kind: ServiceAddonKind) {
  if (kind === 'ADD_DEVICES') {
    if (row.maxQuantity === null) {
      throw new Error(`add-on ${row.id} is ADD_DEVICES with no maximum quantity.`);
    }
    return { kind, trafficBytes: null, durationDays: null, maxQuantity: row.maxQuantity } as const;
  }
  if (kind === 'ADD_TRAFFIC') {
    if (row.trafficBytes === null) {
      throw new Error(`add-on ${row.id} is ADD_TRAFFIC with no traffic amount.`);
    }
    return { kind, trafficBytes: row.trafficBytes, durationDays: null } as const;
  }
  if (row.durationDays === null) {
    throw new Error(`add-on ${row.id} is ADD_TIME with no duration.`);
  }
  return { kind, trafficBytes: null, durationDays: row.durationDays } as const;
}
