import { z } from 'zod';
import { currencyCodeSchema, MAX_MONEY_AMOUNT_MINOR } from './money.js';
import type { PaymentMethod } from './payment.js';
import type { GatewayConversionSpec } from './fx.js';
import { NOWPAYMENTS_CENTS_PER_USDT } from './nowpayments.js';

/** A route billed in the sales currency: nothing is converted. */
const SAME_UNIT_CONVERSION: GatewayConversionSpec = {
  policies: ['SAME_UNIT'],
  fxBaseAsset: null,
  modeSetting: null,
  unitRatioSetting: null,
};

const routeAmountMinorText = z
  .string()
  .refine((value) => /^\d{1,19}$/u.test(value) && BigInt(value) <= MAX_MONEY_AMOUNT_MINOR);

/** Public details of an amount that was refused before issuing a payment. */
export const paymentRouteAmountLimitDetailsSchema = z.object({
  side: z.enum(['BELOW_MINIMUM', 'ABOVE_MAXIMUM']),
  amountMinor: routeAmountMinorText,
  boundMinor: routeAmountMinorText,
  currency: currencyCodeSchema,
});

/**
 * The payment ROUTES an operator offers, and the conditions under which a customer
 * sees each one.
 *
 * ## What a gateway is here, and what it is not
 *
 * A gateway is the route a customer chooses and the configuration around it: what it is
 * called, where it sits in the list, what it will accept, who may see it, and what the
 * customer is told about it. It is NOT how settlement happens — that is `PaymentMethod`,
 * and a gateway NAMES the method it settles through rather than becoming one.
 *
 * The two are separate because they answer different questions and change for different
 * reasons. `payment.ts` already records that `GATEWAY` as a method has no adapter in
 * this release and is REFUSED rather than simulated; that stays exactly as true. What
 * this file adds is the configuration layer above it, which the one route this
 * installation can actually perform needs today.
 *
 * ## The evidence, and the one thing it must not become
 *
 * The legacy system's `💎 مالی` is exclusively a gateway manager: eleven gateways, each
 * with the SAME base schema, differing only in per-gateway credential and endpoint
 * fields (`FBR-001`, `FBR-009`). The Web Admin's half configures enable, three
 * eligibility numbers, min/max amount and a cashback percent, and counts the roster at a
 * fixed eleven with no Add Gateway (`WEB-BR-012`). `کارت به کارت` — card-to-card, the
 * manual transfer this product already performs — is one of those eleven, carrying
 * exactly that schema. So modelling the manual route as a gateway ROW is what the
 * evidence shows rather than an extension of it.
 *
 * What the evidence must NOT become is a roster of eleven provider names. Nine of those
 * eleven are third parties with no adapter here, and `PAYMENT_METHODS` states the rule
 * that settles it: what a product publishes is how it tells an operator what it can do,
 * and a member with nothing behind it is that defect with money attached. The catalogue
 * below holds exactly the routes this codebase can operate, and grows in the commit that
 * brings an adapter — never before it.
 *
 * ## There is no gateway id
 *
 * A route is identified by `(tenant, provider)` and nothing else, which is the roster
 * being fixed by construction rather than by a unique index bolted onto a surrogate key.
 * Two consequences, both deliberate: a surface addresses a route by a value from a
 * CLOSED enum, so a crafted identifier fails at the schema instead of becoming a lookup
 * that has to remember to filter by tenant; and the audit row's `entityId` is the
 * provider name, so "who switched card-to-card off" reads as that rather than as a uuid.
 */

/**
 * The routes this installation can operate, as code rather than rows.
 *
 * The same rule `ADR-0023` states for panels: a provider TYPE is code, the adapter is
 * resolved before the row is written, and a route that cannot be operated must not
 * become a row. A `ZARINPAL` member here with no verification path behind it would be an
 * operator switching on a payment route that silently cannot take money.
 *
 * - `MANUAL_TRANSFER` — the customer transfers out of band and submits evidence; an
 *   operator with `receipts.review` confirms it. Fully operable today: 5A gives it a
 *   structured destination, 5R the receipt, 5T the review from Telegram.
 * - `TONPAYS` — an external gateway (WP11A, `docs/tonpays-gateway-audit.md`). The
 *   customer pays on TonPays' own invoice page; the provider's INQUIRY endpoint, asked
 *   server to server, is the only thing that can say the money was approved. It needs
 *   an API key, so a tenant's row starts DISABLED and cannot be enabled without one.
 * - `TELEGRAM_STARS` — Telegram Stars, `XTR` (post-WP20 brief, Package A,
 *   `docs/package-a-telegram-stars-audit.md`). The bot sends the invoice with its own
 *   token, and only Telegram's `successful_payment`, received on the bot's authenticated
 *   webhook and recorded, approves it. Priced by an operator-set rate; a row starts
 *   DISABLED and cannot be enabled without one.
 * - `TONPAYS_TELEGRAM` — TonPays' Custom Telegram gateway (`docs/tonpays-telegram-gateway-audit.md`).
 *   A card-to-card transfer to a payee card TonPays names, shown in the bot; the customer
 *   sends the receipt to TONPAYS (never to Nexa's manual review queue), and the provider's
 *   INQUIRY alone approves. Its own key, never the website route's; a row starts DISABLED
 *   and cannot be enabled without one. Not accepted against the real provider yet
 *   (`OQ-WP10-01`).
 * - `NOWPAYMENTS` — NOWPayments' hosted crypto invoice (`docs/nowpayments-gateway-audit.md`).
 *   The customer chooses the asset on NOWPayments' own page; Nexa never names one. Priced
 *   in US dollars from the CENTRAL USDT quote (package FX), never an operator's rate. A
 *   verified IPN is a hint; only the provider's own payment read, asked server to server,
 *   approves — `finished`, for exactly the invoice's price. Needs an API key AND an IPN
 *   secret; a row starts DISABLED and cannot be enabled without both. Not accepted
 *   against the real provider yet (`OQ-NP-01`).
 * - `CENTRALPAY` — CentralPay's redirect + verify deposit (`docs/centralpay-gateway-audit.md`).
 *   Nexa asks for a link (`getLink`) in TOMAN with integer `orderId`/`userId`, the customer
 *   pays on CentralPay's page and is sent back to a Nexa return URL — which is NOT proof of
 *   anything. Only `verify`, asked server to server with a SEPARATE verify key, can approve,
 *   and only for exactly the Toman asked, the customer's own `userId` and a `referenceId` no
 *   other payment has consumed. No webhook exists. Needs both keys; a row starts DISABLED
 *   and cannot be enabled without them. Not accepted against the real provider yet
 *   (`OQ-CP-01`).
 * - `TETRAPAY` — TetraPay (Tetra98) (`docs/tetrapay-gateway-audit.md`). Nexa creates a payment
 *   in RIAL (its Toman payable x10, one helper) and the customer pays on TetraPay's page, then
 *   returns to the bot through a `t.me` start link that is NOT proof of anything. Only
 *   `POST /payments/{token}/verify`, asked server to server, can approve: `paid` for this
 *   attempt's `order_id` and exactly the rial amount asked. An optional signed webhook only
 *   brings a verify forward. Needs an API key; a row starts DISABLED and cannot be enabled
 *   without it. Not accepted against the real provider yet (`OQ-TP-01`: no sandbox is documented).
 * - `RIALIT` — Rialit (`docs/rialit-gateway-audit.md`). Nexa creates a payment in TOMAN with
 *   the customer's Telegram user id as `payer_id`, and the customer pays on Rialit's page.
 *   Only `GET /status/{token}`, asked server to server, can approve: `paid` for this
 *   attempt's `order_id` and exactly the Toman asked, with no payer fee on top. Its webhooks
 *   are unsigned hints that only bring that read forward; `expired` and `cancelled` are not
 *   final (Rialit support can still mark them paid), so Nexa's own deadline closes the
 *   attempt. Needs an API key; a row starts DISABLED and cannot be enabled without it. Not
 *   accepted against the real provider yet (`OQ-RL-01`).
 * - `CUSTOM` — Nexa's OWN custom-gateway protocol (`docs/protocols/custom-gateway.md`, Round 10
 *   C1). ONE code-backed route type that speaks only that protocol; a third party writes a
 *   bridge between it and a payment service Nexa has no adapter for. The operator points the
 *   route at the bridge (an `https://` base URL, `operatorEndpoint`) — it never defines a
 *   provider. Billed in RIAL (the adapter owns the exact x10 from Toman). One per-route secret
 *   signs Nexa's requests and verifies the bridge's responses and callbacks, with a different
 *   signed-string prefix per direction. Only the bridge's signed INQUIRY answer can approve:
 *   `PAID` for this attempt's `invoice_id`, the bridge's own reference and exactly the amount
 *   asked; UNDERPAID, OVERPAID and every mismatch are held for an operator. A signed callback is
 *   a hint that brings that read forward. A row starts DISABLED and cannot be enabled without
 *   its secret and base URL. Not accepted against a real bridge yet (`OQ-CG-01`).
 */
export const PAYMENT_GATEWAY_PROVIDERS = [
  'MANUAL_TRANSFER',
  'TONPAYS',
  'TELEGRAM_STARS',
  'TONPAYS_TELEGRAM',
  'TONPAYS_V2',
  'NOWPAYMENTS',
  'CENTRALPAY',
  'TETRAPAY',
  'RIALIT',
  'CUSTOM',
] as const;
export type PaymentGatewayProvider = (typeof PAYMENT_GATEWAY_PROVIDERS)[number];
export const paymentGatewayProviderSchema = z.enum(PAYMENT_GATEWAY_PROVIDERS);

/**
 * The Web Admin path segment of each payment method (UX Batch 01, item 8): its own view is
 * `/payment-gateways/<slug>`. A slug rather than the enum value, because the path is what an
 * operator reads, pastes and bookmarks.
 *
 * In contracts (Round 4 PR-D, Codex review of #301) because two sides need the SAME answer:
 * the Web Admin routes by it, and an operations-log message's gateway button links to it. A
 * second table would be a second answer, and a button built from the enum opened a route the
 * admin does not have. TOTAL over `PaymentGatewayProvider`, so a provider added to the
 * contract does not compile until it has a view.
 */
export const PAYMENT_METHOD_SLUGS: Readonly<Record<PaymentGatewayProvider, string>> = {
  MANUAL_TRANSFER: 'card-to-card',
  TONPAYS: 'tonpays',
  TONPAYS_TELEGRAM: 'tonpays-telegram',
  TONPAYS_V2: 'tonpays-v2',
  TELEGRAM_STARS: 'telegram-stars',
  NOWPAYMENTS: 'nowpayments',
  CENTRALPAY: 'centralpay',
  TETRAPAY: 'tetrapay',
  RIALIT: 'rialit',
  CUSTOM: 'custom',
};

/** The slug of a provider key, or null for a string that names no provider this release has. */
export function paymentMethodSlugOf(provider: string): string | null {
  return Object.prototype.hasOwnProperty.call(PAYMENT_METHOD_SLUGS, provider)
    ? PAYMENT_METHOD_SLUGS[provider as PaymentGatewayProvider]
    : null;
}

/**
 * R5A item 4: the settings that govern crediting a gateway's LATE approval to the customer's
 * wallet. A route that supports it names its on/off setting in its descriptor
 * (`lateCreditSetting`); the window is one setting for every such route. Strings here, and
 * the registry (`settings.ts`) is what declares them — the registry test holds the two
 * together, because the contract files cannot import each other in a cycle.
 *
 * Gateway-agnostic on purpose: a future route that documents late approvals (Rialit) names its
 * own switch in its descriptor and gets the same decision, the same credit and the same polling.
 */
export const LATE_CREDIT_SETTING_KEYS = {
  TONPAYS: 'payments.late_credit.tonpays_enabled',
  TONPAYS_TELEGRAM: 'payments.late_credit.tonpays_telegram_enabled',
  TONPAYS_V2: 'payments.late_credit.tonpays_v2_enabled',
  TETRAPAY: 'payments.late_credit.tetrapay_enabled',
  RIALIT: 'payments.late_credit.rialit_enabled',
  CUSTOM: 'payments.late_credit.custom_enabled',
} as const;
/**
 * NEXA-OWNER-BATCH-1 PR-5: what a route does with a LATE approval its provider re-verified —
 * the value of each `LATE_CREDIT_SETTING_KEYS` setting. The keys are kept (each descriptor,
 * audit row and history entry still names the same setting); the value changed from a boolean
 * to one of three policies, and migration 0322 rewrote every stored value: `true` → `WALLET`,
 * `false` → `REVIEW`, so nothing changes for an installation until its owner picks `DELIVER`.
 *
 * - `WALLET` — the switch's old "on": the payment's own amount is credited to the wallet once
 *   (`GATEWAY_LATE_CREDIT`, `<paymentId>:late-credit`); the order is not reopened.
 * - `REVIEW` — the old "off": recorded as a late completion; an operator decides (deliver the
 *   service, or credit the wallet), each under `payments.reconcile`, each once.
 * - `DELIVER` — the paid order's service is delivered as if paid on time, when the product is
 *   still sellable, the payment covers the order's frozen total, the panel has room and the
 *   customer is not blocked; if any of those fails the money takes the `WALLET` path.
 *
 * One resolver reads it for every route (`latePaymentPolicyOf`); Stars and card-to-card name
 * no setting and keep their own rules.
 */
export const LATE_PAYMENT_POLICIES = ['WALLET', 'REVIEW', 'DELIVER'] as const;
export type LatePaymentPolicy = (typeof LATE_PAYMENT_POLICIES)[number];
export const latePaymentPolicySchema = z.enum(LATE_PAYMENT_POLICIES);

/**
 * The policy a stored value names. Anything that is not one of the three — a value a stale
 * binary wrote, a programming error — is `REVIEW`: the one policy that moves no money by
 * itself and leaves the decision to a person.
 */
export function latePaymentPolicyOf(value: unknown): LatePaymentPolicy {
  return value === 'WALLET' || value === 'DELIVER' ? value : 'REVIEW';
}

/**
 * Why a `DELIVER` (the route's policy, or an operator's «تحویل سرویس») went to the wallet
 * instead. Each is logged in the operations group; the customer is told the credit.
 */
export const LATE_DELIVERY_FALLBACK_REASONS = [
  'PRODUCT_NOT_SELLABLE',
  'AMOUNT_DOES_NOT_COVER',
  'PANEL_FULL',
  'CUSTOMER_BLOCKED',
  // The customer cancelled the order, or it was paid another way: there is nothing to deliver.
  'ORDER_CLOSED',
  // A renewal, an add-on or a custom service: only a new service of a catalogue product is delivered.
  'PURPOSE_NOT_DELIVERABLE',
  // An UNKNOWN payment is never settled into an order automatically (R5A item 4).
  'PAYMENT_UNKNOWN',
  // The wallet purchase refused for a reason of its own (a negative balance, a transfer in review).
  'PURCHASE_REFUSED',
] as const;
export type LateDeliveryFallbackReason = (typeof LATE_DELIVERY_FALLBACK_REASONS)[number];

export const LATE_CREDIT_WINDOW_SETTING_KEY = 'payments.late_credit.window_hours' as const;
export const LATE_CREDIT_WINDOW_HOURS_MIN = 1;
export const LATE_CREDIT_WINDOW_HOURS_MAX = 720;
export const LATE_CREDIT_WINDOW_HOURS_DEFAULT = 48;

/**
 * R5C-1 item 2: the three owner limits on «🔄 تغییر شماره کارت». Strings and bounds here; the
 * registry (`settings.ts`) declares the keys from them, so the server's decision, the registry
 * and the Web Admin's field can never carry three copies of a bound.
 */
export const CARD_SWITCH_SETTING_KEYS = {
  /** Most switches one payment may have. Zero: the button is never offered. */
  MAX_SWITCHES: 'payments.card_switch_limit',
  /** Seconds a customer must wait after a switch before the next one. Zero: none. */
  COOLDOWN_SECONDS: 'payments.card_switch_cooldown_seconds',
  /** Most DISTINCT receiving cards one payment may show, the first card included. */
  MAX_DISTINCT_CARDS: 'payments.card_switch_max_distinct_cards',
} as const;
export const CARD_SWITCH_MAX_SWITCHES_MAX = 20;
export const CARD_SWITCH_MAX_SWITCHES_DEFAULT = 2;
export const CARD_SWITCH_COOLDOWN_SECONDS_MAX = 3600;
export const CARD_SWITCH_COOLDOWN_SECONDS_DEFAULT = 60;
export const CARD_SWITCH_DISTINCT_CARDS_MIN = 1;
export const CARD_SWITCH_DISTINCT_CARDS_MAX = 20;
export const CARD_SWITCH_DISTINCT_CARDS_DEFAULT = 2;

/**
 * What each route needs and how it settles, so no caller infers either from the name.
 *
 * `settlesVia` is what makes this layer provider-neutral in the only way that matters: a
 * caller asks the descriptor which `PaymentMethod` the route produces rather than
 * branching on the provider. When an external route lands, its descriptor says `GATEWAY`
 * and the branch that would otherwise have to be written already exists.
 *
 * `requiresCredentials` is declared and is `false` for every member, which is WHY this
 * release stores no credential column at all. `FBR-009` establishes that the legacy
 * gateways differ from one another exactly in their credential and endpoint fields, so
 * the field belongs to the route rather than to the base schema — and an encrypted
 * column with no producer is the placeholder abstraction the conventions refuse. The
 * panels module already holds the pattern for storing one when a route needs it, down to
 * the rule that a credential travels one way and no projection can read it back.
 */
export interface PaymentGatewayDescriptor {
  readonly provider: PaymentGatewayProvider;
  readonly settlesVia: PaymentMethod;
  readonly requiresCredentials: boolean;
  /**
   * What an external route's invoice is sent with: the operator's stored gateway key, or
   * the token of the bot the customer is talking to. `NONE` for a route with no invoice.
   */
  readonly invoiceCredential: 'NONE' | 'GATEWAY_KEY' | 'BOT_TOKEN';
  /**
   * What approves an external payment. `INQUIRY`: only the provider's own check
   * endpoint, asked server to server. `RECORDED_PAYMENT`: a payment the provider pushed
   * to an authenticated channel and Nexa recorded before settling. `NONE` for a route
   * with no external approval.
   */
  readonly approval: 'NONE' | 'INQUIRY' | 'RECORDED_PAYMENT';
  /**
   * How the payable becomes the provider's amount (package FX, `fx.ts`): the policies
   * the route may use, the asset its unit is pegged to, and the settings that pick the
   * policy and hold the unit ratio. The core reads the spec and never the name.
   */
  readonly conversion: GatewayConversionSpec;
  /**
   * What the customer pays THROUGH (`docs/tonpays-telegram-gateway-audit.md` §5.3): no
   * invoice (`NONE`), a link to the provider's page (`LINK`), an invoice message this bot
   * sends (`BOT_INVOICE`), or a payee card shown in the bot (`CARD_TRANSFER`). Replaces
   * every "a link unless the credential is a bot token" inference: a third invoice form
   * would otherwise be recorded as having no link and never be handed back as open.
   */
  readonly invoiceForm: 'NONE' | 'LINK' | 'BOT_INVOICE' | 'CARD_TRANSFER';
  /**
   * Whether an attempt is offered only inside a bot and records the bot it was opened
   * through. A request from no bot has no chat to show the invoice in.
   */
  readonly boundToBot: boolean;
  /**
   * Whether the provider REQUIRES the buyer's chat id. Such an attempt is refused before
   * any row is written when the customer's Telegram id is not a safe JSON integer —
   * dropping a required field would be a guaranteed refusal after the payment exists.
   */
  readonly requiresBuyerChatId: boolean;
  /**
   * Whether a provider's acknowledgement that the customer's money is WITH it, recorded
   * under the payment's lock before its deadline, opens the bounded provider review window
   * (`payments.provider_review_until`, owner decision of 2026-10-01). TonPays Telegram: the
   * receipt upload's acknowledgement. NOWPayments: an inquiry reporting the coins detected
   * on chain (`docs/nowpayments-gateway-audit.md` §5.4). The list of routes with this flag
   * generates `payments_provider_review_check`; no other route can carry the columns.
   */
  readonly providerReview: boolean;
  /**
   * Whether the provider SIGNS its webhooks with a second, operator-set secret
   * (`NOWPAYMENTS`' IPN secret). Such a route stores that secret write-only beside its API
   * key, cannot be enabled without it, and a webhook whose signature does not verify is
   * dropped before a single field of it is read. A verified webhook is still only a hint.
   */
  readonly webhookSecret: boolean;
  /**
   * Whether that secret is OPTIONAL (TetraPay): the route is enabled without it, and a webhook
   * is then accepted UNAUTHENTICATED as a hint that only brings a verify forward, which is
   * harmless because nothing a webhook says can settle. With a secret stored, a webhook whose
   * signature does not verify is dropped exactly as for a required one. False wherever
   * `webhookSecret` is false.
   */
  readonly webhookSecretOptional: boolean;
  /**
   * Whether the `callback_url` sent with an invoice is the BOT's own `t.me` start link
   * (`https://t.me/<bot>?start=tp-<payment>`), where the customer lands after paying and is
   * shown the payment's status (TetraPay). The page reads nothing from the link's query; the
   * status shown is always read from the payment. False for every other route, whose callback
   * is the generated webhook URL (or, for a browser-return route, the return URL).
   */
  readonly returnToBot: boolean;
  /**
   * Whether the provider's INQUIRY is authorised by a SECOND key, separate from the one
   * that creates the invoice (CentralPay: `getLink`'s static key and `verify`'s MD5 key —
   * never assumed to be the same credential). Such a route stores it write-only beside the
   * API key, under its own AEAD purpose, and cannot be enabled without it.
   */
  readonly verifyKey: boolean;
  /**
   * Whether the provider sends the customer's BROWSER back to a Nexa return URL instead of
   * posting a webhook (CentralPay). The return carries nothing that is evidence: it only
   * brings the next inquiry forward. No webhook is accepted for such a route, and the URL
   * generated for it is the return URL rather than the webhook path.
   */
  readonly browserReturn: boolean;
  /**
   * Whether the provider knows the customer by a stable, random, per-customer NUMBER that
   * reveals nothing about them (CentralPay's integer `userId`; the custom gateway's
   * `customer_ref`), and the order id must be unique across the WHOLE installation (tenants may
   * share one merchant account, or one bridge). Such an attempt draws its order id until no
   * other attempt of the provider holds it, and carries the customer's number, drawn once and
   * kept (`docs/centralpay-gateway-audit.md` §3). The order id itself need not be an integer.
   */
  readonly numericIdentity: boolean;
  /**
   * Round 10 C1: whether the route's provider is reached at a base URL the OPERATOR configures
   * (the custom gateway's bridge) rather than a documented constant. Such a route stores its
   * `https://` base URL (and an optional callback IP allow-list) on the route row, cannot be
   * enabled without one, and FREEZES the URL on every attempt it opens, so each inquiry of an
   * attempt goes to the bridge that created it. Every call goes through the installation's URL
   * policy (`SafeHttpClient`): DNS pinned, no redirect, no loopback or own-network target.
   */
  readonly operatorEndpoint: boolean;
  /**
   * Round 10 C1: whether the provider's inquiry can be asked by Nexa's OWN order id when its
   * reference is unknown (the custom gateway's `invoice_id`). A create whose answer was lost
   * (`CREATE_UNKNOWN`) is then read, never re-sent: the signed answer that names this attempt's
   * order id hands Nexa the reference, which is adopted. False everywhere the provider is asked
   * only by its own id.
   */
  readonly inquiresByOrderId: boolean;
  /**
   * Round 10 C1: whether the route's ONE stored credential (`payment_gateway.api_key`) also
   * verifies its webhooks — the custom gateway's single per-route secret, used for both
   * directions with a different signed-string prefix each (the owner's "a per-gateway secret").
   * Such a route stores no second webhook secret (`webhookSecret` is false), and a webhook whose
   * signature does not verify against that credential is dropped before any field is read.
   */
  readonly webhookSignedByCredential: boolean;
  /**
   * R5A item 4: the setting that switches on crediting this route's verified LATE approval
   * (after the deadline, or on an EXPIRED / UNKNOWN payment) to the customer's wallet, or null
   * for a route that never does — `OFF` there is today's behaviour exactly: the approval is
   * recorded as a late completion and an operator decides. Only an `INQUIRY` route has one:
   * the credit is triggered by an approval the provider's own inquiry re-verified, never by a
   * webhook or a pushed payment.
   */
  readonly lateCreditSetting: string | null;
}

export const PAYMENT_GATEWAY_DESCRIPTORS: {
  readonly [K in PaymentGatewayProvider]: PaymentGatewayDescriptor;
} = {
  MANUAL_TRANSFER: {
    provider: 'MANUAL_TRANSFER',
    settlesVia: 'MANUAL_TRANSFER',
    requiresCredentials: false,
    invoiceCredential: 'NONE',
    approval: 'NONE',
    conversion: SAME_UNIT_CONVERSION,
    invoiceForm: 'NONE',
    boundToBot: false,
    requiresBuyerChatId: false,
    providerReview: false,
    webhookSecret: false,
    webhookSecretOptional: false,
    returnToBot: false,
    verifyKey: false,
    browserReturn: false,
    numericIdentity: false,
    operatorEndpoint: false,
    inquiresByOrderId: false,
    webhookSignedByCredential: false,
    lateCreditSetting: null,
  },
  TONPAYS: {
    provider: 'TONPAYS',
    settlesVia: 'GATEWAY',
    requiresCredentials: true,
    invoiceCredential: 'GATEWAY_KEY',
    approval: 'INQUIRY',
    conversion: SAME_UNIT_CONVERSION,
    invoiceForm: 'LINK',
    boundToBot: false,
    requiresBuyerChatId: false,
    providerReview: false,
    webhookSecret: true,
    webhookSecretOptional: true,
    returnToBot: false,
    verifyKey: false,
    browserReturn: false,
    numericIdentity: false,
    operatorEndpoint: false,
    inquiresByOrderId: false,
    webhookSignedByCredential: false,
    lateCreditSetting: LATE_CREDIT_SETTING_KEYS.TONPAYS,
  },
  TELEGRAM_STARS: {
    provider: 'TELEGRAM_STARS',
    settlesVia: 'GATEWAY',
    // The bot's own token is the credential; there is no key for an operator to set.
    requiresCredentials: false,
    invoiceCredential: 'BOT_TOKEN',
    approval: 'RECORDED_PAYMENT',
    /*
     * Priced ONLY by the central USDT quote and `stars.per_usdt` (spec §8, "Stars price
     * from central FX only"). The operator-set Toman-per-Star rate of Package A and the
     * `stars.pricing_mode` switch that chose between the two are retired: there is no
     * manual Stars FX rate and no Stars-only fallback. `stars.per_usdt` stays — it is not
     * an exchange rate but the provider-side ratio (how many Stars one USDT buys), which no
     * fiat feed can supply. A single policy, so `conversionPolicyFor` ignores any mode.
     * Invoices issued under the old fixed rate keep their own frozen snapshot.
     */
    conversion: {
      policies: ['CENTRAL_FX'],
      fxBaseAsset: 'USDT',
      modeSetting: null,
      unitRatioSetting: 'stars.per_usdt',
    },
    invoiceForm: 'BOT_INVOICE',
    boundToBot: true,
    requiresBuyerChatId: false,
    providerReview: false,
    webhookSecret: false,
    webhookSecretOptional: false,
    returnToBot: false,
    verifyKey: false,
    browserReturn: false,
    numericIdentity: false,
    operatorEndpoint: false,
    inquiresByOrderId: false,
    webhookSignedByCredential: false,
    lateCreditSetting: null,
  },
  TONPAYS_TELEGRAM: {
    provider: 'TONPAYS_TELEGRAM',
    settlesVia: 'GATEWAY',
    // Its OWN key (the store panel's "Custom Telegram Gateway" key), never the website one.
    requiresCredentials: true,
    invoiceCredential: 'GATEWAY_KEY',
    approval: 'INQUIRY',
    conversion: SAME_UNIT_CONVERSION,
    invoiceForm: 'CARD_TRANSFER',
    boundToBot: true,
    requiresBuyerChatId: true,
    providerReview: true,
    webhookSecret: true,
    webhookSecretOptional: true,
    returnToBot: false,
    verifyKey: false,
    browserReturn: false,
    numericIdentity: false,
    operatorEndpoint: false,
    inquiresByOrderId: false,
    webhookSignedByCredential: false,
    lateCreditSetting: LATE_CREDIT_SETTING_KEYS.TONPAYS_TELEGRAM,
  },
  TONPAYS_V2: {
    provider: 'TONPAYS_V2',
    settlesVia: 'GATEWAY',
    requiresCredentials: true,
    invoiceCredential: 'GATEWAY_KEY',
    approval: 'INQUIRY',
    conversion: SAME_UNIT_CONVERSION,
    invoiceForm: 'LINK',
    boundToBot: false,
    requiresBuyerChatId: false,
    providerReview: true,
    webhookSecret: true,
    webhookSecretOptional: false,
    returnToBot: false,
    verifyKey: false,
    browserReturn: false,
    numericIdentity: true,
    operatorEndpoint: false,
    inquiresByOrderId: true,
    webhookSignedByCredential: false,
    lateCreditSetting: LATE_CREDIT_SETTING_KEYS.TONPAYS_V2,
  },
  NOWPAYMENTS: {
    provider: 'NOWPAYMENTS',
    settlesVia: 'GATEWAY',
    requiresCredentials: true,
    invoiceCredential: 'GATEWAY_KEY',
    approval: 'INQUIRY',
    /*
     * The central USDT quote (package FX), with the provider unit — a US cent — pegged at a
     * FIXED 100 per USDT (`docs/nowpayments-gateway-audit.md` §3). No mode, no ratio
     * setting and no operator rate: the owner's rule is that this route is priced from the
     * central FX infrastructure and nothing else.
     */
    conversion: {
      policies: ['CENTRAL_FX'],
      fxBaseAsset: 'USDT',
      modeSetting: null,
      unitRatioSetting: null,
      fixedUnitRatio: { mantissa: NOWPAYMENTS_CENTS_PER_USDT, scale: 0 },
    },
    invoiceForm: 'LINK',
    boundToBot: false,
    requiresBuyerChatId: false,
    /*
     * Crypto is confirmed by a chain, not by a person: once NOWPayments reports the
     * customer's coins on their way (`confirming`, `confirmed`, `sending`) before the
     * attempt's deadline, the bounded provider review window opens so the confirmations
     * can finish. It never settles anything by itself.
     */
    providerReview: true,
    webhookSecret: true,
    webhookSecretOptional: false,
    returnToBot: false,
    verifyKey: false,
    browserReturn: false,
    numericIdentity: false,
    operatorEndpoint: false,
    inquiresByOrderId: false,
    webhookSignedByCredential: false,
    lateCreditSetting: null,
  },
  CENTRALPAY: {
    provider: 'CENTRALPAY',
    settlesVia: 'GATEWAY',
    requiresCredentials: true,
    invoiceCredential: 'GATEWAY_KEY',
    approval: 'INQUIRY',
    // Billed in Toman with no conversion: TonPays' unit rule (an IRR payable must divide).
    conversion: SAME_UNIT_CONVERSION,
    invoiceForm: 'LINK',
    boundToBot: false,
    requiresBuyerChatId: false,
    // Nothing the provider says before verify means the money is with it: no review window.
    providerReview: false,
    webhookSecret: false,
    webhookSecretOptional: false,
    returnToBot: false,
    verifyKey: true,
    browserReturn: true,
    numericIdentity: true,
    operatorEndpoint: false,
    inquiresByOrderId: false,
    webhookSignedByCredential: false,
    lateCreditSetting: null,
  },
  TETRAPAY: {
    provider: 'TETRAPAY',
    settlesVia: 'GATEWAY',
    requiresCredentials: true,
    invoiceCredential: 'GATEWAY_KEY',
    approval: 'INQUIRY',
    /*
     * Billed in the sales currency with no conversion: the provider's unit is the RIAL and the
     * adapter owns the (exact, x10) unit change; a payable that has no whole-rial value there is
     * refused rather than rounded, exactly as TonPays' Toman rule.
     */
    conversion: SAME_UNIT_CONVERSION,
    invoiceForm: 'LINK',
    boundToBot: false,
    requiresBuyerChatId: false,
    // Nothing the provider says before verify means the money is with it: no review window.
    providerReview: false,
    webhookSecret: true,
    webhookSecretOptional: true,
    returnToBot: true,
    verifyKey: false,
    browserReturn: false,
    numericIdentity: false,
    operatorEndpoint: false,
    inquiresByOrderId: false,
    webhookSignedByCredential: false,
    lateCreditSetting: LATE_CREDIT_SETTING_KEYS.TETRAPAY,
  },
  RIALIT: {
    provider: 'RIALIT',
    settlesVia: 'GATEWAY',
    requiresCredentials: true,
    invoiceCredential: 'GATEWAY_KEY',
    approval: 'INQUIRY',
    // Billed in Toman with no conversion: TonPays' unit rule (an IRR payable must divide by ten).
    conversion: SAME_UNIT_CONVERSION,
    invoiceForm: 'LINK',
    boundToBot: false,
    /*
     * `payer_id` is REQUIRED: the customer's Telegram user id as a JSON number. An attempt is
     * refused before any row is written when the customer has none Nexa can name.
     */
    requiresBuyerChatId: true,
    // Nothing the provider says before `paid` means the money is with it: no review window.
    providerReview: false,
    // Rialit signs nothing: its webhook is an unauthenticated hint, and the read decides.
    webhookSecret: false,
    webhookSecretOptional: false,
    // No return URL is documented; the customer comes back to the bot by themselves.
    returnToBot: false,
    verifyKey: false,
    browserReturn: false,
    numericIdentity: false,
    operatorEndpoint: false,
    inquiresByOrderId: false,
    webhookSignedByCredential: false,
    lateCreditSetting: LATE_CREDIT_SETTING_KEYS.RIALIT,
  },
  CUSTOM: {
    provider: 'CUSTOM',
    settlesVia: 'GATEWAY',
    // The ONE per-route secret, in the API-key slot: enabling already requires it.
    requiresCredentials: true,
    invoiceCredential: 'GATEWAY_KEY',
    approval: 'INQUIRY',
    /*
     * Billed in the sales currency with no conversion: the wire unit is the RIAL and the adapter
     * owns the exact x10 from Toman (one helper), exactly as TetraPay.
     */
    conversion: SAME_UNIT_CONVERSION,
    invoiceForm: 'LINK',
    boundToBot: false,
    // The customer is named by an opaque per-customer number (`customer_ref`), never a Telegram id.
    requiresBuyerChatId: false,
    // Nothing a bridge says before `PAID` means the money is with it: no review window.
    providerReview: false,
    // No SECOND secret: the one credential signs both directions (`webhookSignedByCredential`).
    webhookSecret: false,
    webhookSecretOptional: false,
    returnToBot: false,
    verifyKey: false,
    browserReturn: false,
    // `customer_ref`: the stable random per-customer number; order ids unique installation-wide.
    numericIdentity: true,
    operatorEndpoint: true,
    inquiresByOrderId: true,
    webhookSignedByCredential: true,
    lateCreditSetting: LATE_CREDIT_SETTING_KEYS.CUSTOM,
  },
};

/**
 * The routes whose descriptor says `providerReview` — the list that generates
 * `payments_provider_review_check`, so the review columns can exist on no other route.
 */
export const PROVIDER_REVIEW_GATEWAY_PROVIDERS: readonly PaymentGatewayProvider[] =
  PAYMENT_GATEWAY_PROVIDERS.filter(
    (provider) => PAYMENT_GATEWAY_DESCRIPTORS[provider].providerReview,
  );

/**
 * The bound on a `FIXED_RATE` route's rate: sales-currency minor units per ONE provider
 * unit (for Stars, the owner's `toman_per_star` in a Toman installation). A positive
 * integer; the ceiling is the money column's, so a rate that parses is one the database
 * can hold.
 */
export const providerUnitRateMinorSchema = z.bigint().min(1n).max(MAX_MONEY_AMOUNT_MINOR);

/**
 * The bound on a gateway API key an operator may submit, in characters.
 *
 * A rail rather than a policy: TonPays does not document the key's shape, so nothing
 * about it is validated beyond "non-empty, printable, and not absurdly long". A key is
 * never trimmed of inner characters and never echoed back.
 */
export const PAYMENT_GATEWAY_API_KEY_MAX_LENGTH = 512;

/**
 * Whether the route is offered at all.
 *
 * Two states, named as the panels module names them and for the reason `ADR-0023`
 * records: `DISABLED` is the operator saying stop using this for now, which is a
 * different fact from a route a particular customer is merely ineligible for. Folding
 * them into one boolean would make "why can this customer not see card-to-card"
 * unanswerable — and that question has two very different answers, one of which is a
 * misconfiguration the operator has to fix.
 */
/**
 * Which of the two links TonPays' standard API returns the customer is sent to (the TONPAYS
 * route only): `TELEGRAM_BOT` is `invoice_url` (TonPays' own Telegram bot), `WEB` is
 * `web_invoice_url` (its web page). Default `TELEGRAM_BOT`. When the chosen link is missing
 * the other one is used; see `chooseTonPaysLink`.
 */
export const TONPAYS_PAYMENT_LINKS = ['TELEGRAM_BOT', 'WEB'] as const;
export type TonPaysPaymentLink = (typeof TONPAYS_PAYMENT_LINKS)[number];
export const tonPaysPaymentLinkSchema = z.enum(TONPAYS_PAYMENT_LINKS);
export const DEFAULT_TONPAYS_PAYMENT_LINK: TonPaysPaymentLink = 'TELEGRAM_BOT';

export const TONPAYS_V2_MODES = ['HOSTED', 'CUSTOM'] as const;
export type TonPaysV2Mode = (typeof TONPAYS_V2_MODES)[number];
export const tonPaysV2ModeSchema = z.enum(TONPAYS_V2_MODES);
export const DEFAULT_TONPAYS_V2_MODE: TonPaysV2Mode = 'HOSTED';

export const TONPAYS_V2_SOURCES = ['TELEGRAM', 'WEB'] as const;
export type TonPaysV2Source = (typeof TONPAYS_V2_SOURCES)[number];
export const tonPaysV2SourceSchema = z.enum(TONPAYS_V2_SOURCES);
export const DEFAULT_TONPAYS_V2_SOURCE: TonPaysV2Source = 'TELEGRAM';

export const tonPaysV2WebOriginSchema = z
  .string()
  .trim()
  .max(500)
  .regex(/^https:\/\/[^/?#@\s\\]+\/?$/u)
  .pipe(z.url({ protocol: /^https$/u, normalize: true }))
  .transform((value) => value.replace(/\/$/u, ''));

export const tonPaysV2ReturnUrlSchema = z
  .string()
  .trim()
  .max(500)
  .regex(/^https:\/\/[^/?#@\s\\]+(?:[/?#][^\s\\]*)?$/u)
  .pipe(z.url({ protocol: /^https$/u }));

export const PAYMENT_GATEWAY_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type PaymentGatewayStatus = (typeof PAYMENT_GATEWAY_STATUSES)[number];
export const paymentGatewayStatusSchema = z.enum(PAYMENT_GATEWAY_STATUSES);

/** Audience for an enabled payment route. Legacy routes keep their public audience. */
export const PAYMENT_GATEWAY_ROLLOUT_AUDIENCES = ['ALL', 'AUTHORIZED_ADMINS'] as const;
export type PaymentGatewayRolloutAudience = (typeof PAYMENT_GATEWAY_ROLLOUT_AUDIENCES)[number];
export const paymentGatewayRolloutAudienceSchema = z.enum(PAYMENT_GATEWAY_ROLLOUT_AUDIENCES);

/**
 * Operator-facing AND customer-facing: the name is the label the route is chosen by.
 *
 * NULLABLE everywhere it is stored, and `null` means "use the product's own name for
 * this route" rather than "unnamed". That is what lets a route exist before anybody has
 * typed anything: the upgrade that creates a tenant's manual route writes no copy, and a
 * migration inventing a Persian label would be a surface string in a SQL file — the one
 * place `docs/conventions.md`'s template rule cannot reach it.
 */
export const PAYMENT_GATEWAY_NAME_MAX_LENGTH = 60;

/**
 * The customer-facing instruction for this route, stored RAW.
 *
 * The legacy system calls it a tutorial (`FBR-009`), and it is the field
 * `INCIDENT-FIN-001` overwrote in production — by typing a navigation string into a
 * prompt that had outlived its question. Nothing here is captured from a conversation:
 * it is submitted whole, through a form, by an operator who can see its current value,
 * which is the same correction 5A applied to the destination.
 *
 * Raw, never rendered before storage. `docs/conventions.md`'s rule, and the reason the
 * legacy system baked an admin's own name into `{first_name}` for 13,700 customers.
 */
export const PAYMENT_GATEWAY_INSTRUCTIONS_MAX_LENGTH = 1000;

/** The bounds `PAYMENT_ACCOUNT_SORT_*` uses, for the same `(sort, provider)` ordering rule. */
export const PAYMENT_GATEWAY_SORT_MIN = 0;
export const PAYMENT_GATEWAY_SORT_MAX = 100_000;

/**
 * The ceiling on an eligibility threshold, as a rail rather than a policy.
 *
 * A payment count or a day count above this is not a rule anybody meant — it is a typo,
 * or an amount pasted into the wrong field. The effect of accepting one is a route no
 * customer will ever be eligible for, with nothing on screen saying why.
 */
export const PAYMENT_GATEWAY_THRESHOLD_MAX = 100_000;

/**
 * An eligibility threshold, where `0` means the condition is OFF.
 *
 * `WEB-BR-014` reads that semantics off the legacy form's own instruction text, so it is
 * evidenced rather than chosen — and it is why these are three plain counters rather
 * than three nullable ones. A nullable column would give "off" two spellings, and the
 * one that got written by a migration would be the one nothing tested.
 */
const thresholdSchema = z.number().int().min(0).max(PAYMENT_GATEWAY_THRESHOLD_MAX);

/**
 * The top-up gift a route promises, as a whole percentage of a top-up's principal
 * (Payment File 02 §17, `docs/payments-file02-design.md` D5).
 *
 * `0` means no gift, and it is the default — the same "0 is off" spelling the thresholds
 * use. A top-up payment SNAPSHOTS this value when it is created, from the route it was
 * offered through, and the payments guard trigger freezes the snapshot: an operator
 * changing the percentage later cannot change a promise already made. The gift is
 * `floor(principal × percent / 100)`, a separate `CASHBACK_TOPUP` entry, and written only
 * when above zero.
 *
 * Per ROUTE, so it applies to the manual transfer today and to any external gateway that
 * inherits the column later.
 */
export const PAYMENT_GATEWAY_TOPUP_CASHBACK_PERCENT_MIN = 0;
export const PAYMENT_GATEWAY_TOPUP_CASHBACK_PERCENT_MAX = 100;
export const topupCashbackPercentSchema = z
  .number()
  .int()
  .min(PAYMENT_GATEWAY_TOPUP_CASHBACK_PERCENT_MIN)
  .max(PAYMENT_GATEWAY_TOPUP_CASHBACK_PERCENT_MAX);

/**
 * The customer's gateway fee (WP18, owner decision), in BASIS POINTS: `525` is 5.25 %.
 *
 * An integer, never a float — the rate is money arithmetic's input. `0` is "no fee", and it
 * is every existing route's value. The ceiling is 100.00 %. A fee is only meaningful on a
 * route that settles through `GATEWAY` — or, since R6 item 4, through the manual card-to-card
 * transfer (`routeTakesCustomerFee`): a wallet settlement and an operator's credit are never
 * charged one, and `PaymentGatewayService.configure` refuses a non-zero rate on any other
 * route rather than storing a number nothing reads.
 *
 * SNAPSHOTTED onto the payment when the attempt is created (`payments.customer_fee_*`),
 * like the top-up gift above, so changing the rate later cannot change what an open
 * invoice asks for. `docs/wp18-gateway-fee-financial-log-audit.md`.
 */
export const CUSTOMER_FEE_BASIS_POINTS_MIN = 0;
export const CUSTOMER_FEE_BASIS_POINTS_MAX = 10_000;
export const customerFeeBasisPointsSchema = z
  .number()
  .int()
  .min(CUSTOMER_FEE_BASIS_POINTS_MIN)
  .max(CUSTOMER_FEE_BASIS_POINTS_MAX);

/**
 * R6 item 4: whether a route may carry a customer fee. An external gateway always could
 * (WP18). The manual card-to-card route can too: the same snapshot columns on the payment,
 * the same `gatewayCustomerFeeMinor`, the same rule that the principal stays the payment's
 * `amount` — what the wallet receives, what a refund returns and what the report books as
 * revenue — and the fee sits beside it. Its rate defaults to 0, which behaves as before.
 */
export function routeTakesCustomerFee(provider: PaymentGatewayProvider): boolean {
  const via = PAYMENT_GATEWAY_DESCRIPTORS[provider].settlesVia;
  return via === 'GATEWAY' || via === 'MANUAL_TRANSFER';
}

/**
 * The fee on a principal, in the principal's own minor units: `principal × bps / 10000`,
 * rounded HALF-UP to the minor unit, on `bigint` only.
 *
 * Half-up is the owner's rule. For a non-negative product it is `(p × bps + 5000) / 10000`
 * with truncating division, which is exactly what `bigint` division does. The payable is
 * `principal + fee`; the principal is what Nexa sells, credits and refunds, and the fee is
 * none of those (WP18 §1.1).
 */
export function gatewayCustomerFeeMinor(principalMinor: bigint, basisPoints: number): bigint {
  if (principalMinor < 0n) throw new RangeError('a principal is never negative');
  if (
    !Number.isInteger(basisPoints) ||
    basisPoints < CUSTOMER_FEE_BASIS_POINTS_MIN ||
    basisPoints > CUSTOMER_FEE_BASIS_POINTS_MAX
  ) {
    throw new RangeError('a customer fee rate is 0..10000 basis points');
  }
  return (principalMinor * BigInt(basisPoints) + 5_000n) / 10_000n;
}

/**
 * A percentage an operator typed, with up to two decimals, as basis points — or null.
 *
 * The one parser both the Web Admin and anything else that accepts a typed rate use.
 * Latin, Persian and Arabic-Indic digits; `.` or the Arabic decimal separator `٫`; an
 * optional trailing `%`. Refused rather than rounded: a third decimal, a sign, an exponent,
 * a bare separator (`5.` or `.5`), and anything above 100.
 */
export function parsePercentBasisPoints(value: string): number | null {
  const latin = value
    .trim()
    .replace(/[%\u066A]$/u, '')
    .trim()
    .replace(/[\u06F0-\u06F9]/gu, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/gu, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\u066B/gu, '.');
  const match = /^([0-9]{1,3})(?:\.([0-9]{1,2}))?$/u.exec(latin);
  if (match === null) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  const basisPoints = whole * 100 + fraction;
  return basisPoints <= CUSTOMER_FEE_BASIS_POINTS_MAX ? basisPoints : null;
}

/** Basis points as the shortest percentage that reopens to the same value: 525 → `5.25`. */
export function formatBasisPointsPercent(basisPoints: number): string {
  const whole = Math.trunc(basisPoints / 100);
  const fraction = basisPoints % 100;
  if (fraction === 0) return String(whole);
  return `${whole}.${String(fraction).padStart(2, '0').replace(/0$/u, '')}`;
}

/**
 * Who may see a route, keyed on the customer's own history.
 *
 * `FBR-005` establishes all three controls verbatim, and `FBR-011` establishes the
 * negative that matters just as much: gateway gating keys off payment count and days
 * since joining, and NEVER off the customer's tier. Product visibility, discount codes
 * and cashback-on-topup all key off the tier in the legacy system; payment routes do
 * not. A tier here would be inventing a rule the evidence specifically contradicts —
 * and the tier itself is Phase 7.
 *
 * - `activateAfterPayments` — hidden until the customer has at least this many confirmed
 *   payments. `🔒 فعال‌سازی ... پس از X پرداخت`.
 * - `deactivateAfterPayments` — hidden once the customer has at least this many. `🚫
 *   غیرفعال‌سازی ... پس از X پرداخت`, which is the Web Admin's `hide-after-N`.
 * - `activateAfterAccountDays` — hidden until the account is at least this many days
 *   old. `⏳ فعال‌سازی ... پس از X روز عضویت`.
 *
 * What the evidence does NOT establish is what a legacy installation does when the two
 * payment-count bounds cross, and it cannot be read off a screen without writing a value
 * to a production gateway — which is what `INCIDENT-FIN-001` was. This product refuses
 * that configuration instead of resolving it: see `paymentGatewayConfigSchema`.
 */
export interface PaymentGatewayEligibility {
  readonly activateAfterPayments: number;
  readonly deactivateAfterPayments: number;
  readonly activateAfterAccountDays: number;
  /**
   * R11 B7: offered only to a customer whose phone number is verified (they shared their
   * OWN Telegram contact, or an operator verified it). Absent is false. Read ONLY while the
   * `phone_verification` flag is on: off, the requirement is treated as not configured.
   */
  readonly requiresVerifiedPhone?: boolean;
}

/**
 * Why a route is not being offered to this customer, or that it is.
 *
 * Every refusal is NAMED rather than collapsed into a boolean, because an operator
 * looking at "this customer cannot pay" needs to know which of four things they are
 * looking at — three of which are their own configuration, and one of which is simply a
 * new customer.
 */
export const PAYMENT_GATEWAY_INELIGIBILITY_REASONS = [
  /** The operator switched the route off. Not a fact about the customer at all. */
  'DISABLED',
  /** The route is in a pilot and this buyer is not an authorized tenant administrator. */
  'PILOT_RESTRICTED',
  /** Fewer confirmed payments than `activateAfterPayments` requires. */
  'TOO_FEW_PAYMENTS',
  /** At or past `deactivateAfterPayments`. */
  'TOO_MANY_PAYMENTS',
  /** The account is younger than `activateAfterAccountDays`. */
  'ACCOUNT_TOO_NEW',
  /**
   * R11 B7: the route requires a verified phone number and this customer has none, while
   * `phone_verification` is on. The one refusal the customer can lift themselves.
   */
  'PHONE_NOT_VERIFIED',
] as const;
export type PaymentGatewayIneligibilityReason =
  (typeof PAYMENT_GATEWAY_INELIGIBILITY_REASONS)[number];

/**
 * Why a route cannot be offered for a purpose to ANY customer: its own configuration,
 * before any customer's thresholds or amount are asked.
 *
 * The bot asks the same question per customer (`PaymentGatewayService.routesFor`). The
 * operator's warning that no route can fund a wallet top-up is this list per route,
 * produced by the SAME evaluator (`routeOfferabilityBlockers`). A surface draws these
 * reasons and never re-decides them: a second predicate in the Web Admin would be a
 * second answer to "why is «💰 افزایش موجودی» missing from the bot".
 */
export const PAYMENT_ROUTE_UNOFFERABLE_REASONS = [
  /** The route is not ACTIVE. A route with no key cannot be ACTIVE either. */
  'INACTIVE',
  /** The route's switch for this purpose is off (`allowWalletTopup`, `allowServicePurchase`). */
  'PURPOSE_OFF',
  /** It settles by manual transfer and no receiving card is enabled. */
  'NO_RECEIVING_ACCOUNT',
  /** It is priced only by the central rate, and that rate's unit ratio is unset. */
  'UNPRICEABLE',
  /**
   * The provider said its daily limit was reached (TetraPay's `DAILY_LIMIT_REACHED`), so the
   * route is hidden until 00:00 Tehran. Not the operator's doing and not a fact about the
   * customer: the route comes back by itself.
   */
  'TEMPORARILY_UNAVAILABLE',
] as const;
export type PaymentRouteUnofferableReason = (typeof PAYMENT_ROUTE_UNOFFERABLE_REASONS)[number];

/**
 * What an operator submits for one route.
 *
 * There is no `provider` field and no `status` field. The provider is the row's
 * identity, and editing it would silently move every threshold, limit and instruction an
 * operator wrote for one route onto another. The status is its own command for the
 * reason `PaymentAccountService` states about `setEnabled`: folding "switch this off"
 * into the edit makes "who stopped accepting card-to-card, and when" answerable only by
 * diffing two field sets.
 *
 * ## The amounts
 *
 * Minor units and nothing else — never a float, never a bare number. There is no
 * `currency` field, and its absence is deliberate rather than an omission: `FBR-010`
 * records that no legacy gateway exposes a currency, a fee or an exchange rate anywhere
 * (Telegram Stars, billed in Stars, has no conversion rate at all), and this product has
 * one denomination per installation in `sales.currency`. A per-route currency would be a
 * second denomination with no conversion to reach it, which is the FX guess the money
 * model refuses.
 *
 * `0` for either bound means unbounded on that side — the same "0 is off" spelling
 * `WEB-BR-014` establishes for the eligibility fields, kept consistent so an operator
 * does not have to hold two conventions in mind on one form.
 */
export const paymentGatewayConfigSchema = z
  .object({
    /*
     * Cleared means "use the product's own name", exactly as `instructions` below means
     * "the route adds nothing". Both go to `null` so that a cleared field is a decision
     * the model can represent, rather than an empty string nobody renders well.
     */
    displayName: z
      .union([z.string(), z.null()])
      .optional()
      .transform((value) => {
        if (value === undefined || value === null) return null;
        const trimmed = value.trim();
        return trimmed === '' ? null : trimmed;
      })
      .refine((value) => value === null || value.length <= PAYMENT_GATEWAY_NAME_MAX_LENGTH, {
        message: `must be at most ${PAYMENT_GATEWAY_NAME_MAX_LENGTH} characters`,
      }),
    /*
     * An empty string means "no per-route instruction", not "an instruction that is
     * empty" — the rule `paymentAccountInputSchema.iban` states, for the same reason: a
     * web form submits `''` for a field the operator cleared, and refusing it would make
     * clearing one impossible through the only surface that can.
     */
    instructions: z
      .union([z.string(), z.null()])
      .optional()
      .transform((value) => {
        if (value === undefined || value === null) return null;
        const trimmed = value.trim();
        return trimmed === '' ? null : trimmed;
      })
      .refine(
        (value) => value === null || value.length <= PAYMENT_GATEWAY_INSTRUCTIONS_MAX_LENGTH,
        { message: `must be at most ${PAYMENT_GATEWAY_INSTRUCTIONS_MAX_LENGTH} characters` },
      ),
    /*
     * Bounded ABOVE, and the ceiling is the column's rather than the product's.
     *
     * `payment_gateways.min_amount_minor` and its maximum are PostgreSQL `bigint`. A
     * larger value parses here, passes the wire schema's nineteen-digit regex, and then
     * fails inside the UPDATE as a range error the operator meets as a 500 — for what is
     * an out-of-range field, which is a validation response. `MAX_MONEY_AMOUNT_MINOR` is
     * that column's ceiling written down, so the refusal happens where every other
     * refusal about these two numbers already happens.
     */
    minAmountMinor: z.bigint().min(0n).max(MAX_MONEY_AMOUNT_MINOR),
    maxAmountMinor: z.bigint().min(0n).max(MAX_MONEY_AMOUNT_MINOR),
    eligibility: z.object({
      activateAfterPayments: thresholdSchema,
      deactivateAfterPayments: thresholdSchema,
      activateAfterAccountDays: thresholdSchema,
    }),
    sortOrder: z.number().int().min(PAYMENT_GATEWAY_SORT_MIN).max(PAYMENT_GATEWAY_SORT_MAX),
    /** The top-up gift, 0–100. See `topupCashbackPercentSchema`. */
    topupCashbackPercent: topupCashbackPercentSchema,
    /**
     * The customer's gateway fee in basis points (WP18). OPTIONAL, and absent means
     * "leave the stored rate as it is" rather than zero: a client on the previous
     * release, which never sends it, must not switch a fee off by saving the form.
     */
    customerFeeBasisPoints: customerFeeBasisPointsSchema.optional(),
    /*
     * Per PURPOSE (customer UX completion §D/§F). Both default to true so a client on
     * the previous release, which sends neither, keeps the route offered for both — the
     * state every existing row is in. `status` still decides whether the route is
     * offered at all; these decide for what.
     */
    allowServicePurchase: z.boolean().optional().default(true),
    allowWalletTopup: z.boolean().optional().default(true),
    /**
     * R11 B7: offer the route only to customers with a verified phone number. OPTIONAL, and
     * absent means "leave the stored switch as it is", for the reason the fee gives: a
     * client on the previous release, which never sends it, must not clear it by saving.
     */
    requiresVerifiedPhone: z.boolean().optional(),
    /**
     * The TONPAYS route's payment link (the bot or the web page). OPTIONAL, and absent means
     * "leave the stored choice as it is", for the reason `requiresVerifiedPhone` gives: a
     * client on the previous release must not reset it by saving. Meaningful for TONPAYS only.
     */
    tonpaysPaymentLink: tonPaysPaymentLinkSchema.optional(),
    tonpaysV2Mode: tonPaysV2ModeSchema.optional(),
    tonpaysV2Source: tonPaysV2SourceSchema.optional(),
    tonpaysV2WebOrigin: tonPaysV2WebOriginSchema.nullable().optional(),
    tonpaysV2ReturnUrl: tonPaysV2ReturnUrlSchema.nullable().optional(),
    /**
     * A `FIXED_RATE` route's conversion rate (Package A). OPTIONAL, and absent means
     * "leave the stored rate as it is", for the same reason as the fee: a client that
     * never sends it must not clear it by saving the form. `null` clears it, which an
     * ACTIVE fixed-rate route refuses.
     */
    providerUnitRateMinor: z.union([providerUnitRateMinorSchema, z.null()]).optional(),
  })
  .superRefine((value, ctx) => {
    /*
     * A window that admits nothing is refused rather than stored.
     *
     * Both of these produce a route that is configured, switched on, and impossible to
     * pay through — and neither says so anywhere an operator would look. The legacy
     * system has no such check, and `FBR-008` could not establish what it does when
     * limits conflict because resolving that would have meant writing to a production
     * gateway. Refusing at the boundary is the answer that needs no evidence: the
     * operator is told while they can still fix it.
     */
    if (value.maxAmountMinor > 0n && value.maxAmountMinor < value.minAmountMinor) {
      ctx.addIssue({
        code: 'custom',
        path: ['maxAmountMinor'],
        message: 'the maximum must not be below the minimum',
      });
    }
    const { activateAfterPayments, deactivateAfterPayments } = value.eligibility;
    if (
      activateAfterPayments > 0 &&
      deactivateAfterPayments > 0 &&
      deactivateAfterPayments <= activateAfterPayments
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['eligibility', 'deactivateAfterPayments'],
        message:
          'the hide-after count must be above the show-after count, or no customer is ever eligible',
      });
    }
  });

export type PaymentGatewayConfig = z.output<typeof paymentGatewayConfigSchema>;

/**
 * The parity field this release deliberately does NOT store, and why.
 *
 * Recorded here rather than in a document, because this is the file somebody reads when
 * they wonder where it went.
 *
 * - **Customer-facing button colour** (`FBR-002`, `FBR-003`). The legacy control tints
 *   the route's button the way `🎨 رنگ محصول` tints a product's. Nexa has no
 *   product-colour idiom to reuse and no customer-facing gateway CHOOSER to render one
 *   in — with a single operable route the customer is shown that route, not a list. A
 *   stored colour nothing renders is configuration an operator would believe and nothing
 *   honours.
 *
 * The per-gateway cashback percent (`FBR-006`, `WEB-BR-021`) used to be listed here. It
 * is built now — Payment File 02 §17 asked for it and D5 honours it — as
 * `topupCashbackPercent`, which is why it left this list.
 */
export const PAYMENT_GATEWAY_PARITY_DEFERRALS = ['BUTTON_COLOUR'] as const;
export type PaymentGatewayParityDeferral = (typeof PAYMENT_GATEWAY_PARITY_DEFERRALS)[number];
