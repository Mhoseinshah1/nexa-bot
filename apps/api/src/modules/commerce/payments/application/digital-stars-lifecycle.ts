import type { GrowthRecorder } from '../../growth/application/growth-recorder.js';
import {
  DIGITAL_PAYMENT_POLICY_VERSION,
  COMMERCE_ERROR_CODES,
  errors,
  money,
  salesCurrencyCodeSchema,
  systemJobActor,
  TELEGRAM_STARS_CHECKOUT_HOLD_MS,
  TELEGRAM_STARS_CURRENCY,
  type ActorContext,
  type BotInstanceId,
  type CorrelationId,
  type IdGenerator,
  type Money,
  type PaymentId,
  type SalesChannel,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';
import type { DigitalCheckoutOrder } from '../../digital-orders/application/digital-order-confirm.service.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { DigitalOrderStock } from '../../digital-order-stock/ports.js';
import type { OrderCostCapture } from '../../costs/application/cost-capture.service.js';
import {
  digitalCheckoutPlan,
  planUsesStock,
} from '../../digital-fulfillment/domain/checkout-plan.js';
import type { DigitalFulfillmentService } from '../../digital-fulfillment/application/digital-fulfillment.service.js';
import {
  starsIdentityMismatch,
  starsPreCheckoutRefusal,
  type StarsCheckFacts,
} from '../domain/telegram-stars.js';
import type { GatewayInvoiceRecord, GatewayInvoiceRepository } from './gateway-invoice-ports.js';

interface DigitalStarsRows {
  payment: {
    id: string;
    orderId: string | null;
    customerId: string;
    method: string;
    provider: string | null;
    state: string;
    amount: bigint;
    currency: string;
    expiresAt: Date | null;
    checkoutHeldUntil: Date | null;
  };
  order?:
    | {
        id: string;
        state: string;
        purpose: string;
        amount: bigint;
        currency: string;
        expiresAt: Date | null;
      }
    | undefined;
  line?:
    | {
        id: string;
        variantId: string;
        quantity: number;
        botInstanceId: string;
        salesChannel: SalesChannel;
        starsAmount: bigint | null;
        plan: unknown;
      }
    | undefined;
  buyer?: { telegramUserId: string; status: string; firstSeenAt: Date } | undefined;
}

interface DueAttempt {
  readonly provider: 'TELEGRAM_STARS';
  readonly providerOrderId: string;
}

interface OperatorDecision {
  readonly adminId: string;
  readonly note: string;
}

/**
 * How long after an approved pre-checkout's hold ends an attempt with no charge goes to an
 * operator (F-03). Telegram charges within seconds of the approval and redelivers an update this
 * installation missed for up to a day, but a customer whose money may have left must not wait a
 * day to be looked at. Nothing is closed at this point, so a charge that is redelivered later
 * still settles the order.
 */
export const DIGITAL_CHECKOUT_REVIEW_AFTER_MS = 30 * 60_000;

export interface DigitalCheckoutSweepReport {
  /** Attempts Telegram was never allowed to charge, closed with their stock given back. */
  readonly expired: number;
  /** Attempts Telegram may have charged, put up for an operator. */
  readonly review: number;
}

interface DigitalStarsRepository {
  read(
    scope: TenantContext,
    paymentId: PaymentId,
    tx: TransactionScope,
  ): Promise<DigitalStarsRows | null>;
  domain(scope: TenantContext, paymentId: PaymentId, tx: TransactionScope): Promise<string | null>;
  previousPayments(scope: TenantContext, customerId: string, tx: TransactionScope): Promise<number>;
  open(
    scope: TenantContext,
    paymentId: PaymentId,
    order: DigitalCheckoutOrder,
    tx: TransactionScope,
  ): Promise<void>;
  hold(
    scope: TenantContext,
    paymentId: PaymentId,
    until: Date,
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
  dueUnpaid(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly DueAttempt[]>;
  dueUncertain(
    scope: TenantContext,
    heldBefore: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly DueAttempt[]>;
  loseTrack(
    scope: TenantContext,
    paymentId: PaymentId,
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
  close(
    scope: TenantContext,
    paymentId: PaymentId,
    orderId: string,
    state: 'CANCELLED' | 'FAILED' | 'EXPIRED',
    now: Date,
    tx: TransactionScope,
    decision?: OperatorDecision | null,
  ): Promise<void>;
  settle(
    scope: TenantContext,
    paymentId: PaymentId,
    orderId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void>;
}

interface DigitalStarsDeps extends AuthorizedMutationDeps {
  repository: DigitalStarsRepository;
  invoices: Pick<
    GatewayInvoiceRepository,
    'open' | 'findByPayment' | 'lockByProviderOrderId' | 'recordOutcome'
  >;
  stock: Pick<DigitalOrderStock, 'renew' | 'release'>;
  fulfillment: Pick<DigitalFulfillmentService, 'settle'>;
  costs?: OrderCostCapture;
  /** W11: which campaign link this sale counts for. */
  attribution?: Pick<GrowthRecorder, 'orderSettled'>;
  outbox: Pick<OutboxWriter, 'write'>;
  notifier: Pick<CustomerNotifier, 'notifyThrough'>;
  ids: IdGenerator;
  scopeActivity: ScopeActivityReader;
  enabled(scope: TenantContext, customerId: string, tx: TransactionScope): Promise<boolean>;
  eligible(
    scope: TenantContext,
    channel: SalesChannel,
    facts: {
      amount: Money;
      accountAgeDays: number;
      confirmedPayments: number;
      customerId: UserId;
    },
    tx: TransactionScope,
    issuedAttempt: boolean,
  ): Promise<boolean>;
}

type StarsIdentity = StarsCheckFacts['update'];
type DigitalDecision = { readonly refusal: string | null } | null;
type DigitalIdentity =
  | (NonNullable<DigitalDecision> & {
      readonly paymentState: string;
      readonly orderId: string | null;
      readonly customerId: string;
    })
  | null;

function matchesInvoice(rows: DigitalStarsRows, invoice: GatewayInvoiceRecord) {
  const { payment, order, line } = rows;
  return (
    order !== undefined &&
    line !== undefined &&
    order.purpose === 'DIGITAL_PRODUCT' &&
    payment.orderId === order.id &&
    payment.method === 'GATEWAY' &&
    payment.provider === 'TELEGRAM_STARS' &&
    invoice.provider === 'TELEGRAM_STARS' &&
    invoice.providerUnit === TELEGRAM_STARS_CURRENCY &&
    invoice.paymentId === payment.id &&
    invoice.botInstanceId === line.botInstanceId &&
    invoice.sentAmount === line.starsAmount &&
    payment.amount === order.amount &&
    payment.currency === order.currency
  );
}

/** Domain dispatch from the existing Stars webhook and recorded-invoice recovery lane. */
export class DigitalStarsLifecycle {
  constructor(private readonly deps: DigitalStarsDeps) {}

  domainFor(scope: TenantContext, paymentId: PaymentId, tx?: TransactionScope) {
    return tx === undefined
      ? this.deps.uow.run(scope, (transaction) =>
          this.deps.repository.domain(scope, paymentId, transaction),
        )
      : this.deps.repository.domain(scope, paymentId, tx);
  }

  async open(scope: TenantContext, order: DigitalCheckoutOrder, tx: TransactionScope) {
    if (!(await this.deps.enabled(scope, order.customerId, tx))) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Digital checkout is unavailable.',
      );
    }
    // PR7 uses the variant's explicit fixed Stars amount. A conversion quote
    // needs its complete invoice snapshot; it must never be treated as fixed.
    if (order.fxSnapshot !== null || order.starsAmount === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Digital Stars price has no supported invoice snapshot.',
      );
    }
    const paymentId = this.deps.ids.uuid() as PaymentId;
    await this.deps.repository.open(scope, paymentId, order, tx);
    await this.deps.invoices.open(
      scope,
      {
        paymentId,
        provider: 'TELEGRAM_STARS',
        providerOrderId: this.deps.ids.uuid().replaceAll('-', ''),
        providerUnit: TELEGRAM_STARS_CURRENCY,
        sentAmount: order.starsAmount,
        conversionRateMinor: null,
        conversionPolicy: 'FIXED_STARS',
        fx: null,
        digitalPolicyVersion: DIGITAL_PAYMENT_POLICY_VERSION,
        botInstanceId: order.botInstanceId,
        now: order.createdAt,
      },
      tx,
    );
    return paymentId;
  }

  private facts(
    rows: DigitalStarsRows,
    invoice: GatewayInvoiceRecord,
    botInstanceId: string,
    update: StarsIdentity,
    now: Date,
  ): StarsCheckFacts {
    return {
      invoice,
      payment: rows.payment,
      customer: rows.buyer ?? null,
      orderState: rows.order?.state ?? null,
      botInstanceId,
      update,
      now,
    };
  }

  async maySend(
    scope: TenantContext,
    invoice: GatewayInvoiceRecord,
    tx?: TransactionScope,
  ): Promise<boolean> {
    if (tx === undefined)
      return this.deps.uow.run(scope, (transaction) => this.maySend(scope, invoice, transaction));
    const current = await this.deps.invoices.lockByProviderOrderId(
      scope,
      invoice.provider,
      invoice.providerOrderId,
      tx,
    );
    if (current === null) return false;
    const rows = await this.deps.repository.read(scope, current.paymentId, tx);
    if (
      rows === null ||
      !matchesInvoice(rows, current) ||
      rows.line === undefined ||
      rows.order === undefined ||
      rows.buyer === undefined ||
      rows.buyer.status === 'BLOCKED' ||
      current.digitalPolicyVersion !== DIGITAL_PAYMENT_POLICY_VERSION ||
      rows.payment.state !== 'PENDING' ||
      rows.order.state !== 'AWAITING_PAYMENT'
    )
      return false;
    const now = this.deps.clock.now();
    if (
      rows.payment.expiresAt === null ||
      rows.payment.expiresAt <= now ||
      !(await this.deps.enabled(scope, rows.payment.customerId, tx))
    )
      return false;
    return this.eligible(
      scope,
      rows.order,
      rows.line,
      rows.buyer,
      rows.payment.customerId,
      now,
      tx,
      false,
    );
  }

  private async eligible(
    scope: TenantContext,
    order: NonNullable<DigitalStarsRows['order']>,
    line: NonNullable<DigitalStarsRows['line']>,
    buyer: NonNullable<DigitalStarsRows['buyer']>,
    customerId: string,
    now: Date,
    tx: TransactionScope,
    issuedAttempt: boolean,
  ): Promise<boolean> {
    const currency = salesCurrencyCodeSchema.safeParse(order.currency);
    if (!currency.success) return false;
    return this.deps.eligible(
      scope,
      line.salesChannel,
      {
        amount: money(order.amount, currency.data),
        customerId: customerId as UserId,
        accountAgeDays: Math.max(
          0,
          Math.floor((now.getTime() - buyer.firstSeenAt.getTime()) / 86_400_000),
        ),
        confirmedPayments: await this.deps.repository.previousPayments(scope, customerId, tx),
      },
      tx,
      issuedAttempt,
    );
  }

  async chargeIdentity(
    scope: TenantContext,
    invoice: GatewayInvoiceRecord,
    botInstanceId: string,
    update: StarsIdentity,
    tx: TransactionScope,
  ): Promise<DigitalIdentity> {
    const rows = await this.deps.repository.read(scope, invoice.paymentId, tx);
    if (rows === null) return null;
    return {
      paymentState: rows.payment.state,
      orderId: rows.payment.orderId,
      customerId: rows.payment.customerId,
      refusal: matchesInvoice(rows, invoice)
        ? starsIdentityMismatch(
            this.facts(rows, invoice, botInstanceId, update, this.deps.clock.now()),
          )
        : 'DIGITAL_INVOICE_MISMATCH',
    };
  }

  async preCheckout(
    scope: TenantContext,
    invoice: GatewayInvoiceRecord,
    botInstanceId: string,
    update: StarsIdentity,
    tx: TransactionScope,
  ): Promise<DigitalDecision> {
    const rows = await this.deps.repository.read(scope, invoice.paymentId, tx);
    if (rows === null) return null;
    const { order, line, buyer, payment } = rows;
    if (
      !matchesInvoice(rows, invoice) ||
      order === undefined ||
      line === undefined ||
      buyer === undefined
    ) {
      return { refusal: 'DIGITAL_INVOICE_MISMATCH' };
    }
    const now = this.deps.clock.now();
    const refusal = starsPreCheckoutRefusal(this.facts(rows, invoice, botInstanceId, update, now));
    if (refusal !== null) return { refusal };
    // An authenticated, matching query from Telegram witnesses issuance even if
    // the already-stamped send's answer was lost or has yet to be recorded.
    if (
      invoice.creationSentAt === null ||
      invoice.creationState === 'CREATE_FAILED' ||
      invoice.providerChargeId !== null ||
      invoice.outcome !== null
    ) {
      return { refusal: 'DIGITAL_CHECKOUT_CLOSED' };
    }
    const until = new Date(now.getTime() + TELEGRAM_STARS_CHECKOUT_HOLD_MS);
    if (order.expiresAt === null || order.expiresAt < until || payment.checkoutHeldUntil !== null) {
      return { refusal: 'DIGITAL_CHECKOUT_CLOSED' };
    }
    if (
      invoice.digitalPolicyVersion !== DIGITAL_PAYMENT_POLICY_VERSION ||
      !(await this.eligible(scope, order, line, buyer, payment.customerId, now, tx, true))
    ) {
      return { refusal: 'DIGITAL_ROUTE_DISABLED' };
    }
    // Hand-made delivery holds no stock, so there is none to keep.
    const plan = digitalCheckoutPlan(line.plan);
    if (
      (plan === null || planUsesStock(plan)) &&
      !(await this.deps.stock.renew(
        scope,
        {
          orderId: order.id,
          lineId: line.id,
          variantId: line.variantId,
          quantity: line.quantity,
          now,
          until,
          sellableThrough: new Date(until.getTime() + TELEGRAM_STARS_CHECKOUT_HOLD_MS),
        },
        tx,
      ))
    )
      return { refusal: 'DIGITAL_OUT_OF_STOCK' };
    await this.deps.repository.hold(scope, invoice.paymentId, until, now, tx);
    return { refusal: null };
  }

  async failUnsent(scope: TenantContext, invoice: GatewayInvoiceRecord, actor: ActorContext) {
    await this.deps.uow.run(scope, async (tx) => {
      const current = await this.deps.invoices.lockByProviderOrderId(
        scope,
        invoice.provider,
        invoice.providerOrderId,
        tx,
      );
      if (current?.creationState !== 'CREATE_FAILED') return;
      await this.endUnpaid(scope, current, actor, 'FAILED', tx);
    });
  }

  async cancel(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      paymentId: PaymentId;
      orderId: string;
      customerId: string;
      botInstanceId: string;
    },
    tx: TransactionScope,
  ) {
    const invoice = await this.deps.invoices.findByPayment(scope, input.paymentId, tx);
    const current =
      invoice === null
        ? null
        : await this.deps.invoices.lockByProviderOrderId(
            scope,
            invoice.provider,
            invoice.providerOrderId,
            tx,
          );
    if (
      current === null ||
      !(await this.endUnpaid(scope, current, actor, 'CANCELLED', tx, input))
    ) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This digital checkout cannot be cancelled.',
      );
    }
  }

  /**
   * The digital half of the payment expiry pass (F-03). The VPN half never sees these rows.
   *
   * Each attempt is its own transaction under its invoice's lock, which is the lock pre-checkout,
   * the charge and the settlement take: whichever commits first decides, and the other re-reads
   * it. So an approval that beats this pass is never expired, and one that loses to it is refused
   * by Telegram's own pre-checkout answer before any money moves.
   *
   * The stopped-tenant check is inside each transaction for the reason `CLAUDE.md` gives.
   */
  async sweep(scope: TenantContext, limit: number): Promise<DigitalCheckoutSweepReport> {
    const now = this.deps.clock.now();
    const heldBefore = new Date(now.getTime() - DIGITAL_CHECKOUT_REVIEW_AFTER_MS);
    const [unpaid, uncertain] = await this.deps.uow.run(scope, async (tx) =>
      (await this.deps.scopeActivity.scopeIsActive(scope, tx))
        ? [
            await this.deps.repository.dueUnpaid(scope, now, limit, tx),
            await this.deps.repository.dueUncertain(scope, heldBefore, limit, tx),
          ]
        : [[], []],
    );
    const actor = systemJobActor('payment-expiry', this.deps.ids.uuid() as CorrelationId);
    const each = async (
      due: readonly DueAttempt[],
      act: (invoice: GatewayInvoiceRecord, tx: TransactionScope) => Promise<boolean>,
    ) => {
      let moved = 0;
      for (const attempt of due) {
        const done = await runAuthorizedMutation(
          this.deps,
          scope,
          actor,
          'maintenance.run',
          { action: 'digital_checkout.sweep', entityType: 'Payment', entityId: null },
          async (tx) => {
            if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return false;
            const invoice = await this.deps.invoices.lockByProviderOrderId(
              scope,
              attempt.provider,
              attempt.providerOrderId,
              tx,
            );
            return invoice !== null && (await act(invoice, tx));
          },
        );
        if (done) moved += 1;
      }
      return moved;
    };
    return {
      expired: await each(unpaid, (invoice, tx) =>
        this.endUnpaid(scope, invoice, actor, 'EXPIRED', tx),
      ),
      review: await each(uncertain, (invoice, tx) =>
        this.requestReview(scope, invoice, actor, heldBefore, tx),
      ),
    };
  }

  /**
   * NEXA told Telegram it may charge and heard nothing back. That is not evidence of no charge, so
   * nothing is closed, nothing is refunded and no stock moves: the payment becomes `UNKNOWN`
   * («در حال بررسی» to its customer) and an operator is told once.
   */
  private async requestReview(
    scope: TenantContext,
    invoice: GatewayInvoiceRecord,
    actor: ActorContext,
    heldBefore: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const rows = await this.deps.repository.read(scope, invoice.paymentId, tx);
    if (
      rows === null ||
      rows.order === undefined ||
      rows.payment.state !== 'PENDING' ||
      rows.payment.checkoutHeldUntil === null ||
      rows.payment.checkoutHeldUntil > heldBefore ||
      invoice.providerChargeId !== null ||
      invoice.providerPaid === true ||
      invoice.outcome !== null
    )
      return false;
    await this.deps.repository.loseTrack(scope, invoice.paymentId, this.deps.clock.now(), tx);
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'payment.lose_track',
        entityType: 'Payment',
        entityId: invoice.paymentId,
        before: { state: 'PENDING' },
        after: {
          state: 'UNKNOWN',
          orderId: rows.order.id,
          checkoutHeldUntil: rows.payment.checkoutHeldUntil.toISOString(),
        },
        result: 'SUCCESS',
      },
      tx,
    );
    await this.deps.opsLog.record(
      scope,
      {
        code: 'payments.gateway_review_unresolved',
        severity: 'WARN',
        message:
          'Telegram was allowed to charge a digital order in Stars and no charge was reported. ' +
          'Look for it in the bot’s Star transactions before closing the order.',
        dedupeKey: `payments.gateway_review_unresolved:${invoice.paymentId}`,
        context: {
          provider: invoice.provider,
          paymentId: invoice.paymentId,
          orderId: rows.order.id,
          reason: 'DIGITAL_CHECKOUT_UNCONFIRMED',
        },
      },
      tx,
    );
    return true;
  }

  private async reviewSettled(scope: TenantContext, invoice: GatewayInvoiceRecord, tx: unknown) {
    await this.deps.opsLog.record(
      scope,
      {
        code: 'payments.gateway_review_reconciled',
        severity: 'INFO',
        message: 'A digital order that was under review has an outcome.',
        context: { provider: invoice.provider, paymentId: invoice.paymentId },
        recoversCode: 'payments.gateway_review_unresolved',
        recoversDedupeKey: `payments.gateway_review_unresolved:${invoice.paymentId}`,
      },
      tx,
    );
  }

  /**
   * An operator who looked and found no charge closes the attempt. The caller authorizes,
   * validates and makes it idempotent; this only decides whether the attempt may still be closed.
   */
  async closeUncertain(
    scope: TenantContext,
    actor: ActorContext,
    paymentId: PaymentId,
    decision: OperatorDecision,
    tx: TransactionScope,
  ): Promise<boolean> {
    const found = await this.deps.invoices.findByPayment(scope, paymentId, tx);
    const invoice =
      found === null || found.provider !== 'TELEGRAM_STARS'
        ? null
        : await this.deps.invoices.lockByProviderOrderId(
            scope,
            found.provider,
            found.providerOrderId,
            tx,
          );
    if (
      invoice === null ||
      !(await this.endUnpaid(scope, invoice, actor, 'FAILED', tx, undefined, decision))
    )
      return false;
    await this.reviewSettled(scope, invoice, tx);
    return true;
  }

  private async endUnpaid(
    scope: TenantContext,
    invoice: GatewayInvoiceRecord,
    actor: ActorContext,
    state: 'FAILED' | 'CANCELLED' | 'EXPIRED',
    tx: TransactionScope,
    owner?: { orderId: string; customerId: string; botInstanceId: string },
    decision: OperatorDecision | null = null,
  ): Promise<boolean> {
    const rows = await this.deps.repository.read(scope, invoice.paymentId, tx);
    if (
      rows === null ||
      !matchesInvoice(rows, invoice) ||
      rows.line === undefined ||
      rows.order === undefined
    )
      return false;
    const { line, order, payment } = rows;
    if (
      owner !== undefined &&
      (owner.orderId !== order.id ||
        owner.customerId !== payment.customerId ||
        owner.botInstanceId !== line.botInstanceId)
    )
      return false;
    const now = this.deps.clock.now();
    // Expiring a stock hold establishes availability, not the outcome of an
    // approved Telegram charge. Keep a previously approved payment recoverable
    // until authoritative evidence arrives, even after its stock can be reused.
    if (
      invoice.providerChargeId !== null ||
      invoice.providerPaid === true ||
      invoice.outcome !== null ||
      order.state !== 'AWAITING_PAYMENT' ||
      // Approved once: only an operator's decision on an attempt under review may close it.
      (decision === null
        ? payment.state !== 'PENDING' || payment.checkoutHeldUntil !== null
        : payment.state !== 'UNKNOWN') ||
      (state === 'EXPIRED' && (payment.expiresAt === null || payment.expiresAt > now))
    )
      return false;
    await this.deps.repository.close(scope, invoice.paymentId, order.id, state, now, tx, decision);
    await this.deps.stock.release(
      scope,
      {
        orderId: order.id,
        lineId: line.id,
        variantId: line.variantId,
        quantity: line.quantity,
      },
      tx,
    );
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: state === 'EXPIRED' ? 'digital_order.expire' : 'digital_order.cancel',
        entityType: 'Order',
        entityId: order.id,
        before: { orderState: 'AWAITING_PAYMENT', paymentState: payment.state },
        after: {
          orderState: state === 'EXPIRED' ? 'EXPIRED' : 'CANCELLED',
          paymentState: state,
          paymentId: payment.id,
          ...(decision === null ? {} : { note: decision.note }),
        },
        result: 'SUCCESS',
      },
      tx,
    );
    await this.deps.outbox.write(tx, actor, {
      eventType: state === 'EXPIRED' ? 'DigitalOrderExpired' : 'DigitalOrderCancelled',
      aggregateType: 'Order',
      aggregateId: order.id,
      payload: { orderId: order.id },
    });
    return true;
  }

  /**
   * Re-lock authoritative provider evidence first, then payment and order.
   * Arrival after the payment deadline is still a recorded external charge.
   * It settles an obligation, and stock decides whether it can be delivered.
   */
  async settleRecorded(
    scope: TenantContext,
    invoice: GatewayInvoiceRecord,
  ): Promise<'SETTLED' | 'LATE' | 'ERROR' | null> {
    return this.deps.uow.run(scope, async (tx) => {
      /*
       * A scope stopped since the charge was recorded, or while this waited: nothing is delivered,
       * as `confirmGatewayPayment` refuses for the VPN shop. Read here, under the tenant's row
       * lock, and before any other lock. The recorded charge stays due, so it is settled when the
       * scope is active again, and by the time Telegram charged, not the time it resumed.
       */
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return 'ERROR';
      const current = await this.deps.invoices.lockByProviderOrderId(
        scope,
        invoice.provider,
        invoice.providerOrderId,
        tx,
      );
      if (current === null) return null;
      const rows = await this.deps.repository.read(scope, current.paymentId, tx);
      if (rows === null) return null;
      if (
        !matchesInvoice(rows, current) ||
        rows.order === undefined ||
        current.providerChargeId === null ||
        current.providerPaid !== true
      )
        return 'ERROR';
      const { order, payment, line, buyer } = rows;
      if (current.outcome === 'SETTLED' && payment.state === 'CONFIRMED' && order.state === 'PAID')
        return 'SETTLED';
      if (current.outcome === 'LATE_COMPLETION') return 'LATE';
      if (current.outcome !== null) return 'ERROR';
      if (
        (payment.state !== 'PENDING' && payment.state !== 'UNKNOWN') ||
        order.state !== 'AWAITING_PAYMENT'
      ) {
        // A charge for an order that is already closed. Its states cannot be reopened, so the
        // money is an operator's to return. Record the outcome and stop automatic settlement.
        if (
          !(await this.deps.invoices.recordOutcome(
            scope,
            current.paymentId,
            'LATE_COMPLETION',
            this.deps.clock.now(),
            tx,
          ))
        ) {
          throw new Error('Locked digital invoice outcome was already written.');
        }
        await this.deps.opsLog.record(
          scope,
          {
            code: 'payments.gateway_charge_unmatched',
            severity: 'ERROR',
            message:
              'Telegram charged a customer in Stars for a digital order that was already closed. ' +
              'Nothing was delivered; refund it by its charge id.',
            dedupeKey: `payments.gateway_charge_unmatched:${current.providerChargeId}`,
            context: {
              provider: current.provider,
              reason: 'DIGITAL_ORDER_CLOSED',
              paymentId: current.paymentId,
              orderId: order.id,
              providerChargeId: current.providerChargeId,
              botInstanceId: current.botInstanceId,
            },
          },
          tx,
        );
        return 'LATE';
      }
      const now = this.deps.clock.now();
      // The eligibility counters describe completed purchases *before* this one.
      // Keep that check on the locked transaction, before moving the payment.
      const requireRefund =
        current.providerChargeAt == null ||
        payment.expiresAt === null ||
        current.providerChargeAt >= payment.expiresAt ||
        current.digitalPolicyVersion !== DIGITAL_PAYMENT_POLICY_VERSION ||
        line === undefined ||
        buyer === undefined ||
        !(await this.eligible(scope, order, line, buyer, payment.customerId, now, tx, true));
      await this.deps.repository.settle(scope, current.paymentId, order.id, now, tx);
      const fulfillment = await this.deps.fulfillment.settle(
        scope,
        {
          paymentId: current.paymentId,
          orderId: order.id,
          customerId: payment.customerId,
          now,
          sellableThrough: new Date(now.getTime() + TELEGRAM_STARS_CHECKOUT_HOLD_MS),
          requireRefund,
        },
        tx,
      );
      // An order that goes straight to a refund was given nothing, so it cost nothing to supply.
      if (fulfillment !== 'REFUND_REQUESTED') {
        await this.deps.costs?.orderSettled(scope, order.id, now, tx);
        await this.deps.attribution?.orderSettled(scope, order.id, now, tx);
      }
      if (fulfillment !== 'REFUND_REQUESTED' && line !== undefined) {
        await this.deps.notifier.notifyThrough(
          scope,
          payment.customerId as UserId,
          line.botInstanceId as BotInstanceId,
          fulfillment === 'DELIVERED' ? 'DIGITAL_ORDER_DELIVERED' : 'DIGITAL_ORDER_PREPARING',
          order.id,
          now,
          tx,
        );
      }
      if (!(await this.deps.invoices.recordOutcome(scope, current.paymentId, 'SETTLED', now, tx))) {
        throw new Error('Locked digital invoice outcome was already written.');
      }
      if (payment.state === 'UNKNOWN') await this.reviewSettled(scope, current, tx);
      const actor = systemJobActor('gateway-payments', this.deps.ids.uuid() as CorrelationId);
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: 'digital_order.settle',
          entityType: 'Order',
          entityId: order.id,
          before: { orderState: 'AWAITING_PAYMENT', paymentState: payment.state },
          after: {
            orderState: 'PAID',
            paymentState: 'CONFIRMED',
            paymentId: current.paymentId,
            fulfillment,
          },
          result: 'SUCCESS',
        },
        tx,
      );
      await this.deps.outbox.write(tx, actor, {
        eventType: 'DigitalOrderSettled',
        aggregateType: 'Order',
        aggregateId: order.id,
        payload: { orderId: order.id, paymentId: current.paymentId, fulfillment },
      });
      return 'SETTLED';
    });
  }
}
