import type { TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../infrastructure/persistence/unit-of-work.js';

export interface StockTarget {
  readonly orderId: string;
  readonly lineId: string;
  readonly variantId: string;
  readonly quantity: number;
}

export interface StockHold extends StockTarget {
  readonly now: Date;
  readonly until: Date;
  /** Items expiring at or before this cutoff are unsuitable. */
  readonly sellableThrough: Date;
  /** Earliest retry when a web payment's existing hold cannot be renewed. */
  readonly retryAtOnFailure?: Date;
}

export interface StockAllocation extends StockTarget {
  readonly now: Date;
  readonly sellableThrough: Date;
  readonly allocationIds: readonly string[];
}

export interface DigitalOrderStock {
  /** The caller already holds the parent order lock and sampled the clock under it. */
  reserve(scope: TenantContext, input: StockHold, tx: TransactionScope): Promise<boolean>;
  renew(scope: TenantContext, input: StockHold, tx: TransactionScope): Promise<boolean>;
  allocate(
    scope: TenantContext,
    input: StockAllocation,
    tx: TransactionScope,
  ): Promise<readonly string[] | null>;
  release(
    scope: TenantContext,
    input: StockTarget & { readonly expiredAsOf?: Date },
    tx: TransactionScope,
  ): Promise<number>;
}
