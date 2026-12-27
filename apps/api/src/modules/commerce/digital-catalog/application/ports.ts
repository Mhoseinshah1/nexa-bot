import type {
  DigitalCatalogCommand,
  DigitalCatalogEntity,
  DigitalCatalogPage,
  DigitalCatalogResource,
  TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

export interface DigitalCatalogRepository {
  page(
    scope: TenantContext,
    resource: DigitalCatalogResource,
    after?: string,
  ): Promise<DigitalCatalogPage>;
  /** A mutation supplies before/after for the audit row in its transaction. */
  apply(
    scope: TenantContext,
    command: DigitalCatalogCommand,
    createdId: string,
    adminId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<{
    readonly before: DigitalCatalogEntity | null;
    readonly after: DigitalCatalogEntity;
  }>;
}
