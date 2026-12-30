import { sql, type SQL } from 'drizzle-orm';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';

/** The supplier captured under the mapping lock. Legacy rows deliberately have no inferred id. */
export function supplierAtPurchase(tenant: SQL, intent: SQL) {
  return sql`(SELECT a.after->>'supplierId' FROM audit_logs a
    WHERE a.tenant_id=${tenant} AND a.entity_type='DigitalSupplier'
      AND a.entity_id=${intent}::text AND a.action='digital.supplier.plan'
      AND a.result='SUCCESS' LIMIT 1)`;
}

/**
 * Take the same reference lock for an initial reconciliation and an adjustment.
 * Walk matching statements back to their original charge, including older revisions:
 * a correction can keep its own reference but cannot claim a different charge's.
 */
export async function procurementReferenceAvailable(
  tx: TransactionScope['tx'],
  tenantId: string,
  orderId: string,
  rootId: string,
  reference: string,
) {
  const key = sql`lower(btrim(${reference}))`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(
    concat_ws(':','supplier-ref',${tenantId}::text,${key}),0))`);
  const result = await tx.execute(sql`
    WITH RECURSIVE matching AS (
      SELECT id,order_id,supersedes_id FROM order_cost_observations
      WHERE tenant_id=${tenantId} AND component='PROCUREMENT' AND lower(btrim(reference))=${key}
      UNION
      SELECT p.id,p.order_id,p.supersedes_id FROM matching m
      JOIN order_cost_observations p ON p.tenant_id=${tenantId} AND p.order_id=m.order_id
        AND p.id=m.supersedes_id
    ), claimed AS (
      SELECT id,order_id FROM matching WHERE supersedes_id IS NULL
      UNION
      SELECT r.intent_id,s.order_id FROM dp_supplier_reconciliations r
      JOIN dp_execution_intents i ON i.tenant_id=r.tenant_id AND i.id=r.intent_id
      JOIN dp_manual_steps s ON s.tenant_id=i.tenant_id AND s.id=i.step_id
      WHERE r.tenant_id=${tenantId} AND lower(btrim(r.reference))=${key}
    )
    SELECT 1 FROM claimed c
    LEFT JOIN dp_supplier_reconciliations other ON other.tenant_id=${tenantId} AND other.intent_id=c.id
    LEFT JOIN dp_supplier_reconciliations own ON own.tenant_id=${tenantId} AND own.intent_id=${rootId}
    WHERE c.id<>${rootId} AND (
      c.order_id=${orderId} OR (own.intent_id IS NOT NULL AND other.intent_id IS NOT NULL
       AND coalesce(${supplierAtPurchase(sql`own.tenant_id`, sql`own.intent_id`)}
          =${supplierAtPurchase(sql`other.tenant_id`, sql`other.intent_id`)},true))
    ) LIMIT 1
  `);
  return result.rows.length === 0;
}

/** The first cost has the purchase intent's id. Follow the append-only, unique
 * supersession chain, including withdrawals. A missing root is historical data. */
export function currentSupplierCost(tenant: SQL, order: SQL, intent: SQL) {
  return sql`
 WITH RECURSIVE revisions AS (
   SELECT id,amount,currency,reference,recorded_at,converted_amount,fx FROM order_cost_observations
   WHERE tenant_id=${tenant} AND order_id=${order} AND id=${intent}
     AND component='PROCUREMENT' AND supersedes_id IS NULL
   UNION ALL
   SELECT n.id,n.amount,n.currency,n.reference,n.recorded_at,n.converted_amount,n.fx FROM revisions r
   JOIN order_cost_observations n ON n.tenant_id=${tenant} AND n.order_id=${order}
     AND n.supersedes_id=r.id AND n.component='PROCUREMENT'
 )
 SELECT r.* FROM revisions r WHERE NOT EXISTS (
   SELECT 1 FROM order_cost_observations n WHERE n.tenant_id=${tenant} AND n.supersedes_id=r.id
 )`;
}

/** Once actual charges replace the estimate, an attempt still lacking a
 * statement makes the sum incomplete. A withdrawn statement is not proof of zero. */
export function incompleteSupplierCosts(tenant: SQL, order: SQL) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM dp_manual_steps st
    JOIN dp_execution_intents i ON i.tenant_id=st.tenant_id AND i.step_id=st.id
    JOIN dp_supplier_purchases p ON p.tenant_id=i.tenant_id AND p.intent_id=i.id
    WHERE st.tenant_id=${tenant} AND st.order_id=${order}
      AND NOT EXISTS (
        SELECT 1 FROM (${currentSupplierCost(sql`st.tenant_id`, sql`st.order_id`, sql`i.id`)}) c
        WHERE c.amount IS NOT NULL
      )
  )`;
}
