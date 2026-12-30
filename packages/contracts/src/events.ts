import { COST_COMPONENTS, COST_SUBJECTS, RULE_COST_COMPONENTS } from './costs.js';
import { DIGITAL_FULFILLMENT_STATES } from './virtual-services.js';
import { LUCKY_WHEEL_AWARD_STATUSES } from './lucky-wheel.js';
import { z } from 'zod';
import { actorRefSchema, type ActorRef } from './actor.js';
import { LATE_DELIVERY_FALLBACK_REASONS } from './payment-gateways.js';

/**
 * Domain events.
 *
 * State changes emit events; work runs as jobs. The distinction is encoded
 * here so it cannot blur.
 *
 * An event is written to `outbox_messages` inside the same transaction as the
 * state change it describes, then relayed. It exists if and only if the change
 * committed. The database is the log; Telegram and any webhook are projections.
 */

export const EVENT_ENVELOPE_VERSION = 1;

export interface DomainEvent<TPayload = unknown> {
  /** UUIDv7. Consumers dedupe on this. */
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  /** Null for platform-level events that belong to no tenant. */
  readonly tenantId: string | null;
  readonly aggregateType: string;
  readonly aggregateId: string;
  /** Monotonic per `(aggregateType, aggregateId)`. Ordering is per-aggregate only. */
  readonly sequence: number;
  /** One business transaction, end to end, across surfaces and queues. */
  readonly correlationId: string;
  /** The event or command that caused this one. */
  readonly causationId: string | null;
  readonly actor: ActorRef;
  readonly occurredAt: string;
  readonly payload: TPayload;
}

export const domainEventSchema = z.object({
  eventId: z.string(),
  eventType: z.string().min(1),
  eventVersion: z.number().int().positive(),
  tenantId: z.string().nullable(),
  aggregateType: z.string().min(1),
  aggregateId: z.string().min(1),
  sequence: z.number().int().nonnegative(),
  correlationId: z.string().min(1),
  causationId: z.string().nullable(),
  actor: actorRefSchema,
  occurredAt: z.iso.datetime(),
  payload: z.unknown(),
});

/**
 * The event name catalog.
 *
 * Names are PascalCase, past tense, prefixed by their aggregate. Names are
 * stable identifiers; payloads are versioned. Adding a payload field is safe,
 * changing one is a new version.
 *
 * Phase 0 registers only the platform events it actually emits. A module that
 * emits an unregistered event name fails the build — adding one is a contract
 * change, reviewed on its own.
 */
export const EVENT_TYPES = [
  // Platform — the only group Phase 0 emits
  'SystemPinged',
  'TenantCreated',
  'TenantStatusChanged',
  'BotInstanceRegistered',
  'BotInstanceStatusChanged',
  'SettingChanged',
  'LuckyWheelConfigChanged',
  'LuckyWheelAwardChanged',
  'CostRuleRecorded',
  'OrderCostEstimated',
  'OrderCostObserved',
  'DigitalCatalogChanged',
  'PermissionDenied',

  // Identity — Phase 1. Lifecycle only: a sign-in is not a domain event, it is
  // an audit row. What other modules must react to is an administrator's
  // existence, status and privileges changing.
  'AdminCreated',
  'AdminStatusChanged',
  'AdminRolesChanged',
  'AdminPasswordChanged',

  // Control plane — Phase 2. Configuration changes are events because other
  // modules must be able to react to them; the audit row beside each one
  // answers a different question and is not a substitute.
  'TemplateOverrideChanged',
  'TemplateOverrideReverted',
  'FeatureFlagChanged',
  // WP-A4: the operations log group was connected, disconnected or reconnected. The
  // group's chat title is operator-chosen text and is not carried; the row has it.
  'OpsLogGroupChanged',

  // Commerce and provisioning — Phase 4. Deliberately NOT one event per Telegram
  // packet: a customer's arrival is a row, and an event for every update would make
  // the outbox a copy of the conversation. What is here is what another module must
  // be able to react to, and nothing else.
  //
  // `CustomerBlocked` and `CustomerUnblocked` are events because a block has
  // consequences elsewhere — an in-flight order, a scheduled renewal — and a module
  // that has to poll a status column to find out is a module that finds out late.
  'CustomerRegistered',
  'CustomerBlocked',
  'CustomerUnblocked',
  /**
   * Round N close (§D): the customer opted out of, or back into, promotional broadcasts.
   * An event because a MARKETING broadcast already materialised must skip them, and the
   * dispatcher re-reads the column rather than this event; it is here so the change is a
   * durable fact with a correlation id, like a block.
   */
  'CustomerMarketingOptOutChanged',
  /**
   * Round 11, B6: the customer (or an operator for them) turned the service expiry and volume
   * reminders off, or back on. Like the marketing event it is a durable fact with a
   * correlation id; the sweep reads the column, never this event.
   */
  'CustomerReminderOptOutChanged',
  // Customer 360 (§11.4–11.5). Ids and booleans only: never a phone number.
  'CustomerChannelMembershipExemptionChanged',
  /**
   * NEXA v095 PR-4 D: an operator exempted a customer from phone verification (the bot gate
   * and every route rule), or lifted it. A boolean only, like the channel exemption.
   */
  'CustomerPhoneVerificationExemptionChanged',
  'CustomerPhoneVerificationChanged',
  'CustomerLocationChangeOverrideChanged',
  /**
   * R10 D3: an operator changed a customer's personal discount percent. The before and
   * after values are on the event (a percent is not personal data) so the change is a
   * durable fact with a correlation id, like every other Customer 360 control; nothing
   * consumes it for pricing — the engine reads the column.
   */
  'CustomerPersonalDiscountChanged',
  /**
   * Migration P7: a customer created by the legacy importer for a legacy user who never
   * started this installation's bot. NOT `CustomerRegistered`, whose payload names the bot
   * the customer arrived through — an imported customer arrived through none, and naming
   * one would be a guess. No consumer: a projection that greeted new customers must not
   * greet ~200k imported ones, so nothing is subscribed to it by design.
   */
  'CustomerImported',
  'CustomerAccountTransferred',
  // Program §6: the terms and rules. Ids and numbers only, never the text.
  'TermsVersionPublished',
  'CustomerTermsAccepted',
  // Program §8: operator CRM metadata. Ids only — never a label, never a note body.
  'CustomerTagChanged',
  'CustomerTagAssigned',
  'CustomerTagRemoved',
  'CustomerNoteAdded',
  'OrderConfirmed',
  'DigitalOrderConfirmed',
  'DigitalWarrantyClaimSubmitted',
  'DigitalOrderCancelled',
  'DigitalOrderExpired',
  'DigitalOrderFulfillmentChanged',
  'DigitalRefundRequested',
  'DigitalRefundRecorded',
  'DigitalOrderSettled',
  'OrderSettled',
  'OrderCancelled',
  'OrderRefunded',
  'PaymentConfirmed',
  'PaymentOutcomeUnknown',
  // A customer's card-to-card receipt was filed against a pending payment. What
  // reacts to it is the administrators' receipt push (ADR-0031): the fan-out is a
  // consumer of this event, so it is durable with the receipt and never part of the
  // transaction that filed it. `docs/wp10-followup-audit.md` §3.
  'PaymentReceiptSubmitted',
  // WP18. A payment that ended without money, by an operator's rejection or a gateway's
  // unsuccessful verdict; a gateway approval that arrived after Nexa had closed the
  // attempt; a refund reaching COMPLETED or FAILED. Each is a final financial fact an
  // operator's log is told about (`docs/wp18-gateway-fee-financial-log-audit.md` §3), and
  // before WP18 none of the five left anything a consumer could hear.
  'PaymentFailed',
  'PaymentLateCompletionObserved',
  // R5A item 4: a late gateway approval credited to the wallet (the log's L5 line).
  'PaymentLateCredited',
  /*
   * R9 C1: a gateway said something about an OPEN attempt that an operator must see — the
   * customer paid LESS than the invoice (a remainder is owed), MORE (a refund card is owed),
   * or the provider's webhook `credit_amount` differs from what Nexa invoiced. Nothing
   * settles, fails or is credited on it: only the inquiry's `completed` + `paid` approves,
   * at the payment's own principal. It exists so the financial log can say so, with its own
   * headline, in the transaction that recorded the provider's word.
   */
  'GatewayPaymentAttentionRaised',
  'RefundCompleted',
  'RefundFailed',
  // WP19. A customer filed a service refund request (what the administrators' review-card
  // push fans out from), and one reached a final outcome (what the financial log hears).
  'ServiceRefundRequested',
  'ServiceRefundRequestResolved',
  'WalletEntryRecorded',
  'ServiceProvisioned',
  'ServiceStateChanged',
  // A service's subscription link was replaced by one its panel minted. The payload
  // names the customer and nothing else: both links are bearer capabilities.
  'ServiceSubscriptionRotated',
  // Package F. A customer handed a service to another customer of the tenant. Ids only:
  // never the subscription link, its token or a file — the link did not change hands.
  'ServiceOwnershipTransferred',
  // WP-A6. A service's panel reported it in a new location, and Nexa recorded that. The
  // payload is the two adapter-defined keys and the customer: no link, no credential.
  'ServiceLocationChanged',
  'ProvisioningOutcomeUnknown',
  'DiscountRedeemed',
  // WP8. The credit and its reversal are wallet entries too, and `WalletEntryRecorded`
  // says so; these say WHY, for a module that reacts to cashback rather than to money.
  'CashbackEarned',
  'CashbackReversed',
  // WP9. A referral made at registration, and a commission's reversal by a refund. The
  // commission itself being credited is `ReferralRewarded`, declared in Phase 0 for
  // exactly that and first emitted now. `docs/wp9-referral-audit.md`.
  'ReferralAttributed',
  'ReferralRewarded',
  'ReferralCommissionReversed',
  'TrialIssued',
  // WP-A7, a support ticket: opened, a message posted to it, its status changed and its
  // assignee changed. Ids and closed vocabularies only — never a message's text, which is
  // on its row. The administrators' notification is a consumer of the first two.
  'TicketOpened',
  'TicketMessagePosted',
  'TicketStatusChanged',
  'TicketAssigned',
  // Owner batch 1, PR-2: a reseller request filed, a message posted in its conversation (by
  // the applicant or by an operator) and its decision. Ids and closed vocabularies only —
  // never the answers or a message's text, which are on their rows. The operations log is a
  // consumer of all three.
  'ResellerRequestSubmitted',
  'ResellerRequestMessagePosted',
  'ResellerRequestDecided',
  // Round N: a broadcast and a mass operation changing state. The content, the audience and
  // the recipients are never in the payload: a state change is the fact.
  'BroadcastStateChanged',
  'BulkOperationStateChanged',
  // Phase A2: an operator queued a direct message to one customer. Ids and the content's
  // kind only — never its text, its caption or its file, which are on the message row.
  'CustomerDirectMessageQueued',
  // Phase E3: an incident or maintenance window changed status. Ids and statuses only.
  'IncidentStateChanged',
  // Program 4 Item 9: a legacy-import manual-review row was resolved, dismissed or reopened
  // by a person. Closed codes only; the aggregate id is the row's uuid, never its legacy key.
  'LegacyImportReviewStateChanged',
  // Migration P6: a provider account the legacy bot sold was adopted into NEXA as a service
  // with a LEGACY_ADOPTION order — no provider call, no money. Ids and the state only: never
  // the username, the subscription link or the legacy key.
  'ServiceAdopted',
  // An administrator attached a VPN account that already existed on the panel to a customer —
  // read from the panel, never written to it; no money. Ids and the state only.
  'ServiceAttached',
  // Round 4 PR-D (log L20): a customer's reseller standing changed — promoted, moved between
  // tiers, suspended or reactivated. Aggregate is the CUSTOMER. Tier NAMES and closed status
  // words only: no price, no limit, no free text.
  'ResellerStandingChanged',
  // R10 D4: gift cards. A batch minted, a code redeemed (aggregate: the redeemer's WALLET, so
  // concurrent redemptions of one batch do not queue on one aggregate sequence row) and a
  // batch disabled. Ids, counts and amounts only — never a code, which exists in plaintext
  // nowhere but the sealed export.
  'GiftCardBatchCreated',
  'DigitalInventoryIngested',
  'DigitalInventoryRevealed',
  'GiftCardRedeemed',
  'GiftCardBatchReactivated',
  'GiftCardBatchDisabled',
  // Round 10, D1: a customer switched automatic renewal on or off for a service (or a
  // transfer cleared it), and one automatic-renewal period reached its outcome. Aggregate is
  // the SERVICE. Ids, amounts in minor units with their currency, and closed words only.
  'ServiceAutoRenewChanged',
  'ServiceAutoRenewRunSettled',
  // NEXA-OWNER-BATCH-1 PR-3: automatic deletion. A due cycle of an EXPIRED or SUSPENDED
  // service was scheduled (and its customer warned, when a warning is configured), and its
  // deletion was planned as a provisioning TERMINATE with reason AUTO_DELETE. Aggregate is the
  // SERVICE. Ids, closed words and the configured day count only.
  'ServiceAutoDeleteScheduled',
  'ServiceAutoDeletePlanned',
  // Phase 6A PR-3 (D1): the creator panel. A hosted bot's lifecycle state moved (the owner's
  // suspend / activate / delete / purge, or the expiry sweep's EXPIRE), and its expiry date
  // was set or cleared. Aggregate is the hosted TENANT; recorded on the installation tenant,
  // whose owner made the change. A creation is the existing `TenantCreated`.
  'HostedBotStateChanged',
  'HostedBotExpiryChanged',
  // Phase 6A PR-4 (D2): a hosted bot's activation. One setup step ran (token verified, domain
  // connected, SSL issued, webhook registered, activation link made) or failed; and the hosted
  // owner redeemed the one-time link and chose their Web Admin username and password. The step
  // events are recorded on the installation tenant (the owner's act); the redemption on the
  // HOSTED tenant (its own owner's act). Closed words and ids only: never a token or a link.
  'HostedBotSetupStepChanged',
  'HostedBotOwnerActivated',
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

const EVENT_TYPE_SET = new Set<string>(EVENT_TYPES);

export function isEventType(value: string): value is EventType {
  return EVENT_TYPE_SET.has(value);
}

export const AGGREGATE_TYPES = [
  'System',
  'LuckyWheelConfig',
  'LuckyWheelAward',
  'CostRule',
  'Tenant',
  'BotInstance',
  'Setting',
  'Admin',
  'Template',
  'FeatureFlag',
  // Phase 4. `Wallet` is the customer's ledger as an aggregate, so an entry's event
  // names the wallet rather than the entry: a consumer cares which customer's money
  // moved, and the entry id is in the payload.
  'Customer',
  'DigitalCatalog',
  'Order',
  'Payment',
  'Wallet',
  'Service',
  'ProvisioningOperation',
  'Discount',
  'Referral',
  'Trial',
  // WP-A4: the tenant's operations log group.
  'OpsLogGroup',
  // WP-A7.
  'Ticket',
  'Broadcast',
  'BulkOperation',
  // Program §6: one version of a tenant's terms and rules.
  'TermsVersion',
  // Program §8: one tag of a tenant's customer-tag catalogue.
  'CustomerTag',
  // Phase E3: an incident or maintenance window.
  'Incident',
  // Program 4 Item 9: one legacy_import_map row, addressed by its `ref` uuid (a `user` row's
  // legacy key is a Telegram id, which no audit row or event may carry).
  'LegacyImportMapRow',
  // R10 D4: one batch of gift cards.
  'GiftCardBatch',
  'DigitalVariant',
  'DigitalAllocation',
  // PR-2: one customer's reseller request, and its conversation.
  'ResellerRequest',
] as const;
export type AggregateType = (typeof AGGREGATE_TYPES)[number];

/**
 * Phase 6B (ADR-0039 § 1): whose an aggregate's id is, for the tenant archive.
 *
 * `TENANT_ROW`: the id is a row of ONE tenant (a uuid of its customer, order, admin, bot…), so
 * its `aggregate_sequences` counter and its `outbox_messages` sequence numbers are that
 * tenant's alone and travel with it unchanged.
 *
 * `SHARED_KEY`: the id is a key every tenant uses (a setting or template key, a feature-flag
 * key, `system`) or names a tenant other tenants also write about (`Tenant`: the installation
 * records a hosted tenant's lifecycle under its id). The counter is the INSTALLATION's, shared
 * by every tenant: it is never exported, and a restore renumbers the archive's messages of such
 * an aggregate after the target's own counter. A new aggregate type must say which it is.
 */
export const AGGREGATE_OWNERSHIP: Readonly<Record<AggregateType, 'TENANT_ROW' | 'SHARED_KEY'>> = {
  System: 'SHARED_KEY',
  LuckyWheelConfig: 'TENANT_ROW',
  LuckyWheelAward: 'TENANT_ROW',
  CostRule: 'TENANT_ROW',
  Tenant: 'SHARED_KEY',
  BotInstance: 'TENANT_ROW',
  Setting: 'SHARED_KEY',
  Admin: 'TENANT_ROW',
  Template: 'SHARED_KEY',
  FeatureFlag: 'SHARED_KEY',
  Customer: 'TENANT_ROW',
  DigitalCatalog: 'TENANT_ROW',
  Order: 'TENANT_ROW',
  Payment: 'TENANT_ROW',
  Wallet: 'TENANT_ROW',
  Service: 'TENANT_ROW',
  ProvisioningOperation: 'TENANT_ROW',
  Discount: 'TENANT_ROW',
  Referral: 'TENANT_ROW',
  Trial: 'TENANT_ROW',
  OpsLogGroup: 'TENANT_ROW',
  Ticket: 'TENANT_ROW',
  Broadcast: 'TENANT_ROW',
  BulkOperation: 'TENANT_ROW',
  TermsVersion: 'TENANT_ROW',
  CustomerTag: 'TENANT_ROW',
  Incident: 'TENANT_ROW',
  LegacyImportMapRow: 'TENANT_ROW',
  GiftCardBatch: 'TENANT_ROW',
  DigitalVariant: 'TENANT_ROW',
  DigitalAllocation: 'TENANT_ROW',
  ResellerRequest: 'TENANT_ROW',
};

/**
 * Payload schemas, keyed by event type. A consumer parses with these rather
 * than trusting the envelope's `unknown`.
 */
export const EVENT_PAYLOAD_SCHEMAS = {
  LuckyWheelConfigChanged: z.object({ version: z.number().int(), published: z.boolean() }),
  CostRuleRecorded: z.object({
    subject: z.enum(COST_SUBJECTS),
    subjectId: z.uuid(),
    component: z.enum(RULE_COST_COMPONENTS),
  }),
  OrderCostEstimated: z.object({ batchId: z.uuid(), operationId: z.uuid().optional() }).strict(),
  OrderCostObserved: z.object({
    observationId: z.uuid(),
    component: z.enum(COST_COMPONENTS),
  }),
  LuckyWheelAwardChanged: z.object({ status: z.enum(LUCKY_WHEEL_AWARD_STATUSES) }),
  SystemPinged: z.object({
    source: z.enum(['telegram', 'http', 'test']),
    note: z.string().max(200).optional(),
  }),
  TenantCreated: z.object({ slug: z.string(), kind: z.string() }),
  TenantStatusChanged: z.object({ from: z.string(), to: z.string() }),
  BotInstanceRegistered: z.object({ username: z.string() }),
  BotInstanceStatusChanged: z.object({ from: z.string(), to: z.string() }),
  SettingChanged: z.object({ key: z.string(), from: z.unknown(), to: z.unknown() }),
  DigitalCatalogChanged: z.object({ recordId: z.string().uuid() }).strict(),
  PermissionDenied: z.object({ permissionKey: z.string(), reason: z.string() }),
  AdminCreated: z.object({
    username: z.string(),
    roleKeys: z.array(z.string()),
  }),
  AdminStatusChanged: z.object({
    from: z.string(),
    to: z.string(),
    /**
     * Round 4 PR-D (Codex review of #301): the administrator's role keys as they stood in the
     * transaction that changed the status, so a consumer that runs later renders the roles of
     * THAT moment rather than whatever a later change made them. Optional: an event written
     * before the field has none, and its reader falls back to the roles it can read.
     */
    roleKeys: z.array(z.string()).optional(),
  }),
  AdminRolesChanged: z.object({
    added: z.array(z.string()),
    removed: z.array(z.string()),
    /**
     * Round 4 PR-D (Codex review of #301): the full role-key sets on either side of THIS
     * change, read under the change's own lock. A consumer reading the roles when it runs
     * would attribute a later change's roles to this one. Optional, for events written
     * before the fields.
     */
    before: z.array(z.string()).optional(),
    after: z.array(z.string()).optional(),
  }),
  // Carries no password material of any kind, not even a length.
  AdminPasswordChanged: z.object({ bySelf: z.boolean() }),

  // Carries the revision number, not the body. A domain event is relayed and
  // may be projected anywhere; a template body is up to four kilobytes of
  // customer-facing copy and belongs in the revision table it was written to.
  TemplateOverrideChanged: z.object({
    key: z.string(),
    locale: z.string(),
    revision: z.number().int().positive(),
    /** Null when this is the tenant's first override of the key. */
    previousRevision: z.number().int().positive().nullable(),
  }),
  TemplateOverrideReverted: z.object({
    key: z.string(),
    locale: z.string(),
    /** The revision that records the revert itself. History is not rewound. */
    revision: z.number().int().positive(),
  }),
  FeatureFlagChanged: z.object({ key: z.string(), from: z.boolean(), to: z.boolean() }),
  OpsLogGroupChanged: z.object({
    change: z.enum(['CONNECTED', 'RECONNECTED', 'DISCONNECTED']),
    botInstanceId: z.string(),
  }),

  /*
   * Phase 4.
   *
   * Two rules hold across all of them, and both are about what is NOT here.
   *
   * No customer-supplied text. Not a username, not a first name, not a message.
   * An outbox row is relayed and may be projected into an operations channel, and
   * `docs/open-questions.md` records that customer-supplied text reaching an
   * operational projection is the Phase 4A hazard. The ids are enough to join.
   *
   * Amounts are carried as STRINGS of minor units with their currency beside them,
   * never as numbers. A JSON number loses a bigint above 2^53, and the place that
   * would first show is a consumer projecting a large Toman total — which is an
   * ordinary amount in this currency, not an edge case.
   */
  CustomerRegistered: z.object({
    /** Telegram's numeric id, as text. Identity, not a display value. */
    telegramUserId: z.string(),
    /** Which bot the customer first arrived through. */
    botInstanceId: z.string(),
  }),
  /**
   * Migration P7. The legacy run that created the row. The customer is the aggregate id;
   * no Telegram id, phone or name rides on the event (program §23: aggregates only).
   */
  CustomerImported: z.object({
    source: z.literal('LEGACY_MIGRATION'),
    runId: z.string().uuid(),
  }),
  CustomerBlocked: z.object({ reason: z.string().max(500).nullable() }),
  CustomerUnblocked: z.object({ reason: z.string().max(500).nullable() }),
  CustomerMarketingOptOutChanged: z.object({ optedOut: z.boolean() }),
  CustomerReminderOptOutChanged: z.object({ optedOut: z.boolean() }),
  CustomerChannelMembershipExemptionChanged: z.object({ exempt: z.boolean() }),
  CustomerPhoneVerificationExemptionChanged: z.object({ exempt: z.boolean() }),
  /** Whether a verified number is now recorded. The number itself is never in an event. */
  CustomerPhoneVerificationChanged: z.object({ verified: z.boolean() }),
  CustomerLocationChangeOverrideChanged: z.object({ overridden: z.boolean() }),
  CustomerPersonalDiscountChanged: z.object({
    percentBefore: z.number().int().min(0).max(100),
    percentAfter: z.number().int().min(0).max(100),
  }),
  /*
   * Program §8. Aggregate `CustomerTag` for a catalogue change, `Customer` for the rest. Ids
   * and a change kind only: a label is operator text and a note is private, so neither is
   * carried — the rows have them.
   */
  CustomerTagChanged: z.object({
    tagId: z.string(),
    change: z.enum(['CREATED', 'UPDATED', 'ARCHIVED', 'RESTORED']),
  }),
  CustomerTagAssigned: z.object({ tagId: z.string() }),
  CustomerTagRemoved: z.object({ tagId: z.string() }),
  CustomerNoteAdded: z.object({ noteId: z.string() }),
  /*
   * Aggregate is the SOURCE customer. `customer_account_transfers` carries the full record;
   * each moved service also has its own `ServiceOwnershipTransferred`, and each wallet
   * entry its own `WalletEntryRecorded`.
   */
  CustomerAccountTransferred: z.object({
    transferId: z.string(),
    fromCustomerId: z.string(),
    toCustomerId: z.string(),
    servicesMoved: z.number().int().nonnegative(),
    walletMovedMinor: z.string(),
    currency: z.string(),
  }),
  /** Aggregate `TermsVersion`. The version is now the one customers are asked to accept. */
  TermsVersionPublished: z.object({
    versionNumber: z.number().int().positive(),
  }),
  /** Aggregate `Customer`. Written once per (customer, version): a repeated tap writes nothing. */
  CustomerTermsAccepted: z.object({
    termsVersionId: z.string(),
    versionNumber: z.number().int().positive(),
  }),
  DigitalOrderConfirmed: z.object({ orderId: z.string() }),
  DigitalWarrantyClaimSubmitted: z.strictObject({ claimId: z.uuid() }),
  DigitalOrderCancelled: z.object({ orderId: z.string() }),
  /** The payment window closed and Telegram was never allowed to charge. */
  DigitalOrderExpired: z.object({ orderId: z.string() }),
  DigitalOrderFulfillmentChanged: z.object({
    orderId: z.string(),
    state: z.enum(DIGITAL_FULFILLMENT_STATES),
  }),
  DigitalRefundRequested: z.object({ orderId: z.string(), requestId: z.string() }),
  DigitalRefundRecorded: z.object({
    orderId: z.string(),
    refundId: z.string(),
    channel: z.enum(['WALLET', 'EXTERNAL']),
  }),
  DigitalOrderSettled: z.object({
    orderId: z.string(),
    paymentId: z.string(),
    fulfillment: z.enum(DIGITAL_FULFILLMENT_STATES),
  }),
  OrderConfirmed: z.object({
    customerId: z.string(),
    /** Null for a custom service (Package D), which is bought from no product. */
    productId: z.string().nullable(),
    totalMinor: z.string(),
    currency: z.string(),
  }),
  OrderSettled: z.object({
    customerId: z.string(),
    paymentId: z.string(),
    totalMinor: z.string(),
    currency: z.string(),
    resellerTierProgressionDeferred: z.literal(true).optional(),
  }),
  OrderCancelled: z.object({ customerId: z.string(), byOperator: z.boolean() }),
  OrderRefunded: z.object({
    customerId: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
    /**
     * Why the money went back — `UNDELIVERABLE` for the automatic lane, or an
     * operator's own reason. Nullable because a refund an operator requested
     * carries their words and this event carries a closed vocabulary; the two
     * are different things and folding them would put free text on an event.
     */
    reason: z.string().nullable(),
  }),
  PaymentConfirmed: z.object({
    customerId: z.string(),
    orderId: z.string().nullable(),
    method: z.string(),
    evidenceKind: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
  }),
  /*
   * The one event whose whole purpose is that nothing automatic happens next. It
   * exists so an operator is told, and so a reconciliation surface has something to
   * list; `CLAUDE.md` records the same shape for backup delivery, where folding
   * "unknown" into "retryable" was the defect.
   */
  PaymentOutcomeUnknown: z.object({
    customerId: z.string(),
    orderId: z.string().nullable(),
    method: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
  }),
  /*
   * The two ids and nothing else: no file id (bot-scoped, and what `getFile` takes),
   * no customer caption (customer-supplied text, the Phase 4A hazard above). The
   * consumer re-reads the rows it needs, under its own transaction.
   */
  PaymentReceiptSubmitted: z.object({
    paymentId: z.string(),
    receiptId: z.string(),
  }),
  /*
   * WP18. Ids and closed vocabularies only — no operator note, no provider text. The
   * financial-log consumer re-reads the rows it renders, under its own transaction.
   */
  PaymentFailed: z.object({
    customerId: z.string(),
    orderId: z.string().nullable(),
    method: z.string(),
    /** `REJECTED` (an operator) or `GATEWAY_FAILED` (the provider's inquiry said so). */
    cause: z.enum(['REJECTED', 'GATEWAY_FAILED']),
  }),
  PaymentLateCompletionObserved: z.object({
    customerId: z.string(),
    orderId: z.string().nullable(),
    provider: z.string(),
  }),
  /*
   * R5A item 4. Ids and the closed provider name only: the consumer re-reads the payment, the
   * invoice and the ledger entry. `entryId` names the GATEWAY_LATE_CREDIT entry, so the log's
   * wallet before/after is taken around exactly that entry.
   */
  PaymentLateCredited: z.object({
    customerId: z.string(),
    orderId: z.string().nullable(),
    provider: z.string(),
    entryId: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
    /*
     * R12 F1: WHY the money went to the wallet. `LATE_APPROVAL` is R5A's late credit (behind the
     * route's switch); `RETURNED` is money the provider confirmed for an attempt that could no
     * longer pay its order — the attempt was cancelled, or the order was already paid another
     * way — returned whatever the switch says. Optional: an event written before R12 is a
     * `LATE_APPROVAL`, and an older consumer ignores the field.
     */
    basis: z.enum(['LATE_APPROVAL', 'RETURNED']).optional(),
    /*
     * NEXA-OWNER-BATCH-1 PR-5: what the late approval became. `WALLET` (or absent, on an older
     * event): the credit is where the money stays. `DELIVERED`: the credit paid, in the same
     * transaction, for the order's service (`deliveredOrderId`, the order that settled — the
     * original one, or a fulfilment order tied to this payment when the original had expired).
     * `DELIVERY_FALLBACK`: a delivery was asked for and `fallbackReason` stopped it; the money
     * stays in the wallet. Optional, so an older consumer ignores all three.
     */
    disposition: z.enum(['WALLET', 'DELIVERED', 'DELIVERY_FALLBACK']).optional(),
    deliveredOrderId: z.string().optional(),
    fallbackReason: z.enum(LATE_DELIVERY_FALLBACK_REASONS).optional(),
    /** Who chose: the route's policy (absent), or an operator on the late-completion queue. */
    decidedBy: z.enum(['POLICY', 'OPERATOR']).optional(),
  }),
  /*
   * R9 C1. Ids and closed vocabularies only — never an amount the provider reported, a card
   * number or a holder: the consumer re-reads the invoice and the provider facts it renders.
   */
  GatewayPaymentAttentionRaised: z.object({
    customerId: z.string(),
    orderId: z.string().nullable(),
    provider: z.string(),
    reason: z.enum(['UNDERPAID', 'OVERPAID', 'CREDIT_AMOUNT_MISMATCH']),
  }),
  RefundCompleted: z.object({
    /** Aggregate is the PAYMENT the refund returns money from; this names the refund. */
    refundId: z.string(),
    customerId: z.string(),
    paymentId: z.string(),
    orderId: z.string().nullable(),
    channel: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
  }),
  RefundFailed: z.object({
    /** Aggregate is the PAYMENT the refund returns money from; this names the refund. */
    refundId: z.string(),
    customerId: z.string(),
    paymentId: z.string(),
    orderId: z.string().nullable(),
    channel: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
    /**
     * `OPERATOR_FAILED`, or `SUPERSEDED` by the automatic refund of the same payment.
     *
     * Closed at these two, and read strictly by the previous release's financial log: a
     * third value written by a later release and relayed after a rollback would fail that
     * consumer on every pass. A service refund request's released reservation (WP19) is
     * told by `ServiceRefundRequestResolved` FAILED instead, which that release never routes.
     */
    cause: z.enum(['OPERATOR_FAILED', 'SUPERSEDED']),
  }),
  /*
   * WP19. Aggregate is the SERVICE. Ids only — never the customer's reason or an
   * administrator's words; a consumer re-reads the rows it renders.
   */
  ServiceRefundRequested: z.object({
    requestId: z.string(),
    customerId: z.string(),
    paymentId: z.string(),
  }),
  ServiceRefundRequestResolved: z.object({
    requestId: z.string(),
    customerId: z.string(),
    paymentId: z.string(),
    outcome: z.enum(['COMPLETED', 'REJECTED', 'FAILED']),
  }),
  WalletEntryRecorded: z.object({
    customerId: z.string(),
    entryId: z.string(),
    direction: z.string(),
    reason: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
    referralCommissionOrderId: z.uuid().optional(),
  }),
  ServiceProvisioned: z.object({
    customerId: z.string(),
    orderId: z.string(),
    panelId: z.string(),
    operationId: z.string(),
  }),
  ServiceStateChanged: z.object({
    customerId: z.string(),
    from: z.string(),
    to: z.string(),
  }),
  ServiceSubscriptionRotated: z.object({
    customerId: z.string(),
    /**
     * Round 4 PR-D (Codex review of #301): the operation that changed the link, so the
     * operations log names who asked for THIS change rather than the latest one by the time it
     * runs. Optional: an event written before the field has none, and the log then reads the
     * last link operation completed by the event's own time.
     */
    operationId: z.string().optional(),
  }),
  /*
   * Package F. Aggregate is the SERVICE. The three ids are the whole fact; the
   * `service_ownership_transfers` row carries who asked and when.
   */
  ServiceOwnershipTransferred: z.object({
    serviceId: z.string(),
    fromCustomerId: z.string(),
    toCustomerId: z.string(),
  }),
  /*
   * WP-A6. Aggregate is the SERVICE. `fromLocationKey` is null for a service that had never
   * moved and whose initial location was not recorded on it; the change request row
   * carries the names, the price and who asked.
   */
  ServiceLocationChanged: z.object({
    customerId: z.string(),
    fromLocationKey: z.string().nullable(),
    toLocationKey: z.string(),
  }),
  ProvisioningOutcomeUnknown: z.object({
    serviceId: z.string(),
    panelId: z.string(),
    operationType: z.string(),
    /** The failure kind from the existing provider taxonomy, never a new one. */
    failureKind: z.string(),
  }),
  /*
   * One per redemption row, emitted in the confirming transaction (WP8 P6).
   *
   * `discountId` is the rule, and `code` is null for an `AUTOMATIC` rule, which has none.
   * The shape changed in WP8 from a required `code`; nothing had ever emitted it, so no
   * stored event carries the old one.
   */
  DiscountRedeemed: z.object({
    customerId: z.string(),
    orderId: z.string(),
    discountId: z.string(),
    code: z.string().nullable(),
    amountMinor: z.string(),
    currency: z.string(),
  }),
  CashbackEarned: z.object({
    customerId: z.string(),
    orderId: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
  }),
  /*
   * `dueMinor` is what the refund made owed back; `recoveredMinor` is what the balance
   * could give; `unrecoveredMinor` is the rest, recorded and not collected (P9).
   */
  CashbackReversed: z.object({
    customerId: z.string(),
    orderId: z.string(),
    refundId: z.string(),
    dueMinor: z.string(),
    recoveredMinor: z.string(),
    unrecoveredMinor: z.string(),
    currency: z.string(),
  }),
  ReferralAttributed: z.object({
    referralId: z.string(),
    referrerId: z.string(),
    refereeId: z.string(),
    trigger: z.string(),
  }),
  ReferralRewarded: z.object({
    referrerId: z.string(),
    refereeId: z.string(),
    trigger: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
    // WP9: the order whose delivery earned it. Optional because the event predates any
    // producer and its schema is a contract; every WP9 emission carries it.
    orderId: z.string().optional(),
  }),
  ReferralCommissionReversed: z.object({
    referrerId: z.string(),
    refereeId: z.string(),
    orderId: z.string(),
    refundId: z.string(),
    dueMinor: z.string(),
    recoveredMinor: z.string(),
    unrecoveredMinor: z.string(),
    currency: z.string(),
  }),
  TrialIssued: z.object({
    customerId: z.string(),
    /** Null since R1: a trial is issued from a panel's trial configuration, not a product. */
    productId: z.string().nullable(),
    serviceId: z.string(),
    /** The panel whose trial was taken (R1). Absent on an event written before R1. */
    panelId: z.string().optional(),
  }),
  /*
   * WP-A7. Aggregate is the TICKET. Ids and closed vocabularies only: the text of a
   * message is the customer's or an administrator's words, and it is on its row.
   */
  TicketOpened: z.object({
    ticketId: z.string(),
    customerId: z.string(),
    categoryId: z.string(),
    messageId: z.string(),
  }),
  ResellerRequestSubmitted: z.object({ requestId: z.string(), customerId: z.string() }),
  ResellerRequestMessagePosted: z.object({
    requestId: z.string(),
    messageId: z.string(),
    senderType: z.enum(['CUSTOMER', 'ADMIN']),
  }),
  ResellerRequestDecided: z.object({
    requestId: z.string(),
    customerId: z.string(),
    status: z.enum(['APPROVED', 'REJECTED']),
    tierId: z.string().nullable(),
  }),
  TicketMessagePosted: z.object({
    ticketId: z.string(),
    messageId: z.string(),
    senderType: z.enum(['CUSTOMER', 'ADMIN', 'AI']),
  }),
  TicketStatusChanged: z.object({
    ticketId: z.string(),
    from: z.string(),
    to: z.string(),
  }),
  TicketAssigned: z.object({
    ticketId: z.string(),
    from: z.string().nullable(),
    to: z.string().nullable(),
  }),
  BroadcastStateChanged: z.object({
    broadcastId: z.string(),
    from: z.string(),
    to: z.string(),
    recipients: z.number().int().nonnegative().nullable(),
  }),
  BulkOperationStateChanged: z.object({
    operationId: z.string(),
    kind: z.string(),
    from: z.string().nullable(),
    to: z.string(),
    items: z.number().int().nonnegative(),
  }),
  CustomerDirectMessageQueued: z.object({
    messageId: z.string(),
    customerId: z.string(),
    contentKind: z.enum(['TEXT', 'PHOTO', 'DOCUMENT']),
  }),
  IncidentStateChanged: z.object({
    incidentId: z.string(),
    kind: z.enum(['INCIDENT', 'MAINTENANCE']),
    from: z.string().nullable(),
    to: z.string(),
  }),
  LegacyImportReviewStateChanged: z.object({
    legacyTable: z.string(),
    reasonCode: z.string(),
    from: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']),
    to: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']),
    resolutionCode: z.string().nullable(),
  }),
  /*
   * Migration P6 (`docs/migration-p6-service-adoption.md`). Aggregate is the SERVICE. Not a
   * sale and not `ServiceProvisioned`: nothing was provisioned, the account already existed.
   */
  ServiceAdopted: z.object({
    customerId: z.string(),
    orderId: z.string(),
    panelId: z.string(),
    state: z.string(),
  }),
  /** Aggregate is the SERVICE. Not a sale and not `ServiceProvisioned`, for the same reason. */
  ServiceAttached: z.object({
    customerId: z.string(),
    orderId: z.string(),
    panelId: z.string(),
    state: z.string(),
  }),
  /*
   * Round 4 PR-D (log L20). Aggregate is the CUSTOMER. `change` is the closed reading of the
   * two rows: `PROMOTED` (registered), `TIER_CHANGED`, `SUSPENDED` (an ordinary customer
   * again) and `REACTIVATED`. The tiers are named, never priced.
   */
  ResellerStandingChanged: z.object({
    customerId: z.string(),
    change: z.enum(['PROMOTED', 'TIER_CHANGED', 'SUSPENDED', 'REACTIVATED']),
    fromStatus: z.string().nullable(),
    toStatus: z.string(),
    fromTierName: z.string().nullable(),
    toTierName: z.string(),
  }),
  /*
   * R10 D4. Aggregate is the BATCH. `expiresAt` is ISO-8601 UTC; the code values are absent
   * by design — the payload is relayed and logged, and a code is a bearer instrument.
   */
  DigitalInventoryIngested: z.object({ variantId: z.uuid(), count: z.number().int().positive() }),
  DigitalInventoryRevealed: z.object({ allocationId: z.uuid() }),
  GiftCardBatchCreated: z.object({
    batchId: z.string(),
    count: z.number().int().positive(),
    amountMinor: z.string(),
    currency: z.string(),
    expiresAt: z.string(),
  }),
  /** Aggregate is the redeemer's WALLET. `entryId` is the GIFT_CARD_REDEMPTION credit. */
  GiftCardRedeemed: z.object({
    batchId: z.string(),
    codeId: z.string(),
    customerId: z.string(),
    entryId: z.string(),
    amountMinor: z.string(),
    currency: z.string(),
  }),
  GiftCardBatchReactivated: z.object({
    batchId: z.string(),
    codesReactivated: z.number().int().positive(),
  }),
  /** Aggregate is the BATCH. `codesDisabled` counts the unredeemed codes it stopped. */
  GiftCardBatchDisabled: z.object({
    batchId: z.string(),
    codesDisabled: z.number().int().nonnegative(),
  }),
  /*
   * Round 10, D1. `consentedTotalMinor`/`currency` are the renewal total the customer agreed
   * to when switching it on (null when switched off). `source` is the customer's surface. A
   * transfer of the service also clears the consent, in the reassigning statement's
   * transaction; that fact is `ServiceOwnershipTransferred`, not a second event.
   */
  ServiceAutoRenewChanged: z.object({
    serviceId: z.string(),
    customerId: z.string(),
    enabled: z.boolean(),
    consentedTotalMinor: z.string().nullable(),
    currency: z.string().nullable(),
    /** PR-5: `RESELLER_WEB` is the reseller web panel's per-service switch. */
    source: z.enum(['TELEGRAM', 'MINI_APP', 'RESELLER_WEB']),
    /** PR-5 (OQ-R10-D1-01): an imported service's chosen plan; absent or null otherwise. */
    renewProductId: z.string().nullable().optional(),
  }),
  /*
   * Round 10, D1: one period's outcome. `orderId` is the renewal order when one was paid
   * (`RENEWED`), else null; `refusal` names why a `REFUSED` period was not renewed.
   */
  ServiceAutoRenewRunSettled: z.object({
    serviceId: z.string(),
    customerId: z.string(),
    runId: z.string(),
    outcome: z.enum(['RENEWED', 'FUNDS_SHORT', 'REFUSED']),
    refusal: z.enum(['PRICE_ROSE', 'CONSENT_WITHDRAWN', 'NOT_RENEWABLE']).nullable(),
    orderId: z.string().nullable(),
  }),
  ServiceAutoDeleteScheduled: z.object({
    serviceId: z.string(),
    customerId: z.string(),
    runId: z.string(),
    cause: z.enum(['TRAFFIC', 'TIME', 'SUSPENDED']),
    days: z.number().int(),
    warned: z.boolean(),
    deleteAfter: z.string(),
  }),
  ServiceAutoDeletePlanned: z.object({
    serviceId: z.string(),
    customerId: z.string(),
    runId: z.string(),
    cause: z.enum(['TRAFFIC', 'TIME', 'SUSPENDED']),
    days: z.number().int(),
    operationId: z.string(),
    reason: z.literal('AUTO_DELETE'),
  }),
  HostedBotStateChanged: z.object({
    hostedTenantId: z.string(),
    action: z.enum(['SUSPEND', 'ACTIVATE', 'DELETE', 'PURGE', 'EXPIRE']),
    from: z.string(),
    to: z.string(),
    /** The tenant row's status before and after: what actually stops the bot. */
    tenantStatusFrom: z.string(),
    tenantStatusTo: z.string(),
  }),
  HostedBotExpiryChanged: z.object({
    hostedTenantId: z.string(),
    from: z.string().nullable(),
    to: z.string().nullable(),
  }),
  HostedBotSetupStepChanged: z.object({
    hostedTenantId: z.string(),
    step: z.enum(['TOKEN', 'DOMAIN', 'SSL', 'WEBHOOK', 'LINK']),
    outcome: z.enum(['DONE', 'FAILED']),
    /** The closed error code of a failed step; null when it succeeded. */
    errorCode: z.string().nullable(),
  }),
  HostedBotOwnerActivated: z.object({
    hostedTenantId: z.string(),
    ownerAdminId: z.string(),
  }),
} as const satisfies Record<EventType, z.ZodType>;

export type EventPayload<T extends EventType> = z.infer<(typeof EVENT_PAYLOAD_SCHEMAS)[T]>;

/**
 * The publishing port. Application services depend on this; the persistence
 * layer implements it by writing outbox rows in the caller's transaction.
 */
export interface EventPublisher {
  publish<T extends EventType>(event: {
    eventType: T;
    aggregateType: AggregateType;
    aggregateId: string;
    payload: EventPayload<T>;
  }): Promise<void>;
}
