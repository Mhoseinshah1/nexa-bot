import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  sum,
} from 'drizzle-orm';
import type { TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  customers,
  luckyWheelAwards,
  luckyWheelConfigs,
  luckyWheelPoints,
  luckyWheelTestAwards,
  luckyWheelTestEffects,
  luckyWheelWaitReceipts,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  LiveWheelAward,
  TestWheelAward,
  WheelConfigRecord,
  WheelStore,
  WheelWaitReceipt,
} from '../application/ports.js';

const {
  tenantId: _liveTenantId,
  prizeId: _prizeId,
  ...liveAwardColumns
} = getTableColumns(luckyWheelAwards);
const { tenantId: _testTenantId, ...testAwardColumns } = getTableColumns(luckyWheelTestAwards);

@ScopeBound()
export class DrizzleLuckyWheelStore implements WheelStore {
  constructor(private readonly db: Database) {}

  async config(scope: TenantContext, tx?: TransactionScope, lock?: 'share' | 'update') {
    const query = (tx?.tx ?? this.db)
      .select()
      .from(luckyWheelConfigs)
      .where(eq(luckyWheelConfigs.tenantId, requireTenantId(scope)));
    const [row] = await (lock === undefined ? query : query.for(lock));
    if (row === undefined) return null;
    const { tenantId: _tenantId, ...config } = row;
    return config;
  }

  async initializeConfig(scope: TenantContext, tx: TransactionScope) {
    await tx.tx
      .insert(luckyWheelConfigs)
      .values({ tenantId: requireTenantId(scope) })
      .onConflictDoNothing();
  }

  async saveConfig(
    scope: TenantContext,
    config: WheelConfigRecord,
    expectedVersion: number,
    tx: TransactionScope,
  ) {
    const rows = await tx.tx
      .update(luckyWheelConfigs)
      .set(config)
      .where(
        and(
          eq(luckyWheelConfigs.tenantId, requireTenantId(scope)),
          eq(luckyWheelConfigs.version, expectedVersion),
        ),
      )
      .returning({ version: luckyWheelConfigs.version });
    return rows.length === 1;
  }

  async lock(scope: TenantContext, key: string, tx: TransactionScope) {
    await tx.tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`lucky-wheel:${requireTenantId(scope)}:${key}`}, 0))`,
    );
  }

  async liveByToken(scope: TenantContext, customerId: string, token: string, tx: TransactionScope) {
    const [row] = await tx.tx
      .select(liveAwardColumns)
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.customerId, customerId),
          eq(luckyWheelAwards.token, token),
        ),
      );
    return row ?? null;
  }

  async waitReceipt(scope: TenantContext, customerId: string, token: string, tx: TransactionScope) {
    const [receipt] = await tx.tx
      .select({
        publishedVersion: luckyWheelWaitReceipts.publishedVersion,
        awardToken: luckyWheelWaitReceipts.awardToken,
      })
      .from(luckyWheelWaitReceipts)
      .where(
        and(
          eq(luckyWheelWaitReceipts.tenantId, requireTenantId(scope)),
          eq(luckyWheelWaitReceipts.customerId, customerId),
          eq(luckyWheelWaitReceipts.token, token),
        ),
      );
    return receipt ?? null;
  }

  async recordWait(
    scope: TenantContext,
    customerId: string,
    token: string,
    receipt: WheelWaitReceipt,
    tx: TransactionScope,
  ) {
    await tx.tx.insert(luckyWheelWaitReceipts).values({
      tenantId: requireTenantId(scope),
      customerId,
      token,
      ...receipt,
    });
  }

  async ownsDeliveringOperation(scope: TenantContext, operationId: string, tx: TransactionScope) {
    const [award] = await tx.tx
      .select({ id: luckyWheelAwards.id })
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.status, 'DELIVERING'),
          sql`${luckyWheelAwards.operationIds} @> ARRAY[${operationId}::uuid]`,
        ),
      )
      .limit(1);
    return award !== undefined;
  }

  async liveById(scope: TenantContext, customerId: string, id: string, tx?: TransactionScope) {
    const query = (tx?.tx ?? this.db)
      .select(liveAwardColumns)
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.customerId, customerId),
          eq(luckyWheelAwards.id, id),
        ),
      );
    const [row] = await (tx === undefined ? query : query.for('update'));
    return row ?? null;
  }

  async liveHistory(
    scope: TenantContext,
    customerId: string,
    limit: number,
    offset = 0,
    tx?: TransactionScope,
    wonOnly = false,
  ) {
    return (tx?.tx ?? this.db)
      .select(liveAwardColumns)
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.customerId, customerId),
          wonOnly ? sql`${luckyWheelAwards.prize}->>'kind' <> 'NONE'` : undefined,
        ),
      )
      .orderBy(desc(luckyWheelAwards.createdAt), desc(luckyWheelAwards.id))
      .limit(limit)
      .offset(offset);
  }

  async activeCustomer(
    scope: TenantContext,
    customerId: string,
    telegramUserId: string,
    tx?: TransactionScope,
  ) {
    const query = (tx?.tx ?? this.db)
      .select({ id: customers.id })
      .from(customers)
      .where(
        and(
          eq(customers.tenantId, requireTenantId(scope)),
          eq(customers.id, customerId),
          eq(customers.telegramUserId, telegramUserId),
          eq(customers.status, 'ACTIVE'),
        ),
      );
    const [row] = await (tx === undefined ? query : query.for('share'));
    return row !== undefined;
  }

  async allocated(scope: TenantContext, prizeId: string, tx: TransactionScope) {
    const [row] = await tx.tx
      .select({ total: count() })
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.prizeId, prizeId),
          isNotNull(luckyWheelAwards.planSnapshot),
          or(isNull(luckyWheelAwards.reason), ne(luckyWheelAwards.reason, 'QUOTA_EXHAUSTED')),
        ),
      );
    return row?.total ?? 0;
  }

  async hasWalletDueOutside(scope: TenantContext, currency: string, tx: TransactionScope) {
    const [row] = await tx.tx
      .select({ id: luckyWheelAwards.id })
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.status, 'DELIVERING'),
          sql`${luckyWheelAwards.prize}->>'kind' = 'WALLET'`,
          sql`${luckyWheelAwards.prize}->>'currency' <> ${currency}`,
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async insertLive(scope: TenantContext, award: LiveWheelAward, tx: TransactionScope) {
    await tx.tx.insert(luckyWheelAwards).values({
      ...award,
      tenantId: requireTenantId(scope),
      prizeId: award.prize.id,
    });
  }

  async updateLive(
    scope: TenantContext,
    before: LiveWheelAward,
    after: LiveWheelAward,
    tx: TransactionScope,
  ) {
    const rows = await tx.tx
      .update(luckyWheelAwards)
      .set({
        status: after.status,
        operationIds: after.operationIds,
        serviceId: after.serviceId,
        reason: after.reason,
        checkedAt: after.checkedAt,
        resolution: after.resolution,
        resolutionNote: after.resolutionNote,
        resolvedAt: after.resolvedAt,
        resolvedByAdminId: after.resolvedByAdminId,
      })
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.id, before.id),
          eq(luckyWheelAwards.status, before.status),
          isNull(luckyWheelAwards.resolution),
        ),
      )
      .returning({ id: luckyWheelAwards.id });
    return rows.length === 1;
  }

  async due(scope: TenantContext, before: Date, limit: number) {
    return this.db
      .select(liveAwardColumns)
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.status, 'DELIVERING'),
          lt(luckyWheelAwards.checkedAt, before),
        ),
      )
      .orderBy(luckyWheelAwards.checkedAt, luckyWheelAwards.id)
      .limit(limit);
  }

  async attention(scope: TenantContext, limit: number, cursor?: string) {
    return this.db
      .select(liveAwardColumns)
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.status, 'NEEDS_ATTENTION'),
          isNull(luckyWheelAwards.resolution),
          cursor === undefined ? undefined : gt(luckyWheelAwards.id, cursor),
        ),
      )
      .orderBy(luckyWheelAwards.id)
      .limit(limit);
  }

  async liveAwardOf(scope: TenantContext, id: string, tx: TransactionScope, lock?: 'update') {
    const query = tx.tx
      .select(liveAwardColumns)
      .from(luckyWheelAwards)
      .where(
        and(eq(luckyWheelAwards.tenantId, requireTenantId(scope)), eq(luckyWheelAwards.id, id)),
      );
    const [row] = await (lock === 'update' ? query.for('update') : query);
    return row ?? null;
  }

  async addPoints(
    scope: TenantContext,
    award: LiveWheelAward,
    points: number,
    now: Date,
    tx: TransactionScope,
  ) {
    await tx.tx.insert(luckyWheelPoints).values({
      tenantId: requireTenantId(scope),
      awardId: award.id,
      customerId: award.customerId,
      points: BigInt(points),
      createdAt: now,
    });
  }

  async points(scope: TenantContext, customerId: string) {
    const [row] = await this.db
      .select({ total: sum(luckyWheelPoints.points) })
      .from(luckyWheelPoints)
      .where(
        and(
          eq(luckyWheelPoints.tenantId, requireTenantId(scope)),
          eq(luckyWheelPoints.customerId, customerId),
        ),
      );
    return row?.total ?? '0';
  }

  async testByToken(scope: TenantContext, adminId: string, token: string, tx: TransactionScope) {
    const [row] = await tx.tx
      .select(testAwardColumns)
      .from(luckyWheelTestAwards)
      .where(
        and(
          eq(luckyWheelTestAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelTestAwards.adminId, adminId),
          eq(luckyWheelTestAwards.token, token),
        ),
      );
    return row ?? null;
  }

  async testById(scope: TenantContext, adminId: string, id: string, tx?: TransactionScope) {
    const query = (tx?.tx ?? this.db)
      .select(testAwardColumns)
      .from(luckyWheelTestAwards)
      .where(
        and(
          eq(luckyWheelTestAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelTestAwards.adminId, adminId),
          eq(luckyWheelTestAwards.id, id),
        ),
      );
    const [row] = await (tx === undefined ? query : query.for('update'));
    return row ?? null;
  }

  async testHistory(
    scope: TenantContext,
    adminId: string,
    limit: number,
    offset = 0,
    wonOnly = false,
  ) {
    return this.db
      .select(testAwardColumns)
      .from(luckyWheelTestAwards)
      .where(
        and(
          eq(luckyWheelTestAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelTestAwards.adminId, adminId),
          wonOnly ? sql`${luckyWheelTestAwards.prize}->>'kind' <> 'NONE'` : undefined,
        ),
      )
      .orderBy(desc(luckyWheelTestAwards.createdAt), desc(luckyWheelTestAwards.id))
      .limit(limit)
      .offset(offset);
  }

  async insertTest(scope: TenantContext, award: TestWheelAward, tx: TransactionScope) {
    await tx.tx.insert(luckyWheelTestAwards).values({ ...award, tenantId: requireTenantId(scope) });
  }

  async deliverTest(
    scope: TenantContext,
    award: TestWheelAward,
    serviceId: string,
    tx: TransactionScope,
  ) {
    const rows = await tx.tx
      .update(luckyWheelTestAwards)
      .set({ status: 'DELIVERED', serviceId })
      .where(
        and(
          eq(luckyWheelTestAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelTestAwards.adminId, award.adminId),
          eq(luckyWheelTestAwards.id, award.id),
          eq(luckyWheelTestAwards.status, 'AWAITING_SERVICE'),
        ),
      )
      .returning({ id: luckyWheelTestAwards.id });
    return rows.length === 1;
  }

  async addTestEffect(
    scope: TenantContext,
    awardId: string,
    component: string,
    value: Record<string, string>,
    now: Date,
    tx: TransactionScope,
  ) {
    await tx.tx
      .insert(luckyWheelTestEffects)
      .values({ tenantId: requireTenantId(scope), awardId, component, value, createdAt: now });
  }
}
