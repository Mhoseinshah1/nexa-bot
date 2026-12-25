import type { Money, OrderState, TenantContext } from '@nexa/contracts';

export const DIGITAL_TELEGRAM_PAGE_SIZE = 8;
export interface DigitalPage<T> {
  readonly items: readonly T[];
  readonly next: string | null;
}

export interface DigitalLabel {
  readonly id: string;
  readonly title: string;
}

export interface DigitalVariantView extends DigitalLabel {
  readonly revision: number;
  readonly price: Money;
}

export interface DigitalOrderView extends DigitalLabel {
  readonly revision: number;
  readonly quantity: number;
  readonly total: Money;
  readonly state: OrderState;
  readonly fulfillment: 'DELIVERED' | 'REFUND_REQUESTED' | null;
}

export interface DigitalTelegramReader {
  enabled(scope: TenantContext): Promise<boolean>;
  categories(
    scope: TenantContext,
    parent: string | null,
    after: string | null,
  ): Promise<DigitalPage<DigitalLabel>>;
  products(
    scope: TenantContext,
    category: string,
    after: string | null,
  ): Promise<DigitalPage<DigitalLabel>>;
  variants(
    scope: TenantContext,
    product: string,
    after: string | null,
  ): Promise<DigitalPage<DigitalVariantView>>;
  variant(scope: TenantContext, id: string): Promise<DigitalVariantView | null>;
  orders(
    scope: TenantContext,
    customerId: string,
    after: string | null,
  ): Promise<DigitalPage<DigitalOrderView>>;
  order(scope: TenantContext, customerId: string, id: string): Promise<DigitalOrderView | null>;
}
