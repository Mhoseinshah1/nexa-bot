import { and, asc, eq, sql } from 'drizzle-orm';
import { money, type CurrencyCode, type ResellerStatus, type TenantContext } from '@nexa/contracts';
import { resellerTiers, resellers } from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { MonthlyPeriod } from '../../../../infrastructure/time/monthly-period.js';
import type {
  ResellerTierListEntry,
  ResellerTierProgressionRepository,
  ResellerTierStanding,
} from '../application/reseller-tier-progression.service.js';
import type { RankedResellerTier } from '../domain/reseller-tier-progression.js';

function standingOf(row: typeof resellers.$inferSelect): ResellerTierStanding {
  return {
    customerId: row.customerId,
    tierId: row.tierId,
    assignedAt: row.tierAssignedAt ?? row.createdAt,
    evaluatedThrough: row.tierEvaluatedThrough,
  };
}

export class DrizzleResellerTierProgressionRepository implements ResellerTierProgressionRepository {
  async lockActive(
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
    skipLocked: boolean,
  ): Promise<ResellerTierStanding | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await tx.tx
      .select({ reseller: resellers })
      .from(resellers)
      .innerJoin(
        resellerTiers,
        and(eq(resellers.tenantId, resellerTiers.tenantId), eq(resellers.tierId, resellerTiers.id)),
      )
      .where(
        and(
          eq(resellers.tenantId, tenantId),
          eq(resellers.customerId, customerId),
          eq(resellers.status, 'ACTIVE'),
          sql`${resellerTiers.progressionRank} IS NOT NULL`,
        ),
      )
      .for('update', { of: resellers, ...(skipLocked ? { skipLocked: true as const } : {}) });
    return row === undefined ? null : standingOf(row.reseller);
  }

  async hasRankedStanding(
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const [row] = await tx.tx
      .select({ id: resellers.id })
      .from(resellers)
      .innerJoin(
        resellerTiers,
        and(eq(resellers.tenantId, resellerTiers.tenantId), eq(resellers.tierId, resellerTiers.id)),
      )
      .where(
        and(
          eq(resellers.tenantId, tenantId),
          eq(resellers.customerId, customerId),
          eq(resellers.status, 'ACTIVE'),
          sql`${resellerTiers.progressionRank} IS NOT NULL`,
        ),
      );
    return row !== undefined;
  }

  async lockDue(
    scope: TenantContext,
    period: MonthlyPeriod,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly ResellerTierStanding[]> {
    const tenantId = requireTenantId(scope);
    const rows = await tx.tx
      .select({ reseller: resellers })
      .from(resellers)
      .innerJoin(
        resellerTiers,
        and(eq(resellers.tenantId, resellerTiers.tenantId), eq(resellers.tierId, resellerTiers.id)),
      )
      .where(
        and(
          eq(resellers.tenantId, tenantId),
          eq(resellers.status, 'ACTIVE'),
          sql`${resellerTiers.progressionChangedAt} < ${period.end.toISOString()}::timestamptz`,
          sql`coalesce(${resellers.tierAssignedAt}, ${resellers.createdAt}) < ${period.end.toISOString()}::timestamptz`,
          sql`(${resellers.tierEvaluatedThrough} IS NULL OR ${resellers.tierEvaluatedThrough} < ${period.end.toISOString()}::timestamptz)`,
        ),
      )
      .orderBy(asc(resellers.customerId))
      .limit(limit)
      .for('update', { of: resellers, skipLocked: true });
    return rows.map(({ reseller }) => standingOf(reseller));
  }

  async shareRankedTiers(
    scope: TenantContext,
    tx: TransactionScope,
  ): Promise<readonly RankedResellerTier[]> {
    const tenantId = requireTenantId(scope);
    const rows = await tx.tx
      .select()
      .from(resellerTiers)
      .where(
        and(
          eq(resellerTiers.tenantId, tenantId),
          sql`${resellerTiers.progressionRank} IS NOT NULL`,
        ),
      )
      .orderBy(asc(resellerTiers.progressionRank))
      .for('share');
    return rows
      .flatMap((row) =>
        row.progressionRank === null ||
        row.progressionChangedAt === null ||
        row.monthlyMinimumAmount === null ||
        row.monthlyMinimumCurrency === null
          ? []
          : [
              {
                id: row.id,
                name: row.name,
                rank: row.progressionRank,
                changedAt: row.progressionChangedAt,
                minimum: money(
                  row.monthlyMinimumAmount,
                  row.monthlyMinimumCurrency as CurrencyCode,
                ),
              },
            ],
      )
      .sort((left, right) => left.rank - right.rank);
  }

  async readStanding(
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
  ): Promise<(ResellerTierStanding & { readonly status: ResellerStatus }) | null> {
    const [row] = await tx.tx
      .select()
      .from(resellers)
      .where(
        and(eq(resellers.tenantId, requireTenantId(scope)), eq(resellers.customerId, customerId)),
      );
    return row === undefined ? null : { ...standingOf(row), status: row.status as ResellerStatus };
  }

  async readTiers(
    scope: TenantContext,
    tx: TransactionScope,
  ): Promise<readonly ResellerTierListEntry[]> {
    const rows = await tx.tx
      .select()
      .from(resellerTiers)
      .where(eq(resellerTiers.tenantId, requireTenantId(scope)))
      .orderBy(asc(resellerTiers.progressionRank), asc(resellerTiers.name));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      rank: row.progressionRank,
      changedAt: row.progressionChangedAt,
      minimum:
        row.monthlyMinimumAmount === null || row.monthlyMinimumCurrency === null
          ? null
          : money(row.monthlyMinimumAmount, row.monthlyMinimumCurrency as CurrencyCode),
    }));
  }

  async apply(
    scope: TenantContext,
    standing: ResellerTierStanding,
    nextTierId: string,
    evaluatedThrough: Date | null,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const [applied] = await tx.tx
      .update(resellers)
      .set({
        tierId: nextTierId,
        tierEvaluatedThrough: evaluatedThrough,
        ...(nextTierId === standing.tierId ? {} : { updatedAt: now }),
      })
      .where(
        and(
          eq(resellers.tenantId, tenantId),
          eq(resellers.customerId, standing.customerId),
          eq(resellers.tierId, standing.tierId),
          eq(resellers.status, 'ACTIVE'),
        ),
      )
      .returning({ id: resellers.id });
    if (applied === undefined)
      throw new Error('Locked reseller standing changed during progression.');
  }
}
