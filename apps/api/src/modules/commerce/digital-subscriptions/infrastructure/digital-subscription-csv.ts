import type { DigitalSubscription, DigitalSubscriptionState } from '@nexa/contracts';
import { csvCell, csvLine, UTF8_BOM } from '../../../platform/data-export/infrastructure/csv.js';

const HEADERS = [
  'سفارش',
  'مشتری',
  'محصول',
  'نوع',
  'تعداد',
  'مدت (روز)',
  'تحویل',
  'شروع',
  'پایان',
  'وضعیت',
  'یادآوری',
];

const STATE_LABELS: Record<DigitalSubscriptionState, string> = {
  PENDING: 'منتظر فعال‌سازی',
  ACTIVE: 'فعال',
  ENDING: 'رو به پایان',
  ENDED: 'تمام‌شده',
  CANCELLED: 'پس‌گرفته‌شده',
};

export function formatDigitalSubscriptionCsv(items: readonly DigitalSubscription[]): string {
  const rows = items.map((item) => [
    item.orderCode ?? '',
    item.customer?.name ?? '',
    item.productTitle,
    item.variantTitle,
    String(item.quantity),
    String(item.durationDays),
    item.deliveredAt,
    item.startsAt ?? '',
    item.endsAt ?? '',
    STATE_LABELS[item.state],
    item.reminders ? 'فعال' : 'غیرفعال',
  ]);
  return (
    UTF8_BOM +
    [HEADERS, ...rows].map((row) => csvLine(row.map((cell) => csvCell('text', cell)))).join('')
  );
}
