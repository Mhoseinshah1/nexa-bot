import type {
  SupplierReportQuery,
  SupplierEvidenceRow,
  DigitalSupplierCommand,
  DigitalSupplierSimulation,
  DigitalSupplierPurchasePage,
  DigitalSupplierStart,
  TenantContext,
} from '@nexa/contracts';
import { sql, and, asc, desc, eq, exists, gt, inArray, lt, lte } from 'drizzle-orm';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  dpExecutionIntents,
  dpManualClaims,
  dpManualSteps,
  dpOrderLines,
  dpSupplierMappings,
  dpRehearsals,
  dpSupplierPurchases,
  dpSupplierReconciliations,
  dpSuppliers,
  dpVariants,
  orders,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { SupplierRepository } from '../application/supplier-purchases.ports.js';

import { finding } from '../application/supplier-report.js';
import {
  latestSupplierEvidence,
  readSupplierEvidence,
  supplierHistory,
} from './supplier-evidence.js';
import { simulatePurchase } from '../application/supplier-simulation.js';

const option = {
  id: dpSupplierMappings.id,
  supplierName: dpSuppliers.name,
  sku: dpSupplierMappings.sku,
  currency: dpSupplierMappings.currency,
};

const supplierView = ({ id, name, enabled }: typeof dpSuppliers.$inferSelect) => ({
  id,
  name,
  enabled,
});
const mappingView = ({
  id,
  supplierId,
  variantId,
  sku,
  currency,
  available,
  priority,
  maxQuantity,
  maxTotal,
  enabled,
}: typeof dpSupplierMappings.$inferSelect) => ({
  id,
  supplierId,
  variantId,
  sku,
  currency,
  available,
  priority,
  maxQuantity,
  maxTotalMinor: maxTotal?.toString() ?? null,
  enabled,
});

@ScopeBound()
export class DrizzleSupplierPurchases implements SupplierRepository {
  async catalog(scope: TenantContext, { tx }: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const suppliers = await tx
      .select({ id: dpSuppliers.id, name: dpSuppliers.name, enabled: dpSuppliers.enabled })
      .from(dpSuppliers)
      .where(eq(dpSuppliers.tenantId, tenantId))
      .orderBy(asc(dpSuppliers.name));
    const rows = await tx
      .select()
      .from(dpSupplierMappings)
      .where(eq(dpSupplierMappings.tenantId, tenantId))
      .orderBy(asc(dpSupplierMappings.createdAt), asc(dpSupplierMappings.id));
    return {
      suppliers,
      mappings: rows.map(mappingView),
    };
  }

  async configure(
    scope: TenantContext,
    command: DigitalSupplierCommand,
    id: string,
    at: Date,
    { tx }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    if (command.action === 'CREATE_SUPPLIER' || command.action === 'UPDATE_SUPPLIER') {
      const { name, enabled } = command;
      const where = and(eq(dpSuppliers.tenantId, tenantId), eq(dpSuppliers.id, id));
      const [before] =
        command.action === 'CREATE_SUPPLIER'
          ? []
          : await tx.select().from(dpSuppliers).where(where).for('update');
      if (command.action === 'UPDATE_SUPPLIER' && before === undefined) return null;
      if (before !== undefined && before.name === name && before.enabled === enabled) {
        return 'UNCHANGED' as const;
      }
      const [after] =
        command.action === 'CREATE_SUPPLIER'
          ? await tx
              .insert(dpSuppliers)
              .values({ tenantId, id, name, enabled, createdAt: at, updatedAt: at })
              .onConflictDoNothing()
              .returning()
          : await tx
              .update(dpSuppliers)
              .set({ name, enabled, updatedAt: at })
              .where(where)
              .returning();
      return after === undefined
        ? null
        : {
            before: before === undefined ? null : supplierView(before),
            after: supplierView(after),
          };
    }
    const { supplierId, variantId, sku, currency, maxQuantity, maxTotalMinor, enabled } = command;
    const [supplier] = await tx
      .select({ id: dpSuppliers.id })
      .from(dpSuppliers)
      .where(and(eq(dpSuppliers.tenantId, tenantId), eq(dpSuppliers.id, supplierId)))
      .for('share');
    const [variant] = await tx
      .select({ id: dpVariants.id })
      .from(dpVariants)
      .where(and(eq(dpVariants.tenantId, tenantId), eq(dpVariants.id, variantId)))
      .for('share');
    if (supplier === undefined || variant === undefined) return null;
    const values = {
      priority: command.priority,
      available: command.available,
      supplierId,
      variantId,
      sku,
      currency,
      maxQuantity,
      maxTotal: maxTotalMinor === null ? null : BigInt(maxTotalMinor),
      enabled,
      updatedAt: at,
    };
    const where = and(eq(dpSupplierMappings.tenantId, tenantId), eq(dpSupplierMappings.id, id));
    const [before] =
      command.action === 'CREATE_MAPPING'
        ? []
        : await tx.select().from(dpSupplierMappings).where(where).for('update');
    if (command.action === 'UPDATE_MAPPING' && before === undefined) return null;
    if (
      before !== undefined &&
      before.supplierId === supplierId &&
      before.variantId === variantId &&
      before.sku === sku &&
      before.currency === currency &&
      (command.available === undefined || before.available === command.available) &&
      (command.priority === undefined || before.priority === command.priority) &&
      before.maxQuantity === maxQuantity &&
      before.maxTotal === values.maxTotal &&
      before.enabled === enabled
    ) {
      return 'UNCHANGED' as const;
    }
    const [after] =
      command.action === 'CREATE_MAPPING'
        ? await tx
            .insert(dpSupplierMappings)
            .values({ ...values, tenantId, id, createdAt: at })
            .onConflictDoNothing()
            .returning()
        : await tx.update(dpSupplierMappings).set(values).where(where).returning();
    return after === undefined
      ? null
      : { before: before === undefined ? null : mappingView(before), after: mappingView(after) };
  }

  async options(
    scope: TenantContext,
    stepId: string,
    operatorId: string,
    at: Date,
    { tx }: TransactionScope,
  ) {
    const rows = await this.eligible(scope, stepId, tx, undefined, { operatorId, at }).orderBy(
      asc(dpSupplierMappings.priority),
      asc(dpSuppliers.name),
      asc(dpSupplierMappings.id),
    );
    return rows.map(
      ({ supplierId: _supplierId, maxTotal: _maxTotal, quantity: _quantity, ...row }) => row,
    );
  }

  private eligible(
    scope: TenantContext,
    stepId: string,
    tx: TransactionScope['tx'],
    mappingId?: string,
    reader?: { readonly operatorId: string; readonly at: Date },
  ) {
    const tenantId = requireTenantId(scope);
    return tx
      .select({
        ...option,
        supplierId: dpSuppliers.id,
        maxTotal: dpSupplierMappings.maxTotal,
        quantity: dpOrderLines.quantity,
      })
      .from(dpManualSteps)
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, dpManualSteps.tenantId),
          eq(orders.id, dpManualSteps.orderId),
          eq(orders.state, 'PAID'),
        ),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, dpManualSteps.tenantId),
          eq(dpOrderLines.id, dpManualSteps.lineId),
        ),
      )
      .innerJoin(
        dpSupplierMappings,
        and(
          eq(dpSupplierMappings.tenantId, dpOrderLines.tenantId),
          eq(dpSupplierMappings.variantId, dpOrderLines.variantId),
          eq(dpSupplierMappings.enabled, true),
          eq(dpSupplierMappings.available, true),
          lte(dpOrderLines.quantity, dpSupplierMappings.maxQuantity),
        ),
      )
      .innerJoin(
        dpSuppliers,
        and(
          eq(dpSuppliers.tenantId, dpSupplierMappings.tenantId),
          eq(dpSuppliers.id, dpSupplierMappings.supplierId),
          eq(dpSuppliers.enabled, true),
        ),
      )
      .where(
        and(
          eq(dpManualSteps.tenantId, tenantId),
          eq(dpManualSteps.id, stepId),
          inArray(dpManualSteps.state, ['CLAIMED', 'EXECUTING']),
          mappingId === undefined ? undefined : eq(dpSupplierMappings.id, mappingId),
          reader === undefined
            ? undefined
            : and(
                eq(dpManualSteps.state, 'CLAIMED'),
                gt(dpManualSteps.deadline, reader.at),
                exists(
                  tx
                    .select({ stepId: dpManualClaims.stepId })
                    .from(dpManualClaims)
                    .where(
                      and(
                        eq(dpManualClaims.tenantId, dpManualSteps.tenantId),
                        eq(dpManualClaims.stepId, dpManualSteps.id),
                        eq(dpManualClaims.version, dpManualSteps.leaseVersion),
                        eq(dpManualClaims.state, 'ACTIVE'),
                        eq(dpManualClaims.operatorId, reader.operatorId),
                        gt(dpManualClaims.expiresAt, reader.at),
                      ),
                    ),
                ),
              ),
        ),
      );
  }

  async plan(
    scope: TenantContext,
    stepId: string,
    intentId: string,
    input: DigitalSupplierStart,
    at: Date,
    { tx }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const [intent] = await tx
      .select({ id: dpExecutionIntents.id })
      .from(dpExecutionIntents)
      .where(
        and(
          eq(dpExecutionIntents.tenantId, tenantId),
          eq(dpExecutionIntents.id, intentId),
          eq(dpExecutionIntents.stepId, stepId),
          eq(dpExecutionIntents.state, 'COMMITTED'),
        ),
      );
    if (intent === undefined) return null;
    const [mapping] = await this.eligible(scope, stepId, tx, input.mappingId).for('share', {
      of: [dpSuppliers, dpSupplierMappings],
    });
    const estimatedTotal = BigInt(input.estimatedTotalMinor);
    if (mapping === undefined || (mapping.maxTotal !== null && estimatedTotal > mapping.maxTotal))
      return null;
    const result = await tx
      .insert(dpSupplierPurchases)
      .values({
        tenantId,
        intentId,
        mappingId: mapping.id,
        supplierName: mapping.supplierName,
        sku: mapping.sku,
        quantity: mapping.quantity,
        currency: mapping.currency,
        estimatedTotal,
        createdAt: at,
      })
      .onConflictDoNothing();
    return result.rowCount === 1 ? mapping.supplierId : null;
  }

  async simulate(
    scope: TenantContext,
    intentId: string,
    operatorId: string,
    command: DigitalSupplierSimulation,
    at: Date,
    { tx }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const purchase = dpSupplierPurchases;
    const where = and(eq(purchase.tenantId, tenantId), eq(purchase.intentId, intentId));
    // Serialize all simulation actions on the single immutable purchase identity.
    // Inquiry and refund remain available when a mapping is disabled after START.
    const [row] = await tx
      .select({
        terms: purchase,
        intent: { state: dpExecutionIntents.state, claimVersion: dpExecutionIntents.claimVersion },
        step: {
          id: dpManualSteps.id,
          state: dpManualSteps.state,
          leaseVersion: dpManualSteps.leaseVersion,
          deadline: dpManualSteps.deadline,
        },
        orderState: orders.state,
      })
      .from(purchase)
      .innerJoin(
        dpExecutionIntents,
        and(
          eq(dpExecutionIntents.tenantId, tenantId),
          eq(dpExecutionIntents.id, purchase.intentId),
        ),
      )
      .innerJoin(
        dpManualSteps,
        and(eq(dpManualSteps.tenantId, tenantId), eq(dpManualSteps.id, dpExecutionIntents.stepId)),
      )
      .innerJoin(orders, and(eq(orders.tenantId, tenantId), eq(orders.id, dpManualSteps.orderId)))
      .where(where)
      .for('update', { of: [purchase, orders] });
    if (row === undefined) return null;
    const { terms, intent, step } = row;
    if (command.action === 'START') {
      if (
        terms.simulation !== null ||
        intent.state !== 'COMMITTED' ||
        row.orderState !== 'PAID' ||
        step.state !== 'EXECUTING' ||
        step.leaseVersion !== intent.claimVersion ||
        step.deadline <= at ||
        terms.estimatedTotal <= 0n
      )
        return null;
      // A manual purchase remains independent. Do not start a second mock
      // transaction on a step already admitted to the automatic simulator.
      const [prior] = await tx
        .select({ id: dpRehearsals.intentId })
        .from(dpRehearsals)
        .where(and(eq(dpRehearsals.tenantId, tenantId), eq(dpRehearsals.stepId, step.id)));
      if (prior) return null;
      const [lease] = await tx
        .select({ version: dpManualClaims.version })
        .from(dpManualClaims)
        .where(
          and(
            eq(dpManualClaims.tenantId, tenantId),
            eq(dpManualClaims.stepId, step.id),
            eq(dpManualClaims.version, intent.claimVersion),
            eq(dpManualClaims.operatorId, operatorId),
            eq(dpManualClaims.state, 'ACTIVE'),
            gt(dpManualClaims.expiresAt, at),
          ),
        );
      if (!lease) return null;
      const [mapping] = await this.eligible(scope, step.id, tx, terms.mappingId).for('share', {
        of: [dpSuppliers, dpSupplierMappings],
      });
      if (
        !mapping ||
        mapping.maxTotal === null ||
        terms.estimatedTotal > mapping.maxTotal ||
        mapping.supplierName !== terms.supplierName ||
        mapping.currency !== terms.currency ||
        mapping.sku !== terms.sku ||
        mapping.quantity !== terms.quantity
      )
        return null;
    }
    const next = await simulatePurchase(terms, terms.simulation, command);
    if (next === null) return null;
    await tx.update(purchase).set({ simulation: next }).where(where);
    return {
      before: { simulation: terms.simulation },
      after: {
        simulation: next,
        action: command.action,
        ...(command.action === 'START'
          ? { scenario: command.scenario, manualFallback: command.manualFallback }
          : {}),
      },
    };
  }

  report(scope: TenantContext, query: SupplierReportQuery, tx: TransactionScope) {
    return readSupplierEvidence(requireTenantId(scope), query, tx);
  }

  async purchases(
    scope: TenantContext,
    query: {
      status?: DigitalSupplierPurchasePage['items'][number]['status'] | undefined;
      cursor?: string | undefined;
      limit: number;
    },
    { tx }: TransactionScope,
  ) {
    const rows = await tx
      .select({
        intentId: dpSupplierPurchases.intentId,
        orderId: dpManualSteps.orderId,
        supplierName: dpSupplierPurchases.supplierName,
        sku: dpSupplierPurchases.sku,
        quantity: dpSupplierPurchases.quantity,
        currency: dpSupplierPurchases.currency,
        estimatedTotal: dpSupplierPurchases.estimatedTotal,
        simulation: dpSupplierPurchases.simulation,
        status: dpExecutionIntents.state,
        createdAt: dpSupplierPurchases.createdAt,
        reconciliation: {
          actualTotal: dpSupplierReconciliations.actualTotal,
          reference: dpSupplierReconciliations.reference,
        },
      })
      .from(dpSupplierPurchases)
      .innerJoin(
        dpExecutionIntents,
        and(
          eq(dpExecutionIntents.tenantId, dpSupplierPurchases.tenantId),
          eq(dpExecutionIntents.id, dpSupplierPurchases.intentId),
        ),
      )
      .innerJoin(
        dpManualSteps,
        and(
          eq(dpManualSteps.tenantId, dpExecutionIntents.tenantId),
          eq(dpManualSteps.id, dpExecutionIntents.stepId),
        ),
      )
      .leftJoin(
        dpSupplierReconciliations,
        and(
          eq(dpSupplierReconciliations.tenantId, dpSupplierPurchases.tenantId),
          eq(dpSupplierReconciliations.intentId, dpSupplierPurchases.intentId),
        ),
      )
      .where(
        and(
          eq(dpSupplierPurchases.tenantId, requireTenantId(scope)),
          query.status === undefined ? undefined : eq(dpExecutionIntents.state, query.status),
          query.cursor === undefined ? undefined : lt(dpSupplierPurchases.intentId, query.cursor),
        ),
      )
      .orderBy(desc(dpSupplierPurchases.intentId))
      .limit(query.limit);
    return rows.map(({ estimatedTotal, createdAt, reconciliation, ...row }) => ({
      ...row,
      estimatedTotalMinor: estimatedTotal.toString(),
      createdAt: createdAt.toISOString(),
      reconciliation:
        reconciliation === null
          ? null
          : {
              actualTotalMinor: reconciliation.actualTotal.toString(),
              reference: reconciliation.reference,
            },
    }));
  }

  async lockPurchase(scope: TenantContext, intentId: string, { tx }: TransactionScope) {
    // Serialize before consulting the idempotency store, including concurrent HTTP retries.
    await tx
      .select({ id: dpSupplierPurchases.intentId })
      .from(dpSupplierPurchases)
      .where(
        and(
          eq(dpSupplierPurchases.tenantId, requireTenantId(scope)),
          eq(dpSupplierPurchases.intentId, intentId),
        ),
      )
      .for('update');
  }

  async canReview(
    scope: TenantContext,
    intentId: string,
    observationId: string,
    { tx }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    // Cost corrections lock the same order. Re-read the active revision after waiting.
    await tx.execute(sql`SELECT o.id FROM orders o
      JOIN dp_manual_steps s ON s.tenant_id=o.tenant_id AND s.order_id=o.id
      JOIN dp_execution_intents i ON i.tenant_id=s.tenant_id AND i.step_id=s.id
      WHERE i.tenant_id=${tenantId} AND i.id=${intentId} FOR UPDATE OF o`);
    const result = await tx.execute<
      Pick<SupplierEvidenceRow, 'status' | 'actual' | 'estimated' | 'reference' | 'duplicate'>
    >(sql`
      WITH ${supplierHistory(tenantId)}
      SELECT h.status,h.estimated_total_minor::text AS estimated,h.duplicate,c.reference,
        CASE WHEN c.currency=h.currency THEN c.amount::text END AS actual
      FROM history h
      JOIN LATERAL (${latestSupplierEvidence(sql`h.tenant_id`, sql`h.order_id`, sql`h.intent_id`)}) c ON true
      WHERE h.tenant_id=${tenantId} AND h.intent_id=${intentId} AND c.id=${observationId} AND c.review_ref IS NULL
    `);
    const row = result.rows[0];
    return row !== undefined && finding(row) !== 'MATCH';
  }

  async reconcile(
    scope: TenantContext,
    intentId: string,
    reviewerId: string,
    actualTotal: bigint,
    reference: string,
    at: Date,
    { tx }: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const [resolved] = await tx
      .select({
        orderId: dpManualSteps.orderId,
        currency: dpSupplierPurchases.currency,
        supplierName: dpSupplierPurchases.supplierName,
      })
      .from(dpExecutionIntents)
      .innerJoin(
        dpManualSteps,
        and(
          eq(dpManualSteps.tenantId, dpExecutionIntents.tenantId),
          eq(dpManualSteps.id, dpExecutionIntents.stepId),
        ),
      )
      .innerJoin(
        dpSupplierPurchases,
        and(
          eq(dpSupplierPurchases.tenantId, dpExecutionIntents.tenantId),
          eq(dpSupplierPurchases.intentId, dpExecutionIntents.id),
        ),
      )
      .where(
        and(
          eq(dpExecutionIntents.tenantId, tenantId),
          eq(dpExecutionIntents.id, intentId),
          inArray(dpExecutionIntents.state, ['EXECUTED', 'NOT_EXECUTED']),
        ),
      );
    if (resolved === undefined) return null;
    const result = await tx
      .insert(dpSupplierReconciliations)
      .values({ tenantId, intentId, reviewerId, actualTotal, reference, createdAt: at })
      .onConflictDoNothing();
    return result.rowCount === 1 ? resolved : null;
  }
}
