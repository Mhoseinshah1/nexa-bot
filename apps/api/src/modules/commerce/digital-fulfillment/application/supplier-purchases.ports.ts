import type {
  CurrencyCode,
  SupplierEvidenceRow,
  SupplierReportQuery,
  DigitalSupplierCommand,
  DigitalSupplierSimulation,
  DigitalSupplierPurchasePage,
  DigitalSupplierStart,
  TenantContext,
  digitalSupplierCatalogSchema,
  digitalSupplierOptionsSchema,
} from '@nexa/contracts';
import type { z } from 'zod';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

type Purchase = DigitalSupplierPurchasePage['items'][number];
export interface SupplierConfigurationChange {
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown>;
}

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
  ): Promise<SupplierConfigurationChange | 'UNCHANGED' | null>;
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
  ): Promise<string | null>;
  simulate(
    scope: TenantContext,
    intentId: string,
    operatorId: string,
    command: DigitalSupplierSimulation,
    at: Date,
    tx: TransactionScope,
  ): Promise<SupplierConfigurationChange | null>;
  report(
    scope: TenantContext,
    query: SupplierReportQuery,
    tx: TransactionScope,
  ): Promise<SupplierEvidenceRow[]>;
  purchases(
    scope: TenantContext,
    query: { status?: Purchase['status'] | undefined; cursor?: string | undefined; limit: number },
    tx: TransactionScope,
  ): Promise<Purchase[]>;
  lockPurchase(scope: TenantContext, intentId: string, tx: TransactionScope): Promise<void>;
  canReview(
    scope: TenantContext,
    intentId: string,
    observationId: string,
    tx: TransactionScope,
  ): Promise<boolean>;
  reconcile(
    scope: TenantContext,
    intentId: string,
    reviewerId: string,
    actualTotal: bigint,
    reference: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<{ orderId: string; currency: CurrencyCode; supplierName: string } | null>;
}
