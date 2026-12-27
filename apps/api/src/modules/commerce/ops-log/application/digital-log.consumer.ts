import {
  EVENT_PAYLOAD_SCHEMAS,
  type DomainEvent,
  type EventType,
  type OpsLogButton,
  type OpsLogTypeId,
  type TemplateKey,
  type TemplateValue,
  type TenantContext,
} from '@nexa/contracts';
import type { EventConsumer } from '../../../platform/eventing/application/event-consumer.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { identityOf } from './presenters.js';
import { publish, scopeOf } from './publish.js';
import type { DigitalOrderFact, OpsLogFacts, OpsLogLane, OpsLogWords } from './ports.js';

/** One report an event makes: its type, its template, and what only it has to say. */
interface Report {
  readonly type: OpsLogTypeId;
  readonly template: string;
  readonly values?: Readonly<Record<string, TemplateValue>>;
  readonly button?: OpsLogButton;
}

/**
 * The digital shop's reports to the operations log group.
 *
 * One consumer of the facts the shop already writes: an order placed, closed, paid, delivered or
 * refunded, a receipt to review, a payment that failed or is unsettled, and a support ticket about
 * an order still under warranty. It runs in the relay's transaction, after the business one
 * committed, so no report can undo or delay an order.
 *
 * A payment event is read here only when its payment is a DIGITAL one; the VPN shop's own financial
 * log (`FinancialLogConsumer`) reads only its own, so no payment is reported by both.
 *
 * ONCE PER FACT. The relay claims each event once and the queue is unique by event and report, so a
 * restart or a replay writes nothing new. A paid order is one event and up to two reports (it was
 * paid; it was delivered or waits for an operator), each with its own switch.
 *
 * WHAT IS NEVER HERE: a delivered code or account, the buyer's form answers, the words a customer
 * wrote, a receipt picture, a provider payload or a credential. The button opens the Web Admin,
 * where the reader's own permissions decide what they see.
 */
export class DigitalLogConsumer implements EventConsumer {
  /** Stable: it is the key in `processed_messages`. */
  readonly name = 'ops-log.digital';
  readonly subscribesTo: readonly EventType[] = [
    'DigitalOrderConfirmed',
    'DigitalOrderCancelled',
    'DigitalOrderExpired',
    'DigitalOrderSettled',
    'DigitalOrderFulfillmentChanged',
    'DigitalRefundRequested',
    'DigitalRefundRecorded',
    'PaymentReceiptSubmitted',
    'PaymentFailed',
    'PaymentOutcomeUnknown',
    'PaymentLateCompletionObserved',
    'GatewayPaymentAttentionRaised',
    'TicketOpened',
  ];

  constructor(
    private readonly deps: {
      readonly lane: OpsLogLane;
      readonly facts: OpsLogFacts;
      readonly words: OpsLogWords;
    },
  ) {}

  async handle(event: DomainEvent, tx: TransactionScope): Promise<void> {
    const scope = scopeOf(event);
    if (scope === null) return;
    const found = await this.reportsOf(scope, event, tx);
    if (found === null || found.reports.length === 0) return;
    const { order, reports } = found;
    const customer = await this.deps.facts.customer(scope, order.customerId, tx);
    const common = this.commonValues(order);
    for (const report of reports) {
      await publish(
        this.deps.lane,
        scope,
        tx,
        {
          logType: report.type,
          templateKey: `ops.digital.${report.template}` as TemplateKey,
          values: {
            ...identityOf(customer, this.deps.words),
            ...common,
            at: new Date(event.occurredAt),
            ...report.values,
          },
          buttons: [
            ...(report.button === undefined ? [] : [report.button]),
            { kind: 'DIGITAL_ORDER', ref: order.id },
            { kind: 'USER', ref: order.customerId },
          ],
        },
        {
          dedupeKey: `oplog:digital:${event.eventId}:${report.type}`,
          correlationId: event.correlationId,
        },
      );
    }
  }

  private commonValues(order: DigitalOrderFact): Record<string, TemplateValue> {
    return {
      productTitle: order.title,
      quantity: order.quantity,
      amount: order.amount,
      ...(order.code === null ? {} : { orderCode: order.code }),
    };
  }

  /** The order an event is about and what to say of it; null when it is not the shop's. */
  private async reportsOf(
    scope: TenantContext,
    event: DomainEvent,
    tx: TransactionScope,
  ): Promise<{ readonly order: DigitalOrderFact; readonly reports: readonly Report[] } | null> {
    const { facts, words } = this.deps;
    const byOrder = async (
      orderId: string,
      reports: (order: DigitalOrderFact) => readonly Report[],
    ) => {
      const order = await facts.digitalOrder(scope, orderId, tx);
      return order === null ? null : { order, reports: reports(order) };
    };
    const byPayment = async (
      paymentId: string,
      reports: (order: DigitalOrderFact) => readonly Report[],
    ) => {
      const orderId = await facts.digitalOrderOfPayment(scope, paymentId, tx);
      return orderId === null ? null : byOrder(orderId, reports);
    };
    const paidBy = (order: DigitalOrderFact): Record<string, TemplateValue> =>
      order.payment === null
        ? {}
        : {
            method: words.methodName(order.payment.method, order.payment.gatewayProvider),
            reference: order.payment.reference,
          };
    const problem =
      (
        heading: 'PAYMENT_FAILED' | 'PAYMENT_UNSETTLED',
        cause: Parameters<typeof words.digital>[0],
      ) =>
      (order: DigitalOrderFact): readonly Report[] => [
        {
          type: 'DIGITAL_PAYMENT_PROBLEM',
          template: 'payment_problem',
          values: {
            ...paidBy(order),
            heading: words.digital(heading),
            cause: words.digital(cause),
          },
        },
      ];

    switch (event.eventType as EventType) {
      case 'DigitalOrderConfirmed':
        return byOrder(event.aggregateId, () => [
          { type: 'DIGITAL_ORDER_NEW', template: 'order_new' },
        ]);
      case 'DigitalOrderCancelled':
      case 'DigitalOrderExpired':
        return byOrder(event.aggregateId, () => [
          {
            type: 'DIGITAL_ORDER_CLOSED',
            template: 'order_closed',
            values: {
              heading: words.digital(
                event.eventType === 'DigitalOrderExpired' ? 'EXPIRED' : 'CANCELLED',
              ),
            },
          },
        ]);
      case 'DigitalOrderSettled': {
        const { fulfillment } = EVENT_PAYLOAD_SCHEMAS.DigitalOrderSettled.parse(event.payload);
        return byOrder(event.aggregateId, (order) => {
          const reports: Report[] = [
            { type: 'DIGITAL_PAID', template: 'payment_confirmed', values: paidBy(order) },
          ];
          if (fulfillment === 'DELIVERED') {
            reports.push({ type: 'DIGITAL_DELIVERED_AUTO', template: 'delivered_auto' });
          } else if (fulfillment === 'REFUND_REQUESTED') {
            reports.push({
              type: 'DIGITAL_DELIVERY_FAILED',
              template: 'delivery_failed',
              values: { cause: words.digital('DELIVERY_NO_STOCK') },
            });
          } else if (fulfillment === 'AWAITING_DELIVERY' || fulfillment === 'PARTIALLY_DELIVERED') {
            reports.push({
              type: 'DIGITAL_DELIVERY_NEEDED',
              template: 'delivery_needed',
              values: order.deadline === null ? {} : { deadline: order.deadline },
            });
          }
          return reports;
        });
      }
      case 'DigitalOrderFulfillmentChanged': {
        const { state } = EVENT_PAYLOAD_SCHEMAS.DigitalOrderFulfillmentChanged.parse(event.payload);
        return byOrder(event.aggregateId, () =>
          state === 'DELIVERED'
            ? [{ type: 'DIGITAL_DELIVERY_DONE', template: 'delivery_done' }]
            : state === 'REFUND_REQUESTED'
              ? [
                  {
                    type: 'DIGITAL_DELIVERY_FAILED',
                    template: 'delivery_failed',
                    values: { cause: words.digital('DELIVERY_GIVEN_UP') },
                  },
                ]
              : [],
        );
      }
      case 'DigitalRefundRequested':
        return byOrder(event.aggregateId, () => [
          { type: 'DIGITAL_REFUND_REQUESTED', template: 'refund_requested' },
        ]);
      case 'DigitalRefundRecorded': {
        const { channel } = EVENT_PAYLOAD_SCHEMAS.DigitalRefundRecorded.parse(event.payload);
        return byOrder(event.aggregateId, () => [
          {
            type: 'DIGITAL_REFUNDED',
            template: 'refund_done',
            values: {
              channel: words.digital(channel === 'WALLET' ? 'REFUND_WALLET' : 'REFUND_EXTERNAL'),
            },
          },
        ]);
      }
      case 'PaymentReceiptSubmitted':
        return byPayment(event.aggregateId, (order) => [
          {
            type: 'DIGITAL_RECEIPT',
            template: 'receipt_waiting',
            values: paidBy(order),
            button: { kind: 'DIGITAL_RECEIPTS' },
          },
        ]);
      case 'PaymentFailed': {
        const { cause } = EVENT_PAYLOAD_SCHEMAS.PaymentFailed.parse(event.payload);
        return byPayment(
          event.aggregateId,
          problem(
            'PAYMENT_FAILED',
            cause === 'REJECTED' ? 'CAUSE_REJECTED' : 'CAUSE_GATEWAY_FAILED',
          ),
        );
      }
      case 'PaymentOutcomeUnknown':
        return byPayment(event.aggregateId, problem('PAYMENT_UNSETTLED', 'CAUSE_UNKNOWN'));
      case 'PaymentLateCompletionObserved':
        return byPayment(event.aggregateId, problem('PAYMENT_UNSETTLED', 'CAUSE_LATE'));
      case 'GatewayPaymentAttentionRaised':
        return byPayment(event.aggregateId, problem('PAYMENT_UNSETTLED', 'CAUSE_MISMATCH'));
      case 'TicketOpened': {
        const ticket = await facts.orderOfTicket(scope, event.aggregateId, tx);
        if (ticket === null) return null;
        return byOrder(ticket.orderId, (order) =>
          order.warrantyUntil === null || order.warrantyUntil <= new Date(event.occurredAt)
            ? []
            : [
                {
                  type: 'DIGITAL_WARRANTY',
                  template: 'warranty_claim',
                  values: { ticketNumber: ticket.number, warrantyUntil: order.warrantyUntil },
                  button: { kind: 'TICKET', ref: event.aggregateId },
                },
              ],
        );
      }
      default:
        return null;
    }
  }
}
