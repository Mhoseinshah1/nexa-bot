import {
  MINIAPP_ERROR_CODES,
  digitalFormFieldsSchema,
  digitalVariantSchema,
  errors,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type FxQuote,
  type DigitalShopCatalog,
  type DigitalShopOrder,
  type DigitalShopOrderList,
  type DigitalShopPrice,
  type DigitalShopProduct,
  type DigitalShopQuery,
  type DigitalShopVariant,
  type SalesChannel,
  type SecretCipher,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { digitalTermsTextHash } from '../../digital-orders/application/digital-order-confirm.service.js';
import {
  digitalSaleTerms,
  needsDigitalRate,
} from '../../digital-orders/domain/digital-sale-terms.js';
import {
  digitalCheckoutPlan,
  planUsesStock,
} from '../../digital-fulfillment/domain/checkout-plan.js';

/** A published variant as stored, with what an order of it could take from stock now. */
export interface ShopVariantRow {
  readonly variant: unknown;
  readonly productId: string;
  readonly form: { readonly id: string; readonly version: number; readonly fields: unknown } | null;
  readonly stock: number;
}
export interface ShopProductRow {
  readonly id: string;
  readonly title: string;
  readonly categoryId: string;
  readonly cursor: string;
}
export interface ShopOrderRow {
  readonly id: string;
  readonly code: string | null;
  readonly state: DigitalShopOrder['state'];
  readonly fulfillment: DigitalShopOrder['fulfillment'];
  readonly refunded: boolean;
  readonly productTitle: string;
  readonly variantTitle: string;
  readonly quantity: number;
  readonly channel: SalesChannel;
  readonly starsAmount: bigint | null;
  readonly totalMinor: bigint;
  readonly currency: string;
  readonly createdAt: string;
  readonly expiresAt: Date | null;
  readonly lineId: string;
  readonly policy: unknown;
  readonly latestPaymentId: string | null;
}

export interface DigitalShopRepository {
  categories(scope: TenantContext): Promise<DigitalShopCatalog['categories']>;
  products(
    scope: TenantContext,
    query: DigitalShopQuery & {
      readonly channel: SalesChannel;
      readonly limit: number;
      readonly resellerTierId: string | null;
    },
    now: Date,
  ): Promise<readonly ShopProductRow[]>;
  product(
    scope: TenantContext,
    id: string,
  ): Promise<{ id: string; title: string; description: string | null } | null>;
  productOf(scope: TenantContext, variantId: string): Promise<string | null>;
  variants(
    scope: TenantContext,
    productIds: readonly string[],
    now: Date,
  ): Promise<readonly ShopVariantRow[]>;
  orders(
    scope: TenantContext,
    customerId: string,
    query: { readonly cursor?: string | undefined; readonly limit: number; readonly id?: string },
  ): Promise<readonly ShopOrderRow[]>;
  codes(scope: TenantContext, lineId: string, now: Date): Promise<readonly string[]>;
  handDelivery(
    scope: TenantContext,
    orderId: string,
    tx?: TransactionScope,
  ): Promise<{ stepId: string; ciphertext: string; keyId: string } | null>;
}

/** Paid, not already on its way back, and not asked about already. */
export function mayAskDigitalRefund(
  { fulfillment, refunded }: Pick<DigitalShopOrder, 'fulfillment' | 'refunded'>,
  asked: string | undefined,
): boolean {
  return (
    fulfillment !== null && fulfillment !== 'REFUND_REQUESTED' && !refunded && asked !== 'REQUESTED'
  );
}

const PAGE = 20;

const notFound = () => errors.notFound(MINIAPP_ERROR_CODES.MINIAPP_NOT_FOUND, 'Not found.');

/** What the customer sees of the digital shop: products, their own orders, and what was delivered. */
export class DigitalShopService {
  constructor(
    private readonly deps: {
      readonly repository: DigitalShopRepository;
      readonly digitalRate?: (scope: TenantContext, when: Date) => Promise<FxQuote | null>;
      readonly resellerTier: (scope: TenantContext, customerId: string) => Promise<string | null>;
      readonly enabled: (scope: TenantContext, customerId: string) => Promise<boolean>;
      readonly cipher: SecretCipher;
      readonly audit: AuditWriter;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly clock: Clock;
    },
  ) {}

  private async rateFor(
    scope: TenantContext,
    rows: readonly ShopVariantRow[],
    now: Date,
    tierId: string | null,
    compare = false,
  ) {
    if (
      !this.deps.digitalRate ||
      !rows.some((row) => {
        const parsed = digitalVariantSchema.safeParse(row.variant);
        return parsed.success && needsDigitalRate(parsed.data, tierId, compare);
      })
    )
      return null;
    return this.deps.digitalRate(scope, now);
  }

  /** Whether the shop takes orders now. */
  isOpen(scope: TenantContext, customerId: string): Promise<boolean> {
    return this.deps.enabled(scope, customerId);
  }

  async catalog(
    scope: TenantContext,
    channel: SalesChannel,
    query: DigitalShopQuery,
    customerId: string,
  ): Promise<DigitalShopCatalog> {
    const { repository } = this.deps;
    if (!(await this.isOpen(scope, customerId))) {
      return { channel, open: false, categories: [], products: [], nextCursor: null };
    }
    const now = this.deps.clock.now();
    const resellerTierId = await this.deps.resellerTier(scope, customerId);
    const [categories, found] = await Promise.all([
      repository.categories(scope),
      repository.products(scope, { ...query, channel, limit: PAGE + 1, resellerTierId }, now),
    ]);
    const page = found.slice(0, PAGE);
    const rows = await repository.variants(
      scope,
      page.map(({ id }) => id),
      now,
    );
    const rate = await this.rateFor(scope, rows, now, resellerTierId);
    const products = page.flatMap(({ id, title, categoryId }) => {
      const sold = rows
        .filter(({ productId }) => productId === id)
        .flatMap((row) => sellable(row, channel, now, resellerTierId, rate));
      const first = sold.toSorted((a, b) => cheaper(a.price, b.price))[0];
      return first === undefined
        ? []
        : [
            {
              id,
              title,
              categoryId,
              fromPrice: first.price,
              available: sold.some(({ available }) => available),
            },
          ];
    });
    return {
      channel,
      open: true,
      categories,
      products,
      nextCursor: found.length > PAGE ? (page.at(-1)?.cursor ?? null) : null,
    };
  }

  async product(
    scope: TenantContext,
    channel: SalesChannel,
    id: string,
    customerId: string,
    compare = false,
  ): Promise<DigitalShopProduct> {
    if (!(await this.isOpen(scope, customerId))) throw notFound();
    const now = this.deps.clock.now();
    const product = await this.deps.repository.product(scope, id);
    if (product === null) throw notFound();
    const [rows, tierId] = await Promise.all([
      this.deps.repository.variants(scope, [id], now),
      this.deps.resellerTier(scope, customerId),
    ]);
    const rate = await this.rateFor(scope, rows, now, tierId, compare);
    const variants = rows.flatMap((row) => sellable(row, channel, now, tierId, rate, compare));
    if (variants.length === 0) throw notFound();
    return { ...product, variants };
  }

  /** One variant on sale, with the product it belongs to. */
  async variant(scope: TenantContext, channel: SalesChannel, id: string, customerId: string) {
    const productId = await this.deps.repository.productOf(scope, id);
    if (productId === null) throw notFound();
    const product = await this.product(scope, channel, productId, customerId);
    const variant = product.variants.find((one) => one.id === id);
    if (variant === undefined) throw notFound();
    return { product, variant };
  }

  /** The customer's own digital orders, wherever they were placed. Open while the shop is not. */
  async orders(
    scope: TenantContext,
    customerId: string,
    cursor: string | undefined,
  ): Promise<DigitalShopOrderList> {
    const rows = await this.deps.repository.orders(scope, customerId, { cursor, limit: PAGE + 1 });
    const page = rows.slice(0, PAGE);
    const last = page.at(-1);
    return {
      items: page.map(orderView),
      nextCursor: rows.length > PAGE && last !== undefined ? `${last.createdAt}|${last.id}` : null,
    };
  }

  async order(scope: TenantContext, customerId: string, id: string) {
    const [row] = await this.deps.repository.orders(scope, customerId, { id, limit: 1 });
    if (row === undefined) throw notFound();
    const [codes, hand] = await Promise.all([
      this.deps.repository.codes(scope, row.lineId, this.deps.clock.now()),
      this.deps.repository.handDelivery(scope, id),
    ]);
    const policy = digitalVariantSchema.shape.policy.safeParse(row.policy);
    return {
      order: orderView(row),
      latestPaymentId: row.latestPaymentId,
      codes: codes.map((allocationId) => ({ allocationId })),
      handDelivered: hand !== null,
      terms: policy.success ? policy.data.termsFa : '',
    };
  }

  /** What an operator handed over, to its owner alone. Every reading is audited. */
  async revealDelivery(
    scope: TenantContext,
    actor: ActorContext,
    customerId: string,
    orderId: string,
  ): Promise<{ readonly text: string }> {
    const [row] = await this.deps.repository.orders(scope, customerId, { id: orderId, limit: 1 });
    if (row === undefined) throw notFound();
    return this.deps.uow.run(scope, async (tx) => {
      const hand = await this.deps.repository.handDelivery(scope, orderId, tx);
      if (hand === null) throw notFound();
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: 'digital_delivery.reveal',
          entityType: 'DigitalManualStep',
          entityId: hand.stepId,
          before: null,
          after: { orderId },
          result: 'SUCCESS',
        },
        tx,
      );
      return {
        text: this.deps.cipher.decrypt(hand, {
          purpose: 'digital_order.delivery',
          tenantId: requireTenantId(scope),
          entityId: hand.stepId,
        }),
      };
    });
  }
}

function sellable(
  row: ShopVariantRow,
  channel: SalesChannel,
  now: Date,
  tierId: string | null,
  rate: FxQuote | null,
  compare = false,
): DigitalShopVariant[] {
  const parsed = digitalVariantSchema.safeParse(row.variant);
  if (!parsed.success) return [];
  const variant = parsed.data;
  const plan = digitalCheckoutPlan(variant.fulfillmentPlan);
  const sale = digitalSaleTerms(variant, tierId, now, rate);
  if (plan === null || sale === null) return [];
  const price: DigitalShopPrice | null =
    channel === 'EXTERNAL_WEB'
      ? { kind: 'MONEY', money: sale.price }
      : sale.fixedStars === null
        ? null
        : { kind: 'STARS', stars: sale.fixedStars };
  if (price === null) return [];
  const { startsAt, endsAt } = variant.availability;
  if (
    (startsAt !== null && now.getTime() < Date.parse(startsAt)) ||
    (endsAt !== null && now.getTime() >= Date.parse(endsAt))
  ) {
    return [];
  }
  let form: DigitalShopVariant['form'] = null;
  if (variant.form !== null) {
    const fields = digitalFormFieldsSchema.safeParse(row.form?.fields);
    // A form that cannot be shown cannot be answered, so the item cannot be ordered.
    if (!fields.success) return [];
    form = { ...variant.form, fields: fields.data };
  }
  const maxQuantity = planUsesStock(plan)
    ? Math.min(variant.maxQuantity, row.stock)
    : variant.maxQuantity;
  return [
    {
      id: variant.id,
      title: variant.titleFa,
      revision: variant.revision,
      region: variant.region,
      denomination: variant.denomination,
      durationDays: variant.durationDays,
      price,
      ...(compare && channel === 'EXTERNAL_WEB' && sale.comparison
        ? { retailComparison: sale.comparison }
        : {}),
      minQuantity: sale.minQuantity ?? variant.minQuantity,
      maxQuantity,
      available: maxQuantity >= (sale.minQuantity ?? variant.minQuantity),
      instant: plan.strategy === 'INVENTORY',
      terms: variant.policy.termsFa,
      termsTextHash: digitalTermsTextHash(variant.policy.termsFa, sale),
      ...(channel === 'TELEGRAM_BOT' && sale.pricing ? { priceBound: true as const } : {}),
      ...(sale.tierId === null ? {} : { resellerOffer: true as const }),
      warrantyDays: variant.policy.warrantyDays,
      form,
    },
  ];
}

const figure = (price: DigitalShopPrice) =>
  BigInt(price.kind === 'STARS' ? price.stars : price.money.amountMinor);
function cheaper(a: DigitalShopPrice, b: DigitalShopPrice): number {
  const [left, right] = [figure(a), figure(b)];
  return left < right ? -1 : left > right ? 1 : 0;
}

function orderView(row: ShopOrderRow): DigitalShopOrder {
  return {
    id: row.id,
    code: row.code,
    state: row.state,
    fulfillment: row.fulfillment,
    refunded: row.refunded,
    productTitle: row.productTitle,
    variantTitle: row.variantTitle,
    quantity: row.quantity,
    channel: row.channel,
    price:
      row.starsAmount === null
        ? {
            kind: 'MONEY',
            money: { amountMinor: row.totalMinor.toString(), currency: row.currency as never },
          }
        : { kind: 'STARS', stars: row.starsAmount.toString() },
    createdAt: row.createdAt,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}
