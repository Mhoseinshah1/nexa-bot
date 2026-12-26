import {
  publicCodeFromSearch,
  type DigitalSupportOrderFacts,
  type DigitalSupportPolicy,
  type MiniAppDigitalOrderSupport,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import { supportUrlFor } from './support-screen.reader.js';

export interface DigitalSupportOrderReader {
  ownOrderByCode(
    scope: TenantContext,
    customerId: UserId,
    code: string,
    orderId?: string,
  ): Promise<DigitalSupportOrderFacts | null>;
}

export class DigitalSupportService {
  constructor(
    private readonly reader: DigitalSupportOrderReader,
    private readonly supportAccounts: (scope: TenantContext) => Promise<readonly string[]>,
    private readonly supportPolicy: (scope: TenantContext) => Promise<DigitalSupportPolicy>,
  ) {}

  async forLinkedOrder(
    scope: TenantContext,
    customerId: UserId,
    code: string,
    orderId: string,
  ): Promise<DigitalSupportOrderFacts | null> {
    return this.reader.ownOrderByCode(scope, customerId, code, orderId);
  }

  async forOrder(
    scope: TenantContext,
    customerId: UserId,
    orderCode: string,
  ): Promise<MiniAppDigitalOrderSupport | null> {
    if (scope.botInstanceId === null || orderCode.length > 32) return null;
    const code = publicCodeFromSearch(orderCode);
    if (code === null) return null;
    const order = await this.reader.ownOrderByCode(scope, customerId, code);
    if (order === null) return null;
    const facts = { businessDomain: 'DIGITAL' as const, orderCode: code, order };
    const { mode } = await this.supportPolicy(scope);
    if (mode === 'DISABLED') return { ...facts, mode, supportUrl: null };
    return { ...facts, mode, supportUrl: supportUrlFor(await this.supportAccounts(scope)) };
  }
}
