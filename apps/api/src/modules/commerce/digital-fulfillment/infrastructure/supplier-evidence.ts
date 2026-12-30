import { sql, type SQL } from 'drizzle-orm';
import {
  costFxSchema,
  ledgerReasonsIn,
  type SupplierEvidenceRow,
  type SupplierReportQuery,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  currentSupplierCost,
  supplierAtPurchase,
} from '../../costs/infrastructure/supplier-cost.js';
import { tonPaysMerchantFee } from '../../costs/infrastructure/provider-fee.js';
import { COST_CTES, SALE } from '../../reporting/infrastructure/drizzle-profit.reader.js';

export function latestSupplierEvidence(tenant: SQL, order: SQL, intent: SQL) {
  return sql`
 SELECT r.*, (
    SELECT a.after->>'reference' FROM audit_logs a
    WHERE a.tenant_id=${tenant} AND a.entity_type='DigitalSupplier'
      AND a.entity_id=${intent}::text AND a.action='digital.supplier.review'
      AND a.result='SUCCESS' AND a.after->>'observationId'=r.id::text
    ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1
 ) AS review_ref FROM (${currentSupplierCost(tenant, order, intent)}) r`;
}

export function supplierHistory(tenantId: string) {
  return sql`purchases AS MATERIALIZED (
      SELECT b.*, ${supplierAtPurchase(sql`b.tenant_id`, sql`b.intent_id`)} AS supplier_id
      FROM dp_supplier_purchases b WHERE b.tenant_id=${tenantId}
    ), history AS (
      SELECT b.*, i.state AS status, s.order_id, s.line_id, s.state AS delivery,
        r.actual_total_minor, r.reference, r.created_at AS reviewed_at,
        -- Match supplierReport's identity groups. An old purchase has only
        -- its frozen name. A renamed supplier with an ID keeps its identity.
        count(r.reference) OVER (
          PARTITION BY b.supplier_id, CASE WHEN b.supplier_id IS NULL THEN b.supplier_name END,
                       lower(btrim(r.reference))
        ) > 1 AS duplicate
      FROM purchases b
      JOIN dp_execution_intents i ON i.tenant_id=b.tenant_id AND i.id=b.intent_id
      JOIN dp_manual_steps s ON s.tenant_id=i.tenant_id AND s.id=i.step_id
      LEFT JOIN dp_supplier_reconciliations r ON r.tenant_id=b.tenant_id AND r.intent_id=b.intent_id
      WHERE b.tenant_id=${tenantId}
    )`;
}

const rewards = [
  ...ledgerReasonsIn('CASHBACK'),
  ...ledgerReasonsIn('CASHBACK_REVERSAL'),
  ...ledgerReasonsIn('REFERRAL_COMMISSION'),
  ...ledgerReasonsIn('REFERRAL_COMMISSION_REVERSAL'),
];

export async function readSupplierEvidence(
  tenantId: string,
  filters: SupplierReportQuery,
  { tx }: TransactionScope,
): Promise<SupplierEvidenceRow[]> {
  const match = (field: SQL, value: string | undefined) =>
    value === undefined ? sql`TRUE` : sql`strpos(lower(${field}),lower(${value})) > 0`;
  const tier = sql`COALESCE(dl.buyer_reseller_tier->>'name', dl.reseller_tier_id::text)`;
  // Detect duplicated references and non-unique order attribution BEFORE
  // narrowing by day, SKU or status. A filter cannot erase a second claim.
  const result = await tx.execute(sql`
    WITH ${supplierHistory(tenantId)}, selected AS MATERIALIZED (
      SELECT h.*, dl.product_title, dl.variant_title, dc.title_fa AS category,
        ${tier} AS tier, o.currency AS sale_currency, o.total_amount,
        NOT EXISTS (
          SELECT 1 FROM dp_manual_steps st
          JOIN dp_execution_intents it ON it.tenant_id=st.tenant_id AND it.step_id=st.id
          JOIN dp_supplier_purchases other ON other.tenant_id=it.tenant_id AND other.intent_id=it.id
          WHERE st.tenant_id=h.tenant_id AND st.order_id=h.order_id AND other.intent_id<>h.intent_id
        ) AND ${SALE} AND NOT EXISTS (
          SELECT 1 FROM dp_order_lines other WHERE other.tenant_id=h.tenant_id
          AND other.order_id=h.order_id AND other.id<>dl.id) AS attributable
      FROM history h
      JOIN orders o ON o.tenant_id=h.tenant_id AND o.id=h.order_id AND o.business_domain='DIGITAL'
      JOIN dp_order_lines dl ON dl.tenant_id=h.tenant_id AND dl.id=h.line_id AND dl.order_id=h.order_id
      JOIN dp_variants dv ON dv.tenant_id=dl.tenant_id AND dv.id=dl.variant_id
      JOIN dp_products dp ON dp.tenant_id=dv.tenant_id AND dp.id=dv.product_id
      LEFT JOIN dp_categories dc ON dc.tenant_id=dp.tenant_id AND dc.id=dp.category_id
      WHERE h.created_at >= ${filters.from} AND h.created_at < ${filters.to}
        AND ${match(sql`h.supplier_name`, filters.supplier)}
        AND ${match(sql`dl.product_title`, filters.product)}
        AND ${match(sql`dl.variant_title`, filters.variant)}
        AND ${match(sql`dc.title_fa`, filters.category)}
        AND ${match(tier, filters.tier)}
        AND ${filters.buyer === undefined ? sql`TRUE` : sql`(${tier} IS NOT NULL) = ${filters.buyer === 'RESELLER'}`}
        AND ${filters.currency === undefined ? sql`TRUE` : sql`h.currency=${filters.currency}`}
        AND ${filters.status === undefined ? sql`TRUE` : sql`h.status=${filters.status}`}
        AND ${filters.delivery === undefined ? sql`TRUE` : sql`h.delivery=${filters.delivery}`}
      ORDER BY h.created_at DESC, h.intent_id DESC LIMIT 1001
    ), sold AS MATERIALIZED (
      SELECT DISTINCT tenant_id, order_id AS id FROM selected WHERE attributable
    ), ${COST_CTES}
    SELECT h.intent_id AS "intentId", h.order_id AS "orderId", h.supplier_name AS "supplierName",
      h.supplier_id AS "supplierId", h.sku,h.quantity,h.product_title AS product,h.variant_title AS variant,h.category,h.tier,
      h.status,h.delivery,h.currency,h.sale_currency AS "saleCurrency",
      h.estimated_total_minor::text AS estimated,CASE WHEN c.id IS NULL THEN h.actual_total_minor::text
            WHEN c.currency=h.currency THEN c.amount::text END AS actual,
      CASE WHEN c.currency=h.currency THEN c.converted_amount::text END AS "convertedActual",
      CASE WHEN c.currency=h.currency THEN c.fx END AS "actualFx",
      CASE WHEN h.attributable THEN (
        SELECT CASE WHEN count(*)=1 AND count(l.converted_amount)=1
          THEN (jsonb_agg(l.fx)->0) END FROM order_cost_lines l
        WHERE l.tenant_id=h.tenant_id AND l.order_id=h.order_id AND l.component='PROCUREMENT'
          AND l.currency=h.currency
      ) END AS "estimateFx",
      CASE WHEN h.attributable AND c.amount IS NOT NULL AND NOT k.unknown THEN k.total::text END AS "directCost",
      CASE WHEN h.attributable AND c.amount IS NOT NULL AND NOT k.unknown
        THEN CASE WHEN k.actual THEN 'ACTUAL' ELSE 'MIXED' END END AS "directCostBasis",
      CASE WHEN h.attributable THEN sf.amount::text END AS "supplierFee",
      CASE WHEN h.attributable AND sf.actual IS NOT NULL THEN CASE WHEN sf.actual THEN 'ACTUAL' ELSE 'ESTIMATE' END END AS "supplierFeeBasis",
      CASE WHEN h.attributable THEN p.customer_fee END AS "customerFee",
      CASE WHEN h.attributable THEN (
        SELECT CASE WHEN NOT coalesce(bool_or(w.currency<>h.sale_currency),false)
          THEN coalesce(sum(CASE WHEN w.direction='CREDIT' THEN w.amount ELSE -w.amount END),0)::text END
        FROM wallet_entries w WHERE w.tenant_id=h.tenant_id AND w.order_id=h.order_id AND w.reason IN ${rewards}
      ) END AS rewards,
      c.id AS "observationId", c.review_ref AS "reviewReference",
      coalesce(c.reference,h.reference) AS reference,h.duplicate,h.created_at::text AS "createdAt",
      coalesce(c.recorded_at,h.reviewed_at)::text AS "reviewedAt",
      CASE WHEN h.attributable THEN h.total_amount::text END AS sales,
      CASE WHEN h.attributable AND NOT coalesce(r.incompatible,false)
           AND (h.total_amount=0 OR r.total IS NOT NULL OR o.state <> 'REFUNDED')
           THEN coalesce(r.total,0)::text END AS refunds,
      CASE WHEN h.attributable THEN (CASE WHEN k.has_actual_fee THEN k.actual_fee ELSE p.fee END)::text END AS "gatewayFee",
      CASE WHEN h.attributable AND NOT k.unknown_compensation THEN k.compensation::text END AS compensation,
      p.payment_id AS "paymentId"
    FROM selected h
    JOIN orders o ON o.tenant_id=h.tenant_id AND o.id=h.order_id
    LEFT JOIN cost k ON k.order_id=h.order_id
    LEFT JOIN effective sf ON sf.order_id=h.order_id AND sf.component='SUPPLIER'
    LEFT JOIN LATERAL (${latestSupplierEvidence(sql`h.tenant_id`, sql`h.order_id`, sql`h.intent_id`)}) c ON true
    LEFT JOIN LATERAL (
      SELECT CASE WHEN count(*)=1 THEN min(p.id::text) END AS payment_id,
        CASE WHEN count(*)=1 THEN coalesce(sum(p.customer_fee_amount),0)::text END AS customer_fee,
        CASE WHEN count(*)=1 THEN sum(${tonPaysMerchantFee(sql`g.tonpays_v2_merchant_fee`, sql`p.currency`)}) END AS fee
      FROM payments p LEFT JOIN gateway_invoices g ON g.tenant_id=p.tenant_id AND g.payment_id=p.id
        AND g.provider='TONPAYS_V2' AND g.provider_paid
      WHERE p.tenant_id=h.tenant_id AND p.order_id=h.order_id AND p.state='CONFIRMED' AND p.currency=h.sale_currency
    ) p ON true
    LEFT JOIN LATERAL (
      SELECT sum(r.amount) AS total, bool_or(r.currency<>h.sale_currency) AS incompatible
      FROM refunds r JOIN payments p ON p.tenant_id=r.tenant_id AND p.id=r.payment_id
      WHERE r.tenant_id=h.tenant_id AND coalesce(r.order_id,p.order_id)=h.order_id AND r.state='COMPLETED'
    ) r ON true
    ORDER BY h.created_at DESC, h.intent_id DESC
  `);
  return result.rows.map(
    (row) =>
      ({
        ...row,
        actualFx: costFxSchema.safeParse(row['actualFx']).data ?? null,
        estimateFx: costFxSchema.safeParse(row['estimateFx']).data ?? null,
        createdAt: new Date(String(row['createdAt'])).toISOString(),
        reviewedAt:
          row['reviewedAt'] === null ? null : new Date(String(row['reviewedAt'])).toISOString(),
      }) as SupplierEvidenceRow,
  );
}
