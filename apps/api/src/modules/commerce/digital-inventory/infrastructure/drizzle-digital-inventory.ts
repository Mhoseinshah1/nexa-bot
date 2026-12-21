import { and, asc, count, eq, gt, gte, isNull, lte, or, sql } from 'drizzle-orm';
import {
  dpAllocations,
  dpInventoryDeliveries,
  dpInventoryItems,
  dpOrderLines,
  dpProducts,
  dpRevealAudits,
  dpVariants,
  orders,
} from '../../../../infrastructure/persistence/schema.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

import type {
  DeliveredInventoryOwner,
  InventoryRepository,
  NewStockItem,
  RevealReceipt,
} from '../application/ports.js';

const STOCK_PAGE_SIZE = 200;

export class DrizzleDigitalInventory implements InventoryRepository {
  async lock(tx: TransactionScope, key: string): Promise<void> {
    await tx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }

  async list(tenantId: string, now: Date, tx: TransactionScope) {
    return tx.tx
      .select({
        id: dpVariants.id,
        title: dpVariants.titleFa,
        productTitle: dpProducts.titleFa,
        availableCount: count(dpInventoryItems.id),
      })
      .from(dpVariants)
      .innerJoin(
        dpProducts,
        and(eq(dpProducts.tenantId, tenantId), eq(dpProducts.id, dpVariants.productId)),
      )
      .leftJoin(
        dpInventoryItems,
        and(
          eq(dpInventoryItems.tenantId, tenantId),
          eq(dpInventoryItems.variantId, dpVariants.id),
          eq(dpInventoryItems.state, 'AVAILABLE'),
          or(isNull(dpInventoryItems.expiresAt), gt(dpInventoryItems.expiresAt, now)),
        ),
      )
      .where(eq(dpVariants.tenantId, tenantId))
      .groupBy(dpVariants.id, dpVariants.titleFa, dpProducts.titleFa)
      .orderBy(asc(dpProducts.titleFa), asc(dpVariants.titleFa), asc(dpVariants.id));
  }

  async hasVariant(tenantId: string, variantId: string, tx: TransactionScope): Promise<boolean> {
    const rows = await tx.tx
      .select({ id: dpVariants.id })
      .from(dpVariants)
      .where(and(eq(dpVariants.tenantId, tenantId), eq(dpVariants.id, variantId)))
      .limit(1);
    return rows.length !== 0;
  }

  async stockPage(
    tenantId: string,
    variantId: string,
    after: string | undefined,
    tx: TransactionScope,
  ) {
    return tx.tx
      .select({
        id: dpInventoryItems.id,
        ciphertext: dpInventoryItems.codeCiphertext,
        keyId: dpInventoryItems.codeKeyId,
      })
      .from(dpInventoryItems)
      .where(
        and(
          eq(dpInventoryItems.tenantId, tenantId),
          eq(dpInventoryItems.variantId, variantId),
          after === undefined ? undefined : gt(dpInventoryItems.id, after),
        ),
      )
      .orderBy(asc(dpInventoryItems.id))
      .limit(STOCK_PAGE_SIZE);
  }

  async insert(rows: NewStockItem[], tx: TransactionScope): Promise<void> {
    // Drizzle's multi-row INSERT emits DEFAULT for every omitted column, requiring grants
    // on those columns. Name only the intake columns so custody remains system-writable.
    await tx.tx.execute(sql`
      INSERT INTO dp_inventory_items
        (tenant_id, id, variant_id, code_ciphertext, code_key_id, expires_at, created_at)
      VALUES ${sql.join(
        rows.map(
          (row) => sql`(
        ${row.tenantId}, ${row.id}, ${row.variantId}, ${row.codeCiphertext}, ${row.codeKeyId},
        ${row.expiresAt?.toISOString() ?? null}, ${row.createdAt.toISOString()}
      )`,
        ),
        sql`, `,
      )}
    `);
  }

  async findDelivered(
    input: DeliveredInventoryOwner & { allocationId: string },
    tx: TransactionScope,
  ) {
    const [item] = await this.deliveredInventory(input, tx)
      .where(
        and(eq(dpAllocations.tenantId, input.tenantId), eq(dpAllocations.id, input.allocationId)),
      )
      .for('share', { of: orders });
    return item;
  }

  deliveredAllocationIds(
    input: DeliveredInventoryOwner,
    after: string | null,
    limit: number,
    tx: TransactionScope,
  ) {
    const delivered = this.deliveredInventory(input, tx)
      .where(
        and(
          eq(dpAllocations.tenantId, input.tenantId),
          after === null ? undefined : gt(dpAllocations.id, after),
        ),
      )
      .as('delivered_inventory');
    return tx.tx
      .select({ id: delivered.allocationId })
      .from(delivered)
      .orderBy(asc(delivered.allocationId))
      .limit(limit);
  }

  private deliveredInventory(input: DeliveredInventoryOwner, tx: TransactionScope) {
    const { tenantId, customerId, botInstanceId, orderId, now } = input;
    return tx.tx
      .select({
        allocationId: sql<string>`${dpAllocations.id}`.as('allocation_id'),
        id: dpInventoryItems.id,
        ciphertext: dpInventoryItems.codeCiphertext,
        keyId: dpInventoryItems.codeKeyId,
      })
      .from(dpAllocations)
      .innerJoin(
        dpInventoryDeliveries,
        and(
          eq(dpInventoryDeliveries.tenantId, tenantId),
          eq(dpInventoryDeliveries.allocationId, dpAllocations.id),
          lte(dpInventoryDeliveries.deliveredAt, now),
        ),
      )
      .innerJoin(
        dpInventoryItems,
        and(
          eq(dpInventoryItems.tenantId, tenantId),
          eq(dpInventoryItems.id, dpAllocations.itemId),
          eq(dpInventoryItems.variantId, dpAllocations.variantId),
          eq(dpInventoryItems.state, 'ALLOCATED'),
        ),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, tenantId),
          eq(dpOrderLines.id, dpAllocations.orderLineId),
          eq(dpOrderLines.variantId, dpAllocations.variantId),
          eq(dpOrderLines.botInstanceId, botInstanceId),
        ),
      )
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, dpOrderLines.orderId),
          eq(orders.id, orderId),
          eq(orders.customerId, customerId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.state, 'PAID'),
        ),
      );
  }

  async revealReplay(
    tenantId: string,
    customerId: string,
    requestKey: string,
    tx: TransactionScope,
  ) {
    const [row] = await tx.tx
      .select({ allocationId: dpRevealAudits.allocationId })
      .from(dpRevealAudits)
      .where(
        and(
          eq(dpRevealAudits.tenantId, tenantId),
          eq(dpRevealAudits.customerId, customerId),
          eq(dpRevealAudits.requestKey, requestKey),
        ),
      )
      .limit(1);
    return row;
  }

  async revealCount(
    tenantId: string,
    customerId: string,
    since: Date,
    tx: TransactionScope,
  ): Promise<number> {
    const [row] = await tx.tx
      .select({ total: count() })
      .from(dpRevealAudits)
      .where(
        and(
          eq(dpRevealAudits.tenantId, tenantId),
          eq(dpRevealAudits.customerId, customerId),
          gte(dpRevealAudits.viewedAt, since),
        ),
      );
    return row?.total ?? 0;
  }

  async recordReveal(row: RevealReceipt, tx: TransactionScope): Promise<void> {
    await tx.tx.insert(dpRevealAudits).values(row);
  }
}
