import type { IdGenerator, TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { DigitalOrderStock } from '../../digital-order-stock/ports.js';
import { digitalCheckoutPlan, planUsesStock } from '../domain/checkout-plan.js';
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
    /** How long an operator has for the hand-made part, in hours. */
    private readonly manualHours: (scope: TenantContext, tx: TransactionScope) => Promise<number>,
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
    const plan = input.requireRefund ? null : digitalCheckoutPlan(line.fulfillmentPlan);
    const allocationIds =
      plan === null
        ? null
        : planUsesStock(plan)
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
          : [];
    if (
      plan !== null &&
      planUsesStock(plan) &&
      allocationIds !== null &&
      allocationIds.length !== line.quantity
    ) {
      throw new Error('Digital fulfillment allocation does not match the purchased quantity.');
    }

    // Paid is not delivered: an order with a hand-made part stays open until an operator has
    // handed it over. A mixed one shows its codes now only when its plan says so.
    const manual = plan !== null && allocationIds !== null && plan.strategy !== 'INVENTORY';
    const codesNow = allocationIds !== null && (!manual || plan.revealAfter === 'ALLOCATION');
    const outcome: DigitalFulfillmentOutcome =
      allocationIds === null
        ? 'REFUND_REQUESTED'
        : !manual
          ? 'DELIVERED'
          : codesNow && allocationIds.length > 0
            ? 'PARTIALLY_DELIVERED'
            : 'AWAITING_DELIVERY';
    await this.repository.complete(
      scope,
      {
        ...input,
        lineId: line.id,
        outcome,
        deliveredAllocationIds: codesNow ? allocationIds : [],
        manualStep: manual
          ? {
              id: this.ids.uuid(),
              deadline: new Date(
                input.now.getTime() + (await this.manualHours(scope, tx)) * 3_600_000,
              ),
            }
          : null,
      },
      tx,
    );
    return outcome;
  }
}
