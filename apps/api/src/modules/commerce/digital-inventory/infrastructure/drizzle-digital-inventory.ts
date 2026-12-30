import type { EncryptedSecret } from '@nexa/contracts';
import { withSystemScopeIn } from '../../../../infrastructure/persistence/database-scope.js';
import { and, asc, inArray, count, eq, gt, gte, isNull, lte, or, sql } from 'drizzle-orm';
import {
  dpAllocations,
  dpInventoryDeliveries,
  dpInventoryItems,
  dpInventoryDigestKeys,
  dpOrderLines,
  dpProducts,
  dpRevealAudits,
  dpVariants,
  orders,
} from '../../../../infrastructure/persistence/schema.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

import type { InventoryRepository, NewStockItem, RevealReceipt } from '../application/ports.js';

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

  async digestKey(tenantId: string, tx: TransactionScope) {
    const [row] = await tx.tx
      .select({
        ciphertext: dpInventoryDigestKeys.digestCiphertext,
        keyId: dpInventoryDigestKeys.digestKeyId,
      })
      .from(dpInventoryDigestKeys)
      .where(eq(dpInventoryDigestKeys.tenantId, tenantId));
    return row;
  }

  async createDigestKey(tenantId: string, sealed: EncryptedSecret, tx: TransactionScope) {
    await tx.tx
      .insert(dpInventoryDigestKeys)
      .values({ tenantId, digestCiphertext: sealed.ciphertext, digestKeyId: sealed.keyId })
      .onConflictDoNothing();
  }

  async existing(tenantId: string, variantId: string, digests: string[], tx: TransactionScope) {
    const rows = await tx.tx
      .select({ digest: dpInventoryItems.codeDigest })
      .from(dpInventoryItems)
      .where(
        and(
          eq(dpInventoryItems.tenantId, tenantId),
          eq(dpInventoryItems.variantId, variantId),
          inArray(dpInventoryItems.codeDigest, digests),
        ),
      );
    return rows.flatMap((row) => row.digest ?? []);
  }

  async indexBatch(
    tenantId: string,
    variantId: string,
    rows: { id: string; digest: string }[],
    tx: TransactionScope,
  ) {
    if (!('tenantId' in tx.scope) || tx.scope.tenantId !== tenantId)
      throw new Error('inventory scope mismatch');
    await withSystemScopeIn(tx.tx, 'digital inventory: index legacy item digests', async () => {
      await tx.tx.execute(sql`UPDATE dp_inventory_items AS item SET code_digest = mapped.digest
        FROM (VALUES ${sql.join(
          rows.map((row) => sql`(${row.id}::uuid,${row.digest}::text)`),
          sql`,`,
        )}) AS mapped(id,digest)
        WHERE item.tenant_id=${tenantId} AND item.variant_id=${variantId}
          AND item.id=mapped.id AND item.code_digest IS NULL`);
    });
  }

  async unindexed(tenantId: string, variantId: string, limit: number, tx: TransactionScope) {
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
          isNull(dpInventoryItems.codeDigest),
        ),
      )
      .orderBy(asc(dpInventoryItems.id))
      .limit(limit);
  }

  async insert(rows: NewStockItem[], tx: TransactionScope): Promise<void> {
    // Drizzle's multi-row INSERT emits DEFAULT for every omitted column, requiring grants
    // on those columns. Name only the intake columns so custody remains system-writable.
    await tx.tx.execute(sql`
      INSERT INTO dp_inventory_items
        (tenant_id, id, variant_id, code_ciphertext, code_key_id, code_digest, expires_at, created_at)
      VALUES ${sql.join(
        rows.map(
          (row) => sql`(
        ${row.tenantId}, ${row.id}, ${row.variantId}, ${row.codeCiphertext}, ${row.codeKeyId}, ${row.codeDigest},
        ${row.expiresAt?.toISOString() ?? null}, ${row.createdAt.toISOString()}
      )`,
        ),
        sql`, `,
      )}
    `);
  }

  async findDelivered(
    input: {
      tenantId: string;
      customerId: string;
      botInstanceId: string;
      orderId: string;
      allocationId: string;
      now: Date;
    },
    tx: TransactionScope,
  ) {
    const { tenantId, customerId, botInstanceId, orderId, allocationId, now } = input;
    const [item] = await tx.tx
      .select({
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
      )
      .where(and(eq(dpAllocations.tenantId, tenantId), eq(dpAllocations.id, allocationId)))
      .for('share', { of: orders });
    return item;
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
