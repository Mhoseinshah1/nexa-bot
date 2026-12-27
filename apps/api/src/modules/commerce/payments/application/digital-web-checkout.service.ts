import {
  COMMERCE_ERROR_CODES,
  DIGITAL_ADAPTER_CAPABILITIES,
  errors,
  systemJobActor,
  type ActorContext,
  type CorrelationId,
  type DigitalPaymentMethod,
  type IdGenerator,
  type Money,
  type OrderId,
  type PaymentId,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import {
  digitalCheckoutPlan,
  planUsesStock,
} from '../../digital-fulfillment/domain/checkout-plan.js';
import type { DigitalOrderStock } from '../../digital-order-stock/ports.js';
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';
import type { DigitalGatewayAccounts } from './digital-gateway-accounts.js';
import type { GatewayExpiryCancels } from './gateway-provider-request.lane.js';
import {
  CUSTOMER_WALLET_SETTLEMENT,
  PAYMENT_PLACE_PERMISSION,
  type PaymentService,
} from './payment.service.js';
import type { PaymentRepository } from './ports.js';

/** Stock is held this much longer, again and again, while a provider or a reviewer decides. */
const REVIEW_HOLD_MS = 60 * 60_000;
/** A hold this close to its end is renewed or let go. */
const HOLD_RENEW_MS = 10 * 60_000;
/** Leave at least one regular expiry pass for other orders after a failed renewal. */
const HOLD_RETRY_MS = 2 * 60_000;
const SELLABLE_MARGIN_MS = 30_000;

export interface DigitalWebOrder {
  readonly id: string;
  readonly state: string;
  readonly customerId: string;
  readonly botInstanceId: string;
  readonly channel: string;
  readonly total: Money;
  readonly expiresAt: Date | null;
  readonly stockRenewalRetryAt: Date | null;
  readonly lineId: string;
  readonly variantId: string;
  readonly quantity: number;
  readonly plan: unknown;
}

export interface DigitalWebOrders {
  read(
    scope: TenantContext,
    orderId: string,
    tx?: TransactionScope,
  ): Promise<DigitalWebOrder | null>;
  /** The same, holding the order's row. */
  lock(
    scope: TenantContext,
    orderId: string,
    tx: TransactionScope,
  ): Promise<DigitalWebOrder | null>;
  /** Expired unpaid web orders, or live payments with stock holds nearing expiry. */
  due(
    scope: TenantContext,
    now: Date,
    renewBy: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<string[]>;
  /**
   * Whether money for this order may be on its way: a payment still open, under a provider's or an
   * operator's review, or with a receipt filed. `claimed`: one that no deadline may end.
   */
  moneyInFlight(
    scope: TenantContext,
    orderId: string,
    tx: TransactionScope,
  ): Promise<'NONE' | 'OPEN' | 'CLAIMED'>;
  deferStockRenewal(
    scope: TenantContext,
    lineId: string,
    at: Date,
    tx: TransactionScope,
  ): Promise<void>;
  close(
    scope: TenantContext,
    orderId: string,
    state: 'CANCELLED' | 'EXPIRED',
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean>;
}

interface Deps extends AuthorizedMutationDeps {
  readonly orders: DigitalWebOrders;
  readonly accounts: Pick<DigitalGatewayAccounts, 'offered'>;
  readonly payments: Pick<
    PaymentService,
    'requestGatewayPayment' | 'requestManualTransfer' | 'settleFromWallet'
  >;
  readonly records: Pick<PaymentRepository, 'expireDue' | 'cancelPendingForOrder'>;
  readonly gatewayCancels: Pick<GatewayExpiryCancels, 'requestOnExpiry'>;
  readonly stock: Pick<DigitalOrderStock, 'renew' | 'release'>;
  readonly outbox: Pick<OutboxWriter, 'write'>;
  readonly notifier: Pick<CustomerNotifier, 'notify'>;
  readonly scopeActivity: ScopeActivityReader;
  readonly ids: IdGenerator;
}

export interface DigitalWebMethod {
  readonly method: DigitalPaymentMethod;
  readonly displayName: string | null;
  readonly instructions: string | null;
  /** What this method adds to the order's price. */
  readonly feeBasisPoints: number;
  readonly checkout: 'INVOICE' | 'TRANSFER' | 'WALLET' | 'STARS';
}

const unavailable = () =>
  errors.conflict(
    COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
    'This payment method is not offered for this order.',
    { reason: 'DIGITAL_METHOD_NOT_OFFERED' },
  );

/**
 * Paying a digital order on the shop's own web address, by the shop's own accounts. The payment
 * rules are the payment service's; this decides which method, ends unpaid orders and their holds.
 *
 * An order placed inside Telegram is refused here whatever the caller asks: Telegram requires Stars
 * for digital goods sold in a bot or a Mini App, and that order was priced and opened for them.
 */
export class DigitalWebCheckoutService {
  constructor(private readonly deps: Deps) {}

  async methodsFor(
    scope: TenantContext,
    customerId: UserId,
    orderId: string,
  ): Promise<readonly DigitalWebMethod[]> {
    const order = await this.own(scope, customerId, orderId);
    if (order.state !== 'AWAITING_PAYMENT') return [];
    return this.methods(scope, customerId, order.total);
  }

  async methods(
    scope: TenantContext,
    customerId: UserId,
    amount: Money,
  ): Promise<readonly DigitalWebMethod[]> {
    const offered = await this.deps.accounts.offered(scope, customerId, amount, 'EXTERNAL_WEB');
    return offered.map(({ method, route }) => ({
      method,
      displayName: route.config.displayName ?? null,
      instructions: route.config.instructions ?? null,
      feeBasisPoints: route.settings.customerFeeBps,
      checkout: DIGITAL_ADAPTER_CAPABILITIES[method].checkout,
    }));
  }

  async pay(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    input: {
      readonly orderId: string;
      readonly method: DigitalPaymentMethod;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly paymentId: PaymentId }> {
    const order = await this.own(scope, customerId, input.orderId);
    const offered = await this.deps.accounts.offered(
      scope,
      customerId,
      order.total,
      'EXTERNAL_WEB',
    );
    if (!offered.some(({ method }) => method === input.method)) throw unavailable();
    const orderId = order.id as OrderId;
    const idempotencyKey = `${input.idempotencyKey}:digital:${input.method}`;
    switch (input.method) {
      case 'TELEGRAM_STARS':
        throw unavailable();
      case 'WALLET': {
        const { payment } = await this.deps.payments.settleFromWallet(
          scope,
          actor,
          customerId,
          { orderId, idempotencyKey },
          {
            ...CUSTOMER_WALLET_SETTLEMENT,
            // Asked again under the lock: switching the method off stops a payment on its way.
            afterCustomerLock: async (tx) => {
              const now = await this.deps.accounts.offered(
                scope,
                customerId,
                order.total,
                'EXTERNAL_WEB',
                tx as TransactionScope,
              );
              if (!now.some(({ method }) => method === 'WALLET')) throw unavailable();
            },
          },
        );
        return { paymentId: payment.id };
      }
      case 'MANUAL_TRANSFER': {
        const { payment } = await this.deps.payments.requestManualTransfer(
          scope,
          actor,
          customerId,
          { orderId, idempotencyKey },
        );
        return { paymentId: payment.id };
      }
      default: {
        const { payment } = await this.deps.payments.requestGatewayPayment(
          scope,
          actor,
          customerId,
          {
            orderId,
            provider: input.method,
            idempotencyKey,
          },
          async (now, until, tx) => {
            if (!(await this.renewStock(scope, order, now, until, tx))) {
              throw errors.conflict(
                COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
                'There is no stock available through the payment deadline.',
              );
            }
          },
        );
        return { paymentId: payment.id };
      }
    }
  }

  /** The customer gives the order up. Refused while money for it may be on its way. */
  async cancel(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    orderId: string,
  ): Promise<{ readonly cancelled: true }> {
    await this.own(scope, customerId, orderId);
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      { action: 'digital_order.cancel', entityType: 'Order', entityId: orderId },
      async (tx) => {
        const now = this.deps.clock.now();
        await this.deps.records.cancelPendingForOrder(scope, orderId as OrderId, now, tx);
        const order = await this.deps.orders.lock(scope, orderId, tx);
        if (order === null) throw notFound();
        if (order.state === 'CANCELLED') return { cancelled: true } as const;
        if (
          order.state !== 'AWAITING_PAYMENT' ||
          (await this.deps.orders.moneyInFlight(scope, orderId, tx)) !== 'NONE'
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
            'A payment for this order is still being decided.',
          );
        }
        await this.end(scope, actor, order, 'CANCELLED', now, tx);
        return { cancelled: true } as const;
      },
    );
  }

  /** The worker's pass: unpaid attempts, then the orders and the stock they held. */
  async sweep(scope: TenantContext, limit: number): Promise<{ expired: number; review: number }> {
    const actor = systemJobActor('payment-expiry', this.deps.ids.uuid() as CorrelationId);
    const now = this.deps.clock.now();
    const due = await this.deps.uow.run(scope, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) return [];
      for (const payment of await this.deps.records.expireDue(scope, now, limit, tx)) {
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'payment.expire',
            entityType: 'Payment',
            entityId: payment.id,
            before: { state: 'PENDING', expiresAt: payment.expiresAt?.toISOString() ?? null },
            after: { state: payment.state, orderId: payment.orderId, businessDomain: 'DIGITAL' },
            result: 'SUCCESS',
          },
          tx,
        );
        if (payment.method === 'GATEWAY') {
          await this.deps.gatewayCancels.requestOnExpiry(scope, actor, payment, now, tx);
        }
      }
      return this.deps.orders.due(scope, now, new Date(now.getTime() + HOLD_RENEW_MS), limit, tx);
    });
    let expired = 0;
    for (const id of due) {
      const ended = await runAuthorizedMutation(
        this.deps,
        scope,
        actor,
        'maintenance.run',
        { action: 'digital_checkout.sweep', entityType: 'Order', entityId: id },
        async (tx) => {
          const order = await this.deps.orders.lock(scope, id, tx);
          if (order?.state !== 'AWAITING_PAYMENT' || order.expiresAt === null) return false;
          const flight = await this.deps.orders.moneyInFlight(scope, id, tx);
          if (flight !== 'NONE') {
            // Money may still arrive or already be under review.
            if (order.stockRenewalRetryAt !== null && order.stockRenewalRetryAt > now) return false;
            const until = new Date(now.getTime() + REVIEW_HOLD_MS);
            if (!(await this.renewStock(scope, order, now, until, tx))) {
              await this.deps.orders.deferStockRenewal(
                scope,
                order.lineId,
                new Date(now.getTime() + HOLD_RETRY_MS),
                tx,
              );
            }
            return false;
          }
          if (order.expiresAt > now) return false;
          await this.end(scope, actor, order, 'EXPIRED', now, tx);
          return true;
        },
      );
      if (ended) expired += 1;
    }
    return { expired, review: 0 };
  }

  private renewStock(
    scope: TenantContext,
    order: DigitalWebOrder,
    now: Date,
    until: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const plan = digitalCheckoutPlan(order.plan);
    if (plan !== null && !planUsesStock(plan)) return Promise.resolve(true);
    return this.deps.stock.renew(
      scope,
      {
        ...stockOf(order),
        now,
        until,
        sellableThrough: new Date(until.getTime() + SELLABLE_MARGIN_MS),
      },
      tx,
    );
  }

  private async end(
    scope: TenantContext,
    actor: ActorContext,
    order: DigitalWebOrder,
    state: 'CANCELLED' | 'EXPIRED',
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    if (!(await this.deps.orders.close(scope, order.id, state, now, tx))) {
      throw new Error('A locked digital order could not close.');
    }
    await this.deps.stock.release(scope, stockOf(order), tx);
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: state === 'EXPIRED' ? 'digital_order.expire' : 'digital_order.cancel',
        entityType: 'Order',
        entityId: order.id,
        before: { orderState: 'AWAITING_PAYMENT' },
        after: { orderState: state },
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
    if (state === 'EXPIRED') {
      await this.deps.notifier.notify(
        scope,
        order.customerId as UserId,
        'ORDER_EXPIRED',
        order.id,
        now,
        tx,
      );
    }
  }

  private async own(
    scope: TenantContext,
    customerId: string,
    orderId: string,
  ): Promise<DigitalWebOrder> {
    const order = await this.deps.orders.read(scope, orderId);
    // One answer for another customer's order, one placed inside Telegram, and none at all.
    if (order === null || order.customerId !== customerId || order.channel !== 'EXTERNAL_WEB') {
      throw notFound();
    }
    return order;
  }
}

const notFound = () => errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');

function stockOf(order: DigitalWebOrder) {
  return {
    orderId: order.id,
    lineId: order.lineId,
    variantId: order.variantId,
    quantity: order.quantity,
  };
}
