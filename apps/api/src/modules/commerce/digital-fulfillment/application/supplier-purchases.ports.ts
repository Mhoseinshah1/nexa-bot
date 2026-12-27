import type {
  DigitalSupplierCommand,
  DigitalSupplierPurchasePage,
  DigitalSupplierStart,
  TenantContext,
  digitalSupplierCatalogSchema,
  digitalSupplierOptionsSchema,
} from '@nexa/contracts';
import type { z } from 'zod';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

type Purchase = DigitalSupplierPurchasePage['items'][number];

export interface SupplierRepository {
  catalog(
    scope: TenantContext,
    tx: TransactionScope,
  ): Promise<z.infer<typeof digitalSupplierCatalogSchema>>;
  configure(
    scope: TenantContext,
    command: DigitalSupplierCommand,
    id: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
  options(
    scope: TenantContext,
    stepId: string,
    operatorId: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<z.infer<typeof digitalSupplierOptionsSchema>['items']>;
  plan(
    scope: TenantContext,
    stepId: string,
    intentId: string,
    input: DigitalSupplierStart,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
  purchases(
    scope: TenantContext,
    query: { status?: Purchase['status'] | undefined; cursor?: string | undefined; limit: number },
    tx: TransactionScope,
  ): Promise<Purchase[]>;
  reconcile(
    scope: TenantContext,
    intentId: string,
    reviewerId: string,
    actualTotal: bigint,
    reference: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
}
