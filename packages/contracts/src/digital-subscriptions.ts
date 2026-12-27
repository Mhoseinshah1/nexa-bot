import { z } from 'zod';

/**
 * A timed digital product's period for one order.
 *
 * It starts when the delivery is COMPLETED, or, for a product configured that way, when an
 * operator confirms the activation. Never when the order was paid. This is the shop's own record of
 * dates: changing it renews nothing at a supplier.
 */
export const DIGITAL_PERIOD_STARTS = ['DELIVERY', 'ACTIVATION'] as const;
export const digitalPeriodStartSchema = z.enum(DIGITAL_PERIOD_STARTS);
export type DigitalPeriodStart = z.infer<typeof digitalPeriodStartSchema>;

export const DIGITAL_REMINDER_DAY_MAX = 90;
export const DIGITAL_REMINDER_STEPS_MAX = 5;
/** Days before the end, each once and largest first. */
export const digitalReminderDaysSchema = z
  .array(z.number().int().min(1).max(DIGITAL_REMINDER_DAY_MAX))
  .max(DIGITAL_REMINDER_STEPS_MAX)
  .refine(
    (days) => days.every((day, index) => index === 0 || day < (days[index - 1] ?? 0)),
    'Reminder days must be distinct and in descending order.',
  );
export const DIGITAL_SUBSCRIPTION_DAYS_KEY = 'reminders.digital_subscription_days' as const;

/** How close to its end an active subscription is shown as ending soon. */
export const DIGITAL_SUBSCRIPTION_SOON_DAYS = 7;

/**
 * `PENDING`: delivered, waiting for an operator to confirm the activation. `ENDING`: active with
 * at most `DIGITAL_SUBSCRIPTION_SOON_DAYS` left. `CANCELLED`: its money was given back.
 */
export const DIGITAL_SUBSCRIPTION_STATES = [
  'PENDING',
  'ACTIVE',
  'ENDING',
  'ENDED',
  'CANCELLED',
] as const;
export const digitalSubscriptionStateSchema = z.enum(DIGITAL_SUBSCRIPTION_STATES);
export type DigitalSubscriptionState = z.infer<typeof digitalSubscriptionStateSchema>;

export const DIGITAL_SUBSCRIPTION_ROUTES = {
  list: '/virtual-services/subscriptions',
  export: '/virtual-services/subscriptions/export',
  detail: '/virtual-services/subscriptions/:orderId',
  activate: '/virtual-services/subscriptions/activate',
  correct: '/virtual-services/subscriptions/correct-end',
  reminders: '/virtual-services/subscriptions/reminders',
} as const;

export const digitalSubscriptionSchema = z.strictObject({
  orderId: z.uuid(),
  orderCode: z.string().nullable(),
  /** Null for a reader who may not see customers. */
  customer: z.strictObject({ id: z.uuid(), name: z.string() }).nullable(),
  variantId: z.uuid(),
  productTitle: z.string(),
  variantTitle: z.string(),
  quantity: z.number().int().positive(),
  durationDays: z.number().int().positive(),
  periodStart: digitalPeriodStartSchema,
  deliveredAt: z.iso.datetime(),
  startsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
  state: digitalSubscriptionStateSchema,
  reminders: z.boolean(),
});
export type DigitalSubscription = z.infer<typeof digitalSubscriptionSchema>;

export const digitalSubscriptionListQuerySchema = z.strictObject({
  state: digitalSubscriptionStateSchema.optional(),
  /** An order code or a customer's name or username. */
  search: z.string().trim().min(1).max(120).optional(),
  variantId: z.uuid().optional(),
  customerId: z.uuid().optional(),
  cursor: z.string().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type DigitalSubscriptionListQuery = z.infer<typeof digitalSubscriptionListQuerySchema>;
export const digitalSubscriptionListSchema = z.strictObject({
  items: z.array(digitalSubscriptionSchema),
  nextCursor: z.string().nullable(),
  /** What the other filters match, by state: never a count of the page. */
  totals: z.record(digitalSubscriptionStateSchema, z.number().int().nonnegative()),
});
export type DigitalSubscriptionList = z.infer<typeof digitalSubscriptionListSchema>;

export const digitalSubscriptionDetailSchema = z.strictObject({
  subscription: digitalSubscriptionSchema,
  /** The last time an operator corrected the end, and why. */
  correction: z
    .strictObject({ at: z.iso.datetime(), by: z.string().nullable(), reason: z.string() })
    .nullable(),
  activatedBy: z.string().nullable(),
  /** The reminders this period has had. `days` is 0 for «it ended». */
  sent: z.array(z.strictObject({ days: z.number().int(), at: z.iso.datetime() })),
});
export type DigitalSubscriptionDetail = z.infer<typeof digitalSubscriptionDetailSchema>;

const key = z.string().min(8).max(128);
export const digitalSubscriptionActivateSchema = z.strictObject({
  orderId: z.uuid(),
  /** Not before the delivery, and not in the future. */
  startsAt: z.iso.datetime(),
  idempotencyKey: key,
});
export const digitalSubscriptionCorrectSchema = z.strictObject({
  orderId: z.uuid(),
  /** The end the operator was looking at: a change made meanwhile is refused, never overwritten. */
  expectedEndsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  reason: z.string().trim().min(3).max(300),
  idempotencyKey: key,
});
export const digitalSubscriptionRemindersSchema = z.strictObject({
  orderId: z.uuid(),
  enabled: z.boolean(),
  idempotencyKey: key,
});

/** What a customer sees of their own subscription. */
export const digitalShopSubscriptionSchema = z.strictObject({
  state: digitalSubscriptionStateSchema,
  startsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
});
export type DigitalShopSubscription = z.infer<typeof digitalShopSubscriptionSchema>;
