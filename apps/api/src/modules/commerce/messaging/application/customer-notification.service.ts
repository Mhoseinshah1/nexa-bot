import { RECOVERY_NOTIFICATIONS, recoveryKindOf } from '../../growth/application/ports.js';
import type { FeatureFlagKey, Money } from '@nexa/contracts';
import {
  CUSTOMER_NOTIFICATION_BACKOFF_MS,
  CUSTOMER_NOTIFICATION_KINDS,
  CUSTOMER_NOTIFICATION_MAX_ATTEMPTS,
  CUSTOMER_NOTIFICATION_AUTOMATED,
  CUSTOMER_NOTIFICATION_PRECONDITIONS,
  CUSTOMER_NOTIFICATION_QUIET_HOURS,
  CUSTOMER_NOTIFICATION_TEMPLATES,
  CUSTOMER_NOTIFICATION_TEXT_NOT_STORED,
  SERVICE_REMINDER_NOTIFICATION_KINDS,
  templateDefinition,
  type BotInstanceId,
  type Clock,
  type CustomerNotificationKind,
  type TelegramWizardStep,
  type TemplateKey,
  type TemplateValues,
  type TicketAttachmentKind,
  type TicketReplyFileMimeType,
  type TenantContext,
  type UserId,
  type UnitOfWork,
} from '@nexa/contracts';
import { databaseFailureKind } from '../../../../infrastructure/logging/database-failure.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { diagnosticError } from '../../../../infrastructure/redaction.js';
import type {
  CustomerButton,
  CustomerMessenger,
  CustomerNotificationRecord,
  CustomerNotificationRepository,
  CustomerSendResult,
  GatewayTerminalEdit,
} from './ports.js';
import {
  ORDER_END_ANSWER_STEPS,
  type OrderScreenReadiness,
  type OrderScreenWait,
} from './order-screen-answer.js';
import {
  ORDER_END_STATES,
  type OrderEndScreen,
  type OrderReorderTarget,
} from './order-end-screen.js';
import type { ServiceReminderSnapshotReader } from '../../provisioning/application/service-reminder.ports.js';
import {
  REMINDER_KIND_FLAGS,
  decideReminderBurst,
  reminderAllowance,
  reminderBurstEvent,
  reminderRaisesSince,
  rollReminderWindow,
  type ReminderRateDeps,
} from './reminder-rate.js';
import { notificationCentreText } from './notification-centre-text.js';
import {
  CUSTOMER_NOTIFICATION_LATENCY_WARN_MS,
  notificationLatency,
  notificationLatencyIsSlow,
} from './notification-latency.js';

/**
 * Whether a kind's fact is still true, asked of the subject itself.
 *
 * A NARROW port, for the reason `CustomerContactReader` gives: handing the dispatcher a
 * service repository would also hand a background loop everything else on it. This can
 * answer one question and take no action.
 *
 * Only the kinds with `CUSTOMER_NOTIFICATION_PRECONDITIONS[kind] === true` are ever
 * asked. A kind marked `false` is a terminal fact and asking would be a read that can
 * only agree.
 */
export interface NotificationSubjectReader {
  deletionWarningDisposition?(
    scope: TenantContext,
    subjectId: string,
  ): Promise<'SEND' | 'DISABLED' | 'STALE'>;

  stillHolds(
    scope: TenantContext,
    kind: CustomerNotificationKind,
    subjectId: string,
    /**
     * The dispatcher's clock, for the kinds whose fact is about a deadline (WP-A9): "one
     * day left" stops holding once the deadline passes, and "pay within ten minutes" once
     * the payment window closes. From the `Clock` port, never the database's own `now()`.
     */
    now: Date,
  ): Promise<boolean>;

  /**
   * The queued, unsent notifications whose fact has lapsed by `now`, found WITHOUT the
   * claim — oldest first, at most `limit`.
   *
   * `stillHolds` is asked only of a row `claimDue` hands out, and `claimDue` never hands out
   * a row whose customer is not ACTIVE. A precondition that lapses by the clock alone —
   * a direct message older than `DIRECT_MESSAGE_STALE_AFTER_MS` — would then never be
   * evaluated for a customer who stays blocked, and the operator would see QUEUED for
   * ever instead of EXPIRED (Codex review of PR #153). This answers the same rule for
   * those rows; it must agree with `stillHolds` and never name a row `stillHolds` would
   * keep. Only kinds whose lapse is a matter of time answer here. Optional: a reader
   * without it leaves every row to the claim, as before.
   */
  lapsedSubjects?(
    scope: TenantContext,
    now: Date,
    limit: number,
  ): Promise<readonly { readonly kind: CustomerNotificationKind; readonly subjectId: string }[]>;
}

/**
 * A tenant's quiet window, resolved for one pass (HF-A9).
 *
 * `quietUntil` answers, for an instant, when the window holding it ends — or `null` when
 * the instant is not inside it. An OBJECT resolved once per pass and asked per row, so a
 * pass reads the flag, the two settings and the tenant's timezone once, and a pass that runs
 * across the window's edge still answers each row by the clock at that row.
 *
 * The wall-clock arithmetic is behind this port because it is ICU's and lives beside the
 * report calendar in infrastructure; the dispatcher only ever holds an instant.
 */
export interface QuietHoursSchedule {
  quietUntil(at: Date): Date | null;
}

/** Resolves the quiet window for a pass: `null` when quiet hours are off. */
export interface QuietHoursReader {
  scheduleFor(scope: TenantContext): Promise<QuietHoursSchedule | null>;
}

/** How long a claimed row is held before another pass may take it. */
export const NOTIFICATION_LEASE_MS =
  CUSTOMER_NOTIFICATION_BACKOFF_MS * CUSTOMER_NOTIFICATION_MAX_ATTEMPTS;

/** What one pass did. Counted rather than returned, so nothing downstream re-sends. */
export interface NotificationSweepReport {
  readonly claimed: number;
  readonly delivered: number;
  /** Refused, attempts not yet spent. Still queued. */
  readonly pending: number;
  /** Refused for the last time. Needs a person. */
  readonly failed: number;
  /** Telegram may have it. Never retried automatically. */
  readonly unconfirmed: number;
  /** The precondition said the fact had stopped being true. Nothing was sent. */
  readonly superseded: number;
  /** Telegram asked us to slow down. No attempt spent, back on the queue. */
  readonly rateLimited: number;
  /**
   * Claimed, and the kind is one THIS build cannot render. Deferred, never spent.
   *
   * A row a NEWER release produced. `customer_notifications.kind` is pinned by a CHECK
   * built from the contract, so widening it is write-compatible — and it is not READER
   * compatible: an older dispatcher indexing `CUSTOMER_NOTIFICATION_TEMPLATES` with a
   * kind it has never heard of gets `undefined`, and before this it had already stamped
   * `send_started_at`, so the throw left a row the reaper resolved `UNCONFIRMED` — lost
   * for ever, with no Telegram request ever made.
   *
   * That is the rolling-update and the ROLLBACK window, and rollback is the one that
   * matters: `botctl rollback` never restores the database, so rows a newer release
   * wrote outlive it. Deferring leaves the row exactly where a replica that DOES know
   * the kind will find it. Found by the Codex review of PR #32.
   */
  readonly unsupported: number;
  /**
   * Claimed, then found to belong to a customer an operator had just blocked.
   *
   * Back on the queue with no attempt spent, NOT failed: `claimDue` excludes a blocked
   * customer at the query, so a row that reached the send only because the block
   * committed mid-claim must end up where the query would have left it. A block may be
   * reversed, and a terminal `FAILED` could not be.
   */
  readonly blocked: number;
  /** Claimed, then found to belong to a customer with no reachable chat at all. */
  readonly unreachable: number;
  /**
   * HF-A9: a reminder claimed inside the tenant's quiet window, put back on the queue until
   * the window ends. No attempt spent, nothing sent, no row written — the same row waits.
   */
  readonly quietHours: number;
  /**
   * HF-A9: reminders an earlier pass held that the CURRENT schedule releases sooner — the
   * window was shortened or quiet hours were switched off. Brought forward before the claim.
   */
  readonly quietReleased: number;
  /**
   * FIX-08: an order outcome whose payment message another writer touched within the settle
   * window, put back until it settles so the outcome can be edited onto it. No attempt spent,
   * no stamp. Present only when non-zero, so a report from before FIX-08 reads the same.
   */
  readonly screenSettling?: number;
  /** The send threw. The lease stands and the row comes back later. */
  readonly errored: number;
  /**
   * Sent, and the outcome could not be recorded because the row had moved.
   *
   * Its own count rather than part of `delivered`, because the two are different facts
   * and only this one can produce a second message to the same customer.
   */
  readonly lost: number;
}

/** A file a notification carries (HF-A7): support's, sent by bytes. */
export interface NotificationFile {
  readonly kind: TicketAttachmentKind;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mimeType: TicketReplyFileMimeType;
}

/** The ledger reasons a payment's credit sentence can name. */
export type PaymentCreditReason =
  'TOPUP_RECEIPT' | 'TOPUP_GATEWAY' | 'CASHBACK_TOPUP' | 'RECEIPT_CREDIT' | 'GATEWAY_LATE_CREDIT';

/**
 * The three kinds whose subject is a PAYMENT and whose sentence names what it credited
 * (Payment File 02 §18), and the ledger entry each one reads. A kind is here or it
 * renders with no figure, and each maps to exactly one reason: a top-up's sentence must
 * never be able to read its gift, nor a receipt credit a top-up's principal.
 */
export const PAYMENT_CREDIT_FIGURES: Readonly<
  Partial<Record<CustomerNotificationKind, readonly PaymentCreditReason[]>>
> = {
  /*
   * A top-up's principal, whichever rail funded it: a reviewed transfer credits
   * `TOPUP_RECEIPT` and an external gateway `TOPUP_GATEWAY` (WP11A). A payment has one
   * method, so exactly one of the two exists for it — never its gift, never a receipt credit.
   */
  WALLET_TOPUP_CREDITED: ['TOPUP_RECEIPT', 'TOPUP_GATEWAY'],
  WALLET_TOPUP_GIFT_CREDITED: ['CASHBACK_TOPUP'],
  RECEIPT_CREDITED_TO_WALLET: ['RECEIPT_CREDIT'],
  // R5A item 4: a gateway's late approval, credited once under `<paymentId>:late-credit`.
  GATEWAY_LATE_PAYMENT_CREDITED: ['GATEWAY_LATE_CREDIT'],
};

/**
 * B14: the wallet-credit success messages, which end with the payment's tracking code
 * (`{reference}`, two blank lines below the sentence). Asked for on the approved receipt,
 * and deliberately not limited to it: `WALLET_TOPUP_CREDITED` is the one top-up credit
 * sentence for EVERY rail — a reviewed card-to-card receipt and an external gateway's
 * confirmation (`PaymentService`'s generic confirm path) alike — so a gateway top-up quotes
 * its reference too, the same code the Web payment search finds. `RECEIPT_CREDITED_TO_WALLET`
 * is the reviewer crediting a receipt instead. The gift's sentence is a second message of
 * the same payment and does not repeat it.
 */
const PAYMENT_TRACKED_KINDS: ReadonlySet<CustomerNotificationKind> = new Set([
  'WALLET_TOPUP_CREDITED',
  'RECEIPT_CREDITED_TO_WALLET',
  'GATEWAY_LATE_PAYMENT_CREDITED',
]);

/**
 * The six kinds whose message carries figures, as a set, derived from the contract.
 *
 * Derived rather than listed, so a seventh reminder kind is covered the moment it is
 * added to `SERVICE_REMINDER_NOTIFICATION_KINDS` — and a kind removed from there stops
 * asking for a snapshot that no longer exists, instead of failing every send.
 */
const REMINDER_NOTIFICATION_KINDS = new Set<string>(
  Object.values(SERVICE_REMINDER_NOTIFICATION_KINDS),
);

/** HF-A9: the kinds quiet hours hold, from the contract's own table. */
const QUIET_KINDS: readonly CustomerNotificationKind[] = CUSTOMER_NOTIFICATION_KINDS.filter(
  (kind) => CUSTOMER_NOTIFICATION_QUIET_HOURS[kind],
);

/** WP-A9: the reminders whose values come from `reminderFacts` rather than a snapshot. */
const ACCOUNT_REMINDER_KINDS = new Set<string>([
  'WALLET_LOW_BALANCE',
  // The step row names the product, the days left and the end.
  'DIGITAL_SUBSCRIPTION_ENDING',
  'DIGITAL_SUBSCRIPTION_ENDED',
  'PAYMENT_PENDING_REMINDER',
  'ORDER_PENDING_REMINDER',
  // Round N R2: the reseller monthly minimum, read from its notice row the same way.
  'RESELLER_MINIMUM_REMINDER',
  'RESELLER_MINIMUM_ACHIEVED',
  // PR-5: the reseller's daily digest and sales report, read from the day's report row.
  'RESELLER_WEB_EXPIRING_DIGEST',
  'RESELLER_WEB_DAILY_SALES',
  // W10: the order a recovery message is about.
  ...Object.values(RECOVERY_NOTIFICATIONS),
]);

export interface CustomerNotificationDeps {
  readonly notifications: CustomerNotificationRepository;
  readonly contacts: {
    contactFor(
      scope: TenantContext,
      customerId: CustomerNotificationRecord['customerId'],
      tx?: unknown,
    ): Promise<
      | { readonly kind: 'CONTACT'; readonly contact: { readonly chatId: string } }
      | { readonly kind: 'BLOCKED' }
      | { readonly kind: 'NONE' }
    >;
  };
  readonly subjects: NotificationSubjectReader;
  readonly messenger: CustomerMessenger;
  /** Share a confirmed Telegram rate limit with the lower-priority broadcast worker. */
  readonly holdBroadcasts?: (
    scope: TenantContext,
    botInstanceId: BotInstanceId,
    retryAfterMs: number,
    at: Date,
  ) => Promise<void>;
  /**
   * The frozen figures a reminder renders, read back by id.
   *
   * The only kinds that use it are the six reminders, and they are also the only kinds
   * whose message carries numbers. Everything else in this lane is a fact with no
   * parameters, which is why `values` was an empty object until now.
   */
  readonly reminderSnapshots: ServiceReminderSnapshotReader;
  /**
   * What an order's automatic refund actually put back, read off the ledger.
   *
   * A READER, not a payload. ADR 0030 §1 refuses a producer-supplied payload and
   * this is not one: the producer passed a kind and an order id, and both figures
   * are derived from the append-only entries that id names — exactly as
   * `reminderSnapshots` above derives its figures from the row its subject id
   * names.
   */
  readonly refundFigures: {
    refundedForOrder: (
      scope: TenantContext,
      orderId: string,
    ) => Promise<{ readonly amount: Money; readonly balanceAfter: Money } | null>;
  };
  /**
   * WP19: the values a service refund request's notification renders — the credited amount
   * and the removed service, or the rejection's reason — read from the request row the
   * notification names. `null` when the row does not (yet) state the fact.
   */
  readonly serviceRefunds?: {
    notificationValues(
      scope: TenantContext,
      kind: string,
      requestId: string,
    ): Promise<Record<string, unknown> | null>;
  };
  /**
   * What one payment's credit put on the wallet, read off the ledger (Payment File 02
   * §18). `refundFigures`' shape for the three kinds whose subject is a PAYMENT: the
   * principal of a top-up, its gift, and a reviewer's receipt credit. A reader, not a
   * payload (ADR 0030 §1).
   */
  /**
   * Why an administrator rejected a transfer, read from the payment the notification names
   * (File 01 §7). A reader, not a payload — ADR 0030 §1 — the same shape as the refund and
   * credit figures. Null for a rejection recorded before the reason was mandatory.
   */
  readonly rejectionReasons: {
    rejectionReasonFor: (scope: TenantContext, paymentId: string) => Promise<string | null>;
  };
  readonly paymentCredits: {
    creditedForPayment: (
      scope: TenantContext,
      paymentId: string,
      reasons: readonly PaymentCreditReason[],
    ) => Promise<Money | null>;
  };
  /**
   * R5A item 4: the customer's wallet balance NOW, derived from the ledger, for the one credit
   * sentence that names it («موجودی فعلی»). A reader, not a payload (ADR 0030 §1). Absent, that
   * sentence cannot state its figure and is not sent — silence beats an invented balance.
   */
  readonly walletBalances?: {
    balanceNow: (
      scope: TenantContext,
      customerId: CustomerNotificationRecord['customerId'],
      currency: Money['currency'],
    ) => Promise<Money>;
  };
  /**
   * B14: the tracking code a wallet-credit message ends with (an approved receipt, a
   * gateway top-up, a receipt credited to the wallet) — the payment's own
   * stable `payments.reference`, read at send time from the payment the notification names.
   * A reader, not a payload (ADR 0030 §1), the same shape as `drizzle-renewal-facts.reader`'s
   * `{reference}`: a replayed or re-dispatched notification reads the same row and renders
   * the same code. Absent, the line is simply not drawn.
   */
  readonly editGatewayTerminal?: (
    scope: TenantContext,
    paymentId: string,
  ) => Promise<GatewayTerminalEdit | null>;
  readonly paymentReferences?: {
    trackingCodeFor: (scope: TenantContext, paymentId: string) => Promise<string | null>;
    latestMethodForOrder?: (scope: TenantContext, orderId: string) => Promise<string | null>;
    /**
     * R12 F3 item 1: the order a payment pays for (null for a top-up), read at send time so a
     * payment notice's button can open that order's payment methods. Absent, no such button.
     */
    orderIdFor?: (
      scope: TenantContext,
      paymentId: string,
    ) => Promise<{ readonly orderId: string | null; readonly method?: string } | null>;
  };
  /**
   * Round 11, B1: renders a delivered message once more, for the mini app's notification
   * centre — the tenant's template for the key, with the values this send used. The result is
   * stored with the `DELIVERED` outcome and is the only copy of the words the centre shows.
   * Absent, nothing is stored and the centre has nothing to list. A failure never costs the
   * delivery its record (see `renderedTextFor`).
   */
  readonly centreText?: {
    render(scope: TenantContext, key: TemplateKey, values: TemplateValues): Promise<string>;
  };
  /**
   * Package F: what `SERVICE_TRANSFER_RECEIVED` renders — the service's name, location and
   * what is left of it — read at send time from the transfer row the notification names,
   * and the service that transfer moved. A reader, not a payload (ADR 0030 §1). Null when
   * the row or the service cannot be read.
   */
  /**
   * WP-A9: what the wallet low-balance alert and the two pending-payment reminders render —
   * read at send time from the alert, the payment or the order the notification names. A
   * reader, not a payload (ADR 0030 §1). `null` means the subject is gone, and nothing is
   * sent. Absent, those three kinds render nothing and are not sent.
   */
  readonly reminderFacts?: {
    digitalRecovery?(scope: TenantContext, subjectId: string): Promise<boolean>;
    valuesFor(
      scope: TenantContext,
      kind: CustomerNotificationKind,
      subjectId: string,
      now: Date,
    ): Promise<TemplateValues | null>;
  };
  readonly serviceTransfers?: {
    notificationFacts(
      scope: TenantContext,
      transferId: string,
    ): Promise<{ readonly values: TemplateValues; readonly serviceId: string } | null>;
  };
  /**
   * Round 10, D1: what the two automatic-renewal notices render — the service's account name,
   * the quoted (and for a price change, the consented) total and the deadline — read at send
   * time from the run row the notification names (ADR 0030 §1). Null when the run does not
   * state the kind's fact, which sends nothing.
   */
  readonly autoRenew?: {
    noticeFacts(
      scope: TenantContext,
      kind: CustomerNotificationKind,
      runId: string,
    ): Promise<{ readonly values: TemplateValues; readonly serviceId: string } | null>;
  };
  /**
   * PR-3: what the automatic-deletion warning renders, read at send time from the run row the
   * notification names (ADR 0030 §1). Null sends nothing.
   */
  readonly autoDelete?: {
    noticeFacts(
      scope: TenantContext,
      runId: string,
    ): Promise<{ readonly values: TemplateValues; readonly serviceId: string } | null>;
  };
  /**
   * The inline buttons a kind carries, derived from what its subject names — never stored,
   * so the lane still carries no payload. Supplied by the composition root, because the
   * callback vocabulary is the Telegram surface's and this application service must not
   * import it. Absent, or an empty list, means no keyboard.
   */
  readonly buttonsFor?: (
    kind: CustomerNotificationKind,
    subject: {
      readonly serviceId?: string;
      readonly ticketId?: string;
      /** PR-2: the PENDING reseller request an operator's message is about. */
      readonly resellerRequestId?: string;
      /** R11 A11: where an ended order's «🔁 سفارش دوباره» leads. */
      readonly reorder?: OrderReorderTarget;
      /** R12 F3 item 1: the order a pending-order reminder is about. */
      readonly orderId?: string;
      readonly digitalRecovery?: boolean;
      /**
       * R12 F3 item 1: the payment a payment notice is about, with the order it pays for —
       * null for a wallet top-up, whose way on is the top-up menu.
       */
      readonly payment?: { readonly orderId: string | null; readonly paymentId?: string };
    },
  ) => readonly CustomerButton[];
  /**
   * R11 A11: what an ended order's screen renders (`ORDER_EXPIRED`, `ORDER_CANCELLED`) — the
   * order's summary and where re-ordering leads, read at send time from the ORDER the row
   * names (`orderEndScreen`), with the order's state, which must be the ending the kind
   * states. A reader, not a payload (ADR 0030 §1). Absent, or null (no such order), sends
   * nothing.
   */
  readonly orderEnds?: {
    screenFor(
      scope: TenantContext,
      orderId: string,
    ): Promise<{ readonly state: string; readonly screen: OrderEndScreen } | null>;
  };
  /**
   * WP-A7: what `TICKET_REPLY` renders — the ticket's number and category and support's
   * reply, read at send time from the MESSAGE ROW the notification names, and the ticket
   * the one button opens. A reader, not a payload (ADR 0030 §1). Null when the row is not
   * a reply, which sends nothing.
   */
  readonly tickets?: {
    canStampReplyNotification?(
      scope: TenantContext,
      messageId: string,
      tx: TransactionScope,
    ): Promise<boolean>;
    notificationFacts(
      scope: TenantContext,
      messageId: string,
    ): Promise<{
      readonly values: TemplateValues;
      readonly ticketId: string;
      /** Phase 4 PR-4: the template of an AI answer (labelled as the assistant's); else the kind's. */
      readonly templateKey?: TemplateKey;
    } | null>;
    /**
     * HF-A7: what `TICKET_REPLY_ATTACHMENT` sends — support's file and its caption's values,
     * read at send time from the file row the MESSAGE id names. A reader, not a payload.
     * Null when there is nothing to send (no file, or its bytes already cleared).
     */
    attachmentFacts(
      scope: TenantContext,
      messageId: string,
    ): Promise<{
      readonly values: TemplateValues;
      readonly ticketId: string;
      readonly file: NotificationFile;
    } | null>;
    /**
     * HF-A7: Telegram accepted the file — stamp its handle and clear the staged bytes, in
     * the transaction that records the delivery.
     */
    attachmentDelivered(
      scope: TenantContext,
      messageId: string,
      file: { readonly fileId: string; readonly fileUniqueId: string },
      at: Date,
      tx: TransactionScope,
    ): Promise<boolean>;
  };
  /**
   * HF-A9: the tenant's quiet window. Asked once per pass; a reminder kind
   * (`CUSTOMER_NOTIFICATION_QUIET_HOURS`) claimed inside it is deferred to its end. Absent
   * means no quiet hours at all, which is what every kind had before.
   */
  readonly quietHours?: QuietHoursReader;
  /**
   * R5A-2 item 5: whether the owner's emergency switch is on for this tenant. Read per row of
   * an automated kind, never cached. Absent means the switch does not exist in this build.
   */
  readonly automatedPaused?: (scope: TenantContext) => Promise<boolean>;
  /**
   * R2 (v0.3.5 real-test item 11): what `SERVICE_RENEWED` renders — the renewed account, the
   * duration bought, the new expiry and the payment's tracking code — read at send time from
   * the RENEW operation the notification names, and the service its one button opens. A
   * reader, not a payload (ADR 0030 §1). Null when the operation is not a succeeded renewal,
   * which sends nothing. Absent, the kind renders nothing and is not sent.
   */
  readonly renewals?: {
    notificationFacts(
      scope: TenantContext,
      operationId: string,
    ): Promise<{
      readonly values: TemplateValues;
      readonly serviceId: string;
      readonly orderId: string | null;
    } | null>;
    /**
     * FIX-08: the order a SUCCEEDED paid action was BOUGHT by — an `ADD_TRAFFIC`, `ADD_TIME`,
     * `ADD_DEVICES` or `CHANGE_LOCATION` operation whose order's purpose is that same action
     * (`PURCHASED_AS`) — so its `SERVICE_ACTION_SUCCEEDED` is answered on that order's payment
     * message. Null for anything else: a SUSPEND carries the order that CREATED its service,
     * and is never answered on that order's screen.
     */
    purchasedOrderFor?(scope: TenantContext, operationId: string): Promise<string | null>;
    /**
     * R5C-1 item 4: what the receipt of a PAID extra-traffic / extra-time package renders
     * (`SERVICE_TRAFFIC_ADDED` / `SERVICE_TIME_ADDED`) — the package, its price, the wallet
     * balance before and after or the payment's tracking code, the account, the new total
     * traffic or expiry and the order's code — read at send time from the operation. A reader,
     * not a payload (ADR 0030 §1). Null unless the operation is a SUCCEEDED purchase of that
     * very kind (`PURCHASED_AS`), which sends nothing.
     */
    addonReceiptFacts?(
      scope: TenantContext,
      operationId: string,
    ): Promise<{
      readonly kind: 'ADD_TRAFFIC' | 'ADD_TIME';
      readonly values: TemplateValues;
      readonly serviceId: string;
      readonly orderId: string;
    } | null>;
  };
  /**
   * The order's payment screens (R2 item 11; FIX-08).
   *
   * `close` takes the buttons off every open screen of the order — the lane's behaviour
   * before FIX-08, and still its fallback. `readiness` and `answer` are FIX-08's
   * edit-in-place (`order-screen-answer.ts`): asked BEFORE the stamp whether the outcome can
   * be put on the order's payment message (or must wait for another writer to finish with
   * it), and AFTER the stamp to edit it there. `answer` returning null means it did not
   * answer, and the lane closes the screens and sends, exactly as before; `WAIT` means
   * another writer took the message after the first check, nothing was sent, and the row is
   * put back like the first check's `WAIT`.
   */
  readonly orderScreens?: {
    close(scope: TenantContext, orderId: string): Promise<void>;
    readiness?(
      scope: TenantContext,
      orderId: string,
      destination: { readonly chatId: string; readonly botInstanceId: BotInstanceId },
      /** R11 A11: the screens that may be answered on, when not the default set. */
      steps?: readonly TelegramWizardStep[],
    ): Promise<OrderScreenReadiness>;
    answer?(
      scope: TenantContext,
      orderId: string,
      destination: { readonly chatId: string; readonly botInstanceId: BotInstanceId },
      content: {
        readonly templateKey: TemplateKey;
        readonly values: TemplateValues;
        readonly buttons: readonly CustomerButton[];
      },
      steps?: readonly TelegramWizardStep[],
    ): Promise<CustomerSendResult | OrderScreenWait | null>;
  };
  readonly referralCommission?: (
    scope: TenantContext,
    customerId: UserId,
    orderId: string,
  ) => Promise<{ purchase: Money; percent: number; amount: Money; balance: Money } | null>;
  /**
   * R4 A5: what `WALLET_ADMIN_CREDITED` / `WALLET_ADMIN_DEBITED` render, read at send time from
   * the ledger entry the notification names — a reader, not a payload (ADR 0030 §1). Null when
   * the entry is not an ADMIN_CREDIT or ADMIN_DEBIT. Absent, both kinds send nothing.
   */
  readonly adminAdjustments?: {
    adminAdjustmentFor(
      scope: TenantContext,
      entryId: string,
    ): Promise<{
      readonly direction: 'CREDIT' | 'DEBIT';
      readonly amount: Money;
      readonly balanceAfter: Money;
      /** The note, only when the operator chose to show it; else null. */
      readonly shownNote: string | null;
    } | null>;
  };
  /**
   * Round N (B2): what `WALLET_MASS_CREDITED` and `SERVICE_GIFT_APPLIED` render, read at send
   * time from the bulk item the notification names — the credited ledger entry, or the grant
   * and the service. A reader, not a payload (ADR 0030 §1). Null when the item does not state
   * an effect that happened, which sends nothing. Absent, both kinds render nothing.
   */
  readonly massActions?: {
    notificationValues(
      scope: TenantContext,
      kind: 'WALLET_MASS_CREDITED' | 'SERVICE_GIFT_APPLIED',
      itemId: string,
    ): Promise<TemplateValues | null>;
  };
  /**
   * Phase A2: what `DIRECT_MESSAGE` and `DIRECT_MESSAGE_MEDIA` send — the operator's text,
   * or the file and its caption — read at send time from the MESSAGE ROW the notification
   * names, exactly as `tickets` reads a reply. A reader, not a payload (ADR 0030 §1). Null
   * when the row is not the kind's (or a file's bytes are already cleared), which sends
   * nothing. Absent, both kinds render nothing and are not sent.
   */
  readonly directMessages?: {
    notificationFacts(
      scope: TenantContext,
      kind: 'DIRECT_MESSAGE' | 'DIRECT_MESSAGE_MEDIA',
      messageId: string,
    ): Promise<{ readonly values: TemplateValues; readonly file?: NotificationFile } | null>;
    /** Telegram took the file: stamp its handle and clear the bytes, in the record's tx. */
    fileDelivered(
      scope: TenantContext,
      messageId: string,
      file: { readonly fileId: string; readonly fileUniqueId: string },
      at: Date,
      tx: TransactionScope,
    ): Promise<boolean>;
  };
  /**
   * PR-2: what `RESELLER_REQUEST_MESSAGE` and `RESELLER_REQUEST_DECISION` render — the
   * operator's words, or the decision — read at send time from the row the notification names,
   * as `tickets` reads a reply. A reader, not a payload (ADR 0030 §1). Null when the row does
   * not state the fact (a decision that is not one yet), which sends nothing.
   */
  readonly resellerRequests?: {
    notificationFacts(
      scope: TenantContext,
      kind: 'RESELLER_REQUEST_MESSAGE' | 'RESELLER_REQUEST_DECISION',
      subjectId: string,
    ): Promise<{
      readonly values: TemplateValues;
      readonly templateKey?: TemplateKey;
      readonly replyRequestId: string | null;
    } | null>;
  };
  /**
   * Reseller-phase PR-6: what `HOSTED_BOT_ACTIVATION_LINK` and `HOSTED_BOT_FEE_SHORT` render —
   * the reseller's one-time link (opened from its seal only now), or the fee, the shortfall and
   * the deadline — read at send time. Null when the link is no longer open or the period was
   * paid meanwhile, which sends nothing. Absent, neither kind is sent.
   */
  readonly resellerBots?: {
    notificationFacts(
      scope: TenantContext,
      kind: 'HOSTED_BOT_ACTIVATION_LINK' | 'HOSTED_BOT_FEE_SHORT',
      subjectId: string,
    ): Promise<{ readonly values: TemplateValues } | null>;
  };
  /**
   * Phase E3: what `INCIDENT_NOTICE` renders — the operator's message, read at send time
   * from the communication the notice row names. A reader, not a payload (ADR 0030 §1).
   * Null when the row is gone, which sends nothing. Absent, the kind is not sent.
   */
  readonly incidents?: {
    noticeFacts(
      scope: TenantContext,
      noticeId: string,
    ): Promise<{ readonly values: TemplateValues } | null>;
  };
  readonly uow: UnitOfWork<TransactionScope>;
  readonly clock: Clock;
  readonly scopeIsActive: (scope: TenantContext) => Promise<boolean>;
  /**
   * Round 4 PR-H (post-import safety): the ceiling on automatic reminders and the burst
   * alarm (`reminder-rate.ts`). Absent, the claim is what it always was — one statement,
   * immediate kinds first, bounded only by the pass. Wired in every process that sends.
   */
  readonly reminderRate?: ReminderRateDeps;
  readonly logger: {
    info: (context: Record<string, unknown>, message: string) => void;
    error: (context: Record<string, unknown>, message: string) => void;
    /** FIX-03: a first attempt that waited past `CUSTOMER_NOTIFICATION_LATENCY_WARN_MS`. */
    warn?: (context: Record<string, unknown>, message: string) => void;
  };
}

/**
 * OPS-03: how often a message that provably never left this host is tried, the first send
 * included, and how long it waits in between: 1, 2, 4, 8, 16, then 30 minutes. About ninety
 * minutes in all — longer than a network interruption, shorter than the news stays useful.
 */
export const NEVER_SENT_MAX_ATTEMPTS = 8;
const NEVER_SENT_BACKOFF_MAX_MS = 30 * 60_000;

/** The wait after `attempts` sends that never connected (1-based). */
export function neverSentBackoffMs(attempts: number): number {
  return Math.min(
    CUSTOMER_NOTIFICATION_BACKOFF_MS * 2 ** Math.max(0, attempts - 1),
    NEVER_SENT_BACKOFF_MAX_MS,
  );
}

/**
 * The dispatcher: claims what is due, sends it, records what happened.
 *
 * NOTHING here holds a transaction while it sends. The three durable writes — the
 * stamp, the outcome, the rate-limit hold — are each their own `uow.run`, and the send
 * sits between them. That is the repository's non-negotiable "no network call inside a
 * database transaction" seen from the side that would be tempted to break it.
 *
 * The executor still cannot call a messenger. Producers enqueue a row inside the
 * transaction that produced their fact and never touch this class, which keeps
 * `ProvisionerLoop`'s structural guarantee — a failed Telegram send cannot reach a
 * business transaction — true for every kind rather than only for the subscription link.
 */
class LostReplyClaim extends Error {}

export class CustomerNotificationService {
  constructor(private readonly deps: CustomerNotificationDeps) {}

  /**
   * One pass.
   *
   * A stopped tenant is a healthy pass that did nothing, NOT a throw. That distinction
   * is not cosmetic: 4G shipped the opposite for a week of branch life and the
   * self-review caught it — a loop that records no progress for a pass that threw makes
   * the worker unhealthy in three minutes, and `botctl update` then rolls the release
   * back AFTER its migration has run, naming the release rather than the operator's own
   * stop.
   */
  async deliverDue(scope: TenantContext, limit: number): Promise<NotificationSweepReport> {
    const empty: NotificationSweepReport = {
      claimed: 0,
      delivered: 0,
      pending: 0,
      failed: 0,
      unconfirmed: 0,
      superseded: 0,
      rateLimited: 0,
      unsupported: 0,
      blocked: 0,
      unreachable: 0,
      quietHours: 0,
      quietReleased: 0,
      errored: 0,
      lost: 0,
    };
    const rate = this.deps.reminderRate;
    const state = await this.deps.notifications.sweepState?.(
      scope,
      rate === undefined ? null : this.deps.clock.now(),
    );
    if (state === 'IDLE' || !(await this.deps.scopeIsActive(scope))) return empty;

    const now = this.deps.clock.now();
    if (state === 'RATE' && rate !== undefined) {
      // No leases. Keep the same locked window and event transaction even when idle.
      await this.claimWithinReminderCeiling(scope, rate, now, now, 0);
      return empty;
    }

    /*
     * Stranded sends first, and in their own transaction.
     *
     * A row stamped by a process that died is not due — `claimDue` excludes it — so
     * without this it would sit `PENDING` behind a lease for ever. Resolving it to
     * `UNCONFIRMED` before claiming is what keeps the lane from silently shrinking.
     */
    await this.deps.uow.run(scope, async (tx) =>
      this.deps.notifications.reapStranded(scope, now, limit, tx),
    );

    /*
     * Lapsed preconditions, resolved WITHOUT the claim (Codex review of PR #153).
     *
     * `claimDue` excludes a blocked customer at the query — rightly, a block may be lifted —
     * so `deliverOne`'s precondition is never asked of that customer's rows. A fact that
     * lapses by the clock alone (a direct message's 24 hours) must still lapse: the row is
     * SUPERSEDED here, unsent and with no attempt spent, exactly as `deliverOne` would have
     * resolved it had the customer been claimable. Bounded by the pass's own limit, and
     * conditional on no send having started, so a row already handed to Telegram is never
     * rewritten. Every other kind is untouched: the reader names only time-lapsed ones.
     */
    let lapsed = 0;
    if (this.deps.subjects.lapsedSubjects !== undefined) {
      const subjects = await this.deps.subjects.lapsedSubjects(scope, now, limit);
      if (subjects.length > 0) {
        lapsed = await this.deps.uow.run(scope, async (tx) => {
          let moved = 0;
          for (const subject of subjects) {
            if (
              await this.deps.notifications.supersedeUnsent(
                scope,
                subject.kind,
                subject.subjectId,
                now,
                tx,
              )
            ) {
              moved += 1;
            }
          }
          return moved;
        });
      }
    }

    /*
     * Holds an earlier pass made, brought forward to what the schedule says NOW (Codex
     * review of PR #107). A hold stores the window's end as it was then; an operator who
     * shortens the window at 01:00, or switches quiet hours off, must not leave reminders
     * waiting for the old end. `null` — off, or now outside the window — makes them due at
     * once; inside a shorter window they are re-held to its end. Only rows `holdUntil`
     * marked are touched: a retry backoff, a 429's wait or a blocked customer's pause is
     * never pulled forward. Only when the lane knows quiet hours at all — a build without
     * the reader has nothing it could have held.
     */
    let quietReleased = 0;
    const prepareReminders = async () => {
      if (this.deps.quietHours === undefined) return null;
      const quiet = await this.deps.quietHours.scheduleFor(scope);
      const maintenanceAt = this.deps.clock.now();
      const releaseAt = quiet?.quietUntil(maintenanceAt) ?? null;
      quietReleased = await this.deps.uow.run(scope, async (tx) =>
        this.deps.notifications.releaseQuietHolds(
          scope,
          QUIET_KINDS,
          releaseAt,
          maintenanceAt,
          limit,
          tx,
        ),
      );
      return quiet;
    };

    let claimed = 0;
    const counts: Record<string, number> = {};
    const deliver = async (
      rows: readonly CustomerNotificationRecord[],
      quiet: QuietHoursSchedule | null = null,
    ) => {
      for (const row of rows) {
        const outcome = await this.deliverOne(scope, row, quiet);
        counts[outcome] = (counts[outcome] ?? 0) + 1;
      }
    };
    if (rate === undefined) {
      const quiet = await prepareReminders();
      const leaseUntil = new Date(now.getTime() + NOTIFICATION_LEASE_MS);
      const rows = await this.deps.notifications.claimDue(scope, now, leaseUntil, limit);
      claimed = rows.length;
      await deliver(rows, quiet);
    } else {
      const claimImmediate = () => {
        const immediateAt = this.deps.clock.now();
        return this.deps.uow.run(scope, (tx) =>
          this.deps.notifications.claimDue(
            scope,
            immediateAt,
            new Date(immediateAt.getTime() + NOTIFICATION_LEASE_MS),
            limit - claimed,
            tx,
            'IMMEDIATE',
          ),
        );
      };
      const claimReminders = (allowance: number) => {
        const reminderAt = this.deps.clock.now();
        return this.claimWithinReminderCeiling(
          scope,
          rate,
          reminderAt,
          new Date(reminderAt.getTime() + NOTIFICATION_LEASE_MS),
          allowance,
        );
      };
      const immediate = await claimImmediate();
      claimed += immediate.length;
      await deliver(immediate);
      // Quiet-hour policy belongs to reminders. Settle the immediate batch first and
      // read the schedule before claiming any reminder leases.
      const quiet = await prepareReminders();
      // Reserve room inside the existing pass cap for outcomes arriving during reminder
      // sends. Claim reminders together so a large due queue is not repeatedly sorted.
      const chunk = 8;
      const capacity = limit - claimed;
      const reminderLimit = capacity > chunk ? capacity - chunk : capacity;
      const reminders = await claimReminders(reminderLimit);
      claimed += reminders.length;
      let priorityProbeFailed = false;
      for (let offset = 0; offset < reminders.length; offset += chunk) {
        if (offset > 0 && claimed < limit && !priorityProbeFailed) {
          const arrived = await claimImmediate().catch((error: unknown) => {
            // The reminder leases are already committed. Finish the owned batch
            // even if the optional priority probe cannot reach PostgreSQL.
            priorityProbeFailed = true;
            this.deps.logger.error(
              { error: error instanceof Error ? error.name : 'unknown' },
              'customer notification priority recheck failed',
            );
            return [];
          });
          claimed += arrived.length;
          await deliver(arrived);
        }
        await deliver(reminders.slice(offset, offset + chunk), quiet);
      }
      if (
        !priorityProbeFailed &&
        reminderLimit < capacity &&
        reminders.length === reminderLimit &&
        claimed < limit
      ) {
        const arrived = await claimImmediate();
        claimed += arrived.length;
        await deliver(arrived);
        if (claimed < limit) {
          const tail = await claimReminders(limit - claimed);
          claimed += tail.length;
          await deliver(tail, quiet);
        }
      }
    }
    return {
      ...empty,
      claimed,
      quietReleased,
      delivered: counts.delivered ?? 0,
      pending: counts.pending ?? 0,
      failed: counts.failed ?? 0,
      unconfirmed: counts.unconfirmed ?? 0,
      superseded: (counts.superseded ?? 0) + lapsed,
      rateLimited: counts.rateLimited ?? 0,
      unsupported: counts.unsupported ?? 0,
      blocked: counts.blocked ?? 0,
      unreachable: counts.unreachable ?? 0,
      quietHours: counts.quietHours ?? 0,
      ...(counts.screenSettling === undefined ? {} : { screenSettling: counts.screenSettling }),
      errored: counts.errored ?? 0,
      lost: counts.lost ?? 0,
    };
  }

  /**
   * Round 4 PR-H: the claim, with the reminders bounded by `reminders.max_per_minute`.
   *
   * Only reminder claims and accounting share the window transaction. Immediate
   * sends complete before taking this row lock. Replicas still share one ceiling.
   *
   * The burst alarm is decided in the same transaction, from the reminders RAISED this hour
   * (the producers' counter) — a reminder quiet hours held overnight was counted the night it
   * was raised, so a late backlog is not a burst — and its event is recorded through the one
   * recorder, in this transaction, so the condition and the count that opened it commit
   * together. A reminder whose feature flag is off is not claimed at all.
   */
  private async claimWithinReminderCeiling(
    scope: TenantContext,
    rate: ReminderRateDeps,
    now: Date,
    leaseUntil: Date,
    limit: number,
  ): Promise<readonly CustomerNotificationRecord[]> {
    return this.deps.uow.run(scope, async (tx) => {
      const limits = await rate.limits(scope, tx);
      const window = rollReminderWindow(await rate.windows.lock(scope, now, tx), now);
      /*
       * Codex review of PR #296: a reminder whose flag is off is not claimed, so switching a
       * family off halts what is already queued. One flag read per family, in this
       * transaction, one after another (one client, one transaction).
       */
      const held: CustomerNotificationKind[] = [];
      const allowance = reminderAllowance(window, limits.perMinute, limit);
      if (allowance > 0) {
        const flags = new Map<FeatureFlagKey, boolean>();
        for (const [kind, flag] of Object.entries(REMINDER_KIND_FLAGS) as [
          CustomerNotificationKind,
          FeatureFlagKey,
        ][]) {
          if (!flags.has(flag)) flags.set(flag, await rate.isEnabled(scope, flag, tx));
          if (flags.get(flag) === false) held.push(kind);
        }
      }
      const reminders =
        allowance === 0
          ? []
          : await this.deps.notifications.claimDue(
              scope,
              now,
              leaseUntil,
              allowance,
              tx,
              'QUIET',
              held,
            );
      /*
       * Codex review of PR #296: the alarm counts reminders as they are RAISED — the producers'
       * counter, read without a lock — never as the ceiling lets them be claimed, so a bulk
       * enqueue opens it however low the ceiling is.
       */
      const total = await rate.raises.total(scope, tx);
      const counted = {
        ...window,
        minuteClaimed: window.minuteClaimed + reminders.length,
        hourFresh: window.hourFresh + reminderRaisesSince(window.raisedSeen, total),
        raisedSeen: total > window.raisedSeen ? total : window.raisedSeen,
      };
      const burst = decideReminderBurst(counted, limits.burstPerHour);
      if (burst !== 'NONE') {
        await rate.opsLog.record(
          scope,
          reminderBurstEvent(burst, {
            hourFresh: counted.hourFresh,
            burstPerHour: limits.burstPerHour,
            perMinute: limits.perMinute,
          }),
          tx,
        );
      }
      await rate.windows.save(
        scope,
        {
          minuteStartedAt: counted.minuteStartedAt,
          minuteClaimed: counted.minuteClaimed,
          hourStartedAt: counted.hourStartedAt,
          hourFresh: counted.hourFresh,
          burstOpen: burst === 'OPEN' ? true : burst === 'CLOSE' ? false : counted.burstOpen,
          raisedSeen: counted.raisedSeen,
        },
        now,
        tx,
      );
      return reminders;
    });
  }

  /**
   * The message's values and its inline buttons, or `null` when its subject cannot state the
   * fact. The buttons are `buttonsFor`'s, derived from the kind and what its subject names —
   * never stored (ADR 0030 §1); every other kind's values are `reminderValues`'.
   */
  private async contentOf(
    scope: TenantContext,
    row: CustomerNotificationRecord,
  ): Promise<{
    readonly values: TemplateValues;
    readonly buttons: readonly CustomerButton[];
    /** HF-A7: a file to send, with the kind's template as its caption, instead of text. */
    readonly file?: NotificationFile;
    /** Phase 4 PR-4: a template other than the kind's own (an AI answer in a ticket). */
    readonly templateKey?: TemplateKey;
    /**
     * The order this outcome belongs to (R2; FIX-08): its payment message is where the
     * outcome is EDITED when it can be, and whose screens are closed before it is sent
     * when it cannot.
     */
    readonly closesOrder?: string;
    /** R11 A11: the screens `closesOrder` may be answered on, when not FIX-08's default. */
    readonly answerSteps?: readonly TelegramWizardStep[];
    /**
     * Where a delivered file's handle is stamped and its staged bytes cleared, in the
     * transaction that records the delivery — the subject's own owner (HF-A7, Phase A2).
     */
    readonly fileDelivered?: (
      file: { readonly fileId: string; readonly fileUniqueId: string },
      at: Date,
      tx: TransactionScope,
    ) => Promise<boolean>;
  } | null> {
    /*
     * R11 A11: an unpaid order that ENDED — its window closed, or the customer cancelled it —
     * is answered ON the order's own payment message (`closesOrder`, FIX-08's edit-in-place):
     * that message is edited into the summary with «🔁 سفارش دوباره» and «🏠 منوی اصلی», and
     * loses its card, copy and pay buttons. A cancellation or a non-gateway expiry can send
     * once when the edit is unavailable. There is one row per order and kind
     * (`customer_notifications_subject_key`), and the send stamp prevents duplicate delivery.
     *
     * Null — nothing sent, nothing edited — unless the order is IN the ending the kind
     * states: an order paid just before its deadline never reaches `EXPIRED` (the sweep's
     * UPDATE names its source state), and a row that somehow names one must not tell its
     * customer it lapsed.
     */
    if (row.kind === 'ORDER_EXPIRED' || row.kind === 'ORDER_CANCELLED') {
      if (this.deps.orderEnds === undefined) return null;
      const ended = await this.deps.orderEnds.screenFor(scope, row.subjectId);
      if (ended === null || ended.state !== ORDER_END_STATES[row.kind]) return null;
      return {
        values: ended.screen.values,
        buttons: this.deps.buttonsFor?.(row.kind, { reorder: ended.screen.reorder }) ?? [],
        closesOrder: row.subjectId,
        answerSteps: ORDER_END_ANSWER_STEPS,
      };
    }
    if (row.kind === 'SERVICE_RENEWED') {
      if (this.deps.renewals === undefined) return null;
      const facts = await this.deps.renewals.notificationFacts(scope, row.subjectId);
      if (facts === null) return null;
      return {
        values: facts.values,
        buttons: this.deps.buttonsFor?.(row.kind, { serviceId: facts.serviceId }) ?? [],
        ...(facts.orderId === null ? {} : { closesOrder: facts.orderId }),
      };
    }
    /*
     * R5C-1 item 4: the receipt of a paid package, onto the order's payment message exactly as
     * a renewal's result is. The kind must match the operation's type: a traffic receipt for
     * a time operation (or the reverse) renders nothing.
     */
    if (row.kind === 'SERVICE_TRAFFIC_ADDED' || row.kind === 'SERVICE_TIME_ADDED') {
      if (this.deps.renewals?.addonReceiptFacts === undefined) return null;
      const facts = await this.deps.renewals.addonReceiptFacts(scope, row.subjectId);
      if (facts === null) return null;
      if ((row.kind === 'SERVICE_TRAFFIC_ADDED') !== (facts.kind === 'ADD_TRAFFIC')) return null;
      return {
        values: facts.values,
        buttons: this.deps.buttonsFor?.(row.kind, { serviceId: facts.serviceId }) ?? [],
        closesOrder: facts.orderId,
      };
    }
    /*
     * FIX-08: a paid action's success is answered on the payment message of the order that
     * bought it. The values and buttons are exactly what they were; only WHERE changes.
     */
    if (row.kind === 'SERVICE_ACTION_SUCCEEDED' && this.deps.renewals?.purchasedOrderFor) {
      const orderId = await this.deps.renewals.purchasedOrderFor(scope, row.subjectId);
      if (orderId !== null) {
        return {
          values: {},
          buttons: this.deps.buttonsFor?.(row.kind, {}) ?? [],
          closesOrder: orderId,
        };
      }
    }
    /*
     * R4 A5: an administrator's manual credit or debit — the amount, the balance right after
     * the entry and (only when the operator ticked «نمایش دلیل به مشتری») the note, read from
     * the ADMIN_CREDIT/ADMIN_DEBIT entry the row names. Null — nothing sent — when the entry is
     * not an administrative adjustment of the kind's own direction.
     */
    if (row.kind === 'REFERRAL_COMMISSION_CREDITED') {
      const values = await this.deps.referralCommission?.(scope, row.customerId, row.subjectId);
      return values == null
        ? null
        : { values, buttons: this.deps.buttonsFor?.(row.kind, {}) ?? [] };
    }
    if (row.kind === 'WALLET_ADMIN_CREDITED' || row.kind === 'WALLET_ADMIN_DEBITED') {
      if (this.deps.adminAdjustments === undefined) return null;
      const facts = await this.deps.adminAdjustments.adminAdjustmentFor(scope, row.subjectId);
      const direction = row.kind === 'WALLET_ADMIN_CREDITED' ? 'CREDIT' : 'DEBIT';
      if (facts === null || facts.direction !== direction) return null;
      return {
        values: {
          amount: facts.amount,
          balance: facts.balanceAfter,
          ...(facts.shownNote === null ? {} : { reason: facts.shownNote }),
        },
        buttons: this.deps.buttonsFor?.(row.kind, {}) ?? [],
      };
    }
    if (row.kind === 'WALLET_MASS_CREDITED' || row.kind === 'SERVICE_GIFT_APPLIED') {
      if (this.deps.massActions === undefined) return null;
      const values = await this.deps.massActions.notificationValues(scope, row.kind, row.subjectId);
      return values === null ? null : { values, buttons: [] };
    }
    if (row.kind === 'TICKET_REPLY_ATTACHMENT') {
      if (this.deps.tickets === undefined) return null;
      const facts = await this.deps.tickets.attachmentFacts(scope, row.subjectId);
      if (facts === null) return null;
      const tickets = this.deps.tickets;
      return {
        values: facts.values,
        buttons: [],
        file: facts.file,
        fileDelivered: (file, at, tx) =>
          tickets.attachmentDelivered(scope, row.subjectId, file, at, tx),
      };
    }
    if (row.kind === 'DIRECT_MESSAGE' || row.kind === 'DIRECT_MESSAGE_MEDIA') {
      if (this.deps.directMessages === undefined) return null;
      const direct = this.deps.directMessages;
      const facts = await direct.notificationFacts(scope, row.kind, row.subjectId);
      if (facts === null) return null;
      // Exactly one of the two shapes per kind: a text never carries a file, a file always.
      if ((row.kind === 'DIRECT_MESSAGE_MEDIA') !== (facts.file !== undefined)) return null;
      return {
        values: facts.values,
        buttons: [],
        ...(facts.file === undefined
          ? {}
          : {
              file: facts.file,
              fileDelivered: (
                file: { readonly fileId: string; readonly fileUniqueId: string },
                at: Date,
                tx: TransactionScope,
              ) => direct.fileDelivered(scope, row.subjectId, file, at, tx),
            }),
      };
    }
    if (row.kind === 'RESELLER_REQUEST_MESSAGE' || row.kind === 'RESELLER_REQUEST_DECISION') {
      if (this.deps.resellerRequests === undefined) return null;
      const facts = await this.deps.resellerRequests.notificationFacts(
        scope,
        row.kind,
        row.subjectId,
      );
      if (facts === null) return null;
      return {
        values: facts.values,
        ...(facts.templateKey === undefined ? {} : { templateKey: facts.templateKey }),
        buttons:
          facts.replyRequestId === null
            ? []
            : (this.deps.buttonsFor?.(row.kind, { resellerRequestId: facts.replyRequestId }) ?? []),
      };
    }
    if (row.kind === 'HOSTED_BOT_ACTIVATION_LINK' || row.kind === 'HOSTED_BOT_FEE_SHORT') {
      if (this.deps.resellerBots === undefined) return null;
      const facts = await this.deps.resellerBots.notificationFacts(scope, row.kind, row.subjectId);
      return facts === null ? null : { values: facts.values, buttons: [] };
    }
    if (row.kind === 'INCIDENT_NOTICE') {
      if (this.deps.incidents === undefined) return null;
      const facts = await this.deps.incidents.noticeFacts(scope, row.subjectId);
      return facts === null ? null : { values: facts.values, buttons: [] };
    }
    if (
      row.kind === 'SERVICE_AUTO_RENEW_FUNDS_SHORT' ||
      row.kind === 'SERVICE_AUTO_RENEW_PRICE_CHANGED'
    ) {
      if (this.deps.autoRenew === undefined) return null;
      const facts = await this.deps.autoRenew.noticeFacts(scope, row.kind, row.subjectId);
      if (facts === null) return null;
      return {
        values: facts.values,
        buttons: this.deps.buttonsFor?.(row.kind, { serviceId: facts.serviceId }) ?? [],
      };
    }
    if (row.kind === 'SERVICE_AUTO_DELETE_WARNING') {
      if (this.deps.autoDelete === undefined) return null;
      const facts = await this.deps.autoDelete.noticeFacts(scope, row.subjectId);
      if (facts === null) return null;
      return {
        values: facts.values,
        buttons: this.deps.buttonsFor?.(row.kind, { serviceId: facts.serviceId }) ?? [],
      };
    }
    if (row.kind === 'SERVICE_TRANSFER_RECEIVED') {
      if (this.deps.serviceTransfers === undefined) return null;
      const facts = await this.deps.serviceTransfers.notificationFacts(scope, row.subjectId);
      if (facts === null) return null;
      return {
        values: facts.values,
        buttons: this.deps.buttonsFor?.(row.kind, { serviceId: facts.serviceId }) ?? [],
      };
    }
    if (row.kind === 'TICKET_REPLY') {
      if (this.deps.tickets === undefined) return null;
      const facts = await this.deps.tickets.notificationFacts(scope, row.subjectId);
      if (facts === null) return null;
      return {
        values: facts.values,
        ...(facts.templateKey === undefined ? {} : { templateKey: facts.templateKey }),
        buttons: this.deps.buttonsFor?.(row.kind, { ticketId: facts.ticketId }) ?? [],
      };
    }
    const values = await this.reminderValues(scope, row);
    if (values === null) return null;
    /*
     * Owner spec §2.1/§2.2: a kind's buttons, derived from the KIND alone: the low-balance
     * alert's top-up, a wallet credit's wallet and catalogue. R12 F3 item 1: the kinds that
     * point at a service, an order or a payment read that id back from the subject row (below)
     * — still a reader, never a payload.
     */
    const subject = await this.buttonSubject(scope, row);
    const recovery = recoveryKindOf(row.kind);
    const digitalKeys = {
      SELECTION: 'bot.digital_recovery.selection',
      CHECKOUT: 'bot.digital_recovery.checkout',
      EXPIRED: 'bot.digital_recovery.expired',
      INACTIVE: 'bot.digital_recovery.inactive',
    } as const;
    return {
      values,
      ...(subject.digitalRecovery && recovery ? { templateKey: digitalKeys[recovery] } : {}),
      buttons: this.deps.buttonsFor?.(row.kind, subject) ?? [],
    };
  }

  /**
   * R12 F3 item 1: what a reminder or payment notice's button needs from its subject — the
   * service a reminder is about, the order a pending reminder names, the order a payment pays
   * for. Empty for every other kind (their buttons are derived from the kind alone). A subject
   * that cannot be read yields no id and so no button, never a guessed one.
   */
  private async buttonSubject(
    scope: TenantContext,
    row: CustomerNotificationRecord,
  ): Promise<{
    readonly serviceId?: string;
    readonly orderId?: string;
    readonly digitalRecovery?: boolean;
    readonly payment?: { readonly orderId: string | null; readonly paymentId?: string };
  }> {
    if (REMINDER_NOTIFICATION_KINDS.has(row.kind)) {
      const snapshot = await this.deps.reminderSnapshots.snapshotOf(scope, row.subjectId);
      return snapshot?.serviceId === undefined ? {} : { serviceId: snapshot.serviceId };
    }
    if (
      recoveryKindOf(row.kind) !== null &&
      (await this.deps.reminderFacts?.digitalRecovery?.(scope, row.subjectId))
    ) {
      return { digitalRecovery: true, orderId: row.subjectId };
    }
    if (row.kind === 'ORDER_PENDING_REMINDER' || row.kind === 'RECOVERY_CHECKOUT') {
      return { orderId: row.subjectId };
    }
    if (
      row.kind === 'PAYMENT_PENDING_REMINDER' ||
      row.kind === 'PAYMENT_REJECTED' ||
      row.kind === 'PAYMENT_EXPIRED'
    ) {
      const paid = await this.deps.paymentReferences?.orderIdFor?.(scope, row.subjectId);
      return paid === null || paid === undefined
        ? {}
        : { payment: { orderId: paid.orderId, paymentId: row.subjectId } };
    }
    return {};
  }

  /** The payment's tracking code (`payments.reference`), or null when it cannot be read. */
  private async paymentTrackingCode(
    scope: TenantContext,
    paymentId: string,
  ): Promise<string | null> {
    return (await this.deps.paymentReferences?.trackingCodeFor(scope, paymentId)) ?? null;
  }

  /**
   * The values a reminder's template needs, or `null` when its subject has vanished.
   *
   * `{}` for every other kind, which is what the whole lane used to pass: those
   * messages are facts with no parameters. ADR 0030 §1 refuses a producer-supplied
   * PAYLOAD, and this is not one — the producer passed a kind and an id, and these are
   * read from the row that id names.
   *
   * The values are the ones the sweep FROZE, not today's. A renewal between the
   * enqueue and the send must not turn "expires in one day" into a contradiction, and
   * a usage sync must not move the figure out from under the threshold that fired.
   *
   * `remainingDays` is omitted rather than sent as zero when it is null, so a template
   * that declares it optional and a body that drops it both behave; the three expiry
   * kinds always have one and `bot.service.expired` does not render it.
   */
  private async reminderValues(
    scope: TenantContext,
    row: CustomerNotificationRecord,
  ): Promise<TemplateValues | null> {
    /*
     * The refund sentence, and the ONE other kind in this lane that renders a
     * figure.
     *
     * `null` when the ledger holds no refund credit for this order — the same
     * "do not send this" the reminder branch returns, and for a stronger reason.
     * The old sentence said the money came back without saying how much, so it
     * was true whatever the ledger held; this one names an amount, and sending
     * «مبلغ ۰ تومان بازگردانده شد» because a read came back empty would be the
     * product stating a figure it has not got. Silence is better.
     */
    if (row.kind === 'ORDER_REFUNDED_TO_WALLET') {
      const refund = await this.deps.refundFigures.refundedForOrder(scope, row.subjectId);
      if (refund === null) return null;
      return { refundAmount: refund.amount, walletBalance: refund.balanceAfter };
    }
    // WP19: a service refund request's facts, from the request row the notification names.
    if (
      row.kind === 'SERVICE_REFUND_REQUEST_REGISTERED' ||
      row.kind === 'SERVICE_REFUND_REQUEST_APPROVED' ||
      row.kind === 'SERVICE_REFUND_REQUEST_REJECTED'
    ) {
      if (this.deps.serviceRefunds === undefined)
        return row.kind === 'SERVICE_REFUND_REQUEST_REGISTERED' ? {} : null;
      const values = await this.deps.serviceRefunds.notificationValues(
        scope,
        row.kind,
        row.subjectId,
      );
      return values as TemplateValues | null;
    }
    /*
     * The three payment credits (Payment File 02 §18): the principal, the gift, the
     * receipt credit — each from its OWN ledger entry for the payment the row names.
     * `null`, and so no message, when the ledger holds none, for the refund's reason
     * above: a sentence naming an amount must not be sent without one.
     */
    /*
     * The rejection's reason (File 01 §7): the customer is told WHY, from the payment's own
     * `resolution_note`. A dash — never an invented sentence — for a rejection recorded before
     * the reason was mandatory; the rejection itself is still a fact worth telling.
     */
    if (row.kind === 'PAYMENT_REJECTED') {
      const reason = await this.deps.rejectionReasons.rejectionReasonFor(scope, row.subjectId);
      const reference = await this.paymentTrackingCode(scope, row.subjectId);
      return reference === null
        ? { reason: reason ?? '\u2014' }
        : { reason: reason ?? '\u2014', reference };
    }
    /*
     * Roadmap E6: the expiry and the claim's lane fallback quote the payment's tracking code,
     * read from the payment the notification names — the same reader the credits use. Absent,
     * the template's optional line is dropped rather than drawn empty. FIX-02: a gateway
     * attempt's failure quotes the same code its invoice carried.
     */
    if (
      row.kind === 'PAYMENT_EXPIRED' ||
      row.kind === 'PAYMENT_TRANSFER_RECORDED' ||
      row.kind === 'GATEWAY_PAYMENT_FAILED'
    ) {
      const reference = await this.paymentTrackingCode(scope, row.subjectId);
      return reference === null ? {} : { reference };
    }
    const creditReason = PAYMENT_CREDIT_FIGURES[row.kind];
    if (creditReason !== undefined) {
      const amount = await this.deps.paymentCredits.creditedForPayment(
        scope,
        row.subjectId,
        creditReason,
      );
      if (amount === null) return null;
      const reference = PAYMENT_TRACKED_KINDS.has(row.kind)
        ? await this.paymentTrackingCode(scope, row.subjectId)
        : null;
      /*
       * R5A item 4: the late credit's sentence also names the wallet's balance now. Without a
       * reader for it the sentence is not sent (`null`), never sent with a figure left out.
       */
      if (row.kind === 'GATEWAY_LATE_PAYMENT_CREDITED') {
        if (this.deps.walletBalances === undefined) return null;
        const balance = await this.deps.walletBalances.balanceNow(
          scope,
          row.customerId,
          amount.currency,
        );
        return reference === null ? { amount, balance } : { amount, balance, reference };
      }
      return reference === null ? { amount } : { amount, reference };
    }
    if (ACCOUNT_REMINDER_KINDS.has(row.kind)) {
      if (this.deps.reminderFacts === undefined) return null;
      return this.deps.reminderFacts.valuesFor(
        scope,
        row.kind,
        row.subjectId,
        this.deps.clock.now(),
      );
    }
    if (!REMINDER_NOTIFICATION_KINDS.has(row.kind)) return {};
    const snapshot = await this.deps.reminderSnapshots.snapshotOf(scope, row.subjectId);
    if (snapshot === null) return null;
    const limit = snapshot.basisTrafficLimitBytes;
    return {
      service: snapshot.serviceLabel,
      ...(snapshot.remainingDays === null ? {} : { days: snapshot.remainingDays }),
      ...(snapshot.basisExpiresAt === null ? {} : { expiresAt: snapshot.basisExpiresAt }),
      usedTraffic: snapshot.usedBytes,
      totalTraffic: limit,
      remainingTraffic: limit > snapshot.usedBytes ? limit - snapshot.usedBytes : 0n,
      /*
       * Integer arithmetic, and floored, for the reason `usageReached` gives: the
       * comparison that produced this reminder was exact at the boundary and the
       * figure beside it must not round the other way. An unlimited allowance cannot
       * reach a percentage and cannot be a usage reminder, so the zero guard is a
       * division guard and not a business rule.
       */
      usagePercent: limit <= 0n ? 0 : Number((snapshot.usedBytes * 100n) / limit),
      /*
       * WP-A9: the same figure from the other side, because the thresholds are now
       * presented as traffic REMAINING. Floored like the one above, and never below zero:
       * a panel that reports more than the allowance has left nothing, not a negative.
       */
      remainingPercent:
        limit <= 0n ? 0 : Math.max(0, Number(((limit - snapshot.usedBytes) * 100n) / limit)),
    };
  }

  /**
   * R5A-2 item 5: the owner's emergency switch. While `customer_notices.pause_automated` is on,
   * a row of an AUTOMATED kind (`CUSTOMER_NOTIFICATION_AUTOMATED`) is not sent: it is resolved
   * SUPERSEDED, unsent, with no attempt spent. Superseded rather than put back, so that
   * switching the switch off does not release a backlog onto customers; the fact that raised
   * it (a reminder row) stays raised and is not raised again. Every other kind — a reply to
   * the customer's own action, an operator's message, a broadcast — is untouched.
   *
   * Its own function, asked before the precondition and the stamp, so the decision is one
   * readable rule. Returns whether the row was resolved here.
   */
  private async heldByEmergencySwitch(
    scope: TenantContext,
    row: CustomerNotificationRecord,
  ): Promise<'superseded' | 'lost' | null> {
    if (this.deps.automatedPaused === undefined) return null;
    if (CUSTOMER_NOTIFICATION_AUTOMATED[row.kind] !== true) return null;
    if (!(await this.deps.automatedPaused(scope))) return null;
    const moved = await this.deps.uow.run(scope, async (tx) => {
      const at = this.deps.clock.now();
      return this.deps.notifications.record(
        scope,
        row.id,
        'SUPERSEDED',
        {
          resolvedAt: at,
          nextAttemptAt: null,
          supersession: { lease: row.nextAttemptAt, policyDisabled: false },
        },
        at,
        tx,
      );
    });
    return moved ? 'superseded' : 'lost';
  }

  private async deliverOne(
    scope: TenantContext,
    row: CustomerNotificationRecord,
    quiet: QuietHoursSchedule | null,
  ): Promise<string> {
    try {
      /*
       * A kind this build cannot render: put it back, spend nothing, stamp nothing.
       *
       * FIRST, before the precondition and long before `markSendStarted`, because the
       * damage this prevents is done by the stamp. See `unsupported` on the report for
       * the window it closes; the short version is that a newer release can write a kind
       * an older dispatcher has no template for, `botctl rollback` never restores the
       * database, and the old code stamped the row before discovering it could not
       * render it — leaving the reaper to resolve a message that was never sent.
       *
       * Deferred rather than failed, and by the ordinary backoff: nothing is wrong with
       * the row. A replica that knows the kind claims it on a later pass, and until one
       * exists the row waits instead of being spent.
       *
       * The `in` check is a RUNTIME one although `row.kind` is typed. The type says what
       * this build's contract declares; the row says what some build wrote.
       */
      if (!(row.kind in CUSTOMER_NOTIFICATION_TEMPLATES)) {
        const at = this.deps.clock.now();
        await this.deps.uow.run(scope, async (tx) =>
          this.deps.notifications.deferUntil(
            scope,
            row.id,
            new Date(at.getTime() + CUSTOMER_NOTIFICATION_BACKOFF_MS),
            at,
            tx,
          ),
        );
        return 'unsupported';
      }

      /*
       * The emergency switch (R5A-2 item 5), before anything is stamped or sent.
       */
      const emergency = await this.heldByEmergencySwitch(scope, row);
      if (emergency !== null) return emergency;

      /*
       * The precondition, re-checked AFTER the claim and before the send.
       *
       * ADR 0030 §3: staleness is per-kind, not a TTL column. Seven of the eight kinds
       * are terminal facts and are never asked; the eighth — "your service is taking
       * longer than expected" — is false the moment the service is ACTIVE, and arriving
       * a second after the subscription link would be worse than not arriving.
       *
       * `SUPERSEDED` rather than `DELIVERED` or `FAILED`, because it is neither: nothing
       * was sent and nothing went wrong.
       */
      if (CUSTOMER_NOTIFICATION_PRECONDITIONS[row.kind]) {
        const decision =
          row.kind === 'SERVICE_AUTO_DELETE_WARNING'
            ? await this.deps.subjects.deletionWarningDisposition?.(scope, row.subjectId)
            : undefined;
        const holds =
          decision !== undefined
            ? decision === 'SEND'
            : await this.deps.subjects.stillHolds(
                scope,
                row.kind,
                row.subjectId,
                this.deps.clock.now(),
              );
        if (!holds) {
          const moved = await this.deps.uow.run(scope, async (tx) => {
            const at = this.deps.clock.now();
            return this.deps.notifications.record(
              scope,
              row.id,
              'SUPERSEDED',
              {
                resolvedAt: at,
                nextAttemptAt: null,
                supersession: { lease: row.nextAttemptAt, policyDisabled: decision === 'DISABLED' },
              },
              at,
              tx,
            );
          });
          return moved ? 'superseded' : 'lost';
        }
      }

      /*
       * Quiet hours (HF-A9): a REMINDER claimed inside the tenant's window is held until the
       * window ends — never dropped, never duplicated, never sent at night.
       *
       * Here, at DISPATCH, rather than in each producer, because this is the one place every
       * reminder passes: the service sweep, the wallet sweep and the pending-payment sweep
       * all enqueue and never send, so one check covers all eleven kinds and any added later
       * that `CUSTOMER_NOTIFICATION_QUIET_HOURS` marks. It also covers a reminder queued
       * BEFORE the window that only becomes due inside it — held back by a rate limit, a
       * retry backoff or a stopped worker — which a producer-side check could not see.
       *
       * Held by `holdUntil` — the lane's own "back on the queue, no attempt spent", plus the
       * mark that lets a later pass release it early if the window is shortened or switched
       * off (`releaseQuietHolds`, above): the same row, still `PENDING`, with
       * `next_attempt_at` at the window's end. Nothing is
       * inserted, so `customer_notifications_subject_key` still names exactly one row per
       * fact; the producers' own keys (`service_reminders`, `wallet_threshold_alerts`, the
       * subject key on a payment or order) are untouched, so a later sweep inside the window
       * finds the fact already raised and raises nothing.
       *
       * AFTER the precondition, so a reminder that is already stale is resolved SUPERSEDED
       * now rather than held for hours first; and the precondition runs again when the held
       * row is claimed at the window's end — every kind held here declares one — so a
       * service renewed, a payment settled, an order cancelled or a wallet topped up while
       * it waited is superseded then, not sent. BEFORE the stamp, like every other
       * put-back, because the stamp is what makes an unsent message look sent.
       */
      if (quiet !== null && CUSTOMER_NOTIFICATION_QUIET_HOURS[row.kind]) {
        const at = this.deps.clock.now();
        const until = quiet.quietUntil(at);
        if (until !== null) {
          await this.deps.uow.run(scope, async (tx) =>
            this.deps.notifications.holdUntil(scope, row.id, until, tx),
          );
          return 'quietHours';
        }
      }

      const lookup = await this.deps.contacts.contactFor(scope, row.customerId);
      /*
       * A BLOCKED customer is a PAUSE, not a failure — and the two used to disagree.
       *
       * `claimDue` excludes a blocked customer AT THE QUERY, and its comment argues the
       * case at length: burning an attempt would punish a customer for a moderation
       * decision that may be reversed. A block that commits between that query and this
       * lookup is the SAME situation, and recording it `FAILED` made it permanent —
       * only `PENDING` rows are claimable, so unblocking could never resume delivery.
       * One rule decided by a race, which is what the Codex review of PR #30 found.
       *
       * Deferred by a backoff rather than released immediately, because the block is
       * very unlikely to be reversed within one tick and a row that returns every tick
       * crowds out messages that could be delivered.
       */
      if (lookup.kind === 'BLOCKED') {
        const at = this.deps.clock.now();
        await this.deps.uow.run(scope, async (tx) =>
          this.deps.notifications.deferUntil(
            scope,
            row.id,
            new Date(at.getTime() + CUSTOMER_NOTIFICATION_BACKOFF_MS),
            at,
            tx,
          ),
        );
        return 'blocked';
      }
      if (lookup.kind !== 'CONTACT') {
        /*
         * No chat at all. Terminal, and it spends the row rather than looping.
         *
         * Distinct from the block above: there is no destination to reach rather than a
         * decision to reverse, and re-claiming such a row on every tick would crowd out
         * messages that could be delivered.
         */
        const at = this.deps.clock.now();
        await this.deps.uow.run(scope, async (tx) =>
          this.deps.notifications.record(
            scope,
            row.id,
            'FAILED',
            { resolvedAt: at, nextAttemptAt: null },
            at,
            tx,
          ),
        );
        return 'unreachable';
      }

      /*
       * The figures, read BEFORE the stamp.
       *
       * Before, because a reminder whose subject cannot be read is a message this pass
       * must not send, and the stamp is the thing that makes an unsent message look
       * sent. The order is the same one the unsupported-kind check above is placed for,
       * and for the same reason.
       */
      const content = await this.contentOf(scope, row);
      if (content === null) {
        /*
         * A reminder naming a row that is not there.
         *
         * `service_reminders` is never deleted by the product, so this is either a
         * restore that landed between the enqueue and the send, or a bug. Either way
         * the sentence would have an empty service name in it, and an empty name is
         * worse than silence: the customer cannot tell which of their services it is
         * about. FAILED rather than deferred, because nothing will bring the row back.
         */
        const at = this.deps.clock.now();
        await this.deps.uow.run(scope, async (tx) =>
          this.deps.notifications.record(
            scope,
            row.id,
            'FAILED',
            { resolvedAt: at, nextAttemptAt: null },
            at,
            tx,
          ),
        );
        return 'errored';
      }

      /*
       * FIX-08: an order outcome waits, BEFORE the stamp, while its payment message is still
       * being written by someone else (the customer's tap, the gateway worker) — so the
       * outcome is edited onto it afterwards rather than buried under their late edit. Put
       * back like a quiet-hours hold: no attempt spent, nothing stamped (`order-screen-answer.ts`).
       */
      const gatewayOrderExpiry =
        row.kind === 'ORDER_EXPIRED' &&
        (await this.deps.paymentReferences?.latestMethodForOrder?.(scope, row.subjectId)) ===
          'GATEWAY';
      const answerSteps = gatewayOrderExpiry
        ? [...ORDER_END_ANSWER_STEPS, 'INVOICE_PENDING' as const, 'INVOICE_LOADING' as const]
        : content.answerSteps;
      const destination = { chatId: lookup.contact.chatId, botInstanceId: row.botInstanceId };
      const answersOrder =
        content.closesOrder !== undefined &&
        content.file === undefined &&
        this.deps.orderScreens?.readiness !== undefined &&
        this.deps.orderScreens.answer !== undefined
          ? content.closesOrder
          : null;
      if (answersOrder !== null) {
        const ready = await this.deps.orderScreens?.readiness?.(
          scope,
          answersOrder,
          destination,
          answerSteps,
        );
        if (ready?.kind === 'WAIT') {
          const at = this.deps.clock.now();
          const deferred = await this.deps.uow.run(scope, async (tx) =>
            this.deps.notifications.deferUntil(scope, row.id, ready.until, at, tx, {
              lease: row.nextAttemptAt,
              stamp: null,
            }),
          );
          return deferred ? 'screenSettling' : 'lost';
        }
      }

      /*
       * The stamp commits before transport. For ticket replies, take the ticket lock
       * first so a staff assignment or hold can supersede the notice without a send.
       */
      let sendStartedAt = this.deps.clock.now();
      const started = await this.deps.uow.run(scope, async (tx) => {
        if (
          row.kind === 'TICKET_REPLY' &&
          (await this.deps.tickets?.canStampReplyNotification?.(scope, row.subjectId, tx)) === false
        ) {
          // The ticket lock can outlast this worker's claim. Roll back *all* effects,
          // including a new handoff hold, when a successor already owns the notification.
          if (
            !(await this.deps.notifications.supersedeUnsent(
              scope,
              row.kind,
              row.subjectId,
              this.deps.clock.now(),
              tx,
              { id: row.id, lease: row.nextAttemptAt },
            ))
          )
            throw new LostReplyClaim();
          return 'superseded';
        }
        // Acquiring the transaction and ticket lock can outlast the claim.
        sendStartedAt = this.deps.clock.now();
        return (await this.deps.notifications.markSendStarted(
          scope,
          row.id,
          sendStartedAt,
          tx,
          row.nextAttemptAt,
        ))
          ? 'started'
          : 'lost';
      });
      if (started !== 'started') return started;

      // FIX-08: the Telegram call starts here when the outcome is edited onto the order's
      // payment message instead of sent.
      let callStartedAt = this.deps.clock.now();
      let answer: CustomerSendResult | OrderScreenWait | null = null;
      let gatewayEdit: GatewayTerminalEdit | null = null;
      const expiredPayment =
        row.kind === 'PAYMENT_EXPIRED'
          ? await this.deps.paymentReferences?.orderIdFor?.(scope, row.subjectId)
          : undefined;
      const gatewayTerminal =
        row.kind === 'GATEWAY_PAYMENT_FAILED' ||
        expiredPayment === null ||
        expiredPayment?.method === 'GATEWAY';
      if (gatewayTerminal) {
        gatewayEdit = (await this.deps.editGatewayTerminal?.(scope, row.subjectId)) ?? null;
        answer = gatewayEdit?.result ?? null;
      } else if (answersOrder !== null && this.deps.orderScreens?.answer !== undefined) {
        try {
          answer = await this.deps.orderScreens.answer(
            scope,
            answersOrder,
            destination,
            {
              templateKey: CUSTOMER_NOTIFICATION_TEMPLATES[row.kind],
              values: content.values,
              buttons: content.buttons,
            },
            answerSteps,
          );
        } catch (error: unknown) {
          answer = null;
          this.deps.logger.error(
            { err: error instanceof Error ? error.name : 'unknown', notificationId: row.id },
            'order outcome could not be put on its payment message',
          );
        }
      }
      /*
       * Codex review of #257: another writer took the message between the first check and
       * `answer`'s own. Nothing was moved or sent, so the stamp is taken back and the row
       * waits exactly as the first check's `WAIT` does — no attempt spent. Falling through to
       * the send would close the screens beside a turn whose late edit restores their buttons.
       */
      if (answer !== null && 'kind' in answer) {
        const until = answer.until;
        const at = this.deps.clock.now();
        const deferred = await this.deps.uow.run(scope, async (tx) =>
          this.deps.notifications.deferUntil(scope, row.id, until, at, tx, {
            lease: row.nextAttemptAt,
            stamp: sendStartedAt,
          }),
        );
        return deferred ? 'screenSettling' : 'lost';
      }
      if (
        (gatewayTerminal || gatewayOrderExpiry) &&
        (answer === null || answer.outcome === 'REFUSED')
      ) {
        if (gatewayOrderExpiry && content.closesOrder !== undefined) {
          try {
            await this.deps.orderScreens?.close(scope, content.closesOrder);
          } catch (error: unknown) {
            this.deps.logger.error(
              { err: error, notificationId: row.id },
              'expired gateway screens could not be closed',
            );
          }
        }
        const at = this.deps.clock.now();
        await this.deps.uow.run(scope, (tx) =>
          this.deps.notifications.record(
            scope,
            row.id,
            'FAILED',
            { resolvedAt: at, nextAttemptAt: null },
            at,
            tx,
          ),
        );
        return 'failed';
      }

      const answered: CustomerSendResult | null = answer;

      /*
       * R2 (item 11): when the outcome is SENT, the order's payment message is closed FIRST,
       * so the result that follows is its own new message after a closed one — never a
       * message beside a payment screen still offering to pay.
       */
      if (
        answered === null &&
        content.closesOrder !== undefined &&
        this.deps.orderScreens !== undefined
      ) {
        try {
          await this.deps.orderScreens.close(scope, content.closesOrder);
        } catch (error: unknown) {
          this.deps.logger.error(
            { err: error instanceof Error ? error.name : 'unknown', notificationId: row.id },
            'renewal payment screen could not be closed',
          );
        }
      }

      // FIX-03: the Telegram call starts HERE — after the stamp and any screen-closing.
      if (answered === null) callStartedAt = this.deps.clock.now();

      /*
       * HF-A7: a kind that carries a FILE goes up as one upload, its template the caption.
       * Still ONE Telegram request for one row, so the outcome below means exactly what it
       * means for text — including that an UNKNOWN upload is never sent again.
       */
      const result =
        answered !== null
          ? answered
          : content.file === undefined
            ? await this.deps.messenger.send(scope, {
                chatId: lookup.contact.chatId,
                botInstanceId: row.botInstanceId,
                templateKey: content.templateKey ?? CUSTOMER_NOTIFICATION_TEMPLATES[row.kind],
                values: content.values,
                // Absent rather than empty: Telegram draws an empty keyboard as a blank attachment.
                ...(content.buttons.length === 0 ? {} : { buttons: content.buttons }),
              })
            : await this.deps.messenger.sendFile(scope, {
                chatId: lookup.contact.chatId,
                botInstanceId: row.botInstanceId,
                kind: content.file.kind,
                source: {
                  kind: 'BYTES',
                  bytes: content.file.bytes,
                  fileName: content.file.fileName,
                  mimeType: content.file.mimeType,
                },
                caption: {
                  templateKey: CUSTOMER_NOTIFICATION_TEMPLATES[row.kind],
                  values: content.values,
                },
                ...(content.buttons.length === 0 ? {} : { buttons: content.buttons }),
              });

      const at = this.deps.clock.now();
      // FIX-03: where the wait went — the queue, or the Telegram call — one line per send.
      this.observeLatency(row, sendStartedAt, callStartedAt, at, result);

      /*
       * A rate limit: back on the queue, at Telegram's own time, with NO attempt spent.
       *
       * ADR 0030 §2. The attempt ceiling bounds definite refusals OF THIS MESSAGE, and
       * three bursts would otherwise fail a message Telegram never rejected on its
       * merits — in exactly the conditions that produce bursts.
       */
      if (result.outcome === 'RATE_LIMITED') {
        // The LATER of Telegram's retry_after and the lane's own back-off (WP20, brief
        // §3.1): never before Telegram asked, and never a zero-delay retry.
        const retryAt = new Date(
          at.getTime() + Math.max(result.retryAfterMs ?? 0, CUSTOMER_NOTIFICATION_BACKOFF_MS),
        );
        try {
          if (!result.partiallyDelivered) {
            await this.deps.uow.run(scope, async (tx) =>
              this.deps.notifications.deferUntil(scope, row.id, retryAt, at, tx),
            );
          }
        } finally {
          // The confirmed 429 applies to the bot even if storing this row's deferral fails.
          try {
            await this.deps.holdBroadcasts?.(
              scope,
              row.botInstanceId,
              result.retryAfterMs ?? 0,
              at,
            );
          } catch (error) {
            this.deps.logger.error(
              {
                err: diagnosticError(
                  error,
                  (cause) => databaseFailureKind(cause) ?? 'database.hold_write_failed',
                ),
                botInstanceId: row.botInstanceId,
              },
              'Telegram rate limit could not be shared with broadcasts',
            );
          }
        }
        // Still share the bot hold above, but leave a delivered prefix for review.
        if (!result.partiallyDelivered) return 'rateLimited';
      }

      const attemptsAfter = row.attempts + 1;
      /*
       * OPS-03: the transport proved that no connection to Telegram was made, so the customer
       * has nothing and a later send cannot duplicate. Asked again by itself, later each time,
       * at most `NEVER_SENT_MAX_ATTEMPTS` times; after that it is FAILED, which is definite.
       * Only for a fresh send: an edited order screen has already been changed.
       */
      const neverSent = answered === null && result.neverSent === true;
      const to = result.partiallyDelivered
        ? 'UNCONFIRMED'
        : result.outcome === 'DELIVERED'
          ? 'DELIVERED'
          : result.outcome === 'UNKNOWN'
            ? !neverSent
              ? 'UNCONFIRMED'
              : attemptsAfter >= NEVER_SENT_MAX_ATTEMPTS
                ? 'FAILED'
                : 'PENDING'
            : result.reason === 'RECIPIENT_UNAVAILABLE' ||
                result.reason === 'TEXT_OVER_BOUND' ||
                result.reason === 'CAPTION_OVER_BOUND' ||
                attemptsAfter >= CUSTOMER_NOTIFICATION_MAX_ATTEMPTS
              ? 'FAILED'
              : 'PENDING';

      // R11 B1: the words, rendered OUTSIDE the transaction (it reads templates) and only for a
      // delivery; null on any failure, which leaves the row delivered and out of the centre.
      const renderedText =
        to === 'DELIVERED'
          ? await this.renderedTextFor(
              scope,
              row,
              gatewayEdit?.values ?? content.values,
              gatewayEdit?.templateKey ?? content.templateKey,
              gatewayEdit === null && (answered !== null || content.file !== undefined),
            )
          : null;
      const recorded = await this.deps.uow.run(scope, async (tx) => {
        const moved = await this.deps.notifications.record(
          scope,
          row.id,
          to,
          {
            resolvedAt: to === 'PENDING' ? null : at,
            nextAttemptAt:
              to === 'PENDING'
                ? new Date(
                    at.getTime() +
                      (neverSent
                        ? Math.min(
                            NEVER_SENT_BACKOFF_MAX_MS,
                            neverSentBackoffMs(attemptsAfter) + Math.floor(Math.random() * 10_000),
                          )
                        : CUSTOMER_NOTIFICATION_BACKOFF_MS),
                  )
                : null,
            ...(renderedText === null ? {} : { renderedText }),
          },
          at,
          tx,
        );
        /*
         * HF-A7: a delivered file's handle is stamped and its staged bytes cleared in THIS
         * transaction, so "delivered" and "the bytes are gone" commit together. A delivery
         * whose answer carried no readable handle keeps the bytes until the retention sweep.
         */
        if (
          moved &&
          to === 'DELIVERED' &&
          content.file !== undefined &&
          result.file !== undefined &&
          content.fileDelivered !== undefined
        ) {
          await content.fileDelivered(result.file, at, tx);
        }
        return moved;
      });
      if (!recorded) return 'lost';

      return to === 'DELIVERED'
        ? 'delivered'
        : to === 'UNCONFIRMED'
          ? 'unconfirmed'
          : to === 'FAILED'
            ? 'failed'
            : 'pending';
    } catch (error: unknown) {
      if (error instanceof LostReplyClaim) return 'lost';
      /*
       * The lease stands and the row comes back later.
       *
       * Deliberately NOT recorded as an attempt: nothing was observed about the message.
       * One bad row must not take the pass down either, which is why this is per-row.
       */
      this.deps.logger.error(
        { err: error, notificationId: row.id, kind: row.kind },
        'customer notification send failed',
      );
      return 'errored';
    }
  }

  /**
   * R11 B1: the plain text of a message that has just been delivered, or `null`.
   *
   * Never throws: the customer HAS the message, and the lane's record of that must not hang
   * on a second render of its template. The cost of a failure is that this one message is
   * not listed in the centre; it is logged.
   */
  private async renderedTextFor(
    scope: TenantContext,
    row: CustomerNotificationRecord,
    values: TemplateValues,
    sentKey: TemplateKey | undefined,
    kindKeyForced: boolean,
  ): Promise<string | null> {
    if (this.deps.centreText === undefined) return null;
    /*
     * PR-6: a kind whose values carry a live credential (the reseller's one-time activation
     * link) is never stored: its words exist only in the Telegram message.
     */
    if (CUSTOMER_NOTIFICATION_TEXT_NOT_STORED.includes(row.kind)) return null;
    try {
      // The key the send path actually used: a text send uses `content.templateKey` when the
      // subject names one (an AI ticket reply is `bot.ticket.ai_replied`, not the kind's own);
      // an order-screen answer and a file caption always use the kind's key.
      const key = kindKeyForced
        ? CUSTOMER_NOTIFICATION_TEMPLATES[row.kind]
        : (sentKey ?? CUSTOMER_NOTIFICATION_TEMPLATES[row.kind]);
      const rendered = await this.deps.centreText.render(scope, key, values);
      return notificationCentreText(rendered, templateDefinition(key).format);
    } catch (error: unknown) {
      this.deps.logger.error(
        { err: error instanceof Error ? error.name : 'unknown', notificationId: row.id },
        'a delivered notification could not be rendered for the notification centre',
      );
      return null;
    }
  }

  /**
   * FIX-03: the latency breakdown of one send, from the three instants this pass holds —
   * the producer's commit (`created_at`, the same transaction as the fact), this pass's send
   * stamp, and Telegram's answer. Logged, never stored: the persisted columns already carry
   * `created_at` and `resolved_at` (`docs/payment-settlement-latency.md`), and a write here
   * would be a write on the hot path for a number nobody decides anything on.
   *
   * A first attempt that waited past the threshold is a WARNING, with the outcome on the
   * line, so a delay that is Telegram's (a 429, an unknown answer) reads differently from
   * one that is the dispatcher's. Never thrown: an observation cannot fail a send.
   */
  private observeLatency(
    row: CustomerNotificationRecord,
    sendStartedAt: Date,
    callStartedAt: Date,
    outcomeAt: Date,
    result: CustomerSendResult,
  ): void {
    try {
      const latency = notificationLatency(row.createdAt, sendStartedAt, callStartedAt, outcomeAt);
      const screenSettlingMs = Math.min(row.screenSettlingMs ?? 0, latency.queuedMs);
      const context = {
        notificationId: row.id,
        kind: row.kind,
        screenSettlingMs,
        queueExcludingScreenSettlingMs: latency.queuedMs - screenSettlingMs,
        subjectId: row.subjectId,
        attemptsBefore: row.attempts,
        outcome: result.outcome,
        ...(result.reason === undefined ? {} : { reason: result.reason }),
        ...latency,
      };
      const immediate = !CUSTOMER_NOTIFICATION_QUIET_HOURS[row.kind];
      if (
        notificationLatencyIsSlow(latency, row.attempts, immediate) &&
        this.deps.logger.warn !== undefined
      ) {
        this.deps.logger.warn(
          { ...context, thresholdMs: CUSTOMER_NOTIFICATION_LATENCY_WARN_MS },
          'customer notification waited longer than expected',
        );
        return;
      }
      this.deps.logger.info(context, 'customer notification latency');
    } catch {
      // An observation never costs a customer their message.
    }
  }
}
