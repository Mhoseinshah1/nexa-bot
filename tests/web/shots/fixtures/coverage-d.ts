import {
  ADDON_QUANTITY_STEP,
  addonRateListSchema,
  digitalAdminOrderDetailSchema,
  digitalAdminOrderPageSchema,
  digitalCatalogPageSchema,
  digitalInventoryListResponseSchema,
  digitalPaymentPageSchema,
  digitalReceiptPageSchema,
  digitalRouteListSchema,
  luckyWheelAttentionPageSchema,
  luckyWheelConfigSchema,
  luckyWheelEconomicsSchema,
  orderCostSchema,
  supportAiPricesResponseSchema,
} from '@nexa/contracts';
import { ago, fixture, type ShotFixture } from '../fixture.ts';

/*
 * The digital catalogue, its orders, stock and payments, the lucky wheel, per-order costs, the
 * custom add-on rates, the assistant's prices and a hosted bot's data export: the reads the
 * sweep still reported as unfixtured. Synthetic values only.
 */
const SWEEP_ID = '01a05e35-c9ad-7e93-bef3-1ed9b55292c8';
const uuid = (n: number) => `01a07000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const passThrough = { parse: (value: unknown) => value };

const category = (n: number, titleFa: string, parentId: string | null = null) => ({
  id: uuid(n),
  createdAt: ago(9000),
  titleFa,
  titleEn: null,
  parentId,
  sortOrder: n,
  depth: parentId === null ? 0 : 1,
});
const product = (n: number, categoryId: string, titleFa: string) => ({
  id: uuid(n),
  createdAt: ago(8000),
  titleFa,
  titleEn: null,
  categoryId,
  sortOrder: n,
  mediaFileIds: [],
});
const variant = (
  n: number,
  productId: string,
  titleFa: string,
  amountMinor: string,
  status: string,
) => ({
  id: uuid(n),
  createdAt: ago(7000),
  titleFa,
  titleEn: null,
  productId,
  durationDays: null,
  denomination: titleFa,
  region: 'نمونه',
  minQuantity: 1,
  maxQuantity: 1,
  price: { amountMinor, currency: 'IRT' },
  fixedStars: '120',
  cost: null,
  form: null,
  availability: { startsAt: null, endsAt: null },
  purchaseLimits: { perCustomer: null },
  policy: { termsFa: 'شرایط نمونه', warrantyDays: null },
  fulfillmentPlan: {
    strategy: 'INVENTORY',
    steps: [{ kind: 'ALLOCATE_INVENTORY' }],
    revealAfter: 'COMPLETION',
  },
  status,
  publishable: true,
  revision: 1,
});

const ORDERS = [
  { state: 'PAID', fulfillment: 'DELIVERED' },
  { state: 'PAID', fulfillment: null },
  { state: 'REFUNDED', fulfillment: 'REFUND_REQUESTED' },
  { state: 'AWAITING_PAYMENT', fulfillment: null },
].map((row, index) => ({
  id: index === 0 ? SWEEP_ID : uuid(300 + index),
  code: `DG${String(index + 1)}7K2MQ`.slice(0, 8),
  ...row,
  createdAt: ago(60 + index * 190),
  settledAt: row.state === 'AWAITING_PAYMENT' ? null : ago(55 + index * 190),
}));

const digitalSettings = {
  enabled: true,
  minAmountMinor: '0',
  maxAmountMinor: '0',
  boundsCurrency: 'IRT',
  customerFeeBps: 0,
  sortOrder: 0,
  pendingLifetimeMinutes: 30,
  receiptRequired: false,
  activateAfterPayments: 0,
  deactivateAfterPayments: 0,
  activateAfterAccountDays: 0,
};
const unbuilt = (provider: string) => ({
  provider,
  channels: [],
  enabled: false,
  needsCorrection: false,
  latePaymentPolicy: 'REVIEW',
  settings: null,
});

const PRIZES = [
  { id: uuid(401), title: 'پوچ', kind: 'NONE', chanceBps: 5000, enabled: true },
  {
    id: uuid(402),
    title: '20,000 تومان اعتبار',
    kind: 'WALLET',
    chanceBps: 3000,
    enabled: true,
    amountMinor: '20000',
    currency: 'IRT',
    dailyQuota: 10,
  },
  {
    id: uuid(403),
    title: '3 روز اضافه',
    kind: 'TIME',
    chanceBps: 1500,
    enabled: true,
    days: 3,
    quota: 100,
  },
  { id: uuid(404), title: '50 امتیاز', kind: 'POINTS', chanceBps: 500, enabled: true, points: 50 },
];
const usage = <T>(nothing: T, limit: T | null = null) => ({
  limit,
  reserved: nothing,
  delivered: nothing,
  released: nothing,
  remaining: limit,
});

export const COVERAGE_D: readonly ShotFixture[] = [
  fixture('/service-addon-rates', addonRateListSchema, {
    rates: [
      {
        id: uuid(1),
        kind: 'TRAFFIC',
        title: 'حجم اضافه',
        active: true,
        panelId: null,
        productId: null,
        unitPriceMinor: '3000',
        currency: 'IRT',
        min: 1,
        max: 200,
        step: ADDON_QUANTITY_STEP,
        version: 2,
        updatedAt: ago(600),
      },
      {
        id: uuid(2),
        kind: 'TIME',
        title: 'روز اضافه',
        active: false,
        panelId: null,
        productId: null,
        unitPriceMinor: '2000',
        currency: 'IRT',
        min: 1,
        max: 90,
        step: ADDON_QUANTITY_STEP,
        version: 1,
        updatedAt: ago(700),
      },
    ],
  }),
  fixture('/support-ai/prices', supportAiPricesResponseSchema, { rows: [] }),
  fixture('/costs/orders/:id', orderCostSchema, {
    orderId: SWEEP_ID,
    status: 'RECORDED',
    capturedAt: ago(120),
    currency: 'IRT',
    lines: [
      {
        component: 'PROVIDER',
        source: 'RULE',
        ruleId: uuid(10),
        basis: 'PER_ORDER',
        unitMinor: '45000',
        currency: 'IRT',
        amountMinor: '45000',
        convertedMinor: '45000',
        fx: null,
      },
    ],
    observations: [],
    effective: [{ component: 'PROVIDER', basis: 'ESTIMATE', convertedMinor: '45000' }],
    movements: {
      listedMinor: '130000',
      discountMinor: '0',
      paidMinor: '130000',
      refundedMinor: '0',
      cashbackMinor: '0',
      commissionMinor: '0',
      customerFeeMinor: '0',
    },
  }),
  fixture('/digital-catalog/categories', digitalCatalogPageSchema, {
    items: [category(100, 'گیفت‌کارت'), category(101, 'بازی', uuid(100)), category(102, 'اشتراک')],
    next: null,
  }),
  fixture('/digital-catalog/products', digitalCatalogPageSchema, {
    items: [product(110, uuid(101), 'کارت بازی نمونه'), product(111, uuid(102), 'اشتراک نمونه')],
    next: null,
  }),
  fixture('/digital-catalog/variants', digitalCatalogPageSchema, {
    items: [
      variant(120, uuid(110), 'کارت 10 واحدی', '900000', 'PUBLISHED'),
      variant(121, uuid(110), 'کارت 25 واحدی', '2100000', 'PUBLISHED'),
      variant(122, uuid(111), 'یک‌ماهه', '450000', 'DRAFT'),
    ],
    next: null,
  }),
  fixture('/digital-catalog/forms', digitalCatalogPageSchema, { items: [], next: null }),
  fixture('/digital-inventory', digitalInventoryListResponseSchema, {
    variants: [
      {
        id: uuid(120),
        productTitle: 'کارت بازی نمونه',
        title: 'کارت 10 واحدی',
        availableCount: 24,
      },
      { id: uuid(121), productTitle: 'کارت بازی نمونه', title: 'کارت 25 واحدی', availableCount: 3 },
      { id: uuid(122), productTitle: 'اشتراک نمونه', title: 'یک‌ماهه', availableCount: 0 },
    ],
  }),
  fixture('/virtual-services/orders', digitalAdminOrderPageSchema, {
    businessDomain: 'DIGITAL',
    items: ORDERS,
    nextCursor: null,
  }),
  fixture('/virtual-services/orders/:id', digitalAdminOrderDetailSchema, {
    businessDomain: 'DIGITAL',
    order: ORDERS[0],
    lines: [
      {
        productTitle: 'کارت بازی نمونه',
        variantTitle: 'کارت 10 واحدی',
        quantity: 1,
        channel: 'TELEGRAM_BOT',
      },
    ],
    uncertainPaymentId: null,
  }),
  fixture('/virtual-services/payment-settings', digitalRouteListSchema, {
    purpose: 'DIGITAL_PURCHASE',
    businessDomain: 'DIGITAL',
    salesEnabled: true,
    routes: [
      {
        provider: 'TELEGRAM_STARS',
        channels: ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP'],
        enabled: true,
        needsCorrection: false,
        latePaymentPolicy: 'NATIVE_REFUND',
        settings: digitalSettings,
      },
      ...['MANUAL_TRANSFER', 'TONPAYS', 'NOWPAYMENTS', 'WALLET'].map(unbuilt),
    ],
  }),
  fixture('/virtual-services/payments', digitalPaymentPageSchema, {
    businessDomain: 'DIGITAL',
    items: ORDERS.map((order, index) => ({
      id: uuid(500 + index),
      orderId: order.id,
      method: 'GATEWAY',
      state: ['CONFIRMED', 'CONFIRMED', 'CONFIRMED', 'PENDING'][index],
      provider: 'TELEGRAM_STARS',
      amount: { amountMinor: '900000', currency: 'IRT' },
      createdAt: order.createdAt,
    })),
    nextCursor: null,
  }),
  fixture('/virtual-services/payment-receipts', digitalReceiptPageSchema, {
    businessDomain: 'DIGITAL',
    items: [{ id: uuid(520), paymentId: uuid(500), kind: 'PHOTO', createdAt: ago(300) }],
    nextCursor: null,
  }),
  fixture('/lucky-wheel', luckyWheelConfigSchema, {
    enabled: false,
    audience: 'ADMINS_ONLY',
    showPrizePreview: true,
    showPoints: false,
    version: 6,
    draft: PRIZES,
    disabledKinds: [],
    published: PRIZES,
    publishedVersion: 2,
    animationMs: 2500,
    budget: null,
  }),
  fixture('/lucky-wheel/attention', luckyWheelAttentionPageSchema, { items: [], nextCursor: null }),
  fixture('/lucky-wheel/economics', luckyWheelEconomicsSchema, {
    dayStart: ago(480),
    monthStart: ago(20_000),
    currency: 'IRT',
    today: usage('0'),
    month: usage('0'),
    unvaluedThisMonth: 0,
    prizes: [],
    paused: [],
  }),
  // The client reads this one through a shape-only parser; no zod schema exists for it.
  fixture('/data-exports', passThrough, {
    exports: [
      {
        id: uuid(600),
        state: 'READY',
        requestedAt: ago(200),
        requestedByHost: false,
        readyAt: ago(190),
        expiresAt: ago(-1200),
        bytes: 4_830_000,
        failureCode: null,
        downloadable: true,
      },
    ],
  }),
];
