import { inArray, sql, type SQLWrapper } from 'drizzle-orm';
import { SERVICE_REFUND_REQUEST_ATTENTION_STATES } from '@nexa/contracts';
import {
  orders,
  payments,
  provisioningOperations,
  refunds,
  serviceRefundRequests,
  services,
} from '../../../../infrastructure/persistence/schema.js';
import { underReviewCondition } from './drizzle-support-context.reader.js';
import { receiptReviewCondition } from '../../payments/infrastructure/payment-ops-queue-sql.js';

/** Known local commerce conditions that prevent treating a support outcome as clear. */
export function hasOpenCustomerCommerce(
  tenantId: string | SQLWrapper,
  customerId: string | SQLWrapper,
) {
  return sql`(
    EXISTS (
      SELECT 1 FROM ${payments} WHERE ${payments.tenantId} = ${tenantId}
        AND ${payments.customerId} = ${customerId}
        AND (${underReviewCondition()} OR ${receiptReviewCondition()})
    )
    OR EXISTS (
      SELECT 1 FROM ${refunds} WHERE ${refunds.tenantId} = ${tenantId}
        AND ${refunds.customerId} = ${customerId}
        AND ${refunds.state} IN ('REQUESTED', 'AWAITING_EXTERNAL')
    )
    OR EXISTS (
      SELECT 1 FROM ${serviceRefundRequests} WHERE ${serviceRefundRequests.tenantId} = ${tenantId}
        AND ${serviceRefundRequests.customerId} = ${customerId}
        AND ${inArray(serviceRefundRequests.state, SERVICE_REFUND_REQUEST_ATTENTION_STATES)}
    )
    OR EXISTS (
      SELECT 1 FROM ${orders} WHERE ${orders.tenantId} = ${tenantId}
        AND ${orders.customerId} = ${customerId}
        AND ${orders.state} = 'PAID' AND ${orders.purpose} = 'NEW_SERVICE'
        AND NOT EXISTS (
          SELECT 1 FROM ${services} WHERE ${services.tenantId} = ${tenantId}
            AND ${services.customerId} = ${customerId}
            AND ${services.orderId} = ${orders.id}
        )
    )
    OR EXISTS (
      SELECT 1 FROM ${services} WHERE ${services.tenantId} = ${tenantId}
        AND ${services.customerId} = ${customerId}
        AND (${services.state} IN ('PENDING_PROVISION', 'UNRECONCILED') OR EXISTS (
          SELECT 1 FROM ${provisioningOperations}
          WHERE ${provisioningOperations.tenantId} = ${tenantId}
            AND ${provisioningOperations.serviceId} = ${services.id}
            AND ${provisioningOperations.state} IN ('PLANNED', 'IN_FLIGHT', 'UNKNOWN')
            AND ${provisioningOperations.type} IN ('PROVISION', 'RENEW', 'CHANGE_LOCATION', 'ADD_TRAFFIC', 'ADD_TIME', 'ADD_TRAFFIC_TIME', 'ADD_DEVICES')
        ))
    )
  )`;
}
