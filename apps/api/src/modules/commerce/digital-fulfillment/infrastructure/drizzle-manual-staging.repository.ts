import { and, count, eq, notExists } from 'drizzle-orm';
import { digitalVariantSchema, type TenantContext } from '@nexa/contracts';
import { withSystemScopeIn } from '../../../../infrastructure/persistence/database-scope.js';
import {
  dpAllocations,
  dpExecutionIntents,
  dpManualClaims,
  dpManualSteps,
  dpOrderLines,
  orders,
  payments,
  refunds,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  ManualMutation,
  ManualStagingFacts,
  ManualStagingRepository,
} from '../application/manual-staging-ports.js';

export class DrizzleManualStagingRepository implements ManualStagingRepository {
  async read(
    scope: TenantContext,
    stepId: string,
    { tx }: TransactionScope,
  ): Promise<ManualStagingFacts | null> {
    const tenantId = requireTenantId(scope);
    const [row] = await tx
      .select({
        id: dpManualSteps.id,
        state: dpManualSteps.state,
        deadline: dpManualSteps.deadline,
        leaseVersion: dpManualSteps.leaseVersion,
        claim: {
          operatorId: dpManualClaims.operatorId,
          expiresAt: dpManualClaims.expiresAt,
          state: dpManualClaims.state,
        },
        intent: { id: dpExecutionIntents.id, state: dpExecutionIntents.state },
        lineId: dpOrderLines.id,
        plan: dpOrderLines.fulfillmentPlan,
        quantity: dpOrderLines.quantity,
      })
      .from(dpManualSteps)
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, dpManualSteps.tenantId),
          eq(orders.id, dpManualSteps.orderId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
          eq(orders.state, 'PAID'),
        ),
      )
      .innerJoin(
        payments,
        and(
          eq(payments.tenantId, orders.tenantId),
          eq(payments.orderId, orders.id),
          eq(payments.id, dpManualSteps.paymentId),
          eq(payments.customerId, orders.customerId),
          eq(payments.amount, orders.totalAmount),
          eq(payments.currency, orders.currency),
          eq(payments.state, 'CONFIRMED'),
          eq(payments.businessDomain, 'DIGITAL'),
        ),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, orders.tenantId),
          eq(dpOrderLines.orderId, orders.id),
          eq(dpOrderLines.id, dpManualSteps.lineId),
          scope.botInstanceId === null
            ? undefined
            : eq(dpOrderLines.botInstanceId, scope.botInstanceId),
        ),
      )
      .leftJoin(
        dpManualClaims,
        and(
          eq(dpManualClaims.tenantId, dpManualSteps.tenantId),
          eq(dpManualClaims.stepId, dpManualSteps.id),
          eq(dpManualClaims.version, dpManualSteps.leaseVersion),
        ),
      )
      .leftJoin(
        dpExecutionIntents,
        and(
          eq(dpExecutionIntents.tenantId, dpManualClaims.tenantId),
          eq(dpExecutionIntents.stepId, dpManualClaims.stepId),
          eq(dpExecutionIntents.claimVersion, dpManualClaims.version),
        ),
      )
      .where(
        and(
          eq(dpManualSteps.tenantId, tenantId),
          eq(dpManualSteps.id, stepId),
          notExists(
            tx
              .select({ id: refunds.id })
              .from(refunds)
              .where(
                and(eq(refunds.tenantId, tenantId), eq(refunds.paymentId, dpManualSteps.paymentId)),
              ),
          ),
        ),
      )
      .limit(1);
    if (row === undefined) return null;
    const plan = digitalVariantSchema.shape.fulfillmentPlan.safeParse(row.plan);
    if (!plan.success || plan.data.strategy === 'INVENTORY') return null;
    if (plan.data.strategy === 'INVENTORY_THEN_MANUAL') {
      const [allocation] = await tx
        .select({ n: count() })
        .from(dpAllocations)
        .where(
          and(
            eq(dpAllocations.tenantId, tenantId),
            eq(dpAllocations.orderLineId, row.lineId),
            eq(dpAllocations.reason, 'SALE'),
          ),
        );
      if (allocation?.n !== row.quantity) return null;
    }
    return {
      id: row.id,
      strategy: plan.data.strategy,
      state: row.state,
      deadline: row.deadline,
      leaseVersion: row.leaseVersion,
      claim: row.claim,
      intent: row.intent,
    };
  }

  async lock(
    scope: TenantContext,
    stepId: string,
    context: TransactionScope,
  ): Promise<ManualStagingFacts | null> {
    const { tx } = context;
    const tenantId = requireTenantId(scope);
    const [target] = await tx
      .select({ paymentId: dpManualSteps.paymentId, orderId: dpManualSteps.orderId })
      .from(dpManualSteps)
      .where(and(eq(dpManualSteps.tenantId, tenantId), eq(dpManualSteps.id, stepId)));
    if (target === undefined) return null;
    // The refund lane locks payment then order; manual decisions join that same ordering.
    await tx
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.id, target.paymentId)))
      .for('update');
    await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, target.orderId)))
      .for('update');
    await withSystemScopeIn(tx, 'digital staging: lock the tenant manual step', async () => {
      await tx
        .select({ id: dpManualSteps.id })
        .from(dpManualSteps)
        .where(and(eq(dpManualSteps.tenantId, tenantId), eq(dpManualSteps.id, stepId)))
        .for('update');
    });
    return this.read(scope, stepId, context);
  }

  async change(
    scope: TenantContext,
    step: ManualStagingFacts,
    mutation: ManualMutation,
    context: TransactionScope,
  ): Promise<void> {
    const { tx, scope: txScope } = context;
    const tenantId = requireTenantId(scope);
    if (requireTenantId(txScope) !== tenantId)
      throw new Error('Manual staging transaction scope mismatch.');
    const { at, adminId } = mutation;

    await withSystemScopeIn(
      tx,
      'digital staging: write the authorized manual step and evidence',
      async () => {
        const claimId = and(
          eq(dpManualClaims.tenantId, tenantId),
          eq(dpManualClaims.stepId, step.id),
          eq(dpManualClaims.version, step.leaseVersion),
        );
        const claim = and(claimId, eq(dpManualClaims.state, 'ACTIVE'));
        const intent = and(
          eq(dpExecutionIntents.tenantId, tenantId),
          eq(dpExecutionIntents.stepId, step.id),
          eq(dpExecutionIntents.claimVersion, step.leaseVersion),
        );
        const noIntent = notExists(
          tx.select({ id: dpExecutionIntents.id }).from(dpExecutionIntents).where(intent),
        );
        let state: ManualStagingFacts['state'];
        let version = step.leaseVersion;

        switch (mutation.kind) {
          case 'CLAIM':
            version += 1;
            await tx.insert(dpManualClaims).values({
              tenantId,
              stepId: step.id,
              version,
              operatorId: adminId,
              createdAt: at,
              expiresAt: mutation.expiresAt,
            });
            state = 'CLAIMED';
            break;
          case 'RELEASE':
            checkOne(
              (
                await tx
                  .update(dpManualClaims)
                  .set({ state: 'RELEASED_SAFE', closedAt: at, releaseReason: mutation.reason })
                  .where(and(claim, noIntent))
              ).rowCount,
            );
            state = 'QUEUED';
            break;
          case 'LAPSE_NO_INTENT':
            checkOne(
              (
                await tx
                  .update(dpManualClaims)
                  .set({ state: 'LAPSED', closedAt: at })
                  .where(and(claim, noIntent))
              ).rowCount,
            );
            state = at < step.deadline ? 'QUEUED' : 'RECONCILING';
            break;
          case 'CLOSE_NO_INTENT':
            checkOne(
              (
                await tx
                  .update(dpManualClaims)
                  .set({ state: 'CONCLUDED' })
                  .where(and(claimId, eq(dpManualClaims.state, 'LAPSED'), noIntent))
              ).rowCount,
            );
            state = 'RECONCILING';
            break;
          case 'LAPSE':
            checkOne(
              (await tx.update(dpManualClaims).set({ state: 'LAPSED', closedAt: at }).where(claim))
                .rowCount,
            );
            if (step.intent !== null) {
              checkOne(
                (await tx.update(dpExecutionIntents).set({ state: 'UNCERTAIN' }).where(intent))
                  .rowCount,
              );
            }
            state = 'RECONCILING';
            break;
          case 'START':
            await tx.insert(dpExecutionIntents).values({
              tenantId,
              id: mutation.intentId,
              stepId: step.id,
              claimVersion: version,
              createdAt: at,
            });
            state = 'EXECUTING';
            break;
          case 'SIMULATE':
            checkOne(
              (
                await tx
                  .update(dpManualClaims)
                  .set({ state: 'CONCLUDED', closedAt: at })
                  .where(claim)
              ).rowCount,
            );
            checkOne(
              (
                await tx
                  .update(dpExecutionIntents)
                  .set(
                    mutation.outcome === 'UNCERTAIN'
                      ? { state: 'UNCERTAIN' }
                      : {
                          state: 'EXECUTED',
                          resolvedAt: at,
                          reviewerId: adminId,
                          decisionReason: 'SYNTHETIC_SUCCESS',
                        },
                  )
                  .where(and(intent, eq(dpExecutionIntents.state, 'COMMITTED')))
              ).rowCount,
            );
            state = mutation.outcome === 'EXECUTED' ? 'DELIVERED' : 'RECONCILING';
            break;
          case 'RECONCILE':
            checkOne(
              (
                await tx
                  .update(dpExecutionIntents)
                  .set({
                    state: mutation.outcome,
                    resolvedAt: at,
                    reviewerId: adminId,
                    decisionReason: mutation.reason,
                  })
                  .where(and(intent, eq(dpExecutionIntents.state, 'UNCERTAIN')))
              ).rowCount,
            );
            state = mutation.outcome === 'EXECUTED' ? 'DELIVERED' : 'RECONCILING';
            break;
        }
        checkOne(
          (
            await tx
              .update(dpManualSteps)
              .set({ state, leaseVersion: version, updatedAt: at })
              .where(
                and(
                  eq(dpManualSteps.tenantId, tenantId),
                  eq(dpManualSteps.id, step.id),
                  eq(dpManualSteps.state, step.state),
                  eq(dpManualSteps.leaseVersion, step.leaseVersion),
                ),
              )
          ).rowCount,
        );
      },
    );
  }
}

function checkOne(rowCount: number | null): void {
  if (rowCount !== 1) throw new Error('Locked manual staging record changed.');
}
