import { z } from 'zod';
import { orderStateSchema } from './commerce.js';
import { CURRENCY_CODES } from './money.js';
import { publicCodeSchema } from './public-code.js';
import { telegramUserIdSchema } from './customer.js';
import { DIGITAL_FULFILLMENT_STATES, salesChannelSchema } from './virtual-services.js';

// A pre-R11 API ignores this header. With no opt-in a new API must return the old strict rows.
export const DIGITAL_ORDER_SUMMARY_HEADER = 'x-nexa-order-summary';

export const DIGITAL_ADMIN_ORDER_ROUTES = {
  list: '/virtual-services/orders',
  detail: '/virtual-services/orders/:id',
} as const;

export const digitalAdminOrderFulfillmentSchema = z.enum(DIGITAL_FULFILLMENT_STATES);
const utcDay = z.iso.date().refine((value) => !value.startsWith('0000-'));
const filters = z.strictObject({
  code: z.string().trim().toUpperCase().pipe(publicCodeSchema).optional(),
  state: orderStateSchema.optional(),
  fulfillment: z.enum([...DIGITAL_FULFILLMENT_STATES, 'UNRECORDED']).optional(),
  product: z.string().trim().min(1).max(120).optional(),
  pricing: z.enum(['RESELLER_TIER', 'RETAIL']).optional(),
  customerTelegramId: telegramUserIdSchema.optional(),
  from: utcDay.optional(),
  through: utcDay.optional(),
});
const validPeriod = ({
  from,
  through,
}: {
  from?: string | undefined;
  through?: string | undefined;
}) => from === undefined || through === undefined || from <= through;
export const digitalAdminOrderFiltersSchema = filters.refine(validPeriod, { path: ['through'] });
export type DigitalAdminOrderFilters = z.infer<typeof digitalAdminOrderFiltersSchema>;

export const digitalAdminOrderPageQuerySchema = filters
  .extend({
    cursor: z.string().min(1).max(160).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine(validPeriod, { path: ['through'] });

export const digitalAdminOrderIdSchema = z.uuid();
/**
 * What a LIST says about a digital order beside its state (the unified list and the digital
 * one), each part under the key that already
 * discloses it elsewhere:
 *
 *   - `lineTitle`: the ORDER-TIME name from `dp_order_lines`, which the digital order's own page
 *     shows under `digital.orders.view`. Null when the order has no recorded line.
 *   - `total`: `digital.payments.view`, the key the digital payment list charges for amounts.
 *   - `customer`: `users.view`, as the customer filter and search on both lists already require.
 *
 * `restricted` names what was withheld for want of a permission, so a page can say "restricted"
 * instead of "missing". Optional so a new console can still read an older API.
 */
export const DIGITAL_ORDER_RESTRICTED_FIELDS = ['TOTAL', 'CUSTOMER'] as const;
export const digitalOrderSummaryShape = {
  lineTitle: z.string().nullable().optional(),
  total: z.object({ amountMinor: z.string(), currency: z.enum(CURRENCY_CODES) }).optional(),
  customer: z
    .object({
      id: z.string(),
      telegramUserId: z.string().nullable(),
      username: z.string().nullable(),
    })
    .optional(),
  restricted: z.array(z.enum(DIGITAL_ORDER_RESTRICTED_FIELDS)).optional(),
};
const digitalAdminOrderRowSchema = z.strictObject({
  id: digitalAdminOrderIdSchema,
  code: z.string().nullable(),
  state: orderStateSchema,
  fulfillment: digitalAdminOrderFulfillmentSchema.nullable(),
  createdAt: z.iso.datetime(),
  settledAt: z.iso.datetime().nullable(),
});
export const digitalAdminOrderPageSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  items: z.array(digitalAdminOrderRowSchema.extend(digitalOrderSummaryShape)),
  nextCursor: z.string().nullable(),
  /** What the other filters match, by delivery state: never a count of the page. */
  totals: z.record(
    z.enum([...DIGITAL_FULFILLMENT_STATES, 'UNRECORDED']),
    z.number().int().nonnegative(),
  ),
});

export const digitalAdminOrderDetailSchema = z.strictObject({
  businessDomain: z.literal('DIGITAL'),
  order: digitalAdminOrderRowSchema,
  lines: z.array(
    z.strictObject({
      productTitle: z.string(),
      variantTitle: z.string(),
      quantity: z.number().int().positive(),
      channel: salesChannelSchema,
    }),
  ),
  /**
   * The order's Stars payment while it is `UNKNOWN`: approved, and no charge was ever reported.
   * Only for a reader who may also settle it (`digital.payments.view` and `payments.reconcile`).
   */
  uncertainPaymentId: z.uuid().nullable(),
});

export type DigitalAdminOrderRow = z.infer<typeof digitalAdminOrderRowSchema>;
export type DigitalAdminOrderListRow = z.infer<typeof digitalAdminOrderPageSchema>['items'][number];
export type DigitalAdminOrderPage = z.infer<typeof digitalAdminOrderPageSchema>;
export type DigitalAdminOrderDetail = z.infer<typeof digitalAdminOrderDetailSchema>;
