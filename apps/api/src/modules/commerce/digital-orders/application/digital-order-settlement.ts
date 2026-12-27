import type {
  ActorContext,
  AuditWriter,
  BotInstanceId,
  DigitalFulfillmentState,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { OrderCostCapture } from '../../costs/application/cost-capture.service.js';
import type { DigitalFulfillmentService } from '../../digital-fulfillment/application/digital-fulfillment.service.js';
import type { GrowthRecorder } from '../../growth/application/growth-recorder.js';
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';

/** Items must outlive the moment they are handed over by this much. */
const SELLABLE_MARGIN_MS = 30_000;

export interface DigitalOrderSettlementRepository {
  /** `AWAITING_PAYMENT` → `PAID`, and the bot of its line. Null: it was not awaiting payment. */
  markPaid(
    scope: TenantContext,
    orderId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<{ readonly botInstanceId: string } | null>;
}

interface Deps {
  readonly repository: DigitalOrderSettlementRepository;
  readonly fulfillment: Pick<DigitalFulfillmentService, 'settle'>;
  readonly costs?: OrderCostCapture;
  readonly attribution?: Pick<GrowthRecorder, 'orderSettled'>;
  readonly notifier: Pick<CustomerNotifier, 'notifyThrough'>;
  readonly audit: AuditWriter;
  readonly outbox: Pick<OutboxWriter, 'write'>;
}

/**
 * What a confirmed payment does to its digital order, whichever way it was paid: paid, delivered or
 * queued for an operator, counted, and told to the customer. In the settling transaction, once.
 */
export class DigitalOrderSettlement {
  constructor(private readonly deps: Deps) {}

  async settle(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly orderId: string;
      readonly paymentId: string;
      readonly customerId: string;
      readonly now: Date;
      readonly requireRefund?: boolean;
    },
    tx: TransactionScope,
  ): Promise<DigitalFulfillmentState> {
    const { orderId, paymentId, customerId, now } = input;
    const paid = await this.deps.repository.markPaid(scope, orderId, now, tx);
    if (paid === null) throw new Error('A locked digital order stopped awaiting its payment.');
    const fulfillment = await this.deps.fulfillment.settle(
      scope,
      {
        orderId,
        paymentId,
        customerId,
        now,
        sellableThrough: new Date(now.getTime() + SELLABLE_MARGIN_MS),
        ...(input.requireRefund === true ? { requireRefund: true } : {}),
      },
      tx,
    );
    // An order that goes straight to a refund was given nothing, so it cost nothing to supply.
    if (fulfillment !== 'REFUND_REQUESTED') {
      await this.deps.costs?.orderSettled(scope, orderId, now, tx);
      await this.deps.attribution?.orderSettled(scope, orderId, now, tx);
      await this.deps.notifier.notifyThrough(
        scope,
        customerId as UserId,
        paid.botInstanceId as BotInstanceId,
        fulfillment === 'DELIVERED' ? 'DIGITAL_ORDER_DELIVERED' : 'DIGITAL_ORDER_PREPARING',
        orderId,
        now,
        tx,
      );
    }
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: 'digital_order.settle',
        entityType: 'Order',
        entityId: orderId,
        before: { orderState: 'AWAITING_PAYMENT' },
        after: { orderState: 'PAID', paymentId, fulfillment },
        result: 'SUCCESS',
      },
      tx,
    );
    await this.deps.outbox.write(tx, actor, {
      eventType: 'DigitalOrderSettled',
      aggregateType: 'Order',
      aggregateId: orderId,
      payload: { orderId, paymentId, fulfillment },
    });
    return fulfillment;
  }
}
