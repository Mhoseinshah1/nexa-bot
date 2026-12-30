import type {
  Clock,
  CurrencyCode,
  SupplierRehearsalCommand,
  SupplierRehearsalPage,
  TenantContext,
} from '@nexa/contracts';
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  dpRehearsalPolicies as policies,
  dpRehearsals as runs,
  dpSupplierMappings as mappings,
  dpSuppliers as suppliers,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { ManualFulfillmentRepository } from '../application/manual-fulfillment-ports.js';
import type {
  RehearsalPolicy,
  SupplierRehearsalStore,
} from '../application/supplier-rehearsal.service.js';
import { simulatePurchase } from '../application/supplier-simulation.js';

type PolicyRow = typeof policies.$inferSelect;
type Run = typeof runs.$inferSelect;
type Offer = RehearsalPolicy['offers'][number];
type State = Run['state'];
const policyView = ({
  revision,
  adminId,
  currency,
  enabled,
  budget,
  offers,
  scenario,
  manualFallback,
  effectiveAt,
}: PolicyRow) => ({
  revision,
  adminId,
  currency,
  enabled,
  budgetMinor: budget.toString(),
  offers,
  scenario,
  manualFallback,
  effectiveAt: effectiveAt.toISOString(),
});
const choice = {
  mappingId: mappings.id,
  supplierId: mappings.supplierId,
  variantId: mappings.variantId,
  sku: mappings.sku,
  currency: mappings.currency,
  maxTotal: mappings.maxTotal,
  maxQuantity: mappings.maxQuantity,
  supplierName: suppliers.name,
};
function matches(offer: Offer, row: Pick<Offer, 'mappingId' | 'supplierId' | 'variantId' | 'sku'>) {
  return (
    offer.mappingId === row.mappingId &&
    offer.supplierId === row.supplierId &&
    offer.variantId === row.variantId &&
    offer.sku === row.sku
  );
}

@ScopeBound()
export class DrizzleSupplierRehearsal implements SupplierRehearsalStore {
  constructor(
    private readonly manual: Pick<ManualFulfillmentRepository, 'lock'>,
    private readonly clock: Clock,
  ) {}
  async lock(scope: TenantContext, { tx }: TransactionScope) {
    // Two replicas cannot spend the same aggregate budget, even on different
    // steps. The lock also serializes initial policy creation and owner commands.
    const key = 'supplier-rehearsal:' + requireTenantId(scope);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`);
  }

  private async committed(scope: TenantContext, currency: CurrencyCode, { tx }: TransactionScope) {
    const [sum] = await tx
      .select({ used: sql<string>`coalesce(sum(${runs.total}),0)::text` })
      .from(runs)
      .where(
        and(
          eq(runs.tenantId, requireTenantId(scope)),
          eq(runs.currency, currency),
          inArray(runs.state, ['RESERVED', 'DELIVERED', 'UNKNOWN', 'DELIVERY_PENDING']),
        ),
      );
    return BigInt(sum!.used);
  }

  async list(
    scope: TenantContext,
    cursor: string | undefined,
    context: TransactionScope,
  ): Promise<SupplierRehearsalPage> {
    const tenantId = requireTenantId(scope);
    const { tx } = context;
    const settings = await tx
      .select()
      .from(policies)
      .where(eq(policies.tenantId, tenantId))
      .orderBy(asc(policies.currency));
    const result: SupplierRehearsalPage['policies'] = [];
    for (const policy of settings) {
      const { adminId: _adminId, ...publicPolicy } = policyView(policy);
      result.push({
        ...publicPolicy,
        committedMinor: (await this.committed(scope, policy.currency, context)).toString(),
      });
    }
    const found = await tx
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.tenantId, tenantId),
          cursor === undefined ? undefined : lt(runs.intentId, cursor),
        ),
      )
      .orderBy(desc(runs.intentId))
      .limit(21);
    const items = found
      .slice(0, 20)
      .map(
        ({ intentId, supplierName, sku, quantity, currency, total, hybrid, state, createdAt }) => ({
          intentId,
          supplierName,
          sku,
          quantity,
          currency,
          totalMinor: total.toString(),
          hybrid,
          state,
          createdAt: createdAt.toISOString(),
        }),
      );
    return {
      policies: result,
      items,
      nextCursor: found.length > 20 ? items.at(-1)!.intentId : null,
    };
  }

  async enabled(scope: TenantContext, { tx }: TransactionScope) {
    const rows = await tx
      .select()
      .from(policies)
      .where(and(eq(policies.tenantId, requireTenantId(scope)), eq(policies.enabled, true)));
    return rows.map(policyView);
  }

  private available(scope: TenantContext, ids: string[], { tx }: TransactionScope) {
    return tx
      .select(choice)
      .from(mappings)
      .innerJoin(
        suppliers,
        and(
          eq(mappings.tenantId, suppliers.tenantId),
          eq(mappings.supplierId, suppliers.id),
          eq(suppliers.enabled, true),
        ),
      )
      .where(
        and(
          eq(mappings.tenantId, requireTenantId(scope)),
          inArray(mappings.id, ids),
          eq(mappings.enabled, true),
          eq(mappings.available, true),
        ),
      )
      .orderBy(asc(mappings.priority), asc(mappings.id))
      .for('share');
  }

  async change(
    scope: TenantContext,
    command: SupplierRehearsalCommand,
    adminId: string,
    id: string,
    at: Date,
    context: TransactionScope,
  ) {
    const { tx } = context;
    const tenantId = requireTenantId(scope);
    if ('intentId' in command) {
      const [run] = await tx
        .select()
        .from(runs)
        .where(and(eq(runs.tenantId, tenantId), eq(runs.intentId, command.intentId)))
        .for('update');
      if (!run) return null;
      if (command.action === 'ACCEPT_MANUAL') {
        if (run.state !== 'MANUAL_REVIEW') return null;
        return this.finish(scope, run, 'MANUAL_ACCEPTED', context);
      }
      if (run.state !== 'DELIVERED' && run.state !== 'DELIVERY_PENDING' && run.state !== 'UNKNOWN')
        return null;
      const state = await simulatePurchase({ ...run, estimatedTotal: run.total }, run.state, {
        action: command.action,
        idempotencyKey: command.idempotencyKey,
      });
      return state === null || state === run.state ? null : this.finish(scope, run, state, context);
    }
    const where = and(eq(policies.tenantId, tenantId), eq(policies.currency, command.currency));
    const [previous] = await tx.select().from(policies).where(where).for('update');
    if ((previous?.revision ?? null) !== command.expectedRevision) return null;
    let next: PolicyRow;
    if (command.action === 'DISABLE') {
      if (!previous?.enabled) return null;
      next = { ...previous, enabled: false, revision: id, adminId, effectiveAt: at };
    } else {
      const { currency, offers, scenario, manualFallback, budgetMinor } = command;
      const rows = await this.available(
        scope,
        offers.map((o) => o.mappingId),
        context,
      );
      if (
        !offers.every((o) =>
          rows.some(
            (r) =>
              matches(o, r) &&
              r.currency === currency &&
              r.maxTotal !== null &&
              BigInt(o.unitMinor) <= r.maxTotal,
          ),
        )
      )
        return null;
      const budget = BigInt(budgetMinor);
      if (budget < (await this.committed(scope, currency, context))) return null;
      if (
        previous?.enabled &&
        previous.adminId === adminId &&
        previous.budget === budget &&
        previous.scenario === scenario &&
        previous.manualFallback === manualFallback &&
        previous.offers.length === offers.length &&
        previous.offers.every((old) =>
          offers.some((o) => matches(o, old) && o.unitMinor === old.unitMinor),
        )
      )
        return null;
      next = {
        tenantId,
        currency,
        offers,
        scenario,
        manualFallback,
        budget,
        enabled: true,
        revision: id,
        adminId,
        effectiveAt: at,
      };
    }
    if (previous) await tx.update(policies).set(next).where(where);
    else await tx.insert(policies).values(next);
    const stopped = await tx
      .update(runs)
      .set({ state: 'STOPPED' })
      .where(
        and(
          eq(runs.tenantId, tenantId),
          eq(runs.currency, next.currency),
          eq(runs.state, 'RESERVED'),
        ),
      )
      .returning({ intentId: runs.intentId });
    return {
      id,
      before: previous ? policyView(previous) : null,
      after: { ...policyView(next), stopped: stopped.map((row) => row.intentId) },
    };
  }

  async next(scope: TenantContext, active: RehearsalPolicy[], at: Date, { tx }: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const [reserved] = await tx
      .select({ stepId: runs.stepId, intentId: runs.intentId })
      .from(runs)
      .where(and(eq(runs.tenantId, tenantId), eq(runs.state, 'RESERVED')))
      .orderBy(asc(runs.intentId))
      .limit(1);
    if (reserved) return [reserved];
    if (!active.length) return [];
    // Pre-filter on opt-in time and complete mapping identity. Never sweep old
    // orders, replay a step, or inspect a delivery secret to discover candidates.
    const grants = active.flatMap((p) =>
      p.offers.map((o) => ({ ...o, currency: p.currency, since: p.effectiveAt })),
    );
    const result = await tx.execute<{ id: string }>(sql`
    SELECT DISTINCT s.id,s.deadline FROM dp_manual_steps s
    JOIN orders o ON o.tenant_id=s.tenant_id AND o.id=s.order_id AND o.business_domain='DIGITAL' AND o.purpose='DIGITAL_PRODUCT' AND o.state='PAID'
    JOIN payments p ON p.tenant_id=s.tenant_id AND p.id=s.payment_id AND p.order_id=o.id AND p.state='CONFIRMED' AND p.business_domain='DIGITAL'
      AND p.customer_id=o.customer_id AND p.amount=o.total_amount AND p.currency=o.currency
    JOIN dp_order_fulfillments f ON f.tenant_id=s.tenant_id AND f.order_id=s.order_id AND f.payment_id=p.id AND f.order_line_id=s.line_id
      AND f.state IN ('AWAITING_DELIVERY','PARTIALLY_DELIVERED')
    JOIN dp_order_lines l ON l.tenant_id=s.tenant_id AND l.id=s.line_id AND l.order_id=s.order_id
    JOIN dp_supplier_mappings m ON m.tenant_id=s.tenant_id AND m.variant_id=l.variant_id
    JOIN dp_suppliers v ON v.tenant_id=s.tenant_id AND v.id=m.supplier_id
    JOIN jsonb_to_recordset(${JSON.stringify(grants)}::jsonb) AS a(
     "mappingId" uuid,"supplierId" uuid,"variantId" uuid,sku text,currency text,since timestamptz,"unitMinor" numeric
    ) ON m.id=a."mappingId" AND m.supplier_id=a."supplierId" AND m.variant_id=a."variantId" AND m.sku=a.sku AND m.currency=a.currency
    WHERE s.tenant_id=${tenantId} AND s.state='QUEUED' AND s.lease_version=0
    AND (${scope.botInstanceId}::uuid IS NULL OR l.bot_instance_id=${scope.botInstanceId}::uuid)
    AND s.created_at >= a.since AND s.deadline>${at.toISOString()}::timestamptz
    AND v.enabled AND m.enabled AND m.available AND l.quantity <= m.max_quantity AND l.quantity*a."unitMinor" <= m.max_total_minor
    AND (l.fulfillment_plan->>'strategy'='MANUAL' OR (l.fulfillment_plan->>'strategy'='INVENTORY_THEN_MANUAL'
      AND l.quantity=(SELECT count(*) FROM dp_allocations x WHERE x.tenant_id=s.tenant_id AND x.order_line_id=s.line_id AND x.reason='SALE')))
    AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.tenant_id=s.tenant_id AND r.payment_id=s.payment_id)
    AND NOT EXISTS (SELECT 1 FROM dp_refund_requests q WHERE q.tenant_id=s.tenant_id AND q.order_id=s.order_id AND q.state IN ('REQUESTED','ACCEPTED'))
    AND NOT EXISTS (SELECT 1 FROM dp_execution_intents i WHERE i.tenant_id=s.tenant_id AND i.step_id=s.id)
    AND NOT EXISTS (SELECT 1 FROM dp_rehearsals r WHERE r.tenant_id=s.tenant_id AND r.step_id=s.id)
    ORDER BY s.deadline, s.id LIMIT 4`);
    return result.rows.map((row) => ({ stepId: row.id, intentId: null }));
  }

  private async eligible(
    scope: TenantContext,
    stepId: string,
    active: RehearsalPolicy[],
    context: TransactionScope,
  ) {
    const { tx } = context;
    const tenantId = requireTenantId(scope);
    // Same payment -> order -> step locks, exact charged amount, inventory
    // allocation count and refund checks as the real manual execution lane.
    const step = await this.manual.lock(scope, stepId, context);
    if (!step || step.state !== 'QUEUED' || step.leaseVersion !== 0 || step.claim || step.intent)
      return null;
    const result = await tx.execute<{
      variant_id: string;
      quantity: number;
      created_at: string;
    }>(sql`
   SELECT l.variant_id,l.quantity,s.created_at
   FROM dp_manual_steps s
   JOIN dp_order_lines l ON l.tenant_id=s.tenant_id AND l.id=s.line_id AND l.order_id=s.order_id
   JOIN dp_order_fulfillments f ON f.tenant_id=s.tenant_id AND f.order_id=s.order_id AND f.payment_id=s.payment_id AND f.order_line_id=l.id
   WHERE s.tenant_id=${tenantId} AND s.id=${stepId} AND f.state IN ('AWAITING_DELIVERY','PARTIALLY_DELIVERED')
   AND NOT EXISTS(SELECT 1 FROM dp_refund_requests q WHERE q.tenant_id=s.tenant_id AND q.order_id=s.order_id AND q.state IN ('REQUESTED','ACCEPTED'))
   AND NOT EXISTS(SELECT 1 FROM dp_execution_intents i WHERE i.tenant_id=s.tenant_id AND i.step_id=s.id)`);
    const line = result.rows[0];
    if (!line) return null;
    const choices = active.flatMap((p) =>
      p.offers
        .filter(
          (o) =>
            o.variantId === line.variant_id &&
            Date.parse(p.effectiveAt) <= new Date(line.created_at).getTime(),
        )
        .map((o) => ({ offer: o, policy: p })),
    );
    if (!choices.length) return null;
    const rows = await this.available(
      scope,
      choices.map(({ offer }) => offer.mappingId),
      context,
    );
    if (this.clock.now() >= step.deadline) return null;
    for (const row of rows) {
      const selected = choices.find(
        (c) => matches(c.offer, row) && c.policy.currency === row.currency,
      );
      if (!selected || row.maxTotal === null || line.quantity > row.maxQuantity) continue;
      const total = BigInt(selected.offer.unitMinor) * BigInt(line.quantity);
      if (total > row.maxTotal) continue;
      return {
        policy: selected.policy,
        terms: {
          total,
          quantity: line.quantity,
          currency: row.currency,
          sku: row.sku,
          mappingId: row.mappingId,
          supplierName: row.supplierName,
          hybrid: step.strategy === 'INVENTORY_THEN_MANUAL',
        },
      };
    }
    return null;
  }

  async reserve(
    scope: TenantContext,
    stepId: string,
    id: string,
    active: RehearsalPolicy[],
    at: Date,
    context: TransactionScope,
  ) {
    const tenantId = requireTenantId(scope);
    const selected = await this.eligible(scope, stepId, active, context);
    if (!selected) return null;
    const { policy, terms } = selected;
    const used = await this.committed(scope, policy.currency, context);
    const state = used + terms.total > BigInt(policy.budgetMinor) ? 'LIMIT_REACHED' : 'RESERVED';
    const insert = await context.tx
      .insert(runs)
      .values({
        ...terms,
        tenantId,
        intentId: id,
        stepId,
        revision: policy.revision,
        state,
        createdAt: at,
      })
      .onConflictDoNothing();
    if (insert.rowCount !== 1) return null;
    return {
      id,
      before: null,
      after: {
        state,
        stepId,
        mappingId: terms.mappingId,
        currency: terms.currency,
        totalMinor: terms.total.toString(),
        revision: policy.revision,
      },
    };
  }

  async execute(
    scope: TenantContext,
    stepId: string,
    intentId: string,
    active: RehearsalPolicy[],
    _at: Date,
    context: TransactionScope,
  ) {
    const [run] = await context.tx
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.tenantId, requireTenantId(scope)),
          eq(runs.intentId, intentId),
          eq(runs.stepId, stepId),
          eq(runs.state, 'RESERVED'),
        ),
      )
      .for('update');
    if (!run) return null;
    const selected = await this.eligible(scope, stepId, active, context);
    if (
      !selected ||
      selected.policy.revision !== run.revision ||
      selected.terms.mappingId !== run.mappingId ||
      selected.terms.supplierName !== run.supplierName ||
      selected.terms.total !== run.total ||
      selected.terms.currency !== run.currency ||
      selected.terms.sku !== run.sku ||
      selected.terms.hybrid !== run.hybrid ||
      selected.terms.quantity !== run.quantity
    ) {
      return this.finish(scope, run, 'STOPPED', context);
    }
    // In-process simulation only. It has no side effects outside this transaction.
    // Timeout commits UNKNOWN. No worker path can ever restart an UNKNOWN purchase.
    const state = await simulatePurchase({ ...run, estimatedTotal: run.total }, null, {
      action: 'START',
      scenario: selected.policy.scenario,
      manualFallback: selected.policy.manualFallback,
      idempotencyKey: intentId,
    });
    return this.finish(scope, run, state ?? 'STOPPED', context);
  }

  private async finish(scope: TenantContext, run: Run, state: State, { tx }: TransactionScope) {
    const result = await tx
      .update(runs)
      .set({ state })
      .where(
        and(
          eq(runs.tenantId, requireTenantId(scope)),
          eq(runs.intentId, run.intentId),
          eq(runs.state, run.state),
        ),
      );
    if (result.rowCount !== 1) throw new Error('Supplier rehearsal lost its state transition.');
    return { id: run.intentId, before: { state: run.state }, after: { state } };
  }
}
