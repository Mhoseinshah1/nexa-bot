import { sql } from 'drizzle-orm';
import type { TenantContext } from '@nexa/contracts';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { PURCHASED_AS } from '../../provisioning/application/provisioner.service.js';
import type { ReconciliationEvidence } from '../application/referral-reconciliation.js';

export async function reconciliationEvidence(
  scope: TenantContext,
  tx: TransactionScope,
): Promise<readonly ReconciliationEvidence[]> {
  const tenantId = requireTenantId(scope);
  const purchasedAs = sql.join(
    Object.entries(PURCHASED_AS).map(
      ([purpose, operation]) => sql`WHEN ${purpose} THEN ${operation}`,
    ),
    sql` `,
  );
  const result = await tx.tx.execute<ReconciliationEvidence & Record<string, unknown>>(sql`
    WITH cutover AS (
      SELECT run.id, package.finished_at
        FROM (
          SELECT tenant_id, apply_legacy_run_id, package_source_fingerprint, finished_at
            FROM legacy_nxpkg_imports
           WHERE tenant_id = ${tenantId}::uuid AND status = 'COMPLETED'
           ORDER BY finished_at DESC NULLS LAST, id DESC LIMIT 1
        ) package
        JOIN legacy_import_runs run
          ON run.tenant_id = package.tenant_id AND run.id = package.apply_legacy_run_id
         AND run.source_fingerprint = package.package_source_fingerprint
       WHERE run.mode = 'APPLY' AND run.status = 'COMPLETED' AND run.rows_imported > 0
         AND run.finished_at <= package.finished_at
    ), policy AS MATERIALIZED (
      SELECT id, entity_id, occurred_at, "after"
        FROM audit_logs
       WHERE tenant_id = ${tenantId}::uuid AND result = 'SUCCESS'
         AND ((action = 'settings.set' AND entity_type = 'Setting'
               AND entity_id IN ('referral.commission_percent', 'referral.commission_scope', 'referral.minimum_order_amount'))
              OR (action = 'features.set' AND entity_type = 'FeatureFlag' AND entity_id = 'referrals'))
    )
    SELECT o.id AS "orderId", r.id AS "referralId", r.referrer_id AS "referrerId",
           r.referee_id AS "refereeId", o.currency, o.total_amount::text AS basis,
           cutover.id AS "cutoverRunId", confirmation.id AS "confirmationId",
           payment.id AS "paymentId", delivery.id AS "deliveryId",
           referrer.status <> 'ACTIVE' AS blocked,
           EXISTS (
             SELECT 1 FROM refunds f WHERE f.tenant_id = o.tenant_id AND f.order_id = o.id
           ) OR o.state <> 'PAID' AS refund,
           EXISTS (
             SELECT 1 FROM order_referral_commissions c WHERE c.tenant_id = o.tenant_id AND c.order_id = o.id
           ) OR EXISTS (
             SELECT 1 FROM wallet_entries w WHERE w.tenant_id = o.tenant_id AND w.order_id = o.id
               AND w.reason = 'REFERRAL_COMMISSION'
           ) AS "existingCommission",
           EXISTS (
             SELECT 1 FROM order_referral_commissions c
              WHERE c.tenant_id = o.tenant_id AND c.referral_id = r.id AND c.state IN ('PENDING','EARNED')
           ) AS "existingReferralCommission",
           EXISTS (
             SELECT 1 FROM (SELECT * FROM orders WHERE business_domain = 'VPN') previous
              WHERE previous.tenant_id = o.tenant_id AND previous.customer_id = o.customer_id
                AND previous.id <> o.id AND previous.origin = 'STANDARD' AND previous.source = 'NEXA'
                AND previous.purpose <> 'TRIAL'
                AND previous.state IN ('PAID', 'REFUNDED')
                AND previous.created_at >= cutover.finished_at AND previous.confirmed_at <= o.confirmed_at
                AND previous.total_amount > 0
           ) AS "earlierPurchase",
           terms.evidence AS "historicalPolicy"
      FROM referrals r
      JOIN customers referrer ON referrer.tenant_id = r.tenant_id AND referrer.id = r.referrer_id
      JOIN (SELECT * FROM orders WHERE business_domain = 'VPN') o ON o.tenant_id = r.tenant_id AND o.customer_id = r.referee_id
      LEFT JOIN cutover ON cutover.finished_at >= r.created_at
      LEFT JOIN LATERAL (
        SELECT a.id, a.occurred_at FROM audit_logs a
         WHERE a.tenant_id = o.tenant_id AND a.entity_type = 'Order' AND a.entity_id = o.id::text
           AND a.action = 'order.confirm' AND a.result = 'SUCCESS' AND a."after"->'changed' = 'true'::jsonb
           AND a.occurred_at >= cutover.finished_at AND o.created_at >= cutover.finished_at
           AND o.origin = 'STANDARD' AND o.source = 'NEXA' AND o.purpose <> 'TRIAL'
           AND NOT EXISTS (SELECT 1 FROM legacy_import_map m
             WHERE m.tenant_id = o.tenant_id AND m.entity_id = o.id)
         ORDER BY a.occurred_at, a.id LIMIT 1
      ) confirmation ON true
      LEFT JOIN LATERAL (
        SELECT p.id, p.confirmed_at FROM (SELECT * FROM payments WHERE business_domain = 'VPN') p
         WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id AND p.customer_id = r.referee_id
           AND p.state = 'CONFIRMED' AND p.evidence_kind IS NOT NULL AND p.amount = o.total_amount
           AND p.amount > 0 AND p.currency = o.currency AND p.confirmed_at >= o.confirmed_at
           AND (p.method <> 'WALLET' OR EXISTS (
             SELECT 1 FROM wallet_entries w WHERE w.tenant_id = p.tenant_id
               AND w.payment_id = p.id AND w.order_id = o.id AND w.customer_id = p.customer_id
               AND w.direction = 'DEBIT' AND w.reason = 'PURCHASE'
               AND w.amount = p.amount AND w.currency = p.currency
           ))
         ORDER BY p.confirmed_at, p.id LIMIT 1
      ) payment ON true
      LEFT JOIN LATERAL (
        SELECT op.id FROM provisioning_operations op
         WHERE op.tenant_id = o.tenant_id AND op.order_id = o.id AND op.state = 'SUCCEEDED'
           AND op.type = (CASE o.purpose ${purchasedAs} END)
           AND op.created_at >= payment.confirmed_at
         ORDER BY op.created_at, op.id LIMIT 1
      ) delivery ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(
          CASE prior.entity_id WHEN 'referrals' THEN 'active'
               WHEN 'referral.commission_percent' THEN 'percent'
               WHEN 'referral.commission_scope' THEN 'scope' ELSE 'minimum' END,
          CASE prior.entity_id WHEN 'referrals' THEN prior."after"->'enabled' ELSE prior."after"->'value' END
        ) || jsonb_build_object('auditIds', jsonb_agg(prior.id ORDER BY prior.entity_id)) AS evidence
          FROM (
            SELECT DISTINCT ON (entity_id) id, entity_id, "after"
              FROM policy WHERE occurred_at < o.confirmed_at AND occurred_at < confirmation.occurred_at
             ORDER BY entity_id, occurred_at DESC, id DESC
          ) prior
      ) terms ON true
     WHERE r.tenant_id = ${tenantId}::uuid AND r.source = 'MIRZA' AND r.trigger = 'ON_SIGNUP'
       AND o.state IN ('PAID', 'REFUNDED') AND o.purpose <> 'WHEEL_PRIZE'
     ORDER BY o.confirmed_at NULLS LAST, o.id
  `);
  return result.rows;
}
