import { and, asc, eq, gt } from 'drizzle-orm';
import {
  money,
  type BusinessDomain,
  type BusinessDomainScope,
  type CurrencyCode,
  type TenantContext,
} from '@nexa/contracts';
import type { Database, Executor } from './database.js';
import { ScopeBound } from './database-scope.js';
import { orders, payments } from './schema.js';
import { requireTenantId } from './unit-of-work.js';

type DomainCursors = Readonly<Partial<Record<BusinessDomain, string>>>;

interface DomainPage<Header> {
  readonly items: readonly Header[];
  readonly nextCursor: string | null;
}

type DomainPages<Header> = Readonly<Partial<Record<BusinessDomain, DomainPage<Header>>>>;

function pageOf<Header extends { readonly id: string }>(
  rows: readonly Header[],
  limit: number,
): DomainPage<Header> {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}

async function byDomain<Header>(
  domainScope: BusinessDomainScope,
  limit: number,
  read: (domain: BusinessDomain) => Promise<DomainPage<Header>>,
): Promise<DomainPages<Header>> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Business domain page size must be between 1 and 100.');
  }
  switch (domainScope) {
    case 'VPN':
      return { VPN: await read('VPN') };
    case 'DIGITAL':
      return { DIGITAL: await read('DIGITAL') };
    case 'ALL': {
      const [vpn, digital] = await Promise.all([read('VPN'), read('DIGITAL')]);
      return { VPN: vpn, DIGITAL: digital };
    }
    default:
      throw new Error('Unsupported business domain scope.');
  }
}

/**
 * Common financial headers for an internal reader with an explicit business scope.
 * Existing VPN services keep their existing repositories. A caller of this reader
 * must authorize the requested business scope before using it. Tenant scoping
 * remains mandatory and the result does not contain provisioning or gateway data.
 */
@ScopeBound()
export class CommercialDomainReader {
  constructor(private readonly db: Database) {}

  listOrders(
    scope: TenantContext,
    domainScope: BusinessDomainScope,
    limit: number,
    cursors: DomainCursors = {},
    tx: Executor = this.db,
  ) {
    const tenantId = requireTenantId(scope);
    return byDomain(domainScope, limit, async (domain) => {
      const after = cursors[domain];
      const rows = await tx
        .select({
          id: orders.id,
          customerId: orders.customerId,
          purpose: orders.purpose,
          state: orders.state,
          amount: orders.totalAmount,
          currency: orders.currency,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .where(
          and(
            eq(orders.tenantId, tenantId),
            eq(orders.businessDomain, domain),
            after === undefined ? undefined : gt(orders.id, after),
          ),
        )
        .orderBy(asc(orders.id))
        .limit(limit + 1);
      return pageOf(
        rows.map(({ amount, currency, ...row }) => ({
          ...row,
          businessDomain: domain,
          total: money(amount, currency as CurrencyCode),
        })),
        limit,
      );
    });
  }

  listPayments(
    scope: TenantContext,
    domainScope: BusinessDomainScope,
    limit: number,
    cursors: DomainCursors = {},
    tx: Executor = this.db,
  ) {
    const tenantId = requireTenantId(scope);
    return byDomain(domainScope, limit, async (domain) => {
      const after = cursors[domain];
      const rows = await tx
        .select({
          id: payments.id,
          customerId: payments.customerId,
          orderId: payments.orderId,
          method: payments.method,
          state: payments.state,
          amount: payments.amount,
          currency: payments.currency,
          createdAt: payments.createdAt,
        })
        .from(payments)
        .where(
          and(
            eq(payments.tenantId, tenantId),
            eq(payments.businessDomain, domain),
            after === undefined ? undefined : gt(payments.id, after),
          ),
        )
        .orderBy(asc(payments.id))
        .limit(limit + 1);
      return pageOf(
        rows.map(({ amount, currency, ...row }) => ({
          ...row,
          businessDomain: domain,
          amount: money(amount, currency as CurrencyCode),
        })),
        limit,
      );
    });
  }
}
