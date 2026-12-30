import { sql, type SQL } from 'drizzle-orm';
import { AUTOMATIC_REFUND_CHANNEL, AUTOMATIC_REFUND_REASON } from '@nexa/contracts';

/**
 * Applies only to estimated supply on the outer orders row. A completed automatic
 * credit is evidence of failed delivery, an operator typing the same reason is not.
 * A successful fulfillment of this order takes precedence over conflicting evidence.
 * Failed free add-ons have no monetary refund row.
 */
export const supplyEstimateEligible = sql<boolean>`(
  orders.state <> 'REFUNDED' OR orders.business_domain <> 'VPN'
  OR orders.source <> 'NEXA' OR orders.origin <> 'STANDARD'
  OR NOT (
    (orders.total_amount = 0 AND orders.purpose IN ('ADD_TRAFFIC','ADD_TIME'))
    OR EXISTS (
      SELECT 1 FROM payments paid
        JOIN refunds r ON r.tenant_id = paid.tenant_id AND r.payment_id = paid.id
          AND r.order_id = paid.order_id AND r.currency = paid.currency
       WHERE paid.tenant_id = orders.tenant_id AND paid.order_id = orders.id
         AND paid.state = 'CONFIRMED' AND r.state = 'COMPLETED'
         AND r.channel = ${AUTOMATIC_REFUND_CHANNEL} AND r.reason = ${AUTOMATIC_REFUND_REASON}
         AND r.requested_by_admin_id IS NULL AND r.completed_by_admin_id IS NULL
    )
  )
  OR EXISTS (
    SELECT 1 FROM provisioning_operations op
     WHERE op.tenant_id = orders.tenant_id AND op.order_id = orders.id AND op.state = 'SUCCEEDED'
       AND op.type IN ('PROVISION','RENEW','ADD_TIME','ADD_TRAFFIC','ADD_TRAFFIC_TIME','ADD_DEVICES','CHANGE_LOCATION')
  )
)`;

/** The same trial can be costed, listed and estimated, but never becomes revenue. */
export function deliveredTrial(o: SQL): SQL {
  return sql`(${o}.source = 'NEXA' AND ${o}.origin = 'STANDARD' AND ${o}.business_domain = 'VPN'
    AND ${o}.state IN ('PAID', 'REFUNDED') AND ${o}.purpose = 'TRIAL' AND ${o}.total_amount = 0
    AND EXISTS (
      SELECT 1 FROM services issued
        JOIN provisioning_operations delivery
          ON delivery.tenant_id = issued.tenant_id AND delivery.service_id = issued.id
       WHERE issued.tenant_id = ${o}.tenant_id AND issued.order_id = ${o}.id AND issued.source = 'NEXA'
         AND delivery.type = 'PROVISION' AND delivery.state = 'SUCCEEDED'
    ))`;
}
