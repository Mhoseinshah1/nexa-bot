import {
  ADDON_QUANTITY_STEP,
  addonRateListSchema,
  digitalAdminOrderDetailSchema,
  digitalAdminOrderPageSchema,
  digitalCatalogPageSchema,
  digitalInventoryListResponseSchema,
  digitalManualDetailSchema,
  digitalManualListSchema,
  digitalOrderRefundSchema,
  digitalPaymentPageSchema,
  digitalReceiptPageSchema,
  digitalRefundRequestListSchema,
  digitalRouteListSchema,
  FUNNEL_STAGES,
  campaignLinkListSchema,
  growthReportSchema,
  growthSettingsSchema,
  luckyWheelAttentionPageSchema,
  luckyWheelConfigSchema,
  luckyWheelEconomicsSchema,
  digitalSupplierCatalogSchema,
  digitalSupplierPurchasePageSchema,
  DEFAULT_MINIAPP_DESIGN,
  miniAppAppearanceSchema,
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
  descriptionFa: 'توضیح نمونهٔ محصول برای خریدار.',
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
  { state: 'PAID', fulfillment: 'AWAITING_DELIVERY' },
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
const SECRETS: Readonly<Record<string, readonly string[]>> = {
  TELEGRAM_STARS: [],
  MANUAL_TRANSFER: [],
  WALLET: [],
  TONPAYS_V2: ['API_KEY', 'WEBHOOK_SECRET'],
  NOWPAYMENTS: ['API_KEY', 'WEBHOOK_SECRET'],
  CENTRALPAY: ['API_KEY', 'VERIFY_KEY'],
};
/** One method on the settings page. Off and unkeyed unless `ready`. */
const route = (provider: string, ready: boolean, config: object = {}) => {
  const secrets = SECRETS[provider] ?? ['API_KEY'];
  const stars = provider === 'TELEGRAM_STARS';
  const segment = provider.toLowerCase();
  return {
    provider,
    channels: stars ? ['TELEGRAM_BOT', 'TELEGRAM_MINIAPP'] : ['EXTERNAL_WEB'],
    enabled: ready,
    needsCorrection: false,
    missing: ready
      ? []
      : [...secrets, ...(provider === 'MANUAL_TRANSFER' ? ['RECEIVING_ACCOUNT'] : [])],
    secrets: secrets.map((secret) => ({
      secret,
      required: true,
      setAt: ready ? ago(4000) : null,
    })),
    callbackUrl:
      ready && secrets.length > 0
        ? `https://panel.example.test/payments/webhook/digital/${segment}/${uuid(1)}`
        : null,
    lastCheck: ready && secrets.length > 0 ? { result: 'OK', at: ago(90) } : null,
    config,
    latePaymentPolicy: stars ? 'NATIVE_REFUND' : 'REVIEW',
    settings: ready ? digitalSettings : null,
  };
};
/** What a digital payment and its receipt both say about their order. */
const subject = (index: number) => ({
  orderId: ORDERS[index]!.id,
  orderCode: ORDERS[index]!.code,
  productTitle: index % 2 === 0 ? 'کارت بازی نمونه' : 'اشتراک نمونه',
  orderAmount: { amountMinor: '900000', currency: 'IRT' },
  customer: {
    id: uuid(700 + index),
    telegramUserId: String(910_000_000 + index),
    name: index === 3 ? null : `خریدار نمونه ${String(index + 1)}`,
  },
  method: ['TELEGRAM_STARS', 'MANUAL_TRANSFER', 'TONPAYS_V2', 'NOWPAYMENTS'][index],
  state: ['CONFIRMED', 'CONFIRMED', 'UNKNOWN', 'PENDING'][index],
  fulfillment: ORDERS[index]!.fulfillment,
});
const manualStep = (index: number, state: string) => ({
  id: index === 0 ? SWEEP_ID : uuid(540 + index),
  state,
  strategy: index === 1 ? 'INVENTORY_THEN_MANUAL' : 'MANUAL',
  deadline: ago(index === 2 ? 60 : -900 + index * 60),
  leaseVersion: state === 'QUEUED' ? 0 : 1,
  leaseExpiresAt: state === 'CLAIMED' ? ago(-25) : null,
  mine: state === 'CLAIMED',
  noIntentOutcome: null,
  intent: state === 'RECONCILING' ? { id: uuid(560), state: 'UNCERTAIN' } : null,
  orderId: ORDERS[1]!.id,
  orderCode: ORDERS[1]!.code,
  productTitle: 'اشتراک نمونه',
  variantTitle: 'یک‌ماهه',
  quantity: 1,
  paidAt: ago(200 + index * 60),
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
  fixture('/virtual-services/suppliers', digitalSupplierCatalogSchema, {
    suppliers: [],
    mappings: [],
  }),
  fixture('/virtual-services/supplier-purchases', digitalSupplierPurchasePageSchema, {
    items: [],
    nextCursor: null,
  }),
  fixture('/miniapp-appearance/:id', miniAppAppearanceSchema, {
    version: 3,
    design: DEFAULT_MINIAPP_DESIGN,
    images: { banner: null, vpn: null, digital: null },
  }),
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
    items: ORDERS.map((order, index) => ({
      ...order,
      lineTitle:
        index === 3 ? null : `کارت بازی نمونه · کارت ${String(index % 2 === 0 ? 10 : 25)} واحدی`,
      total: { amountMinor: index % 2 === 0 ? '900000' : '2100000', currency: 'IRT' },
      customer: {
        id: uuid(700 + index),
        telegramUserId: String(5551234567 + index),
        username: index === 1 ? null : `user_${String(index)}`,
      },
      restricted: [],
    })),
    nextCursor: null,
    totals: {
      AWAITING_DELIVERY: 1,
      PARTIALLY_DELIVERED: 0,
      DELIVERED: 1,
      REFUND_REQUESTED: 1,
      UNRECORDED: 1,
    },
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
  fixture('/virtual-services/orders/:id/refund', digitalOrderRefundSchema, {
    orderId: SWEEP_ID,
    fulfillment: 'DELIVERED',
    method: 'MANUAL_TRANSFER',
    channel: 'EXTERNAL_MANUAL',
    amountMinor: '900000',
    currency: 'IRT',
    refund: null,
  }),
  fixture('/virtual-services/deliveries', digitalManualListSchema, {
    items: ['QUEUED', 'CLAIMED', 'RECONCILING'].map((state, index) => manualStep(index, state)),
    nextCursor: null,
    totals: {
      QUEUED: 1,
      CLAIMED: 1,
      EXECUTING: 0,
      RECONCILING: 1,
      DELIVERED: 12,
      REFUND_REQUESTED: 0,
      REFUNDED: 1,
    },
  }),
  fixture('/virtual-services/deliveries/:stepId', digitalManualDetailSchema, {
    ...manualStep(0, 'CLAIMED'),
    instructionsFa: 'اشتراک را روی حساب خریدار فعال کنید و نتیجه را همین‌جا بنویسید.',
    publicInputs: { region: 'نمونه' },
    privateInputs: null,
    hasPrivateInputs: true,
    delivered: null,
    history: [
      {
        version: 1,
        operator: 'اپراتور نمونه',
        state: 'ACTIVE',
        startedAt: ago(15),
        endedAt: null,
        reason: null,
      },
    ],
  }),
  fixture('/virtual-services/refund-requests', digitalRefundRequestListSchema, {
    items: ['REQUESTED', 'DECLINED'].map((state, index) => ({
      id: uuid(580 + index),
      orderId: ORDERS[index]!.id,
      orderCode: ORDERS[index]!.code,
      productTitle: 'کارت بازی نمونه',
      reason: 'کد روی حساب من فعال نشد.',
      state,
      createdAt: ago(120 + index * 900),
      decidedAt: index === 0 ? null : ago(700),
      decidedBy: index === 0 ? null : 'مدیر نمونه',
      decisionNote: index === 0 ? null : 'کد پیش از درخواست فعال شده بود.',
    })),
    nextCursor: null,
  }),
  fixture('/virtual-services/payment-settings', digitalRouteListSchema, {
    purpose: 'DIGITAL_PURCHASE',
    businessDomain: 'DIGITAL',
    salesEnabled: true,
    routes: [
      route('TELEGRAM_STARS', true),
      route('MANUAL_TRANSFER', false),
      route('TONPAYS', false),
      route('TONPAYS_TELEGRAM', false),
      route('TONPAYS_V2', true, { displayName: 'پرداخت آنلاین' }),
      route('NOWPAYMENTS', false),
      route('CENTRALPAY', false),
      route('TETRAPAY', false),
      route('RIALIT', false),
      route('CUSTOM', false),
      route('WALLET', true),
    ],
  }),
  fixture('/virtual-services/payments', digitalPaymentPageSchema, {
    businessDomain: 'DIGITAL',
    items: ORDERS.map((order, index) => ({
      id: uuid(500 + index),
      code: `DP${String(index + 1)}7K2MQ`,
      ...subject(index),
      amount: {
        amountMinor: '900000',
        currency: 'IRT',
      },
      paidLate: index === 2,
      receipts: index === 1 ? 1 : 0,
      createdAt: order.createdAt,
    })),
    nextCursor: null,
  }),
  fixture('/virtual-services/payment-receipts', digitalReceiptPageSchema, {
    businessDomain: 'DIGITAL',
    items: [
      {
        id: uuid(520),
        paymentId: uuid(501),
        paymentCode: 'DP27K2MQ',
        kind: 'PHOTO',
        ...subject(1),
        createdAt: ago(300),
      },
    ],
    nextCursor: null,
  }),
  fixture('/growth/settings', growthSettingsSchema, {
    retentionDays: 90,
    funnelEnabled: true,
    attributionEnabled: true,
    attributionWindowHours: 72,
    recoveryEnabled: false,
    recoveryMaxMessages: null,
    recoveryPerDays: null,
    rules: [],
    version: 3,
    funnelCollectingSince: ago(60_000),
    attributionCollectingSince: ago(60_000),
  }),
  fixture('/growth/links', campaignLinkListSchema, {
    links: [
      {
        id: uuid(620),
        botInstanceId: uuid(2),
        name: 'کمپین نمونهٔ پاییز',
        active: true,
        createdAt: ago(40_000),
        telegramUrl: 'https://t.me/sample_bot?start=c_sample',
        miniAppUrl: null,
      },
    ],
  }),
  fixture('/growth/report', growthReportSchema, {
    funnel: {
      from: ago(43_200),
      to: ago(0),
      collectingSince: ago(60_000),
      stages: FUNNEL_STAGES.map((stage, index) => ({
        stage,
        customers: 420 - index * 45,
        orders: index < 3 ? null : 440 - index * 45,
      })),
    },
    campaigns: {
      model: 'LAST_TOUCH',
      windowHours: 72,
      collectingSince: ago(60_000),
      incremental: 'NOT_MEASURED',
      links: [
        {
          linkId: uuid(620),
          name: 'کمپین نمونهٔ پاییز',
          visitors: 180,
          buyers: 24,
          orders: 31,
          revenue: [{ amountMinor: '18600000', currency: 'IRT' }],
          refundedOrders: 1,
        },
      ],
    },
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
