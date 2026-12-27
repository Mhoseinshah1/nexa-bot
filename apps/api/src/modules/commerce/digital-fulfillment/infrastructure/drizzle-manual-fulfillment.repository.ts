import { and, asc, count, desc, eq, inArray, notExists, sql } from 'drizzle-orm';
import {
  DIGITAL_MANUAL_FULFILLMENT_STATES,
  digitalVariantSchema,
  type DigitalManualDetail,
  type DigitalManualList,
  type DigitalManualListQuery,
  type TenantContext,
} from '@nexa/contracts';
import { withSystemScopeIn } from '../../../../infrastructure/persistence/database-scope.js';
import {
  admins,
  dpAllocations,
  dpExecutionIntents,
  dpManualClaims,
  dpManualDeliveries,
  dpManualSteps,
  dpOrderFulfillments,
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
  ManualDelivery,
  ManualListRow,
  ManualMutation,
  ManualStepFacts,
  ManualFulfillmentRepository,
} from '../application/manual-fulfillment-ports.js';

export class DrizzleManualFulfillmentRepository implements ManualFulfillmentRepository {
  async read(
    scope: TenantContext,
    stepId: string,
    { tx }: TransactionScope,
  ): Promise<ManualStepFacts | null> {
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

  async orderOf(scope: TenantContext, stepId: string, { tx }: TransactionScope) {
    const [row] = await tx
      .select({
        orderId: dpManualSteps.orderId,
        paymentId: dpManualSteps.paymentId,
        lineId: dpManualSteps.lineId,
        customerId: orders.customerId,
        botInstanceId: dpOrderLines.botInstanceId,
      })
      .from(dpManualSteps)
      .innerJoin(
        orders,
        and(eq(orders.tenantId, dpManualSteps.tenantId), eq(orders.id, dpManualSteps.orderId)),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, dpManualSteps.tenantId),
          eq(dpOrderLines.id, dpManualSteps.lineId),
        ),
      )
      .where(and(eq(dpManualSteps.tenantId, requireTenantId(scope)), eq(dpManualSteps.id, stepId)));
    if (row === undefined) throw new Error('A manual delivery lost its order.');
    return row;
  }

  async setFulfillment(
    scope: TenantContext,
    orderId: string,
    state: 'DELIVERED' | 'REFUND_REQUESTED',
    { tx }: TransactionScope,
  ): Promise<void> {
    await withSystemScopeIn(tx, 'digital delivery: the order follows its manual part', async () => {
      const { rowCount } = await tx
        .update(dpOrderFulfillments)
        .set({ state })
        .where(
          and(
            eq(dpOrderFulfillments.tenantId, requireTenantId(scope)),
            eq(dpOrderFulfillments.orderId, orderId),
            inArray(dpOrderFulfillments.state, ['AWAITING_DELIVERY', 'PARTIALLY_DELIVERED']),
          ),
        );
      checkOne(rowCount);
    });
  }

  private rows({ tx }: TransactionScope) {
    return tx
      .select({
        id: dpManualSteps.id,
        state: dpManualSteps.state,
        deadline: dpManualSteps.deadline,
        leaseVersion: dpManualSteps.leaseVersion,
        createdAt: dpManualSteps.createdAt,
        position: sql<string>`to_char(${dpManualSteps.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        orderId: dpManualSteps.orderId,
        orderCode: orders.code,
        lineId: dpOrderLines.id,
        productTitle: dpOrderLines.productTitle,
        variantTitle: dpOrderLines.variantTitle,
        quantity: dpOrderLines.quantity,
        plan: dpOrderLines.fulfillmentPlan,
        publicInputs: dpOrderLines.publicIdentifiers,
        inputsCiphertext: dpOrderLines.inputsCiphertext,
        inputsKeyId: dpOrderLines.inputsKeyId,
        claim: {
          operatorId: dpManualClaims.operatorId,
          expiresAt: dpManualClaims.expiresAt,
          state: dpManualClaims.state,
        },
        intent: { id: dpExecutionIntents.id, state: dpExecutionIntents.state },
      })
      .from(dpManualSteps)
      .innerJoin(
        orders,
        and(eq(orders.tenantId, dpManualSteps.tenantId), eq(orders.id, dpManualSteps.orderId)),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, dpManualSteps.tenantId),
          eq(dpOrderLines.id, dpManualSteps.lineId),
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
      .$dynamic();
  }

  async list(scope: TenantContext, query: DigitalManualListQuery, context: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const after = query.cursor === undefined ? null : query.cursor.split('|');
    const found = await this.rows(context)
      .where(
        and(
          eq(dpManualSteps.tenantId, tenantId),
          query.state === 'OPEN'
            ? inArray(dpManualSteps.state, ['QUEUED', 'CLAIMED', 'EXECUTING', 'RECONCILING'])
            : eq(dpManualSteps.state, query.state),
          after === null
            ? undefined
            : sql`(${dpManualSteps.createdAt}, ${dpManualSteps.id}) > (${after[0] ?? ''}::timestamptz, ${after[1] ?? ''}::uuid)`,
        ),
      )
      // The longest waiting first: that is the customer to serve next.
      .orderBy(asc(dpManualSteps.createdAt), asc(dpManualSteps.id))
      .limit(query.limit);
    const counted = await context.tx
      .select({ state: dpManualSteps.state, n: count() })
      .from(dpManualSteps)
      .where(eq(dpManualSteps.tenantId, tenantId))
      .groupBy(dpManualSteps.state);
    const byState = new Map(counted.map(({ state, n }) => [state, n]));
    return {
      rows: found.map(rowOf),
      totals: Object.fromEntries(
        DIGITAL_MANUAL_FULFILLMENT_STATES.map((state) => [state, byState.get(state) ?? 0]),
      ) as DigitalManualList['totals'],
    };
  }

  async detail(scope: TenantContext, stepId: string, context: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const { tx } = context;
    const [found] = await this.rows(context).where(
      and(eq(dpManualSteps.tenantId, tenantId), eq(dpManualSteps.id, stepId)),
    );
    if (found === undefined) return null;
    const plan = digitalVariantSchema.shape.fulfillmentPlan.parse(found.plan);
    const manual = plan.steps.find((step) => step.kind === 'MANUAL_ACTION');
    const [delivered] = await tx
      .select({
        at: dpManualDeliveries.deliveredAt,
        by: admins.username,
        note: dpManualDeliveries.note,
      })
      .from(dpManualDeliveries)
      .innerJoin(
        admins,
        and(
          eq(admins.tenantId, dpManualDeliveries.tenantId),
          eq(admins.id, dpManualDeliveries.deliveredByAdminId),
        ),
      )
      .where(and(eq(dpManualDeliveries.tenantId, tenantId), eq(dpManualDeliveries.stepId, stepId)));
    const claims = await tx
      .select({
        version: dpManualClaims.version,
        operator: admins.username,
        state: dpManualClaims.state,
        startedAt: dpManualClaims.createdAt,
        endedAt: dpManualClaims.closedAt,
        reason: dpManualClaims.releaseReason,
      })
      .from(dpManualClaims)
      .innerJoin(
        admins,
        and(eq(admins.tenantId, dpManualClaims.tenantId), eq(admins.id, dpManualClaims.operatorId)),
      )
      .where(and(eq(dpManualClaims.tenantId, tenantId), eq(dpManualClaims.stepId, stepId)))
      .orderBy(desc(dpManualClaims.version))
      .limit(50);
    return {
      row: rowOf(found),
      lineId: found.lineId,
      instructionsFa: manual?.kind === 'MANUAL_ACTION' ? manual.instructionsFa : '',
      publicInputs: found.publicInputs as DigitalManualDetail['publicInputs'],
      inputs:
        found.inputsCiphertext === null || found.inputsKeyId === null
          ? null
          : { ciphertext: found.inputsCiphertext, keyId: found.inputsKeyId },
      delivered: delivered === undefined ? null : { ...delivered, at: delivered.at.toISOString() },
      history: claims.map(({ startedAt, endedAt, ...claim }) => ({
        ...claim,
        startedAt: startedAt.toISOString(),
        endedAt: endedAt?.toISOString() ?? null,
      })),
    };
  }

  async lock(
    scope: TenantContext,
    stepId: string,
    context: TransactionScope,
  ): Promise<ManualStepFacts | null> {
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
    await withSystemScopeIn(tx, 'digital delivery: lock the tenant manual step', async () => {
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
    step: ManualStepFacts,
    mutation: ManualMutation,
    context: TransactionScope,
  ): Promise<void> {
    const { tx, scope: txScope } = context;
    const tenantId = requireTenantId(scope);
    if (requireTenantId(txScope) !== tenantId)
      throw new Error('Manual delivery transaction scope mismatch.');
    const { at, adminId } = mutation;

    await withSystemScopeIn(
      tx,
      'digital delivery: write the authorized manual step and evidence',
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
        const deliver = ({ body, note }: ManualDelivery) =>
          tx.insert(dpManualDeliveries).values({
            tenantId,
            stepId: step.id,
            bodyCiphertext: body.ciphertext,
            bodyKeyId: body.keyId,
            note,
            deliveredByAdminId: adminId,
            deliveredAt: at,
          });
        let deadline = step.deadline;
        let state: ManualStepFacts['state'];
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
          case 'COMPLETE':
          case 'REPORT_UNCERTAIN':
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
                    mutation.kind === 'REPORT_UNCERTAIN'
                      ? { state: 'UNCERTAIN' }
                      : {
                          state: 'EXECUTED',
                          resolvedAt: at,
                          reviewerId: adminId,
                          decisionReason: 'DELIVERED_BY_OPERATOR',
                        },
                  )
                  .where(and(intent, eq(dpExecutionIntents.state, 'COMMITTED')))
              ).rowCount,
            );
            if (mutation.kind === 'COMPLETE') await deliver(mutation.delivery);
            state = mutation.kind === 'COMPLETE' ? 'DELIVERED' : 'RECONCILING';
            break;
          case 'REQUEUE':
            deadline = mutation.deadline;
            state = 'QUEUED';
            break;
          case 'GIVE_UP':
            state = 'REFUND_REQUESTED';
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
            if (mutation.delivery !== null) await deliver(mutation.delivery);
            state = mutation.outcome === 'EXECUTED' ? 'DELIVERED' : 'RECONCILING';
            break;
        }
        checkOne(
          (
            await tx
              .update(dpManualSteps)
              .set({ state, deadline, leaseVersion: version, updatedAt: at })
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

type StepRow = Awaited<ReturnType<DrizzleManualFulfillmentRepository['rows']>>[number];

function rowOf(row: StepRow): ManualListRow {
  const plan = digitalVariantSchema.shape.fulfillmentPlan.parse(row.plan);
  if (plan.strategy === 'INVENTORY') throw new Error('A stock order has no manual delivery.');
  return {
    id: row.id,
    state: row.state,
    strategy: plan.strategy,
    leaseVersion: row.leaseVersion,
    intent: row.intent,
    orderId: row.orderId,
    orderCode: row.orderCode,
    productTitle: row.productTitle,
    variantTitle: row.variantTitle,
    quantity: row.quantity,
    paidAt: row.createdAt,
    cursor: `${row.position}|${row.id}`,
    facts: {
      id: row.id,
      strategy: plan.strategy,
      state: row.state,
      deadline: row.deadline,
      leaseVersion: row.leaseVersion,
      claim: row.claim,
      intent: row.intent,
    },
  };
}

function checkOne(rowCount: number | null): void {
  if (rowCount !== 1) throw new Error('Locked manual delivery record changed.');
}
