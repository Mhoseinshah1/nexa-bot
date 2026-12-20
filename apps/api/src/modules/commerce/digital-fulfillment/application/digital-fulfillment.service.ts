import type { IdGenerator, TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { DigitalOrderStock } from '../../digital-order-stock/ports.js';
import { supportsDigitalCheckoutPlan } from '../domain/checkout-plan.js';
import type {
  DigitalFulfillmentOutcome,
  DigitalFulfillmentRepository,
  DigitalSettlementIdentity,
} from './ports.js';

/** Runs inside the authoritative payment settlement transaction, with payment and order locked. */
export class DigitalFulfillmentService {
  constructor(
    private readonly repository: DigitalFulfillmentRepository,
    private readonly stock: Pick<DigitalOrderStock, 'allocate'>,
    private readonly ids: IdGenerator,
  ) {}

  async settle(
    scope: TenantContext,
    input: DigitalSettlementIdentity & {
      now: Date;
      sellableThrough: Date;
      requireRefund?: boolean;
    },
    tx: TransactionScope,
  ): Promise<DigitalFulfillmentOutcome> {
    const line = await this.repository.paidLine(scope, input, tx);
    if (line === null)
      throw new Error('Digital fulfillment requires the confirmed payment and its paid order.');

    const existing = await this.repository.outcome(scope, input, tx);
    if (existing !== null) return existing;

    // An unsupported plan cannot be sold. If an authoritative payment is already
    // recorded, its obligation still has to persist for the refund workflow. An
    // authoritative late charge also takes that path even when stock is available.
    const allocationIds =
      !input.requireRefund && supportsDigitalCheckoutPlan(line.fulfillmentPlan)
        ? await this.stock.allocate(
            scope,
            {
              orderId: input.orderId,
              lineId: line.id,
              variantId: line.variantId,
              quantity: line.quantity,
              now: input.now,
              sellableThrough: input.sellableThrough,
              allocationIds: Array.from({ length: line.quantity }, () => this.ids.uuid()),
            },
            tx,
          )
        : null;

    if (allocationIds !== null && allocationIds.length !== line.quantity) {
      throw new Error('Digital fulfillment allocation does not match the purchased quantity.');
    }

    const outcome = allocationIds === null ? 'REFUND_REQUESTED' : 'DELIVERED';
    await this.repository.complete(
      scope,
      { ...input, lineId: line.id, outcome, allocationIds: allocationIds ?? [] },
      tx,
    );
    return outcome;
  }
}
