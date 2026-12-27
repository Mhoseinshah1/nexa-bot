import {
  COMMERCE_ERROR_CODES,
  digitalWarrantyAskSchema,
  errors,
  isNexaError,
  TICKET_ERROR_CODES,
  type ActorContext,
  type BotInstanceId,
  type DigitalWarrantyReason,
  type TemplateKey,
  type TemplateValues,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { TicketCategoryService } from '../../tickets/application/ticket-category.service.js';
import type { TicketService } from '../../tickets/application/ticket.service.js';

/** An order's warranty as it stands: read from its own terms and its completed delivery. */
export interface OrderWarranty {
  readonly customerId: string;
  readonly code: string | null;
  readonly productTitle: string;
  /** Null: it has no warranty, is not delivered, or its money went back. */
  readonly until: Date | null;
  readonly openTicketId: string | null;
}

export interface OrderWarrantyReader {
  warranty(scope: TenantContext, orderId: string): Promise<OrderWarranty | null>;
}

const REASON_KEYS = {
  broken: 'bot.shop.warranty_broken_button',
  stopped: 'bot.shop.warranty_stopped_button',
  other: 'bot.shop.warranty_other_button',
} as const satisfies Record<DigitalWarrantyReason, TemplateKey>;

/** Whether a request may be made now. An open ticket about the order already is one. */
export function mayClaimWarranty(warranty: OrderWarranty, now: Date): boolean {
  return warranty.until !== null && warranty.until > now && warranty.openTicketId === null;
}

/**
 * A warranty request is a support ticket linked to its order: the shop answers it where it answers
 * everything else, and a replacement or a refund goes through their own guarded actions. It moves
 * no money and promises nothing.
 *
 * One open ticket per order. The ticket service enforces it with the customer's openings
 * serialised, so two presses at once open one.
 */
export class DigitalWarrantyTicketService {
  constructor(
    private readonly deps: {
      readonly orders: OrderWarrantyReader;
      readonly tickets: Pick<TicketService, 'openByCustomer'>;
      readonly categories: Pick<TicketCategoryService, 'activeForCustomer'>;
      readonly render: (
        scope: TenantContext,
        key: TemplateKey,
        values?: TemplateValues,
      ) => Promise<string>;
      readonly clock: { now(): Date };
    },
  ) {}

  /** For the order's own customer; the caller has checked whose it is. */
  async forOrder(
    scope: TenantContext,
    orderId: string,
  ): Promise<{ until: Date | null; mayClaim: boolean; openTicketId: string | null }> {
    const warranty = await this.deps.orders.warranty(scope, orderId);
    if (warranty === null) return { until: null, mayClaim: false, openTicketId: null };
    return {
      until: warranty.until,
      mayClaim: mayClaimWarranty(warranty, this.deps.clock.now()),
      openTicketId: warranty.openTicketId,
    };
  }

  async ask(
    scope: TenantContext,
    actor: ActorContext,
    customer: { readonly id: UserId; readonly botInstanceId: BotInstanceId },
    orderId: string,
    input: unknown,
  ): Promise<{ readonly ticketId: string }> {
    const { reason, note, idempotencyKey } = digitalWarrantyAskSchema.parse(input);
    const warranty = await this.deps.orders.warranty(scope, orderId);
    if (warranty?.customerId !== customer.id) {
      throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
    }
    if (warranty.openTicketId !== null) return { ticketId: warranty.openTicketId };
    if (!mayClaimWarranty(warranty, this.deps.clock.now())) throw notCovered();
    const [category] = await this.deps.categories.activeForCustomer(scope);
    if (category === undefined) {
      throw errors.conflict(
        TICKET_ERROR_CODES.TICKET_CATEGORY_NOT_FOUND,
        'The shop takes no support tickets now.',
      );
    }
    const text = await this.deps.render(scope, 'bot.shop.warranty_message', {
      product: warranty.productTitle,
      ...(warranty.code === null ? {} : { code: warranty.code }),
      reason: await this.deps.render(scope, REASON_KEYS[reason]),
    });
    try {
      const { ticket } = await this.deps.tickets.openByCustomer(scope, actor, {
        customerId: customer.id,
        botInstanceId: customer.botInstanceId,
        categoryId: category.id,
        orderId,
        text: note === undefined ? text : `${text}\n\n${note}`,
        file: null,
        idempotencyKey: `warranty:${orderId}:${idempotencyKey}`,
      });
      return { ticketId: ticket.id };
    } catch (error) {
      // Another press opened it between the read and here: that ticket is the answer.
      if (isNexaError(error) && error.code === TICKET_ERROR_CODES.TICKET_ORDER_OPEN) {
        const opened = (await this.deps.orders.warranty(scope, orderId))?.openTicketId;
        if (opened != null) return { ticketId: opened };
      }
      throw error;
    }
  }
}

const notCovered = () =>
  errors.conflict(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, 'This order is not covered.', {
    reason: 'WARRANTY_NOT_COVERED',
  });
