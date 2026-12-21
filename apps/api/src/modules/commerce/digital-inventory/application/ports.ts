import type { EncryptedSecret } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface StockCode extends EncryptedSecret {
  id: string;
}

export interface NewStockItem {
  id: string;
  tenantId: string;
  variantId: string;
  codeCiphertext: string;
  codeKeyId: string;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface RevealReceipt {
  tenantId: string;
  id: string;
  customerId: string;
  allocationId: string;
  requestKey: string;
  viewedAt: Date;
}

export interface DeliveredInventoryOwner {
  tenantId: string;
  customerId: string;
  botInstanceId: string;
  orderId: string;
  now: Date;
}

export interface InventoryRepository {
  lock(tx: TransactionScope, key: string): Promise<void>;
  list(
    tenantId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<
    {
      id: string;
      title: string;
      productTitle: string;
      availableCount: number;
    }[]
  >;
  hasVariant(tenantId: string, variantId: string, tx: TransactionScope): Promise<boolean>;
  stockPage(
    tenantId: string,
    variantId: string,
    after: string | undefined,
    tx: TransactionScope,
  ): Promise<StockCode[]>;
  insert(rows: NewStockItem[], tx: TransactionScope): Promise<void>;
  deliveredAllocationIds(
    input: DeliveredInventoryOwner,
    after: string | null,
    limit: number,
    tx: TransactionScope,
  ): Promise<{ id: string }[]>;
  findDelivered(
    input: DeliveredInventoryOwner & { allocationId: string },
    tx: TransactionScope,
  ): Promise<StockCode | undefined>;
  revealReplay(
    tenantId: string,
    customerId: string,
    requestKey: string,
    tx: TransactionScope,
  ): Promise<{ allocationId: string } | undefined>;
  revealCount(
    tenantId: string,
    customerId: string,
    since: Date,
    tx: TransactionScope,
  ): Promise<number>;
  recordReveal(row: RevealReceipt, tx: TransactionScope): Promise<void>;
}
