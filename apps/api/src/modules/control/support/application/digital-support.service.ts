import {
  publicCodeFromSearch,
  type OrderState,
  type PaymentState,
  type RefundState,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import { supportUrlFor } from './support-screen.reader.js';

export interface DigitalSupportOrderFacts {
  readonly productTitle: string;
  readonly variantTitle: string;
  readonly region: string | null;
  readonly quantity: number;
  readonly orderState: OrderState;
  readonly paymentStates: readonly PaymentState[];
  readonly fulfillmentState: 'DELIVERED' | 'REFUND_REQUESTED' | null;
  readonly refundStates: readonly RefundState[];
}

export interface DigitalSupportOrderReader {
  ownOrderByCode(
    scope: TenantContext,
    customerId: UserId,
    code: string,
  ): Promise<DigitalSupportOrderFacts | null>;
}

export class DigitalSupportService {
  constructor(
    private readonly reader: DigitalSupportOrderReader,
    private readonly supportAccounts: (scope: TenantContext) => Promise<readonly string[]>,
  ) {}

  async forOrder(scope: TenantContext, customerId: UserId, orderCode: string) {
    if (scope.botInstanceId === null || orderCode.length > 32) return null;
    const code = publicCodeFromSearch(orderCode);
    if (code === null) return null;
    const order = await this.reader.ownOrderByCode(scope, customerId, code);
    if (order === null) return null;
    return {
      businessDomain: 'DIGITAL',
      mode: 'HUMAN_HANDOFF_ONLY',
      orderCode: code,
      order,
      supportUrl: supportUrlFor(await this.supportAccounts(scope)),
    } as const;
  }
}
