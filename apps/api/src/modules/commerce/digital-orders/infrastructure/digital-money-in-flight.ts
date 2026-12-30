import { and, eq, inArray, type SQLWrapper } from 'drizzle-orm';
import { payments } from '../../../../infrastructure/persistence/schema.js';

/** The expiry sweep, stock renewal and purchase limit must agree even after order expiry. */
export function digitalMoneyInFlight(tenant: string | SQLWrapper, order: string | SQLWrapper) {
  return and(
    eq(payments.tenantId, tenant),
    eq(payments.orderId, order),
    eq(payments.businessDomain, 'DIGITAL'),
    inArray(payments.state, ['PENDING', 'UNKNOWN']),
  );
}
