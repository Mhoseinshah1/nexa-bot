import type { MiniAppPaymentStatus, TenantContext, UserId } from '@nexa/contracts';
import { operationHasEnded } from '../../provisioning/application/provisioning.service.js';
import type { RenewalReceiptFactsReader } from './ports.js';

export class MiniAppRenewalReceiptService {
  constructor(private readonly facts: RenewalReceiptFactsReader) {}

  async receiptForOrder(
    scope: TenantContext,
    customerId: UserId,
    orderId: string,
  ): Promise<NonNullable<MiniAppPaymentStatus['renewal']> | null> {
    const row = await this.facts.renewalReceiptFacts(scope, customerId, orderId);
    if (row === null) return null;
    if (row.state === 'SUCCEEDED' && row.purchasedTrafficBytes !== null) {
      return { state: 'SUCCEEDED', purchasedTrafficBytes: row.purchasedTrafficBytes };
    }
    return operationHasEnded(row) ? null : { state: 'PENDING' };
  }
}
