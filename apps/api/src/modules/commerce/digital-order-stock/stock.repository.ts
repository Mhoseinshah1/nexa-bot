import { COMMERCE_ERROR_CODES, errors, isSystemContext, type TenantContext } from '@nexa/contracts';
import { and, asc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { withSystemScopeIn } from '../../../infrastructure/persistence/database-scope.js';
import {
  dpAllocations,
  dpInventoryItems as stock,
  dpOrderLines,
  orders,
} from '../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../infrastructure/persistence/unit-of-work.js';
import type { DigitalOrderStock, StockAllocation, StockHold, StockTarget } from './ports.js';

interface HeldItem {
  readonly id: string;
  readonly reservedUntil: Date | null;
  readonly expiresAt: Date | null;
}

type AllocationTarget = StockTarget & { readonly now: Date; readonly sellableThrough: Date };

// At most 16,000 bind values per INSERT even if the configured quantity is much larger.
const ALLOCATION_INSERT_BATCH = 2_000;

/** Every privileged query also has explicit tenant and line/variant predicates. */
export class DrizzleDigitalOrderStock implements DigitalOrderStock {
  async reserve(scope: TenantContext, input: StockHold, tx: TransactionScope): Promise<boolean> {
    validateWindow(input.now, input.sellableThrough);
    if (
      !Number.isFinite(input.until.getTime()) ||
      input.until <= input.now ||
      input.sellableThrough < input.until
    ) {
      throw invalidStockOperation();
    }
    return this.custody(scope, input, tx, async (tenantId, state) => {
      if (state !== 'DRAFT' && state !== 'AWAITING_PAYMENT') return false;
      const own = await this.lockOwned(tenantId, input, tx);
      // A replacement is part of the same reservation window. Preserve the latest
      // active deadline for every selected row, even when the old row is unsuitable.
      const until = own.reduce((deadline, item) => {
        if (
          item.reservedUntil !== null &&
          item.reservedUntil > deadline &&
          (item.expiresAt === null || item.expiresAt > input.now)
        )
          return item.reservedUntil;
        return deadline;
      }, input.until);
      const margin = input.sellableThrough.getTime() - input.until.getTime();
      const sellableThrough = new Date(until.getTime() + margin);
      validateWindow(input.now, sellableThrough);
      const selection = await this.selectComplete(tenantId, { ...input, sellableThrough }, own, tx);
      if (selection === null) {
        if (input.retryAtOnFailure !== undefined) {
          const { rowCount } = await tx.tx
            .update(dpOrderLines)
            .set({ stockRenewalRetryAt: input.retryAtOnFailure })
            .where(
              and(
                eq(dpOrderLines.tenantId, tenantId),
                eq(dpOrderLines.id, input.lineId),
                eq(dpOrderLines.salesChannel, 'EXTERNAL_WEB'),
              ),
            );
          if (rowCount !== 1) throw invalidStockOperation();
        }
        return false;
      }

      const { chosen, leftover } = selection;
      const ids = chosen.map((item) => item.id);
      const updated = await tx.tx
        .update(stock)
        .set({
          state: 'RESERVED',
          reservedOrderLineId: input.lineId,
          reservedUntil: until,
          holdVersion: sql`${stock.holdVersion} + 1`,
        })
        .where(
          and(
            eq(stock.tenantId, tenantId),
            eq(stock.variantId, input.variantId),
            inventoryIds(ids),
          ),
        );
      if (updated.rowCount !== input.quantity) throw invalidStockOperation();

      if (leftover.length > 0) await this.clearHeld(tenantId, input, tx, inventoryIds(leftover));
      return true;
    });
  }

  renew(scope: TenantContext, input: StockHold, tx: TransactionScope): Promise<boolean> {
    return this.reserve(scope, input, tx);
  }

  async allocate(
    scope: TenantContext,
    input: StockAllocation,
    tx: TransactionScope,
  ): Promise<readonly string[] | null> {
    validateWindow(input.now, input.sellableThrough);
    if (
      input.allocationIds.length !== input.quantity ||
      new Set(input.allocationIds).size !== input.quantity
    ) {
      throw invalidStockOperation();
    }

    return this.custody(scope, input, tx, async (tenantId, state) => {
      if (state !== 'AWAITING_PAYMENT' && state !== 'PAID') return null;
      const existing = await tx.tx
        .select({ id: dpAllocations.id })
        .from(dpAllocations)
        .where(
          and(
            eq(dpAllocations.tenantId, tenantId),
            eq(dpAllocations.orderLineId, input.lineId),
            eq(dpAllocations.variantId, input.variantId),
            eq(dpAllocations.reason, 'SALE'),
          ),
        )
        .orderBy(asc(dpAllocations.seq));
      if (existing.length !== 0) {
        if (existing.length !== input.quantity) throw invalidStockOperation();
        return existing.map((entry) => entry.id);
      }

      const own = await this.lockOwned(tenantId, input, tx);
      const selection = await this.selectComplete(tenantId, input, own, tx);
      if (selection === null) return null;
      const { chosen, leftover } = selection;
      const updated = await tx.tx
        .update(stock)
        .set({
          state: 'ALLOCATED',
          reservedOrderLineId: null,
          reservedUntil: null,
          holdVersion: sql`${stock.holdVersion} + 1`,
        })
        .where(
          and(
            eq(stock.tenantId, tenantId),
            eq(stock.variantId, input.variantId),
            inventoryIds(chosen.map((item) => item.id)),
          ),
        );
      if (updated.rowCount !== input.quantity) throw invalidStockOperation();

      const allocations = chosen.map((item, index) => {
        const id = input.allocationIds[index];
        if (id === undefined) throw invalidStockOperation();
        return {
          tenantId,
          id,
          orderLineId: input.lineId,
          itemId: item.id,
          variantId: input.variantId,
          seq: index + 1,
          reason: 'SALE' as const,
          createdAt: input.now,
        };
      });
      for (let offset = 0; offset < allocations.length; offset += ALLOCATION_INSERT_BATCH) {
        await tx.tx
          .insert(dpAllocations)
          .values(allocations.slice(offset, offset + ALLOCATION_INSERT_BATCH));
      }
      if (leftover.length > 0) await this.clearHeld(tenantId, input, tx, inventoryIds(leftover));
      return allocations.map((row) => row.id);
    });
  }

  async release(
    scope: TenantContext,
    input: StockTarget & { readonly expiredAsOf?: Date },
    tx: TransactionScope,
  ): Promise<number> {
    if (input.expiredAsOf !== undefined && !Number.isFinite(input.expiredAsOf.getTime())) {
      throw invalidStockOperation();
    }
    return this.custody(scope, input, tx, (tenantId) =>
      this.clearHeld(
        tenantId,
        input,
        tx,
        input.expiredAsOf === undefined ? undefined : lte(stock.reservedUntil, input.expiredAsOf),
      ),
    );
  }

  private async custody<T>(
    scope: TenantContext,
    input: StockTarget,
    tx: TransactionScope,
    work: (tenantId: string, orderState: string) => Promise<T>,
  ): Promise<T> {
    const tenantId = requireTenantId(scope);
    if (
      (!isSystemContext(tx.scope) && tx.scope.tenantId !== tenantId) ||
      !Number.isSafeInteger(input.quantity) ||
      input.quantity < 1
    )
      throw invalidStockOperation();
    return withSystemScopeIn(tx.tx, 'digital order: inventory custody', async () => {
      const [line] = await tx.tx
        .select({ state: orders.state })
        .from(dpOrderLines)
        .innerJoin(
          orders,
          and(
            eq(orders.tenantId, tenantId),
            eq(orders.id, dpOrderLines.orderId),
            eq(orders.businessDomain, 'DIGITAL'),
          ),
        )
        .where(
          and(
            eq(dpOrderLines.tenantId, tenantId),
            eq(dpOrderLines.id, input.lineId),
            eq(dpOrderLines.orderId, input.orderId),
            eq(dpOrderLines.variantId, input.variantId),
            eq(dpOrderLines.quantity, input.quantity),
            eq(dpOrderLines.businessDomain, 'DIGITAL'),
          ),
        )
        .for('update', { of: dpOrderLines });
      if (line === undefined) throw invalidStockOperation();
      return work(tenantId, line.state);
    });
  }

  private lockOwned(
    tenantId: string,
    input: StockTarget,
    tx: TransactionScope,
  ): Promise<HeldItem[]> {
    return tx.tx
      .select({
        id: stock.id,
        reservedUntil: stock.reservedUntil,
        expiresAt: stock.expiresAt,
      })
      .from(stock)
      .where(
        and(
          eq(stock.tenantId, tenantId),
          eq(stock.variantId, input.variantId),
          eq(stock.state, 'RESERVED'),
          eq(stock.reservedOrderLineId, input.lineId),
        ),
      )
      .orderBy(asc(stock.id))
      .for('update');
  }

  private async selectComplete(
    tenantId: string,
    input: AllocationTarget,
    own: readonly HeldItem[],
    tx: TransactionScope,
  ) {
    const held = own
      .filter(
        (item) =>
          item.reservedUntil !== null &&
          item.reservedUntil > input.now &&
          (item.expiresAt === null || item.expiresAt > input.sellableThrough),
      )
      .slice(0, input.quantity);
    const needed = input.quantity - held.length;
    const replacements =
      needed === 0
        ? []
        : await tx.tx
            .select({ id: stock.id })
            .from(stock)
            .where(
              and(
                eq(stock.tenantId, tenantId),
                eq(stock.variantId, input.variantId),
                or(isNull(stock.expiresAt), gt(stock.expiresAt, input.sellableThrough)),
                or(
                  eq(stock.state, 'AVAILABLE'),
                  and(eq(stock.state, 'RESERVED'), lte(stock.reservedUntil, input.now)),
                ),
              ),
            )
            .orderBy(asc(stock.expiresAt), asc(stock.id))
            .limit(needed)
            .for('update', { skipLocked: true });
    if (replacements.length !== needed) return null;
    const retained = new Set([...held, ...replacements].map((item) => item.id));
    return {
      chosen: [...held, ...replacements],
      leftover: own.filter((item) => !retained.has(item.id)).map((item) => item.id),
    };
  }

  private async clearHeld(
    tenantId: string,
    input: StockTarget,
    tx: TransactionScope,
    filter?: ReturnType<typeof lte>,
  ): Promise<number> {
    const rows = await tx.tx
      .update(stock)
      .set({
        state: 'AVAILABLE',
        reservedOrderLineId: null,
        reservedUntil: null,
        holdVersion: sql`${stock.holdVersion} + 1`,
      })
      .where(
        and(
          eq(stock.tenantId, tenantId),
          eq(stock.variantId, input.variantId),
          eq(stock.state, 'RESERVED'),
          eq(stock.reservedOrderLineId, input.lineId),
          filter,
        ),
      );
    return rows.rowCount ?? 0;
  }
}

function inventoryIds(ids: readonly string[]) {
  // A UUID array gives PostgreSQL one parameter, even for the maximum catalog quantity.
  return sql`${stock.id} = ANY(${sql.param([...ids])}::uuid[])`;
}

function validateWindow(now: Date, sellableThrough: Date): void {
  if (
    !Number.isFinite(now.getTime()) ||
    !Number.isFinite(sellableThrough.getTime()) ||
    sellableThrough < now
  ) {
    throw invalidStockOperation();
  }
}

function invalidStockOperation() {
  return errors.conflict(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'Digital stock operation could not be completed.',
  );
}
