import {
  EVENT_PAYLOAD_SCHEMAS,
  type Clock,
  type DomainEvent,
  type EventType,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { EventConsumer } from '../../../platform/eventing/application/event-consumer.js';
import { scopeOf } from '../../ops-log/application/publish.js';
import type { DigitalSubscriptionRepository } from './ports.js';

/**
 * Opens a timed order's period when its delivery is completed: at once from stock, or later by an
 * operator. Paying an order opens nothing. The period's start is the delivery's own time, so an
 * event read late still gives the customer every day they bought.
 */
export class DigitalSubscriptionConsumer implements EventConsumer {
  readonly name = 'digital-subscriptions.open';
  readonly subscribesTo: readonly EventType[] = [
    'DigitalOrderSettled',
    'DigitalOrderFulfillmentChanged',
  ];

  constructor(
    private readonly deps: {
      readonly repository: Pick<DigitalSubscriptionRepository, 'open'>;
      readonly clock: Clock;
    },
  ) {}

  async handle(event: DomainEvent, tx: TransactionScope): Promise<void> {
    const scope = scopeOf(event);
    if (scope === null) return;
    const { orderId } =
      event.eventType === 'DigitalOrderSettled'
        ? EVENT_PAYLOAD_SCHEMAS.DigitalOrderSettled.parse(event.payload)
        : EVENT_PAYLOAD_SCHEMAS.DigitalOrderFulfillmentChanged.parse(event.payload);
    // The insert reads whether the order IS delivered; the event only says to look.
    await this.deps.repository.open(scope, orderId, this.deps.clock.now(), tx);
  }
}
