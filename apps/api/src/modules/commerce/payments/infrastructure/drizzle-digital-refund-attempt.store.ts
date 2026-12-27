import {
  TELEGRAM_CHARGE_CLOCK_SKEW_MS,
  TELEGRAM_STARS_CURRENCY,
  type TenantContext,
} from '@nexa/contracts';
import { and, asc, eq, exists, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  botInstances,
  customers,
  digitalStarsWalletConsents,
  dpOrderFulfillments,
  dpOrderLines,
  gatewayInvoices,
  orders,
  payments,
  refundProviderAttempts,
  refunds,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  DigitalRefundAttempt,
  DigitalRefundAttemptStore,
  DigitalRefundCharge,
  DigitalRefundPositiveEvidence,
} from '../application/digital-refund-attempt.js';
import type { DigitalStarsWalletTarget } from '../application/digital-refund-desk.service.js';
import { STARS_REFUNDED_STATUS } from '../domain/telegram-stars.js';

export class DrizzleDigitalRefundAttemptStore implements DigitalRefundAttemptStore {
  async lock(scope: TenantContext, refundId: string, context: TransactionScope) {
    const { tx } = context;
    const tenantId = requireTenantId(scope);
    const [target] = await tx
      .select({ paymentId: refunds.paymentId })
      .from(refunds)
      .where(and(eq(refunds.tenantId, tenantId), eq(refunds.id, refundId)));
    if (target === undefined) return null;
    const locked = await this.lockObligation(scope, target.paymentId, context);
    if (locked === null || locked.orderState !== 'PAID') return null;
    const [refund, competing] = await this.lockRefunds(locked, context);
    if (
      competing !== undefined ||
      refund?.id !== refundId ||
      refund.state !== 'AWAITING_EXTERNAL' ||
      !matchesRefund(locked, refund)
    )
      return null;

    const [attempt, duplicate] = await tx
      .select()
      .from(refundProviderAttempts)
      .where(
        and(
          eq(refundProviderAttempts.tenantId, tenantId),
          eq(refundProviderAttempts.refundId, refundId),
          inArray(refundProviderAttempts.state, ['PLANNED', 'IN_FLIGHT', 'UNKNOWN']),
        ),
      )
      .limit(2)
      .for('update');
    if (attempt === undefined || duplicate !== undefined) return null;
    return {
      refundId,
      attemptKey: attempt.attemptKey,
      n: attempt.n,
      state: attempt.state as DigitalRefundAttempt['state'],
      requestSentAt: attempt.requestSentAt,
      createdAt: attempt.createdAt,
      nextActionAt: attempt.nextActionAt,
      inquiryCount: attempt.inquiryCount,
      escalatedAt: attempt.escalatedAt,
      providerAlreadyRefunded: locked.providerAlreadyRefunded,
      botActive: locked.botActive,
      charge: locked.charge,
    } satisfies DigitalRefundAttempt;
  }

  async plan(
    scope: TenantContext,
    orderId: string,
    ids: { refundId: string; attemptKey: string },
    at: Date,
    context: TransactionScope,
  ): Promise<{ refundId: string; created: boolean } | null> {
    const { tx } = context;
    const tenantId = requireTenantId(scope);
    const [target] = await tx
      .select({ paymentId: dpOrderFulfillments.paymentId })
      .from(dpOrderFulfillments)
      .where(
        and(eq(dpOrderFulfillments.tenantId, tenantId), eq(dpOrderFulfillments.orderId, orderId)),
      );
    if (target === undefined) return null;
    const locked = await this.lockObligation(scope, target.paymentId, context);
    if (locked === null || locked.orderId !== orderId) return null;
    const [refund, competing] = await this.lockRefunds(locked, context);
    if (competing !== undefined) return null;
    if (refund !== undefined)
      return matchesRefund(locked, refund) ? { refundId: refund.id, created: false } : null;
    if (locked.orderState !== 'PAID' || !locked.botActive) return null;

    await tx.insert(refunds).values({
      tenantId,
      id: ids.refundId,
      orderId,
      paymentId: locked.charge.paymentId,
      customerId: locked.customerId,
      amount: locked.principal,
      currency: locked.currency,
      channel: 'PROVIDER',
      state: 'AWAITING_EXTERNAL',
      reason: 'UNDELIVERABLE',
      createdAt: at,
      updatedAt: at,
    });
    await tx.insert(refundProviderAttempts).values({
      tenantId,
      refundId: ids.refundId,
      n: 1,
      attemptKey: ids.attemptKey,
      state: 'PLANNED',
      createdAt: at,
      updatedAt: at,
    });
    return { refundId: ids.refundId, created: true };
  }

  async walletTarget(
    scope: TenantContext,
    orderId: string,
    context: TransactionScope,
  ): Promise<DigitalStarsWalletTarget | null> {
    const { tx } = context;
    const tenantId = requireTenantId(scope);
    const [target] = await tx
      .select({ id: refunds.id, paymentId: refunds.paymentId })
      .from(refunds)
      .where(
        and(
          eq(refunds.tenantId, tenantId),
          eq(refunds.orderId, orderId),
          eq(refunds.channel, 'PROVIDER'),
          eq(refunds.state, 'FAILED'),
        ),
      )
      .limit(1);
    if (target === undefined) return null;
    // The provider completion, dispatch and this credit take the same locks in the same order.
    const locked = await this.lockObligation(scope, target.paymentId, context);
    if (
      locked === null ||
      locked.orderId !== orderId ||
      locked.orderState !== 'PAID' ||
      locked.providerAlreadyRefunded
    )
      return null;
    const [refund, competing] = await this.lockRefunds(locked, context);
    if (
      competing !== undefined ||
      refund?.id !== target.id ||
      refund.state !== 'FAILED' ||
      !matchesRefund(locked, refund)
    )
      return null;
    const attempts = await tx
      .select({
        n: refundProviderAttempts.n,
        state: refundProviderAttempts.state,
        evidence: refundProviderAttempts.evidenceKind,
        sentAt: refundProviderAttempts.requestSentAt,
      })
      .from(refundProviderAttempts)
      .where(
        and(
          eq(refundProviderAttempts.tenantId, tenantId),
          eq(refundProviderAttempts.refundId, refund.id),
        ),
      )
      .orderBy(asc(refundProviderAttempts.n))
      .limit(4);
    if (
      attempts.length === 0 ||
      attempts.length > 3 ||
      attempts.some(
        (attempt, index) =>
          attempt.n !== index + 1 ||
          attempt.state !== 'FAILED' ||
          attempt.evidence !== 'PROVEN_NOT_EXECUTED' ||
          attempt.sentAt === null,
      )
    )
      return null;
    const [consent] = await tx
      .select({ acceptedAt: digitalStarsWalletConsents.acceptedAt })
      .from(digitalStarsWalletConsents)
      .where(
        and(
          eq(digitalStarsWalletConsents.tenantId, tenantId),
          eq(digitalStarsWalletConsents.providerRefundId, refund.id),
        ),
      );
    return {
      providerRefundId: refund.id,
      orderId,
      paymentId: target.paymentId,
      customerId: locked.customerId,
      botInstanceId: locked.charge.botInstanceId,
      principal: locked.principal,
      currency: locked.currency,
      consentedAt: consent?.acceptedAt ?? null,
    };
  }

  async acceptWallet(
    scope: TenantContext,
    providerRefundId: string,
    at: Date,
    { tx }: TransactionScope,
  ) {
    const rows = await tx
      .insert(digitalStarsWalletConsents)
      .values({ tenantId: requireTenantId(scope), providerRefundId, acceptedAt: at })
      .onConflictDoNothing()
      .returning({ id: digitalStarsWalletConsents.providerRefundId });
    return rows.length === 1;
  }

  async finishWallet(scope: TenantContext, orderId: string, at: Date, { tx }: TransactionScope) {
    const rows = await tx
      .update(orders)
      .set({ state: 'REFUNDED', refundedAt: at, updatedAt: at })
      .where(
        and(
          eq(orders.tenantId, requireTenantId(scope)),
          eq(orders.id, orderId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.state, 'PAID'),
        ),
      )
      .returning({ id: orders.id });
    return rows.length === 1;
  }

  private lockRefunds(locked: LockedObligation, { tx }: TransactionScope) {
    return tx
      .select({
        id: refunds.id,
        state: refunds.state,
        channel: refunds.channel,
        orderId: refunds.orderId,
        customerId: refunds.customerId,
        amount: refunds.amount,
        currency: refunds.currency,
      })
      .from(refunds)
      .where(
        and(
          eq(refunds.tenantId, locked.charge.tenantId),
          eq(refunds.paymentId, locked.charge.paymentId),
        ),
      )
      .limit(2)
      .for('update');
  }

  private async lockObligation(
    scope: TenantContext,
    paymentId: string,
    { tx }: TransactionScope,
  ): Promise<LockedObligation | null> {
    const tenantId = requireTenantId(scope);
    const [target] = await tx
      .select({ botInstanceId: gatewayInvoices.botInstanceId })
      .from(gatewayInvoices)
      .where(and(eq(gatewayInvoices.tenantId, tenantId), eq(gatewayInvoices.paymentId, paymentId)));
    if (
      target?.botInstanceId == null ||
      (scope.botInstanceId !== null && scope.botInstanceId !== target.botInstanceId)
    )
      return null;

    // The Stars intake path holds the same bot, invoice, payment and order locks in this order.
    const [bot] = await tx
      .select({ id: botInstances.id, status: botInstances.status })
      .from(botInstances)
      .where(and(eq(botInstances.tenantId, tenantId), eq(botInstances.id, target.botInstanceId)))
      .for('share');
    if (bot === undefined) return null;
    const [invoice] = await tx
      .select({ id: gatewayInvoices.paymentId })
      .from(gatewayInvoices)
      .where(
        and(
          eq(gatewayInvoices.tenantId, tenantId),
          eq(gatewayInvoices.paymentId, paymentId),
          eq(gatewayInvoices.botInstanceId, bot.id),
        ),
      )
      .for('update');
    if (invoice === undefined) return null;
    const [payment] = await tx
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.id, invoice.id)))
      .for('update');
    if (payment?.orderId == null) return null;
    const [order] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.tenantId, tenantId), eq(orders.id, payment.orderId)))
      .for('update');
    if (order === undefined) return null;

    const [row] = await tx
      .select({
        orderId: orders.id,
        orderState: orders.state,
        customerId: payments.customerId,
        principal: payments.amount,
        currency: payments.currency,
        // Stars intake authenticates the payer against this tenant/customer identity.
        telegramUserId: customers.telegramUserId,
        providerStatus: gatewayInvoices.providerStatus,
        botInstanceId: dpOrderLines.botInstanceId,
        chargeId: gatewayInvoices.providerChargeId,
        chargeAt: gatewayInvoices.providerChargeAt,
        paymentCreatedAt: payments.createdAt,
        stars: dpOrderLines.starsAmount,
      })
      .from(payments)
      .innerJoin(
        customers,
        and(eq(customers.tenantId, payments.tenantId), eq(customers.id, payments.customerId)),
      )
      .innerJoin(
        orders,
        and(
          eq(orders.tenantId, payments.tenantId),
          eq(orders.id, payments.orderId),
          eq(orders.customerId, payments.customerId),
          eq(orders.totalAmount, payments.amount),
          eq(orders.currency, payments.currency),
        ),
      )
      .innerJoin(
        dpOrderFulfillments,
        and(
          eq(dpOrderFulfillments.tenantId, orders.tenantId),
          eq(dpOrderFulfillments.orderId, orders.id),
          eq(dpOrderFulfillments.customerId, orders.customerId),
          eq(dpOrderFulfillments.paymentId, payments.id),
          eq(dpOrderFulfillments.state, 'REFUND_REQUESTED'),
        ),
      )
      .innerJoin(
        dpOrderLines,
        and(
          eq(dpOrderLines.tenantId, dpOrderFulfillments.tenantId),
          eq(dpOrderLines.orderId, dpOrderFulfillments.orderId),
          eq(dpOrderLines.id, dpOrderFulfillments.orderLineId),
          eq(dpOrderLines.businessDomain, orders.businessDomain),
        ),
      )
      .innerJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, payments.tenantId),
          eq(gatewayInvoices.paymentId, payments.id),
          eq(gatewayInvoices.botInstanceId, dpOrderLines.botInstanceId),
          eq(gatewayInvoices.sentAmount, dpOrderLines.starsAmount),
        ),
      )
      .where(
        and(
          eq(payments.tenantId, tenantId),
          eq(payments.id, invoice.id),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.method, 'GATEWAY'),
          eq(payments.gatewayProvider, 'TELEGRAM_STARS'),
          eq(payments.state, 'CONFIRMED'),
          eq(orders.id, order.id),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.purpose, 'DIGITAL_PRODUCT'),
          inArray(orders.state, ['PAID', 'REFUNDED']),
          eq(gatewayInvoices.provider, 'TELEGRAM_STARS'),
          eq(gatewayInvoices.providerUnit, TELEGRAM_STARS_CURRENCY),
          eq(gatewayInvoices.conversionPolicy, 'FIXED_STARS'),
          eq(gatewayInvoices.outcome, 'SETTLED'),
          eq(dpOrderLines.botInstanceId, bot.id),
        ),
      );
    if (row === undefined || row.stars === null || !row.chargeId) return null;
    return {
      orderId: row.orderId,
      orderState: row.orderState,
      customerId: row.customerId,
      principal: row.principal,
      currency: row.currency,
      providerAlreadyRefunded: row.providerStatus === STARS_REFUNDED_STATUS,
      botActive: bot.status === 'ACTIVE',
      charge: {
        tenantId,
        paymentId,
        telegramUserId: row.telegramUserId,
        botInstanceId: row.botInstanceId,
        chargeId: row.chargeId,
        // F-01: a paid order whose charge carried no usable date is still owed its refund. The
        // charge id identifies it; the date only bounds the history read, and nothing can have
        // been charged before its payment existed.
        chargeAt:
          row.chargeAt ?? new Date(row.paymentCreatedAt.getTime() - TELEGRAM_CHARGE_CLOCK_SKEW_MS),
        amountMinor: row.stars,
        currency: TELEGRAM_STARS_CURRENCY,
      },
    };
  }

  async findDue(
    scope: TenantContext,
    at: Date,
    limit: number,
    { tx }: TransactionScope,
  ): Promise<readonly { refundId: string; state: 'PLANNED' | 'IN_FLIGHT' | 'UNKNOWN' }[]> {
    const tenantId = requireTenantId(scope);
    const alreadyRefunded = eq(gatewayInvoices.providerStatus, STARS_REFUNDED_STATUS);
    const due = sql<Date>`coalesce(${refundProviderAttempts.nextActionAt}, CASE
      WHEN ${refundProviderAttempts.state} = 'PLANNED' AND ${gatewayInvoices.providerStatus}
        IS DISTINCT FROM ${STARS_REFUNDED_STATUS}
        THEN ${refundProviderAttempts.createdAt}
      ELSE coalesce(${refundProviderAttempts.requestSentAt}, ${refundProviderAttempts.createdAt}) + interval '5 minutes'
      END)`;
    const rows = await tx
      .select({
        refundId: refunds.id,
        state: sql<'PLANNED' | 'IN_FLIGHT' | 'UNKNOWN'>`CASE WHEN ${alreadyRefunded}
          AND ${refundProviderAttempts.state} = 'PLANNED' THEN 'UNKNOWN'
          ELSE ${refundProviderAttempts.state} END`,
      })
      .from(refundProviderAttempts)
      .innerJoin(
        refunds,
        and(
          eq(refunds.tenantId, refundProviderAttempts.tenantId),
          eq(refunds.id, refundProviderAttempts.refundId),
        ),
      )
      .innerJoin(
        payments,
        and(
          eq(payments.tenantId, refunds.tenantId),
          eq(payments.id, refunds.paymentId),
          eq(payments.orderId, refunds.orderId),
        ),
      )
      .innerJoin(orders, and(eq(orders.tenantId, refunds.tenantId), eq(orders.id, refunds.orderId)))
      .innerJoin(
        dpOrderFulfillments,
        and(
          eq(dpOrderFulfillments.tenantId, orders.tenantId),
          eq(dpOrderFulfillments.orderId, orders.id),
          eq(dpOrderFulfillments.paymentId, payments.id),
        ),
      )
      .innerJoin(
        gatewayInvoices,
        and(
          eq(gatewayInvoices.tenantId, payments.tenantId),
          eq(gatewayInvoices.paymentId, payments.id),
        ),
      )
      .innerJoin(
        botInstances,
        and(
          eq(botInstances.tenantId, gatewayInvoices.tenantId),
          eq(botInstances.id, gatewayInvoices.botInstanceId),
        ),
      )
      .where(
        and(
          eq(refundProviderAttempts.tenantId, tenantId),
          eq(refunds.state, 'AWAITING_EXTERNAL'),
          eq(refunds.channel, 'PROVIDER'),
          eq(payments.businessDomain, 'DIGITAL'),
          eq(payments.state, 'CONFIRMED'),
          eq(gatewayInvoices.provider, 'TELEGRAM_STARS'),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.state, 'PAID'),
          eq(dpOrderFulfillments.state, 'REFUND_REQUESTED'),
          or(
            eq(botInstances.status, 'ACTIVE'),
            and(
              or(isNotNull(refundProviderAttempts.requestSentAt), alreadyRefunded),
              sql`coalesce(${refundProviderAttempts.requestSentAt}, ${refundProviderAttempts.createdAt})
              + interval '24 hours' <= ${at.toISOString()}::timestamptz`,
            ),
          ),
          scope.botInstanceId === null ? undefined : eq(botInstances.id, scope.botInstanceId),
          isNull(refundProviderAttempts.escalatedAt),
          or(
            inArray(refundProviderAttempts.state, ['IN_FLIGHT', 'UNKNOWN']),
            and(eq(refundProviderAttempts.state, 'PLANNED'), alreadyRefunded),
          ),
          lte(due, at.toISOString()),
        ),
      )
      .orderBy(asc(due), asc(refunds.id))
      .limit(limit);
    return rows;
  }

  async claim(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    nextInquiryAt: Date,
    { tx }: TransactionScope,
  ) {
    const prior = alias(refundProviderAttempts, 'prior_digital_refund');
    const claimed = await tx
      .update(refundProviderAttempts)
      .set({ state: 'IN_FLIGHT', requestSentAt: at, updatedAt: at, nextActionAt: nextInquiryAt })
      .where(
        and(
          attemptIdentity(scope, attempt),
          eq(refundProviderAttempts.state, 'PLANNED'),
          isNull(refundProviderAttempts.requestSentAt),
          isNull(refundProviderAttempts.escalatedAt),
          or(
            isNull(refundProviderAttempts.nextActionAt),
            lte(refundProviderAttempts.nextActionAt, at),
          ),
          attempt.n === 1
            ? undefined
            : and(
                isNotNull(refundProviderAttempts.nextActionAt),
                exists(
                  tx
                    .select({ n: prior.n })
                    .from(prior)
                    .where(
                      and(
                        eq(prior.tenantId, requireTenantId(scope)),
                        eq(prior.refundId, attempt.refundId),
                        eq(prior.n, attempt.n - 1),
                        eq(prior.state, 'FAILED'),
                        eq(prior.evidenceKind, 'PROVEN_NOT_EXECUTED'),
                        isNotNull(prior.requestSentAt),
                      ),
                    ),
                ),
              ),
        ),
      )
      .returning({ refundId: refundProviderAttempts.refundId });
    return claimed.length === 1;
  }

  async markUnknown(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    { tx }: TransactionScope,
  ) {
    await tx
      .update(refundProviderAttempts)
      .set({ state: 'UNKNOWN', updatedAt: at })
      .where(and(attemptIdentity(scope, attempt), eq(refundProviderAttempts.state, 'IN_FLIGHT')));
  }

  async startInquiry(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    nextInquiryAt: Date | null,
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const written = await tx
      .update(refundProviderAttempts)
      .set({
        state: attempt.state === 'PLANNED' ? 'PLANNED' : 'UNKNOWN',
        nextActionAt: nextInquiryAt,
        inquiryCount: sql`${refundProviderAttempts.inquiryCount} + 1`,
        updatedAt: at,
      })
      .where(
        and(
          attemptIdentity(scope, attempt),
          eq(refundProviderAttempts.state, attempt.state),
          eq(refundProviderAttempts.inquiryCount, attempt.inquiryCount),
        ),
      )
      .returning({ refundId: refundProviderAttempts.refundId });
    return written.length === 1;
  }

  async escalate(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    at: Date,
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const written = await tx
      .update(refundProviderAttempts)
      .set({
        state: attempt.state === 'PLANNED' ? 'PLANNED' : 'UNKNOWN',
        nextActionAt: null,
        escalatedAt: at,
        updatedAt: at,
      })
      .where(
        and(
          attemptIdentity(scope, attempt),
          eq(refundProviderAttempts.state, attempt.state),
          isNull(refundProviderAttempts.escalatedAt),
        ),
      )
      .returning({ refundId: refundProviderAttempts.refundId });
    return written.length === 1;
  }

  async complete(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    evidence: DigitalRefundPositiveEvidence,
    at: Date,
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const changed = await tx
      .update(refundProviderAttempts)
      .set({
        state: 'SUCCEEDED',
        evidenceKind: evidence,
        responseReceivedAt: evidence === 'EXACT_TRUE' ? at : null,
        resolvedAt: at,
        nextActionAt: null,
        updatedAt: at,
      })
      .where(
        and(
          attemptIdentity(scope, attempt),
          eq(refundProviderAttempts.state, attempt.state),
          evidence === 'EXACT_TRUE' ? isNotNull(refundProviderAttempts.requestSentAt) : undefined,
        ),
      )
      .returning({ refundId: refundProviderAttempts.refundId });
    if (changed.length !== 1) return false;

    const tenantId = requireTenantId(scope);
    const [refund] = await tx
      .update(refunds)
      .set({
        state: 'COMPLETED',
        completedAt: at,
        updatedAt: at,
      })
      .where(
        and(
          eq(refunds.tenantId, tenantId),
          eq(refunds.id, attempt.refundId),
          eq(refunds.paymentId, attempt.charge.paymentId),
          eq(refunds.state, 'AWAITING_EXTERNAL'),
        ),
      )
      .returning({ orderId: refunds.orderId });
    if (refund?.orderId == null)
      throw new Error('Locked digital refund no longer has a paid order.');
    const order = await tx
      .update(orders)
      .set({
        state: 'REFUNDED',
        refundedAt: at,
        updatedAt: at,
      })
      .where(
        and(
          eq(orders.tenantId, tenantId),
          eq(orders.id, refund.orderId),
          eq(orders.businessDomain, 'DIGITAL'),
          eq(orders.state, 'PAID'),
        ),
      )
      .returning({ id: orders.id });
    if (order.length !== 1)
      throw new Error('Locked digital refund did not transition its paid order.');
    return true;
  }

  async resolveNotExecuted(
    scope: TenantContext,
    attempt: DigitalRefundAttempt,
    retryAt: Date | null,
    at: Date,
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const changed = await tx
      .update(refundProviderAttempts)
      .set({
        state: 'FAILED',
        evidenceKind: 'PROVEN_NOT_EXECUTED',
        resolvedAt: at,
        nextActionAt: null,
        updatedAt: at,
      })
      .where(
        and(
          attemptIdentity(scope, attempt),
          eq(refundProviderAttempts.state, 'UNKNOWN'),
          isNotNull(refundProviderAttempts.requestSentAt),
        ),
      )
      .returning({ refundId: refundProviderAttempts.refundId });
    if (changed.length !== 1) return false;

    const tenantId = requireTenantId(scope);
    if (retryAt !== null) {
      const n = attempt.n + 1;
      await tx.insert(refundProviderAttempts).values({
        tenantId,
        refundId: attempt.refundId,
        attemptKey: `${attempt.refundId}:${String(n)}`,
        n,
        state: 'PLANNED',
        nextActionAt: retryAt,
        createdAt: at,
        updatedAt: at,
      });
    } else {
      const changedRefund = await tx
        .update(refunds)
        .set({
          state: 'FAILED',
          updatedAt: at,
        })
        .where(
          and(
            eq(refunds.tenantId, tenantId),
            eq(refunds.id, attempt.refundId),
            eq(refunds.paymentId, attempt.charge.paymentId),
            eq(refunds.state, 'AWAITING_EXTERNAL'),
          ),
        )
        .returning({ id: refunds.id });
      if (changedRefund.length !== 1)
        throw new Error('Locked digital refund did not record its failure.');
    }
    return true;
  }
}

function attemptIdentity(scope: TenantContext, attempt: DigitalRefundAttempt) {
  return and(
    eq(refundProviderAttempts.tenantId, requireTenantId(scope)),
    eq(refundProviderAttempts.refundId, attempt.refundId),
    eq(refundProviderAttempts.attemptKey, attempt.attemptKey),
    eq(refundProviderAttempts.n, attempt.n),
    attempt.requestSentAt === null
      ? isNull(refundProviderAttempts.requestSentAt)
      : eq(refundProviderAttempts.requestSentAt, attempt.requestSentAt),
  );
}

interface LockedObligation {
  readonly orderId: string;
  readonly orderState: string;
  readonly customerId: string;
  readonly principal: bigint;
  readonly currency: string;
  readonly providerAlreadyRefunded: boolean;
  readonly botActive: boolean;
  readonly charge: DigitalRefundCharge;
}

function matchesRefund(
  locked: LockedObligation,
  refund: {
    orderId: string | null;
    customerId: string;
    amount: bigint;
    currency: string;
    channel: string;
  },
): boolean {
  return (
    refund.orderId === locked.orderId &&
    refund.customerId === locked.customerId &&
    refund.amount === locked.principal &&
    refund.currency === locked.currency &&
    refund.channel === 'PROVIDER'
  );
}
