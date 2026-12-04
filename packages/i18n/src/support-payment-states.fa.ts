import type {
  OperationState,
  PaymentState,
  RefundState,
  ServiceDeliveryState,
} from '@nexa/contracts';

/**
 * Phase 4 PR-3 — a payment's state as the support AI tells the customer it (payment_status,
 * check-before-handoff) and as the handoff summary names it to the person. Facts only: no word
 * here promises an outcome. A payment NEXA marks «under review» is told as such whatever its
 * state (`SUPPORT_PAYMENT_UNDER_REVIEW_FA`).
 */
export const SUPPORT_PAYMENT_STATE_LABELS_FA: Readonly<Record<PaymentState, string>> = {
  PENDING: 'در انتظار پرداخت یا تأیید درگاه',
  CONFIRMED: 'تأیید شده',
  FAILED: 'ناموفق',
  CANCELLED: 'لغو شده',
  EXPIRED: 'منقضی شده',
  UNKNOWN: 'در حال بررسی',
};

export const SUPPORT_PAYMENT_UNDER_REVIEW_FA = 'در حال بررسی';

export const SUPPORT_ORDER_REFUNDED_FA = 'مبلغ سفارش بازپرداخت شده است';

export const SUPPORT_INVESTIGATION_FA = {
  order: 'سفارش',
  product: 'محصول',
  gateway: {
    creationUnknown: 'نتیجهٔ ایجاد درخواست درگاه هنوز مشخص نیست.',
    lateCompletion: 'پرداخت پس از بسته‌شدن درخواست درگاه گزارش شده و نیاز به بررسی دارد.',
  },
  provisioning: {
    PLANNED: 'عملیات سرویس در صف است.',
    IN_FLIGHT: 'عملیات سرویس در حال انجام است.',
    SUCCEEDED: 'عملیات سرویس انجام شده است.',
    FAILED: 'آخرین عملیات سرویس ناموفق بوده است.',
    UNKNOWN: 'نتیجهٔ عملیات سرویس هنوز مشخص نیست.',
    ABANDONED: 'پیگیری خودکارِ عملیات سرویس متوقف شده است.',
  } satisfies Record<OperationState, string>,
  delivery: {
    PENDING: 'ارسال اطلاعات اتصال در انتظار است.',
    DELIVERED: 'ارسال اطلاعات اتصال ثبت شده است.',
    UNCONFIRMED: 'ارسال اطلاعات اتصال هنوز تأیید نشده است.',
    FAILED: 'ارسال اطلاعات اتصال ناموفق بوده است.',
  } satisfies Record<ServiceDeliveryState, string>,
  refund: {
    REQUESTED: 'درخواست بازپرداخت ثبت شده',
    AWAITING_EXTERNAL: 'بازپرداخت در انتظار ثبت انتقال',
    COMPLETED: 'بازپرداخت انجام شده',
    FAILED: 'بازپرداخت ناموفق',
  } satisfies Record<RefundState, string>,
  walletCredit: 'واریز ثبت‌شده به کیف پول',
  walletDebit: 'برداشت ثبت‌شده از کیف پول',
  walletLateCredit: 'واریز پرداخت دیرهنگام به کیف پول',
} as const;
