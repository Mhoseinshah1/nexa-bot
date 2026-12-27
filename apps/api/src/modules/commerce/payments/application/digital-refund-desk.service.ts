import {
  COMMERCE_ERROR_CODES,
  digitalRefundAskSchema,
  digitalRefundDecisionSchema,
  digitalRefundRecordSchema,
  digitalStarsWalletCompensationSchema,
  digitalRefundRequestListQuerySchema,
  errors,
  money,
  salesCurrencyCodeSchema,
  type ActorContext,
  type AdminId,
  type BotInstanceId,
  type CurrencyCode,
  type CustomerNotificationKind,
  type DigitalFulfillmentState,
  type DigitalOrderRefund,
  type DigitalPaymentMethod,
  type DigitalRefundRequest,
  type DigitalRefundRequestList,
  type IdGenerator,
  type IdempotencyStore,
  type Money,
  type OrderId,
  type PaymentId,
  type RefundChannel,
  type RefundId,
  type SalesCurrencyCode,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';
import type { WalletRepository } from '../../wallet/application/ports.js';
import { PAYMENT_PLACE_PERMISSION } from './payment.service.js';
import type { RefundRecord, RefundRepository } from './refund-ports.js';

const PERMISSION = 'digital.refunds.manage';

/** A paid digital order as its refund sees it, with the order's row held when `lock` read it. */
export interface DigitalRefundTarget {
  readonly orderId: string;
  readonly orderState: string;
  readonly customerId: string;
  readonly botInstanceId: string;
  readonly fulfillment: DigitalFulfillmentState | null;
  readonly payment: {
    readonly id: string;
    readonly method: DigitalPaymentMethod;
    readonly amount: Money;
  } | null;
  readonly refund: DigitalOrderRefund['refund'];
  /** An operator's part that is started or delivered: the goods may already be out. */
  readonly manualState: string | null;
}

export interface DigitalRefundDeskRepository {
  target(
    scope: TenantContext,
    orderId: string,
    lock: boolean,
    tx: TransactionScope,
  ): Promise<DigitalRefundTarget | null>;
  request(
    scope: TenantContext,
    input: { id: string; orderId: string; customerId: string; reason: string; at: Date },
    tx: TransactionScope,
  ): Promise<boolean>;
  requests(
    scope: TenantContext,
    query: {
      state?: string | undefined;
      orderId?: string;
      cursor?: string | undefined;
      limit: number;
    },
    tx: TransactionScope,
  ): Promise<readonly (DigitalRefundRequest & { readonly cursor: string })[]>;
  /** `REQUESTED` → decided. Null: another operator decided it first. */
  decide(
    scope: TenantContext,
    input: {
      id: string;
      state: 'ACCEPTED' | 'DECLINED';
      adminId: string;
      note: string | null;
      at: Date;
    },
    tx: TransactionScope,
  ): Promise<{ readonly orderId: string } | null>;
  /** The order will not be delivered, or is taken back: its money is owed. */
  owe(scope: TenantContext, orderId: string, at: Date, tx: TransactionScope): Promise<void>;
}

export interface DigitalStarsWalletTarget {
  readonly providerRefundId: string;
  readonly orderId: string;
  readonly paymentId: string;
  readonly customerId: string;
  readonly botInstanceId: string;
  readonly principal: bigint;
  readonly currency: string;
  readonly consentedAt: Date | null;
}

interface Deps extends AuthorizedMutationDeps {
  readonly repository: DigitalRefundDeskRepository;
  readonly starsWallet: {
    walletTarget(
      scope: TenantContext,
      orderId: string,
      tx: TransactionScope,
    ): Promise<DigitalStarsWalletTarget | null>;
    acceptWallet(
      scope: TenantContext,
      providerRefundId: string,
      at: Date,
      tx: TransactionScope,
    ): Promise<boolean>;
    finishWallet(
      scope: TenantContext,
      orderId: string,
      at: Date,
      tx: TransactionScope,
    ): Promise<boolean>;
  };
  readonly settings: Pick<SettingsResolver, 'valueOf'>;
  readonly refunds: Pick<RefundRepository, 'create' | 'lockPayment' | 'consumptionFor'>;
  readonly wallet: Pick<WalletRepository, 'lockCustomer' | 'append'>;
  readonly notifier: Pick<CustomerNotifier, 'notifyThrough'>;
  readonly outbox: Pick<OutboxWriter, 'write'>;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly ids: IdGenerator;
}

export const digitalRefundChannel = (method: DigitalPaymentMethod): RefundChannel =>
  method === 'TELEGRAM_STARS'
    ? 'PROVIDER'
    : method === 'WALLET'
      ? 'WALLET_CREDIT'
      : 'EXTERNAL_MANUAL';

/**
 * Records full refunds for digital orders. Native Stars refunds go through
 * `DigitalRefundOperatorService`. A terminally failed Stars refund can be
 * compensated in the wallet after the original customer accepts it.
 */
export class DigitalRefundDeskService {
  constructor(private readonly deps: Deps) {}

  /** The customer asks. One open request per order; the shop answers it. */
  async ask(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    orderId: string,
    input: unknown,
  ): Promise<{ readonly requested: true }> {
    const { reason } = digitalRefundAskSchema.parse(input);
    return this.mutate(
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      'digital_refund.ask',
      orderId,
      async (tx) => {
        const target = await this.deps.repository.target(scope, orderId, true, tx);
        if (target === null || target.customerId !== customerId) throw notFound();
        if (target.payment === null || target.fulfillment === null) throw refused('ORDER_NOT_PAID');
        if (target.refund !== null || target.fulfillment === 'REFUND_REQUESTED') {
          throw refused('REFUND_ALREADY_OWED');
        }
        const at = this.deps.clock.now();
        const id = this.deps.ids.uuid();
        const created = await this.deps.repository.request(
          scope,
          { id, orderId, customerId, reason, at },
          tx,
        );
        // Asked twice is asked once: the open request stands with its own words.
        if (created) {
          await this.record(
            scope,
            actor,
            'digital_refund.ask',
            orderId,
            null,
            { requestId: id },
            tx,
          );
          await this.deps.outbox.write(tx, actor, {
            eventType: 'DigitalRefundRequested',
            aggregateType: 'Order',
            aggregateId: orderId,
            payload: { orderId, requestId: id },
          });
        }
        return { requested: true } as const;
      },
    );
  }

  async list(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalRefundRequestList> {
    await this.deps.guard.check(scope, actor, PERMISSION);
    const query = digitalRefundRequestListQuerySchema.parse(input);
    const found = await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.requests(scope, { ...query, limit: query.limit + 1 }, tx),
    );
    const page = found.slice(0, query.limit);
    return {
      items: page.map(({ cursor: _cursor, ...item }) => item),
      nextCursor: found.length > query.limit ? (page.at(-1)?.cursor ?? null) : null,
    };
  }

  /** Whose requests an order has had, for its customer. */
  forOrder(scope: TenantContext, orderId: string): Promise<readonly DigitalRefundRequest[]> {
    return this.deps.uow.run(scope, async (tx) =>
      (await this.deps.repository.requests(scope, { orderId, limit: 20 }, tx)).map(
        ({ cursor: _cursor, ...item }) => item,
      ),
    );
  }

  async decide(scope: TenantContext, actor: ActorContext, input: unknown) {
    const adminId = await this.admit(scope, actor, 'digital_refund.decide');
    const { requestId, decision, note, idempotencyKey } = digitalRefundDecisionSchema.parse(input);
    if (decision === 'DECLINE' && note === undefined) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Tell the customer why their request is declined.',
        { reason: 'DECLINE_NEEDS_NOTE' },
      );
    }
    return this.once(
      scope,
      actor,
      'digital_refund.decide',
      requestId,
      idempotencyKey,
      { requestId, decision, note },
      async (tx) => {
        const at = this.deps.clock.now();
        const state = decision === 'ACCEPT' ? ('ACCEPTED' as const) : ('DECLINED' as const);
        const decided = await this.deps.repository.decide(
          scope,
          { id: requestId, state, adminId, note: note ?? null, at },
          tx,
        );
        if (decided === null) throw refused('REQUEST_ALREADY_DECIDED');
        const { orderId } = decided;
        if (state === 'ACCEPTED') {
          const target = await this.deps.repository.target(scope, orderId, true, tx);
          if (target?.payment == null) throw notFound();
          // Work an operator has begun is ended on the delivery, where what was done is known.
          if (
            target.manualState !== null &&
            ['CLAIMED', 'EXECUTING', 'RECONCILING'].includes(target.manualState)
          ) {
            throw refused('DELIVERY_IN_PROGRESS');
          }
          if (target.fulfillment !== 'REFUND_REQUESTED') {
            await this.deps.repository.owe(scope, orderId, at, tx);
            await this.deps.outbox.write(tx, actor, {
              eventType: 'DigitalOrderFulfillmentChanged',
              aggregateType: 'Order',
              aggregateId: orderId,
              payload: { orderId, state: 'REFUND_REQUESTED' },
            });
          }
        }
        await this.record(
          scope,
          actor,
          'digital_refund.decide',
          orderId,
          { state: 'REQUESTED' },
          { state, requestId },
          tx,
        );
        return { state };
      },
    );
  }

  async orderRefund(
    scope: TenantContext,
    actor: ActorContext,
    orderId: string,
  ): Promise<DigitalOrderRefund> {
    await this.deps.guard.check(scope, actor, PERMISSION);
    const { target, compensation } = await this.deps.uow.run(scope, async (tx) => ({
      target: await this.deps.repository.target(scope, orderId, false, tx),
      compensation: await this.walletTarget(scope, orderId, tx),
    }));
    if (target === null) throw notFound();
    const { payment, fulfillment, refund } = target;
    return {
      orderId,
      fulfillment,
      method: payment?.method ?? null,
      channel: refund?.channel ?? (payment === null ? null : digitalRefundChannel(payment.method)),
      ...(compensation === null
        ? {}
        : {
            starsWalletCompensation: {
              providerRefundId: compensation.providerRefundId,
              consentedAt: compensation.consentedAt?.toISOString() ?? null,
            },
          }),
      amountMinor: payment?.amount.amountMinor.toString() ?? null,
      currency: (payment?.amount.currency ?? null) as CurrencyCode | null,
      refund,
    };
  }

  /** The money went back: to the wallet it came from, or by hand with a reference. */
  async recordRefund(scope: TenantContext, actor: ActorContext, input: unknown) {
    const adminId = await this.admit(scope, actor, 'digital_refund.record');
    const { idempotencyKey, ...command } = digitalRefundRecordSchema.parse(input);
    const { orderId, note, externalReference } = command;
    return this.once(
      scope,
      actor,
      'digital_refund.record',
      orderId,
      idempotencyKey,
      command,
      async (tx) => {
        const seen = await this.deps.repository.target(scope, orderId, false, tx);
        if (seen?.payment == null) throw notFound();
        const { payment } = seen;
        const channel = digitalRefundChannel(payment.method);
        if (channel === 'PROVIDER') throw refused('REFUND_AT_PROVIDER');
        if (channel === 'EXTERNAL_MANUAL' && externalReference === undefined) {
          throw refused('REFERENCE_REQUIRED');
        }
        const paymentId = payment.id as PaymentId;
        // Payment, then order: the order every settlement takes them in.
        await this.deps.refunds.lockPayment(scope, paymentId, tx);
        const target = await this.deps.repository.target(scope, orderId, true, tx);
        const { consumedMinor } = await this.deps.refunds.consumptionFor(scope, paymentId, tx);
        if (target?.refund != null || consumedMinor > 0n) throw refused('ALREADY_REFUNDED');
        if (target?.fulfillment !== 'REFUND_REQUESTED') throw refused('REFUND_NOT_OWED');
        const at = this.deps.clock.now();
        const customerId = target.customerId as UserId;
        const refund = await this.deps.refunds.create(
          scope,
          {
            id: this.deps.ids.uuid() as RefundId,
            paymentId,
            customerId,
            orderId: orderId as OrderId,
            state: 'COMPLETED',
            channel,
            amount: payment.amount,
            reason: note,
            requestedByAdminId: adminId as AdminId,
            completedByAdminId: adminId as AdminId,
            completedAt: at,
            externalReference: externalReference ?? null,
            now: at,
          },
          tx,
        );
        if (channel === 'WALLET_CREDIT') {
          await this.creditWallet(scope, actor, refund, adminId, at, tx);
        }
        await this.record(
          scope,
          actor,
          'digital_refund.record',
          orderId,
          null,
          {
            refundId: refund.id,
            channel,
            amountMinor: payment.amount.amountMinor.toString(),
            currency: payment.amount.currency,
            externalReference: externalReference ?? null,
          },
          tx,
        );
        await this.deps.outbox.write(tx, actor, {
          eventType: 'DigitalRefundRecorded',
          aggregateType: 'Order',
          aggregateId: orderId,
          payload: {
            orderId,
            refundId: refund.id,
            channel: channel === 'WALLET_CREDIT' ? 'WALLET' : 'EXTERNAL',
          },
        });
        const kind: CustomerNotificationKind = 'DIGITAL_ORDER_REFUNDED';
        await this.deps.notifier.notifyThrough(
          scope,
          customerId,
          target.botInstanceId as BotInstanceId,
          kind,
          orderId,
          at,
          tx,
        );
        return { refundId: refund.id as string, channel };
      },
    );
  }

  /** The customer sees the immutable principal before explicitly accepting this refund. */
  async walletConsentOffer(scope: TenantContext, customerId: UserId, orderId: string) {
    return this.deps.uow.run(scope, async (tx) => {
      const offer = await this.walletTarget(scope, orderId, tx);
      if (offer?.customerId !== customerId) return null;
      return offer;
    });
  }

  async consentToStarsWallet(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    input: { orderId: string; providerRefundId: string; idempotencyKey: string },
  ): Promise<void> {
    const action = 'digital_refund.wallet_consent';
    const { orderId, providerRefundId, idempotencyKey } = input;
    await this.mutate(scope, actor, PAYMENT_PLACE_PERMISSION, action, orderId, async (tx) => {
      if (actor.type !== 'CUSTOMER' || actor.id !== customerId || scope.botInstanceId === null) {
        throw notFound();
      }
      const { idempotency } = this.deps;
      const key = `${action}:${scope.botInstanceId}:${customerId}:${idempotencyKey}`;
      const requestHash = hashRequest({ orderId, providerRefundId });
      const replay = () =>
        idempotency.find<{ accepted: true }>(scope, 'TELEGRAM', key, requestHash, tx);
      if ((await replay()) !== null) return;
      const offer = await this.walletTarget(scope, orderId, tx);
      // A concurrent acceptance may have committed while this transaction waited for the order lock.
      if ((await replay()) !== null) return;
      if (offer?.customerId !== customerId || offer.providerRefundId !== providerRefundId) {
        throw notFound();
      }
      const at = this.deps.clock.now();
      if (await this.deps.starsWallet.acceptWallet(scope, providerRefundId, at, tx)) {
        await this.record(
          scope,
          actor,
          action,
          orderId,
          null,
          {
            providerRefundId,
            paymentId: offer.paymentId,
            customerId,
            amountMinor: offer.principal.toString(),
            currency: offer.currency,
          },
          tx,
        );
      }
      await rememberOnce(idempotency, scope, 'TELEGRAM', key, requestHash, { accepted: true }, tx);
    });
  }

  async compensateStars(scope: TenantContext, actor: ActorContext, input: unknown) {
    const action = 'digital_refund.stars_wallet_compensate';
    const adminId = await this.admit(scope, actor, action);
    const { idempotencyKey, ...command } = digitalStarsWalletCompensationSchema.parse(input);
    const { orderId, providerRefundId, note } = command;
    return this.once(scope, actor, action, orderId, idempotencyKey, command, async (tx) => {
      const target = await this.walletTarget(scope, orderId, tx);
      if (target?.providerRefundId !== providerRefundId || target.consentedAt === null) {
        throw refused('STARS_WALLET_UNAVAILABLE');
      }
      const paymentId = target.paymentId as PaymentId;
      const { consumedMinor } = await this.deps.refunds.consumptionFor(scope, paymentId, tx);
      if (consumedMinor !== 0n) throw refused('ALREADY_REFUNDED');
      const at = this.deps.clock.now();
      const customerId = target.customerId as UserId;
      const refund = await this.deps.refunds.create(
        scope,
        {
          id: this.deps.ids.uuid() as RefundId,
          paymentId,
          orderId: orderId as OrderId,
          customerId,
          state: 'COMPLETED',
          channel: 'WALLET_CREDIT',
          amount: money(target.principal, target.currency),
          reason: note,
          requestedByAdminId: adminId as AdminId,
          completedByAdminId: adminId as AdminId,
          completedAt: at,
          externalReference: null,
          now: at,
        },
        tx,
      );
      await this.creditWallet(scope, actor, refund, adminId, at, tx);
      if (!(await this.deps.starsWallet.finishWallet(scope, orderId, at, tx))) {
        throw refused('STARS_WALLET_UNAVAILABLE');
      }
      const evidence = {
        providerRefundId,
        amountMinor: refund.amount.amountMinor.toString(),
        currency: refund.amount.currency,
      };
      await this.record(
        scope,
        actor,
        action,
        orderId,
        {
          ...evidence,
          state: 'FAILED',
          consentedAt: target.consentedAt.toISOString(),
        },
        {
          ...evidence,
          refundId: refund.id,
          state: 'REFUNDED',
          channel: refund.channel,
        },
        tx,
      );
      await this.deps.outbox.write(tx, actor, {
        eventType: 'RefundCompleted',
        aggregateType: 'Payment',
        aggregateId: paymentId,
        payload: {
          refundId: refund.id,
          paymentId,
          orderId,
          customerId,
          channel: refund.channel,
          amountMinor: evidence.amountMinor,
          currency: evidence.currency,
        },
      });
      await this.deps.notifier.notifyThrough(
        scope,
        customerId,
        target.botInstanceId as BotInstanceId,
        'DIGITAL_ORDER_REFUNDED',
        orderId,
        at,
        tx,
      );
      return { refundId: refund.id as string, channel: refund.channel };
    });
  }

  private async walletTarget(scope: TenantContext, orderId: string, tx: TransactionScope) {
    const target = await this.deps.starsWallet.walletTarget(scope, orderId, tx);
    if (target === null || target.principal <= 0n) return null;
    const currency = salesCurrencyCodeSchema.safeParse(target.currency);
    if (!currency.success) return null;
    const walletCurrency = await this.deps.settings.valueOf<SalesCurrencyCode>(
      scope,
      'sales.currency',
      tx,
    );
    return currency.data === walletCurrency ? { ...target, currency: currency.data } : null;
  }

  private async creditWallet(
    scope: TenantContext,
    actor: ActorContext,
    refund: RefundRecord,
    adminId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const present = await this.deps.wallet.lockCustomer(scope, refund.customerId, tx);
    if (!present) throw notFound();
    const { entry, inserted } = await this.deps.wallet.append(
      scope,
      {
        id: this.deps.ids.uuid(),
        customerId: refund.customerId,
        direction: 'CREDIT',
        reason: 'REFUND',
        amount: refund.amount,
        reference: `${refund.id}:refund`,
        orderId: refund.orderId,
        paymentId: refund.paymentId,
        actorAdminId: adminId,
        note: refund.reason,
        now,
      },
      tx,
    );
    if (!inserted) throw new Error('A digital refund met an earlier credit of its own.');
    await this.deps.outbox.write(tx, actor, {
      eventType: 'WalletEntryRecorded',
      aggregateType: 'Wallet',
      aggregateId: entry.customerId,
      payload: {
        customerId: entry.customerId,
        entryId: entry.id,
        direction: entry.direction,
        reason: entry.reason,
        amountMinor: entry.amount.amountMinor.toString(),
        currency: entry.amount.currency,
      },
    });
  }

  private async admit(scope: TenantContext, actor: ActorContext, action: string): Promise<string> {
    try {
      await this.deps.guard.check(scope, actor, PERMISSION);
      if (actor.type === 'SYSTEM_JOB' || actor.id === null) throw refused('OPERATOR_REQUIRED');
    } catch (error) {
      await recordMutationDenial(
        this.deps,
        scope,
        actor,
        PERMISSION,
        { action, entityType: 'Order', entityId: null },
        error,
      );
      throw error;
    }
    return actor.id;
  }

  private once<T>(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    entityId: string,
    key: string,
    command: object,
    work: (tx: TransactionScope) => Promise<T>,
  ): Promise<T> {
    const requestHash = hashRequest(command);
    const stored = `${action}:${key}`;
    return this.mutate(scope, actor, PERMISSION, action, entityId, async (tx) => {
      const { idempotency } = this.deps;
      const replay = await idempotency.find<T>(scope, 'WEB', stored, requestHash, tx);
      if (replay !== null) return replay.result;
      const result = await work(tx);
      await rememberOnce(idempotency, scope, 'WEB', stored, requestHash, result, tx);
      return result;
    });
  }

  private mutate<T>(
    scope: TenantContext,
    actor: ActorContext,
    permission: typeof PERMISSION | typeof PAYMENT_PLACE_PERMISSION,
    action: string,
    entityId: string,
    work: (tx: TransactionScope) => Promise<T>,
  ): Promise<T> {
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      permission,
      { action, entityType: 'Order', entityId },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw refused('STOPPED');
        return work(tx);
      },
    );
  }

  private record(
    scope: TenantContext,
    actor: ActorContext,
    action: string,
    entityId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
    tx: TransactionScope,
  ) {
    return this.deps.audit.record(
      scope,
      actor,
      { action, entityType: 'Order', entityId, before, after, result: 'SUCCESS' },
      tx,
    );
  }
}

const notFound = () => errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
const refused = (reason: string) =>
  errors.conflict(
    COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED,
    'This digital refund step is not possible now.',
    { reason },
  );
