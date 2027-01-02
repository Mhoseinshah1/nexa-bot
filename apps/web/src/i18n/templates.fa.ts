import type { PlaceholderType, TemplateKey } from '@nexa/contracts';

/**
 * The Persian names and descriptions of the bot's message templates — Web Admin chrome.
 *
 * The contract catalogue (`packages/contracts/src/templates.ts`) describes each key in
 * English, for the people who write code against it. An operator editing a message needs
 * something else: what the message is called, where the bot sends it, and what each
 * `{token}` in it stands for. That is presentation, so it lives here, beside the rest of
 * the web catalogue, and the frozen contract is not touched to hold it.
 *
 * Nothing here is customer-facing and nothing here is rendered into a message: the
 * DEFAULT BODIES are in `@nexa/i18n` and a tenant's own wording is in its override. This
 * file only explains those bodies to the person editing them. It never renames a token —
 * a placeholder is still `{amount}` in every body; `مبلغ` is only the helper beside it.
 *
 * Every entry is OPTIONAL at the type level, deliberately. A package that adds a template
 * key without a Persian name here still builds and the screen still works: the key falls
 * back to its catalogue description (`template-copy.ts`). What stops that fallback from
 * becoming permanent is `tests/unit/template-copy.test.ts`, which names every catalogue
 * key and every token with no Persian entry, so the package that added one is the one
 * that fails.
 *
 * Checked by `scripts/check-i18n-keys.mjs` as a catalogue file: it is one of the two web
 * files allowed to contain Persian.
 */

/** `[name, description]`: what the operator calls the message, and where the bot uses it. */
export type TemplateCopyEntry = readonly [name: string, description: string];

/** A section of the template screen, and the key prefixes that belong to it. */
export interface TemplateGroupDefinition {
  readonly id: string;
  readonly label: string;
  /**
   * Key prefixes, matched by the LONGEST prefix across every group, so the order of the
   * list decides only the order on screen, never which group a key lands in.
   */
  readonly prefixes: readonly string[];
}

/** The sections, in the order the screen shows them. */
export const TEMPLATE_GROUPS_FA: readonly TemplateGroupDefinition[] = [
  {
    id: 'start',
    label: 'شروع، منوی اصلی و دستورها',
    prefixes: ['bot.start.', 'bot.menu.', 'bot.command.', 'bot.help'],
  },
  {
    id: 'general',
    label: 'پیام‌های عمومی، خطا و مسدودی',
    prefixes: [
      'bot.ping.',
      'error.',
      'bot.unknown_command',
      'bot.callback.',
      'bot.request_unavailable',
      'bot.blocked',
      'bot.account.unblocked',
    ],
  },
  { id: 'channels', label: 'عضویت اجباری در کانال', prefixes: ['bot.channels.'] },
  { id: 'terms', label: 'قوانین و مقررات', prefixes: ['bot.terms.'] },
  // R10 D5: the /start captcha for new customers.
  { id: 'captcha', label: 'سؤال امنیتی شروع (کپچا)', prefixes: ['bot.captcha.'] },
  {
    id: 'catalog',
    label: 'فروشگاه، سفارش و پیش‌فاکتور',
    prefixes: ['bot.catalog.', 'bot.order.', 'bot.pricing.', 'bot.reseller.savings_'],
  },
  { id: 'username', label: 'انتخاب یوزرنیم سرویس', prefixes: ['bot.username.'] },
  { id: 'discount', label: 'کد تخفیف', prefixes: ['bot.discount.'] },
  { id: 'lucky_wheel', label: 'گردونه شانس', prefixes: ['bot.wheel.'] },
  { id: 'digital_shop', label: 'فروشگاه خدمات مجازی', prefixes: ['bot.shop.'] },
  { id: 'trial', label: 'سرویس آزمایشی', prefixes: ['bot.trial.'] },
  { id: 'appearance', label: 'ظاهر ربات و ایموجی سفارشی', prefixes: ['bot.appearance.'] },
  { id: 'custom_service', label: 'سرویس دلخواه', prefixes: ['bot.custom_service.'] },
  { id: 'wallet', label: 'کیف پول و شارژ', prefixes: ['bot.wallet.'] },
  {
    id: 'payment',
    label: 'پرداخت کارت‌به‌کارت و رسید',
    prefixes: ['bot.payment.', 'bot.refund.'],
  },
  // R11 B7: the customer's own-contact phone verification a payment route may require.
  { id: 'phone', label: 'تأیید شماره تلفن', prefixes: ['bot.phone.'] },
  {
    id: 'gateway',
    label: 'درگاه آنلاین و تلگرام استارز',
    prefixes: [
      'bot.payment.gateway_',
      'bot.payment.stars_',
      'bot.payment.route_name_',
      'bot.payment.checkout_in_progress',
    ],
  },
  { id: 'services', label: 'سرویس‌های من', prefixes: ['bot.service.'] },
  {
    id: 'delivery',
    label: 'تحویل سرویس و آموزش اتصال',
    prefixes: [
      'bot.service.delivered',
      'bot.service.tutorial_button',
      'bot.service.connected_',
      'bot.service.problem_button',
      'bot.tutorial.',
    ],
  },
  { id: 'apps', label: 'دانلود برنامه و آموزش اتصال', prefixes: ['bot.apps.'] },
  {
    id: 'reminders',
    label: 'یادآورهای خودکار: انقضا، حجم، موجودی و پرداخت',
    prefixes: [
      'bot.service.expiry_',
      'bot.service.expired',
      'bot.service.usage_',
      // WP-A9: the other automated reminders, beside the ones they are configured with.
      'bot.wallet.low_balance',
      'bot.digital.',
      'bot.payment.pending_reminder',
      'bot.order.pending_reminder',
      // W10: the owner's purchase-recovery messages.
      'bot.recovery.',
      'bot.digital_recovery.',
      // Round N, package D: the reseller monthly minimum.
      'bot.reseller.minimum_',
      // Round 11, C2: told once when the expiry sweep suspends a reseller.
      'bot.reseller.expired',
      // Round 11 B6: the customer's switch for expiry / volume reminders.
      'bot.reminders.',
    ],
  },
  { id: 'transfer', label: 'انتقال سرویس', prefixes: ['bot.service.transfer_'] },
  {
    id: 'extra_devices',
    label: 'افزایش تعداد کاربر / دستگاه',
    prefixes: ['bot.service.add_devices_button', 'bot.service.devices_'],
  },
  {
    id: 'location_change',
    label: 'تغییر لوکیشن سرویس',
    prefixes: ['bot.service.change_location_button', 'bot.service.location_'],
  },
  {
    id: 'refund_request',
    label: 'درخواست بازگشت وجه (مشتری)',
    prefixes: ['bot.service.refund_request_'],
  },
  { id: 'referral', label: 'معرفی دوستان و هدیهٔ عضویت', prefixes: ['bot.referral.'] },
  { id: 'support', label: 'پشتیبانی و پرسش‌های متداول', prefixes: ['bot.faq.', 'bot.support.'] },
  { id: 'tickets', label: 'تیکت‌های پشتیبانی (مشتری)', prefixes: ['bot.ticket.'] },
  // R10 D2: what an owner-defined main-menu button answers with.
  { id: 'custom_button', label: 'دکمه‌های دلخواه منوی اصلی', prefixes: ['bot.custom_button.'] },
  // Phase A2: a direct message an operator sends from the customer's page.
  { id: 'direct_message', label: 'پیام مستقیم به مشتری', prefixes: ['bot.direct_message.'] },
  // Phase E3: the incident / maintenance notice.
  { id: 'incidents', label: 'اطلاع‌رسانی رخداد و نگهداری', prefixes: ['bot.incident.'] },
  // Round N: the wrapper every broadcast is sent in.
  {
    id: 'broadcast',
    label: 'ارسال همگانی و پیام‌های تبلیغاتی',
    prefixes: ['bot.broadcast.', 'bot.marketing.'],
  },
  // PR-2: «درخواست نمایندگی».
  {
    id: 'reseller_request',
    label: 'درخواست نمایندگی',
    prefixes: ['bot.reseller_request.', 'ops.reseller_request.'],
  },
  // Reseller-phase PR-6: the reseller's dedicated bot.
  {
    id: 'hosted_bot',
    label: 'ربات اختصاصی نماینده',
    prefixes: ['bot.hosted_bot.'],
  },
  // PR-4: «پنل نماینده».
  { id: 'reseller_web', label: 'پنل وب نماینده', prefixes: ['bot.reseller_web.'] },
  {
    id: 'admin',
    label: 'مدیریت در تلگرام — عمومی',
    prefixes: ['bot.menu.admin', 'bot.admin.'],
  },
  {
    id: 'admin_receipts',
    label: 'مدیریت در تلگرام — بررسی رسیدها',
    prefixes: [
      'bot.admin.receipt',
      'bot.admin.operation_',
      'bot.admin.approve',
      'bot.admin.reject',
      'bot.admin.credit',
      'bot.admin.block',
    ],
  },
  {
    id: 'admin_services',
    label: 'مدیریت در تلگرام — سرویس‌ها',
    prefixes: ['bot.admin.service'],
  },
  {
    id: 'admin_reminders',
    label: 'مدیریت در تلگرام — تنظیم یادآورها',
    prefixes: ['bot.admin.reminder'],
  },
  {
    id: 'admin_panels',
    label: 'مدیریت در تلگرام — پنل‌ها و یوزرنیم',
    prefixes: ['bot.admin.panel_', 'bot.admin.panels_', 'bot.admin.username_'],
  },
  {
    id: 'admin_customers',
    label: 'مدیریت در تلگرام — مشتری‌ها',
    prefixes: ['bot.admin.customer'],
  },
  {
    id: 'admin_catalog',
    label: 'مدیریت در تلگرام — دسته‌بندی‌ها',
    prefixes: ['bot.admin.categor', 'bot.admin.product_'],
  },
  {
    id: 'admin_admins',
    label: 'مدیریت در تلگرام — ادمین‌ها',
    prefixes: [
      'bot.admin.section',
      'bot.admin.admin',
      'bot.admin.revoke',
      'bot.admin.linked',
      'bot.admin.roles_set',
      'bot.admin.role_web_only',
      'bot.admin.usage',
      'bot.admin.refused',
    ],
  },
  {
    id: 'admin_refund_requests',
    label: 'مدیریت در تلگرام — درخواست‌های بازگشت وجه',
    prefixes: ['bot.admin.refund_request_'],
  },
  {
    id: 'ops',
    label: 'اعلان‌های گروه عملیات',
    prefixes: ['ops.notification.'],
  },
  {
    id: 'ops_financial',
    label: 'گزارش‌های مالی گروه لاگ',
    prefixes: ['ops.financial.'],
  },
  {
    id: 'ops_digital',
    label: 'گزارش‌های خدمات مجازی گروه لاگ',
    prefixes: ['ops.digital.'],
  },
  // WP-A4: what Nexa itself says in the operations log group it manages.
  {
    id: 'ops_group',
    label: 'گروه گزارش‌های مدیریتی — اتصال و تاپیک‌ها',
    prefixes: ['ops.group.'],
  },
  {
    id: 'ops_support',
    label: 'اعلان تیکت‌ها به پشتیبانی',
    prefixes: ['ops.support.'],
  },
  // Round 4 PR-D: the log types the owner reviewed one by one (Appendix L).
  {
    id: 'ops_log',
    label: 'گزارش‌های گروه مدیریتی — نوع‌های گزارش',
    prefixes: ['ops.log.'],
  },
];

/** Where a key no group claims is shown. Nothing registered today lands here. */
export const TEMPLATE_OTHER_GROUP_FA: TemplateGroupDefinition = {
  id: 'other',
  label: 'سایر متن‌ها',
  prefixes: [],
};

/** What each placeholder TYPE means to somebody typing a sample value. */
export const PLACEHOLDER_TYPE_LABELS_FA: Readonly<Record<PlaceholderType, string>> = {
  STRING: 'متن',
  NUMBER: 'عدد',
  MONEY: 'مبلغ با واحد پول',
  DATETIME: 'تاریخ و زمان',
  DATE: 'تاریخ',
  TIME: 'ساعت',
  DURATION_DAYS: 'مدت به روز (صفر یعنی نامحدود)',
  BYTES: 'حجم',
  TRAFFIC_LIMIT: 'سقف حجم (صفر یعنی نامحدود)',
};

/**
 * One Persian label per distinct placeholder TOKEN.
 *
 * Keyed by the token exactly as the catalogue declares it, and the token is never
 * translated: the label is the helper shown beside `{token}`, not a replacement for it.
 * Where one token means different things in different messages, the general meaning is
 * here and the specific one is in `PLACEHOLDER_LABEL_OVERRIDES_FA` below.
 */
export const PLACEHOLDER_LABELS_FA: Readonly<Record<string, string>> = {
  variant: 'نوع محصول',
  unit: 'قیمت هر عدد',
  terms: 'شرایط خرید',
  target: 'محل دریافت جایزه',
  progress: 'مرحلهٔ تحویل',
  reward: 'مقدار جایزه',
  purchase: 'مبلغ خرید',
  // Phase 4 PR-1: the bot's start link an unlinked Business customer is sent.
  botLink: 'لینک شروع ربات',
  // Phase 4 PR-3: the customer's own subscription link the support AI sends.
  link: 'لینک اشتراک',
  plan: 'نام طرح خریداری‌شده',
  validity: 'مدت اعتبار خرید',
  // Track 3 §2: a panel's connection-file caption variables.
  volume_total: 'حجم کل',
  volume_used: 'حجم مصرف‌شده',
  volume_left: 'حجم باقی‌مانده',
  expires_at_jalali: 'تاریخ انقضا (شمسی)',
  days_left: 'روزهای باقی‌مانده',
  platform: 'سکوی فایل',
  file_name: 'نام فایل',
  sub_link: 'لینک اشتراک',
  support: 'پشتیبانی',
  // UX Batch 01 item 4: the connection file caption's facts.
  remaining_volume: 'حجم باقی‌مانده',
  service_name: 'نام سرویس خریداری‌شده',
  subscription_url: 'لینک اشتراک مشتری',
  total_volume: 'حجم کل',
  used_volume: 'حجم مصرف‌شده',
  achievedSales: 'فروش نماینده در این ماه',
  addedTrafficBytes: 'حجم افزوده‌شده',
  adminId: 'شناسهٔ مدیر تصمیم‌گیرنده',
  amount: 'مبلغ',
  answer: 'پاسخ',
  // R10 D5: the two numbers of the captcha's sum.
  first: 'عدد اول سؤال',
  second: 'عدد دوم سؤال',
  words: 'عدد به حروف فارسی',
  app: 'نام برنامه (با نماد، اگر تعیین شده باشد)',
  at: 'زمان',
  expiredAt: 'زمان پایان مهلت پرداخت',
  approvedAt: 'زمان تأیید و واریز',
  automatic: 'نشانهٔ روشن بودن انتخاب خودکار',
  availableAt: 'زمان مجاز بعدی',
  balance: 'موجودی کیف پول',
  body: 'متن',
  botInstanceId: 'شناسهٔ ربات',
  bytes: 'مقدار حجم',
  cap: 'سقف ظرفیت پنل',
  caption: 'توضیح فایل',
  bankName: 'نام بانک کارت مقصد',
  cardName: 'نام صاحب کارت مقصد',
  cardNumber: 'شماره کارت مقصد',
  maskedCard: 'کارت ثبت‌شده (پوشیده)',
  reasons: 'دلیل‌های ردشدن (اعلام تون پی)',
  cashback: 'مبلغ کش‌بک',
  cashbackLine: 'خط کش‌بک',
  category: 'نام دسته',
  cause: 'علت',
  channel: 'مقصد بازگشت وجه',
  checkedAt: 'زمان آخرین بررسی',
  code: 'کد',
  commissionPercent: 'درصد پورسانت',
  commissionScope: 'اینکه پورسانت فقط برای اولین خرید است یا همهٔ خریدها',
  commissionReceivedTotal: 'مجموع پورسانت دریافتی',
  closesAt: 'پایان مهلت ارسال فیش',
  content: 'محتوای این بخش',
  connectionAge: 'مدت گذشته از آخرین اتصال',
  conversation: 'آخرین پیام‌های گفتگو',
  cooldownHours: 'فاصلهٔ مجاز (ساعت)',
  correlationId: 'شناسهٔ پیگیری',
  count: 'تعداد',
  // PR-5: the reseller's daily digest, one line per service.
  list: 'فهرست',
  creditedAmount: 'مبلغ واریزشده به کیف پول',
  current: 'مقدار فعلی',
  currentLimit: 'تعداد کاربر / دستگاه مجاز فعلی',
  currentLocation: 'لوکیشن فعلی سرویس',
  custom: 'نشانهٔ روشن بودن انتخاب دلخواه',
  customBlock: 'بخش سرویس دلخواه',
  customTemplate: 'نشانهٔ انتخاب الگوی سفارشی',
  customer: 'مشتری (شناسهٔ تلگرام)',
  customerGroup: 'گروه کاربری',
  days: 'روزهای باقی‌مانده',
  delivery: 'وضعیت تحویل لینک',
  description: 'توضیح کوتاه برنامه',
  destination: 'اطلاعات حساب مقصد',
  details: 'جزئیات رخداد',
  devicesBlock: 'بخش افزایش کاربر / دستگاه',
  discount: 'مبلغ تخفیف',
  discountLine: 'خط تخفیف',
  displayName: 'نام نمایشی',
  durationDays: 'مدت (روز)',
  // Round 10, D1: automatic renewal.
  consented: 'مبلغ پذیرفته‌شده هنگام فعال‌سازی',
  leadHours: 'ساعت پیش از انقضا',
  emoji: 'ایموجی',
  evidence: 'مبنای تأیید',
  expired: 'وضعیت اعلان پایان اعتبار',
  expiresAt: 'زمان انقضا',
  // PR-6: the dedicated bot's activation link and fee notice.
  bot: 'نام کاربری ربات',
  url: 'لینک',
  deadline: 'مهلت',
  // NEXA-OWNER-BATCH-1 PR-3: the automatic deletion.
  deleteAt: 'زمان حذف خودکار',
  deleteCause: 'علت حذف خودکار',
  deleteDays: 'تعداد روز پیش از حذف',
  expiry: 'وضعیت یادآور انقضا',
  failed: 'تعداد فرمت‌های ناموفق',
  failure: 'نوع خطا',
  featuresBlock: 'بخش ویژگی‌ها',
  fee: 'کارمزد',
  finalPercent: 'آستانهٔ پایانی مصرف (درصد)',
  firstDays: 'یادآور اول انقضا (روز)',
  firstPercent: 'آستانهٔ اول مصرف (درصد)',
  firstSeen: 'زمان اولین فعالیت',
  firstSeenAt: 'زمان نخستین رخداد',
  fromLocation: 'لوکیشن مبدأ',
  gift: 'مبلغ هدیه',
  giftBlock: 'بخش هدیهٔ عضویت',
  guide: 'متن آموزش اتصال برنامه',
  hours: 'مدت به ساعت',
  health: 'وضعیت سلامت',
  history: 'تعداد عملیات ثبت‌شده',
  id: 'شناسه',
  label: 'نام نمایشی',
  lastSeen: 'آخرین فعالیت',
  lastSeenAt: 'زمان این رخداد',
  limit: 'سقف تعداد',
  lines: 'فهرست خط‌به‌خط',
  location: 'لوکیشن',
  locationChangeBlock: 'بخش تغییر لوکیشن',
  locationRemaining: 'خط تغییر لوکیشن باقی‌مانده',
  locationsBlock: 'بخش لوکیشن‌ها',
  max: 'حداکثر تعداد نویسه',
  step: 'همیشه ۱ (برای متن‌های قدیمی)',
  maxBytes: 'حداکثر حجم فایل',
  marker: 'نشانگر وضعیت سرویس (خودکار)',
  maximum: 'حداکثر مبلغ',
  message: 'متن رخداد',
  method: 'روش پرداخت',
  min: 'حداقل تعداد نویسه',
  minimum: 'حداقل مبلغ',
  minimumOrder: 'حداقل مبلغ خریدی که پورسانت دارد',
  minutes: 'مهلت (دقیقه)',
  points: 'امتیاز باشگاه',
  name: 'نام',
  noExpiry: 'خط بدون تاریخ انقضا',
  note: 'یادداشت',
  notice: 'اطلاعیهٔ کارت سرویس',
  nowDate: 'تاریخ امروز (هنگام نمایش)',
  nowTime: 'ساعت فعلی (هنگام نمایش)',
  number: 'شماره',
  occurrences: 'تعداد تکرار',
  olderLine: 'خط پیام‌های قدیمی‌تر',
  operation: 'نوع عملیات',
  order: 'سفارش',
  orderId: 'شناسهٔ سفارش',
  orderCode: 'کد سفارش',
  outcome: 'نتیجه',
  page: 'شمارهٔ صفحه',
  pages: 'تعداد صفحه‌ها',
  paidInvoiceCount: 'تعداد پرداخت‌های موفق',
  panel: 'نام پنل',
  payable: 'مبلغ قابل پرداخت',
  providerFee: 'کارمزد سمت درگاه',
  ways: 'تعداد راه‌های پرداخت',
  paymentId: 'شناسهٔ پرداخت',
  percent: 'درصد',
  phoneState: 'وضعیت شمارهٔ تلفن',
  prefix: 'پیشوند',
  prefixRandom: 'نشانهٔ انتخاب پیشوند + تصادفی',
  preview: 'نمونهٔ یوزرنیم',
  price: 'قیمت',
  pricePerDay: 'قیمت هر روز',
  pricePerGb: 'قیمت هر گیگابایت',
  principal: 'مبلغ اصلی',
  product: 'محصول',
  productName: 'نام محصول',
  productTitle: 'عنوان محصول',
  products: 'تعداد محصولات',
  quantity: 'تعداد',
  provider: 'نوع پنل',
  providerFinalAmount: 'مبلغ نهایی گزارش‌شده توسط درگاه',
  // R9 C1: the gateway's own figures for an under/overpaid invoice, diagnostic only.
  remainingAmount: 'مابقی اعلام‌شدهٔ درگاه',
  remainderInvoiceId: 'شناسهٔ فاکتور مابقی',
  creditAmount: 'مبلغ اعلام‌شدهٔ وب‌هوک درگاه',
  invoicedAmount: 'مبلغ درخواستی Nexa از درگاه',
  providerInvoiceId: 'شناسهٔ فاکتور درگاه',
  query: 'عبارت جست‌وجو',
  question: 'پرسش',
  random: 'نشانهٔ انتخاب تصادفی',
  reason: 'دلیل',
  recipientId: 'شناسهٔ تلگرام گیرنده',
  recipientName: 'نام گیرنده',
  reference: 'کد پیگیری پرداخت',
  referralCode: 'کد معرف',
  referralCount: 'تعداد زیرمجموعه‌ها',
  referralLink: 'لینک دعوت',
  referredCount: 'تعداد دعوت‌شدگان',
  referredPercent: 'سهم دعوت‌شونده (درصد)',
  referredPurchaseCount: 'تعداد خریدهای زیرمجموعه‌ها',
  referredPurchaseTotal: 'مجموع خرید زیرمجموعه‌ها',
  referrerPercent: 'سهم معرف (درصد)',
  refundAmount: 'مبلغ بازگشتی',
  refundId: 'شناسهٔ بازگشت وجه',
  registeredAt: 'زمان عضویت',
  remaining: 'مبلغ قابل بازگشت باقی‌مانده',
  remainingPercent: 'درصد حجم باقی‌مانده',
  remainingSales: 'مبلغ باقی‌مانده تا حداقل فروش',
  remainingDays: 'روزهای باقی‌مانده',
  remainingTraffic: 'حجم باقی‌مانده',
  requestId: 'شناسهٔ درخواست',
  requestedAt: 'زمان ثبت درخواست',
  requestedBy: 'درخواست‌کننده',
  reservations: 'تعداد رزروها',
  roles: 'نقش‌ها',
  rows: 'ردیف‌های فهرست',
  reviewUntil: 'پایان مهلت بررسی درگاه',
  rotateHint: 'راهنمای تغییر لینک',
  route: 'درگاه',
  secondDays: 'یادآور دوم انقضا (روز)',
  secondPercent: 'آستانهٔ دوم مصرف (درصد)',
  seconds: 'زمان انتظار (ثانیه)',
  service: 'نام سرویس',
  serviceCount: 'تعداد سرویس‌ها',
  serviceId: 'شناسهٔ سرویس',
  serviceLocation: 'موقعیت سرویس',
  serviceUsername: 'نام کاربری سرویس',
  services: 'تعداد سرویس‌ها',
  setting: 'کلید تنظیم',
  severity: 'شدت',
  shortfall: 'مبلغ کمبود',
  shown: 'تعداد نمایش‌داده‌شده',
  stars: 'تعداد استارز',
  state: 'وضعیت سرویس',
  status: 'وضعیت',
  subscriptionUrl: 'لینک اشتراک',
  phrase: 'کلمات اتصال',
  subtotal: 'قیمت پیش از تخفیف',
  syncedAt: 'زمان آخرین همگام‌سازی',
  targetLimit: 'تعداد مجاز پس از افزایش',
  telegram: 'اتصال تلگرام',
  telegramId: 'شناسهٔ عددی تلگرام',
  transferAmount: 'مبلغ دقیق واریز (فقط ارقام)',
  amountRial: 'مبلغ قابل واریز به ریال (ارقام فارسی)',
  finalRial: 'مبلغ نهایی فاکتور به ریال',
  paidRial: 'مبلغ دریافتی به ریال',
  remainingRial: 'مبلغ باقی‌مانده به ریال',
  attemptsLeft: 'تعداد تلاش باقی‌مانده',
  amountToman: 'همان مبلغ به تومان (ارقام فارسی)',
  cardGrouped: 'شماره کارت مقصد، چهاررقم‌چهاررقم',
  expiresTime: 'ساعت پایان مهلت واریز',
  firstName: 'نام کوچک مشتری',
  weekday: 'نام روز هفته',
  nearestExpiry: 'نزدیک‌ترین انقضا',
  date: 'تاریخ امروز (شمسی)',
  time: 'ساعت (به وقت تهران)',
  telegramIdRandom: 'نشانهٔ انتخاب شناسهٔ تلگرام + تصادفی',
  template: 'الگو',
  tenantId: 'شناسهٔ مستأجر',
  text: 'متن پیام',
  threshold: 'مبلغ آستانه',
  timePrice: 'قیمت زمان',
  toLocation: 'لوکیشن مقصد',
  title: 'عنوان',
  topic: 'نام تاپیک',
  total: 'مبلغ کل',
  traffic: 'حجم',
  totalTraffic: 'کل حجم',
  renewedTraffic: 'حجم خریداری‌شده در تمدید',
  totalTrafficBytes: 'کل حجم',
  trafficBytes: 'حجم',
  trafficLimit: 'سقف حجم',
  unitPrice: 'قیمت هر واحد',
  usage: 'وضعیت یادآور مصرف',
  usagePercent: 'درصد مصرف',
  usedTraffic: 'حجم مصرف‌شده',
  usedTrafficBytes: 'حجم مصرف‌شده',
  username: 'نام کاربری تلگرام',
  usernameAutomatic: 'نشانهٔ روشن بودن یوزرنیم خودکار',
  usernameCustom: 'نشانهٔ روشن بودن یوزرنیم دلخواه',
  usernamePrefix: 'پیشوند یوزرنیم',
  usernameTemplate: 'الگوی یوزرنیم',
  value: 'مقدار',
  visibility: 'نمایش به مشتری',
  volume: 'حجم',
  volumeBytes: 'حجم',
  minGb: 'کمترین حجم مجاز (گیگابایت)',
  maxGb: 'بیشترین حجم مجاز (گیگابایت)',
  minDays: 'کمترین مدت مجاز (روز)',
  maxDays: 'بیشترین مدت مجاز (روز)',
  volumePrice: 'قیمت حجم',
  walletAfter: 'موجودی کیف پول پس از واریز',
  walletBalance: 'موجودی کیف پول',
  walletBefore: 'موجودی کیف پول پیش از واریز',
  // --- FIX-04 opsevents: the payment-link failure message's facts. ---
  gateway: 'درگاه پرداخت',
  telegramUserId: 'شناسهٔ عددی تلگرام کاربر',
  trackingCode: 'کد پیگیری پرداخت',
  providerOrderId: 'شناسهٔ سفارش نزد درگاه',
  phase: 'مرحلهٔ خطا',
  causeNoLink: 'علت: لینک پرداخت برنگشت',
  causeMalformedLink: 'علت: لینک پرداخت نامعتبر',
  causeNoCard: 'علت: کارت مقصد برنگشت',
  causeBadRequest: 'علت: درخواست پذیرفته نشد',
  causeUnauthorized: 'علت: احراز هویت رد شد (401)',
  causeForbidden: 'علت: دسترسی رد شد (403)',
  causeConfiguration: 'علت: تنظیمات درگاه',
  causeRateLimited: 'علت: محدودیت تعداد درخواست (429)',
  causeProviderError: 'علت: خطای سمت درگاه (5xx)',
  causeBadResponse: 'علت: پاسخ ناخوانا',
  causeTimeout: 'علت: پایان مهلت پاسخ',
  causeUnreachable: 'علت: عدم اتصال به درگاه',
  causeUnknown: 'علت: نتیجهٔ نامشخص',
  httpStatus: 'وضعیت HTTP درگاه',
  retryable: 'نشانهٔ «تلاش بعدی ممکن است موفق شود»',
  notRetryable: 'نشانهٔ «تا رفع مشکل موفق نمی‌شود»',
  finalState: 'وضعیت نهایی تلاش',
  unknownState: 'وضعیت نامشخص تلاش',
  eventId: 'شناسهٔ رخداد',
  // --- end FIX-04 opsevents ---
  // --- Round 4 PR-D: the operations log group's tokens ---
  heading: 'عنوان پیام',
  technical: 'خط فنی کوتاه',
  retry: 'آیا تلاش دوباره کمک می‌کند',
  impact: 'برای مشتری چه شد',
  balanceBefore: 'موجودی کیف پول پیش از عملیات',
  balanceAfter: 'موجودی کیف پول پس از عملیات',
  serviceCode: 'کد سرویس',
  adminName: 'نام ادمین',
  ticketNumber: 'شمارهٔ تیکت',
  warrantyUntil: 'پایان ضمانت',
  requestNumber: 'شمارهٔ درخواست نمایندگی',
  servicesCount: 'تعداد سرویس‌های مشتری',
  totalPaid: 'مجموع پرداختی مشتری',
  qa: 'سؤال‌ها با پاسخ‌ها',
  tierName: 'نام سطح نمایندگی',
  index: 'شمارهٔ سؤال',
  answers: 'سؤال‌ها و پاسخ‌ها',
  tier: 'نام سطح نمایندگی',
  snippet: 'دو خط اول پیام مشتری',
  kindTitle: 'پرداخت برای چه بود',
  fiatEquivalent: 'معادل دلاری',
  cryptoRequested: 'مبلغ ارزی درخواستی',
  cryptoPaid: 'مبلغ ارزی پرداخت‌شده',
  cryptoReceived: 'مبلغ ارزی دریافتی نهایی',
  providerStatus: 'وضعیت پرداخت نزد درگاه',
  walletAddress: 'آدرس کیف پول درگاه',
  providerPaymentId: 'شناسهٔ پرداخت نزد درگاه',
  adminUsername: 'یوزرنیم ادمین',
  adminTelegramId: 'شناسهٔ تلگرام ادمین',
  referrerName: 'نام معرف',
  referrerUsername: 'یوزرنیم معرف',
  referrerTelegramId: 'شناسهٔ تلگرام معرف',
  referrerPhone: 'شمارهٔ معرف',
  buyerName: 'نام خریدار',
  buyerUsername: 'یوزرنیم خریدار',
  buyerTelegramId: 'شناسهٔ تلگرام خریدار',
  buyerPhone: 'شمارهٔ خریدار',
  orderTotal: 'مبلغ سفارش',
  refereeName: 'نام زیرمجموعه',
  refereeUsername: 'یوزرنیم زیرمجموعه',
  refereeTelegramId: 'شناسهٔ تلگرام زیرمجموعه',
  refereeBefore: 'موجودی زیرمجموعه پیش از هدیه',
  refereeAfter: 'موجودی زیرمجموعه پس از هدیه',
  batchLabel: 'نام دستهٔ کارت هدیه',
  codeLast4: 'چهار حرف آخر کد کارت هدیه',
  codeCount: 'تعداد کدهای دسته',
  faceTotal: 'جمع ارزش اسمی کدهای دسته',
  referrerBefore: 'موجودی معرف پیش از واریز',
  referrerAfter: 'موجودی معرف پس از واریز',
  badges: 'برچسب‌های عنوان (اولین خرید، نماینده)',
  source: 'منبع درخواست (ربات یا مینی‌اپ)',
  firstPurchase: 'خرید اول کاربر (فقط برای نخستین خرید پرداخت‌شدهٔ او)',
  phone: 'شمارهٔ تأییدشدهٔ مشتری',
  duration: 'مدت',
  panelName: 'نام پنل',
  listPrice: 'قیمت محصول پیش از تخفیف',
  resellerPrice: 'قیمت ویژهٔ نماینده',
  saved: 'مبلغ صرفه‌جویی',
  usedBytes: 'حجم مصرف‌شده',
  limitBefore: 'حجم کل پیش از عملیات',
  expiresBefore: 'انقضای پیشین',
  expiresAfter: 'انقضای جدید',
  addedBytes: 'حجم اضافه‌شده',
  limitAfter: 'حجم کل پس از عملیات',
  addedDays: 'روزهای اضافه‌شده',
  byWhom: 'درخواست از طرف',
  // R8 A3/A4.
  cancelledBy: 'لغوکننده',
  rejectReasons: 'دلیل رد رسید',
  customerNotified: 'اطلاع به کاربر',
  recipients: 'تعداد کاربران شارژشده',
  skipped: 'تعداد ردشده',
  rotations: 'تعداد تغییر لینک در ۳۰ روز',
  blockType: 'نوع مسدودی',
  until: 'مدت مسدودی',
  targetUsername: 'یوزرنیم ادمین',
  targetName: 'نام ادمین',
  targetTelegramId: 'شناسهٔ تلگرام ادمین',
  rolesBefore: 'نقش‌های پیشین',
  rolesAfter: 'نقش‌های جدید',
  permissions: 'تعداد مجوزها',
  actorName: 'انجام‌دهنده',
  tierBefore: 'سطح پیشین',
  tierAfter: 'سطح جدید',
  remainingBytes: 'حجم باقی‌مانده',
  remainingTime: 'زمان باقی‌مانده',
  lastConnection: 'آخرین اتصال',
  users: 'تعداد کاربران',
  since: 'از چه زمانی',
  salesNote: 'وضعیت فروش',
  downtime: 'مدت قطعی',
  day: 'روز گزارش',
  sales: 'فروش کل',
  newPurchases: 'خریدهای جدید',
  firstPurchases: 'خریدهای اول',
  renewals: 'تعداد تمدیدها',
  newCustomers: 'کاربران جدید',
  trials: 'تعداد تست‌ها',
  salesChange: 'تغییر نسبت به دیروز',
  activeCustomers: 'کاربران فعال',
  activeServices: 'سرویس‌های فعال',
  bestHour: 'بهترین ساعت فروش',
  errors: 'تعداد خطاها',
  failedPayments: 'پرداخت‌های ناموفق',
  openTickets: 'تیکت‌های باز',
  cleanup: 'خط پاکسازی خودکار',
  newOrdersSum: 'جمع خریدهای جدید',
  renewalsSum: 'جمع تمدیدها',
  trafficCount: 'تعداد خرید حجم اضافه',
  trafficSum: 'جمع حجم اضافه',
  timeCount: 'تعداد خرید زمان اضافه',
  timeSum: 'جمع زمان اضافه',
  gross: 'درآمد ناخالص',
  refundsCount: 'تعداد بازگشت وجه',
  refundsSum: 'جمع بازگشت وجه',
  commissionCount: 'تعداد پورسانت',
  commissionSum: 'جمع پورسانت',
  giftSum: 'جمع هدیهٔ شارژ',
  net: 'درآمد خالص',
  otherCount: 'تعداد سایر خریدها',
  otherSum: 'جمع سایر خریدها',
  methods: 'تفکیک روش پرداخت',
  panelsBlock: 'بخش پنل‌ها',
  resellersBlock: 'بخش نماینده‌ها',
  topResellers: 'برترین نمایندگان امروز (حداکثر پنج نفر؛ بدون فروش نماینده حذف می‌شود)',
  customersWithService: 'تعداد مشتری دارای سرویس فعال',
  customersWithoutService: 'تعداد مشتری بدون سرویس فعال',
  fileName: 'نام فایل بکاپ',
  size: 'اندازهٔ فایل',
  nextAt: 'زمان بکاپ بعدی',
  checksum: 'اثر انگشت SHA-256',
};

/**
 * The same token, meaning something narrower in one message.
 *
 * `{username}` is a customer's Telegram handle in the financial log, a service's account
 * name in an order summary and an administrator's sign-in name in the admin roster; one
 * label for all three would be wrong in two of them.
 */
export const PLACEHOLDER_LABEL_OVERRIDES_FA: Partial<
  Record<TemplateKey, Readonly<Record<string, string>>>
> = {
  'bot.wheel.menu': {
    status: 'وضعیت نوبت چرخش',
    points: 'خط موجودی امتیاز باشگاه',
    preview: 'فهرست احتمال جوایز',
  },
  'bot.wheel.odds': {
    rows: 'عنوان هر جایزه و درصد احتمال واقعی آن',
    note: 'توضیح ظرفیت جوایز پلن',
    page: 'شمارهٔ صفحه',
  },
  'bot.wheel.wait': {
    hours: 'ساعت باقی‌مانده تا نوبت بعد',
    minutes: 'دقیقهٔ باقی‌مانده تا نوبت بعد',
  },
  'bot.wheel.result': {
    title: 'عنوان جایزه',
    details: 'مقدار یا مشخصات جایزه',
    status: 'وضعیت تحویل',
    at: 'زمان ثبت چرخش',
  },
  'bot.wheel.plan_details': { volume: 'حجم جایزه', days: 'مدت جایزه' },
  'bot.wheel.delivered': { target: 'جمله‌ای که می‌گوید جایزه کجا رفت' },
  'bot.wheel.delivering': { progress: 'جمله‌ای که مرحلهٔ تحویل را می‌گوید' },
  'bot.wheel.claim': { reward: 'مقدار جایزه' },
  'bot.wheel.leave_warning': { reward: 'مقدار جایزه' },
  'bot.wheel.choose_service': { reward: 'مقدار جایزه' },
  'bot.wheel.confirm_service': {
    reward: 'مقدار جایزه',
    service: 'سرویس انتخاب‌شده و باقی‌ماندهٔ آن',
  },
  'bot.wheel.target_service': { service: 'نام سرویس' },
  'bot.wheel.page': { page: 'شمارهٔ این صفحه', pages: 'تعداد صفحه‌ها' },
  'bot.wheel.left': { amount: 'حجم یا تعداد روز باقی‌مانده' },
  // B1: the product's own description, the one customer-facing text on the pre-invoice.
  'bot.order.preinvoice': { description: 'توضیح محصول برای مشتری' },
  // R10 D4: on the batch-created log, `expiry` is when the batch's codes stop being redeemable.
  'ops.log.gift_card_batch_created': { expiry: 'زمان انقضای کدهای دسته' },
  // PR-6: the dedicated bot's fee notice and activation link.
  'bot.hosted_bot.fee_short': {
    bot: 'نام کاربری ربات اختصاصی',
    fee: 'هزینهٔ ماهانهٔ ربات اختصاصی',
    deadline: 'زمان توقف ربات در صورت پرداخت‌نشدن',
  },
  'bot.hosted_bot.activation_link': {
    bot: 'نام کاربری ربات اختصاصی',
    url: 'لینک یک‌بارمصرف فعال‌سازی',
    expiresAt: 'زمان انقضای لینک',
  },
  // R6 item 4: on the card-to-card invoice the total is what must be TRANSFERRED.
  'bot.payment.transfer_instructions': { total: 'مبلغ قابل پرداخت (اصل + کارمزد)' },
  // R10 B6: on the overpaid screens the rial figure is the amount TonPays returns.
  'bot.payment.gateway_invoice': {
    principal: 'مبلغ خرید یا شارژ، وقتی کارمزدی روی آن آمده است',
    fee: 'کارمزد درگاه فروشگاه',
    providerFee: 'مبلغی که تون‌پیز به فاکتور اضافه می‌کند',
    ways: 'تعداد راه‌های پرداخت همین فاکتور',
  },
  'bot.payment.gateway_card_overpaid': {
    amountRial: 'مبلغ بازگشتی به ریال (ارقام فارسی)',
    amountToman: 'همان مبلغ بازگشتی به تومان (ارقام فارسی)',
  },
  'bot.payment.gateway_card_overpaid_pending': {
    amountRial: 'مبلغ بازگشتی به ریال (ارقام فارسی)',
    amountToman: 'همان مبلغ بازگشتی به تومان (ارقام فارسی)',
  },
  'bot.channels.join_private_button': { number: 'شمارهٔ کانال در فهرست' },
  'bot.terms.required': { title: 'عنوان قوانین', body: 'متن قوانین' },
  'bot.service.delivery_tutorial': { text: 'متن آموزش پنل، همان‌طور که در پنل نوشته شده' },
  'bot.service.file_caption': {
    caption: 'توضیح آمادهٔ پنل برای این فایل',
    username: 'نام کاربری سرویس',
    service_name: 'نام سرویس خریداری‌شده',
    total_volume: 'حجم کل (نامحدود هم نوشته می‌شود)',
    used_volume: 'حجم مصرف‌شده',
    remaining_volume: 'حجم باقی‌مانده',
    expiry: 'تاریخ و ساعت انقضا (به وقت مجموعه)',
    location: 'لوکیشن سرویس',
    status: 'وضعیت سرویس',
    subscription_url: 'لینک اشتراک مشتری',
  },
  'bot.service.connection_files_caption': {
    username: 'نام کاربری سرویس',
    service_name: 'نام سرویس خریداری‌شده',
    product: 'نام محصول',
    volume_total: 'حجم کل (نامحدود هم نوشته می‌شود)',
    volume_used: 'حجم مصرف‌شده',
    volume_left: 'حجم باقی‌مانده',
    expires_at_jalali: 'تاریخ انقضا (شمسی)',
    days_left: 'روزهای باقی‌مانده',
    platform: 'سکوی فایل (نام فایل بدون پسوند)',
    file_name: 'نام فایل',
    sub_link: 'لینک اشتراک',
    support: 'پشتیبانی',
  },
  'bot.terms.updated': { title: 'عنوان قوانین', body: 'متن قوانین' },
  'bot.order.summary': { username: 'نام کاربری سرویس' },
  'bot.order.summary_discounted': { username: 'نام کاربری سرویس' },
  'bot.order.summary_cashback': { username: 'نام کاربری سرویس' },
  'bot.order.summary_discounted_cashback': { username: 'نام کاربری سرویس' },
  'bot.admin.receipt': { name: 'نام مشتری', order: 'محصول سفارش' },
  'bot.admin.review_final': {
    name: 'نام مشتری',
    order: 'محصول سفارش',
    total: 'مبلغ پرداخت',
    outcome: 'نتیجهٔ بررسی (یکی از چهار متن نتیجه)',
  },
  'bot.admin.service': { username: 'نام کاربری سرویس روی پنل' },
  'bot.admin.reminder_saved': { value: 'مقدار تازه' },
  'bot.admin.panel_detail': { name: 'نام پنل', status: 'وضعیت پنل' },
  'bot.admin.customer_detail': {
    name: 'نام مشتری',
    status: 'وضعیت مشتری',
    reason: 'دلیل مسدودی',
    lastSeen: 'زمان آخرین فعالیت',
  },
  'bot.admin.customer_status_changed': { status: 'وضعیت مشتری' },
  'bot.admin.category_detail': { name: 'نام دسته', status: 'وضعیت دسته' },
  'bot.admin.category_delete_ask': { name: 'نام دسته' },
  'bot.admin.category_deleted': { name: 'نام دسته' },
  'bot.admin.section': { total: 'تعداد کل ادمین‌ها' },
  'bot.admin.admin_detail': { username: 'نام کاربری ادمین', status: 'وضعیت ادمین' },
  'bot.admin.admin_status_changed': { username: 'نام کاربری ادمین', status: 'وضعیت ادمین' },
  'bot.admin.linked': { username: 'نام کاربری ادمین' },
  'bot.admin.revoked': { username: 'نام کاربری ادمین' },
  'bot.admin.roles_set': { username: 'نام کاربری ادمین' },
  'bot.admin.refund_request_card': { reason: 'دلیل مشتری' },
  'bot.discount.applied': { code: 'کد تخفیف' },
  'bot.faq.item': { number: 'شمارهٔ پرسش' },
  'bot.order.preinvoice_locations': { lines: 'فهرست لوکیشن‌ها' },
  'bot.order.preinvoice_features': { lines: 'فهرست ویژگی‌ها' },
  'bot.service.addon_option': { title: 'نام بسته' },
  'bot.service.devices_choice': {
    remaining: 'تعداد کاربر قابل افزودن',
    unitPrice: 'قیمت هر کاربر اضافه',
  },
  'bot.service.addon_ask_traffic': {
    min: 'کمترین مقدار',
    max: 'بیشترین مقدار',
    step: 'همیشه ۱ (برای متن‌های قدیمی)',
    unitPrice: 'قیمت هر واحد',
  },
  'bot.service.addon_ask_time': {
    min: 'کمترین مقدار',
    max: 'بیشترین مقدار',
    step: 'همیشه ۱ (برای متن‌های قدیمی)',
    unitPrice: 'قیمت هر واحد',
    trafficBytes: 'حجم انتخاب‌شده',
  },
  'bot.service.addon_invalid_traffic': {
    min: 'کمترین مقدار',
    max: 'بیشترین مقدار',
    step: 'همیشه ۱ (برای متن‌های قدیمی)',
    unitPrice: 'قیمت هر واحد',
  },
  'bot.service.addon_invalid_time': {
    min: 'کمترین مقدار',
    max: 'بیشترین مقدار',
    step: 'همیشه ۱ (برای متن‌های قدیمی)',
    unitPrice: 'قیمت هر واحد',
  },
  'bot.service.devices_option': { quantity: 'تعداد کاربر', price: 'قیمت این تعداد' },
  // R10 D5: the captcha's counts are answers and minutes, not money or traffic.
  'bot.captcha.wrong': { remaining: 'تعداد فرصت باقی‌مانده' },
  'bot.captcha.locked': { minutes: 'دقیقه‌های باقی‌مانده تا سؤال تازه' },
  'bot.captcha.option_button': { answer: 'عدد پیشنهادی' },
  'bot.captcha.image_wrong': { remaining: 'تعداد فرصت باقی‌مانده' },
  'bot.captcha.emoji_wrong': { remaining: 'تعداد فرصت باقی‌مانده' },
  'bot.captcha.word_wrong': { remaining: 'تعداد فرصت باقی‌مانده' },
  'bot.order.preinvoice_devices': { unitPrice: 'قیمت هر کاربر اضافه' },
  'bot.service.renew_option_button': { title: 'نام محصول' },
  // R2: the renewal result names the renewed account, not the customer's Telegram username.
  'bot.service.renewed': { username: 'نام کاربری سرویس' },
  // Round N, package D: the minimum is a monthly SALES minimum, and the days run to month end.
  'bot.reseller.minimum_reminder': {
    minimum: 'حداقل فروش ماهانه',
    days: 'روزهای باقی‌مانده تا پایان ماه',
  },
  'bot.reseller.minimum_achieved': { minimum: 'حداقل فروش ماهانه' },
  'bot.service.list': { total: 'تعداد کل سرویس‌ها' },
  'bot.service.list_item_button': {
    username: 'نام کاربری سرویس',
    marker: 'نشانگر وضعیت سرویس (خودکار)',
  },
  'bot.service.card': { lastSeen: 'آخرین اتصال', status: 'وضعیت سرویس' },
  'bot.service.location_remaining': {
    remaining: 'تعداد تغییر لوکیشن باقی‌مانده',
    max: 'سقف تعداد تغییر لوکیشن در بازه',
  },
  'bot.service.remaining_value': { percent: 'درصد باقی‌مانده' },
  'bot.wallet.topup_method_button': { name: 'نام روش پرداخت' },
  'bot.wallet.topup_method_gift_button': { name: 'نام روش پرداخت', percent: 'درصد هدیهٔ شارژ' },
  'bot.referral.gift_block': { total: 'مجموع هدیه' },
  'bot.service.location_option': { location: 'لوکیشن مقصد', price: 'قیمت انتقال' },
  'bot.service.location_option_free': { location: 'لوکیشن مقصد' },
  'bot.ticket.list_item_button': {
    status: 'وضعیت تیکت',
    number: 'شمارهٔ تیکت',
    category: 'موضوع تیکت',
  },
  'bot.ticket.view': { status: 'وضعیت تیکت', number: 'شمارهٔ تیکت', category: 'موضوع تیکت' },
  'bot.ticket.view_older': { count: 'تعداد پیام‌های قدیمی‌تر' },
  'bot.ticket.open_limit': { max: 'حداکثر تیکت باز' },
  'bot.ticket.category_button': { title: 'نام دسته' },
  'bot.ticket.message_prompt': { category: 'موضوع تیکت' },
  'bot.ticket.support_replied': { text: 'متن پاسخ پشتیبانی', category: 'موضوع تیکت' },
  'bot.ticket.ai_open_in_bot': { link: 'لینک ورود به ربات' },
  'bot.ticket.ai_replied': {
    number: 'شمارهٔ تیکت',
    text: 'متن پاسخ هوش مصنوعی',
    category: 'موضوع تیکت',
  },
  'bot.ticket.support_attachment': { number: 'شمارهٔ تیکت', category: 'موضوع تیکت' },
  'bot.direct_message.text': { text: 'متن پیام اپراتور' },
  'bot.direct_message.media': { caption: 'توضیح عکس یا فایل' },
  'bot.custom_button.text': { text: 'متن دکمه' },
  'bot.custom_button.caption': { caption: 'توضیح عکس یا فایل دکمه' },
  'bot.custom_button.link': { text: 'یادداشت اختیاری کنار لینک' },
  'bot.incident.notice': { message: 'پیام اپراتور به مشتری' },
  'ops.support.ticket_opened': { category: 'موضوع تیکت' },
  'ops.support.customer_replied': { category: 'موضوع تیکت' },
  // Round N: the broadcast wrapper and the two mass-action notices.
  'bot.broadcast.message': { message: 'متن پیام همگانی' },
  'bot.wallet.mass_credited': { amount: 'مبلغ شارژ همگانی' },
  'bot.wallet.referral_commission_credited': {
    purchase: 'مبلغ خرید',
    percent: 'درصد پورسانت',
    amount: 'پورسانت واریزشده',
    balance: 'موجودی کیف پول',
  },
  'bot.wallet.admin_credited': {
    amount: 'مبلغ افزوده‌شده',
    balance: 'موجودی جدید',
    reason: 'دلیل (فقط اگر «نمایش دلیل به مشتری» زده شده باشد)',
  },
  'bot.wallet.admin_debited': {
    amount: 'مبلغ کسرشده',
    balance: 'موجودی جدید',
    reason: 'دلیل (فقط اگر «نمایش دلیل به مشتری» زده شده باشد)',
  },
  'bot.service.gift_applied': {
    service: 'نام کاربری سرویس',
    traffic: 'حجم هدیه',
    days: 'زمان هدیه',
  },
};

/**
 * Every registered template, by key: its Persian name and where it is used.
 *
 * Grouped to match `TEMPLATE_GROUPS_FA`. The name is what the screen titles the card
 * with and what a search matches; the description is one sentence an operator can act
 * on. Neither is ever sent to anybody.
 */
export const TEMPLATE_COPY_FA: Partial<Record<TemplateKey, TemplateCopyEntry>> = {
  // --- Lucky wheel ----------------------------------------------------------------
  'bot.wheel.menu': [
    'صفحهٔ گردونه شانس',
    'شرایط شرکت، وضعیت نوبت چرخش و موجودی امتیاز قابل نمایش را به مشتری نشان می‌دهد.',
  ],
  'bot.wheel.odds': [
    'فهرست احتمال جوایز گردونه',
    'عنوان و درصد واقعی ردیف‌های مجموعهٔ منتشرشده را پیش از چرخش نشان می‌دهد.',
  ],
  'bot.wheel.ready': ['آمادگی چرخش گردونه', 'وقتی این حساب اکنون می‌تواند گردونه را بچرخاند.'],
  'bot.wheel.wait': [
    'زمان نوبت بعدی گردونه',
    'ساعت و دقیقهٔ باقی‌مانده تا پایان فاصلهٔ ۲۴ساعته از آخرین چرخش مشتری را نشان می‌دهد.',
  ],
  'bot.wheel.disabled': [
    'توقف چرخش گردونه',
    'گردونه چرخش تازه نمی‌پذیرد و مشتری می‌تواند نتیجه‌های قبلی‌اش را باز کند.',
  ],
  'bot.wheel.paused': [
    'توقف موقت گردونه',
    'وقتی سهمیه یا بودجهٔ یکی از جایزه‌ها پر شده است. چرخشی ثبت نمی‌شود و نوبت مشتری نمی‌سوزد.',
  ],
  'bot.wheel.unpublished': [
    'گردونه در انتظار انتشار جوایز',
    'وقتی هنوز جدول معتبر جوایز منتشر نشده است.',
  ],
  'bot.wheel.table_changed': [
    'تغییر مجموعهٔ جوایز هنگام چرخش',
    'مشتری پیش از چرخش باید گردونه را دوباره باز کند تا جدول جدید را ببیند.',
  ],
  'bot.wheel.points': [
    'نمایش امتیاز باشگاه در گردونه',
    'خط نمایش تعداد امتیاز در موجودی یا جزئیات جایزه.',
  ],
  'bot.wheel.spin_button': [
    'دکمهٔ چرخاندن گردونه',
    'چرخش را با همان مجموعهٔ جوایز نمایش‌داده‌شده درخواست می‌کند.',
  ],
  'bot.wheel.test_button': [
    'دکمهٔ ورود به تست ادمین گردونه',
    'حالت آزمایشی جداگانه را برای ادمین مجاز باز می‌کند.',
  ],
  'bot.wheel.odds_button': [
    'دکمهٔ مشاهدهٔ احتمال‌های گردونه',
    'فهرست جوایز و احتمال‌های واقعی را پیش از چرخش باز می‌کند.',
  ],
  'bot.wheel.back_button': [
    'دکمهٔ برگشت به صفحهٔ گردونه',
    'از نتیجه یا سابقه به صفحهٔ اصلی همان حالت گردونه بازمی‌گردد.',
  ],
  'bot.wheel.next_button': [
    'دکمهٔ صفحهٔ بعد گردونه',
    'صفحهٔ بعدی سابقهٔ جوایز یا فهرست سرویس‌ها را باز می‌کند.',
  ],
  'bot.wheel.previous_button': [
    'دکمهٔ صفحهٔ قبل گردونه',
    'صفحهٔ قبلی سابقهٔ جوایز یا فهرست سرویس‌ها را باز می‌کند.',
  ],
  'bot.wheel.result': [
    'رسید نتیجهٔ واقعی گردونه',
    'عنوان، مقدار و وضعیت تحویل نتیجهٔ واقعی را نشان می‌دهد.',
  ],
  'bot.wheel.no_prize': [
    'نتیجهٔ بدون جایزهٔ گردونه',
    'وقتی قرعه روی ردیف صریح بدون جایزه می‌ایستد.',
  ],
  'bot.wheel.delivered': [
    'تأیید تحویل جایزهٔ گردونه',
    'وقتی تحویل جایزه به نتیجهٔ موفق رسیده است.',
  ],
  'bot.wheel.delivering': [
    'جایزهٔ گردونه در حال تحویل',
    'وقتی جایزه ثبت شده و عملیات تحویل هنوز در جریان است.',
  ],
  'bot.wheel.claim': ['دعوت به انتخاب اشتراک', 'وقتی جایزهٔ حجم یا زمان برده می‌شود.'],
  'bot.wheel.choose_button': ['دکمهٔ انتخاب اشتراک', 'فهرست سرویس‌های مشتری را باز می‌کند.'],
  'bot.wheel.leave_warning': [
    'هشدار از دست رفتن جایزه',
    'پیش از بازگشت به گردونه، وقتی جایزه هنوز دریافت نشده است.',
  ],
  'bot.wheel.forfeit_button': [
    'دکمهٔ صرف‌نظر از جایزه',
    'زیر هشدار بازگشت. جایزهٔ دریافت‌نشده را لغو می‌کند.',
  ],
  'bot.wheel.forfeited': [
    'جایزهٔ صرف‌نظرشده',
    'وقتی پیام قدیمی جایزه‌ای باز شود که مشتری از آن گذشته است.',
  ],
  'bot.wheel.test_mode': [
    'اعلام حالت آزمایشی به ادمین',
    'پیام جداگانه‌ای که فقط ادمین هنگام شروع آزمایش گردونه می‌بیند.',
  ],
  'bot.wheel.choose_service': [
    'راهنمای انتخاب سرویس برای جایزه',
    'از برندهٔ جایزهٔ حجم یا زمان می‌خواهد سرویس مقصد را انتخاب کند.',
  ],
  'bot.wheel.no_service': [
    'جایزهٔ گردونه در انتظار سرویس سازگار',
    'وقتی مشتری فعلاً سرویس سازگار ندارد و جایزه در سابقه برای انتخاب بعدی می‌ماند.',
  ],
  'bot.wheel.needs_attention': [
    'تحویل جایزهٔ گردونه نیازمند پیگیری',
    'وقتی برد ثبت شده و تحویل برای ادامه نیاز به پیگیری دارد.',
  ],
  'bot.wheel.ineligible': [
    'سرویس نامناسب برای دریافت جایزه',
    'وقتی سرویس انتخاب‌شده با شرایط فعلی تحویل جایزه سازگار نیست.',
  ],
  'bot.wheel.plan_details': [
    'نمایش حجم و مدت جایزهٔ گردونه',
    'خط مشخصات جایزهٔ پلن یا جایزه‌ای که هم حجم و هم زمان دارد.',
  ],
  'bot.wheel.spinning': [
    'پیام حین چرخش گردونه',
    'تا پایان انیمیشن زیر تصویر گردونه نمایش داده می‌شود.',
  ],
  'bot.wheel.show_result_button': [
    'دکمهٔ نمایش نتیجهٔ گردونه',
    'نتیجهٔ ثبت‌شده را بدون انتظار برای پایان انیمیشن نشان می‌دهد.',
  ],
  'bot.wheel.other_service_button': [
    'دکمهٔ انتخاب سرویس دیگر برای جایزه',
    'از صفحهٔ تأیید به فهرست سرویس‌ها برمی‌گردد.',
  ],
  'bot.wheel.confirm_button': [
    'دکمهٔ تأیید سرویس گیرندهٔ جایزه',
    'جایزه را به سرویس انتخاب‌شده می‌دهد.',
  ],
  'bot.wheel.confirm_service': [
    'تأیید سرویس گیرندهٔ جایزه',
    'پیش از افزودن حجم یا زمان، سرویس انتخاب‌شده را یک بار دیگر نشان می‌دهد.',
  ],
  'bot.wheel.target_service': [
    'جایزه به سرویس اضافه شد',
    'پس از تحویل قطعی حجم یا زمان به سرویس مشتری.',
  ],
  'bot.wheel.target_wallet': ['جایزه به کیف پول اضافه شد', 'پس از ثبت اعتبار جایزه در کیف پول.'],
  'bot.wheel.target_points': ['امتیاز جایزه اضافه شد', 'پس از ثبت امتیاز باشگاه.'],
  'bot.wheel.target_plan': ['سرویس جایزه ساخته شد', 'پس از ساخت سرویس جایزه و آماده‌شدن لینک آن.'],
  'bot.wheel.progress_queued': ['تحویل جایزه در صف', 'وقتی فعال‌سازی هنوز شروع نشده است.'],
  'bot.wheel.progress_working': [
    'تحویل جایزه در حال انجام',
    'وقتی فعال‌سازی روی سرور در حال انجام است.',
  ],
  'bot.wheel.progress_uncertain': [
    'نتیجهٔ نامعلوم تحویل جایزه',
    'وقتی سرور پاسخ قطعی نداده و وضعیت دوباره بررسی می‌شود.',
  ],
  'bot.wheel.closed': [
    'پیگیری جایزه بسته شد',
    'وقتی پشتیبانی رسیدگی به جایزه را بدون تحویل خودکار تمام کرده است.',
  ],
  'bot.wheel.odds_quota': [
    'توضیح سهمیه و بودجهٔ جوایز',
    'زیر فهرست احتمال‌ها، وقتی جایزه‌ای سهمیه دارد یا برای گردونه بودجه تعیین شده است.',
  ],
  'bot.wheel.page': ['شمارهٔ صفحه در گردونه', 'زیر فهرستی که بیش از یک صفحه دارد.'],
  'bot.wheel.points_won': ['مقدار جایزهٔ امتیاز', 'مقدار امتیازی که در یک چرخش برده شده است.'],
  'bot.wheel.left': [
    'مقدار باقی‌ماندهٔ سرویس',
    'کنار نام هر سرویس در فهرست انتخاب، حجم یا روز باقی‌مانده را می‌گوید.',
  ],

  // --- Start, main menu and commands ------------------------------------------------
  'bot.start.welcome': [
    'خوش‌آمد به مشتری تازه',
    'نخستین پیامی که مشتری پس از اولین شروع ربات می‌بیند.',
  ],
  'bot.start.welcome_back': [
    'خوش‌آمد به مشتری قدیمی',
    'پیام شروع برای مشتری‌ای که پیش‌تر از ربات استفاده کرده است. با متغیرهایی مثل {firstName} و {activeServices} که هنگام ارسال از اطلاعات خود همان مشتری پر می‌شوند.',
  ],
  'bot.command.start': [
    'توضیح دستور /start در فهرست دستورها',
    'متن کوتاهی که تلگرام کنار دستور /start در فهرست دستورهای ربات نشان می‌دهد.',
  ],
  'bot.command.catalog': [
    'توضیح دستور /catalog در فهرست دستورها',
    'متن کوتاه کنار دستور /catalog (خرید سرویس) در فهرست دستورهای تلگرام.',
  ],
  'bot.command.services': [
    'توضیح دستور /services در فهرست دستورها',
    'متن کوتاه کنار دستور /services (سرویس‌های من) در فهرست دستورهای تلگرام.',
  ],
  'bot.command.wallet': [
    'توضیح دستور /wallet در فهرست دستورها',
    'متن کوتاه کنار دستور /wallet (کیف پول) در فهرست دستورهای تلگرام.',
  ],
  'bot.command.help': [
    'توضیح دستور /help در فهرست دستورها',
    'متن کوتاه کنار دستور /help (پشتیبانی و راهنما) در فهرست دستورهای تلگرام.',
  ],
  'bot.command.miniapp': [
    'توضیح دستور /miniapp در فهرست دستورها',
    'متن کوتاه کنار دستور ورود به مینی‌اپ در فهرست دستورهای تلگرام.',
  ],
  'bot.command.paysupport': [
    'توضیح دستور /paysupport در فهرست دستورها',
    'متن کوتاه کنار دستور /paysupport برای پشتیبانی پرداخت؛ تلگرام آن را از ربات‌هایی که با استارز می‌فروشند می‌خواهد.',
  ],
  'bot.command.tickets': [
    'توضیح دستور /tickets در فهرست دستورها',
    'متن کوتاه کنار دستور /tickets (تیکت‌های پشتیبانی) در فهرست دستورهای تلگرام.',
  ],
  // --- Round N close: the promotional opt-out ----------------------------------------
  'bot.command.stop': [
    'توضیح دستور /stop در فهرست دستورها',
    'متن کوتاه کنار دستور /stop (قطع پیام‌های تبلیغاتی) در فهرست دستورهای تلگرام.',
  ],
  'bot.marketing.opted_out': [
    'پاسخ به قطع پیام‌های تبلیغاتی',
    'وقتی مشتری /stop را می‌فرستد یا دکمهٔ قطع را می‌زند؛ می‌گوید فقط پیام‌های تبلیغاتی قطع شد و اطلاع‌رسانی‌های حساب همچنان می‌آید.',
  ],
  'bot.marketing.opted_in': [
    'پاسخ به فعال‌سازی دوبارهٔ پیام‌های تبلیغاتی',
    'وقتی مشتری دکمهٔ دریافت دوبارهٔ پیام‌های تبلیغاتی را می‌زند.',
  ],
  'bot.marketing.opt_out_button': [
    'دکمهٔ قطع پیام‌های تبلیغاتی',
    'روی صفحهٔ پشتیبانی، برای مشتری‌ای که پیام‌های تبلیغاتی را دریافت می‌کند؛ همان کار دستور /stop.',
  ],
  'bot.marketing.opt_in_button': [
    'دکمهٔ دریافت دوبارهٔ پیام‌های تبلیغاتی',
    'زیر پاسخ قطع و روی صفحهٔ پشتیبانی، برای مشتری‌ای که پیام‌های تبلیغاتی را قطع کرده است.',
  ],
  'bot.marketing.unavailable': [
    'پاسخ وقتی قطع پیام‌های تبلیغاتی مجاز نیست',
    'وقتی «اجازه قطع پیام‌های تبلیغاتی توسط مشتری» خاموش است و مشتری /stop را می‌فرستد یا دکمهٔ قدیمی قطع/وصل را می‌زند؛ چیزی تغییر نمی‌کند.',
  ],
  // --- R11 B7: phone verification -----------------------------------------------------
  'bot.phone.verify_button': [
    'دکمهٔ تأیید شماره تلفن',
    'دکمهٔ قدیمی که صفحهٔ ارسال شماره را باز می‌کند؛ دیگر روی صفحهٔ حساب یا صفحه‌های پرداخت کشیده نمی‌شود و فقط دکمه‌ای که از قبل در گفتگو مانده هنوز کار می‌کند.',
  ],
  'bot.phone.prompt': [
    'درخواست ارسال شمارهٔ تلفن',
    'از کاربر می‌خواهد با دکمهٔ پایین صفحه شمارهٔ خود را بفرستد؛ فقط شمارهٔ خود حساب تلگرام پذیرفته می‌شود.',
  ],
  'bot.phone.share_button': [
    'دکمهٔ Share Contact',
    'دکمهٔ صفحه‌کلید پایین («📞 Share Contact») که مخاطب خود کاربر را می‌فرستد. از متن پیش‌فرض خوانده می‌شود و ویرایش آن تغییری نمی‌دهد.',
  ],
  'bot.phone.cancel_button': [
    'دکمهٔ انصراف از تأیید شماره',
    'دکمهٔ صفحه‌کلید پایین که به منوی اصلی برمی‌گردد. از متن پیش‌فرض خوانده می‌شود و ویرایش آن تغییری نمی‌دهد.',
  ],
  'bot.phone.verified': [
    'پاسخ تأیید شماره',
    'وقتی شمارهٔ خود کاربر تأیید شد؛ فقط چهار رقم آخر شماره نشان داده می‌شود.',
  ],
  'bot.phone.not_own': [
    'رد شمارهٔ دیگران',
    'وقتی مخاطب فرستاده‌شده شمارهٔ خود کاربر نیست یا بازارسال شده است؛ چیزی ثبت نمی‌شود.',
  ],
  'bot.phone.invalid': [
    'رد شمارهٔ نامعتبر',
    'وقتی شمارهٔ فرستاده‌شده قابل ثبت نیست؛ چیزی ثبت نمی‌شود.',
  ],
  'bot.phone.unavailable': [
    'تأیید شماره خاموش است',
    'وقتی «تأیید شماره تلفن کاربران» خاموش است و کاربر مخاطب می‌فرستد یا دکمهٔ قدیمی را می‌زند.',
  ],
  'bot.phone.cancelled': [
    'انصراف از تأیید شماره',
    'وقتی کاربر دکمهٔ انصراف را می‌زند؛ منوی اصلی برمی‌گردد.',
  ],
  'bot.payment.phone_required': [
    'روش پرداخت فقط برای شمارهٔ تأییدشده',
    'دیگر فرستاده نمی‌شود: ربات و مینی‌اپ به‌جای آن «نیاز درگاه به تأیید شماره» را نشان می‌دهند.',
  ],
  // --- NEXA v095 PR-4: the bot-wide phone gate, the gateway rule, the allowed numbers -----
  'bot.phone.required': [
    'تأیید شمارهٔ اجباری',
    'وقتی «تأیید شماره تلفن کاربران» روشن است و کاربر نه شمارهٔ تأییدشده دارد و نه معافیت؛ تا تأیید نکند ربات کار دیگری انجام نمی‌دهد. دکمهٔ «📞 Share Contact» زیر آن است.',
  ],
  'bot.phone.gateway_required': [
    'نیاز درگاه به تأیید شماره',
    'وقتی کاربر بدون شمارهٔ تأییدشده درگاهی را انتخاب می‌کند که «برای پرداخت با این درگاه، تأیید شماره لازم است» روی آن روشن است؛ پرداختی شروع نمی‌شود. بعد از تأیید، مستقیم به پرداخت با همان درگاه می‌رود.',
  ],
  'bot.phone.other_gateway_button': [
    'دکمهٔ انتخاب درگاه دیگر',
    'دکمهٔ صفحه‌کلید پایین زیر «📞 Share Contact» که به فهرست روش‌های پرداخت همان سفارش یا افزایش موجودی برمی‌گردد. از متن پیش‌فرض خوانده می‌شود و ویرایش آن تغییری نمی‌دهد.',
  ],
  'bot.phone.iran_only': [
    'رد شمارهٔ غیرایرانی',
    'وقتی تنظیم «شماره‌های مجاز» روی «فقط شمارهٔ ایران (+98)» است و شمارهٔ کاربر ایرانی نیست؛ چیزی ثبت نمی‌شود.',
  ],
  'bot.phone.not_accepted': [
    'شمارهٔ غیرایرانیِ پذیرفته‌نشده',
    'وقتی «شماره‌های مجاز» روی «فقط شمارهٔ ایران (+98)» است و کاربر شمارهٔ غیرایرانی خودش را فرستاده است. شماره ثبت می‌شود ولی تأییدشده نیست؛ به‌جای درخواست دوبارهٔ شماره، در هر نوبتی که دروازهٔ شماره نگه می‌دارد و در درگاهی که تأیید شماره لازم دارد همین پیام نشان داده می‌شود. کاربر مسدود نمی‌شود و پشتیبانی و /help در دسترس می‌ماند.',
  ],
  // --- Round 11 B6: the customer's switch for expiry / volume reminders ---------------
  'bot.reminders.opted_out': [
    'پاسخ به قطع یادآوری انقضا و حجم',
    'وقتی مشتری دکمهٔ قطع یادآوری انقضا و حجم را می‌زند؛ می‌گوید فقط این یادآوری‌ها قطع شد و پیام‌های پرداخت، تحویل، کیف پول و پشتیبانی همچنان می‌آید.',
  ],
  'bot.reminders.opted_in': [
    'پاسخ به فعال‌سازی دوبارهٔ یادآوری انقضا و حجم',
    'وقتی مشتری دکمهٔ دریافت دوبارهٔ یادآوری انقضا و حجم را می‌زند.',
  ],
  'bot.reminders.opt_out_button': [
    'دکمهٔ قطع یادآوری انقضا و حجم',
    'روی صفحهٔ پشتیبانی، برای مشتری‌ای که یادآوری‌ها را دریافت می‌کند؛ فقط وقتی «اجازه قطع یادآوری توسط مشتری» روشن است.',
  ],
  'bot.reminders.opt_in_button': [
    'دکمهٔ دریافت دوبارهٔ یادآوری انقضا و حجم',
    'زیر پاسخ قطع و روی صفحهٔ پشتیبانی، برای مشتری‌ای که یادآوری‌ها را قطع کرده است.',
  ],
  'bot.reminders.unavailable': [
    'پاسخ وقتی قطع یادآوری مجاز نیست',
    'وقتی «اجازه قطع یادآوری انقضا و حجم توسط مشتری» خاموش است و مشتری دکمهٔ قدیمی قطع/وصل را می‌زند؛ چیزی تغییر نمی‌کند.',
  ],
  'bot.menu.reseller_request': [
    'دکمهٔ درخواست نمایندگی در منوی اصلی',
    'دکمهٔ منوی اصلی که درخواست نمایندگی را باز می‌کند؛ فقط وقتی ویژگی «درخواست نمایندگی» روشن است نمایش داده می‌شود. پیش‌فرض: رنگ قرمز.',
  ],
  'bot.menu.reseller_panel': [
    'دکمهٔ پنل نمایندگی در منوی اصلی',
    'برچسب دکمهٔ نمایندگی برای نمایندهٔ فعال. همان جایگاه دکمهٔ درخواست نمایندگی را دارد.',
  ],
  'bot.reseller_request.intro': [
    'معرفی درخواست نمایندگی',
    'اولین صفحهٔ درخواست نمایندگی، پیش از سؤال‌ها.',
  ],
  'bot.reseller_request.question': [
    'نمایش یک سؤال اجباری درخواست نمایندگی',
    'هر سؤال را که شما در بخش «سؤال‌ها» تعریف کرده‌اید جداگانه نشان می‌دهد و پیام را سر جایش ویرایش می‌کند.',
  ],
  'bot.reseller_request.question_optional': [
    'نمایش یک سؤال اختیاری درخواست نمایندگی',
    'سؤال‌های اختیاری که در بخش «سؤال‌ها» تعریف کرده‌اید؛ زیر آن «رد کردن» هم هست.',
  ],
  'bot.reseller_request.summary': [
    'خلاصهٔ پاسخ‌های درخواست نمایندگی',
    'همهٔ سؤال‌ها و پاسخ‌ها پیش از ارسال، با دکمه‌های «ارسال» و «ویرایش».',
  ],
  'bot.reseller_request.submitted': [
    'درخواست نمایندگی ثبت شد',
    'پس از زدن «ارسال»: «درخواست شما ثبت شد».',
  ],
  'bot.reseller_web.open_button': [
    'دکمهٔ ورود به پنل وب',
    'زیر پیام بخش نمایندگی و کیف پول نمایندهٔ فعال، وقتی پنل وب نماینده روشن است.',
  ],
  'bot.reseller_web.link': [
    'لینک یک‌بارمصرف ورود به پنل وب',
    'پس از زدن «ورود به پنل وب»؛ لینک ده دقیقه و فقط یک بار باز می‌شود.',
  ],
  'bot.reseller_web.link_button': ['دکمهٔ بازکردن پنل وب', 'دکمهٔ لینک زیر پیام لینک یک‌بارمصرف.'],
  'bot.reseller_web.link_rate_limited': [
    'محدودیت دریافت لینک ورود',
    'وقتی نماینده در یک ساعت بیش از پنج لینک ورود خواسته است؛ لینکی ساخته نمی‌شود.',
  ],
  'bot.reseller_web.home': [
    'صفحهٔ پنل نمایندگی',
    'خوشامد نمایندهٔ فعال، بالای دکمهٔ ورود امن به پنل وب.',
  ],
  'bot.reseller_web.renew_button': [
    'دکمهٔ لینک ورود تازه',
    'زیر لینک ورود؛ برای وقتی که لینک قبلی باز شده یا مهلتش گذشته است.',
  ],
  'bot.reseller_web.unavailable': [
    'پنل وب در دسترس نیست',
    'وقتی پنل وب خاموش است، نماینده فعال نیست یا نشانی وب ربات تنظیم نشده است.',
  ],
  'bot.reseller_web.expiring_digest': [
    'گزارش روزانهٔ سرویس‌های رو به اتمام نماینده',
    'روزی یک بار، فهرست سرویس‌های خود نماینده که ۷ روز یا ۱۰٪ حجم یا کمتر مانده است (اگر «سرویس رو به اتمام» در پنل روشن باشد).',
  ],
  'bot.reseller_web.daily_sales': [
    'گزارش روزانهٔ فروش نماینده',
    'روزی یک بار، تعداد و جمع فروش دیروز نماینده (اگر «گزارش روزانهٔ فروش» در پنل روشن باشد).',
  ],
  'bot.reseller_web.new_device': [
    'اعلان ورود از دستگاه جدید',
    'یک بار برای هر دستگاه یا مرورگر تازه‌ای که وارد پنل وب نماینده می‌شود (اگر «اعلان ورود جدید» روشن باشد).',
  ],
  'bot.reseller_request.already_reseller': [
    'نمایندهٔ فعال، پنل وب خاموش',
    'وقتی نمایندهٔ فعال بخش نمایندگی را باز می‌کند و پنل وب خاموش است؛ درخواستی ساخته نمی‌شود.',
  ],
  'bot.reseller_request.suspended': [
    'نمایندگی غیرفعال',
    'وقتی نمایندهٔ معلق یا منقضی بخش نمایندگی را باز می‌کند؛ لینک ورودی نشان داده نمی‌شود.',
  ],
  'bot.reseller_request.status_pending': [
    'وضعیت درخواست در انتظار بررسی',
    'وقتی مشتری با درخواست بازِ بدون گفتگو دوباره دکمه را می‌زند.',
  ],
  'bot.reseller_request.status_conversing': [
    'وضعیت درخواست در حال گفتگو',
    'وقتی مدیریت در درخواست باز به مشتری پیام داده است و مشتری دوباره دکمه را می‌زند.',
  ],
  'bot.reseller_request.cooldown': [
    'انتظار پس از رد درخواست نمایندگی',
    'وقتی درخواست قبلی رد شده و هنوز زمان انتظار تمام نشده؛ با دلیل رد، اگر نوشته شده باشد.',
  ],
  'bot.reseller_request.unavailable': [
    'درخواست نمایندگی در دسترس نیست',
    'وقتی ویژگی خاموش است یا دکمهٔ یک صفحهٔ قدیمی زده می‌شود.',
  ],
  'bot.reseller_request.answer_invalid': [
    'پاسخ نامعتبر درخواست نمایندگی',
    'وقتی پاسخ تایپ‌شده خالی یا بلندتر از حد مجاز سؤال است.',
  ],
  'bot.reseller_request.approved': [
    'پیام تأیید درخواست نمایندگی',
    'به مشتری گفته می‌شود نماینده شده است، با نام سطح.',
  ],
  'bot.hosted_bot.activation_link': [
    'لینک فعال‌سازی ربات اختصاصی نماینده',
    'پس از ساخت ربات اختصاصی نماینده و صدور لینک یک‌بارمصرف در «میزبانی‌ها»، برای نماینده در تلگرام فرستاده می‌شود.',
  ],
  'bot.hosted_bot.fee_short': [
    'کمبود موجودی برای هزینهٔ ربات اختصاصی',
    'در روزهای مهلت، روزی یک بار به نماینده گفته می‌شود که موجودی کیف پول برای هزینهٔ ماهانهٔ ربات اختصاصی کافی نیست.',
  ],
  'bot.reseller_request.rejected': [
    'پیام رد درخواست نمایندگی',
    'به مشتری گفته می‌شود درخواست رد شد، با دلیل اگر مدیریت نوشته باشد.',
  ],
  'bot.reseller_request.message_from_owner': [
    'پیام مدیریت به متقاضی',
    'متن پیامی که مدیریت از پنل یا گروه به متقاضی می‌نویسد؛ با دکمهٔ «پاسخ».',
  ],
  'bot.reseller_request.reply_prompt': [
    'درخواست پاسخ متقاضی',
    'پس از زدن «پاسخ»: از مشتری متن یا عکس می‌خواهد.',
  ],
  'bot.reseller_request.reply_sent': [
    'پاسخ متقاضی ثبت شد',
    'پس از اینکه پاسخ مشتری به درخواست اضافه شد.',
  ],
  'bot.reseller_request.thread_closed': [
    'گفتگوی درخواست بسته است',
    'وقتی درخواست تصمیم‌گیری شده و مشتری هنوز می‌خواهد پاسخ بدهد.',
  ],
  'bot.reseller_request.button_start': [
    'دکمهٔ شروع درخواست نمایندگی',
    'دکمهٔ صفحهٔ معرفی که سؤال‌ها را شروع می‌کند.',
  ],
  'bot.reseller_request.button_skip': ['دکمهٔ رد کردن سؤال اختیاری', 'فقط زیر سؤال‌های اختیاری.'],
  'bot.reseller_request.button_back': ['دکمهٔ بازگشت به سؤال قبل', 'زیر هر سؤال و خلاصه.'],
  'bot.reseller_request.button_send': ['دکمهٔ ارسال درخواست', 'در خلاصهٔ پاسخ‌ها.'],
  'bot.reseller_request.button_edit': [
    'دکمهٔ ویرایش پاسخ‌ها',
    'در خلاصهٔ پاسخ‌ها؛ به سؤال اول برمی‌گرداند.',
  ],
  'bot.reseller_request.button_reply': ['دکمهٔ پاسخ به مدیریت', 'زیر پیام مدیریت به متقاضی.'],
  'bot.admin.reseller_request.tiers': [
    'انتخاب سطح برای تأیید نمایندگی',
    'پیام خصوصی ادمین پس از زدن «تأیید» در گروه؛ فهرست سطح‌های فعال.',
  ],
  'bot.admin.reseller_request.confirm': [
    'تأیید نهایی نمایندگی',
    'پیش از نماینده شدن متقاضی، با سطح انتخابی. موجودی و اعتبار تغییر نمی‌کند.',
  ],
  'bot.admin.reseller_request.reject_prompt': [
    'درخواست دلیل رد',
    'پیام خصوصی ادمین پس از زدن «رد» در گروه؛ دلیل اختیاری است.',
  ],
  'bot.admin.reseller_request.message_prompt': [
    'درخواست متن پیام به متقاضی',
    'پیام خصوصی ادمین پس از زدن «پیام به متقاضی» در گروه.',
  ],
  'bot.admin.reseller_request.done_approved': [
    'نتیجه: درخواست تأیید شد',
    'پاسخ به ادمین پس از تأیید نهایی.',
  ],
  'bot.admin.reseller_request.done_rejected': ['نتیجه: درخواست رد شد', 'پاسخ به ادمین پس از رد.'],
  'bot.admin.reseller_request.done_message': [
    'نتیجه: پیام فرستاده شد',
    'پاسخ به ادمین پس از فرستادن پیام به متقاضی.',
  ],
  'bot.admin.reseller_request.closed': [
    'درخواست قبلاً تصمیم‌گیری شده',
    'وقتی درخواست بسته شده یا سطح انتخابی دیگر وجود ندارد.',
  ],
  'bot.admin.reseller_request.start_bot': [
    'ادمین هنوز ربات را در چت خصوصی باز نکرده',
    'وقتی ادمینی دکمهٔ درخواست نمایندگی را در گروه می‌زند ولی هرگز ربات را در چت خصوصی استارت نکرده؛ ربات فقط پس از /start می‌تواند به او پیام بدهد.',
  ],
  'bot.admin.reseller_request.cancelled': [
    'انصراف ادمین از پیام یا رد',
    'پاسخ به ادمین وقتی پیش از فرستادن، انصراف می‌دهد.',
  ],
  'bot.admin.reseller_request.already_reseller': [
    'متقاضی از قبل نماینده است',
    'پاسخ به ادمین وقتی متقاضی پیش از تأیید از راه دیگری نماینده شده است؛ درخواست باز می‌ماند.',
  ],
  'bot.admin.reseller_request.button_confirm': [
    'دکمهٔ تأیید نهایی نمایندگی',
    'در صفحهٔ تأیید نهایی.',
  ],
  'bot.admin.reseller_request.button_cancel': [
    'دکمهٔ انصراف ادمین',
    'زیر پیام‌های ادمین برای درخواست نمایندگی.',
  ],
  'bot.admin.reseller_request.button_reject_plain': [
    'دکمهٔ رد بدون دلیل',
    'در پیام درخواست دلیل رد.',
  ],
  'ops.reseller_request.new': [
    'گزارش درخواست نمایندگی تازه',
    'وقتی مشتری درخواست نمایندگی ثبت می‌کند در گروه گزارش: نام، تعداد سرویس و مجموع پرداخت، سؤال‌ها و پاسخ‌ها؛ با دکمه‌های تأیید، رد و پیام به متقاضی.',
  ],
  'ops.reseller_request.reply': [
    'گزارش پاسخ متقاضی',
    'وقتی متقاضی در گفتگوی درخواست نمایندگی پاسخ می‌دهد؛ دو خط اول پاسخ.',
  ],
  'ops.reseller_request.decided': [
    'گزارش تصمیم درخواست نمایندگی',
    'وقتی درخواست تأیید یا رد می‌شود: چه کسی، چه سطحی و چه دلیلی.',
  ],
  'bot.menu.tickets': [
    'دکمهٔ تیکت‌ها در منوی اصلی',
    'دکمهٔ منوی اصلی که فهرست تیکت‌های پشتیبانی مشتری را باز می‌کند؛ همان کار دستور /tickets.',
  ],
  'bot.menu.digital_shop': [
    'دکمهٔ خدمات مجازی',
    'دکمهٔ منوی اصلی که فروشگاه خدمات مجازی را باز می‌کند.',
  ],
  'bot.shop.home': [
    'صفحهٔ اول فروشگاه خدمات مجازی',
    'وقتی مشتری فروشگاه خدمات مجازی را باز می‌کند.',
  ],
  'bot.shop.category': ['یک دستهٔ فروشگاه', 'وقتی مشتری یک دسته را باز می‌کند.'],
  'bot.shop.empty': ['بخش بدون محصول', 'وقتی در فروشگاه یا دستهٔ انتخاب‌شده محصولی نیست.'],
  'bot.shop.closed': ['فروشگاه بسته', 'وقتی فروش خدمات مجازی خاموش است یا مینی‌اپ در دسترس نیست.'],
  'bot.shop.product': ['معرفی محصول', 'وقتی مشتری یک محصول را باز می‌کند.'],
  'bot.shop.variant': [
    'خلاصهٔ سفارش خدمات مجازی',
    'پیش از ثبت سفارش. با زدن دکمهٔ خرید، مشتری همین شرایط را می‌پذیرد.',
  ],
  'bot.shop.detail_region': ['منطقهٔ محصول', 'در خلاصهٔ سفارش.'],
  'bot.shop.detail_value': ['ارزش محصول', 'در خلاصهٔ سفارش.'],
  'bot.shop.detail_duration': ['مدت محصول', 'در خلاصهٔ سفارش.'],
  'bot.shop.detail_warranty': ['ضمانت محصول', 'در خلاصهٔ سفارش.'],
  'bot.shop.instant': ['تحویل فوری', 'در خلاصهٔ سفارش محصولی که از موجودی تحویل می‌شود.'],
  'bot.shop.by_hand': ['تحویل دستی', 'در خلاصهٔ سفارش محصولی که پشتیبان آماده می‌کند.'],
  'bot.shop.out_of_stock': ['ناموجود', 'در خلاصهٔ سفارش محصولی که موجودی ندارد.'],
  'bot.shop.changed': ['سفارش ثبت نشد', 'وقتی محصول میان دیدن و خریدن تغییر کرده باشد.'],
  'bot.shop.missing': ['پیدا نشد', 'وقتی محصول یا سفارش دیگر وجود ندارد.'],
  'bot.shop.orders': ['فهرست سفارش‌ها', 'وقتی مشتری سفارش‌های خدمات مجازی خود را باز می‌کند.'],
  'bot.shop.no_orders': ['بدون سفارش', 'وقتی مشتری هنوز سفارشی ندارد.'],
  'bot.shop.order': ['وضعیت سفارش', 'صفحهٔ هر سفارش خدمات مجازی.'],
  'bot.shop.state_awaiting': ['وضعیت: در انتظار پرداخت', 'در صفحهٔ سفارش.'],
  'bot.shop.state_paid': ['وضعیت: پرداخت‌شده', 'در صفحهٔ سفارش.'],
  'bot.shop.state_preparing': ['وضعیت: در حال آماده‌سازی', 'در صفحهٔ سفارش.'],
  'bot.shop.state_partial': ['وضعیت: بخشی تحویل شد', 'در صفحهٔ سفارش.'],
  'bot.shop.state_delivered': ['وضعیت: تحویل شد', 'در صفحهٔ سفارش.'],
  'bot.shop.state_refunding': ['وضعیت: در حال بازپرداخت', 'در صفحهٔ سفارش.'],
  'bot.shop.state_refunded': ['وضعیت: بازپرداخت شد', 'در صفحهٔ سفارش.'],
  'bot.shop.state_expired': ['وضعیت: مهلت پرداخت تمام شد', 'در صفحهٔ سفارش.'],
  'bot.shop.state_cancelled': ['وضعیت: لغو شد', 'در صفحهٔ سفارش.'],
  'bot.shop.note_pay': ['راهنمای پرداخت', 'در صفحهٔ سفارش پرداخت‌نشده.'],
  'bot.shop.note_web': ['سفارش نشانی وب', 'در صفحهٔ سفارشی که در وب ثبت شده است.'],
  'bot.shop.note_wait': [
    'در انتظار آماده‌سازی',
    'در صفحهٔ سفارش پرداخت‌شده‌ای که هنوز تحویل نشده است.',
  ],
  'bot.shop.note_receive': ['راهنمای دریافت', 'در صفحهٔ سفارش تحویل‌شده.'],
  'bot.shop.note_period': ['تاریخ پایان اشتراک', 'در صفحهٔ سفارش تحویل‌شدهٔ مدت‌دار.'],
  'bot.shop.note_period_pending': [
    'اشتراک در انتظار فعال‌سازی',
    'وقتی مدت پس از تأیید فعال‌سازی شروع می‌شود.',
  ],
  'bot.shop.note_period_ended': ['اشتراک تمام‌شده', 'در صفحهٔ سفارشی که مدتش تمام شده است.'],
  'bot.shop.note_warranty': ['پایان ضمانت', 'در صفحهٔ سفارش تحویل‌شدهٔ دارای ضمانت.'],
  'bot.shop.note_warranty_open': ['تیکت باز سفارش', 'وقتی برای سفارش یک تیکت باز هست.'],
  'bot.shop.warranty_ask': ['پرسش مشکل برای ضمانت', 'وقتی مشتری درخواست ضمانت می‌دهد.'],
  'bot.shop.warranty_message': ['متن تیکت ضمانت', 'اولین پیام تیکتی که درخواست ضمانت باز می‌کند.'],
  'bot.shop.warranty_opened': ['درخواست ضمانت ثبت شد', 'پس از باز شدن تیکت ضمانت.'],
  'bot.shop.note_stars_wallet_offer': [
    'پیشنهاد جبران بازپرداخت استارز',
    'مبلغ اصلی پیش از پذیرش مشتری نشان داده می‌شود.',
  ],
  'bot.shop.note_stars_wallet_consented': [
    'موافقت با واریز به کیف پول',
    'پس از ثبت موافقت مشتری و پیش از اقدام مدیر.',
  ],
  'bot.shop.stars_wallet_consent_button': [
    'دکمهٔ «پذیرش بازپرداخت به کیف پول»',
    'موافقت مشتری را برای همین بازپرداخت ثبت می‌کند.',
  ],
  'bot.shop.note_refund_asked': ['درخواست بازپرداخت ثبت شد', 'پس از ثبت درخواست بازپرداخت.'],
  'bot.shop.note_refund_declined': [
    'درخواست بازپرداخت رد شد',
    'وقتی فروشگاه درخواست را نپذیرفته است.',
  ],
  'bot.shop.cancel_ask': ['پرسش لغو سفارش', 'پیش از لغو سفارش پرداخت‌نشده.'],
  'bot.shop.refund_ask': ['پرسش دلیل بازپرداخت', 'وقتی مشتری درخواست بازپرداخت می‌دهد.'],
  'bot.shop.price_stars': ['مبلغ به استارز', 'در صفحهٔ سفارش.'],
  'bot.shop.item_button': ['دکمهٔ محصول', 'نام و قیمت هر محصول در فهرست فروشگاه.'],
  'bot.shop.sold_out_button': ['دکمهٔ محصول ناموجود', 'نام محصولی که موجودی ندارد.'],
  'bot.shop.order_button': ['دکمهٔ سفارش', 'هر سفارش در فهرست سفارش‌ها.'],
  'bot.shop.more_button': ['دکمهٔ بیشتر در خدمات مجازی', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.home_button': ['دکمهٔ «صفحهٔ فروشگاه»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.orders_button': ['دکمهٔ «سفارش‌های من»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.fewer_button': ['دکمهٔ یک عدد کمتر', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.add_button': ['دکمهٔ یک عدد بیشتر', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.buy_button': ['دکمهٔ خرید', 'ثبت سفارش و پذیرش شرایط خرید.'],
  'bot.shop.fill_form_button': ['دکمهٔ «تکمیل مشخصات و خرید»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.receive_button': ['دکمهٔ «دریافت محصول»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.refresh_button': ['دکمهٔ «تازه‌سازی وضعیت»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.cancel_button': ['دکمهٔ «لغو سفارش»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.cancel_confirm_button': ['دکمهٔ «بله، لغو شود»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.refund_button': ['دکمهٔ «درخواست بازپرداخت»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.refund_broken_button': ['دکمهٔ «محصول کار نکرد»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.warranty_button': ['دکمهٔ «درخواست ضمانت»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.warranty_broken_button': ['دکمهٔ «محصول کار نمی‌کند»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.warranty_stopped_button': ['دکمهٔ «بعد از مدتی قطع شد»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.warranty_other_button': ['دکمهٔ «مشکل دیگری دارم»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.refund_late_button': ['دکمهٔ «تحویل طول کشید»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.shop.refund_mistake_button': ['دکمهٔ «اشتباه خریدم»', 'دکمهٔ فروشگاه خدمات مجازی.'],
  'bot.menu.lucky_wheel': ['دکمهٔ گردونه شانس', 'دکمهٔ منوی اصلی که گردونه شانس را باز می‌کند.'],
  'bot.menu.miniapp_button': [
    'دکمهٔ منوی مینی‌اپ',
    'متن دکمه‌ای که مینی‌اپ را از منوی تلگرام یا پیام ربات باز می‌کند.',
  ],
  'bot.menu.miniapp_open': [
    'ورود به مینی‌اپ از منوی اصلی',
    'همراه دکمهٔ ورود به مینی‌اپ در گفت‌وگوی خصوصی مشتری نمایش داده می‌شود.',
  ],
  'bot.menu.miniapp_unavailable': [
    'مینی‌اپ در دسترس نیست',
    'اگر مینی‌اپ برای این ربات در دسترس نباشد، پس از زدن راه ورود در منوی اصلی نمایش داده می‌شود.',
  ],
  'bot.menu.catalog': [
    'دکمهٔ خرید در منوی اصلی',
    'دکمهٔ منوی اصلی که فهرست سرویس‌های قابل خرید را باز می‌کند؛ همان کار دستور /catalog.',
  ],
  'bot.menu.services': [
    'دکمهٔ سرویس‌های من در منوی اصلی',
    'دکمهٔ منوی اصلی که سرویس‌های مشتری را نشان می‌دهد؛ همان کار دستور /services.',
  ],
  'bot.menu.wallet': [
    'دکمهٔ کیف پول در منوی اصلی',
    'دکمهٔ منوی اصلی که کیف پول و موجودی مشتری را نشان می‌دهد؛ همان کار دستور /wallet.',
  ],
  'bot.menu.help': [
    'دکمهٔ پشتیبانی در منوی اصلی',
    'دکمهٔ منوی اصلی که بخش پشتیبانی و راهنما را باز می‌کند؛ همان کار دستور /help.',
  ],
  'bot.menu.trial': [
    'دکمهٔ سرویس تست در منوی اصلی',
    'دکمهٔ منوی اصلی برای دریافت سرویس تست رایگان؛ فقط وقتی دست‌کم یک پنل سرویس تست ارائه می‌کند نمایش داده می‌شود.',
  ],
  'bot.menu.referral': [
    'دکمهٔ زیرمجموعه‌گیری در منوی اصلی',
    'دکمهٔ منوی اصلی که پیام دعوت و آمار زیرمجموعه‌گیری مشتری را نشان می‌دهد؛ فقط وقتی قابلیت معرفی دوستان روشن است نمایش داده می‌شود.',
  ],
  'bot.command.apps': [
    'توضیح دستور /apps در فهرست دستورها',
    'متن کوتاه کنار دستور /apps (دانلود برنامه و آموزش اتصال) در فهرست دستورهای تلگرام.',
  ],
  'bot.menu.apps': [
    'دکمهٔ دانلود برنامه در منوی اصلی',
    'دکمهٔ منوی اصلی که انتخاب سیستم‌عامل و برنامه‌های پیشنهادی را باز می‌کند؛ همان کار دستور /apps.',
  ],
  'bot.menu.main_button': [
    'دکمهٔ بازگشت به منوی اصلی',
    'دکمه‌ای که از هر صفحهٔ مشتری به منوی اصلی برمی‌گرداند.',
  ],
  'bot.help': [
    'راهنمای دستورها (/help)',
    'فهرست کارهایی که ربات انجام می‌دهد، در پاسخ به دستور /help.',
  ],

  // --- General, errors and blocking -------------------------------------------------
  'bot.ping.reply': [
    'پاسخ دستور /ping',
    'پاسخ ربات به دستور /ping برای بررسی فعال بودن آن؛ شناسهٔ پیگیری درخواست را نشان می‌دهد.',
  ],
  'bot.unknown_command': [
    'پاسخ به پیام ناشناخته',
    'وقتی مشتری متنی یا دستوری می‌فرستد که ربات آن را نمی‌شناسد. بلافاصله بعد از آن، منوی اصلی با دکمه‌هایش دوباره نشان داده می‌شود.',
  ],
  'bot.callback.stale': [
    'پاسخ به دکمهٔ قدیمی یا ناشناخته',
    'وقتی مشتری دکمه‌ای شیشه‌ای را می‌زند که ربات آن را نمی‌شناسد؛ مثلاً دکمه‌های ربات قبلی روی همین توکن، یا دکمهٔ یک نسخهٔ قدیمی‌تر. همراه با دکمهٔ بازگشت به منوی اصلی فرستاده می‌شود.',
  ],
  'error.internal': [
    'پیام خطای عمومی',
    'پیام کلی خطا که هنگام بروز مشکل داخلی به مشتری نشان داده می‌شود.',
  ],
  'error.permission_denied': [
    'پیام نداشتن دسترسی',
    'وقتی کاربر اجازهٔ انجام کاری را که خواسته ندارد.',
  ],
  'bot.request_unavailable': [
    'درخواست در حال حاضر ممکن نیست',
    'پاسخ کلی وقتی درخواست انجام نمی‌شود و دلیلش برای مشتری قابل اقدام نیست؛ می‌گوید مبلغی کسر نشده است.',
  ],
  'bot.blocked': [
    'پیام حساب مسدود',
    'به مشتری مسدودشده نشان داده می‌شود؛ فقط می‌گوید حساب قابل استفاده نیست و دلیلی نمی‌آورد.',
  ],
  'bot.blocked_spam': [
    'پیام مسدودی به دلیل اسپم',
    'به مشتری‌ای که سامانهٔ ضداسپم به دلیل پیام‌های سریع و پیاپی مسدودش کرده نشان داده می‌شود.',
  ],
  'bot.blocked_with_reason': [
    'پیام حساب مسدود همراه با دلیل',
    'به مشتری مسدودی که مدیر برای مسدودی‌اش دلیل نوشته نشان داده می‌شود؛ دلیل و راه تماس با پشتیبانی را می‌گوید.',
  ],

  // --- Required channel membership --------------------------------------------------
  'bot.channels.join_required': [
    'درخواست عضویت در کانال‌های اجباری',
    'به جای پاسخ درخواست مشتری نشان داده می‌شود وقتی در کانالی که عضویتش اجباری است عضو نیست؛ دکمه‌های عضویت و بررسی زیر آن می‌آیند.',
  ],
  'bot.channels.still_missing': [
    'عضویت هنوز تأیید نشده',
    'پاسخ دکمهٔ بررسی عضویت وقتی مشتری هنوز در همهٔ کانال‌های اجباری عضو نشده است.',
  ],
  'bot.channels.check_button': [
    'دکمهٔ بررسی عضویت',
    'دکمه‌ای که مشتری پس از عضویت در کانال‌ها می‌زند تا عضویتش بررسی شود.',
  ],
  'bot.terms.required': [
    'درخواست پذیرش قوانین',
    'وقتی پذیرش قوانین اجباری است و مشتری نسخهٔ فعلی را نپذیرفته، به جای پاسخ درخواستش نشان داده می‌شود؛ عنوان و متن قوانین و دکمهٔ پذیرش در آن می‌آید.',
  ],
  'bot.terms.updated': [
    'قوانین به‌روز شده است',
    'وقتی مشتری دکمهٔ پذیرش نسخهٔ قدیمی‌تری را می‌زند؛ چیزی ثبت نمی‌شود و نسخهٔ فعلی با دکمهٔ پذیرش خودش نشان داده می‌شود.',
  ],
  'bot.terms.accepted': [
    'پذیرش قوانین ثبت شد',
    'پاسخ دکمهٔ پذیرش قوانین؛ همان پیام قوانین به این متن ویرایش می‌شود (پیام تازه‌ای فرستاده نمی‌شود) و دکمهٔ منوی اصلی زیر آن می‌آید.',
  ],
  'bot.terms.accept_button': ['دکمهٔ پذیرش قوانین', 'دکمه‌ای که زیر متن قوانین می‌آید.'],
  // R10 D5 (a): the /start captcha.
  'bot.captcha.challenge': [
    'سؤال امنیتی شروع',
    'وقتی «سؤال امنیتی شروع» روشن است، به کاربر تازه به‌جای هر درخواستی این سؤال جمع دو عدد نشان داده می‌شود و چهار گزینه زیر آن می‌آید.',
  ],
  'bot.captcha.wrong': [
    'پاسخ نادرست به سؤال امنیتی',
    'پیام سؤال به این متن ویرایش می‌شود: تعداد فرصت باقی‌مانده و یک سؤال تازه. این پیام نباید از مسدود شدن حرف بزند.',
  ],
  'bot.captcha.expired': [
    'زمان سؤال امنیتی تمام شده',
    'پاسخ به سؤالی که زمانش گذشته شمرده نمی‌شود و پیام به یک سؤال تازه ویرایش می‌شود.',
  ],
  'bot.captcha.locked': [
    'فرصت‌های سؤال امنیتی تمام شد',
    'پس از پاسخ‌های نادرست بیش از حد مجاز؛ کاربر چند دقیقه صبر می‌کند و دوباره /start می‌فرستد. حساب مسدود نمی‌شود.',
  ],
  'bot.captcha.option_button': ['دکمهٔ گزینهٔ سؤال امنیتی', 'هر یک از چهار عدد پیشنهادی زیر سؤال.'],
  // `captcha.kind`.
  'bot.captcha.image_challenge': [
    'سؤال امنیتی با تصویر',
    'وقتی نوع سؤال «عدد در تصویر» است، تصویری با یک عدد 4 رقمی فرستاده می‌شود و این متن زیر آن می‌آید. کاربر عدد را تایپ می‌کند.',
  ],
  'bot.captcha.image_wrong': [
    'پاسخ نادرست به سؤال تصویری',
    'تعداد فرصت باقی‌مانده و یک تصویر تازه با این متن فرستاده می‌شود. این پیام نباید از مسدود شدن حرف بزند.',
  ],
  'bot.captcha.image_expired': [
    'زمان سؤال تصویری تمام شده',
    'پاسخ به سؤالی که زمانش گذشته شمرده نمی‌شود و تصویر تازه‌ای با این متن فرستاده می‌شود.',
  ],
  'bot.captcha.refresh_button': [
    'دکمهٔ تصویر جدید',
    'دکمه‌ای زیر تصویر سؤال امنیتی که آن را با تصویر دیگری عوض می‌کند. فرصت پاسخ را کم نمی‌کند و برای هر سؤال سه بار ممکن است.',
  ],
  'bot.captcha.emoji_challenge': [
    'سؤال امنیتی با ایموجی',
    'وقتی نوع سؤال «ایموجی» است، نام یک میوه یا حیوان در متن می‌آید و کاربر ایموجی درست را از چهار دکمه می‌زند.',
  ],
  'bot.captcha.emoji_wrong': [
    'پاسخ نادرست به سؤال ایموجی',
    'تعداد فرصت باقی‌مانده و یک سؤال ایموجی تازه. این پیام نباید از مسدود شدن حرف بزند.',
  ],
  'bot.captcha.emoji_expired': [
    'زمان سؤال ایموجی تمام شده',
    'پاسخ به سؤالی که زمانش گذشته شمرده نمی‌شود و پیام به یک سؤال تازه ویرایش می‌شود.',
  ],
  'bot.captcha.emoji_option_button': [
    'دکمهٔ گزینهٔ ایموجی',
    'هر یک از چهار ایموجی پیشنهادی زیر سؤال.',
  ],
  'bot.captcha.word_challenge': [
    'سؤال امنیتی با عدد حروفی',
    'وقتی نوع سؤال «عدد حروفی» است، عددی از 10 تا 99 با حروف فارسی نوشته می‌شود و کاربر آن را از چهار دکمهٔ رقمی انتخاب می‌کند.',
  ],
  'bot.captcha.word_wrong': [
    'پاسخ نادرست به سؤال عدد حروفی',
    'تعداد فرصت باقی‌مانده و یک سؤال تازه. این پیام نباید از مسدود شدن حرف بزند.',
  ],
  'bot.captcha.word_expired': [
    'زمان سؤال عدد حروفی تمام شده',
    'پاسخ به سؤالی که زمانش گذشته شمرده نمی‌شود و پیام به یک سؤال تازه ویرایش می‌شود.',
  ],
  'bot.channels.join_private_button': [
    'دکمهٔ عضویت در کانال خصوصی',
    'دکمهٔ عضویت برای کانال اجباری بدون آیدی عمومی که با لینک دعوت باز می‌شود؛ با شمارهٔ کانال در فهرست.',
  ],

  // --- Catalogue, order and pre-invoice ---------------------------------------------
  'bot.catalog.empty': ['فروشگاه خالی', 'وقتی هیچ محصول قابل فروشی تنظیم نشده است.'],
  'bot.catalog.heading': [
    'عنوان فهرست محصولات یک دسته',
    'بالای فهرست محصولات داخل یک دسته نمایش داده می‌شود.',
  ],
  'bot.catalog.table_name_header': [
    'جدول پلن‌ها — ستون نام',
    'عنوان ستون نام در جدول پلن‌های پیام غنی (وقتی «دکمه‌های داخل پیام» روشن است).',
  ],
  'bot.catalog.table_traffic_header': [
    'جدول پلن‌ها — ستون حجم',
    'عنوان ستون حجم در جدول پلن‌های پیام غنی.',
  ],
  'bot.catalog.table_days_header': [
    'جدول پلن‌ها — ستون مدت',
    'عنوان ستون مدت در جدول پلن‌های پیام غنی.',
  ],
  'bot.catalog.table_price_header': [
    'جدول پلن‌ها — ستون قیمت',
    'عنوان ستون قیمت در جدول پلن‌های پیام غنی.',
  ],
  'bot.catalog.table_traffic_cell': [
    'جدول پلن‌ها — خانهٔ حجم',
    'حجم هر پلن در جدول پلن‌های پیام غنی.',
  ],
  'bot.catalog.table_days_cell': [
    'جدول پلن‌ها — خانهٔ مدت',
    'مدت هر پلن در جدول پلن‌های پیام غنی.',
  ],
  'bot.catalog.categories_heading': [
    'عنوان فهرست دسته‌ها',
    'بالای فهرست دسته‌بندی‌ها، در نخستین مرحلهٔ خرید.',
  ],
  'bot.catalog.category_empty': [
    'دستهٔ بدون محصول',
    'وقتی دسته‌ای که مشتری انتخاب کرده دیگر محصولی برای فروش ندارد.',
  ],
  'bot.catalog.next_page_button': [
    'دکمهٔ صفحهٔ بعد فروشگاه',
    'دکمهٔ رفتن به صفحهٔ بعد در فهرست محصولات یا دسته‌ها.',
  ],
  'bot.catalog.previous_page_button': [
    'دکمهٔ صفحهٔ قبل فروشگاه',
    'دکمهٔ بازگشت به صفحهٔ قبل در فهرست محصولات یا دسته‌ها.',
  ],
  'bot.catalog.back_to_categories_button': [
    'دکمهٔ بازگشت به دسته‌ها',
    'از فهرست محصولات یک دسته به فهرست دسته‌ها برمی‌گرداند.',
  ],
  'bot.catalog.servers_heading': [
    'عنوان فهرست سرورها',
    'بالای فهرست سرورها، نخستین مرحلهٔ خرید وقتی «انتخاب سرور در خرید» روشن است.',
  ],
  'bot.catalog.back_to_servers_button': [
    'دکمهٔ بازگشت به سرورها',
    'از فهرست دسته‌های یک سرور به فهرست سرورها برمی‌گرداند.',
  ],
  'bot.order.summary': [
    'خلاصهٔ سفارش',
    'خلاصه‌ای که مشتری پیش از ثبت سفارش تأیید می‌کند؛ همهٔ ارقام را سرور محاسبه می‌کند.',
  ],
  'bot.order.summary_discounted': [
    'خلاصهٔ سفارش با تخفیف',
    'خلاصهٔ سفارش وقتی تخفیف اعمال شده است؛ قیمت پیش از تخفیف و مبلغ تخفیف را هم نشان می‌دهد.',
  ],
  'bot.order.summary_cashback': [
    'خلاصهٔ سفارش با کش‌بک',
    'خلاصهٔ سفارش وقتی کش‌بک وعده داده شده و تخفیفی نیست؛ کش‌بک پس از تحویل سرویس واریز می‌شود.',
  ],
  'bot.order.summary_discounted_cashback': [
    'خلاصهٔ سفارش با تخفیف و کش‌بک',
    'خلاصهٔ سفارش وقتی هم تخفیف اعمال شده و هم کش‌بک وعده داده شده است.',
  ],
  'bot.order.awaiting_payment': [
    'سفارش در انتظار پرداخت',
    'تأیید می‌کند سفارش ثبت شده و منتظر پرداخت است؛ مبلغ و مهلت پرداخت را می‌گوید.',
  ],
  'bot.order.confirm_button': [
    'دکمهٔ تأیید و ثبت سفارش',
    'دکمه‌ای که مشتری برای تأیید خلاصهٔ سفارش می‌زند.',
  ],
  'bot.order.unavailable': [
    'محصول قابل خرید نیست',
    'وقتی محصولی قابل سفارش نیست؛ برداشته شده، قیمت ندارد یا به پنلی وصل نیست.',
  ],
  'bot.order.terms_changed': [
    'قیمت نمایندگی تغییر کرده',
    'هنگام تأیید سفارش، وقتی قیمت نماینده بین نمایش خلاصه و تأیید تغییر کرده است؛ مبلغی کسر نشده.',
  ],
  'bot.order.expired': [
    'مهلت سفارش تمام شده',
    'وقتی مشتری پس از پایان مهلت سفارش آن را تأیید یا پرداخت می‌کند.',
  ],
  'bot.order.not_awaiting_payment': [
    'سفارش دیگر منتظر پرداخت نیست',
    'وقتی مشتری دکمهٔ پرداخت سفارشی را می‌زند که دیگر در انتظار پرداخت نیست؛ معمولاً همان سفارشی که پرداخت کرده است.',
  ],
  'bot.order.settled': [
    'تأیید پرداخت سفارش',
    'اعلام می‌کند پرداخت پذیرفته شد و سفارش پرداخت‌شده است؛ دربارهٔ ساخت سرویس چیزی نمی‌گوید.',
  ],
  'bot.order.digital_delivered': [
    'تحویل سفارش دیجیتال',
    'تأیید تحویل برای مالک سفارش. پیام شامل کد کالا یا اطلاعات خصوصی فرم نیست.',
  ],
  'bot.order.digital_preparing': [
    'آماده‌سازی سفارش دیجیتال',
    'پرداخت تأیید شده و همه یا بخشی از سفارش را باید اپراتور تحویل دهد. پیام محتوای سفارش را ندارد.',
  ],
  'bot.order.digital_refunded': [
    'بازپرداخت سفارش دیجیتال',
    'پول سفارش از همان راه پرداخت یا به کیف پول برگشته است. پیام مبلغ را ندارد.',
  ],
  'bot.order.cancelled': ['سفارش لغو شد', 'تأیید لغو سفارش پرداخت‌نشده توسط خود مشتری.'],
  'bot.order.expired_screen': [
    'پیام سفارشِ منقضی‌شده',
    'وقتی مهلت پرداخت سفارش تمام می‌شود، همان پیام پرداخت سفارش به این متن ویرایش می‌شود: خلاصهٔ سفارش می‌ماند و شماره کارت و دکمه‌های پرداخت حذف می‌شوند. اگر آن پیام قابل ویرایش نباشد، فقط یک بار پیام تازه فرستاده می‌شود.',
  ],
  'bot.order.cancelled_screen': [
    'پیام سفارشِ لغوشده',
    'وقتی مشتری سفارش پرداخت‌نشده را لغو می‌کند، پیام پرداخت سفارش به این متن ویرایش می‌شود: خلاصهٔ سفارش می‌ماند و دکمه‌های پرداخت حذف می‌شوند.',
  ],
  'bot.order.reorder_button': [
    'دکمهٔ سفارش دوباره',
    'زیر سفارش منقضی یا لغوشده؛ فهرست محصولات همان دسته را باز می‌کند و تا تأیید مشتری سفارشی ساخته نمی‌شود.',
  ],
  'bot.order.main_menu_button': [
    'دکمهٔ منوی اصلی زیر سفارش',
    'زیر سفارش منقضی یا لغوشده؛ منوی اصلی را باز می‌کند.',
  ],
  'bot.order.payment_in_review': [
    'سفارش پس از مهلت با پرداخت در حال بررسی',
    'وقتی مشتری دکمهٔ پرداخت سفارشی را می‌زند که مهلتش تمام شده ولی پرداخت آن هنوز زنده است (رسید در حال بررسی، پرداخت درگاه در انتظار یا نامعلوم). به مشتری می‌گوید پرداخت در حال بررسی است، دوباره پرداخت نکند و نتیجه در ربات اعلام می‌شود. پیش‌فاکتوری که مهلت قیمتش گذشته (و پرداختی ندارد) همچنان متن «مهلت سفارش به پایان رسیده» را می‌بیند.',
  ],
  'bot.order.payment_status_button': [
    'دکمهٔ وضعیت پرداخت سفارش',
    'زیر پیام «پرداخت در حال بررسی است»؛ وضعیت پرداخت زنده را نشان می‌دهد و پرداختی ثبت نمی‌کند.',
  ],
  'bot.order.input_back_button': [
    'دکمهٔ بازگشت به پیش‌فاکتور',
    'زیر پرسش کد تخفیف و نام کاربری و زیر پیام کمبود موجودی؛ پیش‌فاکتور را دوباره نشان می‌دهد و پنجرهٔ تایپ را می‌بندد.',
  ],
  'bot.order.input_cancel_button': [
    'دکمهٔ انصراف از ورود متن',
    'زیر پرسش‌هایی که مشتری باید متن تایپ کند؛ پنجرهٔ تایپ را می‌بندد و منوی اصلی را باز می‌کند. پیش‌فاکتور خودش با مهلتش از بین می‌رود.',
  ],
  'bot.order.refunded_to_wallet': [
    'بازگشت مبلغ سفارش به کیف پول',
    'وقتی پول سفارش رسیده ولی سرویس ساخته نشد؛ مبلغ به کیف پول برگشته و مشتری می‌تواند دوباره خرید کند.',
  ],
  'bot.order.cancel_button': [
    'دکمهٔ لغو سفارش',
    'دکمه‌ای که مشتری برای لغو سفارش پرداخت‌نشده می‌زند.',
  ],
  'bot.order.cancel_confirm': [
    'پرسش تأیید لغو سفارش',
    'پرسشی که پیش از لغو سفارش نشان داده می‌شود.',
  ],
  'bot.order.cancel_confirm_button': [
    'دکمهٔ تأیید لغو سفارش',
    'تنها دکمه‌ای که سفارش را واقعاً لغو می‌کند.',
  ],
  'bot.order.transfer_under_review': [
    'لغو سفارش با واریز در حال بررسی',
    'وقتی مشتری می‌خواهد سفارشی را لغو کند که گفته مبلغش را واریز کرده؛ تا پایان بررسی لغو ممکن نیست.',
  ],
  'bot.order.preinvoice': [
    'پیش‌فاکتور خرید',
    'پیش‌فاکتوری که مشتری از روی آن پرداخت می‌کند: نام کاربری، محصول، مدت، حجم، مبلغ، توضیح محصول برای مشتری و موجودی کیف پول.',
  ],
  'bot.order.preinvoice_devices': [
    'بخش افزایش کاربر / دستگاه در پیش‌فاکتور',
    'تعداد خریده‌شده، قیمت هر کاربر و تعداد مجاز پیش و پس از افزایش؛ فقط برای خرید کاربر اضافه.',
  ],
  'bot.order.preinvoice_custom': [
    'بخش سرویس دلخواه در پیش‌فاکتور',
    'لوکیشن، حجم و مدتی که مشتری وارد کرده، با قیمت واحد و قیمت هر کدام؛ فقط برای سرویس دلخواه.',
  ],
  'bot.order.preinvoice_locations': [
    'بخش لوکیشن‌ها در پیش‌فاکتور',
    'عنوان و فهرست لوکیشن‌های محصول، هر کدام در یک خط؛ فقط وقتی محصول لوکیشن دارد.',
  ],
  'bot.order.preinvoice_features': [
    'بخش ویژگی‌ها در پیش‌فاکتور',
    'فهرست ویژگی‌های محصول، هر کدام در یک خط؛ فقط وقتی محصول ویژگی دارد.',
  ],
  'bot.order.preinvoice_discount_line': [
    'خط تخفیف در پیش‌فاکتور',
    'مبلغ تخفیف و قیمت پیش از تخفیف؛ فقط وقتی تخفیفی اعمال شده است.',
  ],
  'bot.order.preinvoice_personal_discount_line': [
    'خط تخفیف شخصی در پیش‌فاکتور',
    'درصد تخفیف شخصی مشتری، مبلغ تخفیف و قیمت پیش از تخفیف؛ فقط وقتی سفارش با تخفیف شخصی قیمت‌گذاری شده و به‌جای خط تخفیف معمول.',
  ],
  'bot.pricing.personal_discount_tag': [
    'برچسب تخفیف شخصی در فهرست قیمت‌ها',
    'در جدول پلن‌ها (پیام غنی)، کنار قیمتی که با تخفیف شخصی مشتری نشان داده می‌شود، پس از قیمت خط‌خورده و قیمت تخفیف‌خورده؛ فقط وقتی تخفیف شخصی در قیمت همان ردیف برنده است. دکمه‌ها به‌جای آن «پسوند تخفیف شخصی روی دکمه» را دارند.',
  ],
  'bot.pricing.personal_discount_button_suffix': [
    'پسوند تخفیف شخصی روی دکمه',
    'پس از قیمت تخفیف‌خورده روی دکمهٔ پلن، تمدید یا بسته‌ای که با تخفیف شخصی مشتری نشان داده می‌شود؛ دکمه فقط یک قیمت دارد، همان مبلغ فاکتور، و قیمت خط‌خورده روی دکمه نمی‌آید. فقط وقتی تخفیف شخصی در قیمت همان ردیف برنده است.',
  ],
  'bot.order.preinvoice_cashback_line': [
    'خط کش‌بک در پیش‌فاکتور',
    'کش‌بکی که پس از تحویل سرویس واریز می‌شود؛ فقط وقتی کش‌بک وعده داده شده است.',
  ],
  'bot.order.preinvoice_location_change': [
    'بخش تغییر لوکیشن در پیش‌فاکتور',
    'لوکیشن مبدأ و مقصد و اینکه مشخصات اتصال ممکن است عوض شود؛ از روی درخواست ثبت‌شده خوانده می‌شود، نه تنظیمات امروز.',
  ],

  // --- Service username -------------------------------------------------------------
  'bot.username.choose': [
    'پرسش روش انتخاب یوزرنیم',
    'وقتی پنل هر دو روش را مجاز می‌داند، از مشتری می‌پرسد یوزرنیم را خودش بنویسد یا خودکار ساخته شود.',
  ],
  'bot.username.custom_button': [
    'دکمهٔ یوزرنیم دلخواه',
    'دکمه‌ای که مرحلهٔ نوشتن یوزرنیم دلخواه را شروع می‌کند.',
  ],
  'bot.username.automatic_button': [
    'دکمهٔ یوزرنیم خودکار',
    'دکمه‌ای که یوزرنیم سرویس را خودکار می‌سازد.',
  ],
  'bot.username.instructions': [
    'قوانین یوزرنیم دلخواه',
    'پیش از نوشتن یوزرنیم، همهٔ شرایط آن (طول، نویسه‌های مجاز و …) را به مشتری می‌گوید.',
  ],
  'bot.username.invalid': [
    'یوزرنیم نامعتبر',
    'وقتی یوزرنیم فرستاده‌شده با شرایط اعلام‌شده جور نیست.',
  ],
  'bot.username.taken': [
    'یوزرنیم تکراری',
    'وقتی یوزرنیم قبلاً روی همان سرور گرفته شده است؛ می‌گوید مبلغی کسر نشده.',
  ],
  'bot.username.exhausted': [
    'ناتوانی موقت در ساخت یوزرنیم خودکار',
    'وقتی همهٔ یوزرنیم‌های خودکار ساخته‌شده تکراری بودند؛ از مشتری می‌خواهد کمی بعد دوباره تلاش کند.',
  ],
  'bot.username.unavailable': [
    'یوزرنیم خودکار برای این خرید ممکن نیست',
    'وقتی تنظیمات خودکار پنل برای این خرید نمی‌تواند یوزرنیم بسازد؛ مشتری را به یوزرنیم دلخواه راهنمایی می‌کند.',
  ],
  'bot.username.mode_unavailable': [
    'یوزرنیم دلخواه دیگر مجاز نیست',
    'وقتی مشتری دکمهٔ یوزرنیم دلخواه را می‌زند ولی پنل دیگر آن را مجاز نمی‌داند.',
  ],
  'bot.username.stale': [
    'یوزرنیم رزروشده دیگر معتبر نیست',
    'یوزرنیم نگه‌داشته‌شده برای سفارش پرداخت‌نشده با قوانین فعلی جور نیست و آزاد شد؛ مشتری باید دوباره انتخاب کند.',
  ],

  // --- Discount ---------------------------------------------------------------------
  'bot.discount.applied': [
    'کد تخفیف اعمال شد',
    'تأیید کد تخفیف واردشده و مبلغی که از قیمت کم کرده است.',
  ],
  'bot.discount.limit': [
    'سقف استفادهٔ مشتری',
    'شما به سقف مجاز استفاده از این کد تخفیف رسیده‌اید.',
  ],
  'bot.discount.total': ['سقف کلی مصرف', 'ظرفیت استفاده از این کد تخفیف تمام شده است.'],
  'bot.discount.expired': ['انقضای تخفیف', 'مهلت استفاده از این کد تخفیف به پایان رسیده است.'],
  'bot.discount.inactive': ['تخفیف غیرفعال', 'این کد تخفیف در حال حاضر فعال نیست.'],
  'bot.discount.minimum': ['حداقل خرید', 'مبلغ خرید شما به حداقل لازم برای این تخفیف نرسیده است.'],
  'bot.discount.ineligible': [
    'شرایط مشتری',
    'شما در حال حاضر شرایط استفاده از این تخفیف را ندارید.',
  ],
  'bot.discount.product': [
    'محدودیت محصول',
    'این تخفیف برای محصول یا دستهٔ انتخاب‌شده قابل استفاده نیست.',
  ],
  'bot.discount.purpose': ['محدودیت نوع سفارش', 'این تخفیف برای این نوع خرید قابل استفاده نیست.'],
  'bot.discount.rejected': [
    'کد تخفیف پذیرفته نشد',
    'پیام عمومی وقتی توضیح دقیق می‌تواند وجود کد یا وضعیت آن را فاش کند.',
  ],
  'bot.discount.enter_button': [
    'دکمهٔ اعمال کد تخفیف',
    'دکمهٔ زیر خلاصهٔ خرید که مرحلهٔ وارد کردن کد تخفیف را باز می‌کند.',
  ],
  'bot.discount.remove_button': [
    'دکمهٔ حذف کد تخفیف',
    'کد واردشده را از سفارش برمی‌دارد و قیمت را دوباره محاسبه می‌کند.',
  ],
  'bot.discount.ask': ['درخواست کد تخفیف', 'از مشتری می‌خواهد کد تخفیف را در پیام بعدی بفرستد.'],
  'bot.discount.no_longer_valid': [
    'تخفیف دیگر معتبر نیست',
    'هنگام تأیید سفارش، وقتی تخفیفی که در خلاصه بود دیگر برقرار نیست؛ مبلغی کسر نشده و مشتری باید دوباره سفارش دهد.',
  ],

  // --- Trial ------------------------------------------------------------------------
  'bot.trial.unavailable': [
    'سرویس آزمایشی در دسترس نیست',
    'وقتی سرویس آزمایشی تنظیم نشده، سهمیهٔ مشتری تمام شده یا محصول آن در دسترس نیست.',
  ],
  'bot.trial.issued': [
    'سرویس آزمایشی در حال ساخت',
    'تأیید می‌کند سرویس آزمایشی در حال ساخته شدن است؛ لینک جداگانه فرستاده می‌شود.',
  ],
  'bot.trial.button': [
    'دکمهٔ سرویس آزمایشی در فروشگاه (بازنشسته)',
    'دیگر نمایش داده نمی‌شود؛ سرویس تست فقط از دکمهٔ خودش در منوی اصلی گرفته می‌شود و در مراحل خرید نیست.',
  ],
  'bot.trial.choose_panel': [
    'انتخاب سرور سرویس تست',
    'وقتی چند پنل سرویس تست دارند، از مشتری می‌خواهد یکی را انتخاب کند؛ پنل‌ها روی دکمه‌های زیر آن هستند.',
  ],
  'bot.trial.panel_button': [
    'دکمهٔ یک سرور سرویس تست',
    'یک پنل در انتخاب سرویس تست: نام نمایشی، حجم و مدت آن به ساعت.',
  ],
  'bot.trial.not_delivered': [
    'سرویس آزمایشی ساخته نشد',
    'وقتی سرویس آزمایشی روی پنل ساخته نشد؛ می‌گوید از سهمیهٔ مشتری کم نشده است.',
  ],

  // --- Appearance: custom emoji --------------------------------------------------
  'bot.appearance.test_message': [
    'پیام آزمایشی ظاهر ربات',
    'پیامی که دکمهٔ «ارسال پیام آزمایشی» صفحهٔ «ظاهر ربات» به چت تلگرام خود مدیر می‌فرستد؛ هر نشانگر {icon:…} آیکون سفارشی یا ایموجی جایگزین همان جایگاه را نشان می‌دهد.',
  ],

  // --- Custom service ---------------------------------------------------------------
  'bot.custom_service.button': [
    'دکمهٔ سرویس دلخواه',
    'دکمهٔ فروشگاه که خرید سرویس با حجم و مدت دلخواه را شروع می‌کند.',
  ],
  'bot.custom_service.back_button': [
    'دکمهٔ بازگشت به مکان‌ها',
    'زیر پرسش حجم و روز سرویس دلخواه؛ فهرست مکان‌ها را دوباره باز می‌کند و پنجرهٔ تایپ را می‌بندد.',
  ],
  'bot.custom_service.locations': [
    'انتخاب لوکیشن سرویس دلخواه',
    'از مشتری می‌خواهد لوکیشن سرویس دلخواه را از میان دکمه‌ها انتخاب کند.',
  ],
  'bot.custom_service.ask_volume': [
    'درخواست حجم سرویس دلخواه',
    'حجم مورد نظر را به گیگابایت می‌پرسد؛ پیام بعدی مشتری تا ده دقیقه به عنوان حجم خوانده می‌شود.',
  ],
  'bot.custom_service.invalid_volume': [
    'حجم نامعتبر سرویس دلخواه',
    'حجم واردشده عدد مثبت با حداکثر دو رقم اعشار نیست؛ مشتری می‌تواند دوباره بفرستد.',
  ],
  'bot.custom_service.volume_unpriced': [
    'حجم بدون قیمت در سرویس دلخواه',
    'حجم واردشده در بازهٔ مجاز است اما هیچ قاعدهٔ قیمتی آن را پوشش نمی‌دهد؛ حجم را مشکل معرفی می‌کند.',
  ],
  'bot.custom_service.days_unpriced': [
    'مدت بدون قیمت در سرویس دلخواه',
    'مدت واردشده در بازهٔ مجاز است اما هیچ قاعدهٔ قیمتی آن را پوشش نمی‌دهد؛ مدت را مشکل معرفی می‌کند.',
  ],
  'bot.custom_service.ask_days': [
    'درخواست مدت سرویس دلخواه',
    'پس از حجم، مدت را به روز می‌پرسد؛ پیام بعدی مشتری تا ده دقیقه به عنوان مدت خوانده می‌شود.',
  ],
  'bot.custom_service.invalid_days': [
    'مدت نامعتبر سرویس دلخواه',
    'تعداد روز واردشده عدد صحیح مثبت در محدودهٔ مجاز نیست؛ مشتری می‌تواند دوباره بفرستد.',
  ],
  'bot.custom_service.unavailable': [
    'سرویس دلخواه با این مشخصات ممکن نیست',
    'یک پیام برای همهٔ دلایل: قابلیت خاموش است، لوکیشن ارائه نمی‌شود، پنل ظرفیت ندارد یا قیمتی برای این حجم و مدت نیست.',
  ],
  'bot.custom_service.not_extendable': [
    'سرویس دلخواه قابل تمدید نیست',
    'تمدید یا افزایش حجم و زمان برای سرویس دلخواه ممکن نیست؛ خرید سرویس دلخواه تازه را پیشنهاد می‌کند.',
  ],
  'bot.custom_service.terms_changed': [
    'قیمت سرویس دلخواه تغییر کرده',
    'هنگام تأیید، وقتی قاعدهٔ قیمت یا لوکیشن از زمان پیش‌فاکتور تغییر کرده است؛ مبلغی کسر نشده.',
  ],

  // --- Wallet and top-up ------------------------------------------------------------
  'bot.wallet.balance': [
    'موجودی کیف پول',
    'موجودی کیف پول مشتری که از روی دفتر حساب محاسبه می‌شود.',
  ],
  'bot.wallet.summary': [
    'اطلاعات حساب کاربری (کیف پول)',
    'صفحهٔ کیف پول: شناسه و نام، موجودی، تعداد سرویس‌ها و پرداخت‌ها، زیرمجموعه‌ها، گروه کاربری و تاریخ و ساعت لحظهٔ نمایش.',
  ],
  'bot.wallet.phone_missing': [
    'خط شمارهٔ تلفن ثبت‌نشده',
    'متنی که در اطلاعات حساب به جای شمارهٔ تلفنِ ثبت‌نشده نمایش داده می‌شود.',
  ],
  'bot.wallet.phone_verified': [
    'خط شمارهٔ تلفن: ثبت‌شده',
    'متنی که در اطلاعات حساب برای مشتریی که شمارهٔ خودش را تأیید کرده نمایش داده می‌شود؛ خودِ شماره نمایش داده نمی‌شود.',
  ],
  'bot.wallet.phone_admin_verified': [
    'خط شمارهٔ تلفن: تأیید توسط مدیر',
    'متنی که در اطلاعات حساب برای مشتریی که مدیر او را از تأیید شماره معاف کرده نمایش داده می‌شود.',
  ],
  'bot.wallet.phone_not_accepted': [
    'خط شمارهٔ تلفن: ثبت‌شده، مجاز نیست',
    'متنی که در اطلاعات حساب برای شمارهٔ ارسالی غیرمجاز (مثلاً غیرایرانی) نمایش داده می‌شود.',
  ],
  'bot.wallet.group_customer': [
    'برچسب گروه کاربری: کاربر عادی',
    'نام گروه برای مشتری عادی در اطلاعات حساب.',
  ],
  'bot.wallet.group_reseller': [
    'برچسب گروه کاربری: نماینده',
    'نام گروه برای نمایندهٔ فعال در اطلاعات حساب.',
  ],
  'bot.wallet.insufficient': [
    'موجودی ناکافی',
    'وقتی پرداخت از کیف پول به دلیل کمبود موجودی رد می‌شود؛ مقدار کمبود را می‌گوید.',
  ],
  'bot.wallet.history_button': [
    'دکمهٔ تراکنش‌های کیف پول',
    'زیر موجودی کیف پول؛ ده تراکنش آخر را نشان می‌دهد و صفحه‌به‌صفحه در همان پیام ویرایش می‌شود.',
  ],
  'bot.wallet.history': [
    'فهرست تراکنش‌های کیف پول',
    'ده تراکنش آخر کیف پول مشتری، تازه‌ترین اول؛ هر خط تاریخ، مبلغ با علامت و نوع تراکنش است. فقط خواندنی است و موجودی را تغییر نمی‌دهد.',
  ],
  'bot.wallet.history_empty': [
    'کیف پول بدون تراکنش',
    'وقتی هنوز هیچ تراکنشی در کیف پول مشتری ثبت نشده است.',
  ],
  'bot.wallet.history_line_credit': [
    'خط تراکنش ورودی کیف پول',
    'یک خط از فهرست تراکنش‌ها برای پولی که وارد کیف پول شده: مبلغ، نوع تراکنش و زمان.',
  ],
  'bot.wallet.history_line_debit': [
    'خط تراکنش خروجی کیف پول',
    'یک خط از فهرست تراکنش‌ها برای پولی که از کیف پول کم شده: مبلغ، نوع تراکنش و زمان.',
  ],
  'bot.wallet.topup_button': [
    'دکمهٔ افزایش موجودی',
    'دکمهٔ زیر موجودی که شارژ کیف پول را شروع می‌کند.',
  ],
  'bot.wallet.open_button': [
    'دکمهٔ کیف پول',
    'دکمهٔ شیشه‌ای زیر پیام شارژ کیف پول که صفحهٔ کیف پول را در پیامی تازه باز می‌کند.',
  ],
  'bot.catalog.open_button': [
    'دکمهٔ خرید سرویس',
    'دکمهٔ شیشه‌ای زیر پیام شارژ کیف پول که فهرست خرید سرویس را در پیامی تازه باز می‌کند.',
  ],
  'bot.wallet.topup_choose': [
    'انتخاب مبلغ شارژ',
    'بالای دکمه‌های مبلغ‌های از پیش تعیین‌شدهٔ شارژ نمایش داده می‌شود.',
  ],
  'bot.wallet.gift_card_button': [
    'دکمهٔ کارت هدیه',
    'دکمهٔ زیر موجودی کیف پول که واردکردن کد کارت هدیه را شروع می‌کند؛ فقط وقتی قابلیت کارت هدیه روشن است.',
  ],
  'bot.wallet.gift_card_ask': [
    'درخواست کد کارت هدیه',
    'پس از زدن دکمهٔ کارت هدیه؛ پیام متنی بعدی مشتری تا ده دقیقه به‌عنوان کد خوانده می‌شود.',
  ],
  'bot.wallet.gift_card_redeemed': [
    'کارت هدیه پذیرفته شد',
    'وقتی کد درست است و مبلغ آن به کیف پول اضافه شده؛ مبلغ و موجودی پس از آن.',
  ],
  'bot.wallet.gift_card_limit': [
    'سقف استفاده از سری کارت',
    'شما به سقف مجاز استفاده از این سری کارت هدیه رسیده‌اید.',
  ],
  'bot.wallet.gift_card_own': [
    'کارت مصرف‌شدهٔ مشتری',
    'شما قبلاً از این کارت هدیه استفاده کرده‌اید.',
  ],
  'bot.wallet.gift_card_ineligible': ['شرایط دریافت هدیه', 'مشتری عضو گروه مجاز این دسته نیست.'],
  'bot.wallet.gift_card_invalid': ['قالب نامعتبر کارت', 'کد هدیه واردشده معتبر نیست.'],
  'bot.wallet.gift_card_rejected': [
    'کارت هدیه پذیرفته نشد',
    'پیام عمومی برای کد ناشناس، منقضی، غیرفعال یا مصرف‌شده توسط شخص دیگر.',
  ],
  'bot.wallet.gift_card_rate_limited': [
    'تلاش‌های ناموفق زیاد',
    'وقتی مشتری در یک ساعت گذشته چند کد نادرست فرستاده است؛ کد خوانده نمی‌شود.',
  ],
  'bot.wallet.gift_card_unavailable': [
    'کارت هدیه غیرفعال',
    'وقتی قابلیت کارت هدیه خاموش است و مشتری دکمهٔ قدیمی را زده یا کدی فرستاده است.',
  ],
  'bot.wallet.topup_unavailable': [
    'شارژ کیف پول غیرفعال',
    'وقتی شارژ درخواست شده ولی مبلغ یا حساب پرداختی فعالی تنظیم نشده است.',
  ],
  'bot.wallet.negative_balance': [
    'موجودی منفی کیف پول',
    'وقتی خرید رد می‌شود چون موجودی کیف پول منفی است و ابتدا باید شارژ شود.',
  ],
  'bot.wallet.topup_refused': [
    'مبلغ شارژ پذیرفته نشد',
    'وقتی مبلغ انتخاب‌شده دیگر ارائه نمی‌شود یا کمتر از حداقل است.',
  ],
  'bot.wallet.topup_credited': [
    'واریز شارژ کیف پول',
    'پس از تأیید شارژ، مبلغ واریزشده به کیف پول را به مشتری اعلام می‌کند.',
  ],
  'bot.wallet.topup_gift_credited': [
    'واریز هدیهٔ شارژ',
    'وقتی شارژ تأییدشده هدیه دارد، واریز جداگانهٔ هدیه را اعلام می‌کند.',
  ],
  'bot.wallet.topup_amount_prompt': [
    'درخواست مبلغ شارژ',
    'مبلغ شارژ را می‌پرسد و در صورت تنظیم، حداقل و حداکثر را هم می‌گوید؛ پیام بعدی مشتری تا ده دقیقه خوانده می‌شود.',
  ],
  'bot.wallet.topup_amount_invalid': ['مبلغ شارژ نامعتبر', 'متن واردشده عدد صحیح و مثبت نیست.'],
  'bot.wallet.topup_below_minimum': [
    'مبلغ شارژ کمتر از حداقل',
    'مبلغ واردشده کمتر از حداقل مجاز شارژ است.',
  ],
  'bot.wallet.topup_above_maximum': [
    'مبلغ شارژ بیشتر از حداکثر',
    'مبلغ واردشده بیشتر از حداکثر مجاز شارژ است.',
  ],
  'bot.wallet.topup_method_prompt': [
    'انتخاب روش پرداخت',
    'پرسش انتخاب روش پرداخت، هم برای شارژ کیف پول و هم برای پرداخت سفارش.',
  ],
  'bot.wallet.topup_method_button': [
    'دکمهٔ روش پرداخت',
    'دکمهٔ هر روش پرداخت در فهرست روش‌ها، وقتی هدیهٔ شارژ ندارد.',
  ],
  'bot.wallet.topup_method_gift_button': [
    'دکمهٔ روش پرداخت با هدیهٔ شارژ',
    'دکمهٔ روش پرداختی که برای شارژ کیف پول درصد هدیه دارد.',
  ],
  'bot.wallet.topup_close_button': [
    'دکمهٔ بستن فهرست روش‌های پرداخت',
    'فهرست روش‌های پرداخت را می‌بندد و به صفحهٔ قبل برمی‌گرداند؛ پرداختی ساخته نمی‌شود.',
  ],
  'bot.wallet.topup_closed': [
    'فهرست روش‌های پرداخت بسته شد',
    'پس از بستن فهرست، می‌گوید درخواستی ثبت نشده است.',
  ],
  'bot.wallet.topup_none_available': [
    'روش پرداختی برای این مبلغ نیست',
    'وقتی هیچ روش پرداختی همین حالا برای این مشتری و این مبلغ قابل استفاده نیست.',
  ],
  'bot.wallet.topup_expired': [
    'مهلت درخواست شارژ تمام شد',
    'دکمه‌ای که زده شده مربوط به درخواستی است که منقضی یا جایگزین شده است.',
  ],

  // --- Card-to-card payment and receipts --------------------------------------------
  'bot.payment.manual_instructions': [
    'راهنمای پرداخت دستی',
    'راهنمای پرداخت خارج از ربات و ارسال مدرک آن، همراه با مبلغ و کد پیگیری.',
  ],
  'bot.payment.transfer_instructions': [
    'فاکتور کارت‌به‌کارت',
    'فاکتور پرداخت: کد پیگیری پرداخت، مبلغ بدون کارمزد و کارمزد (فقط اگر کارمزد مشتری فعال باشد)، مبلغ قابل پرداخت، اطلاعات حساب مقصد و راهنمای پرداخت.',
  ],
  'bot.payment.destination.bank': [
    'خط نام بانک در فاکتور',
    'یک خط از اطلاعات حساب مقصد: بانکی که حساب در آن است.',
  ],
  'bot.payment.destination.holder': [
    'خط نام صاحب حساب در فاکتور',
    'یک خط از اطلاعات حساب مقصد: نامی که حساب به آن ثبت شده است.',
  ],
  'bot.payment.destination.card': [
    'خط شمارهٔ کارت در فاکتور',
    'یک خط از اطلاعات حساب مقصد: شمارهٔ کارت شانزده‌رقمی بدون فاصله.',
  ],
  'bot.payment.destination.sheba': [
    'خط شمارهٔ شبا در فاکتور',
    'یک خط از اطلاعات حساب مقصد: شمارهٔ شبا؛ فقط وقتی برای حساب ثبت شده است.',
  ],
  'bot.payment.copy_card_button': [
    'دکمهٔ کپی شمارهٔ کارت',
    'دکمه‌ای که شمارهٔ کارت را در حافظهٔ گوشی مشتری کپی می‌کند.',
  ],
  'bot.payment.retry_button': [
    'دکمهٔ پرداخت دوباره',
    'زیر اعلان پرداخت ردشده یا منقضی؛ انتخاب روش پرداخت سفارش (یا افزایش موجودی کیف پول) را باز می‌کند و خودش پرداختی ثبت نمی‌کند.',
  ],
  'bot.payment.copy_transfer_amount_button': [
    'دکمهٔ کپی مبلغ دقیق',
    'دکمه‌ای در فاکتور کارت‌به‌کارت تون پی که مبلغ دقیق واریز را فقط با ارقام و بدون جداکننده کپی می‌کند.',
  ],
  'bot.payment.copy_amount_button': [
    'دکمهٔ کپی مبلغ',
    'دکمه‌ای که مبلغ را بدون جداکننده و واحد، برای برنامهٔ بانکی کپی می‌کند.',
  ],
  'bot.payment.wallet_button': [
    'دکمهٔ پرداخت از کیف پول',
    'دکمه‌ای که مشتری برای پرداخت سفارش از موجودی کیف پول می‌زند.',
  ],
  'bot.payment.manual_button': [
    'دکمهٔ ثبت پرداخت (انتخاب روش پرداخت)',
    'روش‌های پرداخت قابل استفاده برای سفارش را فهرست می‌کند؛ خودش چیزی پرداخت نمی‌کند.',
  ],
  'bot.payment.unconfigured': [
    'روش پرداخت فعال نیست',
    'وقتی مشتری روشی را انتخاب می‌کند که در این مجموعه تنظیم نشده است.',
  ],
  'bot.payment.received_for_review': [
    'اعلام واریز ثبت شد',
    'پاسخ به اعلام «پرداخت را انجام دادم»؛ می‌گوید هنوز مبلغی دریافت یا تأیید نشده و نتیجه پس از بررسی اعلام می‌شود.',
  ],
  'bot.payment.sent_button': [
    'دکمهٔ اعلام واریز و ارسال رسید',
    'مشتری با آن اعلام می‌کند انتقال را انجام داده و ارسال رسید را شروع می‌کند.',
  ],
  'bot.payment.receipt_prompt': [
    'درخواست ارسال رسید',
    'پس از اعلام واریز، از مشتری می‌خواهد تصویر یا فایل رسید را در مهلت مشخص بفرستد.',
  ],
  'bot.payment.receipt_received': [
    'رسید دریافت شد',
    'تأیید می‌کند فایل رسید رسید و بررسی می‌شود؛ نمی‌گوید پرداخت تأیید شده است.',
  ],
  'bot.payment.receipt_not_expected': [
    'رسید بی‌موقع',
    'وقتی مشتری تصویر یا فایلی می‌فرستد ولی ربات منتظر رسیدی نیست؛ راه درست ارسال را می‌گوید.',
  ],
  'bot.payment.receipt_expired': [
    'مهلت ارسال رسید تمام شد',
    'رسید پس از پایان مهلت رسیده است؛ مشتری باید دوباره دکمهٔ ارسال رسید را بزند.',
  ],
  'bot.payment.receipt_limit': [
    'سقف تعداد رسید',
    'بیش از حد مجاز رسید برای یک پرداخت فرستاده شده است؛ رسیدهای قبلی بررسی می‌شوند.',
  ],
  'bot.payment.window_too_short': [
    'مهلت سفارش برای کارت‌به‌کارت کافی نیست',
    'وقتی از مهلت سفارش برای پرداخت کارت‌به‌کارت زمان کافی نمانده است؛ ثبت سفارش تازه را پیشنهاد می‌کند.',
  ],
  'bot.payment.cancel_button': [
    'دکمهٔ انصراف از پرداخت',
    'دکمه‌ای که مشتری برای انصراف از پرداخت کارت‌به‌کارتِ شروع‌شده می‌زند.',
  ],
  'bot.payment.cancel_confirm': [
    'پرسش تأیید انصراف از پرداخت',
    'پیش از انصراف می‌گوید کد پیگیری باطل می‌شود و این کار برگشت‌پذیر نیست.',
  ],
  'bot.order.order_code_line': [
    'سطر کد سفارش',
    'سطر «کد سفارش» که هنگام ارسال به ابتدای متن سفارشی‌شدهٔ قدیمی پیش‌فاکتور افزوده می‌شود، اگر آن متن کد سفارش را نداشته باشد.',
  ],
  'bot.payment.tracking_code_line': [
    'سطر کد پیگیری پرداخت',
    'سطر «کد پیگیری پرداخت» که هنگام ارسال به متن سفارشی‌شدهٔ قدیمی یک فاکتور درگاه افزوده می‌شود، اگر آن متن کد پیگیری را نداشته باشد.',
  ],
  'bot.payment.cancel_confirm_button': [
    'دکمهٔ تأیید انصراف از پرداخت',
    'تنها دکمه‌ای که پرداخت در انتظار را واقعاً لغو می‌کند.',
  ],
  'bot.payment.cancelled': [
    'پرداخت لغو شد',
    'تأیید انصراف از پرداخت؛ کد پیگیری قبلی باطل است ولی سفارش تا پایان مهلتش باز می‌ماند.',
  ],
  'bot.payment.rejected': [
    'پرداخت تأیید نشد (پیام به مشتری)',
    'به مشتری اعلام می‌کند مدیر انتقال او را بررسی و رد کرده است؛ همراه با دلیل.',
  ],
  'bot.payment.expired': [
    'مهلت پرداخت تمام شد',
    'به مشتری اعلام می‌کند مهلت پرداخت بدون تأیید تمام و پرداخت بسته شد.',
  ],
  'bot.payment.withdraw_under_review': [
    'انصراف از پرداختِ دارای رسید ممکن نیست',
    'وقتی مشتری می‌خواهد از پرداختی انصراف دهد که رسیدش را فرستاده؛ تا تصمیم مدیر ممکن نیست.',
  ],
  'bot.payment.transfer_under_review': [
    'پرداخت از کیف پول با واریز در حال بررسی',
    'وقتی مشتری پس از اعلام واریز می‌خواهد همان سفارش را از کیف پول بپردازد؛ چیزی کسر نشده است.',
  ],
  'bot.payment.not_pending': [
    'پرداخت دیگر در انتظار نیست',
    'وقتی مشتری روی پرداختی اقدام می‌کند که تأیید، لغو، رد یا منقضی شده است.',
  ],
  'bot.payment.gateway_late_credited': [
    'واریز پرداخت دیرهنگام به کیف پول',
    'وقتی درگاه پرداختی را پس از پایان مهلت تأیید کرده، استعلام درگاه آن را تأیید کرده و مبلغ به کیف پول مشتری واریز شده است؛ سفارش پرداخت نمی‌شود.',
  ],
  'bot.payment.receipt_credited_to_wallet': [
    'واریز مبلغ رسید به کیف پول',
    'وقتی مدیر به جای تأیید پرداخت، مبلغ رسید کارت‌به‌کارت را به کیف پول مشتری واریز کرده است.',
  ],
  'bot.refund.completed': [
    'بازپرداخت انجام شد',
    'به مشتری اعلام می‌کند بازپرداخت مدیر انجام شده است؛ به کیف پول یا خارج از ربات.',
  ],
  'bot.refund.digital_stars_completed': [
    'بازپرداخت استارز سفارش دیجیتال',
    'پس از تأیید بازپرداخت استارز به مشتری اطلاع می‌دهد.',
  ],

  // --- Online gateway and Telegram Stars --------------------------------------------
  'bot.payment.gateway_button': [
    'دکمهٔ پرداخت با درگاه',
    'دکمهٔ پرداخت از طریق درگاه آنلاین؛ فقط وقتی دست‌کم یک درگاه فعال و قابل استفاده است.',
  ],
  'bot.payment.gateway_choose': [
    'انتخاب درگاه پرداخت',
    'عنوان فهرست درگاه‌ها، وقتی بیش از یک درگاه آنلاین ارائه می‌شود.',
  ],
  'bot.payment.route_name_manual_transfer': [
    'نام پیش‌فرض روش کارت‌به‌کارت',
    'نامی که برای روش کارت‌به‌کارت نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.route_name_tonpays': [
    'نام پیش‌فرض درگاه تون پی وبسایت',
    'نامی که برای درگاه وبسایتی TonPays نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.route_name_tonpays_telegram': [
    'نام پیش‌فرض درگاه تون پی تلگرام',
    'نامی که برای درگاه تلگرامی TonPays (کارت‌به‌کارت در ربات) نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.route_name_tonpays_v2': [
    'نام پیش‌فرض درگاه تون‌پیز نسخهٔ ۲',
    'نامی که برای درگاه مستقل تون‌پیز نسخهٔ ۲ نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.route_name_nowpayments': [
    'نام پیش‌فرض درگاه ارز دیجیتال',
    'نامی که برای درگاه ارز دیجیتال NOWPayments نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.tonpays_web_pay_button': [
    'دکمهٔ پرداخت در سایت تون‌پیز',
    'وقتی فاکتور هم لینک سایت دارد و هم لینک ربات، کنار دکمهٔ ربات نمایش داده می‌شود.',
  ],
  'bot.payment.tonpays_bot_pay_button': [
    'دکمهٔ پرداخت در ربات تون‌پیز',
    'دکمه‌ای که فاکتور را در ربات تلگرام تون‌پیز باز می‌کند؛ وقتی «لینک پرداخت» درگاه تون‌پیز (وبسایت) روی ربات تلگرام باشد. لینک صفحهٔ وب همان دکمهٔ پرداخت آنلاین را دارد.',
  ],
  'bot.payment.nowpayments_pay_button': [
    'دکمهٔ پرداخت با ارز دیجیتال',
    'دکمه‌ای که صفحهٔ پرداخت NOWPayments را باز می‌کند؛ مشتری ارز دیجیتال را همان‌جا انتخاب می‌کند.',
  ],
  'bot.payment.nowpayments_in_review': [
    'پرداخت ارز دیجیتال در انتظار تأیید شبکه',
    'درگاه پیش از پایان مهلت، واریز مشتری را روی شبکه دیده و تا ۲۴ ساعت منتظر تأیید نهایی می‌ماند؛ از مشتری می‌خواهد دوباره پرداخت نکند.',
  ],
  'bot.payment.nowpayments_review_unresolved': [
    'پرداخت ارز دیجیتال نیازمند بررسی',
    'مبلغ دریافتی با فاکتور مطابقت ندارد یا مهلت تأیید بدون پاسخ قطعی تمام شده؛ پرداخت ناموفق اعلام نمی‌شود و مدیر آن را پیگیری می‌کند.',
  ],
  'bot.payment.route_name_centralpay': [
    'نام پیش‌فرض درگاه CentralPay',
    'نامی که برای درگاه CentralPay نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.centralpay_pay_button': [
    'دکمهٔ پرداخت با CentralPay',
    'دکمه‌ای که صفحهٔ پرداخت CentralPay را باز می‌کند؛ بازگشت مشتری از این صفحه به‌تنهایی پرداخت را تأیید نمی‌کند.',
  ],
  'bot.payment.centralpay_review_unresolved': [
    'پرداخت CentralPay نیازمند بررسی',
    'استعلام CentralPay مبلغ، کاربر یا شمارهٔ مرجعی متفاوت با این پرداخت گزارش کرده؛ پرداخت ناموفق اعلام نمی‌شود و مدیر آن را پیگیری می‌کند.',
  ],
  'bot.payment.route_name_tetrapay': [
    'نام پیش‌فرض درگاه تتراپی',
    'نامی که برای درگاه تتراپی نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.tetrapay_review_unresolved': [
    'پرداخت تتراپی نیازمند بررسی',
    'تأیید تتراپی برای پرداختی گزارش شد که مبلغ یا شناسهٔ سفارشش با این پرداخت یکی نیست؛ پرداخت ناموفق اعلام نمی‌شود و مدیر آن را پیگیری می‌کند.',
  ],
  'bot.payment.tetrapay_daily_limit': [
    'سقف روزانهٔ تتراپی پر شده',
    'پیامی که وقتی تتراپی به‌دلیل پر شدن سقف روزانه ساخت پرداخت را نپذیرفته نشان داده می‌شود؛ درگاه تا ساعت ۰۰:۰۰ به وقت تهران پنهان می‌ماند.',
  ],
  'bot.payment.tetrapay_amount_out_of_range': [
    'مبلغ خارج از محدودهٔ تتراپی',
    'پیامی که وقتی تتراپی مبلغ را خارج از محدودهٔ مجازش اعلام کرده نشان داده می‌شود، همراه با حداقل و حداکثر مجاز به تومان.',
  ],
  'bot.payment.route_name_rialit': [
    'نام پیش‌فرض درگاه ریالیت',
    'نامی که برای درگاه ریالیت نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.rialit_review_unresolved': [
    'پرداخت ریالیت نیازمند بررسی',
    'استعلام ریالیت برای پرداختی «پرداخت‌شده» گزارش داد که مبلغ، مبلغ پرداخت‌کننده یا شناسهٔ سفارشش با این پرداخت یکی نیست؛ پرداخت ناموفق اعلام نمی‌شود و مدیر آن را پیگیری می‌کند.',
  ],
  'bot.payment.rialit_amount_out_of_range': [
    'مبلغ خارج از محدودهٔ ریالیت',
    'پیامی که وقتی مبلغ قابل پرداخت (اصل مبلغ به‌اضافهٔ کارمزد درگاه) خارج از محدودهٔ ۵۰٬۰۰۰ تا ۱۰٬۰۰۰٬۰۰۰ تومان ریالیت است نشان داده می‌شود؛ پیش از هر درخواستی به ریالیت.',
  ],
  'bot.payment.rialit_misconfigured': [
    'تنظیم نادرست کارمزد ریالیت',
    'پیامی که وقتی هم کارمزد درگاه همین ربات و هم کارمزد پرداخت‌کنندهٔ ریالیت بیشتر از صفر است (یا ارقام پاسخ ریالیت با هم جور نیست) نشان داده می‌شود؛ لینک به مشتری داده نمی‌شود تا دو بار کارمزد نپردازد. فقط یکی از دو کارمزد باید روشن باشد: یا کارمزد این درگاه را در ربات صفر کنید یا کارمزد پرداخت‌کننده را در پنل ریالیت.',
  ],
  'bot.payment.route_name_custom': [
    'نام پیش‌فرض درگاه کاستوم',
    'نامی که برای درگاه کاستوم (پل پرداخت با پروتکل نکسا) نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.route_name_telegram_stars': [
    'نام پیش‌فرض روش تلگرام استارز',
    'نامی که برای پرداخت با تلگرام استارز نمایش داده می‌شود اگر مدیر نام دیگری برایش نگذاشته باشد.',
  ],
  'bot.payment.stars_invoice_order': [
    'خلاصهٔ فاکتور استارز برای سفارش',
    'خلاصهٔ پرداخت سفارش با تلگرام استارز بدون کارمزد: مبلغ، تعداد استارز و مهلت.',
  ],
  'bot.payment.stars_invoice_order_fee': [
    'خلاصهٔ فاکتور استارز برای سفارش با کارمزد',
    'خلاصهٔ پرداخت سفارش با تلگرام استارز وقتی کارمزد دارد: مبلغ سفارش، کارمزد، مبلغ قابل پرداخت، استارز و مهلت.',
  ],
  'bot.payment.stars_invoice_topup': [
    'خلاصهٔ فاکتور استارز برای شارژ کیف پول',
    'خلاصهٔ شارژ کیف پول با تلگرام استارز بدون کارمزد: مبلغ شارژ، تعداد استارز و مهلت.',
  ],
  'bot.payment.stars_invoice_topup_fee': [
    'خلاصهٔ فاکتور استارز برای شارژ با کارمزد',
    'خلاصهٔ شارژ کیف پول با تلگرام استارز وقتی کارمزد دارد؛ می‌گوید کارمزد به کیف پول واریز نمی‌شود.',
  ],
  'bot.payment.stars_invoice_title': [
    'عنوان فاکتور استارز',
    'عنوان پیام فاکتور تلگرام استارز؛ تلگرام فقط ۱ تا ۳۲ نویسه می‌پذیرد.',
  ],
  'bot.payment.stars_invoice_description': [
    'توضیح فاکتور استارز',
    'توضیح پیام فاکتور تلگرام استارز؛ تلگرام فقط ۱ تا ۲۵۵ نویسه می‌پذیرد.',
  ],
  'bot.payment.stars_price_label': [
    'برچسب مبلغ در فاکتور استارز',
    'برچسب تنها خط قیمت در فاکتور تلگرام استارز.',
  ],
  'bot.payment.checkout_in_progress': [
    'پرداخت استارز در حال انجام',
    'وقتی مشتری در میانهٔ پرداخت استارزِ تأییدشده می‌خواهد لغو یا روش دیگری انتخاب کند؛ از او می‌خواهد کمی صبر کند.',
  ],
  'bot.payment.stars_precheckout_refused': [
    'فاکتور استارز دیگر قابل پرداخت نیست',
    'متنی که تلگرام هنگام رد پرداخت استارز نشان می‌دهد؛ برای همهٔ دلایل یکسان است.',
  ],
  'bot.payment.digital_stars_out_of_stock': [
    'موجودی سفارش دیجیتال کافی نیست',
    'پس از تأیید هویت سفارش، وقتی رزرو همهٔ اقلام پیش از پرداخت استارز ممکن نباشد، تلگرام این پیام را نشان می‌دهد.',
  ],
  'bot.payment.fx_unavailable': [
    'نرخ ارز در دسترس نیست',
    'وقتی مشتری روشی با نرخ مرکزی ارز (مثل استارز در حالت نرخ مرکزی) را انتخاب می‌کند و نرخ قابل استفاده‌ای وجود ندارد؛ می‌گوید بعداً تلاش کند یا روش دیگری برگزیند.',
  ],
  'bot.payment.gateway_preparing': [
    'فاکتور درگاه در حال ساخت',
    'وقتی فاکتور درگاه هنوز ساخته نشده؛ همین پیام به‌محض آماده شدن فاکتور خودکار به فاکتور و دکمهٔ پرداخت تبدیل می‌شود.',
  ],
  'bot.payment.gateway_invoice': [
    'فاکتور پرداخت آنلاین',
    'فاکتور درگاه با دکمهٔ پرداخت: مبلغ و مهلت؛ می‌گوید پرداخت فقط پس از تأیید درگاه ثبت می‌شود.',
  ],
  'bot.payment.gateway_invoice_order_fee': [
    'فاکتور آنلاین سفارش با کارمزد',
    'فاکتور درگاه برای سفارشی که کارمزد درگاه دارد: مبلغ سفارش، کارمزد و مبلغ قابل پرداخت.',
  ],
  'bot.payment.gateway_invoice_topup_fee': [
    'فاکتور آنلاین شارژ کیف پول با کارمزد',
    'فاکتور درگاه برای شارژ کیف پولی که کارمزد درگاه دارد: مبلغ شارژ، کارمزد و مبلغ قابل پرداخت.',
  ],
  'bot.payment.gateway_pay_button': [
    'دکمهٔ پرداخت آنلاین',
    'دکمه‌ای که صفحهٔ پرداخت درگاه را باز می‌کند.',
  ],
  'bot.payment.gateway_check_button': [
    'دکمهٔ بررسی وضعیت پرداخت',
    'وضعیت پرداخت درگاه را دوباره بررسی می‌کند.',
  ],
  'bot.payment.gateway_confirmed': [
    'پرداخت درگاه تأیید شد',
    'درگاه پرداخت را تأیید کرد و ثبت شد؛ برای سفارش، تحویل جداگانه انجام می‌شود.',
  ],
  'bot.payment.gateway_late_credited_screen': [
    'پیام فاکتور پس از واریز پرداخت دیرهنگام',
    'جایگزین متن «منقضی شد» یا «نامشخص» روی پیام فاکتور، وقتی پرداخت دیرهنگام به کیف پول واریز شده است.',
  ],
  'bot.payment.gateway_failed': [
    'پرداخت درگاه تأیید نشد',
    'درگاه این پرداخت را قطعاً تأیید نکرد؛ مبلغی ثبت نشده و مشتری می‌تواند دوباره پرداخت کند.',
  ],
  'bot.payment.gateway_unavailable': [
    'درگاه در دسترس نیست',
    'درگاه به دلیل تنظیمات همین مجموعه یا حساب درگاه قابل استفاده نیست؛ مشکل از پرداخت مشتری نیست.',
  ],
  'bot.payment.amount_below_minimum': [
    'حداقل مبلغ روش پرداخت',
    'مبلغ قابل پرداخت و حداقل مبلغ روش انتخاب‌شده را نشان می‌دهد.',
  ],
  'bot.payment.amount_above_maximum': [
    'حداکثر مبلغ روش پرداخت',
    'مبلغ قابل پرداخت و حداکثر مبلغ روش انتخاب‌شده را نشان می‌دهد.',
  ],
  'bot.payment.gateway_busy': [
    'درگاه شلوغ است',
    'درگاه به خاطر محدودیت تعداد درخواست، ساخت فاکتور را چند بار رد کرد؛ فاکتوری ساخته نشده، مبلغی ثبت نشده و مشتری می‌تواند کمی بعد دوباره پرداخت کند.',
  ],
  'bot.payment.gateway_unknown': [
    'پاسخ درگاه دریافت نشد',
    'پاسخ درگاه برای ساخت فاکتور گم شد و لینکی نمایش داده نمی‌شود؛ چیزی پرداخت‌شده ثبت نشده است.',
  ],
  'bot.payment.gateway_no_link': [
    'درگاه لینک پرداخت نفرستاد',
    'درگاه ساخت فاکتور را اعلام کرد اما لینکی که مشتری بتواند باز کند برنگرداند؛ مبلغی ثبت نشده و مشتری می‌تواند پرداخت تازه‌ای شروع کند.',
  ],
  'bot.payment.gateway_closed': [
    'فاکتور درگاه بسته شده',
    'مهلت این فاکتور تمام شده یا بسته شده است؛ سفارش لغو نمی‌شود و مشتری می‌تواند پرداخت تازه‌ای شروع کند.',
  ],
  'bot.payment.tonpays_v2_card_invoice': [
    'فاکتور کارت‌به‌کارت تون‌پیز نسخهٔ 2',
    'برای فاکتور اختصاصی تلگرام، مبلغ دقیق ریالی، بانک، کارت مقصد و مهلت واریز را نشان می‌دهد و از مشتری می‌خواهد تصویر رسید را بفرستد.',
  ],
  'bot.payment.tonpays_v2_verify': [
    'احراز هویت پرداخت‌کننده در تون‌پیز',
    'وقتی تون‌پیز پیش از نمایش کارت مقصد احراز هویت می‌خواهد، به‌جای کارت فرستاده می‌شود.',
  ],
  'bot.payment.tonpays_v2_verify_button': [
    'دکمهٔ احراز هویت تون‌پیز',
    'صفحهٔ احراز هویت همان فاکتور را در تون‌پیز باز می‌کند.',
  ],
  'bot.payment.tonpays_v2_verification_blocked': [
    'پایان تلاش‌های احراز هویت تون‌پیز',
    'وقتی همهٔ تلاش‌های احراز هویت فاکتور ناموفق بوده و فاکتور دیگر پرداخت نمی‌شود.',
  ],
  'bot.payment.tonpays_v2_invoice_replaced': [
    'پیام جایگزینی فاکتور تون‌پیز',
    'متن فاکتور قبلی را پس از ارسال موفق پیام مرحلهٔ تازه به‌روز می‌کند.',
  ],
  'bot.payment.tonpays_v2_receipt_options': [
    'صفحهٔ گزینه‌های رسید تون‌پیز',
    'در زمان بررسی، مسیر ارسال تصویر تکمیلی همان واریز را نشان می‌دهد.',
  ],
  'bot.payment.tonpays_v2_receipt_options_button': [
    'دکمهٔ گزینه‌های رسید تون‌پیز',
    'صفحهٔ جداگانهٔ گزینه‌های رسید را از فاکتور در حال بررسی باز می‌کند.',
  ],
  'bot.payment.tonpays_v2_supplemental_receipt_button': [
    'دکمهٔ ارسال رسید تکمیلی تون‌پیز',
    'دریافت تصویر تکمیلی را تا پایان مهلت بررسی برای همان فاکتور باز می‌کند.',
  ],
  'bot.payment.tonpays_v2_receipt_prompt': [
    'درخواست تصویر رسید تون‌پیز نسخهٔ ۲',
    'قالب‌های مجاز تصویر، حداکثر حجم و مهلت فرستادن رسید را به مشتری می‌گوید.',
  ],
  'bot.payment.tonpays_v2_withdraw_button': [
    'دکمهٔ انصراف و درخواست بازگشت وجه',
    'در فاکتور کم‌واریز، پیام تأیید انصراف را باز می‌کند.',
  ],
  'bot.payment.tonpays_v2_withdraw_confirm': [
    'پیام تأیید انصراف از فاکتور تون‌پیز',
    'پیش از هدایت به صفحهٔ تون‌پیز، بسته‌شدن فاکتور و درخواست بازگشت کل مبلغ واریزی پس از ثبت کارت را توضیح می‌دهد.',
  ],
  'bot.payment.tonpays_v2_withdraw_continue_button': [
    'دکمهٔ تأیید و ادامه در تون‌پیز',
    'از پیام تأیید انصراف، مشتری را به صفحهٔ ثبت کارت و بازگشت وجه در تون‌پیز هدایت می‌کند.',
  ],
  'bot.payment.tonpays_v2_refund_page_button': [
    'دکمهٔ پیگیری بازگشت وجه تون‌پیز',
    'صفحهٔ بازگشت وجه همان فاکتور را در تون‌پیز باز می‌کند.',
  ],
  'bot.payment.open_invoice_notice': [
    'شما یک فاکتور باز دارید',
    'هنگام درخواست خرید یا شارژ جدید، جزئیات فاکتور قبلی را نشان می‌دهد و مشتری را برای تکمیل یا درخواست بازگشت وجه راهنمایی می‌کند.',
  ],
  'bot.payment.tonpays_v2_partial_review': [
    'کم‌واریزی پس از پایان مهلت تون‌پیز',
    'مبلغ ثبت‌شده و راه پیگیری یا انصراف را بدون دعوت به واریز مجدد نشان می‌دهد.',
  ],
  'bot.payment.tonpays_v2_waiting_for_evidence': [
    'انتظار تأیید پرداخت تون‌پیز نسخهٔ 2',
    'وقتی تأیید معتبر پرداخت هنوز دریافت نشده، از مشتری می‌خواهد وضعیت همان فاکتور را بررسی کند و دوباره پرداخت نکند.',
  ],
  'bot.payment.tonpays_v2_refund_card_prompt': [
    'فرم تأیید کارت عودت تون‌پیز نسخهٔ 2',
    'برای ثبت کارت عودت اضافه‌پرداخت، از مشتری شماره، نام صاحب کارت و تأیید صریح می‌خواهد.',
  ],
  'bot.payment.tonpays_v2_refund_destination_due': [
    'در انتظار ثبت کارت عودت تون‌پیز نسخهٔ 2',
    'مبلغ دقیق اضافه‌پرداخت را با دکمهٔ ثبت کارت نشان می‌دهد. وضعیت پرداخت فاکتور جداگانه بررسی می‌شود.',
  ],
  'bot.payment.tonpays_v2_refund_pending': [
    'عودت اضافه‌پرداخت تون‌پیز نسخهٔ 2 در انتظار پردازش',
    'مبلغ عودت و کارت مقصد پوشیده را در صورت وجود نشان می‌دهد. نتیجهٔ واریز هنوز تأیید نشده است.',
  ],
  'bot.payment.tonpays_v2_refund_paid': [
    'عودت اضافه‌پرداخت تون‌پیز نسخهٔ 2 واریز شد',
    'پس از تأیید واریز مبلغ اضافه به کارت مقصد، نتیجه و مبلغ عودت را به مشتری نشان می‌دهد.',
  ],
  'bot.payment.tonpays_v2_refund_rejected': [
    'عودت اضافه‌پرداخت تون‌پیز نسخهٔ 2 رد شد',
    'رد درخواست عودت توسط تون‌پیز را اعلام می‌کند و راه پیگیری از پشتیبانی را می‌گوید.',
  ],
  'bot.payment.tonpays_v2_refund_cancelled': [
    'عودت اضافه‌پرداخت تون‌پیز نسخهٔ 2 لغو شد',
    'لغو درخواست عودت در تون‌پیز را اعلام می‌کند و راه پیگیری از پشتیبانی را می‌گوید.',
  ],
  'bot.payment.gateway_card_invoice': [
    'فاکتور کارت‌به‌کارت تون پی تلگرام',
    'شماره کارت مقصدی که تون پی اعلام کرده، مبلغ قابل پرداخت و مهلت، با دکمه‌های ارسال فیش، تعویض کارت و بررسی وضعیت.',
  ],
  'bot.payment.gateway_card_receipt_sent': [
    'فیش برای تون پی ارسال شد',
    'فیش مشتری در حال ارسال برای تون پی است یا تون پی آن را بدون شروع بررسی دریافت کرده؛ هنوز چیزی تأیید نشده است.',
  ],
  'bot.payment.gateway_card_receipt_refused': [
    'فیش توسط تون پی پذیرفته نشد',
    'تون پی تصویر را به‌عنوان فیش نپذیرفت یا ارسال آن ممکن نشد؛ از مشتری می‌خواهد پیش از پایان مهلت عکس واضح‌تری بفرستد.',
  ],
  'bot.payment.gateway_card_changing': [
    'در حال تعویض کارت',
    'درخواست کارت جدید برای تون پی فرستاده شده و کارت جدید پس از آماده شدن در همین پیام نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_card_unconfirmed': [
    'کارت تأیید نشد',
    'پاسخ تون پی برای تعویض کارت گم شد؛ کارتی نمایش داده نمی‌شود و مشتری می‌تواند فیش واریز قبلی را بفرستد یا وضعیت را بررسی کند.',
  ],
  'bot.payment.gateway_card_missing': [
    'تون پی کارتی نفرستاد',
    'تون پی ساخت فاکتور را اعلام کرد اما شماره کارتی برنگرداند؛ مبلغی ثبت نشده و مشتری می‌تواند پرداخت تازه‌ای شروع کند.',
  ],
  'bot.payment.gateway_in_review': [
    'فیش در حال بررسی تون پی',
    'تون پی پیش از پایان مهلت دریافت فیش را تأیید کرده و تا ۲۴ ساعت آن را بررسی می‌کند؛ از مشتری می‌خواهد دوباره پرداخت نکند.',
  ],
  'bot.payment.gateway_review_unresolved': [
    'نتیجهٔ بررسی تون پی نامعلوم',
    'مهلت بررسی تون پی بدون پاسخ قطعی تمام شده؛ پرداخت ناموفق اعلام نمی‌شود و مدیر آن را پیگیری می‌کند.',
  ],
  'bot.payment.gateway_receipt_button': [
    'دکمهٔ ارسال فیش برای تون پی',
    'درخواست عکس فیش واریزی را برای همین پرداخت باز می‌کند؛ فیش برای تون پی فرستاده می‌شود، نه برای بررسی دستی.',
  ],
  'bot.payment.gateway_change_card_button': [
    'دکمهٔ تعویض کارت',
    'از تون پی کارت مقصد دیگری می‌خواهد؛ فقط وقتی تون پی اجازه دهد نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_card_check_button': [
    'دکمهٔ بررسی وضعیت تون پی تلگرام',
    'وضعیت ذخیره‌شدهٔ پرداخت را نشان می‌دهد و استعلام بعدی از تون پی را جلو می‌اندازد.',
  ],
  'bot.payment.gateway_receipt_prompt': [
    'درخواست عکس فیش برای تون پی',
    'از مشتری یک عکس فیش (حداکثر ۱۰ مگابایت، بدون فایل یا ویدیو) تا زمان اعلام‌شده می‌خواهد.',
  ],
  'bot.payment.gateway_receipt_queued': [
    'فیش دریافت شد و در حال ارسال است',
    'عکس فیش دریافت شده و برای تون پی فرستاده می‌شود؛ نتیجه در پیام پرداخت نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_receipt_photo_only': [
    'فقط عکس فیش پذیرفته می‌شود',
    'وقتی مشتری به جای عکس، فایل یا چیز دیگری می‌فرستد؛ چیزی ذخیره یا ارسال نمی‌شود.',
  ],
  'bot.payment.gateway_receipt_already_sent': [
    'همان عکس فیش دوباره فرستاده شد',
    'وقتی مشتری همان عکسی را می‌فرستد که پیش‌تر برای این پرداخت فرستاده و کارش تمام شده است؛ چیزی ارسال نمی‌شود و عکس دیگری خواسته می‌شود.',
  ],
  'bot.payment.gateway_receipt_too_large': [
    'عکس فیش بزرگ‌تر از ۱۰ مگابایت',
    'وقتی عکس فیش از ۱۰ مگابایت بزرگ‌تر است؛ از مشتری عکس کوچک‌تری می‌خواهد.',
  ],
  'bot.payment.gateway_card_underpaid': [
    'فاکتور کم‌پرداخت‌شده تون پی',
    'مبلغ واریزی کمتر از فاکتور بوده؛ مبلغ و کارت مابقی، دکمه‌های کپی و ارسال رسید مابقی نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_card_underpaid_receipt_sent': [
    'رسید مابقی برای تون پی ارسال شد',
    'رسید مابقی در حال ارسال است یا تون پی آن را دریافت کرده؛ هنوز چیزی تأیید نشده است.',
  ],
  'bot.payment.gateway_card_underpaid_unavailable': [
    'اطلاعات مابقی در دسترس نیست',
    'تون پی کم‌پرداختی را اعلام کرده اما کارت یا شناسهٔ مابقی را نفرستاده؛ از مشتری می‌خواهد وضعیت را دوباره بررسی کند.',
  ],
  'bot.payment.gateway_card_overpaid': [
    'فاکتور بیش‌پرداخت‌شده تون پی',
    'مبلغ واریزی بیشتر از فاکتور بوده؛ از مشتری می‌خواهد کارت بازگشت وجه را ثبت کند.',
  ],
  'bot.payment.gateway_card_overpaid_pending': [
    'بازگشت مبلغ اضافه در حال بررسی',
    'درخواست بازگشت وجه برای تون پی ثبت شده؛ کارت فقط به‌صورت پوشیده نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_refund_card_prompt': [
    'درخواست کارت بازگشت وجه',
    'از مشتری شمارهٔ کارت و نام صاحب کارت را در دو خط می‌خواهد.',
  ],
  'bot.payment.gateway_refund_card_invalid': [
    'اطلاعات کارت بازگشت وجه نامعتبر است',
    'قالب شمارهٔ کارت یا نام صاحب کارت درست نبود؛ چیزی ذخیره یا ارسال نشد.',
  ],
  'bot.payment.gateway_refund_requested': [
    'کارت بازگشت وجه ثبت شد',
    'کارت بازگشت وجه پذیرفته شد و درخواست برای ارسال به تون پی صف شد؛ کارت پوشیده نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_refund_not_allowed': [
    'بازگشت وجه مجاز نیست',
    'تون پی بازگشت وجه را برای این فاکتور نپذیرفته است.',
  ],
  'bot.payment.gateway_refund_card_refused': [
    'شمارهٔ کارت بازگشت وجه پذیرفته نشد',
    'تون پی شمارهٔ کارت را نپذیرفته؛ مشتری می‌تواند دوباره ثبت کند.',
  ],
  'bot.payment.gateway_refund_holder_refused': [
    'نام صاحب کارت بازگشت وجه پذیرفته نشد',
    'تون پی نام صاحب کارت را نپذیرفته؛ مشتری می‌تواند دوباره ثبت کند.',
  ],
  'bot.payment.gateway_refund_already_open': [
    'درخواست بازگشت وجه از قبل باز است',
    'برای این فاکتور بازگشت وجه ثبت شده؛ درخواست دوباره‌ای فرستاده نمی‌شود.',
  ],
  'bot.payment.gateway_refund_unknown': [
    'پاسخ درخواست بازگشت وجه گم شد',
    'نتیجهٔ درخواست بازگشت وجه نامعلوم است؛ درخواست دوباره خودکار فرستاده نمی‌شود.',
  ],
  'bot.payment.gateway_cancel_confirm': [
    'پرسش لغو فاکتور',
    'پیش از لغو فاکتور در انتظار پرداخت از مشتری تأیید می‌گیرد.',
  ],
  'bot.payment.gateway_cancel_requested': [
    'در حال لغو فاکتور',
    'درخواست لغو برای تون پی صف یا ارسال شده و نتیجه در همین پیام می‌آید.',
  ],
  'bot.payment.gateway_cancelled': [
    'فاکتور لغو شد',
    'فاکتور به درخواست مشتری لغو شد و مبلغی ثبت نشد.',
  ],
  'bot.payment.gateway_cancel_not_allowed_processing': [
    'لغو در حال بررسی مجاز نیست',
    'فاکتور در حال بررسی رسید است و تون پی لغو را نمی‌پذیرد.',
  ],
  'bot.payment.gateway_cancel_not_allowed_less': [
    'لغو فاکتور کم‌پرداخت مجاز نیست',
    'فاکتور کم‌پرداخت شده و تا پرداخت مابقی لغو نمی‌شود.',
  ],
  'bot.payment.gateway_cancel_not_allowed_more': [
    'لغو فاکتور بیش‌پرداخت مجاز نیست',
    'فاکتور بیش‌پرداخت شده و تا ثبت کارت بازگشت وجه لغو نمی‌شود.',
  ],
  'bot.payment.gateway_not_pending': [
    'فاکتور دیگر در انتظار پرداخت نیست',
    'تون پی اعلام کرده فاکتور در وضعیت انتظار پرداخت نیست؛ درخواست انجام نشد.',
  ],
  'bot.payment.gateway_cancel_unknown': [
    'پاسخ درخواست لغو گم شد',
    'نتیجهٔ لغو نامعلوم است؛ درخواست دوباره خودکار فرستاده نمی‌شود.',
  ],
  'bot.payment.gateway_cancel_rate_limited': [
    'لغو فاکتور به‌خاطر محدودیت تعداد درخواست انجام نشد',
    'تون‌پی درخواست لغو مشتری را به‌خاطر محدودیت تعداد درخواست نپذیرفت؛ پاسخ روشن است (کاری انجام نشد). فاکتور هنوز لغو نشده، دکمهٔ لغو می‌ماند و از مشتری می‌خواهد دوباره پرداخت نکند. پاسخ گم‌شده (قطع ارتباط، خطای سرور) همچنان متن «پاسخ درخواست لغو گم شد» را می‌بیند.',
  ],
  'bot.payment.gateway_cancel_rate_limited_closed': [
    'لغو فاکتور به‌خاطر محدودیت تعداد درخواست انجام نشد (دکمهٔ لغو دیگر نیست)',
    'همان پیام محدودیت تعداد درخواست، برای فاکتوری که دکمهٔ لغو دیگر روی آن نیست: از مشتری نمی‌خواهد دوباره «لغو فاکتور» را بزند؛ فقط می‌گوید فاکتور لغو نشده، اگر واریز کرده رسید را بفرستد و دوباره پرداخت نکند.',
  ],
  'bot.payment.gateway_cancel_already_cancelled': [
    'فاکتور قبلاً لغو شده',
    'مشتری روی دکمهٔ لغو فاکتوری زد که لغو آن پیش‌تر قطعی شده است؛ چیزی برای تون پی فرستاده نمی‌شود.',
  ],
  'bot.payment.gateway_buyer_pending': [
    'فاکتور باز در انتظار پرداخت',
    'مشتری فاکتور باز دارد و فاکتور تازه ساخته نشد؛ دکمه‌ای فاکتور باز را نشان می‌دهد.',
  ],
  'bot.payment.gateway_buyer_processing': [
    'فاکتور باز در حال بررسی',
    'فاکتور باز مشتری در حال بررسی است و فاکتور تازه ساخته نشد.',
  ],
  'bot.payment.gateway_buyer_less': [
    'فاکتور باز کم‌پرداخت‌شده',
    'فاکتور باز مشتری کم‌پرداخت شده؛ فاکتور تازه ساخته نشد و مشتری به فاکتور باز هدایت می‌شود.',
  ],
  'bot.payment.gateway_buyer_more': [
    'فاکتور باز بیش‌پرداخت‌شده',
    'فاکتور باز مشتری بیش‌پرداخت شده؛ فاکتور تازه ساخته نشد و مشتری به فاکتور باز هدایت می‌شود.',
  ],
  'bot.payment.gateway_card_rejected': [
    'پرداخت توسط تون پی رد شد',
    'تون پی پرداخت را رد کرده و دلیل‌های اعلام‌شده را نشان می‌دهد؛ مبلغی ثبت نشده است.',
  ],
  'bot.payment.gateway_card_receipt_empty': [
    'تصویر رسید خالی بود',
    'تون پی تصویر خالی را نپذیرفته؛ کارت دوباره نشان داده می‌شود.',
  ],
  'bot.payment.gateway_card_receipt_invoice': [
    'رسید با فاکتور مطابقت نداشت',
    'تون پی رسید را به فاکتور مربوط نکرد؛ مشتری وضعیت را بررسی می‌کند.',
  ],
  'bot.payment.gateway_cancel_button': [
    'دکمهٔ لغو فاکتور تون پی',
    'فاکتور در انتظار پرداخت را پس از یک پرسش لغو می‌کند؛ فقط برای فاکتور pending نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_cancel_confirm_button': [
    'دکمهٔ تأیید لغو فاکتور',
    'لغو را برای تون پی ثبت می‌کند.',
  ],
  'bot.payment.gateway_remainder_receipt_button': [
    'دکمهٔ ارسال رسید مابقی',
    'رسید واریز مابقی را برای تون پی می‌فرستد؛ فقط برای فاکتور کم‌پرداخت‌شده نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_refund_card_button': [
    'دکمهٔ ثبت کارت بازگشت وجه',
    'شمارهٔ کارت و نام صاحب کارت را برای بازگرداندن مبلغ اضافه می‌گیرد؛ فقط برای فاکتور بیش‌پرداخت‌شده نمایش داده می‌شود.',
  ],
  'bot.payment.gateway_open_invoice_button': [
    'دکمهٔ مشاهدهٔ فاکتور باز',
    'فاکتور بازی را که مانع ساخت فاکتور تازه شده نشان می‌دهد.',
  ],

  // --- My services ------------------------------------------------------------------
  'bot.service.list_empty': ['مشتری سرویسی ندارد', 'وقتی مشتری هنوز هیچ سرویسی ندارد.'],
  'bot.service.list_heading': [
    'عنوان کوتاه فهرست سرویس‌ها',
    'عنوانی که بالای فهرست سرویس‌های خریداری‌شدهٔ مشتری می‌آید.',
  ],
  'bot.service.list': [
    'صفحهٔ سرویس‌های من',
    'صفحهٔ فهرست سرویس‌ها بالای دکمه‌های هر سرویس، با شمارهٔ صفحه و تعداد کل.',
  ],
  'bot.service.list_more': [
    'دکمهٔ سرویس‌های بیشتر',
    'دکمه‌ای که صفحهٔ بعد سرویس‌های مشتری را نشان می‌دهد.',
  ],
  'bot.service.list_item_button': [
    'دکمهٔ هر سرویس در فهرست',
    'دکمهٔ هر سرویس در فهرست سرویس‌ها با نام کاربری آن روی پنل. نشانگر و رنگ دکمه خودکار از وضعیت، تاریخ انقضا و مصرف سرویس به دست می‌آید: سبز برای سرویس فعال، قرمز برای سرویس منقضی، تمام‌شده یا خاموش.',
  ],
  'bot.service.search_label_button': [
    'دکمهٔ برچسب جست‌وجو',
    'دکمهٔ برچسب ردیف جست‌وجو که مانند دکمهٔ کنارش جست‌وجو را باز می‌کند.',
  ],
  'bot.service.search_button': [
    'دکمهٔ جست‌وجوی سرویس',
    'جست‌وجو بر اساس نام کاربری سرویس را باز می‌کند.',
  ],
  'bot.service.page_button': [
    'نشانگر شمارهٔ صفحهٔ سرویس‌ها',
    'دکمهٔ میان پیکان‌ها که شمارهٔ صفحه را نشان می‌دهد.',
  ],
  'bot.service.prev_page_button': ['دکمهٔ صفحهٔ قبل سرویس‌ها', 'صفحهٔ قبل فهرست سرویس‌ها.'],
  'bot.service.next_page_button': ['دکمهٔ صفحهٔ بعد سرویس‌ها', 'صفحهٔ بعد فهرست سرویس‌ها.'],
  'bot.service.back_to_menu_button': [
    'دکمهٔ بازگشت به منو از فهرست سرویس‌ها',
    'از فهرست سرویس‌ها به منوی اصلی برمی‌گرداند.',
  ],
  'bot.service.search_prompt': [
    'درخواست عبارت جست‌وجو',
    'نام کاربری سرویس یا ابتدای آن را از مشتری می‌پرسد.',
  ],
  'bot.service.search_results': ['عنوان نتایج جست‌وجو', 'عنوان بالای نتایج جست‌وجوی سرویس.'],
  'bot.service.search_none': [
    'نتیجه‌ای در جست‌وجو پیدا نشد',
    'هیچ‌کدام از سرویس‌های مشتری با عبارت جست‌وجو جور نیست.',
  ],
  'bot.service.search_invalid': [
    'عبارت جست‌وجو نامعتبر',
    'عبارت جست‌وجو خالی یا بیش از حد طولانی است.',
  ],
  'bot.service.not_found': [
    'سرویس در دسترس نیست',
    'وقتی مشتری روی سرویسی اقدام می‌کند که متعلق به او نیست یا وجود ندارد.',
  ],
  'bot.service.detail': [
    'جزئیات سرویس برای مشتری',
    'اطلاعات یک سرویس برای صاحب آن: وضعیت، مصرف و انقضا بر اساس آخرین همگام‌سازی.',
  ],
  'bot.service.card': [
    'کارت مدیریت سرویس',
    'کارت اصلی مدیریت سرویس برای مشتری: وضعیت، نام، موقعیت، حجم، مصرف، انقضا، آخرین اتصال و یادداشت.',
  ],
  'bot.service.state_pending_provision': [
    'وضعیت سرویس: در حال ساخت',
    'متن وضعیت در کارت سرویس، وقتی سرویس هنوز ساخته نشده است.',
  ],
  'bot.service.state_active': ['وضعیت سرویس: فعال', 'متن وضعیت در کارت سرویس فعال.'],
  'bot.service.state_suspended': [
    'وضعیت سرویس: خاموش',
    'متن وضعیت در کارت سرویسی که موقتاً غیرفعال شده است.',
  ],
  'bot.service.state_expired': [
    'وضعیت سرویس: منقضی',
    'متن وضعیت در کارت سرویسی که زمانش تمام شده است — حتی اگر وضعیتش هنوز «فعال» ثبت شده باشد.',
  ],
  'bot.service.state_exhausted': [
    'وضعیت سرویس: حجم تمام‌شده',
    'متن وضعیت در کارت سرویسی که حجم مصرفی‌اش به سقف رسیده و زمانش هنوز باقی است.',
  ],
  'bot.service.state_terminated': [
    'وضعیت سرویس: حذف‌شده',
    'متن وضعیت در کارت سرویسی که به پایان رسیده و حذف شده است.',
  ],
  'bot.service.state_working': [
    'وضعیت سرویس: در حال اعمال درخواست',
    'متن وضعیت در کارت سرویس تا وقتی خاموش/روشن کردن، تغییر لینک یا تغییر لوکیشن هنوز روی سرور نهایی نشده است؛ دکمه‌های عملیات تا پاسخ نهایی نمایش داده نمی‌شوند.',
  ],
  'bot.service.status_with_notice': [
    'وضعیت سرویس همراه با یک اطلاعیه',
    'وقتی کارت سرویس دربارهٔ آخرین درخواست یک خط توضیح دارد: وضعیت و سپس همان خط.',
  ],
  'bot.service.notice_action_failed': [
    'اطلاعیهٔ انجام نشدن درخواست',
    'روی همان کارت سرویس، وقتی خاموش/روشن کردن یا تغییر لینک قطعاً روی سرور انجام نشد.',
  ],
  'bot.service.state_unreconciled': [
    'وضعیت سرویس: در حال بررسی',
    'متن وضعیت وقتی پاسخ پنل گم شده و وضعیت سرویس باید دوباره از پنل خوانده شود.',
  ],
  'bot.service.traffic_value': [
    'نمایش مقدار حجم',
    'نحوهٔ نمایش یک مقدار حجم با واحد آن در کارت سرویس.',
  ],
  'bot.service.traffic_unknown': [
    'حجم هنوز خوانده نشده',
    'وقتی مصرف سرویس هنوز از پنل خوانده نشده است؛ به جای صفر نمایش داده می‌شود.',
  ],
  'bot.service.remaining_value': [
    'نمایش حجم باقی‌مانده',
    'حجم باقی‌مانده و درصد آن از کل حجم در کارت سرویس.',
  ],
  'bot.service.remaining_unlimited': [
    'حجم باقی‌ماندهٔ نامحدود',
    'حجم باقی‌مانده برای سرویس با حجم نامحدود.',
  ],
  'bot.service.no_expiry': [
    'خط بدون تاریخ انقضا',
    'خط تاریخ انقضا برای سرویسی که محدودیت زمانی ندارد.',
  ],
  'bot.service.last_seen_at': [
    'زمان آخرین اتصال',
    'آخرین زمان اتصال، وقتی پنل آن را گزارش کرده است.',
  ],
  'bot.service.last_seen_never': [
    'هرگز متصل نشده',
    'وقتی پنل گزارش می‌دهد این حساب هرگز متصل نشده است.',
  ],
  'bot.service.last_seen_unavailable': [
    'آخرین اتصال در دسترس نیست',
    'وقتی پنل زمان آخرین اتصال را گزارش نمی‌کند.',
  ],
  'bot.service.rotate_hint': [
    'راهنمای تغییر لینک زیر کارت سرویس',
    'توضیح زیر کارت سرویس، فقط وقتی دکمهٔ تغییر لینک نمایش داده می‌شود.',
  ],
  'bot.service.refresh_button': [
    'دکمهٔ به‌روزرسانی اطلاعات سرویس',
    'خواندن مصرف سرویس از پنل را در صف می‌گذارد.',
  ],
  'bot.service.refresh_requested': [
    'درخواست به‌روزرسانی ثبت شد',
    'خواندن از پنل در صف است و نتیجه در پیام جداگانه می‌آید.',
  ],
  'bot.service.refresh_too_soon': [
    'به‌روزرسانی زودتر از حد مجاز',
    'اطلاعات به‌تازگی خوانده شده است و درخواست تازه‌ای ثبت نمی‌شود.',
  ],
  'bot.service.link_button': [
    'دکمهٔ لینک اشتراک',
    'لینک اشتراک فعلی را دوباره می‌فرستد؛ لینک تازه نمی‌سازد.',
  ],
  'bot.service.blocks_button': [
    'دکمهٔ مدیریت دسترسی برنامه‌ها',
    'فهرست محدودیت برنامه‌ها را از صفحهٔ سرویس باز می‌کند.',
  ],
  'bot.service.blocks_screen': [
    'عنوان فهرست دسترسی برنامه‌ها',
    'بالاتر از فهرست برنامه‌های سرویس نمایش داده می‌شود.',
  ],
  'bot.service.blocks_unavailable': [
    'پیام خطای خواندن محدودیت برنامه‌ها',
    'وقتی دریافت یا تأیید وضعیت محدودیت‌ها ممکن نیست، نمایش داده می‌شود.',
  ],
  'bot.service.blocks_busy': [
    'پیام شلوغی مدیریت دسترسی برنامه‌ها',
    'وقتی ظرفیت پردازش درخواست‌های محدودیت پر است، از مشتری می‌خواهد کمی بعد تلاش کند.',
  ],
  'bot.service.blocks_changed': [
    'تأیید تغییر محدودیت برنامه',
    'پس از تأیید ریک‌پنل، مشتری را به به‌روزرسانی اشتراک در برنامهٔ اتصال راهنمایی می‌کند.',
  ],
  'bot.service.blocks_discard_locked': [
    'لغو انتخاب‌های قفل‌شده',
    'دکمهٔ حذف تغییرات قفل‌شده از پیش‌نویس.',
  ],
  'bot.service.blocks_inherited': [
    'دکمهٔ برنامهٔ قفل‌شده توسط مدیر',
    'برنامه‌ای را نشان می‌دهد که محدودیتش از حساب ریک‌پنل به ارث رسیده است.',
  ],
  'bot.service.blocks_blocked': [
    'دکمهٔ برنامهٔ مسدود',
    'نام برنامهٔ مسدود را نشان می‌دهد و برای رفع محدودیت به کار می‌رود.',
  ],
  'bot.service.blocks_allowed': [
    'دکمهٔ برنامهٔ مجاز',
    'نام برنامهٔ مجاز را نشان می‌دهد و برای مسدودسازی به کار می‌رود.',
  ],
  'bot.service.blocks_cooldown': [
    'دکمهٔ برنامه در انتظار امکان تغییر',
    'نام برنامه و زمان اعلام‌شده از ریک‌پنل تا امکان تغییر را نشان می‌دهد.',
  ],
  'bot.service.blocks_save': [
    'ثبت گروهی محدودیت برنامه‌ها',
    'دکمهٔ ثبت انتخاب‌ها با تعداد تغییرات.',
  ],
  'bot.service.blocks_back': ['بازگشت از مدیریت دسترسی برنامه‌ها', 'دکمهٔ بازگشت به مشخصات سرویس.'],
  'bot.service.blocks_back_alert': [
    'هشدار تغییرات ثبت‌نشدهٔ دسترسی',
    'هشدار پیش از بازگشت به مشخصات سرویس.',
  ],
  'bot.service.blocks_cooldown_alert': [
    'هشدار قفل موقت دستهٔ برنامه‌ها',
    'زمان باقی‌مانده تا امکان تغییر دسته.',
  ],
  'bot.service.blocks_inherited_alert': [
    'هشدار محدودیت مدیریتی برنامه‌ها',
    'توضیح محدودیتی که مدیر اعمال کرده است.',
  ],
  'bot.service.blocks_cancel': [
    'انصراف از تغییر محدودیت برنامه‌ها',
    'دکمهٔ کنار گذاشتن انتخاب‌های ثبت‌نشده.',
  ],
  'bot.service.blocks_refresh': [
    'دکمهٔ تازه‌سازی وضعیت برنامه‌ها',
    'آخرین وضعیت محدودیت‌ها را از ریک‌پنل می‌خواند.',
  ],
  'bot.service.blocks_previous': [
    'دکمهٔ صفحهٔ قبلی برنامه‌ها',
    'صفحهٔ قبلی فهرست برنامه‌ها را نشان می‌دهد.',
  ],
  'bot.service.blocks_next': [
    'دکمهٔ صفحهٔ بعدی برنامه‌ها',
    'صفحهٔ بعدی فهرست برنامه‌ها را نشان می‌دهد.',
  ],
  'bot.service.note_button': [
    'دکمهٔ تغییر یادداشت',
    'مرحلهٔ نوشتن یادداشت برای سرویس را باز می‌کند.',
  ],
  'bot.service.note_prompt': [
    'درخواست یادداشت سرویس',
    'یادداشت سرویس را از مشتری می‌خواهد و حداکثر طول آن را می‌گوید.',
  ],
  'bot.service.note_saved': ['یادداشت ذخیره شد', 'یادداشت روی سرویس مشتری ذخیره شد.'],
  'bot.service.note_cleared': ['یادداشت حذف شد', 'یادداشت سرویس مشتری حذف شد.'],
  'bot.service.note_invalid': ['یادداشت نامعتبر', 'متن یادداشت خالی یا بیش از حد طولانی است.'],
  'bot.service.back_to_list_button': [
    'دکمهٔ بازگشت به فهرست سرویس‌ها',
    'از کارت یک سرویس به فهرست سرویس‌ها برمی‌گرداند.',
  ],
  'bot.service.subscription': ['لینک اشتراک', 'لینک اشتراک مشتری به شکلی که با لمس کپی شود.'],
  'bot.service.resend_button': [
    'دکمهٔ ارسال دوبارهٔ لینک اشتراک',
    'دکمه‌ای که ارسال دوبارهٔ لینک اشتراک را درخواست می‌کند.',
  ],
  'bot.service.rotate_button': [
    'دکمهٔ تغییر لینک اشتراک',
    'دکمهٔ درخواست لینک اشتراک جدید؛ فقط وقتی تغییر لینک فعال است و پنل آن را پشتیبانی می‌کند.',
  ],
  'bot.service.rotate_ask': [
    'پرسش تأیید تغییر لینک',
    'پیش از تغییر لینک می‌گوید لینک تازه باید در برنامه‌ها وارد شود و تا چه مدت نمی‌توان دوباره درخواست داد.',
  ],
  'bot.service.rotate_confirm_button': [
    'دکمهٔ تأیید ساخت لینک جدید',
    'دکمه‌ای که در صفحهٔ تأیید، لینک جدید را درخواست می‌کند.',
  ],
  'bot.service.delivered_files_only': [
    'کارت تحویل سرویس (فقط فایل)',
    'کارت تحویل در پنلی که «فقط فایل، بدون لینک ساب» روشن است: مشخصات سرویس و اشاره به فایل‌های اتصال؛ بدون لینک و بدون کد QR.',
  ],
  'bot.service.delivered_words': [
    'کارت تحویل سرویس (کلمات اتصال)',
    'کارت تحویل در پنل ریک‌پنلی که به‌جای لینک، کلمات اتصال می‌دهد؛ خودِ کلمات در آن نیست.',
  ],
  'bot.service.words_renewed': [
    'نتیجهٔ تغییر اتصال (کلمات اتصال)',
    'پس از تغییر لینک نشان داده می‌شود؛ لینک یا کلمات در آن نیست.',
  ],
  'bot.service.words_button': [
    'دکمهٔ کلمات اتصال',
    'کلمات اتصال سرویس ریک‌پنل را فقط به صاحب سرویس نشان می‌دهد.',
  ],
  'bot.service.words': [
    'کلمات اتصال سرویس',
    'ده کلمهٔ اتصال به ترتیب پنل و راهنمای وارد کردن آن‌ها؛ فقط در گفت‌وگوی خصوصی.',
  ],
  'bot.service.words_unavailable': [
    'در دسترس نبودن کلمات اتصال',
    'وقتی پنل کلمات را تأیید نمی‌کند. لینک پیشنهاد نمی‌شود.',
  ],
  'bot.service.words_unavailable_link': [
    'در دسترس نبودن کلمات اتصال (با لینک)',
    'مثل متن قبلی، در فروشگاهی که لینک اشتراک هم می‌دهد.',
  ],
  'bot.service.files_renewed': [
    'نتیجهٔ دریافت فایل‌های جدید (فقط فایل)',
    'پس از «دریافت فایل‌های جدید» در پنل فقط‌فایل، روی کارت سرویس نشان داده می‌شود؛ بدون لینک.',
  ],
  'bot.service.qr_caption_sublink': [
    'توضیح QR لینک اشتراک (دو بارکد)',
    'یک‌خطی زیر QR لینک اشتراک، وقتی نوع بارکد پنل «هر دو» است.',
  ],
  'bot.service.qr_caption_singbox': [
    'توضیح QR مخصوص sing-box (دو بارکد)',
    'یک‌خطی زیر QR واردکردن در sing-box، وقتی نوع بارکد پنل «هر دو» است.',
  ],
  'bot.service.files_new_button': [
    'دکمهٔ دریافت فایل‌های جدید',
    'در پنل فقط‌فایل جای «تغییر لینک» را می‌گیرد؛ فایل‌های اتصال تازه می‌سازد.',
  ],
  'bot.service.files_new_ask': [
    'پرسش تأیید دریافت فایل‌های جدید',
    'پیش از ساخت فایل‌های جدید می‌گوید باید آن‌ها را در برنامه‌ها جایگزین کنند و تا چه مدت نمی‌توان دوباره درخواست داد.',
  ],
  'bot.service.files_new_confirm_button': [
    'دکمهٔ تأیید ساخت فایل‌های جدید',
    'دکمه‌ای که در صفحهٔ تأیید، فایل‌های جدید را درخواست می‌کند.',
  ],
  'bot.service.files_new_cooldown': [
    'محدودیت زمانی دریافت فایل جدید',
    'مشتری به‌تازگی فایل جدید گرفته است؛ زمانی را که دوباره ممکن است می‌گوید.',
  ],
  'bot.service.rotate_cooldown': [
    'محدودیت زمانی تغییر لینک',
    'مشتری به‌تازگی لینک جدید گرفته است؛ زمانی را که دوباره ممکن است می‌گوید.',
  ],
  'bot.service.files_button': [
    'دکمهٔ دریافت فایل‌های اتصال',
    'فایل‌های آمادهٔ اتصال را از پنل می‌گیرد؛ فقط وقتی پنل این امکان را دارد.',
  ],
  'bot.service.file_caption': [
    'توضیح زیر فایل اتصال',
    'متن زیر هر فایل اتصال. پیش‌فرض همان توضیح خود پنل است ({caption})؛ می‌توانید آن را با مشخصات سرویس (نام کاربری، حجم، انقضا، لوکیشن، وضعیت) بازنویسی کنید. هر خطی که مقدارش برای سرویس موجود نباشد حذف می‌شود؛ اگر چیزی باقی نماند، فایل با نام کاربری سرویس فرستاده می‌شود. حداکثر ۱۰۲۴ نویسه.',
  ],
  'bot.service.connection_file_caption': [
    'توضیح فایل اتصال بدون توضیح پنل',
    'فقط وقتی پنل برای یک فایل توضیحی نفرستاده باشد: نام کاربری سرویس.',
  ],
  'bot.service.connection_files_caption': [
    'توضیح پیش‌فرض فایل‌های اتصال',
    'متن پیش‌فرض زیر فایل‌های اتصال برای پنل‌هایی که حالت توضیح «سفارشی» دارند و قالب خودشان را ندارند. هر پنل می‌تواند در صفحهٔ خود، بخش «فایل‌های اتصال»، قالب جداگانه بگذارد. هر خطی که مقدارش موجود نباشد حذف می‌شود. حداکثر ۱۰۲۴ نویسه.',
  ],
  'bot.service.link_rotated': [
    'لینک اشتراک تغییر کرد',
    'پس از تغییر لینک همان سرویس؛ لینک جدید را می‌دهد و می‌گوید لینک قبلی دیگر کار نمی‌کند. پس از آن فایل‌های اتصال جدید ارسال می‌شود.',
  ],
  'bot.service.back_to_card_button': [
    'دکمهٔ بازگشت به مشخصات سرویس',
    'زیر پرسش تغییر لینک؛ کارت سرویس را در همان پیام برمی‌گرداند.',
  ],
  'bot.service.refresh_failed': [
    'خطای بروزرسانی اطلاعات',
    'پیام کوتاه روی دکمهٔ بروزرسانی وقتی اطلاعات از سرور خوانده نشد؛ کارت سرویس دست نمی‌خورد.',
  ],
  'bot.service.panel_missing': [
    'سرویس در پنل پیدا نشد',
    'به‌جای کارت سرویس، وقتی پنل دو بار پاسخ داد که حساب این سرویس وجود ندارد. وضعیت سرویس تغییری نمی‌کند و چیزی حذف یا بازپرداخت نمی‌شود؛ مدیر از پنل وب تصمیم می‌گیرد.',
  ],
  'bot.service.last_updated': [
    'زمان آخرین به‌روزرسانی',
    'یک خط زیر وضعیت کارت سرویس، وقتی اطلاعات همین حالا از پنل خوانده نشد و اطلاعات ذخیره‌شده نمایش داده می‌شود.',
  ],
  'bot.service.support_button': [
    'دکمهٔ تماس با پشتیبانی',
    'روی پیام «سرویس در پنل پیدا نشد»؛ صفحهٔ پشتیبانی را باز می‌کند.',
  ],
  'bot.service.files_partial': [
    'برخی فایل‌های اتصال آماده نشد',
    'پس از ارسال فایل‌های آماده، می‌گوید چند فرمت آماده نشد.',
  ],
  'bot.service.files_unavailable': [
    'فایل‌های اتصال در دسترس نیست',
    'وقتی هیچ فایل اتصالی همین حالا قابل ارسال نیست.',
  ],
  'bot.service.files_rate_limited': [
    'محدودیت دریافت فایل‌های اتصال',
    'پنل تعداد درخواست فایل‌ها را محدود کرده است؛ زمان انتظار را می‌گوید.',
  ],
  'bot.service.provisioning': [
    'سرویس در حال ساخت',
    'وقتی سرویس روی پنل در حال ساخته شدن است؛ نتیجه بعداً اعلام می‌شود.',
  ],
  'bot.service.provision_delayed': [
    'تأخیر در ساخت سرویس',
    'ساخت سرویس کامل نشد و پشتیبانی باخبر شد؛ از مشتری نمی‌خواهد دوباره تلاش کند.',
  ],
  'bot.service.suspend_button': [
    'دکمهٔ خاموش کردن اکانت',
    'درخواست غیرفعال کردن موقت سرویس؛ فقط برای سرویس فعال روی پنلی که این کار را پشتیبانی می‌کند.',
  ],
  'bot.service.resume_button': ['دکمهٔ روشن کردن اکانت', 'درخواست فعال کردن دوبارهٔ سرویس خاموش.'],
  'bot.service.suspend_confirm': [
    'پرسش تأیید خاموش کردن اکانت',
    'پیش از خاموش کردن سرویس، به جای کارت سرویس پرسیده می‌شود؛ تا مشتری تأیید نکند چیزی روی سرور تغییر نمی‌کند.',
  ],
  'bot.service.resume_confirm': [
    'پرسش تأیید روشن کردن اکانت',
    'پیش از روشن کردن دوبارهٔ سرویس، به جای کارت سرویس پرسیده می‌شود؛ تا مشتری تأیید نکند چیزی روی سرور تغییر نمی‌کند.',
  ],
  'bot.service.suspend_confirm_button': [
    'دکمهٔ تأیید خاموش کردن',
    'دکمه‌ای که در صفحهٔ پرسش، خاموش کردن سرویس را انجام می‌دهد.',
  ],
  'bot.service.resume_confirm_button': [
    'دکمهٔ تأیید روشن کردن',
    'دکمه‌ای که در صفحهٔ پرسش، روشن کردن سرویس را انجام می‌دهد.',
  ],
  'bot.service.toggle_cancel_button': [
    'دکمهٔ انصراف از خاموش/روشن کردن',
    'چیزی را تغییر نمی‌دهد و کارت سرویس را برمی‌گرداند.',
  ],
  'bot.service.terminate_button': [
    'دکمهٔ حذف سرویس',
    'حذف سرویس را شروع می‌کند و پرسش تأیید را نشان می‌دهد؛ خودش چیزی حذف نمی‌کند.',
  ],
  'bot.service.terminate_confirm': [
    'پرسش تأیید حذف سرویس',
    'نام سرویس را می‌آورد و می‌گوید حذف برگشت‌پذیر نیست.',
  ],
  'bot.service.terminate_confirm_button': [
    'دکمهٔ تأیید حذف سرویس',
    'تنها دکمه‌ای که حذف سرویس را واقعاً درخواست می‌کند.',
  ],
  'bot.service.renew_button': [
    'دکمهٔ تمدید سرویس',
    'قیمت تمدید را نشان می‌دهد و می‌پرسد؛ خودش چیزی نمی‌خرد.',
  ],
  'bot.service.renew_choose': [
    'انتخاب گزینهٔ تمدید',
    'پیام انتخاب دسته یا پلن در منوی تمدید سرویس.',
  ],
  'bot.service.renew_option_button': ['دکمهٔ گزینهٔ تمدید', 'دکمهٔ تمدید همان محصول با قیمت فعلی.'],
  'bot.service.renew_unavailable': [
    'گزینهٔ تمدید در دسترس نیست',
    'محصول برداشته شده یا قیمت تمدید ندارد.',
  ],
  'bot.service.renew_no_plan': [
    'پلنی برای تمدید نیست',
    'سرویس واردشده: سرور آن در حال حاضر هیچ پلن قابل فروشی برای تمدید ندارد.',
  ],
  'bot.service.add_traffic_button': [
    'دکمهٔ خرید حجم اضافه',
    'بسته‌های حجم اضافهٔ قابل خرید را نشان می‌دهد.',
  ],
  'bot.service.add_time_button': [
    'دکمهٔ خرید زمان اضافه',
    'بسته‌های زمان اضافهٔ قابل خرید را نشان می‌دهد.',
  ],
  'bot.service.add_devices_button': [
    'دکمهٔ افزایش کاربر / دستگاه',
    'پیشنهاد خرید کاربر یا دستگاه اضافه را باز می‌کند؛ فقط وقتی پنل سرویس این قابلیت را دارد و تعرفه‌ای فعال است نمایش داده می‌شود.',
  ],
  'bot.service.devices_choice': [
    'انتخاب تعداد کاربر / دستگاه اضافه',
    'تعداد مجاز فعلی، قیمت هر کاربر و تعدادی که هنوز قابل خرید است؛ تعدادها روی دکمه‌های زیر آن هستند.',
  ],
  'bot.service.devices_option': [
    'دکمهٔ هر تعداد کاربر اضافه',
    'یک تعداد و قیمت آن، پیش از هر تخفیف؛ مبلغ نهایی در پیش‌فاکتور می‌آید.',
  ],
  'bot.service.addon_choice': [
    'عنوان انتخاب بستهٔ افزودنی',
    'عنوان بالای بسته‌های حجم یا زمان اضافه؛ مقدار و قیمت روی دکمه‌ها است.',
  ],
  'bot.service.addon_custom_button': [
    'دکمهٔ مقدار دلخواه',
    'زیر بسته‌های حجم یا زمان، وقتی فروش مقدار دلخواه برای آن سرویس فعال است.',
  ],
  'bot.service.addon_both_button': [
    'دکمهٔ خرید حجم و زمان با هم',
    'زیر بسته‌های حجم یا زمان، وقتی خرید ترکیبی برای آن سرویس فعال است.',
  ],
  'bot.service.addon_ask_traffic': [
    'پرسش مقدار حجم اضافه',
    'پیام بعدی مشتری تا ده دقیقه به‌عنوان مقدار حجم خوانده می‌شود.',
  ],
  'bot.service.addon_ask_time': [
    'پرسش تعداد روز اضافه',
    'پیام بعدی مشتری تا ده دقیقه به‌عنوان تعداد روز خوانده می‌شود.',
  ],
  'bot.service.addon_invalid_traffic': [
    'مقدار حجم نامعتبر',
    'عدد فرستاده‌شده بیرون از بازهٔ مجاز است و دوباره پرسیده می‌شود.',
  ],
  'bot.service.addon_invalid_time': [
    'تعداد روز نامعتبر',
    'عدد فرستاده‌شده بیرون از بازهٔ مجاز است و دوباره پرسیده می‌شود.',
  ],
  'bot.service.addon_option': ['دکمهٔ هر بستهٔ افزودنی', 'نام و قیمت هر بستهٔ حجم یا زمان اضافه.'],
  'bot.service.action_quote': [
    'پیش‌فاکتور تمدید یا افزودنی',
    'آنچه این خرید به سرویس اضافه می‌کند و قیمت آن؛ همان قیمتی که سفارش با آن ثبت می‌شود.',
  ],
  'bot.service.action_confirm_button': [
    'دکمهٔ تأیید و پرداخت تمدید یا افزودنی',
    'مشتری را به پیش‌فاکتور متعهد و سفارش را منتظر پرداخت می‌کند.',
  ],
  'bot.service.action_unavailable': [
    'این امکان برای سرویس در دسترس نیست',
    'بسته‌ای تنظیم نشده، محصول تمدید برداشته شده یا پنل این کار را انجام نمی‌دهد.',
  ],
  'bot.service.action_not_allowed': [
    'وضعیت سرویس اجازهٔ این کار را نمی‌دهد',
    'سرویس در وضعیتی نیست که این کار برایش معنا داشته باشد؛ مثلاً سرویس حذف‌شده قابل تمدید نیست.',
  ],
  'bot.service.action_in_progress': [
    'درخواست قبلی هنوز اعمال نشده',
    'تمدید یا افزودنی قبلی هنوز روی پنل اعمال نشده؛ مشتری باید کمی بعد دوباره تلاش کند.',
  ],
  'bot.service.action_requested': [
    'درخواست تغییر سرویس ثبت شد',
    'خاموش، روشن یا حذف کردن سرویس ثبت شد و در حال اعمال روی پنل است؛ نمی‌گوید انجام شده.',
  ],
  'bot.service.action_succeeded': [
    'درخواست سرویس انجام شد',
    'درخواست مشتری (خاموش، روشن، حذف، تمدید یا افزودنی) روی پنل اعمال شد.',
  ],
  'bot.service.action_failed': [
    'درخواست سرویس انجام نشد',
    'درخواست مشتری انجام نمی‌شود؛ می‌تواند دوباره تلاش کند یا با پشتیبانی تماس بگیرد.',
  ],
  'bot.service.renewed': [
    'نتیجهٔ تمدید سرویس',
    'پیام جداگانه‌ای که پس از تمدید موفق روی پنل برای مشتری فرستاده می‌شود، با نام کاربری، مدت تمدید، تاریخ انقضای جدید و کد پیگیری.',
  ],
  'bot.service.addon_traffic_added': [
    'رسید خرید حجم اضافه',
    'پیامی که پس از اعمال موفق بستهٔ حجم اضافه روی سرور، جای پیام پرداخت می‌نشیند: نام و مقدار بسته، مبلغ، موجودی کیف پول قبل و بعد (یا کد پیگیری پرداخت)، نام کاربری، حجم کل جدید و کد پیگیری سفارش.',
  ],
  'bot.service.addon_time_added': [
    'رسید خرید زمان اضافه',
    'پیامی که پس از اعمال موفق بستهٔ زمان اضافه روی سرور، جای پیام پرداخت می‌نشیند: نام و مدت بسته، مبلغ، موجودی کیف پول قبل و بعد (یا کد پیگیری پرداخت)، نام کاربری، تاریخ انقضای جدید و کد پیگیری سفارش.',
  ],
  'bot.service.addon_paid': [
    'در حال اعمال بستهٔ اضافه',
    'متنی که پس از پرداخت بستهٔ حجم یا زمان اضافه از کیف پول روی همان پیام می‌آید و دکمه‌هایش حذف می‌شود؛ پس از اعمال بسته، همین پیام به رسید تبدیل می‌شود.',
  ],
  'bot.service.renewed_details_button': [
    'دکمهٔ «مشخصات سرویس» در نتیجهٔ تمدید',
    'زیر پیام نتیجهٔ تمدید می‌آید و کارت همان سرویس تمدیدشده را باز می‌کند.',
  ],
  'bot.service.renew_paid': [
    'بستن پیام پرداخت تمدید',
    'پیام پرداخت تمدید پس از پرداخت از کیف پول به این متن تبدیل می‌شود و دکمه‌هایش حذف می‌شود؛ نتیجهٔ تمدید جداگانه می‌آید.',
  ],
  'bot.service.capability_unsupported': [
    'قابلیت برای این سرویس پشتیبانی نمی‌شود',
    'وقتی مشتری کاری می‌خواهد که پنل سرویس او انجام نمی‌دهد.',
  ],

  // --- Delivery and connection guides -----------------------------------------------
  'bot.service.delivered': [
    'کارت تحویل سرویس',
    'پس از خرید موفق همراه تصویر QR فرستاده می‌شود: نام کاربری، مشخصات سرویس و لینک اشتراک.',
  ],
  'bot.service.delivered_qr_caption': [
    'توضیح کوتاه تصویر QR',
    'وقتی کارت تحویل در توضیح تصویر جا نمی‌شود، زیر تصویر QR می‌آید و کارت در پیام بعدی.',
  ],
  'bot.service.link_qr_caption': [
    'توضیح تصویر QR زیر لینک اشتراک',
    'وقتی مشتری «🔗 لینک اشتراک» را می‌زند، زیر لینک نمایش‌داده‌شده تصویر QR همان لینک با این توضیح می‌آید.',
  ],
  'bot.service.delivery_tutorial': [
    'آموزش پس از تحویل سرویس',
    'متنی که هر پنل (در زبانهٔ «آموزش پس از تحویل») پس از تحویل سرویس خریداری‌شده یا آزمایشی یک بار خودکار می‌فرستد؛ تنها یا به‌عنوان توضیح ویدیوی آموزشی.',
  ],
  'bot.service.tutorial_button': [
    'دکمهٔ مشاهدهٔ آموزش',
    'انتخاب سیستم‌عامل برای آموزش اتصال را باز می‌کند.',
  ],
  'bot.service.connected_button': [
    'دکمهٔ «وصل شدم»',
    'مشتری اعلام می‌کند متصل شده است؛ چیزی ثبت نمی‌شود.',
  ],
  'bot.service.problem_button': [
    'دکمهٔ «مشکل دارم»',
    'صفحهٔ پرسش‌های متداول و پشتیبانی را باز می‌کند.',
  ],
  'bot.service.connected_ack': [
    'پاسخ به «وصل شدم»',
    'پاسخ تشکر به مشتری‌ای که اعلام کرده متصل شده است.',
  ],
  'bot.tutorial.choose': [
    'انتخاب سیستم‌عامل برای آموزش',
    'نخستین صفحهٔ راهنمای اتصال: انتخاب سیستم‌عامل.',
  ],
  'bot.tutorial.android_button': ['دکمهٔ آموزش اندروید', 'دکمهٔ انتخاب راهنمای اندروید.'],
  'bot.tutorial.ios_button': ['دکمهٔ آموزش آیفون', 'دکمهٔ انتخاب راهنمای آیفون (iOS).'],
  'bot.tutorial.windows_button': ['دکمهٔ آموزش ویندوز', 'دکمهٔ انتخاب راهنمای ویندوز.'],
  'bot.tutorial.macos_button': ['دکمهٔ آموزش مک', 'دکمهٔ انتخاب راهنمای مک.'],
  'bot.tutorial.linux_button': ['دکمهٔ آموزش لینوکس', 'دکمهٔ انتخاب راهنمای لینوکس.'],
  'bot.tutorial.other_button': [
    'دکمهٔ «سایر»',
    'دکمهٔ انتخاب برنامه‌های بخش «سایر»؛ فقط وقتی نشان داده می‌شود که برنامهٔ فعالی در این بخش ثبت شده باشد.',
  ],
  'bot.tutorial.android': [
    'آموزش اتصال در اندروید',
    'راهنمای کلی اتصال در اندروید؛ وقتی نشان داده می‌شود که برای این سیستم‌عامل هیچ برنامهٔ فعالی در بخش «برنامه‌ها و آموزش اتصال» ثبت نشده است.',
  ],
  'bot.tutorial.ios': [
    'آموزش اتصال در آیفون',
    'راهنمای کلی اتصال در آیفون (iOS)؛ وقتی نشان داده می‌شود که برای این سیستم‌عامل هیچ برنامهٔ فعالی در بخش «برنامه‌ها و آموزش اتصال» ثبت نشده است.',
  ],
  'bot.tutorial.windows': [
    'آموزش اتصال در ویندوز',
    'راهنمای کلی اتصال در ویندوز؛ وقتی نشان داده می‌شود که برای این سیستم‌عامل هیچ برنامهٔ فعالی در بخش «برنامه‌ها و آموزش اتصال» ثبت نشده است.',
  ],
  'bot.tutorial.macos': [
    'آموزش اتصال در مک',
    'راهنمای کلی اتصال در مک؛ وقتی نشان داده می‌شود که برای این سیستم‌عامل هیچ برنامهٔ فعالی در بخش «برنامه‌ها و آموزش اتصال» ثبت نشده است.',
  ],
  'bot.tutorial.linux': [
    'آموزش اتصال در لینوکس',
    'راهنمای کلی اتصال در لینوکس؛ وقتی نشان داده می‌شود که برای این سیستم‌عامل هیچ برنامهٔ فعالی در بخش «برنامه‌ها و آموزش اتصال» ثبت نشده است.',
  ],

  // --- App downloads and connection guides ------------------------------------------
  'bot.apps.platform': [
    'فهرست برنامه‌های یک سیستم‌عامل',
    'بالای دکمه‌های برنامه‌های پیشنهادی یک سیستم‌عامل می‌آید؛ برنامه‌ها خودشان دکمه‌های زیر آن‌اند.',
  ],
  'bot.apps.platform_empty': [
    'بخش بدون برنامه',
    'وقتی مشتری «سایر» را باز می‌کند و هیچ برنامهٔ فعالی برای او در آن نمانده است.',
  ],
  'bot.apps.detail': [
    'صفحهٔ یک برنامه',
    'نام و آموزش اتصال یک برنامه؛ دکمه‌های دانلود زیر آن می‌آیند.',
  ],
  'bot.apps.detail_files': [
    'صفحهٔ برنامه با فایل‌های اتصال',
    'همان صفحهٔ برنامه، برای برنامه‌ای که فایل اتصال هم می‌پذیرد و مشتری‌ای که سرویسش فایل دارد؛ جای دریافت فایل‌ها را هم می‌گوید.',
  ],
  'bot.apps.download_button': ['دکمهٔ دانلود', 'دکمه‌ای که لینک دانلود رسمی برنامه را باز می‌کند.'],
  'bot.apps.alternative_button': [
    'دکمهٔ لینک جایگزین',
    'دکمه‌ای که لینک فروشگاه یا لینک جایگزین برنامه را باز می‌کند؛ فقط وقتی چنین لینکی ثبت شده باشد.',
  ],
  'bot.apps.help_button': [
    'دکمهٔ ویدیو و راهنما',
    'دکمه‌ای که لینک ویدیو یا راهنمای بیشتر برنامه را باز می‌کند؛ فقط وقتی چنین لینکی ثبت شده باشد.',
  ],
  'bot.apps.back_button': [
    'دکمهٔ بازگشت به فهرست برنامه‌ها',
    'از صفحهٔ یک برنامه به فهرست برنامه‌های همان سیستم‌عامل برمی‌گرداند.',
  ],
  'bot.apps.platforms_button': [
    'دکمهٔ انتخاب سیستم‌عامل دیگر',
    'به صفحهٔ انتخاب سیستم‌عامل برمی‌گرداند.',
  ],
  'bot.apps.not_found': ['برنامهٔ ناموجود', 'پاسخ به دکمهٔ برنامه‌ای که حذف یا غیرفعال شده است.'],

  // --- Expiry and usage reminders ---------------------------------------------------
  'bot.service.expiry_first': [
    'یادآور اول انقضای سرویس',
    'وقتی به نخستین آستانهٔ انقضا (پیش‌فرض سه روز مانده) می‌رسد، به مشتری فرستاده می‌شود.',
  ],
  'bot.service.expiry_second': [
    'یادآور دوم انقضای سرویس',
    'یادآور فوری‌تر انقضا (پیش‌فرض یک روز مانده).',
  ],
  'bot.service.expired': [
    'اعلان پایان اعتبار سرویس',
    'اعتبار سرویس تمام شده است؛ به تمدید دعوت می‌کند و نمی‌گوید چیزی حذف شده.',
  ],
  'bot.service.usage_first': [
    'یادآور اول مصرف حجم',
    'وقتی از حجم سرویس به نخستین آستانه (پیش‌فرض ۲۰ درصد) باقی مانده باشد.',
  ],
  'bot.service.usage_second': [
    'یادآور دوم مصرف حجم',
    'وقتی از حجم سرویس به آستانهٔ دوم (پیش‌فرض ۱۰ درصد) باقی مانده باشد.',
  ],
  'bot.service.usage_final': [
    'یادآور پایانی مصرف حجم',
    'وقتی از حجم سرویس به آستانهٔ پایانی (پیش‌فرض ۵ درصد) باقی مانده باشد؛ خرید حجم اضافه را پیشنهاد می‌کند.',
  ],
  // WP-A9: the week-out and day-of expiry reminders, and the non-service reminders.
  'bot.service.expiry_early': [
    'یادآور هفتگی انقضای سرویس',
    'زودترین یادآور انقضا (پیش‌فرض هفت روز مانده)؛ پیش از یادآور اول فرستاده می‌شود.',
  ],
  'bot.service.expiry_day': [
    'یادآور روز انقضای سرویس',
    'در روز پایان اعتبار و پیش از پایان آن فرستاده می‌شود و زمان دقیق انقضا را می‌گوید.',
  ],
  'bot.service.auto_delete_warning': [
    'هشدار حذف خودکار سرویس',
    'یک بار در هر دوره، پیش از آن‌که سرویس منقضی یا معلق به‌طور خودکار حذف شود (به اندازهٔ «ساعت هشدار پیش از حذف»)؛ دکمهٔ تمدید دارد و اگر سرویس تمدید شود فرستاده نمی‌شود.',
  ],
  'bot.service.auto_renew_funds_short': [
    'کمبود موجودی برای تمدید خودکار',
    'یک بار در هر دوره، وقتی تمدید خودکار سرویس به‌خاطر کافی نبودن موجودی کیف پول انجام نشد؛ مبلغی کسر نشده و با شارژ کیف پول پیش از پایان اعتبار، سرویس خودکار تمدید می‌شود.',
  ],
  'bot.service.auto_renew_price_changed': [
    'تغییر مبلغ تمدید خودکار',
    'یک بار، وقتی تمدید خودکار انجام نشد چون مبلغ تمدید از مبلغی که مشتری هنگام فعال‌سازی پذیرفته بود بیشتر شده است؛ مبلغی کسر نشده است.',
  ],
  'bot.digital.subscription_ending': [
    'یادآوری پایان اشتراک خدمات مجازی',
    'چند روز پیش از پایان اشتراک، برای هر نوبت یک بار فرستاده می‌شود.',
  ],
  'bot.digital.subscription_ended': [
    'پایان اشتراک خدمات مجازی',
    'هنگام پایان اشتراک، یک بار فرستاده می‌شود؛ اگر این پیام روشن باشد.',
  ],
  'bot.wallet.low_balance': [
    'هشدار کمبود موجودی کیف پول',
    'وقتی موجودی کیف پول از آستانهٔ تعیین‌شده کمتر شود، یک بار فرستاده می‌شود.',
  ],
  'bot.payment.pending_reminder': [
    'یادآور مهلت پرداخت کارت‌به‌کارت',
    'کمی پیش از پایان مهلت پرداخت، اگر مشتری هنوز واریز نکرده و رسیدی نفرستاده باشد.',
  ],
  'bot.digital_recovery.selection': [
    'بازیابی انتخاب دیجیتال',
    'پس از انتخاب گونه در ربات و پیش از ثبت سفارش دیجیتال.',
  ],
  'bot.digital_recovery.checkout': [
    'بازیابی پرداخت دیجیتال',
    'فقط برای سفارش باز و بدون تعهد پرداخت جاری.',
  ],
  'bot.digital_recovery.expired': [
    'بازیابی سفارش دیجیتال منقضی',
    'پس از پایان مهلت خرید بدون پرداخت.',
  ],
  'bot.digital_recovery.inactive': [
    'دعوت دوباره به فروشگاه دیجیتال',
    'فقط پس از خرید تحویل‌شده و دورهٔ عدم فعالیت.',
  ],
  'bot.recovery.selection': [
    'بازیابی خرید: انتخاب نیمه‌کاره',
    'پیام تبلیغاتی؛ یک بار برای پلنی که مشتری انتخاب کرده و تأیید نکرده است.',
  ],
  'bot.recovery.checkout': [
    'بازیابی خرید: سفارش پرداخت‌نشده',
    'پیام تبلیغاتی؛ یک بار برای سفارشی که هنوز در انتظار پرداخت است.',
  ],
  'bot.recovery.expired': [
    'بازیابی خرید: سفارش منقضی‌شده',
    'پیام تبلیغاتی؛ یک بار برای سفارش پرداخت‌نشده‌ای که مهلتش تمام شده و پلنش هنوز فروخته می‌شود.',
  ],
  'bot.recovery.inactive': [
    'بازیابی خرید: مشتری بدون خرید',
    'پیام تبلیغاتی؛ یک بار پس از آخرین خرید، برای مشتری‌ای که مدتی خرید نکرده است.',
  ],
  'bot.order.pending_reminder': [
    'یادآور سفارش پرداخت‌نشده',
    'کمی پیش از پایان مهلت سفارشی که هنوز پرداختی برایش شروع نشده است.',
  ],
  'bot.reseller.savings_short': ['تخفیف روی دکمهٔ طرح', 'درصد مؤثر پس از قیمت خرید و تمدید.'],
  'bot.reseller.savings_breakdown': [
    'جزئیات صرفه‌جویی نماینده',
    'قیمت فهرست، قیمت نمایندگی و میزان صرفه‌جویی در پیش‌فاکتور خرید و تمدید.',
  ],
  // Round N, package D: informational only — nothing happens to a reseller below the minimum.
  'bot.reseller.minimum_reminder': [
    'یادآوری حداقل فروش ماهانهٔ نمایندگی',
    'چند روز پیش از پایان ماه، یک بار به نماینده‌ای که فروشش هنوز به حداقل ماهانه نرسیده فرستاده می‌شود.',
  ],
  'bot.reseller.expired': [
    'پایان مهلت نمایندگی',
    'یک بار، وقتی تاریخ انقضای نمایندگی گذشته و نماینده معلق شده است؛ قیمت‌ها به حالت عادی برمی‌گردد.',
  ],
  'bot.reseller.minimum_achieved': [
    'رسیدن به حداقل فروش ماهانه',
    'یک بار در ماه، وقتی فروش نماینده به حداقل ماهانهٔ او برسد (اگر این پیام روشن باشد).',
  ],

  // --- Automatic renewal (Round 10, D1) ----------------------------------------------
  'bot.service.auto_renew_enable_button': [
    'دکمهٔ فعال‌سازی تمدید خودکار',
    'روی صفحهٔ سرویس، وقتی تمدید خودکار روشن است و سرویس قابل تمدید خودکار است؛ ابتدا تأیید می‌گیرد.',
  ],
  'bot.service.auto_renew_disable_button': [
    'دکمهٔ لغو تمدید خودکار',
    'روی صفحهٔ سرویسی که تمدید خودکار آن فعال است؛ بی‌درنگ آن را لغو می‌کند.',
  ],
  'bot.service.auto_renew_ask': [
    'پرسش تأیید تمدید خودکار',
    'مبلغ تمدید و فاصلهٔ زمانی پیش از انقضا را می‌گوید و تأیید مشتری را می‌خواهد؛ چیزی ثبت نمی‌کند.',
  ],
  'bot.service.auto_renew_confirm_button': [
    'دکمهٔ تأیید تمدید خودکار',
    'تنها دکمه‌ای که رضایت مشتری به تمدید خودکار را ثبت می‌کند.',
  ],
  'bot.service.auto_renew_enabled': [
    'فعال شدن تمدید خودکار',
    'خطی که پس از فعال‌سازی تمدید خودکار روی صفحهٔ سرویس می‌آید.',
  ],
  'bot.service.auto_renew_disabled': [
    'لغو تمدید خودکار',
    'خطی که پس از لغو تمدید خودکار روی صفحهٔ سرویس می‌آید.',
  ],
  'bot.service.auto_renew_unavailable': [
    'در دسترس نبودن تمدید خودکار',
    'وقتی تمدید خودکار برای این سرویس قابل فعال‌سازی نیست (خاموش بودن قابلیت، سرویس منتقل‌شده از ربات قبلی، بدون تاریخ انقضا یا غیرقابل تمدید).',
  ],

  // --- Service transfer -------------------------------------------------------------
  'bot.service.transfer_button': [
    'دکمهٔ انتقال سرویس',
    'انتقال سرویس به کاربر دیگر را شروع می‌کند؛ فقط وقتی سرویس قابل انتقال است.',
  ],
  'bot.service.transfer_prompt': [
    'درخواست شناسهٔ کاربر مقصد',
    'شناسهٔ عددی تلگرام کاربر مقصد را می‌پرسد؛ هنوز چیزی منتقل نمی‌شود.',
  ],
  'bot.service.transfer_confirm': [
    'تأیید انتقال سرویس',
    'مشخصات سرویس و کاربر مقصد را پیش از انتقال نشان می‌دهد.',
  ],
  'bot.service.transfer_confirm_button': [
    'دکمهٔ تأیید انتقال سرویس',
    'تنها دکمه‌ای که سرویس را منتقل می‌کند.',
  ],
  'bot.service.transfer_done': [
    'انتقال سرویس انجام شد',
    'سرویس به کاربر مقصد منتقل شد؛ پاسخ تأیید تکراری هم همین است.',
  ],
  'bot.service.transfer_received': [
    'اعلان دریافت سرویس انتقالی',
    'به گیرنده اعلام می‌کند سرویسی به او منتقل شده است.',
  ],
  'bot.service.transfer_details_button': [
    'دکمهٔ مشخصات سرویس انتقالی',
    'دکمهٔ زیر اعلان گیرنده که سرویس منتقل‌شده را باز می‌کند.',
  ],
  'bot.service.transfer_recipient_invalid': [
    'شناسهٔ مقصد نامعتبر',
    'متن واردشده شناسهٔ عددی تلگرام نیست؛ دوباره پرسیده می‌شود.',
  ],
  'bot.service.transfer_recipient_unavailable': [
    'کاربر مقصد پیدا نشد',
    'کاربری با این شناسه در ربات نیست یا نمی‌تواند سرویس دریافت کند.',
  ],
  'bot.service.transfer_recipient_self': [
    'انتقال سرویس به خود ممکن نیست',
    'شناسهٔ واردشده متعلق به خود فرستنده است.',
  ],
  'bot.service.transfer_unavailable': [
    'انتقال این سرویس ممکن نیست',
    'یک پیام برای همهٔ دلایل: وضعیت سرویس، لینک تحویل‌نشده، پرداخت یا درخواست در جریان، یا سرویس آزمایشی.',
  ],

  // --- Service location change --------------------------------------------------------
  'bot.service.change_location_button': [
    'دکمهٔ تغییر لوکیشن',
    'تغییر لوکیشن سرویس را باز می‌کند؛ فقط وقتی سرویس فعال است، پنل آن را پشتیبانی می‌کند و دست‌کم یک لوکیشن مقصد فعال و قیمت‌دار تعریف شده است.',
  ],
  'bot.service.location_choice': [
    'صفحهٔ انتخاب لوکیشن مقصد',
    'لوکیشن فعلی سرویس را می‌گوید؛ لوکیشن‌های مقصد با قیمت یا «رایگان» روی دکمه‌های زیر آن است.',
  ],
  'bot.service.location_option': [
    'دکمهٔ لوکیشن مقصد پولی',
    'نام لوکیشن مقصد و قیمت فهرست انتقال؛ مبلغ نهایی پس از تخفیف در پیش‌فاکتور گفته می‌شود.',
  ],
  'bot.service.location_option_free': [
    'دکمهٔ لوکیشن مقصد رایگان',
    'لوکیشنی که مدیر انتقال به آن را رایگان کرده (قیمت صفر، نه قیمت تعریف‌نشده).',
  ],
  'bot.service.location_confirm_free': [
    'تأیید تغییر لوکیشن رایگان',
    'مبدأ، مقصد، رایگان بودن و اینکه مشخصات اتصال ممکن است عوض شود؛ تا تأیید مشتری چیزی تغییر نمی‌کند.',
  ],
  'bot.service.location_confirm_button': [
    'دکمهٔ تأیید تغییر لوکیشن',
    'تنها دکمه‌ای که تغییر لوکیشن رایگان را ثبت می‌کند.',
  ],
  'bot.service.location_requested': [
    'درخواست تغییر لوکیشن ثبت شد',
    'تغییر رایگان ثبت شد و روی پنل انجام می‌شود؛ نتیجه و مشخصات اتصال تازه از راه اعلان‌ها می‌رسد.',
  ],
  'bot.service.location_same': [
    'لوکیشن مقصد همان لوکیشن فعلی است',
    'سرویس همین حالا در لوکیشن انتخاب‌شده است؛ چیزی تغییر نکرد و مبلغی کسر نشد.',
  ],
  'bot.service.location_cooldown': [
    'تغییر لوکیشن زودتر از فاصلهٔ مجاز',
    'از آخرین تغییر لوکیشن کمتر از فاصلهٔ تعیین‌شدهٔ مدیر گذشته است؛ چیزی تغییر نکرد و مبلغی کسر نشد.',
  ],
  'bot.service.location_remaining': [
    'تغییر لوکیشن باقی‌مانده',
    'خطی که در کارت سرویس و صفحهٔ تغییر لوکیشن می‌گوید این سرویس هنوز چند بار می‌تواند لوکیشن عوض کند (مثلاً «۲ از ۳»). فقط وقتی دیده می‌شود که تغییر لوکیشن برای سرویس فعال باشد و سقف تعداد در بازه تعیین شده باشد؛ بدون سقف یا با خاموش بودن تغییر لوکیشن اصلاً نمایش داده نمی‌شود. عدد همان است که سرور هنگام درخواست اعمال می‌کند.',
  ],
  'bot.service.location_limit': [
    'سقف دفعات تغییر لوکیشن',
    'سرویس در این بازه به سقف دفعات مجاز تغییر لوکیشن رسیده است؛ چیزی تغییر نکرد و مبلغی کسر نشد.',
  ],

  // --- Customer refund requests -----------------------------------------------------
  'bot.service.refund_request_button': [
    'دکمهٔ درخواست بازگشت وجه',
    'درخواست بازگشت وجه برای سرویس را شروع می‌کند؛ فقط وقتی این قابلیت روشن و سرویس واجد شرایط است.',
  ],
  'bot.service.refund_request_ask': [
    'توضیح درخواست بازگشت وجه',
    'می‌گوید مبلغ را مدیر تعیین می‌کند، در صورت تأیید سرویس حذف و مبلغ به کیف پول واریز می‌شود.',
  ],
  'bot.service.refund_request_confirm_button': [
    'دکمهٔ تأیید درخواست بازگشت وجه',
    'درخواست را تأیید می‌کند و دلیل آن را می‌پرسد.',
  ],
  'bot.service.refund_request_reason_prompt': [
    'درخواست دلیل بازگشت وجه',
    'دلیل درخواست بازگشت وجه را از مشتری می‌پرسد.',
  ],
  'bot.service.refund_request_reason_invalid': [
    'دلیل بازگشت وجه نامعتبر',
    'طول دلیل خارج از محدودهٔ مجاز است؛ مشتری می‌تواند دوباره بفرستد.',
  ],
  'bot.service.refund_request_registered': [
    'درخواست بازگشت وجه ثبت شد',
    'درخواست ثبت شد؛ هنوز مبلغی جابه‌جا و سرویسی حذف نشده است.',
  ],
  'bot.service.refund_request_approved': [
    'درخواست بازگشت وجه تأیید شد',
    'سرویس حذف و مبلغ تأییدشده به کیف پول واریز شد؛ پس از انجام هر دو فرستاده می‌شود.',
  ],
  'bot.service.refund_request_rejected': [
    'درخواست بازگشت وجه رد شد (پیام به مشتری)',
    'مدیر درخواست را رد کرده است؛ همراه با دلیل. سرویس و مبلغی تغییر نکرده است.',
  ],
  'bot.service.refund_request_unavailable': [
    'ثبت درخواست بازگشت وجه ممکن نیست',
    'یک پیام برای همهٔ دلایلی که درخواست برای این سرویس ثبت نمی‌شود.',
  ],
  'bot.service.refund_request_pending': [
    'درخواست بازگشت وجه در حال بررسی',
    'برای این سرویس یک درخواست بازگشت وجه باز وجود دارد.',
  ],

  // --- Referral ---------------------------------------------------------------------
  'bot.referral.invite': [
    'لینک و کد دعوت',
    'لینک و کد دعوت مشتری برای اشتراک‌گذاری و تعداد کسانی که با آن عضو شده‌اند.',
  ],
  'bot.referral.unconfigured': ['برنامهٔ معرفی غیرفعال است', 'وقتی پاداش معرفی تنظیم نشده است.'],
  'bot.referral.button': [
    'دکمهٔ دعوت دوستان در کیف پول (بازنشسته)',
    'دیگر نمایش داده نمی‌شود؛ کیف پول فقط عملیات کیف پول را دارد و زیرمجموعه‌گیری از دکمهٔ خودش در منوی اصلی باز می‌شود.',
  ],
  'bot.referral.screen': [
    'صفحهٔ زیرمجموعه‌گیری (بازنشسته)',
    'دیگر فرستاده نمی‌شود؛ جای آن را «پیام دعوت زیرمجموعه‌گیری» و «آمار زیرمجموعه‌گیری» گرفته‌اند.',
  ],
  'bot.referral.invite_card': [
    'پیام دعوت زیرمجموعه‌گیری',
    'پیام اول زیرمجموعه‌گیری که مشتری برای دوستانش هدایت می‌کند: معرفی، درصد پورسانت و لینک دعوت، همراه با بنر اگر تنظیم شده باشد. هیچ آماری از خود مشتری در آن نیست.',
  ],
  'bot.referral.dashboard': [
    'آمار زیرمجموعه‌گیری',
    'پیام دوم زیرمجموعه‌گیری، فقط برای خود مشتری: شرایط هدیهٔ عضویت، پورسانت و آمار زیرمجموعه‌ها، با دکمه‌های اشتراک لینک، دریافت هدیه و بازگشت.',
  ],
  'bot.referral.scope_first_order': [
    'پورسانت فقط برای اولین خرید',
    'سطری از آمار زیرمجموعه‌گیری وقتی فقط اولین خرید هر زیرمجموعه پورسانت دارد.',
  ],
  'bot.referral.scope_every_order': [
    'پورسانت برای همهٔ خریدها',
    'سطری از آمار زیرمجموعه‌گیری وقتی همهٔ خریدهای زیرمجموعه پورسانت دارند.',
  ],
  'bot.referral.gift_block': [
    'بخش هدیهٔ عضویت',
    'شرایط هدیهٔ عضویت: مبلغ کل و سهم معرف و دعوت‌شونده.',
  ],
  'bot.referral.share_button': [
    'دکمهٔ اشتراک‌گذاری لینک دعوت',
    'صفحهٔ اشتراک‌گذاری تلگرام را با لینک دعوت باز می‌کند.',
  ],
  'bot.referral.gift_button': [
    'دکمهٔ دریافت هدیهٔ عضویت',
    'همهٔ سهم‌های دریافت‌نشدهٔ هدیهٔ عضویت را دریافت می‌کند؛ فقط وقتی هدیه فعال است.',
  ],
  'bot.referral.gift_claimed': [
    'هدیهٔ عضویت واریز شد',
    'مبلغی که با این درخواست به کیف پول واریز شد.',
  ],
  'bot.referral.gift_nothing': [
    'هدیهٔ عضویتی برای دریافت نیست',
    'مشتری معرفی‌شده نیست یا همهٔ سهم‌ها را قبلاً دریافت کرده است.',
  ],
  'bot.referral.gift_disabled': [
    'هدیهٔ عضویت غیرفعال است',
    'هدیهٔ عضویت خاموش است یا شرایط آن کامل تنظیم نشده است.',
  ],
  // R10 D5 (b): the referral-gift guard.
  'bot.referral.gift_after_purchase': [
    'هدیه پس از نخستین خرید',
    'سطری زیر شرایط هدیهٔ عضویت در داشبورد زیرمجموعه‌گیری، وقتی محافظ سوءاستفاده هدیه را تا نخستین خرید تحویل‌شدهٔ زیرمجموعه نگه می‌دارد.',
  ],
  'bot.referral.gift_daily_cap': [
    'سقف روزانهٔ هدیه پر شده',
    'پاسخ دکمهٔ دریافت هدیه وقتی سقف روزانهٔ معرف سهمی را پرداخت‌نشده گذاشته است؛ آن سهم از بین نمی‌رود و روز بعد قابل دریافت است.',
  ],

  // --- Support and FAQ --------------------------------------------------------------
  'bot.faq.heading': ['عنوان پرسش‌های متداول', 'عنوان بالای پرسش‌های متداول فعال.'],
  'bot.faq.item': ['قالب هر پرسش متداول', 'نحوهٔ نمایش هر پرسش و پاسخ در صفحهٔ پرسش‌های متداول.'],
  'bot.faq.footer': [
    'پانویس پرسش‌های متداول',
    'خط پس از آخرین پرسش که مشتری را به پشتیبانی راهنمایی می‌کند.',
  ],
  'bot.faq.page': [
    'قالب هر پیام پرسش‌های متداول',
    'پوشش هر پیام از صفحهٔ پرسش‌های متداول که از عنوان، پرسش‌ها و پانویس ساخته می‌شود.',
  ],
  'bot.faq.default_1_question': [
    'پرسش متداول پیش‌فرض ۱ — پرسش',
    'پرسش نمونه که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود و پس از آن در بخش پشتیبانی ویرایش می‌شود.',
  ],
  'bot.faq.default_1_answer': ['پرسش متداول پیش‌فرض ۱ — پاسخ', 'پاسخ پرسش نمونهٔ ۱.'],
  'bot.faq.default_2_question': [
    'پرسش متداول پیش‌فرض ۲ — پرسش',
    'پرسش نمونهٔ ۲ که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود.',
  ],
  'bot.faq.default_2_answer': ['پرسش متداول پیش‌فرض ۲ — پاسخ', 'پاسخ پرسش نمونهٔ ۲.'],
  'bot.faq.default_3_question': [
    'پرسش متداول پیش‌فرض ۳ — پرسش',
    'پرسش نمونهٔ ۳ که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود.',
  ],
  'bot.faq.default_3_answer': ['پرسش متداول پیش‌فرض ۳ — پاسخ', 'پاسخ پرسش نمونهٔ ۳.'],
  'bot.faq.default_4_question': [
    'پرسش متداول پیش‌فرض ۴ — پرسش',
    'پرسش نمونهٔ ۴ که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود.',
  ],
  'bot.faq.default_4_answer': ['پرسش متداول پیش‌فرض ۴ — پاسخ', 'پاسخ پرسش نمونهٔ ۴.'],
  'bot.faq.default_5_question': [
    'پرسش متداول پیش‌فرض ۵ — پرسش',
    'پرسش نمونهٔ ۵ که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود.',
  ],
  'bot.faq.default_5_answer': ['پرسش متداول پیش‌فرض ۵ — پاسخ', 'پاسخ پرسش نمونهٔ ۵.'],
  'bot.faq.default_6_question': [
    'پرسش متداول پیش‌فرض ۶ — پرسش',
    'پرسش نمونهٔ ۶ که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود.',
  ],
  'bot.faq.default_6_answer': ['پرسش متداول پیش‌فرض ۶ — پاسخ', 'پاسخ پرسش نمونهٔ ۶.'],
  'bot.faq.default_7_question': [
    'پرسش متداول پیش‌فرض ۷ — پرسش',
    'پرسش نمونهٔ ۷ که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود.',
  ],
  'bot.faq.default_7_answer': ['پرسش متداول پیش‌فرض ۷ — پاسخ', 'پاسخ پرسش نمونهٔ ۷.'],
  'bot.faq.default_8_question': [
    'پرسش متداول پیش‌فرض ۸ — پرسش',
    'پرسش نمونهٔ ۸ که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود.',
  ],
  'bot.faq.default_8_answer': ['پرسش متداول پیش‌فرض ۸ — پاسخ', 'پاسخ پرسش نمونهٔ ۸.'],
  'bot.faq.default_9_question': [
    'پرسش متداول پیش‌فرض ۹ — پرسش',
    'پرسش نمونهٔ ۹ که یک بار در پرسش‌های متداول هر مجموعه کپی می‌شود.',
  ],
  'bot.faq.default_9_answer': ['پرسش متداول پیش‌فرض ۹ — پاسخ', 'پاسخ پرسش نمونهٔ ۹.'],
  'bot.support.contact_button': [
    'دکمهٔ پیام به پشتیبانی',
    'حساب تلگرام پشتیبانی را باز می‌کند؛ فقط وقتی حساب پشتیبانی تنظیم شده است.',
  ],
  'bot.support.contact': [
    'صفحهٔ تماس با پشتیبانی',
    'وقتی پرسش متداول فعالی نیست، فقط راه تماس با پشتیبانی نمایش داده می‌شود.',
  ],
  'bot.support.unconfigured': [
    'پشتیبانی تنظیم نشده',
    'هیچ حساب پشتیبانی تنظیم نشده است و این را صریح می‌گوید.',
  ],
  'bot.support.handoff_notice': [
    'اطلاع ارجاع به پشتیبان',
    'تنها پیامی که گفتگوی حساب تجاری هنگام سپرده شدن به پشتیبان از طرف هوش مصنوعی دریافت می‌کند؛ در هر ارجاع حداکثر یک بار، و اگر همکار زودتر پاسخ داده باشد فرستاده نمی‌شود.',
  ],
  'bot.support.ai_link_account': [
    'لینک ورود به ربات برای مشتری ناشناس',
    'وقتی مشتری حساب تجاری که به حسابی وصل نیست دربارهٔ سرویس خودش می‌پرسد، هوش مصنوعی به‌جای ارجاع، این پیام را با لینک شروع ربات می‌فرستد.',
  ],
  'bot.support.ai_subscription_link': [
    'لینک اشتراک از طرف هوش مصنوعی',
    'لینک اشتراک خود مشتری که هوش مصنوعی در گفتگوی حساب تجاری می‌فرستد؛ همان لینکی که «سرویس‌های من» نشان می‌دهد، فقط به مشتری شناخته‌شده و فقط برای سرویس خودش.',
  ],
  'bot.support.ai_choose_subscription': [
    'انتخاب اشتراک در ربات',
    'وقتی درخواست لینک اشتراک به یک سرویس مشخص اشاره نمی‌کند، مشتری را به فهرست سرویس‌های خودش در ربات هدایت می‌کند.',
  ],
  'bot.support.ai_files_in_bot': [
    'دریافت فایل‌ها در ربات',
    'برای سرویسی روی پنل «فقط فایل»: به‌جای لینک، مشتری با دکمه‌ای به سرویسش در ربات فرستاده می‌شود تا فایل‌ها را بگیرد.',
  ],
  'bot.support.ai_payment_provisioning_pending': [
    'در صف آماده‌سازی',
    'پرداخت تأیید شده و سرویس در صف آماده‌سازی است.',
  ],
  'bot.support.ai_payment_provisioning_unreconciled': [
    'نتیجهٔ آماده‌سازی نامشخص',
    'این سرویس به تطبیق نتیجهٔ آماده‌سازی نیاز دارد.',
  ],
  'bot.support.ai_payment_purchase_details': [
    'مشخصات خرید ثبت‌شده',
    'نام، حجم و مدت ثبت‌شده در سفارش سرویس.',
  ],
  'bot.support.ai_payment_refund_status': [
    'وضعیت بازپرداخت',
    'مبلغ و وضعیت بازپرداخت ثبت‌شده برای پرداخت مشتری.',
  ],
  'bot.support.ai_payment_refund_none': [
    'بازپرداختی در نکسا ثبت نشده',
    'برای پرداخت مشخص‌شده، هیچ بازپرداختی در سوابق نکسا ثبت نشده است.',
  ],
  'bot.support.ai_payment_refund_review': [
    'بررسی اثر بازپرداخت',
    'وضعیت سرویس به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_payment_status_line': [
    'یک خط وضعیت پرداخت',
    'هر پرداخت اخیر مشتری که هوش مصنوعی گزارش می‌کند: کد پیگیری، مبلغ، روش و وضعیت؛ بدون هیچ وعده‌ای.',
  ],
  'bot.support.ai_followup_invite': [
    'دعوت به طرح سؤال بعدی',
    'وقتی مشتری می‌گوید سؤال دیگری دارد و هنوز آن را مطرح نکرده است.',
  ],
  'bot.support.ai_payment_review_estimate': [
    'زمان تقریبی بررسی رسید',
    'برآورد تنظیم‌شده برای درگاه کارت‌به‌کارت تون‌پی تلگرام، پس از ثبت رسید در درگاه.',
  ],
  'bot.support.ai_payment_review_exceeded': [
    'گذشتن زمان تقریبی بررسی رسید',
    'برای رسیدی که هنوز پس از زمان تقریبی در انتظار بررسی درگاه است.',
  ],
  'bot.support.ai_payment_status_none': [
    'پرداختی پیدا نشد',
    'وقتی در دو هفتهٔ گذشته پرداختی برای مشتری ثبت نشده است.',
  ],
  'bot.support.ai_payment_under_review': [
    'پرداخت در حال بررسی (پیش از ارجاع)',
    'برای «پرداخت کردم ولی نیومد»: پرداخت در حال بررسی یا منتظر درگاه است؛ یک بار گفته می‌شود و گفتگو به پشتیبان سپرده می‌شود.',
  ],
  'bot.support.ai_payment_delivered': [
    'پرداخت تأییدشده و سرویس ساخته‌شده',
    'برای «پرداخت کردم ولی نیومد»: پرداخت تأیید و سرویس ساخته شده؛ لینک یا فایل‌های همان سرویس و «مشکل حل شد؟» پس از آن می‌آید.',
  ],
  'bot.support.ai_payment_provisioned_status': [
    'تأیید پرداخت و ساخت سرویس',
    'وقتی ساخت سرویس از روی سوابق تأیید شده است و پاسخ فقط وضعیت آن را توضیح می‌دهد.',
  ],
  'bot.support.ai_payment_telegram_delivery_confirmed': [
    'ارسال قبلی سرویس به تلگرام',
    'این جمله فقط با ثبت ارسال همان سرویس در تلگرام نمایش داده می‌شود.',
  ],
  'bot.support.ai_payment_settled_pending': [
    'پرداخت تأییدشده بدون سرویس تحویل‌شده',
    'برای «پرداخت کردم ولی نیومد»: پرداخت تأیید شده ولی سرویسش هنوز تحویل نشده؛ یک بار گفته می‌شود و گفتگو به پشتیبان سپرده می‌شود.',
  ],
  'bot.support.ai_payment_not_found': [
    'درخواست کد پیگیری یا مبلغ و زمان پرداخت',
    'برای «پرداخت کردم ولی نیومد» وقتی پرداخت موردنظر مشخص نیست: یک بار کد پیگیری یا مبلغ و زمان تقریبی خواسته می‌شود؛ پیام بعدی به پشتیبان می‌رود.',
  ],
  'bot.support.ai_payment_unlinked': [
    'پرداخت مشتری ناشناس',
    'برای «پرداخت کردم ولی نیومد» از مشتری‌ای که به حسابی وصل نیست: لینک ربات و ارجاع به پشتیبان.',
  ],
  'bot.support.ai_payment_older_choices': [
    'صفحهٔ بعدی انتخاب پرداخت',
    'وقتی پرداخت‌های قدیمی‌تری وجود دارد، روش نمایش آن‌ها را به مشتری توضیح می‌دهد.',
  ],
  'bot.support.ai_unsupported_content': [
    'درخواست نوشتن به‌جای پیام صوتی',
    'پاسخ هوش مصنوعی به پیام صوتی، استیکر یا فایل غیرتصویری: از مشتری می‌خواهد سؤال را بنویسد؛ گفتگو با هوش مصنوعی می‌ماند.',
  ],
  'bot.support.ai_label': [
    'برچسب پاسخ هوش مصنوعی',
    'سطر اول هر پاسخ خودکار وقتی تنظیم «برچسب هوش مصنوعی» روشن است.',
  ],
  'bot.support.ai_feedback_question': [
    'پرسش «مشکل حل شد؟»',
    'سطر آخر پاسخ خودکار، بالای دکمه‌های 👍 و 👎.',
  ],
  'bot.support.ai_feedback_thanks': ['تشکر از بازخورد مثبت', 'اعلان کوتاه پس از زدن 👍.'],
  'bot.support.ai_feedback_handoff': [
    'ارجاع پس از بازخورد منفی',
    'اعلان کوتاه پس از زدن 👎؛ گفتگو به پشتیبان سپرده می‌شود.',
  ],
  'bot.support.ai_human_requested': [
    'درخواست پشتیبان انسانی',
    'اعلان کوتاه پس از زدن «👤 پشتیبان انسانی».',
  ],
  'bot.support.ai_incident_service': [
    'پرسش موقعیت سرویس',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_network': [
    'پرسش اپراتور اینترنت',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_app': [
    'پرسش برنامهٔ اتصال',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_os': [
    'پرسش سیستم‌عامل',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_gateway': [
    'پرسش روش پرداخت',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_active': [
    'متن پیشنهادی اختلال اتصال',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_overdue': [
    'اختلال با موعد بازبینی گذشته',
    'یک پیام محتاطانه برای هر گفت‌وگو، وقتی وضعیت اختلال هنوز تأیید تازه نشده است.',
  ],
  'bot.support.ai_incident_ask_both': [
    'پرسیدن برنامه و خطا',
    'در ادامهٔ پیام محتاطانه، وقتی هیچ‌کدام معلوم نیست.',
  ],
  'bot.support.ai_incident_ask_app': [
    'پرسیدن برنامه',
    'در ادامهٔ پیام محتاطانه، وقتی فقط برنامه معلوم نیست.',
  ],
  'bot.support.ai_incident_ask_error': [
    'پرسیدن خطا',
    'در ادامهٔ پیام محتاطانه، وقتی فقط خطا معلوم نیست.',
  ],
  'bot.support.ai_incident_followup': [
    'خبر رفع اختلال',
    'متن پیش‌فرض پیگیری که مدیر بعد از رفع اختلال تأیید می‌کند.',
  ],
  'bot.support.ai_incident_optout': [
    'راه انصراف از پیگیری',
    'در پایان هر پیام پیگیری اختلال می‌آید.',
  ],
  'bot.support.ai_incident_optout_done': [
    'تأیید انصراف از پیگیری',
    'وقتی مشتری پیگیری اختلال را متوقف می‌کند.',
  ],
  'bot.support.emergency_granted': [
    'تأیید شارژ اضطراری',
    'فقط بعد از تأیید پنل فرستاده می‌شود و مقدار یا زمان مشخصی وعده نمی‌دهد.',
  ],
  'bot.support.emergency_used': [
    'در دسترس نبودن شارژ اضطراری',
    'وقتی شارژ یک‌بارمصرف این دوره قابل استفاده نیست.',
  ],
  'bot.support.ai_incident_gateway_active': [
    'اختلال درگاه مرتبط با فاکتور',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_gateway_resolved': [
    'رفع اختلال درگاه',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_resolved_error': [
    'پس از رفع، دریافت متن خطا',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_resolved_os': [
    'پس از رفع، پرسش سیستم‌عامل',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_resolved_app': [
    'پس از رفع، پرسش برنامه',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_resolved_network': [
    'پس از رفع، پرسش اپراتور',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_incident_resolved_retry': [
    'پس از رفع، بررسی روی اینترنت دیگر',
    'متن وضعیت مرتبط با مشتری. تغییر محتوای پیام به بررسی پشتیبان نیاز دارد.',
  ],
  'bot.support.ai_callback_stale': [
    'دکمهٔ غیرفعال',
    'اعلان کوتاه برای دکمه‌ای از هوش مصنوعی که دیگر کاربرد ندارد.',
  ],
  'bot.support.ai_button_human': [
    'دکمهٔ پشتیبان انسانی',
    'دکمهٔ زیر پاسخ خودکار که گفتگو را به پشتیبان انسانی می‌سپارد.',
  ],
  'bot.support.ai_button_yes': ['دکمهٔ 👍', 'پاسخ مثبت به «مشکل حل شد؟».'],
  'bot.support.ai_button_no': ['دکمهٔ 👎', 'پاسخ منفی به «مشکل حل شد؟».'],
  'bot.support.ai_button_buy': ['دکمهٔ خرید در ربات', 'پیوند به فهرست سرویس‌های ربات.'],
  'bot.support.ai_button_renew': ['دکمهٔ تمدید در ربات', 'پیوند به تمدید یک سرویس در ربات.'],
  'bot.support.ai_button_add_traffic': [
    'دکمهٔ حجم اضافه در ربات',
    'پیوند به بسته‌های حجم اضافهٔ یک سرویس در ربات.',
  ],
  'bot.support.ai_button_add_time': [
    'دکمهٔ زمان اضافه در ربات',
    'پیوند به بسته‌های زمان اضافهٔ یک سرویس در ربات.',
  ],
  'bot.support.ai_button_change_location': [
    'دکمهٔ تغییر لوکیشن در ربات',
    'پیوند به تغییر لوکیشن یک سرویس در ربات.',
  ],
  'bot.support.ai_button_trial': [
    'دکمهٔ سرویس تست در ربات',
    'پیوند به سرویس تست ربات؛ فقط برای مشتری واجد شرایط.',
  ],
  'bot.support.ai_button_rotate': [
    'دکمهٔ تغییر لینک در ربات',
    'پیوند به تغییر لینک یک سرویس در ربات؛ ربات پیش از انجام تأیید می‌گیرد.',
  ],
  'bot.support.ai_button_topup': ['دکمهٔ شارژ کیف پول در ربات', 'پیوند به شارژ کیف پول در ربات.'],
  'bot.support.ai_button_service_in_bot': [
    'دکمهٔ سرویس در ربات',
    'پیوند به کارت یک سرویس در ربات (برای گرفتن فایل‌ها).',
  ],
  'bot.support.ai_button_open_bot': ['دکمهٔ ورود به ربات', 'پیوند به ربات.'],
  'bot.support.ai_diagnostic_choose': [
    'انتخاب سرویس برای بررسی اتصال',
    'وقتی سرویس مرتبط مشخص نیست، مشتری را به انتخاب سرویس خودش در ربات راهنمایی می‌کند.',
  ],
  'bot.support.ai_diagnostic_platform': [
    'پرسش دربارهٔ دستگاه',
    'در بررسی اتصال، سیستم‌عامل یا دستگاه مشتری را می‌پرسد.',
  ],
  'bot.support.ai_diagnostic_app': [
    'پرسش دربارهٔ برنامهٔ اتصال',
    'در بررسی اتصال، نام برنامهٔ مورد استفادهٔ مشتری را می‌پرسد.',
  ],
  'bot.support.ai_diagnostic_symptom': [
    'پرسش دربارهٔ نشانهٔ مشکل',
    'از مشتری می‌پرسد اتصال برقرار نمی‌شود یا پس از اتصال قطع می‌شود.',
  ],
  'bot.support.ai_diagnostic_error': [
    'پرسش دربارهٔ خطای اتصال',
    'از مشتری متن خطا را بدون اطلاعات محرمانه می‌خواهد.',
  ],
  'bot.support.ai_diagnostic_expired': [
    'سرویس منقضی شده',
    'انقضای سرویس انتخاب‌شده را در صورت تأیید وضعیت اعلام می‌کند.',
  ],
  'bot.support.ai_diagnostic_exhausted': [
    'حجم سرویس تمام شده',
    'اتمام حجم سرویس انتخاب‌شده را در صورت تأیید وضعیت اعلام می‌کند.',
  ],
  'bot.support.ai_diagnostic_pending': [
    'سرویس در حال آماده‌سازی',
    'در انتظار فعال‌سازی بودن سرویس انتخاب‌شده را در صورت تأیید وضعیت اعلام می‌کند.',
  ],
  'bot.support.ai_diagnostic_account_unverified': [
    'نیاز به بررسی وضعیت سرویس',
    'اگر وضعیت حساب قابل تأیید نباشد، ادامهٔ بررسی را به پشتیبان می‌سپارد.',
  ],
  'bot.support.tickets_button': [
    'دکمهٔ تیکت‌ها در صفحهٔ پشتیبانی',
    'در صفحهٔ پشتیبانی و پاسخ /paysupport، فهرست تیکت‌های مشتری را باز می‌کند.',
  ],

  // --- Support tickets --------------------------------------------------------------
  'bot.ticket.list': [
    'فهرست تیکت‌های مشتری',
    'سرتیتر فهرست تیکت‌های مشتری؛ برای هر تیکت یک دکمه و سپس دکمهٔ تیکت جدید می‌آید.',
  ],
  'bot.ticket.list_empty': [
    'فهرست خالی تیکت‌ها',
    'وقتی مشتری هنوز تیکتی ثبت نکرده است؛ فقط دکمهٔ تیکت جدید دارد.',
  ],
  'bot.ticket.list_item_button': [
    'دکمهٔ یک تیکت در فهرست',
    'هر تیکت در فهرست: وضعیت، شماره و موضوع آن.',
  ],
  'bot.ticket.new_button': ['دکمهٔ تیکت جدید', 'ثبت تیکت تازه را با انتخاب موضوع شروع می‌کند.'],
  'bot.ticket.back_button': ['دکمهٔ بازگشت به تیکت‌ها', 'مشتری را به فهرست تیکت‌هایش برمی‌گرداند.'],
  'bot.ticket.choose_category': [
    'انتخاب موضوع تیکت',
    'از مشتری می‌خواهد موضوع تیکت تازه را انتخاب کند؛ برای هر دستهٔ فعال یک دکمه می‌آید.',
  ],
  'bot.ticket.category_button': [
    'دکمهٔ یک موضوع تیکت',
    'یک دستهٔ تیکت، با همان نامی که مدیر در پنل گذاشته است.',
  ],
  'bot.ticket.no_categories': [
    'ثبت تیکت فعلاً ممکن نیست',
    'هیچ دستهٔ فعالی وجود ندارد، پس تیکت تازه‌ای ثبت نمی‌شود.',
  ],
  'bot.ticket.message_prompt': [
    'درخواست نخستین پیام تیکت',
    'پس از انتخاب موضوع، نخستین پیام تیکت را می‌خواهد؛ متن یا عکس و فایل همراه با توضیح.',
  ],
  'bot.ticket.reply_prompt': [
    'درخواست پاسخ مشتری به تیکت',
    'پاسخ مشتری به یک تیکت را می‌خواهد؛ متن یا عکس و فایل.',
  ],
  'bot.ticket.message_invalid': [
    'پیام تیکت نامعتبر',
    'پیام خالی یا بلندتر از حد مجاز بود؛ مشتری می‌تواند دوباره بفرستد.',
  ],
  'bot.ticket.attachment_too_large': [
    'فایل تیکت بیش از حد بزرگ',
    'حجم فایل پیوست بیش از حد مجاز است؛ چیزی ذخیره نشد و مشتری می‌تواند دوباره بفرستد.',
  ],
  'bot.ticket.attachment_type_refused': [
    'نوع فایل تیکت پذیرفته نیست',
    'نوع فایل پیوست پذیرفته نمی‌شود؛ چیزی ذخیره نشد و مشتری می‌تواند دوباره بفرستد.',
  ],
  'bot.ticket.created': [
    'تیکت ثبت شد',
    'تیکت تازه ثبت شده است و پاسخ پشتیبانی در همین ربات می‌رسد.',
  ],
  'bot.ticket.reply_sent': ['پیام مشتری به تیکت افزوده شد', 'پاسخ مشتری به تیکت ثبت شد.'],
  'bot.ticket.open_limit': [
    'سقف تیکت‌های باز',
    'مشتری بیشترین تعداد تیکت باز مجاز را دارد و تیکت تازه ثبت نمی‌شود.',
  ],
  'bot.ticket.message_limit': [
    'سقف پیام‌های تیکت',
    'این تیکت به بیشترین تعداد پیام مجاز رسیده است؛ مشتری باید تیکت تازه ثبت کند.',
  ],
  'bot.ticket.view': [
    'گفتگوی یک تیکت',
    'سرتیتر تیکت (شماره، موضوع، وضعیت) و آخرین پیام‌های گفتگو در ربات.',
  ],
  'bot.ticket.view_older': [
    'خط پیام‌های قدیمی‌تر تیکت',
    'می‌گوید چند پیام قدیمی‌تر در نمای ربات نیامده و در پنل پشتیبانی نگه داشته شده است.',
  ],
  'bot.ticket.line_customer': [
    'پیام مشتری در گفتگوی تیکت',
    'یک پیام خود مشتری در نمای گفتگوی تیکت.',
  ],
  'bot.ticket.line_support': [
    'پیام پشتیبانی در گفتگوی تیکت',
    'یک پیام پشتیبانی در نمای گفتگوی تیکت.',
  ],
  'bot.ticket.line_ai': [
    'پیام هوش مصنوعی در گفتگوی تیکت',
    'یک پاسخ دستیار هوش مصنوعی در نمای گفتگوی تیکت؛ هرگز به‌جای پاسخ پشتیبان نشان داده نمی‌شود.',
  ],
  'bot.ticket.line_closed_by_customer': [
    'خط بستن تیکت توسط مشتری',
    'در گفتگو ثبت می‌کند که مشتری تیکت را بسته است.',
  ],
  'bot.ticket.line_closed_by_support': [
    'خط بستن تیکت توسط پشتیبانی',
    'در گفتگو ثبت می‌کند که پشتیبانی تیکت را بسته است.',
  ],
  'bot.ticket.line_reopened': [
    'خط بازگشایی تیکت',
    'در گفتگو ثبت می‌کند که پشتیبانی تیکت را دوباره باز کرده است.',
  ],
  'bot.ticket.line_system': ['رویداد تیکت', 'رویدادهایی که عنوان اختصاصی ندارند.'],
  'bot.ticket.line_escalated': [
    'خط سپردن گفتگو به پشتیبانی',
    'در گفتگو ثبت می‌کند که یک گفتگوی تلگرام بیزینس به پشتیبانی سپرده شده و این تیکت برای آن باز شده است.',
  ],
  'bot.ticket.attachment_marker': [
    'نشانهٔ پیوست در گفتگو',
    'کنار پیامی می‌آید که فایل یا عکس پیوست دارد.',
  ],
  'bot.ticket.reopen_button': [
    'دکمهٔ بازگشایی تیکت',
    'تیکت بسته‌شدهٔ همین مشتری را در مهلت مجاز دوباره باز می‌کند.',
  ],
  'bot.ticket.reply_button': [
    'دکمهٔ ارسال پاسخ به تیکت',
    'پنجرهٔ پاسخ مشتری به تیکت را باز می‌کند.',
  ],
  'bot.ticket.close_button': [
    'دکمهٔ بستن تیکت',
    'می‌پرسد آیا مشتری تیکت را می‌بندد؛ هنوز چیزی ثبت نمی‌شود.',
  ],
  'bot.ticket.close_ask': ['پرسش پیش از بستن تیکت', 'پیش از بستن تیکت توسط مشتری، تأیید می‌خواهد.'],
  'bot.ticket.close_confirm_button': ['دکمهٔ تأیید بستن تیکت', 'تیکت را می‌بندد.'],
  'bot.ticket.closed': ['تیکت بسته شد', 'مشتری تیکت خود را بسته است.'],
  'bot.ticket.already_closed': [
    'تیکت از قبل بسته است',
    'پیام یا درخواست بستن برای تیکتی که بسته شده است؛ مشتری باید تیکت تازه ثبت کند.',
  ],
  'bot.ticket.not_found': [
    'تیکت پیدا نشد',
    'تیکت وجود ندارد یا متعلق به این مشتری یا این ربات نیست.',
  ],
  'bot.ticket.status_open': ['برچسب وضعیت: باز', 'برچسب تیکتی که هنوز پاسخی نگرفته است.'],
  'bot.ticket.status_waiting_for_customer': [
    'برچسب وضعیت: منتظر پاسخ مشتری',
    'برچسب تیکتی که پشتیبانی به آن پاسخ داده و منتظر مشتری است.',
  ],
  'bot.ticket.status_waiting_for_support': [
    'برچسب وضعیت: در انتظار پشتیبانی',
    'برچسب تیکتی که مشتری در آن نوشته و منتظر پشتیبانی است.',
  ],
  'bot.ticket.status_closed': ['برچسب وضعیت: بسته‌شده', 'برچسب تیکت بسته‌شده.'],
  'bot.ticket.support_replied': [
    'پاسخ پشتیبانی به تیکت (اعلان به مشتری)',
    'وقتی پشتیبانی در پنل پاسخ می‌دهد برای مشتری فرستاده می‌شود؛ متن پاسخ هنگام ارسال از خود تیکت خوانده می‌شود.',
  ],
  'bot.ticket.ai_replied': [
    'پاسخ هوش مصنوعی به تیکت (اعلان به مشتری)',
    'وقتی دستیار هوش مصنوعی در تیکت پاسخ می‌دهد برای مشتری فرستاده می‌شود؛ متن پاسخ هنگام ارسال از خود تیکت خوانده می‌شود.',
  ],
  'bot.ticket.ai_open_in_bot': [
    'خط لینک ربات در پاسخ هوش مصنوعی به تیکت',
    'وقتی پاسخ هوش مصنوعی در تیکت مشتری را به خرید، تمدید، حجم یا زمان اضافه، تغییر لوکیشن، سرویس تست، تغییر لینک یا شارژ کیف پول در ربات می‌فرستد، این خط با لینک ساخته‌شدهٔ سیستم در انتهای پاسخ می‌آید.',
  ],
  'bot.ticket.support_attachment': [
    'پیوست پاسخ پشتیبانی (اعلان به مشتری)',
    'زیرنویس عکس یا فایلی که پشتیبانی همراه پاسخ فرستاده است؛ جدا از متن پاسخ برای مشتری ارسال می‌شود.',
  ],
  'bot.ticket.view_button': ['دکمهٔ مشاهدهٔ تیکت', 'در اعلان پاسخ پشتیبانی، تیکت را باز می‌کند.'],
  'bot.direct_message.text': [
    'پیام مستقیم به مشتری (متن)',
    'وقتی اپراتور از صفحهٔ مشتری پیامی می‌فرستد ارسال می‌شود؛ متن پیام هنگام ارسال از خود پیام خوانده می‌شود.',
  ],
  'bot.direct_message.media': [
    'پیام مستقیم به مشتری (عکس یا فایل)',
    'زیرنویس عکس یا فایلی که اپراتور از صفحهٔ مشتری فرستاده است؛ اگر توضیحی نداشته باشد آن خط حذف می‌شود.',
  ],
  'bot.custom_button.text': [
    'دکمهٔ دلخواه منو (متن)',
    'پیامی که با زدن یک دکمهٔ متنیِ ساخته‌شده توسط شما به مشتری فرستاده می‌شود؛ متن هنگام ارسال از خود دکمه خوانده می‌شود و فقط به‌صورت متن ساده ارسال می‌شود.',
  ],
  'bot.custom_button.caption': [
    'دکمهٔ دلخواه منو (زیرنویس عکس یا فایل)',
    'زیرنویس عکس یا فایلی که با زدن یک دکمهٔ دلخواه فرستاده می‌شود؛ هنگام ارسال از خود دکمه خوانده می‌شود.',
  ],
  'bot.custom_button.link': [
    'دکمهٔ دلخواه منو (لینک)',
    'پیامی که با زدن یک دکمهٔ لینک فرستاده می‌شود؛ خود لینک دکمهٔ زیر پیام است. اگر یادداشتی نداشته باشد آن خط حذف می‌شود.',
  ],
  'bot.custom_button.open_link_button': [
    'دکمهٔ باز کردن لینک',
    'دکمهٔ زیر پاسخ یک دکمهٔ لینک که نشانی شما را باز می‌کند.',
  ],
  'bot.custom_button.unavailable': [
    'دکمهٔ دلخواه در دسترس نیست',
    'پاسخ به زدن دکمه‌ای که دیگر در دسترس نیست: قابلیت خاموش شده، دکمه حذف شده یا برای این ربات نمایش داده نمی‌شود. برای کیبوردی که قبل از تغییر ارسال شده بود.',
  ],
  'bot.incident.notice': [
    'اطلاع‌رسانی رخداد یا نگهداری (به مشتری)',
    'پیامی که اپراتور دربارهٔ یک رخداد یا نگهداری برای مشتریان آسیب‌دیده می‌فرستد؛ متن هنگام ارسال از خود رخداد خوانده می‌شود.',
  ],
  'bot.ticket.category_default_1': [
    'دستهٔ پیش‌فرض تیکت ۱',
    'دستهٔ نمونهٔ ۱ که نخستین بار در دسته‌های تیکت هر مجموعه کپی می‌شود.',
  ],
  'bot.ticket.category_default_2': [
    'دستهٔ پیش‌فرض تیکت ۲',
    'دستهٔ نمونهٔ ۲ که نخستین بار در دسته‌های تیکت هر مجموعه کپی می‌شود.',
  ],
  'bot.ticket.category_default_3': [
    'دستهٔ پیش‌فرض تیکت ۳',
    'دستهٔ نمونهٔ ۳ که نخستین بار در دسته‌های تیکت هر مجموعه کپی می‌شود.',
  ],
  'bot.ticket.category_default_4': [
    'دستهٔ پیش‌فرض تیکت ۴',
    'دستهٔ نمونهٔ ۴ که نخستین بار در دسته‌های تیکت هر مجموعه کپی می‌شود.',
  ],
  'bot.ticket.category_default_5': [
    'دستهٔ پیش‌فرض تیکت ۵',
    'دستهٔ نمونهٔ ۵ که نخستین بار در دسته‌های تیکت هر مجموعه کپی می‌شود.',
  ],

  // --- Telegram admin: general ------------------------------------------------------
  'bot.menu.admin': [
    'دکمهٔ پنل مدیریت در منو',
    'دکمهٔ منوی اصلی که فقط برای مدیران دارای دسترسی نمایش داده می‌شود و پنل مدیریت را باز می‌کند.',
  ],
  'bot.admin.assistant': [
    'پیام دستیار مدیر',
    'پیش‌نمایش رخداد و نتیجهٔ تغییر را فقط به مدیر مجاز در گفت‌وگوی خصوصی نشان می‌دهد.',
  ],
  'bot.admin.assistant_button': [
    'گفت‌وگو با دستیار هوشمند',
    'صفحهٔ دستیار را در پنل خصوصی ربات باز می‌کند.',
  ],
  'bot.admin.assistant_cancel': [
    'دکمهٔ انصراف دستیار مدیریت',
    'پیشنهاد نمایش‌داده‌شده را بدون ثبت کنار می‌گذارد.',
  ],
  'bot.admin.assistant_confirm': ['تأیید تغییر رخداد', 'پیشنهاد همین مدیر را تأیید می‌کند.'],
  'bot.admin.panel': [
    'صفحهٔ اصلی پنل مدیریت تلگرام',
    'صفحهٔ آغازین پنل مدیریت در ربات؛ بخش‌ها بر اساس دسترسی هر مدیر نمایش داده می‌شوند.',
  ],

  // --- Telegram admin: receipts -----------------------------------------------------
  'bot.admin.receipts_button': [
    'دکمهٔ رسیدهای تأییدنشده',
    'صف پرداخت‌های کارت‌به‌کارتِ منتظر تصمیم را باز می‌کند.',
  ],
  'bot.admin.receipts_list': ['عنوان صف رسیدها', 'عنوان بالای فهرست پرداخت‌های منتظر بررسی.'],
  'bot.admin.receipts_none': ['صف رسیدها خالی است', 'وقتی هیچ پرداختی منتظر بررسی نیست.'],
  'bot.admin.receipt': [
    'کارت بررسی رسید',
    'توضیح زیر تصویر رسید برای مدیر: نوع عملیات، مبلغ، مشتری و یادداشت او، همراه با دکمه‌های تصمیم.',
  ],
  'bot.admin.receipt_balance': [
    'موجودی مشتری در کارت رسید',
    'نحوهٔ نمایش موجودی کیف پول مشتری داخل کارت بررسی رسید.',
  ],
  'bot.admin.receipt_duration': [
    'مدت سرویس در کارت رسید',
    'نحوهٔ نمایش مدت سرویس سفارش داخل کارت بررسی رسید.',
  ],
  'bot.admin.receipt_traffic': [
    'حجم سرویس در کارت رسید',
    'نحوهٔ نمایش حجم سرویس سفارش داخل کارت بررسی رسید.',
  ],
  'bot.admin.receipt_awaiting': [
    'اعلان رسید تازه به مدیران',
    'هنگام ثبت رسید تازه به هر مدیری که اجازهٔ بررسی دارد فرستاده می‌شود؛ کد پیگیری و مبلغ را می‌گوید.',
  ],
  'bot.admin.operation_new_service': [
    'برچسب عملیات: خرید سرویس جدید',
    'نوع عملیات در کارت رسید برای خرید سرویس تازه.',
  ],
  'bot.admin.operation_custom_service': [
    'برچسب عملیات: خرید سرویس دلخواه',
    'نوع عملیات در کارت رسید برای خرید سرویس دلخواه.',
  ],
  'bot.admin.operation_renew': ['برچسب عملیات: تمدید', 'نوع عملیات در کارت رسید برای تمدید سرویس.'],
  'bot.admin.operation_add_traffic': [
    'برچسب عملیات: افزایش حجم',
    'نوع عملیات در کارت رسید برای خرید حجم اضافه.',
  ],
  'bot.admin.operation_add_traffic_time': [
    'برچسب عملیات: افزایش حجم و زمان',
    'نوع عملیات در کارت رسید برای خرید حجم و زمان اضافه با هم.',
  ],
  'bot.admin.operation_add_time': [
    'برچسب عملیات: افزایش زمان',
    'نوع عملیات در کارت رسید برای خرید زمان اضافه.',
  ],
  'bot.admin.operation_add_devices': [
    'برچسب عملیات: افزایش کاربر / دستگاه',
    'نوع عملیات در کارت رسید برای خرید کاربر یا دستگاه اضافه.',
  ],
  'bot.admin.operation_change_location': [
    'برچسب عملیات: تغییر لوکیشن',
    'نوع عملیات در کارت رسید برای تغییر لوکیشن پولی سرویس موجود.',
  ],
  'bot.admin.operation_topup': [
    'برچسب عملیات: شارژ کیف پول',
    'نوع عملیات در کارت رسید برای شارژ کیف پول.',
  ],
  'bot.admin.receipt_already_approved': [
    'رسید قبلاً تأیید شده',
    'مدیر روی دکمهٔ رسیدی زده که قبلاً تأیید شده است؛ چیزی تغییر نمی‌کند.',
  ],
  'bot.admin.receipt_already_rejected': [
    'رسید قبلاً رد شده',
    'مدیر روی دکمهٔ رسیدی زده که قبلاً رد شده است؛ چیزی تغییر نمی‌کند.',
  ],
  'bot.admin.receipt_already_credited': [
    'رسید قبلاً به کیف پول واریز شده',
    'رسید قبلاً با واریز به کیف پول بسته شده است؛ مبلغ واریزشده را می‌گوید.',
  ],
  'bot.admin.receipt_gone': [
    'رسید دیگر منتظر بررسی نیست',
    'پرداخت پس از نمایش پیام، تأیید، رد، لغو یا منقضی شده است.',
  ],
  'bot.admin.approve_button': [
    'دکمهٔ تأیید پرداخت',
    'انتقال را تأیید می‌کند؛ از همان مسیری که پنل وب استفاده می‌کند.',
  ],
  'bot.admin.reject_button': [
    'دکمهٔ رد پرداخت',
    'رد انتقال را شروع می‌کند؛ پیش از رد، دلیل پرسیده می‌شود.',
  ],
  'bot.admin.approved': [
    'پرداخت تأیید شد (پیام به مدیر)',
    'به مدیر اعلام می‌کند تصمیم تأیید ثبت شد.',
  ],
  'bot.admin.rejected': [
    'پرداخت رد شد (پیام به مدیر)',
    'به مدیر اعلام می‌کند تصمیم رد ثبت شد و مشتری از طریق اعلان‌ها باخبر می‌شود.',
  ],
  'bot.admin.review_approved': [
    'نتیجهٔ بررسی رسید: تأیید',
    'پیام اصلی بررسی رسید پس از تأیید پرداخت به این متن تبدیل می‌شود و دکمه‌هایش حذف می‌شود.',
  ],
  'bot.admin.review_rejected': [
    'نتیجهٔ بررسی رسید: رد',
    'پیام اصلی بررسی رسید پس از رد پرداخت به این متن تبدیل می‌شود و دکمه‌هایش حذف می‌شود.',
  ],
  'bot.admin.review_blocked': [
    'نتیجهٔ بررسی رسید: بلاک کاربر',
    'پیام اصلی بررسی رسید پس از بلاک کردن مشتری به این متن تبدیل می‌شود؛ خود رسید همچنان در صف بررسی می‌ماند.',
  ],
  'bot.admin.review_credited': [
    'نتیجهٔ بررسی رسید: واریز به کیف پول',
    'پیام اصلی بررسی رسید پس از واریز مبلغ به کیف پول مشتری به این متن تبدیل می‌شود و دکمه‌هایش حذف می‌شود.',
  ],
  'bot.admin.review_final': [
    'سابقهٔ نهایی بررسی رسید',
    'پیام اصلی بررسی رسید پس از تصمیم به این سابقهٔ کامل تبدیل می‌شود: خط نتیجه، نوع عملیات، محصول، نام کاربری سرویس، شناسه و یوزرنیم تلگرام مشتری، مبلغ و کد پیگیری، و برای واریز به کیف پول موجودی پیش و پس از آن. سطری که مقداری ندارد حذف می‌شود.',
  ],
  'bot.admin.review_final_short': [
    'سابقهٔ نهایی بررسی رسید (نسخهٔ کوتاه)',
    'وقتی سابقهٔ کامل در توضیح عکس رسید جا نشود (بیش از ۱۰۲۴ نویسه)، توضیح عکس به این متن کوتاه تبدیل می‌شود و سابقهٔ کامل به‌صورت پاسخ به همان پیام فرستاده می‌شود.',
  ],
  'bot.admin.review_repeat_approved': [
    'پاسخ دکمهٔ تکراری: قبلاً تأیید شده',
    'وقتی روی پیامی که قبلاً نهایی شده دوباره دکمه‌ای زده شود و پرداخت تأیید شده باشد، همین متن کوتاه نشان داده می‌شود و کاری تکرار نمی‌شود.',
  ],
  'bot.admin.review_repeat_rejected': [
    'پاسخ دکمهٔ تکراری: قبلاً رد شده',
    'وقتی روی پیامی که قبلاً نهایی شده دوباره دکمه‌ای زده شود و پرداخت رد شده باشد، همین متن کوتاه نشان داده می‌شود.',
  ],
  'bot.admin.review_repeat_credited': [
    'پاسخ دکمهٔ تکراری: قبلاً به کیف پول واریز شده',
    'وقتی روی پیامی که قبلاً نهایی شده دوباره دکمه‌ای زده شود و رسید با واریز به کیف پول بسته شده باشد؛ چیزی دوباره واریز نمی‌شود.',
  ],
  'bot.admin.review_repeat_blocked': [
    'پاسخ دکمهٔ تکراری: کاربر قبلاً بلاک شده',
    'وقتی روی پیامی که با بلاک کردن مشتری نهایی شده دوباره دکمه‌ای زده شود و پرداخت هنوز تصمیمی نگرفته باشد.',
  ],
  'bot.admin.review_repeat_gone': [
    'پاسخ دکمهٔ تکراری: دیگر در انتظار بررسی نیست',
    'وقتی روی پیامی که قبلاً نهایی شده دوباره دکمه‌ای زده شود و پرداخت به هر دلیل دیگری دیگر در انتظار بررسی نباشد.',
  ],
  'bot.admin.reject_reason_prompt': [
    'درخواست دلیل رد پرداخت',
    'دلیل اجباری رد را از مدیر می‌خواهد؛ هنوز چیزی رد نشده است.',
  ],
  'bot.admin.reject_reason_invalid': [
    'دلیل رد پرداخت نامعتبر',
    'دلیل خالی یا بیش از حد طولانی است؛ منتظر پیام بعدی می‌ماند.',
  ],
  'bot.admin.reject_confirm': [
    'تأیید نهایی رد پرداخت',
    'پرداخت و دلیل را پیش از ثبت رد نشان می‌دهد و می‌گوید دلیل برای مشتری فرستاده می‌شود.',
  ],
  'bot.admin.reject_confirm_button': [
    'دکمهٔ ثبت رد پرداخت',
    'پرداخت را با دلیل نوشته‌شده رد می‌کند.',
  ],
  'bot.admin.reject_cancel_button': [
    'دکمهٔ انصراف از رد پرداخت',
    'رد را رها می‌کند؛ رسید در صف می‌ماند.',
  ],
  'bot.admin.reject_cancelled': [
    'رد پرداخت لغو شد',
    'مدیر رد را رها کرد؛ چیزی جابه‌جا نشده و رسید همچنان در صف است.',
  ],
  'bot.admin.reject_expired': [
    'مهلت نوشتن دلیل رد تمام شد',
    'مهلت پاسخ گذشت و پرداخت رد نشد؛ باید از رسید دوباره شروع کرد.',
  ],
  'bot.admin.credit_button': [
    'دکمهٔ واریز رسید به کیف پول',
    'تصمیم سوم برای رسید: واریز مبلغی که مدیر وارد می‌کند به کیف پول مشتری.',
  ],
  'bot.admin.credit_amount_prompt': [
    'درخواست مبلغ واریز به کیف پول',
    'مبلغ دقیق واریز را از مدیر می‌پرسد؛ فقط پیام بعدی همین مدیر برای مدت محدود خوانده می‌شود.',
  ],
  'bot.admin.credit_amount_invalid': [
    'مبلغ واریز نامعتبر',
    'پیام مدیر مبلغ قابل قبولی نیست؛ منتظر پیام بعدی می‌ماند.',
  ],
  'bot.admin.credit_confirm': [
    'تأیید نهایی واریز به کیف پول',
    'پیش از واریز، مبلغ، مشتری و پرداخت را دقیق نشان می‌دهد.',
  ],
  'bot.admin.credit_confirm_button': [
    'دکمهٔ تأیید واریز به کیف پول',
    'واریز اعلام‌شده را انجام می‌دهد.',
  ],
  'bot.admin.credit_cancel_button': [
    'دکمهٔ انصراف از واریز',
    'واریز را رها می‌کند؛ رسید در صف می‌ماند.',
  ],
  'bot.admin.credited': [
    'واریز به کیف پول انجام شد',
    'مبلغ به کیف پول مشتری واریز و پرداخت بسته شد؛ سفارش با آن تسویه نشده است.',
  ],
  'bot.admin.credit_cancelled': [
    'واریز لغو شد',
    'مدیر واریز را رها کرد؛ مبلغی جابه‌جا نشده و رسید همچنان در صف است.',
  ],
  'bot.admin.credit_expired': [
    'مهلت وارد کردن مبلغ تمام شد',
    'مهلت پاسخ مدیر برای مبلغ واریز گذشت؛ باید از رسید دوباره شروع کند.',
  ],
  'bot.admin.credit_no_receipt': [
    'واریز بدون رسید ممکن نیست',
    'برای پرداختی که رسید ندارد، واریز به کیف پول ممکن نیست.',
  ],
  'bot.admin.credit_currency': [
    'واحد پول رسید پشتیبانی نمی‌شود',
    'واحد پول این پرداخت دیگر واحد فروش نیست و واریز آن ممکن نیست؛ تأیید یا رد همچنان ممکن است.',
  ],
  'bot.admin.block_button': [
    'دکمهٔ بلاک کاربر از روی رسید',
    'دکمهٔ چهارم رسید برای مسدود کردن مشتری فرستنده.',
  ],
  'bot.admin.block_ask': [
    'پرسش بلاک کاربر از روی رسید',
    'پیش از بلاک، مشتری را نام می‌برد و می‌گوید رسید تأیید، رد یا واریز نمی‌شود.',
  ],
  'bot.admin.block_yes_button': [
    'دکمهٔ ادامهٔ بلاک و نوشتن دلیل',
    'قصد بلاک را تأیید و دلیل را درخواست می‌کند؛ هنوز چیزی ثبت نمی‌شود.',
  ],
  'bot.admin.block_cancel_button': [
    'دکمهٔ انصراف از بلاک (رسید)',
    'بلاک را رها می‌کند؛ وضعیت مشتری تغییری نمی‌کند.',
  ],
  'bot.admin.block_reason_prompt': [
    'درخواست دلیل بلاک (رسید)',
    'دلیل اجباری بلاک را از مدیر می‌خواهد؛ فقط پیام بعدی همین مدیر برای چند دقیقه خوانده می‌شود.',
  ],
  'bot.admin.block_reason_invalid': [
    'دلیل بلاک نامعتبر (رسید)',
    'دلیل خالی یا بیش از حد طولانی است؛ منتظر پیام بعدی می‌ماند.',
  ],
  'bot.admin.block_confirm': [
    'تأیید نهایی بلاک (رسید)',
    'مشتری و دلیل را پیش از ثبت بلاک دوباره نشان می‌دهد.',
  ],
  'bot.admin.block_confirm_button': ['دکمهٔ ثبت بلاک (رسید)', 'بلاک را ثبت می‌کند.'],
  'bot.admin.blocked_from_receipt': [
    'کاربر از روی رسید بلاک شد',
    'مشتری بلاک شد، اما رسید هنوز بررسی نشده و در صف است.',
  ],
  'bot.admin.block_already': [
    'کاربر از قبل بلاک بوده (رسید)',
    'مشتری از قبل مسدود بوده و دلیل قبلی تغییری نکرد؛ رسید همچنان منتظر تصمیم است.',
  ],
  'bot.admin.block_cancelled': ['بلاک لغو شد (رسید)', 'بلاک رها شد و وضعیت مشتری تغییری نکرد.'],
  'bot.admin.block_expired': [
    'مهلت نوشتن دلیل بلاک تمام شد (رسید)',
    'مهلت پاسخ گذشت و چیزی ثبت نشد؛ باید از رسید دوباره شروع کرد.',
  ],

  // --- Telegram admin: services -----------------------------------------------------
  'bot.admin.services_button': [
    'دکمهٔ بخش سرویس‌ها (مدیریت)',
    'بخش سرویس‌های نیازمند رسیدگی را در پنل مدیریت باز می‌کند.',
  ],
  'bot.admin.services_section': [
    'صفحهٔ سرویس‌های نیازمند رسیدگی',
    'دو صف را معرفی می‌کند: سرویس‌هایی با وضعیت نامعلوم روی پنل و سرویس‌هایی که لینکشان تحویل نشد.',
  ],
  'bot.admin.services_none': ['هیچ سرویسی رسیدگی نمی‌خواهد', 'وقتی هر دو صف سرویس‌ها خالی است.'],
  'bot.admin.services_browse_button': [
    'دکمهٔ همهٔ سرویس‌ها (مدیریت)',
    'فهرست کامل سرویس‌ها را کنار صف رسیدگی باز می‌کند.',
  ],
  'bot.admin.services_browse': [
    'فهرست همهٔ سرویس‌ها (مدیریت)',
    'فهرست سرویس‌ها از تازه‌ترین، یک دکمه برای هر سرویس.',
  ],
  'bot.admin.services_browse_none': [
    'سرویسی برای نمایش نیست (مدیریت)',
    'سرویسی در این مجموعه یا در ادامهٔ این صفحه نیست.',
  ],
  'bot.admin.services_more_button': [
    'دکمهٔ صفحهٔ بعد سرویس‌ها (مدیریت)',
    'صفحهٔ بعد فهرست سرویس‌ها در پنل مدیریت.',
  ],
  'bot.admin.services_back_button': [
    'دکمهٔ بازگشت به بخش سرویس‌ها',
    'از یک سرویس به بخش سرویس‌های پنل مدیریت برمی‌گرداند.',
  ],
  'bot.admin.service': [
    'جزئیات سرویس برای مدیر',
    'اطلاعات یک سرویس در پنل مدیریت تلگرام: مشتری، پنل، وضعیت، مصرف، انقضا و آخرین عملیات؛ بدون لینک اشتراک.',
  ],
  'bot.admin.service_gone': [
    'سرویس پیدا نشد (مدیریت)',
    'سرویس متعلق به این مجموعه نیست یا دیگر وجود ندارد.',
  ],
  'bot.admin.service_sync_button': [
    'دکمهٔ خواندن مصرف از پنل',
    'مصرف سرویس را دوباره از پنل می‌خواند.',
  ],
  'bot.admin.service_resend_button': [
    'دکمهٔ ارسال مجدد لینک به مشتری',
    'لینک و تنظیمات سرویس را دوباره برای مشتری می‌فرستد.',
  ],
  'bot.admin.service_retry_button': [
    'دکمهٔ تلاش مجدد برای ساخت سرویس',
    'ساخت دوبارهٔ حساب روی پنل را درخواست می‌کند؛ سرویس با وضعیت نامعلوم ابتدا تطبیق داده می‌شود.',
  ],
  'bot.admin.service_reconcile_button': [
    'دکمهٔ تطبیق سرویس با پنل',
    'وضعیت نامعلوم سرویس را با پنل تطبیق می‌دهد تا بدون ساخت حساب تکراری روشن شود.',
  ],
  'bot.admin.service_suspend_button': [
    'دکمهٔ غیرفعال کردن سرویس (مدیریت)',
    'حساب را روی پنل موقتاً غیرفعال می‌کند.',
  ],
  'bot.admin.service_resume_button': [
    'دکمهٔ فعال کردن سرویس (مدیریت)',
    'حساب غیرفعال‌شده را دوباره فعال می‌کند.',
  ],
  'bot.admin.service_rotate_link_button': [
    'دکمهٔ لینک اشتراک جدید (مدیریت)',
    'درخواست ساخت لینک اشتراک جدید برای مشتری را شروع می‌کند؛ نیاز به تأیید دوم دارد.',
  ],
  'bot.admin.service_rotate_link_ask': [
    'پرسش تأیید لینک اشتراک جدید (مدیریت)',
    'می‌گوید پنل لینک تازه می‌سازد و برای مشتری فرستاده می‌شود.',
  ],
  'bot.admin.service_rotate_link_confirm_button': [
    'دکمهٔ تأیید ساخت لینک جدید (مدیریت)',
    'تنها دکمه‌ای که از پنل لینک تازه می‌خواهد.',
  ],
  'bot.admin.service_terminate_button': [
    'دکمهٔ پایان دادن به سرویس (مدیریت)',
    'درخواست پایان سرویس را شروع می‌کند؛ نیاز به تأیید دوم دارد.',
  ],
  'bot.admin.service_terminate_ask': [
    'پرسش تأیید پایان سرویس (مدیریت)',
    'می‌گوید حساب مشتری روی پنل حذف می‌شود و برگشت‌پذیر نیست.',
  ],
  'bot.admin.service_terminate_confirm_button': [
    'دکمهٔ تأیید پایان سرویس (مدیریت)',
    'تنها دکمه‌ای که حساب را روی پنل حذف می‌کند.',
  ],
  'bot.admin.service_planned': [
    'درخواست مدیر روی سرویس ثبت شد',
    'درخواست ثبت شده ولی هنوز روی پنل اعمال نشده است؛ نتیجه بعداً مشخص می‌شود.',
  ],
  'bot.admin.service_resent': [
    'لینک برای مشتری فرستاده شد',
    'تنظیمات سرویس دوباره برای مشتری فرستاده شد.',
  ],
  'bot.admin.service_unavailable': [
    'این کار روی سرویس ممکن نیست (مدیریت)',
    'یک پیام برای همهٔ دلایل؛ دلیل دقیق در پنل وب دیده می‌شود.',
  ],
  'bot.admin.service_customer_button': [
    'دکمهٔ مشتری این سرویس',
    'صفحهٔ مشتری صاحب سرویس را باز می‌کند؛ فقط برای مدیر دارای دسترسی مشتری‌ها.',
  ],
  'bot.admin.service_ambiguous': [
    'یوزرنیم مشترک بین چند سرویس',
    'نام کاربری جست‌وجوشده روی بیش از یک سرویس است؛ همهٔ موارد را نشان می‌دهد.',
  ],
  'bot.admin.service_usage': [
    'راهنمای دستور /service',
    'دستور /service بدون مقدار درست فرستاده شده؛ شکل درست آن را تکرار می‌کند.',
  ],

  // --- Telegram admin: reminders ----------------------------------------------------
  'bot.admin.reminders_button': [
    'دکمهٔ تنظیمات یادآور',
    'بخش تنظیمات یادآور سرویس را از پنل مدیریت باز می‌کند.',
  ],
  'bot.admin.reminders_section': [
    'صفحهٔ تنظیمات یادآور',
    'همهٔ تنظیمات و کلیدهای یادآور سرویس را با مقدار فعلی نشان می‌دهد.',
  ],
  'bot.admin.reminder_expiry_first_button': [
    'دکمهٔ یادآور اول انقضا',
    'انتخاب تعداد روزِ یادآور اول انقضا را باز می‌کند.',
  ],
  'bot.admin.reminder_expiry_second_button': [
    'دکمهٔ یادآور دوم انقضا',
    'انتخاب تعداد روزِ یادآور دوم انقضا را باز می‌کند.',
  ],
  'bot.admin.reminder_usage_first_button': [
    'دکمهٔ آستانهٔ اول مصرف',
    'انتخاب درصد آستانهٔ اول مصرف را باز می‌کند.',
  ],
  'bot.admin.reminder_usage_second_button': [
    'دکمهٔ آستانهٔ دوم مصرف',
    'انتخاب درصد آستانهٔ دوم مصرف را باز می‌کند.',
  ],
  'bot.admin.reminder_usage_final_button': [
    'دکمهٔ آستانهٔ پایانی مصرف',
    'انتخاب درصد آستانهٔ پایانی مصرف را باز می‌کند.',
  ],
  'bot.admin.reminder_choose': [
    'انتخاب مقدار تازهٔ یادآور',
    'یک تنظیم، مقدار فعلی آن و مقدارهای قابل انتخاب را نشان می‌دهد.',
  ],
  'bot.admin.reminder_saved': [
    'تنظیم یادآور ذخیره شد',
    'مقداری را که اکنون ذخیره شده است نام می‌برد.',
  ],
  'bot.admin.reminder_refused': [
    'تنظیم یادآور پذیرفته نشد',
    'این ترکیب مقدارها مجاز نیست؛ دلیل دقیق را می‌گوید.',
  ],

  // --- Telegram admin: panels and username policy -----------------------------------
  'bot.admin.panels_button': [
    'دکمهٔ بخش پنل‌ها',
    'بخش پنل‌ها را در پنل مدیریت باز می‌کند؛ فقط برای مدیر دارای دسترسی پنل‌ها.',
  ],
  'bot.admin.panels_section': [
    'فهرست پنل‌ها',
    'پنل‌های در سرویس را از تازه‌ترین، یک دکمه برای هر پنل، نشان می‌دهد.',
  ],
  'bot.admin.panels_none': [
    'هیچ پنلی در سرویس نیست',
    'می‌گوید پنل‌ها در پنل وب ساخته می‌شوند، چون اطلاعات ورود در گفت‌وگو وارد نمی‌شود.',
  ],
  'bot.admin.panels_more_button': ['دکمهٔ صفحهٔ بعد پنل‌ها', 'صفحهٔ بعد فهرست پنل‌ها.'],
  'bot.admin.panel_detail': [
    'جزئیات پنل',
    'نام، نوع، وضعیت، سلامت، ظرفیت و تنظیمات یوزرنیم یک پنل.',
  ],
  'bot.admin.panel_gone': ['پنل پیدا نشد', 'پنل متعلق به این مجموعه نیست یا دیگر وجود ندارد.'],
  'bot.admin.panel_username_usage': [
    'راهنمای دستورهای یوزرنیم پنل',
    'دستور پیشوند یا الگوی یوزرنیم بدون شمارهٔ پنل یا بدون مقدار فرستاده شده؛ شکل درست هر دو دستور را تکرار می‌کند.',
  ],
  'bot.admin.panel_test_button': [
    'دکمهٔ تست اتصال پنل',
    'اتصال به پنل را آزمایش می‌کند؛ فقط برای مدیر دارای اجازهٔ ویرایش پنل.',
  ],
  'bot.admin.panel_tested': ['تست اتصال انجام شد', 'تست واقعی انجام شد و سلامت پنل به‌روز شد.'],
  'bot.admin.panel_test_replayed': [
    'تست تازه انجام نشد',
    'همین درخواست قبلاً انجام شده یا پنل به‌تازگی بررسی شده است؛ سلامت ذخیره‌شده نمایش داده می‌شود.',
  ],
  'bot.admin.panel_enable_button': [
    'دکمهٔ بازگرداندن پنل به سرویس',
    'پنل غیرفعال را دوباره به سرویس برمی‌گرداند؛ نیاز به تست اتصال موفق دارد.',
  ],
  'bot.admin.panel_disable_button': [
    'دکمهٔ خارج کردن پنل از سرویس',
    'فروش تازه روی پنل و پایش آن را متوقف می‌کند؛ به سرویس‌های موجود دست نمی‌زند.',
  ],
  'bot.admin.panel_enabled': [
    'پنل به سرویس برگشت',
    'پنل دوباره قابل فروش است و پایش آن از سر گرفته شد.',
  ],
  'bot.admin.panel_disabled': [
    'پنل از سرویس خارج شد',
    'فروش تازه متوقف شد ولی سرویس‌های موجود روی پنل کار می‌کنند.',
  ],
  'bot.admin.panel_not_validated': [
    'نیاز به تست اتصال موفق',
    'بازگرداندن پنل رد شد چون تست اتصال موفقی برای تنظیمات فعلی آن نیست.',
  ],
  'bot.admin.panel_archive_button': [
    'دکمهٔ بایگانی پنل',
    'پرسش تأیید بایگانی را باز می‌کند؛ خودش چیزی را تغییر نمی‌دهد.',
  ],
  'bot.admin.panel_archive_ask': [
    'پرسش تأیید بایگانی پنل',
    'می‌گوید بایگانی چه می‌کند و چه نمی‌کند؛ سرویس‌های موجود پایان نمی‌یابند.',
  ],
  'bot.admin.panel_archive_confirm_button': [
    'دکمهٔ تأیید بایگانی پنل',
    'تنها دکمه‌ای که پنل را بایگانی می‌کند.',
  ],
  'bot.admin.panel_archived': [
    'پنل بایگانی شد',
    'پنل بایگانی شد و نامش آزاد است؛ بازگردانی از بایگانی در پنل وب انجام می‌شود.',
  ],
  'bot.admin.panel_unavailable': [
    'این کار روی پنل ممکن نیست',
    'یک پیام برای همهٔ دلایل؛ دلیل دقیق در پنل وب دیده می‌شود.',
  ],
  'bot.admin.username_button': [
    'دکمهٔ تنظیم یوزرنیم سرویس‌های پنل',
    'بخش سیاست یوزرنیم پنل را از صفحهٔ جزئیات آن باز می‌کند.',
  ],
  'bot.admin.username_section': [
    'تنظیمات یوزرنیم پنل',
    'سیاست کامل یوزرنیم پنل را پیش از ویرایش نشان می‌دهد، همراه با یک نمونه.',
  ],
  'bot.admin.username_custom_button': [
    'کلید یوزرنیم دلخواه پنل',
    'امکان انتخاب یوزرنیم توسط مشتری را برای این پنل روشن یا خاموش می‌کند.',
  ],
  'bot.admin.username_automatic_button': [
    'کلید یوزرنیم خودکار پنل',
    'امکان ساخت خودکار یوزرنیم را برای این پنل روشن یا خاموش می‌کند.',
  ],
  'bot.admin.username_strategy_random': [
    'روش خودکار: تصادفی ۱۲ نویسه‌ای',
    'روش ساخت یوزرنیم با دوازده نویسهٔ تصادفی را انتخاب می‌کند.',
  ],
  'bot.admin.username_strategy_prefix_random': [
    'روش خودکار: پیشوند + تصادفی',
    'روش ساخت یوزرنیم با پیشوند ذخیره‌شده و نویسه‌های تصادفی را انتخاب می‌کند.',
  ],
  'bot.admin.username_strategy_telegram_id_random': [
    'روش خودکار: شناسهٔ تلگرام + تصادفی',
    'روش ساخت یوزرنیم با شناسهٔ تلگرام مشتری را انتخاب می‌کند.',
  ],
  'bot.admin.username_refused': [
    'تنظیم یوزرنیم ذخیره نشد',
    'سیاست یوزرنیم پذیرفته نشد و چیزی ذخیره نشد؛ دلیل را می‌گوید.',
  ],

  // --- Telegram admin: customers ----------------------------------------------------
  'bot.admin.customers_button': [
    'دکمهٔ بخش مشتری‌ها',
    'بخش مشتری‌ها را در پنل مدیریت باز می‌کند؛ فقط برای مدیر دارای دسترسی مشتری‌ها.',
  ],
  'bot.admin.customers_section': [
    'فهرست مشتری‌ها',
    'مشتری‌ها را از قدیمی‌ترین، همراه با شکل دقیق دستور جست‌وجو نشان می‌دهد.',
  ],
  'bot.admin.customers_none': [
    'هنوز مشتری‌ای نیست',
    'هنوز هیچ مشتری‌ای با این ربات تماس نگرفته است.',
  ],
  'bot.admin.customers_more_button': ['دکمهٔ صفحهٔ بعد مشتری‌ها', 'صفحهٔ بعد فهرست مشتری‌ها.'],
  'bot.admin.customers_back_button': [
    'دکمهٔ بازگشت به فهرست مشتری‌ها',
    'از یک مشتری به صفحهٔ اول فهرست مشتری‌ها برمی‌گرداند.',
  ],
  'bot.admin.customer_detail': [
    'جزئیات مشتری',
    'شناسه و نام کاربری تلگرام، نام، وضعیت، دلیل مسدودی و زمان‌های اولین و آخرین فعالیت.',
  ],
  'bot.admin.customer_gone': [
    'مشتری پیدا نشد',
    'یک پاسخ برای شناسهٔ ناشناخته، نامعتبر یا متعلق به مجموعهٔ دیگر.',
  ],
  'bot.admin.customer_block_button': [
    'دکمهٔ مسدود کردن مشتری',
    'مسدود کردن مشتری را شروع می‌کند؛ فقط برای مدیر دارای اجازهٔ مسدودسازی.',
  ],
  'bot.admin.customer_unblock_button': [
    'دکمهٔ رفع مسدودی مشتری',
    'رفع مسدودی مشتری را شروع می‌کند.',
  ],
  'bot.admin.customer_status_changed': [
    'وضعیت مشتری تغییر کرد',
    'وضعیتی را که مشتری اکنون دارد نام می‌برد.',
  ],
  'bot.admin.customer_block_ask': [
    'پرسش مسدود کردن مشتری',
    'پیش از ثبت، مشتری را نام می‌برد و می‌گوید دلیل پرسیده و به او نشان داده می‌شود.',
  ],
  'bot.admin.customer_block_reason_prompt': [
    'درخواست دلیل مسدودی مشتری',
    'دلیل اجباری مسدودی را از مدیر می‌خواهد؛ فقط پیام بعدی همین مدیر برای چند دقیقه خوانده می‌شود.',
  ],
  'bot.admin.customer_block_confirm': [
    'تأیید نهایی مسدودی مشتری',
    'دلیل نوشته‌شده را دوباره نشان می‌دهد و تنها دکمهٔ مسدودسازی را ارائه می‌کند.',
  ],
  'bot.admin.customer_block_already': [
    'مشتری از قبل مسدود بوده',
    'مشتری از قبل مسدود بوده و دلیل قبلی تغییری نکرد.',
  ],
  'bot.admin.customer_block_cancelled': [
    'مسدود کردن مشتری لغو شد',
    'مسدودسازی رها شد و وضعیت مشتری تغییری نکرد.',
  ],
  'bot.admin.customer_block_expired': [
    'مهلت نوشتن دلیل مسدودی تمام شد',
    'مهلت پاسخ گذشت و مشتری مسدود نشد.',
  ],
  'bot.admin.customer_unblock_ask': [
    'پرسش رفع مسدودی مشتری',
    'پیش از رفع مسدودی تأیید می‌گیرد؛ دلیل قبلی پاک می‌شود.',
  ],
  'bot.admin.customer_unblock_confirm_button': [
    'دکمهٔ تأیید رفع مسدودی',
    'تنها دکمه‌ای که مسدودی مشتری را برمی‌دارد.',
  ],
  'bot.admin.customer_usage': [
    'راهنمای دستور /customer',
    'دستور /customer بدون شناسهٔ تلگرام درست فرستاده شده؛ شکل درست آن را تکرار می‌کند.',
  ],

  // --- Telegram admin: categories ---------------------------------------------------
  'bot.admin.apps_button': [
    'دکمهٔ برنامه‌ها در پنل مدیریت تلگرام',
    'بخش برنامه‌ها را برای تنظیم ویدیوی آموزشی باز می‌کند؛ برای مدیری که اجازهٔ دیدن برنامه‌ها را دارد.',
  ],
  'bot.admin.apps_section': [
    'فهرست برنامه‌ها در پنل مدیریت تلگرام',
    'بالای دکمه‌های برنامه‌ها، برای انتخاب برنامه‌ای که ویدیوی آموزشی آن تنظیم می‌شود.',
  ],
  'bot.admin.apps_empty': [
    'فهرست خالی برنامه‌ها در پنل مدیریت تلگرام',
    'وقتی هنوز برنامه‌ای در پنل وب ثبت نشده است.',
  ],
  'bot.admin.app_detail_video': [
    'صفحهٔ برنامه با ویدیو',
    'صفحهٔ یک برنامه در پنل مدیریت تلگرام وقتی ویدیوی آموزشی برای این ربات تنظیم شده است.',
  ],
  'bot.admin.app_detail_no_video': [
    'صفحهٔ برنامه بدون ویدیو',
    'صفحهٔ یک برنامه در پنل مدیریت تلگرام وقتی هنوز ویدیوی آموزشی ندارد.',
  ],
  'bot.admin.app_video_set_button': [
    'دکمهٔ تنظیم ویدیو',
    'درخواست ارسال ویدیوی آموزشی برای برنامه را باز می‌کند.',
  ],
  'bot.admin.app_video_delete_button': [
    'دکمهٔ حذف ویدیو',
    'پیش از حذف ویدیوی آموزشی تأیید می‌گیرد.',
  ],
  'bot.admin.app_video_delete_ask': ['تأیید حذف ویدیو', 'پرسش پیش از حذف ویدیوی آموزشی یک برنامه.'],
  'bot.admin.app_video_delete_confirm_button': [
    'دکمهٔ تأیید حذف ویدیو',
    'ویدیوی آموزشی را حذف می‌کند.',
  ],
  'bot.admin.app_video_prompt': [
    'درخواست ارسال ویدیو',
    'پس از زدن «تنظیم ویدیو»؛ از مدیر می‌خواهد ویدیو را بفرستد.',
  ],
  'bot.admin.app_video_cancel_button': [
    'دکمهٔ انصراف از ارسال ویدیو',
    'درخواست ارسال ویدیو را بدون ذخیرهٔ چیزی می‌بندد.',
  ],
  'bot.admin.app_video_saved': ['ویدیو ذخیره شد', 'پس از دریافت ویدیوی آموزشی از مدیر.'],
  'bot.admin.app_video_deleted': ['ویدیو حذف شد', 'پس از حذف ویدیوی آموزشی.'],
  'bot.admin.app_video_cancelled': ['ارسال ویدیو لغو شد', 'پس از زدن انصراف.'],
  'bot.admin.description_capture_done': [
    'توضیح محصول دریافت شد',
    'وقتی پیام مدیر از تلگرام به‌عنوان توضیح محصول گرفته شد؛ ذخیره از صفحهٔ محصول انجام می‌شود.',
  ],
  'bot.admin.description_capture_expired': [
    'درخواست توضیح منقضی شد',
    'وقتی پیامی پس از پایان ده دقیقهٔ درخواست «ارسال توضیح از تلگرام» فرستاده می‌شود.',
  ],
  'bot.admin.description_capture_denied': [
    'اجازهٔ ویرایش محصول نیست',
    'وقتی فرستندهٔ پیام دیگر اجازهٔ ویرایش محصول ندارد.',
  ],
  'bot.admin.description_capture_rejected': [
    'توضیح پذیرفته نشد',
    'وقتی پیام خالی است یا از حد مجاز طولانی‌تر است؛ درخواست باز می‌ماند.',
  ],
  'bot.admin.app_video_stale': [
    'درخواست ویدیو باز نیست',
    'وقتی ویدیویی بدون درخواست باز (یا پس از انقضا) فرستاده می‌شود؛ چیزی ذخیره نمی‌شود.',
  ],
  'bot.admin.apps_back_button': [
    'بازگشت به برنامه‌ها',
    'دکمهٔ بازگشت به فهرست برنامه‌ها در پنل مدیریت تلگرام.',
  ],
  'bot.admin.app_back_button': [
    'بازگشت به برنامه',
    'دکمهٔ بازگشت به صفحهٔ برنامه در پنل مدیریت تلگرام.',
  ],
  'bot.admin.app_not_found': [
    'برنامه یافت نشد',
    'وقتی برنامه‌ای که دکمه به آن اشاره می‌کند دیگر وجود ندارد.',
  ],
  'bot.admin.categories_button': [
    'دکمهٔ بخش دسته‌بندی‌ها',
    'بخش دسته‌بندی‌ها را در پنل مدیریت باز می‌کند.',
  ],
  'bot.admin.categories_section': [
    'فهرست دسته‌بندی‌ها (مدیریت)',
    'دسته‌ها به ترتیبی که مشتری می‌بیند، با وضعیت و نمایش هر کدام و دستور ساخت دستهٔ تازه.',
  ],
  'bot.admin.categories_none': [
    'هنوز دسته‌ای ساخته نشده',
    'هیچ دسته‌ای نیست؛ دستور ساخت دسته را نام می‌برد.',
  ],
  'bot.admin.categories_next_button': [
    'دکمهٔ صفحهٔ بعد دسته‌ها (مدیریت)',
    'صفحهٔ بعد فهرست دسته‌ها در پنل مدیریت.',
  ],
  'bot.admin.categories_previous_button': [
    'دکمهٔ صفحهٔ قبل دسته‌ها (مدیریت)',
    'صفحهٔ قبل فهرست دسته‌ها در پنل مدیریت.',
  ],
  'bot.admin.categories_back_button': [
    'دکمهٔ بازگشت به دسته‌بندی‌ها (مدیریت)',
    'به فهرست دسته‌بندی‌ها در پنل مدیریت برمی‌گرداند.',
  ],
  'bot.admin.category_detail': [
    'جزئیات دسته',
    'نام، ایموجی، وضعیت، نمایش و تعداد محصولات دسته، با دستورهای ویرایش آن.',
  ],
  'bot.admin.category_gone': [
    'دسته پیدا نشد',
    'یک پاسخ برای شناسهٔ ناشناخته، نامعتبر یا متعلق به مجموعهٔ دیگر.',
  ],
  'bot.admin.category_activate_button': ['دکمهٔ فعال کردن دسته', 'دسته را فعال می‌کند.'],
  'bot.admin.category_deactivate_button': [
    'دکمهٔ غیرفعال کردن دسته',
    'دسته را غیرفعال می‌کند؛ هیچ محصولی از آن، حتی با لینک مستقیم، قابل خرید نیست.',
  ],
  'bot.admin.category_show_button': [
    'دکمهٔ نمایش دسته به مشتری',
    'دسته را دوباره در فهرست مشتری نشان می‌دهد.',
  ],
  'bot.admin.category_hide_button': [
    'دکمهٔ پنهان کردن دسته',
    'دسته را از فهرست پنهان می‌کند؛ محصولاتش با لینک مستقیم قابل سفارش می‌مانند.',
  ],
  'bot.admin.category_up_button': [
    'دکمهٔ جابه‌جایی دسته به بالا',
    'دسته را یک جایگاه بالاتر می‌برد.',
  ],
  'bot.admin.category_down_button': [
    'دکمهٔ جابه‌جایی دسته به پایین',
    'دسته را یک جایگاه پایین‌تر می‌برد.',
  ],
  'bot.admin.category_delete_button': [
    'دکمهٔ حذف دسته',
    'پرسش تأیید حذف را باز می‌کند؛ خودش چیزی حذف نمی‌کند.',
  ],
  'bot.admin.category_delete_ask': ['پرسش تأیید حذف دسته', 'پیش از حذف دستهٔ خالی تأیید می‌گیرد.'],
  'bot.admin.category_delete_confirm_button': [
    'دکمهٔ تأیید حذف دسته',
    'تنها دکمه‌ای که دسته را حذف می‌کند.',
  ],
  'bot.admin.category_deleted': [
    'دسته حذف شد',
    'دسته حذف شد؛ سفارش‌های گذشته نام آن را نگه می‌دارند.',
  ],
  'bot.admin.category_not_empty': [
    'دسته هنوز محصول دارد',
    'حذف رد شد چون دسته هنوز محصول دارد؛ تعداد محصولات را می‌گوید.',
  ],
  'bot.admin.category_usage': [
    'راهنمای دستورهای دسته‌بندی',
    'دستور دسته‌بندی ناقص یا نامعتبر است؛ شکل درست هر سه دستور را تکرار می‌کند.',
  ],
  'bot.admin.category_products_button': [
    'دکمهٔ انتقال محصول به دستهٔ دیگر',
    'فهرست محصولات را برای جابه‌جایی بین دسته‌ها باز می‌کند.',
  ],
  'bot.admin.category_products': [
    'فهرست محصولات برای انتقال',
    'هر دکمه نام محصول و دستهٔ فعلی آن را نشان می‌دهد.',
  ],
  'bot.admin.category_products_none': [
    'محصولی در این صفحه نیست',
    'هیچ محصولی نیست یا فهرست تمام شده است.',
  ],
  'bot.admin.category_products_more_button': [
    'دکمهٔ محصولات بیشتر',
    'صفحهٔ بعد فهرست محصولات برای انتقال.',
  ],
  'bot.admin.category_pick': ['انتخاب دستهٔ مقصد', 'می‌پرسد محصول به کدام دسته منتقل شود.'],
  'bot.admin.category_pick_none': [
    'دستهٔ دیگری برای انتقال نیست',
    'دستهٔ دیگری برای انتقال این محصول نیست؛ دستور ساخت دسته را نام می‌برد.',
  ],
  'bot.admin.category_moved': [
    'محصول به دستهٔ دیگر منتقل شد',
    'محصول به دستهٔ تازه رفت؛ سفارش‌های گذشته دستهٔ خرید خود را نگه می‌دارند.',
  ],
  'bot.admin.product_gone': [
    'محصول پیدا نشد',
    'یک پاسخ برای شناسهٔ ناشناخته، نامعتبر یا متعلق به مجموعهٔ دیگر.',
  ],

  // --- Telegram admin: administrators -----------------------------------------------
  'bot.admin.section_button': [
    'دکمهٔ بخش ادمین‌ها',
    'بخش مدیریت دسترسی تلگرام ادمین‌ها را باز می‌کند.',
  ],
  'bot.admin.section': [
    'فهرست ادمین‌ها',
    'ادمین‌های دارای دسترسی تلگرام و شکل دقیق دستورهای این بخش.',
  ],
  'bot.admin.admins_none': [
    'هیچ ادمینی دسترسی تلگرام ندارد',
    'می‌گوید ادمین‌ها در پنل وب ساخته می‌شوند.',
  ],
  'bot.admin.admin_detail': [
    'جزئیات ادمین',
    'نام کاربری، نام نمایشی، وضعیت، نقش‌ها و اتصال تلگرام یک ادمین؛ بدون گذرواژه.',
  ],
  'bot.admin.admin_enable_button': [
    'دکمهٔ فعال کردن ادمین',
    'ادمین غیرفعال را با همان نقش‌ها و اتصال قبلی دوباره فعال می‌کند.',
  ],
  'bot.admin.admin_disable_button': [
    'دکمهٔ غیرفعال کردن ادمین',
    'همهٔ دسترسی‌ها و نشست‌های ادمین را متوقف می‌کند؛ برای خود مدیر و آخرین مالک مجاز نیست.',
  ],
  'bot.admin.admin_status_changed': [
    'وضعیت ادمین تغییر کرد',
    'وضعیتی را که ادمین اکنون دارد نام می‌برد.',
  ],
  'bot.admin.admin_gone': [
    'ادمین پیدا نشد',
    'یک پاسخ برای شناسهٔ ناشناخته، نامعتبر یا متعلق به مجموعهٔ دیگر.',
  ],
  'bot.admin.revoke_button': [
    'دکمهٔ قطع دسترسی تلگرام ادمین',
    'دسترسی تلگرام ادمین را برمی‌دارد؛ حساب، نقش‌ها و ورود به پنل وب او دست‌نخورده می‌ماند.',
  ],
  'bot.admin.admins_back_button': [
    'دکمهٔ بازگشت به فهرست ادمین‌ها',
    'از یک ادمین به فهرست ادمین‌ها برمی‌گرداند.',
  ],
  'bot.admin.linked': ['دسترسی تلگرام ادمین ثبت شد', 'یک حساب تلگرام به ادمین متصل شد.'],
  'bot.admin.revoked': ['دسترسی تلگرام ادمین حذف شد', 'ادمین دیگر دسترسی تلگرام ندارد.'],
  'bot.admin.roles_set': ['نقش‌های ادمین تغییر کرد', 'نقش‌های تازهٔ ادمین را نام می‌برد.'],
  'bot.admin.role_web_only': [
    'تغییر نقش فقط در پنل وب',
    'پاسخ دستور /role: تغییر نقش به تأیید هویت نیاز دارد و فقط در پنل مدیریت وب انجام می‌شود.',
  ],
  'bot.admin.usage': [
    'راهنمای دستورهای بخش ادمین‌ها',
    'دستور به شکل پذیرفته‌شده نیست؛ شکل درست را تکرار می‌کند.',
  ],
  'bot.admin.refused': [
    'درخواست مدیریتی انجام نشد',
    'یک پیام برای همهٔ دلایل رد در این بخش، مانند نداشتن دسترسی یا اطلاعات نادرست.',
  ],

  // --- Telegram admin: refund requests ----------------------------------------------
  'bot.admin.refund_request_card': [
    'کارت بررسی درخواست بازگشت وجه',
    'کارتی که مدیر برای هر درخواست بازگشت وجه مشتری دریافت می‌کند؛ دلیل مشتری عیناً نقل می‌شود.',
  ],
  'bot.admin.refund_request_approve_button': [
    'دکمهٔ تأیید درخواست بازگشت وجه (مدیر)',
    'پرسش مبلغ را باز می‌کند؛ خودش چیزی را تصمیم نمی‌گیرد.',
  ],
  'bot.admin.refund_request_reject_button': [
    'دکمهٔ رد درخواست بازگشت وجه',
    'پرسش دلیل رد را باز می‌کند؛ خودش چیزی را تصمیم نمی‌گیرد.',
  ],
  'bot.admin.refund_request_user_button': [
    'دکمهٔ مشاهدهٔ کاربر (درخواست بازگشت وجه)',
    'مشتری صاحب درخواست را فقط برای مشاهده باز می‌کند.',
  ],
  'bot.admin.refund_request_service_button': [
    'دکمهٔ مشاهدهٔ سرویس (درخواست بازگشت وجه)',
    'سرویس مربوط به درخواست را فقط برای مشاهده باز می‌کند.',
  ],
  'bot.admin.refund_request_amount_prompt': [
    'درخواست مبلغ بازگشت وجه',
    'مبلغ بازگشتی را از مدیر می‌پرسد و حداکثر قابل بازگشت را می‌گوید.',
  ],
  'bot.admin.refund_request_amount_invalid': [
    'مبلغ بازگشت وجه نامعتبر',
    'مبلغ عدد صحیح مثبت نیست یا از حداکثر قابل بازگشت بیشتر است.',
  ],
  'bot.admin.refund_request_confirm': [
    'تأیید نهایی بازگشت وجه',
    'پیش از اجرا، مبلغ، مشتری و سرویس را نام می‌برد و می‌گوید سرویس حذف و مبلغ به کیف پول واریز می‌شود.',
  ],
  'bot.admin.refund_request_confirm_button': [
    'دکمهٔ تأیید نهایی و حذف سرویس',
    'درخواست بازگشت وجه تأییدشده را اجرا می‌کند.',
  ],
  'bot.admin.refund_request_cancel_button': [
    'دکمهٔ انصراف از تصمیم بازگشت وجه',
    'تأیید یا رد در جریان را رها می‌کند؛ چیزی تصمیم گرفته نمی‌شود.',
  ],
  'bot.admin.refund_request_cancelled': [
    'تصمیم بازگشت وجه لغو شد',
    'مدیر تصمیم را رها کرد؛ درخواست همچنان باز است.',
  ],
  'bot.admin.refund_request_executing': [
    'بازگشت وجه در حال اجرا',
    'تأیید ثبت شد و حذف سرویس آغاز شد؛ واریز پس از حذف موفق انجام می‌شود.',
  ],
  'bot.admin.refund_request_reject_prompt': [
    'درخواست دلیل رد بازگشت وجه',
    'دلیل اجباری رد را می‌خواهد؛ این دلیل برای مشتری فرستاده می‌شود.',
  ],
  'bot.admin.refund_request_reject_invalid': [
    'دلیل رد بازگشت وجه نامعتبر',
    'دلیل خالی یا بیش از حد طولانی است.',
  ],
  'bot.admin.refund_request_rejected': [
    'درخواست بازگشت وجه رد شد (پیام به مدیر)',
    'رد ثبت شد و دلیل آن برای مشتری فرستاده می‌شود.',
  ],
  'bot.admin.refund_request_closed': [
    'درخواست بازگشت وجه بسته شده',
    'درخواست دیگر باز نیست؛ مدیر دیگری تصمیم گرفته یا قبلاً تمام شده است.',
  ],
  'bot.admin.refund_request_not_executable': [
    'درخواست بازگشت وجه قابل اجرا نیست',
    'سرویس دیگر قابل حذف نیست یا پرداخت مبدأ قابل بازگشت نیست؛ چیزی جابه‌جا نشد.',
  ],
  'bot.admin.refund_request_expired': [
    'مهلت پاسخ به درخواست بازگشت وجه تمام شد',
    'مهلت پاسخ مدیر گذشت و چیزی تصمیم گرفته نشد.',
  ],

  // --- Operations group -------------------------------------------------------------
  'ops.notification.operational_event': [
    'گزارش رخداد عملیاتی',
    'برای هر رخداد عملیاتی (مثل خطای پنل) به تاپیک مربوط فرستاده می‌شود؛ عنوان فارسی از روی کد رخداد، یک خط فنی کوتاه و تعداد تکرار. رخداد تکراری یک بار می‌آید.',
  ],
  'ops.notification.test': [
    'پیام آزمایشی گروه عملیات',
    'هنگام آزمایش مقصد اعلان‌های عملیاتی فرستاده می‌شود تا درستی تنظیمات مشخص شود.',
  ],

  // --- The operations log group Nexa manages (WP-A4) ---------------------------------
  'ops.group.topic_name.system': [
    'نام تاپیک سیستم',
    'نامی که Nexa هنگام ساختن (یا ساختن دوبارهٔ) تاپیک گزارش‌های سیستم در گروه به آن می‌دهد؛ رخدادی که تاپیک دیگری ندارد هم به همین‌جا می‌رود.',
  ],
  'ops.group.topic_name.errors': [
    'نام تاپیک خطاها',
    'نامی که Nexa به تاپیک خطاهای پیش‌بینی‌نشده (خطای داخلی و خطاهای پاسخ API) می‌دهد.',
  ],
  'ops.group.topic_name.services': [
    'نام تاپیک سفارش‌ها و سرویس‌ها',
    'نامی که Nexa به تاپیک سفارش‌ها و ساخت سرویس روی پنل می‌دهد.',
  ],
  'ops.group.topic_name.panels': [
    'نام تاپیک پنل‌ها',
    'نامی که Nexa به تاپیک سلامت، بررسی و ظرفیت پنل‌ها می‌دهد.',
  ],
  'ops.group.topic_name.bot': [
    'نام تاپیک ربات و پیام‌رسانی',
    'نامی که Nexa به تاپیک ارسال پیام به مشتری، منو و دستورهای ربات، بررسی کانال‌ها و تعویض توکن می‌دهد.',
  ],
  'ops.group.topic_name.security': [
    'نام تاپیک امنیت و دسترسی',
    'نامی که Nexa به تاپیک دسترسی‌های ردشده، قفل ورود، تغییر مدیران و ضداسپم می‌دهد.',
  ],
  'ops.group.topic_name.backups': [
    'نام تاپیک بکاپ‌ها',
    'نامی که Nexa به تاپیکی می‌دهد که فایل‌های رمزنگاری‌شدهٔ بکاپ، اعلان بکاپِ بزرگ‌تر از سقف تلگرام و رخدادهای بکاپ و بازیابی به آن فرستاده می‌شود.',
  ],
  'ops.group.topic_name.payments': [
    'نام تاپیک پرداخت‌ها',
    'نامی که Nexa هنگام ساختن (یا ساختن دوبارهٔ) تاپیک گزارش‌های پرداخت در گروه به آن می‌دهد.',
  ],
  'ops.group.connected': [
    'پیام اتصال موفق گروه',
    'پس از پذیرفته شدن کد اتصال، در همان گروه فرستاده می‌شود.',
  ],
  'ops.group.connect_refused': [
    'پیام رد کد اتصال',
    'وقتی کد اتصالِ فرستاده‌شده در گروه پذیرفته نشود؛ برای هر علتی یک متن.',
  ],
  'ops.group.connect_not_forum': [
    'پیام گروه بدون تاپیک',
    'وقتی کد اتصال در گروهی فرستاده شود که تاپیک‌های آن روشن نیست؛ کد مصرف نمی‌شود.',
  ],
  'ops.group.test': [
    'پیام آزمایشی گروه گزارش‌ها',
    'با «ارسال پیام آزمایشی» در پنل، در هر تاپیک گروه فرستاده می‌شود.',
  ],

  // --- Financial log group ----------------------------------------------------------
  'ops.financial.order_paid': [
    'گزارش مالی: تأیید پرداخت سفارش',
    'در تاپیک پرداخت‌های گروه لاگ، پس از تأیید پرداخت یک سفارش با هر روشی فرستاده می‌شود.',
  ],
  'ops.financial.topup_credited': [
    'گزارش مالی: شارژ کیف پول',
    'پس از تأیید و واریز شارژ کیف پول؛ مبلغ اصلی، کارمزد، مبلغ پرداخت‌شده و هدیه جداگانه می‌آیند.',
  ],
  'ops.financial.payment_failed': [
    'گزارش مالی: پرداخت ناموفق',
    'وقتی درگاه پرداختی را بدون دریافت پول ناموفق می‌بندد؛ با علت واقعی به فارسی.',
  ],
  'ops.financial.invoice_cancelled': [
    'گزارش مالی: فاکتور لغو شد',
    'وقتی فاکتوری پیش از پرداخت لغو می‌شود؛ با اینکه چه کسی آن را لغو کرد (مشتری، Nexa یا خود درگاه).',
  ],
  'ops.financial.receipt_rejected': [
    'گزارش مالی: رسید رد شد',
    'وقتی رسید پرداختی را اپراتور یا درگاه رد می‌کند؛ با دلیل‌های رد.',
  ],
  'ops.financial.payment_expired': [
    'گزارش مالی: پرداخت منقضی شد',
    'وقتی درگاه مهلت پرداخت را تمام‌شده اعلام می‌کند و پولی دریافت نشده است.',
  ],
  'ops.financial.payment_underpaid': [
    'گزارش مالی: پرداخت ناقص — منتظر مابقی',
    'وقتی درگاه اعلام می‌کند مشتری کمتر از مبلغ فاکتور واریز کرده است؛ چیزی تسویه یا واریز نمی‌شود تا درگاه پس از مابقی تأیید کند.',
  ],
  'ops.financial.payment_overpaid': [
    'گزارش مالی: پرداخت بیش از مبلغ — منتظر کارت بازگشت',
    'وقتی درگاه اعلام می‌کند مشتری بیشتر از مبلغ فاکتور واریز کرده است؛ مازاد هرگز به کیف پول واریز نمی‌شود.',
  ],
  'ops.financial.late_completion': [
    'گزارش مالی: تأیید دیرهنگام درگاه',
    'درگاه پرداختی را پس از بسته شدن آن تأیید کرده است؛ چیزی تسویه نشده و مدیر باید آن را بررسی کند.',
  ],
  'ops.financial.late_credit': [
    'گزارش مالی: تأیید دیرهنگام و واریز به کیف پول',
    'درگاه پرداختی را پس از بسته شدن آن تأیید کرده، استعلام درگاه آن را دوباره تأیید کرده و مبلغ خودکار به کیف پول مشتری واریز شده است.',
  ],
  'ops.financial.late_credit_returned': [
    'گزارش مالی: پرداخت دیرهنگام به کیف پول برگشت',
    'درگاه پولی را برای پرداختی تأیید کرده که دیگر نمی‌توانست سفارش را پرداخت کند (پرداخت لغو شده بود یا سفارش از راه دیگری پرداخت شده بود)؛ اصل مبلغ، مستقل از کلید واریز دیرهنگام، خودکار به کیف پول مشتری برگشته است.',
  ],
  'ops.financial.late_delivered': [
    'گزارش مالی: تأیید دیرهنگام و تحویل سرویس',
    'درگاه پرداختی را پس از بسته شدن آن تأیید کرده، استعلام درگاه آن را دوباره تأیید کرده و سرویس سفارش با همان مبلغ ثبت‌شده، مانند پرداخت به‌موقع، تحویل شده است (سیاست «تحویل سرویس» درگاه یا تصمیم مدیر).',
  ],
  'ops.financial.late_delivery_fallback': [
    'گزارش مالی: تحویل دیرهنگام ممکن نبود — واریز به کیف پول',
    'قرار بود سرویس یک پرداخت دیرهنگام تحویل شود، اما شرطی برقرار نبود (محصول قابل فروش نیست، مبلغ کافی نیست، ظرفیت پنل پر است، کاربر مسدود است و …)؛ اصل مبلغ یک بار به کیف پول مشتری واریز شده است.',
  ],
  'ops.financial.outcome_unknown': [
    'گزارش مالی: نتیجهٔ پرداخت درگاه نامعلوم',
    'مهلت بررسی درگاه بدون پاسخ قطعی تمام شده و پرداخت در وضعیت نامعلوم است؛ چیزی تسویه یا رد نشده و مدیر باید آن را تطبیق دهد.',
  ],
  'ops.financial.credit_amount_mismatch': [
    'گزارش مالی: مبلغ اعلام‌شدهٔ درگاه با فاکتور نمی‌خواند',
    'وقتی وب‌هوک درگاه credit_amount متفاوت با مبلغ اصل و مبلغ درخواستی گزارش می‌کند؛ هیچ مبلغی بر اساس آن واریز نمی‌شود.',
  ],
  'ops.financial.refund_completed': [
    'گزارش مالی: بازگشت وجه انجام‌شده',
    'وقتی بازگشت وجهی کامل می‌شود؛ چه توسط مدیر و چه بازپرداخت خودکار سفارشی که تحویل نشد.',
  ],
  'ops.financial.refund_failed': [
    'گزارش مالی: بازگشت وجه ناموفق',
    'وقتی بازگشت وجهی ناموفق اعلام یا با بازپرداخت خودکار همان پرداخت جایگزین می‌شود.',
  ],
  'ops.financial.service_refund_request': [
    'گزارش مالی: نتیجهٔ درخواست بازگشت وجه سرویس',
    'وقتی درخواست بازگشت وجه یک سرویس به نتیجهٔ نهایی می‌رسد: انجام‌شده، ردشده یا ناموفق.',
  ],

  // --- Round 4 PR-D: the operations log group's log types ------------------------------
  'ops.group.topic_name.users': [
    'نام تاپیک کاربران',
    'نامی که Nexa به تاپیک کاربران (کاربر جدید، مسدودی، تغییر سطح نماینده) می‌دهد.',
  ],
  'ops.group.topic_name.digital_orders': [
    'نام تاپیک سفارش‌های خدمات مجازی',
    'نامی که Nexa به تاپیک سفارش‌های خدمات مجازی (سفارش تازه، لغو و پایان مهلت پرداخت) می‌دهد.',
  ],
  'ops.group.topic_name.digital_payments': [
    'نام تاپیک پرداخت خدمات مجازی',
    'نامی که Nexa به تاپیک پرداخت خدمات مجازی (پرداخت موفق، رسید در انتظار بررسی و مشکل پرداخت) می‌دهد.',
  ],
  'ops.group.topic_name.digital_delivery': [
    'نام تاپیک تحویل خدمات مجازی',
    'نامی که Nexa به تاپیک تحویل خدمات مجازی (تحویل خودکار، تحویل دستی و خطای تحویل) می‌دهد.',
  ],
  'ops.group.topic_name.digital_refunds': [
    'نام تاپیک بازگشت وجه و ضمانت',
    'نامی که Nexa به تاپیک بازگشت وجه و ضمانت (درخواست و انجام بازگشت وجه و تیکت ضمانت) می‌دهد.',
  ],
  'ops.group.topic_name.digital_supply': [
    'نام تاپیک تأمین‌کننده‌ها',
    'نامی که Nexa به تاپیک تأمین‌کننده‌ها (خرید از تأمین‌کننده) می‌دهد.',
  ],
  'ops.digital.order_new': [
    'گزارش خدمات مجازی: سفارش تازه',
    'پیامی که در گروه لاگ برای «سفارش تازه» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.order_closed': [
    'گزارش خدمات مجازی: سفارش لغوشده یا منقضی',
    'پیامی که در گروه لاگ برای «سفارش لغوشده یا منقضی» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.payment_confirmed': [
    'گزارش خدمات مجازی: پرداخت موفق',
    'پیامی که در گروه لاگ برای «پرداخت موفق» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.receipt_waiting': [
    'گزارش خدمات مجازی: رسید در انتظار بررسی',
    'پیامی که در گروه لاگ برای «رسید در انتظار بررسی» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.payment_problem': [
    'گزارش خدمات مجازی: مشکل پرداخت',
    'پیامی که در گروه لاگ برای «مشکل پرداخت» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.delivered_auto': [
    'گزارش خدمات مجازی: تحویل خودکار',
    'پیامی که در گروه لاگ برای «تحویل خودکار» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.delivery_needed': [
    'گزارش خدمات مجازی: نیاز به تحویل دستی',
    'پیامی که در گروه لاگ برای «نیاز به تحویل دستی» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.delivery_done': [
    'گزارش خدمات مجازی: پایان تحویل دستی',
    'پیامی که در گروه لاگ برای «پایان تحویل دستی» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.delivery_failed': [
    'گزارش خدمات مجازی: خطای تحویل',
    'پیامی که در گروه لاگ برای «خطای تحویل» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.refund_requested': [
    'گزارش خدمات مجازی: درخواست بازگشت وجه',
    'پیامی که در گروه لاگ برای «درخواست بازگشت وجه» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.refund_done': [
    'گزارش خدمات مجازی: بازگشت وجه انجام‌شده',
    'پیامی که در گروه لاگ برای «بازگشت وجه انجام‌شده» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.warranty_claim': [
    'گزارش خدمات مجازی: درخواست ضمانت',
    'پیامی که در گروه لاگ برای «درخواست ضمانت» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.supply_event': [
    'گزارش خدمات مجازی: خرید از تأمین‌کننده',
    'پیامی که در گروه لاگ برای «خرید از تأمین‌کننده» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.digital.alert': [
    'گزارش خدمات مجازی: هشدار',
    'پیامی که در گروه لاگ برای «هشدار» فرستاده می‌شود. کد، حساب یا اطلاعات تحویل در آن نمی‌آید.',
  ],
  'ops.group.topic_name.reports': [
    'نام تاپیک گزارش‌ها',
    'نامی که Nexa به تاپیک گزارش‌های شبانه می‌دهد.',
  ],
  'ops.log.payment_crypto': [
    'گزارش مالی: پرداخت ارز دیجیتال',
    'پس از تأیید پرداخت ارزی (NowPayments)؛ مبلغ سفارش، معادل دلاری، وضعیت درگاه، موجودی قبل و بعد و دکمه‌های کاربر و پرداخت.',
  ],
  'ops.log.wallet_adjusted': [
    'گزارش مالی: افزایش یا کاهش دستی موجودی',
    'وقتی ادمینی موجودی کاربری را کم یا زیاد می‌کند؛ ادمین، کاربر، مبلغ، موجودی قبل و بعد، دلیل و اینکه به کاربر پیام داده می‌شود یا نه.',
  ],
  'ops.log.wallet_mass_credited': [
    'گزارش مالی: شارژ گروهی کیف پول',
    'وقتی یک شارژ گروهی کیف پول تمام می‌شود؛ یک پیام برای کل عملیات: ادمین، مبلغ هر کاربر، تعداد شارژشده و ردشده، جمع واریز و دلیل.',
  ],
  'ops.log.referral_commission': [
    'گزارش مالی: پورسانت معرف',
    'وقتی پورسانت خرید یک زیرمجموعه به کیف پول معرف واریز می‌شود؛ هر دو طرف، سرویس خریداری‌شده و موجودی معرف قبل و بعد.',
  ],
  'ops.log.gift_card_redeemed': [
    'گزارش مالی: استفاده از کارت هدیه',
    'وقتی مشتری کد کارت هدیه‌ای را وارد می‌کند و مبلغ آن به کیف پولش اضافه می‌شود؛ کاربر، دسته، چهار حرف آخر کد، موجودی قبل و بعد و منبع (ربات یا مینی‌اپ).',
  ],
  'ops.log.gift_card_batch_created': [
    'گزارش مالی: ساخت دستهٔ کارت هدیه',
    'وقتی ادمینی دسته‌ای از کارت‌های هدیه می‌سازد؛ تعداد کدها، مبلغ هر کد و جمع ارزش اسمی، تاریخ انقضا، ادمین و دلیل.',
  ],
  'ops.log.signup_gift': [
    'گزارش مالی: هدیهٔ عضویت',
    'وقتی هدیهٔ عضویت یک زیرمجموعه به کیف پول یکی از دو طرف واریز می‌شود؛ موجودی واقعی قبل و بعد برای هر طرف.',
  ],
  'ops.log.service_created': [
    'گزارش سرویس: خرید جدید',
    'پس از ساخته شدن سرویس روی پنل برای خریدی که با کارت، درگاه، استارز یا ارز پرداخت شده؛ برچسب اولین خرید و نماینده در عنوان. اگر نخستین خرید پرداخت‌شدهٔ مشتری باشد (سرویس کاتالوگ یا سفارشی؛ نه تست، تمدید، حجم یا زمان اضافه و نه سرویس واردشده از ربات قبلی) خط «خرید اول کاربر» هم می‌آید. خط «منبع» نشان می‌دهد درخواست از ربات بوده یا از مینی‌اپ.',
  ],
  'ops.log.service_created_wallet': [
    'گزارش سرویس: خرید با موجودی کیف پول',
    'مثل خرید جدید، اما پرداخت از کیف پول بوده و موجودی قبل و بعد نشان داده می‌شود؛ خط «خرید اول کاربر» و خط «منبع» (ربات یا مینی‌اپ) هم مثل خرید جدید.',
  ],
  'ops.log.service_renewed': [
    'گزارش سرویس: تمدید',
    'پس از تمدید موفق؛ مصرف پیش از تمدید و تاریخ انقضای قبل و بعد (دو تاریخ هرگز یکی نیستند) و منبع درخواست (ربات یا مینی‌اپ).',
  ],
  'ops.log.traffic_added': [
    'گزارش سرویس: حجم اضافه',
    'پس از خرید موفق حجم اضافه؛ حجم اضافه‌شده و حجم کل قبل و بعد و منبع درخواست (ربات یا مینی‌اپ).',
  ],
  'ops.log.time_added': [
    'گزارش سرویس: زمان اضافه',
    'پس از خرید موفق زمان اضافه؛ روزهای اضافه‌شده و انقضای قبل و بعد و منبع درخواست (ربات یا مینی‌اپ).',
  ],
  'ops.log.link_changed': [
    'گزارش سرویس: تغییر لینک',
    'وقتی لینک اشتراک یک سرویس عوض می‌شود؛ چه کسی خواسته و چندمین بار در ۳۰ روز گذشته است.',
  ],
  'ops.log.service_auto_deleted': [
    'گزارش سرویس: حذف خودکار',
    'وقتی حذف خودکار، سرویس پایان‌یافته‌ای را از پنل حذف می‌کند؛ نام کاربری سرویس، علت و چند روز پس از آن.',
  ],
  'ops.log.trial_created': [
    'گزارش سرویس: اکانت تست',
    'وقتی اکانت تست روی پنل ساخته می‌شود؛ حجم، مدت و پنل.',
  ],
  'ops.log.user_new': [
    'گزارش کاربران: کاربر جدید',
    'وقتی کاربر تازه‌ای ربات را استارت می‌کند؛ با معرف، اگر با لینک دعوت آمده باشد.',
  ],
  'ops.log.user_blocked': [
    'گزارش کاربران: مسدود یا رفع مسدودی',
    'وقتی کاربری مسدود یا آزاد می‌شود؛ ادمین (یا خودکار)، دلیل، نوع و مدت مسدودی.',
  ],
  'ops.log.admin_changed': [
    'گزارش امنیتی: تغییر ادمین',
    'وقتی ادمینی اضافه، غیرفعال یا فعال می‌شود یا نقشش عوض می‌شود؛ نقش قبل و بعد و تعداد مجوزها.',
  ],
  'ops.log.reseller_changed': [
    'گزارش کاربران: تغییر سطح نماینده',
    'وقتی کاربری نماینده می‌شود، سطحش عوض می‌شود یا از نمایندگی خارج می‌شود.',
  ],
  'ops.log.service_alert': [
    'گزارش سرویس: هشدار حجم یا زمان',
    'برای هر سرویسی که مشتری دربارهٔ کم شدن حجم یا نزدیکی انقضایش پیام گرفته، یک پیام جدا؛ حجم باقی‌مانده «۰ بایت» نشان داده می‌شود، هرگز نامعتبر.',
  ],
  'ops.log.error_provision': [
    'گزارش خطا: ساخت سرویس انجام نشد',
    'وقتی سرویسِ خریداری‌شده روی پنل ساخته نمی‌شود؛ مشتری، علت فارسی، یک خط فنی کوتاه و اینکه برای مشتری چه شد.',
  ],
  'ops.log.error_provision_admin': [
    'گزارش خطا: سرویسِ ساخته‌شده توسط ادمین ساخته نشد',
    'وقتی سرویسی که یک ادمین از پنل وب برای مشتری می‌سازد روی پنل ساخته نمی‌شود؛ نام، یوزرنیم و شناسهٔ تلگرام ادمین، مشتری، پنل، علت فارسی، یک خط فنی کوتاه و اینکه برای مشتری چه شد. با همان کلید «خطای ساخت سرویس روی پنل» در گروه گزارش‌های مدیریتی روشن یا خاموش می‌شود.',
  ],
  'ops.log.error_operation': [
    'گزارش خطا: تمدید، حجم، زمان، تست یا هدیهٔ حجم انجام نشد',
    'وقتی تمدید، خرید حجم یا زمان اضافه، ساخت اکانت تست یا افزودن حجم هدیه (رایگان، از پنل وب یا کمپین) به یک سرویس کامل نمی‌شود؛ نام سرویس و پنل و علت نشان داده می‌شود. نتیجهٔ نامشخص با ناموفق فرق دارد و پولی که برنگشته برگشت‌خورده معرفی نمی‌شود.',
  ],
  'ops.log.storm_rollup': [
    'گزارش خطا: ادغام خطاهای تکراری',
    'فقط وقتی «ادغام خطاهای تکراری» روشن باشد: خطاهای یکسانِ بیش از حد مجاز در یک بازه، یک‌جا.',
  ],
  'ops.log.panel_down': [
    'گزارش پنل: قطع شدن پنل',
    'وقتی پنلی از دسترس خارج می‌شود؛ علت، وضعیت فروش و زمان شروع.',
  ],
  'ops.log.panel_up': ['گزارش پنل: برگشت پنل', 'وقتی پنل برمی‌گردد؛ با مدت قطعی.'],
  'ops.log.report_summary': [
    'گزارش شبانه: خلاصه',
    'هر شب در تاپیک گزارش‌ها؛ فروش، خرید و تمدید، کاربران، تست‌ها، تغییر نسبت به دیروز، بهترین ساعت و خط پاکسازی خودکار. «مشتری دارای سرویس فعال» یعنی مشتری‌ای که همین حالا (هنگام ساخت گزارش) دست‌کم یک سرویس در وضعیت فعال دارد (سرویس تست هم حساب می‌شود؛ معلق، منقضی یا حذف‌شده نه)؛ «مشتری بدون سرویس فعال» بقیهٔ مشتریان است و مجموع این دو برابر همهٔ مشتریان است (سابقهٔ واردشده از ربات قبلی شمرده نمی‌شود).',
  ],
  'ops.log.report_financial': [
    'گزارش شبانه: مالی',
    'هر شب؛ همهٔ ارقام از دفتر کیف پول و سفارش‌ها محاسبه می‌شود: ناخالص، بازگشت وجه، پورسانت، هدیهٔ شارژ و خالص.',
  ],
  'ops.log.report_panels': [
    'گزارش شبانه: پنل‌ها و نماینده‌ها',
    'هر شب؛ سفارش، فروش و گیگ فروخته‌شده به تفکیک پنل، وضعیت و ظرفیت پنل و خلاصهٔ نماینده‌ها. تا پنج نمایندهٔ برتر همان روز (شناسه، یوزرنیم، جمع فروش، تعداد سفارش) هم می‌آید؛ اگر آن روز هیچ نماینده‌ای نفروخته باشد این بخش حذف می‌شود.',
  ],
  'ops.log.backup_caption': [
    'کپشن فایل بکاپ',
    'زیر فایل رمزشدهٔ بکاپ در تاپیک بکاپ‌ها: زمان، نام و اندازهٔ فایل، نتیجهٔ بازیابی آزمایشی و زمان بکاپ بعدی.',
  ],
  'ops.log.hosted_backup_caption': [
    'کپشن فایل بکاپ ربات میزبانی‌شده',
    'زیر فایل رمزشدهٔ بکاپ این ربات در تاپیک بکاپ‌های گروه خود ربات: زمان، نام و اندازهٔ فایل و نتیجهٔ بازیابی آزمایشی. رمز فایل نزد میزبان است.',
  ],

  // --- Support tickets, to support ---------------------------------------------------
  'ops.support.ticket_opened': [
    'اعلان تیکت تازه به پشتیبانی',
    'وقتی مشتری تیکت تازه ثبت می‌کند در گروه و به مدیران پشتیبانی فرستاده می‌شود؛ شماره، موضوع، مشتری، دو خط اول پیام او و منبع (ربات یا مینی‌اپ).',
  ],
  'ops.support.customer_replied': [
    'اعلان پیام تازهٔ مشتری در تیکت',
    'وقتی مشتری در تیکتی موجود می‌نویسد در گروه و به مدیران پشتیبانی فرستاده می‌شود؛ با دو خط اول پیام او و منبع (ربات یا مینی‌اپ).',
  ],

  // --- Round N: broadcast and mass actions ------------------------------------------
  'bot.broadcast.message': [
    'قالب پیام همگانی',
    'هر پیام همگانی درون این قالب فرستاده می‌شود؛ می‌توانید سرتیتر یا پانویس ثابتی به همهٔ پیام‌های همگانی اضافه کنید.',
  ],
  // --- R4 PR-A ---
  'bot.wallet.referral_commission_credited': [
    'اطلاع واریز پورسانت معرفی',
    'پس از واریز پورسانت یک خرید جدید به کیف پول معرف فرستاده می‌شود.',
  ],
  'bot.wallet.admin_credited': [
    'اطلاع افزایش دستی موجودی',
    'وقتی ادمین کیف پول مشتری را دستی شارژ می‌کند فرستاده می‌شود؛ هرگز برای موجودی منتقل‌شده از ربات قبلی.',
  ],
  'bot.wallet.admin_debited': [
    'اطلاع کسر دستی موجودی',
    'وقتی ادمین از کیف پول مشتری دستی کسر می‌کند فرستاده می‌شود.',
  ],
  'bot.account.unblocked': [
    'اطلاع رفع مسدودی',
    'وقتی مسدودی حساب مشتری (دستی یا اسپم) برداشته می‌شود فرستاده می‌شود.',
  ],
  'bot.blocked.support_button': [
    'دکمهٔ ارتباط با پشتیبانی در پیام مسدودی',
    'دکمهٔ لینک زیر پیام مسدودی که به حساب یا لینک پشتیبانی از تنظیمات باز می‌شود.',
  ],
  'bot.payment.switch_card_button': [
    'دکمهٔ تغییر شماره کارت',
    'روی فاکتور کارت‌به‌کارت، وقتی بیش از یک کارت فعال است؛ همان فاکتور را با کارت فعال بعدی نشان می‌دهد.',
  ],
  'bot.payment.switch_card_cooldown': [
    'تغییر کارت زودتر از حد مجاز',
    'وقتی مشتری پیش از پایان فاصلهٔ مجاز بین دو تغییر کارت دوباره دکمه را می‌زند، با شمارش ثانیه‌های باقی‌مانده.',
  ],
  'bot.payment.switch_card_refused': [
    'سقف تغییر کارت پر شده است',
    'وقتی سقف تعداد تغییر یا تعداد کارت‌های متفاوت پر شده است؛ فاکتور بدون دکمه دوباره کشیده می‌شود.',
  ],
  'bot.wallet.copy_id_button': [
    'دکمهٔ کپی شناسه',
    'زیر اطلاعات حساب کاربری؛ شناسهٔ عددی تلگرام مشتری را کپی می‌کند.',
  ],
  'bot.wallet.mass_credited': [
    'اطلاع شارژ همگانی کیف پول',
    'وقتی شارژ همگانی به کیف پول مشتری رسید و مدیر اطلاع‌رسانی را انتخاب کرده بود فرستاده می‌شود.',
  ],
  'bot.service.gift_applied': [
    'اطلاع هدیهٔ حجم یا زمان',
    'فقط پس از اعمال قطعی هدیهٔ گروهی حجم یا زمان روی پنل، و اگر مدیر اطلاع‌رسانی را انتخاب کرده بود، فرستاده می‌شود.',
  ],
  // --- FIX-04 opsevents ---
  'ops.notification.payment_link_failed': [
    'گزارش خطای ساخت لینک پرداخت',
    'هر بار که درخواست ساخت پیش‌فاکتور یا لینک پرداخت از درگاه بی‌نتیجه بماند، یک پیام جدا در تاپیک خطاها: مشتری، علت فارسی، یک خط فنی کوتاه، آیا تلاش دوباره کمک می‌کند و برای مشتری چه شد.',
  ],
  // --- end FIX-04 opsevents ---
};
