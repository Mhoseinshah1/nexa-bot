import {
  CUSTOMER_PURCHASE_ROUTES,
  DIGITAL_SUBSCRIPTION_ROUTES,
  PROFIT_ROUTES,
  WELCOME_MESSAGE_ROUTES,
  customerPurchasesPageSchema,
  customerPurchasesReportSchema,
  digitalSubscriptionListSchema,
  expensePageSchema,
  profitReportSchema,
  welcomeMessageStateSchema,
} from '@nexa/contracts';
import { SHOT_NOW, ago, fixture, type ShotFixture } from '../fixture.ts';

/** Profit and running costs, customers' purchases, digital periods and the /start message. */

const DAY = 1_440;
const ID = '01a05e35-c9ad-7e93-bef3-1ed9b55292c8';
const id = (n: number) => `01a05e35-c9ad-7e93-bef3-1ed9b5529${String(300 + n)}`;
const side = {
  start: ago(7 * DAY),
  end: ago(-DAY / 2),
  effectiveEnd: SHOT_NOW,
  startLocal: '1405/06/09',
  endLocalInclusive: '1405/06/15',
};
const PERIOD = {
  range: 'LAST_7_DAYS',
  timezone: 'Asia/Tehran',
  calendar: 'jalali',
  granularity: 'DAY',
  current: side,
  previous: side,
  lengthsDiffer: false,
  generatedAt: SHOT_NOW,
};
const DAYS = [9, 10, 11, 12, 13, 14, 15].map((day, index) => ({
  index,
  label: `1405/06/${String(day).padStart(2, '0')}`,
}));

const lines = (orders: number, net: number, cost: number, without = 0, expenses = 0) => ({
  orders,
  listed: String(net + 40_000 * orders),
  discounts: String(40_000 * orders),
  refunds: '0',
  netRevenue: String(net),
  revenueWithoutCost: String(without),
  directCost: String(cost),
  gatewayFees: '0',
  commission: '0',
  rewards: '0',
  grossProfit: String(net - without - cost),
  expenses: String(expenses),
  operatingProfit: String(net - without - cost - expenses),
});
const VPN = lines(31, 6_200_000, 2_900_000, 400_000);
const DIGITAL = lines(9, 5_400_000, 3_600_000);
const NETS = [1_450_000, 1_900_000, 1_250_000, 2_300_000, 1_700_000, 1_350_000, 1_650_000];

export const COVERAGE_E: readonly ShotFixture[] = [
  fixture(PROFIT_ROUTES.report, profitReportSchema, {
    period: PERIOD,
    granularity: 'DAY',
    section: 'ALL',
    currency: 'IRT',
    currencies: ['IRT'],
    totals: lines(40, 11_600_000, 6_500_000, 400_000, 1_200_000),
    quality: {
      actual: 9,
      estimated: 28,
      missing: 3,
      estimatedCost: '4100000',
      ordersWithoutFee: 2,
    },
    sharedCosts: null,
    unclassifiedCredit: '150000',
    buckets: DAYS.map((day) => ({
      ...day,
      start: side.start,
      end: side.end,
      lines: lines(6, NETS[day.index] ?? 0, 900_000, 0, day.index === 3 ? 1_200_000 : 0),
    })),
    sections: [
      { section: 'VPN', lines: VPN },
      { section: 'DIGITAL', lines: DIGITAL },
    ],
    products: [
      {
        key: 'v',
        section: 'VPN',
        title: 'سه‌ماهه 150 گیگ',
        category: 'ویژه',
        lines: VPN,
        missing: 3,
      },
      {
        key: 'd',
        section: 'DIGITAL',
        title: 'هوش مصنوعی · یک‌ماهه',
        category: 'هوش مصنوعی',
        lines: DIGITAL,
        missing: 0,
      },
    ],
    categories: [{ key: 'c', section: 'VPN', title: 'ویژه', lines: VPN, missing: 3 }],
  }),
  fixture(PROFIT_ROUTES.expenses, expensePageSchema, {
    period: PERIOD,
    items: (
      [
        ['اجاره سرور آلمان', 'INFRASTRUCTURE', 'VPN', '800000'],
        ['تبلیغ در کانال', 'ADVERTISING', 'SHARED', '400000'],
      ] as const
    ).map(([title, category, scope, amountMinor], n) => ({
      id: id(n),
      title,
      category,
      scope,
      amountMinor,
      currency: 'IRT',
      incurredAt: ago((n + 1) * DAY),
      recordedAt: ago(DAY),
      recordedBy: 'owner',
      voided: null,
    })),
    nextCursor: null,
    totals: [
      {
        currency: 'IRT',
        count: 2,
        amountMinor: '1200000',
        byCategory: [
          { category: 'INFRASTRUCTURE', amountMinor: '800000' },
          { category: 'ADVERTISING', amountMinor: '400000' },
        ],
      },
    ],
  }),
  fixture(CUSTOMER_PURCHASE_ROUTES.report, customerPurchasesReportSchema, {
    period: PERIOD,
    granularity: 'DAY',
    currency: 'IRT',
    currencies: ['IRT'],
    buyers: { total: 24, vpnOnly: 15, digitalOnly: 4, both: 5 },
    orders: 40,
    netMinor: '11600000',
    averageMinor: '483333',
    buckets: DAYS.map((day) => ({
      ...day,
      net: { VPN: String((NETS[day.index] ?? 0) - 700_000), DIGITAL: '700000' },
    })),
    top: (
      [
        ['مینا راد', 5, 1_400_000, 1_780_000],
        ['آرش کیانی', 4, 1_600_000, 0],
        ['لیلا صادقی', 2, 0, 890_000],
      ] as const
    ).map(([name, orders, vpn, digital], n) => ({
      customerId: id(10 + n),
      name,
      username: null,
      orders,
      vpnMinor: String(vpn),
      digitalMinor: String(digital),
      netMinor: String(vpn + digital),
    })),
  }),
  fixture(CUSTOMER_PURCHASE_ROUTES.customer(ID), customerPurchasesPageSchema, {
    items: (
      [
        ['DIGITAL', 'هوش مصنوعی · یک‌ماهه', '890000', 'AB12CD34'],
        ['VPN', 'سه‌ماهه 150 گیگ', '420000', 'EF56GH78'],
      ] as const
    ).map(([section, title, paidMinor, code], n) => ({
      orderId: id(20 + n),
      code,
      section,
      title,
      quantity: 1,
      settledAt: ago((n + 1) * DAY),
      currency: 'IRT',
      paidMinor,
      refundedMinor: '0',
    })),
    nextCursor: null,
    totals: [
      { section: 'VPN', currency: 'IRT', orders: 1, paidMinor: '420000', refundedMinor: '0' },
      { section: 'DIGITAL', currency: 'IRT', orders: 1, paidMinor: '890000', refundedMinor: '0' },
    ].map((row) => ({ ...row, lastAt: ago(DAY) })),
    withheld: [],
  }),
  fixture(DIGITAL_SUBSCRIPTION_ROUTES.list, digitalSubscriptionListSchema, {
    items: (
      [
        ['مینا راد', 'ENDING', -28, 2],
        ['لیلا صادقی', 'ACTIVE', -5, 25],
      ] as const
    ).map(([name, state, from, to], n) => ({
      orderId: id(30 + n),
      orderCode: n === 0 ? 'AB12CD34' : 'JK90LM12',
      customer: { id: id(10 + n), name },
      variantId: id(40),
      productTitle: 'هوش مصنوعی',
      variantTitle: 'یک‌ماهه',
      quantity: 1,
      durationDays: 30,
      periodStart: 'DELIVERY',
      deliveredAt: ago(-from * DAY),
      startsAt: ago(-from * DAY),
      endsAt: ago(-to * DAY),
      state,
      reminders: true,
    })),
    nextCursor: null,
    totals: { PENDING: 0, ACTIVE: 1, ENDING: 1, ENDED: 0, CANCELLED: 0 },
  }),
  fixture(WELCOME_MESSAGE_ROUTES.state, welcomeMessageStateSchema, {
    enabled: false,
    image: null,
    messages: [
      {
        key: 'bot.start.welcome',
        text: 'سلام مینا، به فروشگاه خوش آمدید.',
        length: 33,
        fits: true,
      },
      { key: 'bot.start.welcome_back', text: 'مینا، خوش برگشتید.', length: 18, fits: true },
    ],
    mayTest: true,
  }),
];
