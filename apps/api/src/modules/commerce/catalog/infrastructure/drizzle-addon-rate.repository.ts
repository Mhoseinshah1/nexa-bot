import { and, asc, count, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { ADDON_QUANTITY_STEP, type AddonRateKind, type TenantContext } from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { serviceAddonRates } from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { AddonRateRecord, AddonRateRepository } from '../application/addon-rate.service.js';

const toRecord = ({
  tenantId: _tenantId,
  createdAt: _createdAt,
  deletedAt: _deletedAt,
  // A larger one stored before `ADDON_QUANTITY_STEP` is not obeyed any more.
  step: _step,
  ...rate
}: typeof serviceAddonRates.$inferSelect): AddonRateRecord => rate;

/** Every rate an operator still has. A purchase carries its own copy and never reads one here. */
const listed = (scope: TenantContext) =>
  and(eq(serviceAddonRates.tenantId, requireTenantId(scope)), isNull(serviceAddonRates.deletedAt));

@ScopeBound()
export class DrizzleAddonRateRepository implements AddonRateRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  async list(scope: TenantContext) {
    const rows = await this.db
      .select()
      .from(serviceAddonRates)
      .where(listed(scope))
      .orderBy(asc(serviceAddonRates.kind), asc(serviceAddonRates.id));
    return rows.map(toRecord);
  }

  async count(scope: TenantContext, tx: TransactionScope) {
    const [row] = await tx.tx
      .select({ total: count() })
      .from(serviceAddonRates)
      .where(listed(scope));
    return row?.total ?? 0;
  }

  async findById(scope: TenantContext, id: string, tx?: unknown) {
    const [row] = await this.exec(tx)
      .select()
      .from(serviceAddonRates)
      .where(and(listed(scope), eq(serviceAddonRates.id, id)));
    return row === undefined ? null : toRecord(row);
  }

  async insert(scope: TenantContext, rate: AddonRateRecord, tx: TransactionScope) {
    await tx.tx.insert(serviceAddonRates).values({
      ...rate,
      step: ADDON_QUANTITY_STEP,
      tenantId: requireTenantId(scope),
      createdAt: rate.updatedAt,
    });
  }

  async update(
    scope: TenantContext,
    { id, ...rate }: AddonRateRecord,
    expected: number,
    tx: TransactionScope,
  ) {
    const rows = await tx.tx
      .update(serviceAddonRates)
      .set({ ...rate, step: ADDON_QUANTITY_STEP })
      .where(
        and(listed(scope), eq(serviceAddonRates.id, id), eq(serviceAddonRates.version, expected)),
      )
      .returning({ id: serviceAddonRates.id });
    return rows.length === 1;
  }

  async delete(scope: TenantContext, id: string, now: Date, tx: TransactionScope) {
    const rows = await tx.tx
      .update(serviceAddonRates)
      .set({ active: false, deletedAt: now, updatedAt: now })
      .where(and(listed(scope), eq(serviceAddonRates.id, id)))
      .returning({ id: serviceAddonRates.id });
    return rows.length === 1;
  }

  async rateFor(
    scope: TenantContext,
    kind: AddonRateKind,
    service: { readonly panelId: string; readonly productId: string | null },
    currency: string,
    tx?: unknown,
  ) {
    const { panelId, productId } = serviceAddonRates;
    const [row] = await this.exec(tx)
      .select()
      .from(serviceAddonRates)
      .where(
        and(
          eq(serviceAddonRates.tenantId, requireTenantId(scope)),
          eq(serviceAddonRates.kind, kind),
          eq(serviceAddonRates.active, true),
          eq(serviceAddonRates.currency, currency as AddonRateRecord['currency']),
          or(isNull(panelId), eq(panelId, service.panelId)),
          // A service with no product, an attached one included, takes only an unscoped rate.
          service.productId === null
            ? isNull(productId)
            : or(isNull(productId), eq(productId, service.productId)),
        ),
      )
      .orderBy(
        desc(sql`(${productId} IS NOT NULL)`),
        desc(sql`(${panelId} IS NOT NULL)`),
        asc(serviceAddonRates.createdAt),
        asc(serviceAddonRates.id),
      )
      .limit(1);
    return row === undefined ? null : toRecord(row);
  }
}
