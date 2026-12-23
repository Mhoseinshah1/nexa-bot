import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  sql,
  sum,
  type SQL,
} from 'drizzle-orm';
import { asId, type Calendar, type LuckyWheelPrize, type TenantContext } from '@nexa/contracts';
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
  tenants,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { IntlTimePeriodResolver } from '../../../../infrastructure/time/report-calendar.js';
import type { Held, WheelUsage } from '../domain/economics.js';
import type {
  LiveWheelAward,
  TestWheelAward,
  WheelConfigRecord,
  WheelPeriods,
  WheelStore,
  WheelWaitReceipt,
} from '../application/ports.js';

const {
  tenantId: _liveTenantId,
  prizeId: _prizeId,
  ...liveAwardColumns
} = getTableColumns(luckyWheelAwards);
/**
 * What one award holds. A confirmed non-delivery gives it back, and so does a reward given up; an award recorded over an exhausted
 * quota never held anything, unless somebody then gave it by hand.
 */
const HOLDING = sql<'NONE' | 'RELEASED' | 'DELIVERED' | 'RESERVED'>`CASE
  WHEN ${luckyWheelAwards.nonDeliveryConfirmed} THEN 'RELEASED'
  WHEN ${luckyWheelAwards.status} = 'DELIVERED'
    OR ${luckyWheelAwards.resolution} = 'DELIVERED_BY_HAND' THEN 'DELIVERED'
  WHEN ${luckyWheelAwards.reason} = 'QUOTA_EXHAUSTED' THEN 'NONE'
  WHEN ${luckyWheelAwards.status} = 'FORFEITED' THEN 'RELEASED'
  ELSE 'RESERVED' END`;
const WON_SOMETHING = sql`${luckyWheelAwards.prize}->>'kind' <> 'NONE'`;
/** A wallet prize is worth its amount; anything else what the owner said, or nothing known. */
const VALUE = sql`CASE WHEN ${luckyWheelAwards.prize}->>'kind' = 'WALLET'
  THEN ${luckyWheelAwards.prize} ELSE ${luckyWheelAwards.prize}->'accountingValue' END`;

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
    const {
      tenantId: _tenantId,
      budgetDailyMinor,
      budgetMonthlyMinor,
      budgetCurrency,
      ...config
    } = row;
    return {
      ...config,
      budget:
        budgetCurrency === null
          ? null
          : {
              dailyMinor: budgetDailyMinor?.toString() ?? null,
              monthlyMinor: budgetMonthlyMinor?.toString() ?? null,
              currency: budgetCurrency,
            },
    };
  }

  async initializeConfig(scope: TenantContext, tx: TransactionScope) {
    await tx.tx
      .insert(luckyWheelConfigs)
      .values({ tenantId: requireTenantId(scope) })
      .onConflictDoNothing();
  }

  async saveConfig(
    scope: TenantContext,
    { budget, ...config }: WheelConfigRecord,
    expectedVersion: number,
    tx: TransactionScope,
  ) {
    const minor = (value: string | null | undefined) => (value == null ? null : BigInt(value));
    const rows = await tx.tx
      .update(luckyWheelConfigs)
      .set({
        ...config,
        budgetDailyMinor: minor(budget?.dailyMinor),
        budgetMonthlyMinor: minor(budget?.monthlyMinor),
        budgetCurrency: budget?.currency ?? null,
      })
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

  async latestLive(scope: TenantContext, customerId: string, tx?: TransactionScope) {
    const [row] = await this.newestLive(scope, customerId, undefined, tx);
    return row ?? null;
  }

  async unclaimedLive(scope: TenantContext, customerId: string, tx?: TransactionScope) {
    const waiting = eq(luckyWheelAwards.status, 'AWAITING_SERVICE');
    const [row] = await this.newestLive(scope, customerId, waiting, tx);
    return row ?? null;
  }

  private newestLive(
    scope: TenantContext,
    customerId: string,
    which: SQL | undefined,
    tx?: TransactionScope,
  ) {
    return (tx?.tx ?? this.db)
      .select(liveAwardColumns)
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelAwards.customerId, customerId),
          which,
        ),
      )
      .orderBy(desc(luckyWheelAwards.createdAt), desc(luckyWheelAwards.id))
      .limit(1);
  }

  async customerOf(scope: TenantContext, telegramUserId: string) {
    const [row] = await this.db
      .select({ id: customers.id })
      .from(customers)
      .where(
        and(
          eq(customers.tenantId, requireTenantId(scope)),
          eq(customers.telegramUserId, telegramUserId),
          eq(customers.status, 'ACTIVE'),
        ),
      );
    return row === undefined ? null : asId<'UserId'>(row.id);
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

  async periodsAt(scope: TenantContext, at: Date, tx?: TransactionScope): Promise<WheelPeriods> {
    const tenantId = requireTenantId(scope);
    const [row] = await (tx?.tx ?? this.db)
      .select({ timezone: tenants.displayTimezone, calendar: tenants.calendar })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (row === undefined) throw new Error(`tenant ${tenantId} not found`);
    const presentation = { timezone: row.timezone, calendar: row.calendar as Calendar };
    const resolver = new IntlTimePeriodResolver({ now: () => at });
    const day = resolver.resolve('TODAY', presentation);
    const month = resolver.resolve('THIS_MONTH', presentation);
    return { dayStart: day.start, dayEnd: day.end, monthStart: month.start, monthEnd: month.end };
  }

  async usage(
    scope: TenantContext,
    { dayStart, dayEnd, monthStart, monthEnd }: WheelPeriods,
    currency: string | null,
    prizes: readonly LuckyWheelPrize[],
    tx?: TransactionScope,
  ): Promise<WheelUsage> {
    const tenantId = requireTenantId(scope);
    const db = tx?.tx ?? this.db;
    const { createdAt } = luckyWheelAwards;
    const inDay = sql`${createdAt} >= ${dayStart.toISOString()} AND ${createdAt} < ${dayEnd.toISOString()}`;
    const inMonth = sql`${createdAt} >= ${monthStart.toISOString()} AND ${createdAt} < ${monthEnd.toISOString()}`;
    const ids = prizes.filter(({ kind }) => kind !== 'NONE').map(({ id }) => id);
    const counted =
      ids.length === 0
        ? []
        : await db
            .select({
              prizeId: luckyWheelAwards.prizeId,
              holding: HOLDING,
              total: sql<number>`count(*)::int`,
              today: sql<number>`(count(*) FILTER (WHERE ${inDay}))::int`,
              month: sql<number>`(count(*) FILTER (WHERE ${inMonth}))::int`,
            })
            .from(luckyWheelAwards)
            .where(
              and(eq(luckyWheelAwards.tenantId, tenantId), inArray(luckyWheelAwards.prizeId, ids)),
            )
            .groupBy(luckyWheelAwards.prizeId, sql`2`);
    // The money of the period is everybody's, so that a prize since removed still counts.
    const amount = sql`(${VALUE}->>'amountMinor')::numeric`;
    const valued = sql`${VALUE}->>'currency' = ${currency}`;
    const money = await db
      .select({
        holding: HOLDING,
        today: sql<string>`coalesce(sum(${amount}) FILTER (WHERE ${valued} AND ${inDay}), 0)::text`,
        month: sql<string>`coalesce(sum(${amount}) FILTER (WHERE ${valued}), 0)::text`,
        unvalued: sql<number>`(count(*) FILTER (WHERE (${valued}) IS NOT TRUE))::int`,
      })
      .from(luckyWheelAwards)
      .where(
        and(
          eq(luckyWheelAwards.tenantId, tenantId),
          WON_SOMETHING,
          gte(createdAt, monthStart),
          lt(createdAt, monthEnd),
        ),
      )
      .groupBy(sql`1`);

    const held = <Row extends { holding: string }, Amount>(
      rows: readonly Row[],
      read: (row: Row) => Amount,
      nothing: Amount,
    ): Held<Amount> => {
      const of = (holding: string) => {
        const row = rows.find((one) => one.holding === holding);
        return row === undefined ? nothing : read(row);
      };
      return { reserved: of('RESERVED'), delivered: of('DELIVERED'), released: of('RELEASED') };
    };
    return {
      prizes: new Map(
        ids.map((id) => {
          const own = counted.filter(({ prizeId }) => prizeId === id);
          return [
            id,
            {
              total: held(own, (row) => row.total, 0),
              today: held(own, (row) => row.today, 0),
              month: held(own, (row) => row.month, 0),
            },
          ];
        }),
      ),
      today: held(money, (row) => BigInt(row.today), 0n),
      month: held(money, (row) => BigInt(row.month), 0n),
      unvaluedThisMonth: money
        .filter(({ holding }) => holding === 'RESERVED' || holding === 'DELIVERED')
        .reduce((sum, row) => sum + row.unvalued, 0),
    };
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
        nonDeliveryConfirmed: after.nonDeliveryConfirmed,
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

  async unclaimedTest(scope: TenantContext, adminId: string) {
    const [row] = await this.db
      .select(testAwardColumns)
      .from(luckyWheelTestAwards)
      .where(
        and(
          eq(luckyWheelTestAwards.tenantId, requireTenantId(scope)),
          eq(luckyWheelTestAwards.adminId, adminId),
          // A scenario is a web simulation, which nobody continues in the bot.
          isNull(luckyWheelTestAwards.scenario),
        ),
      )
      .orderBy(desc(luckyWheelTestAwards.createdAt), desc(luckyWheelTestAwards.id))
      .limit(1);
    return row?.status === 'AWAITING_SERVICE' ? row : null;
  }

  async insertTest(scope: TenantContext, award: TestWheelAward, tx: TransactionScope) {
    await tx.tx.insert(luckyWheelTestAwards).values({ ...award, tenantId: requireTenantId(scope) });
  }

  async settleTest(
    scope: TenantContext,
    award: TestWheelAward,
    to: { readonly status: 'DELIVERED' | 'FORFEITED'; readonly serviceId: string | null },
    tx: TransactionScope,
  ) {
    const rows = await tx.tx
      .update(luckyWheelTestAwards)
      .set({ status: to.status, serviceId: to.serviceId })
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
