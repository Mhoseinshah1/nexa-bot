import { z } from 'zod';
import { ACTOR_TYPES, SOURCE_SURFACES } from './actor.js';
import {
  commercialOrderDomainMatchesPurpose,
  commercialOrderPurposeSchema,
  ORDER_STATES,
} from './commerce.js';
import { businessDomainSchema } from './business-domain.js';
import { COUNTER_CAP } from './dashboard.js';
import { CUSTOMER_STATUSES, telegramUserIdSchema } from './customer.js';
import { uuidV7Schema } from './ids.js';
import { LEDGER_DIRECTIONS, LEDGER_REASONS } from './ledger.js';
import { CURRENCY_CODES } from './money.js';
import { PAYMENT_METHODS, PAYMENT_STATES } from './payment.js';
import { RECEIPT_DISPOSITIONS } from './payment-receipts.js';
import type { PermissionKey } from './permissions.js';
import { AUDIT_RESULTS } from './ports.js';
import {
  SERVICE_LOCATION_COOLDOWN_HOURS_MAX,
  SERVICE_LOCATION_MAX_CHANGES_MAX,
  SERVICE_LOCATION_PERIOD_DAYS_MAX,
} from './service-location.js';
import { PERSONAL_DISCOUNT_PERCENT_MAX, PERSONAL_DISCOUNT_PERCENT_MIN } from './pricing.js';
import { customerTermsStandingSchema } from './terms.js';
import { PROVIDER_ACCOUNT_STATUSES } from './provider.js';
import {
  STORED_PROVIDER_USERNAME_MAX_LENGTH,
  providerUsernameLookupSchema,
} from './service-username.js';

/**
 * Customer 360 — the operator's controls on one customer, and the reads the redesigned
 * customer page is built from (spec §11, `docs/customer-account-transfer-audit.md`).
 *
 * Kept OUT of `customerSummarySchema`, deliberately: that shape is the row every customer
 * LIST returns, and a list that carried a phone number, an exemption and an override per
 * row would hand them to a reader who only asked for a page of names. These are read from
 * ONE customer's page, through `/users/:id/overview`.
 */

/** A reason an operator gives for a control. Optional where the action is reversible. */
export const CUSTOMER_CONTROL_REASON_MAX_LENGTH = 500;

const idempotencyKeySchema = z.string().min(8).max(255);
const reasonSchema = z.string().trim().max(CUSTOMER_CONTROL_REASON_MAX_LENGTH);

/**
 * A phone number as this installation stores one: `+` and 8 to 15 digits (E.164's bound).
 *
 * Persian `۰-۹` and Arabic-Indic `٠-٩` digits are read as ASCII, spaces, dashes and
 * parentheses are dropped, and a leading `00` is read as `+`. A number with no country
 * code is refused rather than guessed: `0912…` is Iranian to an Iranian operator and
 * ambiguous to the database, and a verification records a fact, not a guess.
 */
export function normalisePhoneNumber(raw: string): string | null {
  const ascii = raw
    .trim()
    .replace(/[۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\s\-().]/gu, '');
  const plus = ascii.startsWith('00') ? `+${ascii.slice(2)}` : ascii;
  return /^\+[1-9][0-9]{7,14}$/u.test(plus) ? plus : null;
}

/**
 * R11 B7: a stored phone number as a log, a timeline or a screen that is not the number's
 * own editor may show it — the last four digits behind an ellipsis, never the number. The
 * audit log is append-only and the operations group is a chat other people read, so the
 * full number is never written to either.
 */
export function maskPhoneNumber(phone: string): string {
  return `\u2026${phone.slice(-4)}`;
}

/**
 * A Telegram numeric id as an operator TYPES it: Persian `۰-۹` and Arabic-Indic `٠-٩` digits
 * read as ASCII and surrounding space dropped, THEN held to `telegramUserIdSchema`. At the
 * boundary, so an id copied onto a Persian keyboard is not refused before any code that
 * would have normalised it runs (Codex review of #146).
 */
export function typedDigitsAsAscii(text: string): string {
  return text
    .trim()
    .replace(/[۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660));
}

export const typedTelegramUserIdSchema = z
  .string()
  .max(40)
  .transform(typedDigitsAsAscii)
  .pipe(telegramUserIdSchema);

// --- The overview -------------------------------------------------------------------

export const customerLocationOverrideSchema = z.object({
  /** Null: no cooldown for this customer's services. */
  cooldownHours: z.number().int().nullable(),
  /** Null with `periodDays`: no rolling limit. They come as a pair or not at all. */
  maxChanges: z.number().int().nullable(),
  periodDays: z.number().int().nullable(),
  setAt: z.iso.datetime(),
});
export type CustomerLocationOverrideResponse = z.infer<typeof customerLocationOverrideSchema>;

/**
 * The per-customer controls, as stored. Every field is a stored fact or null; nothing here
 * is derived, so the page cannot disagree with the gate that reads the same column.
 */
export const customerOverviewSchema = z.object({
  customerId: z.string(),
  /** When an operator exempted this customer from mandatory channel membership; null: not exempt. */
  channelMembershipExemptAt: z.iso.datetime().nullable(),
  /**
   * NEXA v095 PR-4 D: when an operator exempted this customer from phone verification — the
   * bot-wide phone_verification gate and every payment route's verified-phone rule; null: not
   * exempt.
   */
  phoneVerificationExemptAt: z.iso.datetime().nullable(),
  /**
   * The verified number, or null when none is: one an operator verified out of band, or
   * (R11 B7) one the customer verified by sharing their own Telegram contact.
   *
   * `masked` (`maskPhoneNumber`) is what the page shows. `number` is the full number, and
   * only to an administrator holding `users.phone.verify` — the permission that may set or
   * revoke it; null to everybody else, who sees the masked form only.
   */
  phone: z
    .object({
      number: z.string().nullable(),
      masked: z.string(),
      verifiedAt: z.iso.datetime(),
    })
    .nullable(),
  /**
   * NEXA v099 (owner): a number the customer shared as their OWN while
   * `phone_verification.allowed_numbers` was IRAN_ONLY and that is not a +98 one — stored, NOT
   * verified, read-only here. Null when the customer has none (`phone` above is the verified
   * number; a customer has one or the other, never both). It satisfies no gate while IRAN_ONLY
   * is on and counts as verified once the setting is ALL (decided when a gate reads it, so
   * this stored fact does not change); `countsAsVerified` is that reading, NOW. An operator's
   * verification of a number, or the exemption, applies as for any customer.
   *
   * `number` follows `phone.number`'s rule: in full only to a holder of `users.phone.verify`.
   * Defaulted so a client built before it still parses an older answer.
   */
  phoneNotAccepted: z
    .object({
      number: z.string().nullable(),
      masked: z.string(),
      sharedAt: z.iso.datetime(),
      countsAsVerified: z.boolean(),
    })
    .nullable()
    .default(null),
  locationOverride: customerLocationOverrideSchema.nullable(),
  marketingOptOutAt: z.iso.datetime().nullable(),
  /**
   * Round 11, B6: the service expiry / volume reminders. `optOutAt` is when they were turned
   * off (null: the customer is reminded, the default). `enabled` is whether the tenant's
   * `customer_reminder_opt_out` flag is on NOW: a stored opt-out is honoured only while it is
   * on, and the page says so rather than letting the setting read as in force.
   */
  reminders: z.object({
    optOutAt: z.iso.datetime().nullable(),
    enabled: z.boolean(),
  }),
  /**
   * R10 D3: the customer's personal discount as stored — `percent` 0 means none — and when
   * an operator last changed it (null: never). `enabled` is whether the tenant's
   * `personal_discount` flag is on NOW: a stored percent applies to nothing while it is
   * off, and the page says so rather than letting the percent read as in force.
   */
  personalDiscount: z.object({
    percent: z.number().int().min(PERSONAL_DISCOUNT_PERCENT_MIN).max(PERSONAL_DISCOUNT_PERCENT_MAX),
    setAt: z.iso.datetime().nullable(),
    enabled: z.boolean(),
  }),
  /**
   * Terms and rules acceptance (§11.3, program §6). `available: false` remains for a server
   * built without the terms domain — said as "not available", never as "not accepted",
   * which would be a claim the data cannot support. Otherwise the customer's standing.
   */
  terms: z.discriminatedUnion('available', [
    z.object({ available: z.literal(false) }),
    customerTermsStandingSchema,
  ]),
});
export type CustomerOverviewResponse = z.infer<typeof customerOverviewSchema>;

export const customerOverviewResponseSchema = z.object({ overview: customerOverviewSchema });

/** What every control answers: the controls as they now are, and whether THIS call changed them. */
export const customerControlResponseSchema = z.object({
  overview: customerOverviewSchema,
  changed: z.boolean(),
});
export type CustomerControlResponse = z.infer<typeof customerControlResponseSchema>;

// --- The controls -------------------------------------------------------------------

export const customerChannelExemptionRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  exempt: z.boolean(),
  reason: reasonSchema.min(1),
});
export type CustomerChannelExemptionRequest = z.infer<typeof customerChannelExemptionRequestSchema>;

/** NEXA v095 PR-4 D: «معاف از تأیید شماره», on the channel exemption's terms (a reason is required). */
export const customerPhoneExemptionRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  exempt: z.boolean(),
  reason: reasonSchema.min(1),
});
export type CustomerPhoneExemptionRequest = z.infer<typeof customerPhoneExemptionRequestSchema>;

/**
 * NEXA v095 PR-4 D: the audit actions of the phone-verification exemption — granted or
 * revoked, each with the operator's reason and the before/after state, on the channel
 * exemption's model (`customer.channel_exemption.grant` / `.revoke`). The customer's history
 * (Customer 360 timeline) reads them.
 */
export const CUSTOMER_PHONE_EXEMPTION_AUDIT_ACTIONS = {
  grant: 'customer.phone_exemption.grant',
  revoke: 'customer.phone_exemption.revoke',
} as const;

/** `phoneNumber: null` revokes the verification and forgets the number. */
export const customerPhoneVerificationRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  phoneNumber: z.string().max(40).nullable(),
  reason: reasonSchema.min(1),
});
export type CustomerPhoneVerificationRequest = z.infer<
  typeof customerPhoneVerificationRequestSchema
>;

/** `limits: null` removes the override, and the configured location limits apply again. */
export const customerLocationOverrideRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  limits: z
    .object({
      cooldownHours: z.number().int().min(1).max(SERVICE_LOCATION_COOLDOWN_HOURS_MAX).nullable(),
      maxChanges: z.number().int().min(1).max(SERVICE_LOCATION_MAX_CHANGES_MAX).nullable(),
      periodDays: z.number().int().min(1).max(SERVICE_LOCATION_PERIOD_DAYS_MAX).nullable(),
    })
    .refine((limits) => (limits.maxChanges === null) === (limits.periodDays === null), {
      message: 'A rolling limit is a count and a period, or neither.',
      path: ['maxChanges'],
    })
    .nullable(),
  reason: reasonSchema.min(1),
});
export type CustomerLocationOverrideRequest = z.infer<typeof customerLocationOverrideRequestSchema>;

export const customerNotificationsRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  /** True: promotional broadcasts stop for this customer. Transactional messages never do. */
  marketingOptedOut: z.boolean(),
  reason: reasonSchema.min(1),
});
export type CustomerNotificationsRequest = z.infer<typeof customerNotificationsRequestSchema>;

/**
 * Round 11, B6: turn a customer's service expiry / volume reminders off (`remindersOptedOut:
 * true`) or back on. Same permission as the promotional preference (`users.notifications.edit`),
 * a reason, and an idempotency key. Settable while the feature flag is off: the choice is stored
 * and takes effect when it is on.
 */
export const customerRemindersRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  remindersOptedOut: z.boolean(),
  reason: reasonSchema.min(1),
});
export type CustomerRemindersRequest = z.infer<typeof customerRemindersRequestSchema>;

/**
 * R10 D3: set a customer's personal discount percent; `0` removes it. A whole percent from
 * `PERSONAL_DISCOUNT_PERCENT_MIN` to `PERSONAL_DISCOUNT_PERCENT_MAX`, with a reason — it
 * changes what the customer pays, so the reason is required like every control here.
 */
export const customerPersonalDiscountRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  percent: z.number().int().min(PERSONAL_DISCOUNT_PERCENT_MIN).max(PERSONAL_DISCOUNT_PERCENT_MAX),
  reason: reasonSchema.min(1),
});
export type CustomerPersonalDiscountRequest = z.infer<typeof customerPersonalDiscountRequestSchema>;

export const CUSTOMER_SERVICES_TOGGLE_ACTIONS = ['SUSPEND', 'RESUME'] as const;
export type CustomerServicesToggleAction = (typeof CUSTOMER_SERVICES_TOGGLE_ACTIONS)[number];

export const customerServicesToggleRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  action: z.enum(CUSTOMER_SERVICES_TOGGLE_ACTIONS),
});
export type CustomerServicesToggleRequest = z.infer<typeof customerServicesToggleRequestSchema>;

/**
 * What one service's request came to. `PLANNED` is an operation written for the
 * provisioner — not yet a fact on the panel; `REFUSED` names the existing error code.
 */
export const customerServicesToggleResponseSchema = z.object({
  action: z.enum(CUSTOMER_SERVICES_TOGGLE_ACTIONS),
  results: z.array(
    z.object({
      serviceId: z.string(),
      providerUsername: z.string(),
      outcome: z.enum(['PLANNED', 'REFUSED']),
      code: z.string().nullable(),
    }),
  ),
});
export type CustomerServicesToggleResponse = z.infer<typeof customerServicesToggleResponseSchema>;

// --- Account transfer ---------------------------------------------------------------

/**
 * Why an account transfer cannot run now. Each is a state of the SOURCE (or the pair) that
 * an automatic move would get wrong; `docs/customer-account-transfer-audit.md` §3 gives the
 * reason for every one.
 */
export const CUSTOMER_TRANSFER_BLOCKERS = [
  'SAME_CUSTOMER',
  'DESTINATION_UNKNOWN',
  'DESTINATION_BLOCKED',
  'SOURCE_IS_RESELLER',
  'SOURCE_BALANCE_NEGATIVE',
  'ORDER_IN_PROGRESS',
  'PAYMENT_PENDING',
  'SERVICE_UNSETTLED',
  'REWARD_PENDING',
  'BULK_OPERATION_PENDING',
  'NOTHING_TO_MOVE',
] as const;
export type CustomerTransferBlocker = (typeof CUSTOMER_TRANSFER_BLOCKERS)[number];

/** Facts the operator is shown and that do not stop the transfer. */
export const CUSTOMER_TRANSFER_WARNINGS = [
  'DESTINATION_IS_RESELLER',
  'TRIAL_SERVICES_STAY',
  'SOURCE_OVERRIDES_STAY',
  'OPEN_TICKETS_STAY',
  /** Commissions earned from customers the source referred keep landing on the source. */
  'REFERRAL_CREDITS_STAY',
  /** A later refund of one of the source's payments credits the SOURCE's wallet. */
  'REFUNDS_CREDIT_SOURCE',
] as const;
export type CustomerTransferWarning = (typeof CUSTOMER_TRANSFER_WARNINGS)[number];

export const customerTransferPreviewRequestSchema = z.object({
  destinationTelegramUserId: typedTelegramUserIdSchema,
});
export type CustomerTransferPreviewRequest = z.infer<typeof customerTransferPreviewRequestSchema>;

const transferPartySchema = z.object({
  id: z.string(),
  telegramUserId: z.string(),
  username: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  status: z.enum(CUSTOMER_STATUSES),
});

export const customerTransferPreviewSchema = z.object({
  source: transferPartySchema,
  destination: transferPartySchema.nullable(),
  moves: z.object({
    services: z.array(
      z.object({
        id: z.string(),
        providerUsername: z.string(),
        state: z.string(),
        expiresAt: z.iso.datetime().nullable(),
      }),
    ),
    /** The source's whole derived balance, in minor units as text. "0" moves nothing. */
    walletAmount: z.string(),
    currency: z.enum(CURRENCY_CODES),
  }),
  /** What stays with the source — history and the source's own settings. Counts only. */
  stays: z.object({
    closedServices: z.number().int(),
    trialServices: z.number().int(),
    orders: z.number().int(),
    payments: z.number().int(),
    referredCustomers: z.number().int(),
    referredBy: z.boolean(),
    openTickets: z.number().int(),
    trialOverride: z.boolean(),
    locationOverride: z.boolean(),
    channelExemption: z.boolean(),
    /**
     * NEXA v096 (owner, closes OQ-V095-P4-03): the phone-verification exemption stays with the
     * source exactly as the channel exemption does — shown here and in the transfer's audit.
     */
    phoneExemption: z.boolean(),
    verifiedPhone: z.boolean(),
  }),
  blockers: z.array(z.enum(CUSTOMER_TRANSFER_BLOCKERS)),
  warnings: z.array(z.enum(CUSTOMER_TRANSFER_WARNINGS)),
  /**
   * What the confirmation binds to: the destination, the services that would move and the
   * amount. The transfer recomputes it under its locks and refuses a mismatch
   * (`CUSTOMER_TRANSFER_PREVIEW_STALE`), so it moves exactly what the operator was shown.
   */
  fingerprint: z.string(),
});
export type CustomerTransferPreviewResponse = z.infer<typeof customerTransferPreviewSchema>;

export const customerTransferPreviewResponseSchema = z.object({
  preview: customerTransferPreviewSchema,
});

export const customerTransferRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  destinationTelegramUserId: typedTelegramUserIdSchema,
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
  /** The destination's numeric id, typed again by the operator: the explicit confirmation. */
  confirmTelegramUserId: z.string().max(40),
  reason: reasonSchema.min(1),
});
export type CustomerTransferRequest = z.infer<typeof customerTransferRequestSchema>;

export const customerTransferResultSchema = z.object({
  transferId: z.string(),
  fromCustomerId: z.string(),
  toCustomerId: z.string(),
  servicesMoved: z.number().int(),
  walletMovedAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
  createdAt: z.iso.datetime(),
  /** True when this key had already transferred and nothing was written now. */
  replayed: z.boolean(),
});
export type CustomerTransferResultResponse = z.infer<typeof customerTransferResultSchema>;

export const customerTransferResponseSchema = z.object({
  transfer: customerTransferResultSchema,
});

// --- Manual order -------------------------------------------------------------------

/**
 * An operator placing an order for a customer (§11.6), through the SAME draft, pricing,
 * confirmation and wallet settlement a customer's own purchase uses. Paid from the
 * customer's wallet, never on credit nobody granted: an operator who means it as a gift
 * credits the wallet first, which is its own audited ledger entry.
 */
export const customerManualOrderRequestSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  productId: uuidV7Schema,
  /**
   * A username for the service, for a panel that offers a typed one. Null lets the panel's
   * automatic naming decide — refused (`SERVICE_USERNAME_REQUIRED`) on a panel that only
   * accepts a typed name.
   */
  username: z.string().trim().max(64).nullable(),
  reason: reasonSchema.min(1),
});
export type CustomerManualOrderRequest = z.infer<typeof customerManualOrderRequestSchema>;

/**
 * The order an operator placed, settled from the customer's wallet. Settlement is all or
 * nothing: when the wallet cannot fund it, the order is cancelled in the same command (its
 * capacity slot and username released) and the settlement's own refusal is answered —
 * nothing is left awaiting a payment the customer never chose to make.
 */
export const customerManualOrderResponseSchema = z.object({
  orderId: z.string(),
  paymentId: z.string(),
  totalAmount: z.string(),
  currency: z.enum(CURRENCY_CODES),
});
export type CustomerManualOrderResponse = z.infer<typeof customerManualOrderResponseSchema>;

// --- Financial summary --------------------------------------------------------------

const perCurrencySchema = z.object({
  currency: z.enum(CURRENCY_CODES),
  count: z.number().int(),
  amount: z.string(),
});

/**
 * Only figures the stored rows sum to exactly (§11.7). Each section is null when the reader
 * may not see it, and the permission it needs is named in `denied`. No profit, no estimate.
 */
export const customerFinancialSummarySchema = z.object({
  orders: z
    .object({
      /** Orders that reached PAID and were not given back. Trials excluded (free by rule). */
      purchases: z.array(perCurrencySchema),
      /** The discount on those purchases, from each order's frozen snapshot. */
      discounts: z.array(perCurrencySchema),
      refunded: z.array(perCurrencySchema),
      awaitingPayment: z.number().int(),
      orderCount: z.number().int(),
    })
    .nullable(),
  payments: z
    .object({
      confirmed: z.array(perCurrencySchema),
      pending: z.number().int(),
      paymentCount: z.number().int(),
    })
    .nullable(),
  /** Ledger sums per reason and direction — cashback, gifts and commissions among them. */
  ledger: z
    .array(
      z.object({
        reason: z.enum(LEDGER_REASONS),
        direction: z.enum(LEDGER_DIRECTIONS),
        currency: z.enum(CURRENCY_CODES),
        count: z.number().int(),
        amount: z.string(),
      }),
    )
    .nullable(),
  services: z
    .object({
      byState: z.array(z.object({ state: z.string(), count: z.number().int() })),
      serviceCount: z.number().int(),
    })
    .nullable(),
  denied: z.array(z.string()),
});
export type CustomerFinancialSummaryResponse = z.infer<typeof customerFinancialSummarySchema>;

export const customerFinancialSummaryResponseSchema = z.object({
  summary: customerFinancialSummarySchema,
});

// --- Timeline -----------------------------------------------------------------------

export const CUSTOMER_TIMELINE_LIMIT = 50;

export const customerTimelineEntrySchema = z.object({
  id: z.string(),
  action: z.string(),
  actorType: z.enum(ACTOR_TYPES),
  actorLabel: z.string().nullable(),
  surface: z.enum(SOURCE_SURFACES),
  result: z.enum(AUDIT_RESULTS),
  occurredAt: z.iso.datetime(),
  reason: z.string().nullable(),
  /** As stored — redacted when it was written. */
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
});
export type CustomerTimelineEntryResponse = z.infer<typeof customerTimelineEntrySchema>;

export const customerTimelineResponseSchema = z.object({
  entries: z.array(customerTimelineEntrySchema),
});
export type CustomerTimelineResponse = z.infer<typeof customerTimelineResponseSchema>;

// --- Workspace (roadmap B5) ---------------------------------------------------------

/**
 * Customer 360's workspace summary: what about THIS customer is waiting for a person, and
 * their newest orders and payments — `GET /users/:id/workspace`.
 *
 * Read-only and tenant-scoped. The route is charged `users.view` through the guard (a
 * refusal is the guard's recorded 403, like every other per-customer read); each section is
 * then computed ONLY when the viewer holds the permission of the page it deep-links to, and
 * is otherwise `null` — the financial summary's rule, and the dashboard's: a withheld
 * section's query never runs and records no denial.
 *
 * Every count is one indexed predicate over persisted rows, and the SAME predicate the page
 * it links to filters by (the sidebar's, narrowed to the customer), bounded by
 * `CUSTOMER_WORKSPACE_COUNT_CAP` rows: the value at the cap means "this many or more". The
 * two lists are the customer's newest rows, newest first, at most
 * `CUSTOMER_WORKSPACE_LATEST_LIMIT` — a glance, not a history; the full, keyset-paged lists
 * stay on `/orders` and `/payments`, which the page links to.
 */
export const CUSTOMER_WORKSPACE_LATEST_LIMIT = 5;

/**
 * The most any one workspace count reads: the sidebar's `COUNTER_CAP`, the same bound with the
 * same meaning. One customer rarely nears it; a bound is a bound.
 */
export const CUSTOMER_WORKSPACE_COUNT_CAP = COUNTER_CAP;

export const CUSTOMER_WORKSPACE_SECTIONS = [
  'tickets',
  'businessHandoffs',
  'payments',
  'services',
  'orders',
] as const;
export type CustomerWorkspaceSection = (typeof CUSTOMER_WORKSPACE_SECTIONS)[number];

/** The permission each section is computed under: the page its deep link opens. */
export const CUSTOMER_WORKSPACE_PERMISSIONS: Readonly<
  Record<CustomerWorkspaceSection, PermissionKey>
> = {
  /** `/tickets?customer=…` */
  tickets: 'tickets.view',
  /** `/business-chats?state=HANDOFF_REQUIRED` */
  businessHandoffs: 'business_chats.view',
  /** `/payments?q=…` and `/payments/:id` */
  payments: 'payments.view',
  /** `/services?q=…&state=UNRECONCILED` */
  services: 'services.view',
  /** `/orders/:id` and `/orders?q=…` */
  orders: 'orders.view',
};

const workspaceCount = z.number().int().min(0).max(CUSTOMER_WORKSPACE_COUNT_CAP);

const customerWorkspaceOrderFields = z.object({
  id: z.string(),
  /** The order's short public code (PR-C), printed instead of the uuid. */
  code: z.string().nullable().default(null),
  /** The snapshot title: what the customer bought, never a lookup of today's product. */
  lineTitle: z.string(),
  purpose: commercialOrderPurposeSchema,
  businessDomain: businessDomainSchema.optional(),
  state: z.enum(ORDER_STATES),
  totalAmount: z.string().regex(/^\d+$/),
  currency: z.enum(CURRENCY_CODES),
  createdAt: z.iso.datetime(),
});
export const customerWorkspaceOrderSchema = customerWorkspaceOrderFields.refine(
  commercialOrderDomainMatchesPurpose,
  {
    message: 'Order purpose and business domain must agree',
    path: ['businessDomain'],
  },
);
export type CustomerWorkspaceOrder = z.infer<typeof customerWorkspaceOrderSchema>;

export const customerWorkspacePaymentSchema = z.object({
  id: z.string(),
  businessDomain: businessDomainSchema.optional(),
  /** The payment's short public code — its tracking code since PR-C (`paymentTrackingCode`). */
  code: z.string().nullable().default(null),
  /** The code the customer quotes. */
  reference: z.string(),
  method: z.enum(PAYMENT_METHODS),
  state: z.enum(PAYMENT_STATES),
  /** How the receipt left review: a credited or rejected receipt leaves the payment FAILED. */
  receiptDisposition: z.enum(RECEIPT_DISPOSITIONS).nullable().optional(),
  amount: z.string().regex(/^\d+$/),
  currency: z.enum(CURRENCY_CODES),
  createdAt: z.iso.datetime(),
});
export type CustomerWorkspacePayment = z.infer<typeof customerWorkspacePaymentSchema>;

export const customerWorkspaceSchema = z.object({
  generatedAt: z.iso.datetime(),
  /**
   * `awaitingSupport`: OPEN or WAITING_FOR_SUPPORT (`TICKET_AWAITING_SUPPORT_STATUSES`, the
   * sidebar's rule); `open`: every status but CLOSED.
   */
  tickets: z.object({ awaitingSupport: workspaceCount, open: workspaceCount }).nullable(),
  /** Business conversations with this customer in `HANDOFF_REQUIRED`. */
  businessHandoffs: workspaceCount.nullable(),
  /**
   * The newest of those conversations' id, so a single handoff links to the conversation
   * itself rather than to the tenant's inbox (review N2). Null when there is none, or when
   * the section is withheld (`businessHandoffs` is then null too).
   */
  businessHandoffConversationId: z.string().nullable(),
  payments: z
    .object({
      /** `state = 'UNKNOWN'`: no outcome; only a reconciliation decides. */
      unknown: workspaceCount,
      latest: z.array(customerWorkspacePaymentSchema).max(CUSTOMER_WORKSPACE_LATEST_LIMIT),
    })
    .nullable(),
  /** `state = 'UNRECONCILED'`: a create whose answer was lost; a READ decides. */
  services: z.object({ unreconciled: workspaceCount }).nullable(),
  orders: z
    .object({
      latest: z.array(customerWorkspaceOrderSchema).max(CUSTOMER_WORKSPACE_LATEST_LIMIT),
    })
    .nullable(),
});
export type CustomerWorkspaceResponse = z.infer<typeof customerWorkspaceSchema>;

export const customerWorkspaceResponseSchema = z.object({ workspace: customerWorkspaceSchema });

export const customerVpnAttachmentPreviewRequestSchema = z.strictObject({
  productId: uuidV7Schema,
  panelId: z.uuid(),
  username: z
    .string()
    .trim()
    .max(STORED_PROVIDER_USERNAME_MAX_LENGTH)
    .refine((value) => providerUsernameLookupSchema.safeParse(value).success),
});
export type CustomerVpnAttachmentPreviewRequest = z.infer<
  typeof customerVpnAttachmentPreviewRequestSchema
>;

const vpnByteCount = z.string().regex(/^\d+$/u);
const vpnPanelRevision = z.string().regex(/^[0-9a-f]{64}$/u);
export const customerVpnAttachmentPreviewResponseSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('FOUND'),
    /** Opaque configuration revision for the panel that answered the preview. */
    panelRevision: vpnPanelRevision,
    observedAt: z.iso.datetime(),
    status: z.enum(PROVIDER_ACCOUNT_STATUSES).nullable(),
    usedBytes: vpnByteCount,
    totalBytes: vpnByteCount.nullable(),
    remainingBytes: vpnByteCount.nullable(),
    trafficKnown: z.boolean(),
    expiresAt: z.iso.datetime().nullable(),
    expiryKnown: z.boolean(),
    planTrafficBytes: vpnByteCount,
    planDurationDays: z.number().int().nonnegative(),
    differences: z.array(z.enum(['PANEL', 'TRAFFIC', 'EXPIRY', 'DEVICE_LIMIT_UNVERIFIED'])),
  }),
  z.strictObject({ outcome: z.literal('NOT_FOUND') }),
  z.strictObject({ outcome: z.literal('UNAVAILABLE') }),
  z.strictObject({ outcome: z.literal('UNSUPPORTED') }),
]);
export type CustomerVpnAttachmentPreviewResponse = z.infer<
  typeof customerVpnAttachmentPreviewResponseSchema
>;

/**
 * Attaching the account the preview found. `confirmed` is what the operator had on the screen
 * when they agreed: the server reads the panel again and writes nothing if its configuration,
 * the state, allowance or expiry has changed. Usage is not in it, because usage only grows.
 */
export const customerVpnAttachRequestSchema = customerVpnAttachmentPreviewRequestSchema.extend({
  idempotencyKey: idempotencyKeySchema,
  confirmed: z.strictObject({
    panelRevision: vpnPanelRevision,
    status: z.enum(PROVIDER_ACCOUNT_STATUSES),
    /** Null: the panel says unlimited. */
    totalBytes: vpnByteCount.nullable(),
    /** Null: the panel says it never expires. */
    expiresAt: z.iso.datetime().nullable(),
  }),
  reason: reasonSchema.min(1),
});
export type CustomerVpnAttachRequest = z.infer<typeof customerVpnAttachRequestSchema>;

/**
 * Why an account that the panel does have was not attached, in what an operator of THIS shop may
 * be told. `NAME_HELD` is every hold that is not this shop's own to describe: it says no more.
 */
export const VPN_ATTACH_REFUSALS = [
  'CUSTOMER_INACTIVE',
  'PRODUCT_INACTIVE',
  'PANEL_INACTIVE',
  /** A live service of this shop already is this account. */
  'ALREADY_ATTACHED',
  /** This shop has an ended service of that name on that panel. */
  'SERVICE_ENDED',
  'NAME_HELD',
  /** The imported archive says the account belongs to another customer of this shop. */
  'LEGACY_OTHER_OWNER',
  /** The archive has more than one invoice or owner for the name, and nobody has settled which. */
  'LEGACY_AMBIGUOUS',
  /** The archive puts the account on another panel than the one chosen. */
  'LEGACY_OTHER_PANEL',
  /** The invoice is being adopted now, or a person decided to keep it as history. */
  'LEGACY_REVIEW',
] as const;
export type VpnAttachRefusal = (typeof VPN_ATTACH_REFUSALS)[number];

export const customerVpnAttachResponseSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    outcome: z.literal('ATTACHED'),
    serviceId: z.string(),
    state: z.enum(['ACTIVE', 'SUSPENDED', 'EXPIRED']),
    /** Whether the panel gave its own subscription link, so the customer can open it. */
    hasLink: z.boolean(),
    /** The panel already carries the account; this only says its sales cap is now exceeded. */
    overCapacity: z.boolean(),
  }),
  z.strictObject({ outcome: z.literal('NOT_FOUND') }),
  z.strictObject({
    outcome: z.literal('UNAVAILABLE'),
    reason: z.enum(VPN_ATTACH_REFUSALS).optional(),
  }),
  z.strictObject({ outcome: z.literal('UNSUPPORTED') }),
  /** The panel's answer is no longer what the operator confirmed. */
  z.strictObject({ outcome: z.literal('CHANGED') }),
  /** The panel did not state the status, allowance or expiry, so none can be preserved. */
  z.strictObject({ outcome: z.literal('INCOMPLETE') }),
]);
export type CustomerVpnAttachResponse = z.infer<typeof customerVpnAttachResponseSchema>;

export const CUSTOMER_360_ROUTES = {
  overview: (id: string) => `/users/${encodeURIComponent(id)}/overview`,
  channelExemption: (id: string) => `/users/${encodeURIComponent(id)}/channel-exemption`,
  /** NEXA v095 PR-4 D: the phone-verification exemption (`users.phone_verification.exempt`). */
  phoneExemption: (id: string) => `/users/${encodeURIComponent(id)}/phone-exemption`,
  phone: (id: string) => `/users/${encodeURIComponent(id)}/phone`,
  locationOverride: (id: string) => `/users/${encodeURIComponent(id)}/location-override`,
  notifications: (id: string) => `/users/${encodeURIComponent(id)}/notifications`,
  /** Round 11 B6: the service expiry / volume reminder switch (`users.notifications.edit`). */
  reminders: (id: string) => `/users/${encodeURIComponent(id)}/reminders`,
  /** R10 D3: the personal discount percent (`users.discount.edit`). */
  personalDiscount: (id: string) => `/users/${encodeURIComponent(id)}/personal-discount`,
  servicesToggle: (id: string) => `/users/${encodeURIComponent(id)}/services/toggle`,
  transferPreview: (id: string) => `/users/${encodeURIComponent(id)}/transfer/preview`,
  transfer: (id: string) => `/users/${encodeURIComponent(id)}/transfer`,
  manualOrder: (id: string) => `/users/${encodeURIComponent(id)}/manual-order`,
  vpnAttachmentPreview: (id: string) => `/users/${encodeURIComponent(id)}/services/attach-preview`,
  vpnAttach: (id: string) => `/users/${encodeURIComponent(id)}/services/attach`,
  financialSummary: (id: string) => `/users/${encodeURIComponent(id)}/financial-summary`,
  timeline: (id: string) => `/users/${encodeURIComponent(id)}/timeline`,
  /** Roadmap B5: the workspace summary. */
  workspace: (id: string) => `/users/${encodeURIComponent(id)}/workspace`,
  /** Mirza `.nxpkg` importer: the archived Mirza history (`legacy.history.view`). */
  legacyHistory: (id: string) => `/users/${encodeURIComponent(id)}/legacy-history`,
  /** The customer's Mirza invoices beside the import's outcome (`legacy.invoices.view`). */
  legacyInvoices: (id: string) => `/users/${encodeURIComponent(id)}/legacy-invoices`,
  /** Which of the customer's services were adopted from Mirza (`legacy.services.view`). */
  legacyAdoptedServices: (id: string) => `/users/${encodeURIComponent(id)}/legacy-adopted-services`,
  /** The customer's Mirza money history beside the opening figure (`legacy.history.view`). */
  legacyMoneyHistory: (id: string) => `/users/${encodeURIComponent(id)}/legacy-money-history`,
} as const;
