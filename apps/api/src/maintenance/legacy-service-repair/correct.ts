import { sql } from 'drizzle-orm';
import { isLegacyImportKey, type ActorContext, type TenantContext } from '@nexa/contracts';
import type { Container } from '../../container.js';
import { lockLegacyImportExclusion } from '../../infrastructure/persistence/legacy-import-exclusion.js';
import { DrizzleLegacyAdoptionStore } from '../../modules/commerce/legacy-adoption/infrastructure/drizzle-legacy-adoption.store.js';
import { DrizzleServiceRepository } from '../../modules/commerce/provisioning/infrastructure/drizzle-service.repository.js';
import { DrizzleServiceUsernameRepository } from '../../modules/commerce/provisioning/infrastructure/drizzle-service-username.repository.js';
import { ADOPT_AUDIT, assertOwner } from './apply.js';
import { interlocks } from './evidence.js';
import type { RepairArgs } from './args.js';

export async function correct(
  container: Container,
  scope: TenantContext,
  actor: ActorContext,
  args: RepairArgs,
  leaseLost: () => boolean,
) {
  const db = container.database.db;
  const adoption = new DrizzleLegacyAdoptionStore(db);
  const services = new DrizzleServiceRepository(db);
  const names = new DrizzleServiceUsernameRepository(db);
  const serviceId = args.serviceId;
  return container.uow.run(scope, async (tx) => {
    await lockLegacyImportExclusion(tx.tx, scope.tenantId);
    await assertOwner(container, scope, args, tx);
    await interlocks(tx.tx, scope);
    if (leaseLost()) throw new Error('REPAIR_INTERLOCK');
    const before = await services.findById(scope, serviceId!, tx);
    if (before === null) throw new Error('CORRECTION_REFUSED');
    const { rows } = await tx.tx.execute<{
      invoice_key: string;
      order_id: string;
      customer_id: string;
    }>(sql`
      SELECT after->>'invoiceKey' AS invoice_key, after->>'orderId' AS order_id,
             after->>'customerId' AS customer_id
        FROM audit_logs WHERE tenant_id = ${scope.tenantId} AND action = ${ADOPT_AUDIT}
          AND entity_id = ${serviceId} AND result = 'SUCCESS'
    `);
    const evidence = rows[0];
    const key = evidence?.invoice_key;
    if (
      rows.length !== 1 ||
      evidence === undefined ||
      key === undefined ||
      !isLegacyImportKey('invoice', key)
    ) {
      throw new Error('CORRECTION_REFUSED');
    }
    await adoption.lockInvoice(scope, key, tx);
    await services.lockLifecycle(scope, serviceId!, tx);
    const current = await services.lockForUpdate(scope, serviceId!, tx);
    if (
      current === null ||
      evidence.order_id !== current.orderId ||
      evidence.customer_id !== current.customerId
    ) {
      throw new Error('CORRECTION_REFUSED');
    }
    const sourceRef = `invoice:${key}`;
    if (current.state === 'TERMINATED') {
      const completed = await tx.tx.execute(sql`
        SELECT 1 FROM audit_logs WHERE tenant_id = ${scope.tenantId} AND entity_id = ${serviceId}
          AND action = 'legacy.service_repair.correct' AND result = 'SUCCESS'
          AND after->>'invoiceKey' = ${key}
      `);
      if (completed.rows.length === 1) return { key, serviceId, outcome: 'ALREADY_CORRECTED' };
      throw new Error('CORRECTION_REFUSED');
    }
    const eligible = await tx.tx.execute(sql`
      SELECT 1 FROM services s JOIN orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id
      WHERE s.tenant_id = ${scope.tenantId} AND s.id = ${serviceId}
        AND s.source = 'MIRZA' AND s.state <> 'TERMINATED' AND s.source_ref = ${sourceRef}
        AND o.source_ref = ${sourceRef} AND o.origin = 'LEGACY_ADOPTION'
        AND o.total_amount = 0
        AND NOT EXISTS (SELECT 1 FROM service_commercial_actions x
          WHERE x.tenant_id = s.tenant_id AND x.service_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM service_refund_requests x
          WHERE x.tenant_id = s.tenant_id AND x.service_id = s.id)
      FOR NO KEY UPDATE OF o
    `);
    if (eligible.rows.length !== 1) throw new Error('CORRECTION_REFUSED');
    const operations = (
      await tx.tx.execute<{ id: string; type: string; state: string }>(sql`
      SELECT id, type, state FROM provisioning_operations WHERE tenant_id = ${scope.tenantId}
        AND service_id = ${serviceId} ORDER BY id FOR SHARE
    `)
    ).rows;
    const required = operations.filter((row) => row.type !== 'RECONCILE').map((row) => row.id);
    const supplied = [...new Set(args.acknowledgedOperations)].sort();
    if (
      operations.some((row) => ['PLANNED', 'IN_FLIGHT', 'UNKNOWN'].includes(row.state)) ||
      JSON.stringify(required) !== JSON.stringify(supplied)
    )
      throw new Error('CORRECTION_OPERATIONS_UNACKNOWLEDGED');
    const corrected = await tx.tx.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count FROM services WHERE tenant_id = ${scope.tenantId}
        AND source_ref LIKE ${`invoice-corrected:${key}:%`}
    `);
    const correctedRef = `invoice-corrected:${key}:${1 + (corrected.rows[0]?.count ?? 0)}`;
    const now = container.clock.now();
    const moved = await tx.tx.execute(sql`
      UPDATE services SET source_ref = ${correctedRef}, state = 'TERMINATED',
         terminated_at = ${now}, updated_at = ${now}
       WHERE tenant_id = ${scope.tenantId} AND id = ${serviceId} AND state = ${current.state}
         AND source_ref = ${sourceRef}
    `);
    const order = await tx.tx.execute(sql`
      UPDATE orders SET source_ref = ${correctedRef} WHERE tenant_id = ${scope.tenantId}
        AND id = ${current.orderId} AND source_ref = ${sourceRef} AND origin = 'LEGACY_ADOPTION'
    `);
    if (moved.rowCount !== 1 || order.rowCount !== 1 || leaseLost())
      throw new Error('CORRECTION_REFUSED');
    if (!(await names.release(scope, current.orderId, tx))) throw new Error('CORRECTION_REFUSED');
    await container.audit.record(
      scope,
      actor,
      {
        action: 'legacy.service_repair.correct',
        entityType: 'Service',
        entityId: serviceId,
        before: { sourceRef, customerId: current.customerId, state: current.state },
        after: {
          invoiceKey: key,
          sourceRef: correctedRef,
          customerId: current.customerId,
          ownerAdminId: args.ownerAdminId,
          reason: args.ownerReason,
          acknowledgedOperations: required,
        },
        result: 'SUCCESS',
      },
      tx,
    );
    return { key, serviceId, outcome: 'CORRECTED' };
  });
}
