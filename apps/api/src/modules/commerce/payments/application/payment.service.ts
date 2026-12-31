import { tetraPayPartialWalletCredit } from '../domain/tetrapay-provider-data.js';
import {
  ADMIN_CAPTURE_REASON_MAX_LENGTH,
  COMMERCE_ERROR_CODES,
  MAX_MONEY_AMOUNT_MINOR,
  PAYMENT_GATEWAY_DESCRIPTORS,
  PAYMENT_GATEWAY_PROVIDERS,
  TONPAYS_TELEGRAM_REVIEW_WINDOW_MS,
  PAYMENT_RECEIPT_MAX_PER_PAYMENT,
  PAYMENT_WINDOW_MINUTES_MIN,
  orderPurposeCreatesNewService,
  orderPurposeTargetsExistingService,
  ORDER_MACHINE,
  PAYMENT_PAGE_DEFAULT,
  PAYMENT_PAGE_MAX,
  RECEIPT_CAPTURE_MINUTES,
  SELF_CONTAINED_PAYMENT_METHODS,
  cashbackAmountMinor,
  errors,
  money,
  gatewayCustomerFeeMinor,
  topupCashbackReference,
  nextState,
  orderIdSchema,
  paymentIdSchema,
  paymentAbsenceSchema,
  paymentSituationOf,
  REFUND_REFUSAL_UNDECIDED,
  type PaymentOperation,
  type PaymentCaseReview,
  paymentOperationRequestSchema,
  type PaymentOperationRequest,
  type RefundRefusalReason,
  type PaymentOpsQueue,
  type PaymentSituationGuide,
  type ActorContext,
  type AuditWriter,
  type BotInstanceId,
  type Clock,
  type IdGenerator,
  type IdempotencyStore,
  type Money,
  type MoneyWire,
  type OperationId,
  type OperationalEventRecorder,
  type OrderId,
  type PaymentDestinationSnapshot,
  type PaymentId,
  type ReceiptDisposition,
  type PaymentMethod,
  type PermissionKey,
  type ReceiptCaptureId,
  type SalesCurrencyCode,
  type TenantContext,
  type UnitOfWork,
  type UserId,
  type OrderPurpose,
  type PaymentGatewayProvider,
  type PaymentPurpose,
  type LateDeliveryFallbackReason,
  conversionPolicyFor,
  effectiveMinorPerUnit,
  isSettingKey,
  parseUnitRatio,
  type GatewayConversionSpec,
  type ResolvedConversion,
  type SettingKey,
  type TonPaysPaymentLink,
  DEFAULT_TONPAYS_PAYMENT_LINK,
} from '@nexa/contracts';
import type { FxService } from '../../fx/application/fx.service.js';
import type { OrderCostCapture } from '../../costs/application/cost-capture.service.js';
import type { GrowthRecorder } from '../../growth/application/growth-recorder.js';
import type { ResellerService } from '../../resellers/application/reseller.service.js';
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { SettingsResolver } from '../../../control/settings/application/settings-resolver.js';
import type { CommercialActionRepository } from '../../commercial/application/ports.js';
import type { ProvisioningService } from '../../provisioning/application/provisioning.service.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import type {
  PaymentAccountRepository,
  PaymentDestinationRecord,
  PaymentDestinationRepository,
} from './account-ports.js';
import type { PaymentGatewayRecord } from './gateway-ports.js';
import type { OfferedGateway, PaymentGatewayService } from './payment-gateway.service.js';
import type { PaymentReceiptRepository, ReceiptCaptureRepository } from './receipt-ports.js';
import type {
  ExternalGatewayAdapter,
  GatewayCardTransferRepository,
  GatewayCredentialStore,
  GatewayInvoiceFxSnapshot,
  GatewayInvoiceRecord,
  GatewayProviderRequestRepository,
  GatewayInvoiceRepository,
  TonPaysV2Attempt,
} from './gateway-invoice-ports.js';
import type { ReceiptCreditRepository } from './receipt-credit-ports.js';
import { redactOperatorText } from '../../../../infrastructure/redaction.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import type { OrderRecord, OrderRepository } from '../../orders/application/ports.js';
import type { UndeliverableOrderRefunder } from '../../orders/application/undeliverable-order-refunder.js';
import type { RefundService } from './refund.service.js';
import type { CustomerRepository } from '../../customers/application/ports.js';
import type { WalletEntryRecord, WalletRepository } from '../../wallet/application/ports.js';
import { canCover, shortfallMinor } from '../../wallet/domain/balance.js';
import { gatewaySettlementDeadline, settlementRefusal } from '../domain/settlement.js';
import { resolveLatePaymentPolicy } from './late-credit-policy.js';
import {
  LATE_DELIVERY_ACTION,
  LATE_DELIVERY_ORDER_ACTION,
  LATE_DELIVERY_ORDER_HOLD_MS,
  LateDeliveryStop,
  lateDecisionOpen,
  lateDeliveryDecision,
  lateDeliveryFallbackOf,
  lateDeliveryKey,
  lateDeliveryTarget,
  type LateDeliveryTarget,
} from './late-delivery.js';
import {
  reconciliationEvidenceAllows,
  requiresProviderReference,
} from '../domain/gateway-reconciliation.js';
import {
  lateCreditAmountMatches,
  lateCreditReference,
  lateCreditStateDecision,
  recordedChargeApproves,
  type LateCreditBasis,
} from '../domain/late-credit.js';
import {
  GATEWAY_REVIEW_RECONCILED_CODE,
  GATEWAY_REVIEW_UNRESOLVED_CODE,
} from './gateway-payment.service.js';
import type {
  PaymentCursor,
  PaymentCustomerFee,
  PaymentCustomerIdentity,
  PaymentGatewaySignalRecord,
  PaymentPage,
  PaymentRecord,
  PaymentRepository,
  PaymentSearch,
} from './ports.js';

/** What an operator needs to read the payment list and a payment's detail. */
export const PAYMENT_VIEW_PERMISSION: PermissionKey = 'payments.view';

/**
 * What confirming an out-of-band transfer acts under.
 *
 * `receipts.review`, which is the frozen permission for exactly this and is HIGH. The
 * legacy receipt review records neither the reviewer nor the time (`UNK-PR-010`), so
 * "was this approved by a human" is unanswerable there; here the permission is charged,
 * the administrator is stored on the row and the timestamp is frozen by a trigger.
 */
export const PAYMENT_REVIEW_PERMISSION: PermissionKey = 'receipts.review';

/**
 * What a CUSTOMER-initiated payment command acts under.
 *
 * `maintenance.run`, the same key `ORDER_PLACE_PERMISSION` uses and for the reason
 * recorded there: this is system work triggered by a customer, `SYSTEM_JOB` holds that
 * one key and nothing else, and the check is MADE rather than skipped because
 * authorization is never decided by looking at an actor's type.
 */
export const PAYMENT_PLACE_PERMISSION: PermissionKey = 'maintenance.run';

/** The surface a customer's payment command arrives through. A constant, not a parameter. */
const CUSTOMER_NAMESPACE = 'TELEGRAM' as const;
/** The surface an operator's confirmation arrives through. */
const OPERATOR_NAMESPACE = 'WEB' as const;

/**
 * Who a wallet settlement is made under (Customer 360, §11.6). A customer paying their own
 * order is the default, unchanged. An operator's manual order passes
 * `MANUAL_ORDER_WALLET_SETTLEMENT` — `orders.manual.create` in the `WEB` namespace — and
 * otherwise runs exactly this path: the same customer lock, the same sufficiency check,
 * the same `PURCHASE` debit and the same refusal (never a refund) when it cannot be funded.
 */
export interface WalletSettlementAuthority {
  readonly permission: PermissionKey;
  /** Round 10, D1: `SCHEDULER` is the automatic-renewal worker's own namespace. */
  readonly namespace: 'WEB' | 'TELEGRAM' | 'SCHEDULER';
  /**
   * Run inside the settling transaction, after the money moved and before the key is
   * remembered — so whatever it writes (the manual order's own audit row, its extra
   * permission re-check) commits with the settlement or not at all, and a replay, which
   * never reaches the transaction, writes it no second time.
   */
  readonly inTransaction?: (
    tx: TransactionScope,
    settled: { readonly payment: PaymentRecord; readonly order: OrderRecord },
  ) => Promise<void>;
  /**
   * R12 F1 (Codex on #360): run FIRST in the settling transaction, before any other lock —
   * the automatic renewal locks the service's ROW here and refuses a service that is no longer
   * the claimed one. First, because every planner that locks a service takes its row before
   * the lifecycle lock (`ProvisioningService.planWithin`, the transfer, a refund request's
   * approval); taken after this settlement's lifecycle lock it was a lock cycle with a
   * TERMINATE being planned. A throw rolls everything back: nothing was debited yet.
   */
  readonly beforeSettlement?: (tx: TransactionScope) => Promise<void>;
  /**
   * NEXA-OWNER-BATCH-1 PR-5 (Codex P2 on #423): run in the settling transaction right AFTER
   * the customer's lock — so after the order's unclaimed transfers were withdrawn — and
   * before the balance is read. The late delivery writes its credit here: a credit written
   * earlier would take the customer's row before the transfer rows, the reverse of the
   * `row, then customer` order `signalTransferSent` takes, and the two would deadlock (40P01).
   */
  readonly afterCustomerLock?: (tx: TransactionScope) => Promise<void>;
}

export const CUSTOMER_WALLET_SETTLEMENT: WalletSettlementAuthority = {
  permission: PAYMENT_PLACE_PERMISSION,
  namespace: CUSTOMER_NAMESPACE,
};

export const MANUAL_ORDER_WALLET_SETTLEMENT: WalletSettlementAuthority = {
  permission: 'orders.manual.create',
  namespace: OPERATOR_NAMESPACE,
};

/**
 * Round 10, D1: an automatic renewal, settled by the worker as `SYSTEM_JOB` — the customer's
 * own permission (`maintenance.run`) in the `SCHEDULER` namespace, so the worker's keys and the
 * customer's never meet. Otherwise exactly this path: the same lock, the same sufficiency
 * check, the same `PURCHASE` debit, the same refusal (never a refund). The caller adds an
 * `inTransaction` hook that records the period renewed in the settling transaction itself.
 */
export const AUTO_RENEW_WALLET_SETTLEMENT: WalletSettlementAuthority = {
  permission: PAYMENT_PLACE_PERMISSION,
  namespace: 'SCHEDULER',
};

/** What a confirmation rests on, as `confirmAndSettle` writes it. */
export interface SettlementConfirmation {
  readonly evidenceKind:
    | 'WALLET_DEBIT'
    | 'AUTHORIZED_ZERO_PRICE'
    | 'OPERATOR_REVIEW'
    | 'GATEWAY_INQUIRY'
    | 'GATEWAY_CALLBACK'
    | 'RECONCILIATION';
  readonly evidenceNote: string | null;
  readonly confirmedByAdminId: string | null;
  readonly confirmedAt: Date;
}

/**
 * The digital shop's half of a settlement: its instance of this service moves the payment by the
 * same rules and hands over here instead of provisioning a VPN service. Runs in the settling
 * transaction, after the payment is CONFIRMED and with its order and customer locked.
 */
export type SettleDigitalOrder = (
  scope: TenantContext,
  actor: ActorContext,
  input: { readonly payment: PaymentRecord; readonly order: OrderRecord; readonly now: Date },
  tx: TransactionScope,
) => Promise<void>;

export interface PaymentServiceDeps {
  readonly settleDigital?: SettleDigitalOrder;
  readonly repository: PaymentRepository;
  readonly orders: OrderRepository;
  readonly wallet: WalletRepository;
  /** The allowance below zero, read under the wallet lock: zero since credit was removed. */
  readonly resellers: Pick<ResellerService, 'creditAllowance'>;
  readonly resellerTiers?: {
    orderSettled(
      scope: TenantContext,
      order: OrderRecord,
      now: Date,
      tx: TransactionScope,
    ): Promise<boolean>;
  };
  /** W12: copies the stated costs onto the settled order. It never fails the settlement. */
  readonly costs?: OrderCostCapture;
  /** W11: which campaign link this sale counts for. It never fails the settlement either. */
  readonly attribution?: Pick<GrowthRecorder, 'orderSettled'>;
  /**
   * Where an out-of-band transfer is to be sent, chosen inside the issuing transaction.
   *
   * The READ half only. This module chooses a destination and must never be able to
   * create, edit or promote one — that is `PaymentAccountService`'s, under
   * `payments.accounts.edit`, and a payment path holding the write would put a card
   * number within reach of a customer-initiated command.
   */
  readonly accounts: Pick<PaymentAccountRepository, 'selectDestination' | 'hasEnabled'>;
  /**
   * Which payment ROUTE a customer may use, and what amounts it accepts (Phase 5C).
   *
   * Two methods, narrowed, so this module can consult a route and cannot configure one:
   * `payments.gateways.edit` is Finance's, and a payment path holding it would put the
   * tenant's eligibility rules in reach of a customer-initiated command.
   *
   * REQUIRED, not optional. It was written optional first, on the reasoning that several
   * entrypoints construct a `PaymentService` — and that reasoning was simply wrong:
   * there is exactly one construction site, in `container.ts`. An optional dependency
   * would therefore have bought nothing and cost the thing that matters, because the
   * only way to reach the `undefined` branch is to forget the wiring, and a top-up
   * issued with no route evaluated is an unbounded invoice this installation never
   * agreed to. Required makes that a compile error instead.
   */
  readonly gateways: Pick<
    PaymentGatewayService,
    | 'offer'
    | 'assertAmountAccepted'
    | 'methodIsOffered'
    | 'routesFor'
    | 'manualTransferFeeBasisPoints'
    | 'phoneVerificationRequired'
  >;
  /** Freezes that destination onto the payment, in the same transaction. */
  readonly destinations: Pick<PaymentDestinationRepository, 'capture' | 'findByPayment'>;
  /**
   * Opens the receipt-upload window, in the transaction that records the claim.
   *
   * The WHOLE port, not a narrowed read, because this module is the one that opens a
   * window and the one that must be able to close a superseded one. `ReceiptService`
   * holds the same port and does the closing on the other side.
   *
   * In the same transaction as the claim for one reason: the reply asks the customer to
   * send a file, and a reply that asked for one with no window on record would be
   * answered with "nothing was expected" — the refusal for a file nobody asked for,
   * given to a customer who was asked.
   */
  readonly receiptCaptures: ReceiptCaptureRepository;
  /**
   * COUNTING receipts, and nothing else — a narrowed read, so this module still cannot
   * file one. The count is what stops a window being promised to a customer whose
   * payment already holds every receipt it may; `PaymentReceiptRepository` entire
   * would put `attach` in reach of the module that records claims, which is the
   * separation the port above describes.
   */
  readonly receipts: Pick<PaymentReceiptRepository, 'countForPayment'>;
  /**
   * Whether a FAILED payment was a receipt's credit-to-wallet (D2) — READ only, so this
   * module can tell a rejection's loser that a credit won and cannot record one itself.
   */
  readonly receiptCredits: Pick<ReceiptCreditRepository, 'findByPayment'>;
  /**
   * Read to refuse a BLOCKED customer INSIDE the transaction that would move their money.
   *
   * `OrderService` has held this since 4B and payments did not, which left a block
   * stopping a customer placing new orders while leaving them free to spend the balance
   * on the ones they already had. The surface checks on arrival and an operator can
   * block between that check and this write — `REFUSAL_REPLIES` already says exactly
   * that for the order codes, and the sentence was false for the payment codes beside
   * them.
   */
  readonly customers: CustomerRepository;
  /**
   * Plans the service a settled order is owed, in the settling transaction.
   *
   * A dependency of payments on provisioning, and not the other way round, because the
   * settlement is the fact that causes the service — and because the alternative, a
   * provisioning module that watched for settled orders, would have to re-derive
   * "settled" from a row it does not own.
   */
  readonly provisioning: ProvisioningService;
  /**
   * Reads the invoice line a commercial order carries, so settlement can tell which
   * service it acts on.
   *
   * A NARROW port — the read alone — for the reason `PanelDirectory` is narrow: this
   * module has no business writing a commercial action, and depending on the whole
   * repository would put the write within reach of the one path that must never take it.
   */
  readonly commercialActions: Pick<CommercialActionRepository, 'findByOrderId'>;
  readonly guard: PermissionGuard;
  readonly isOwner?: (
    scope: TenantContext,
    actor: ActorContext,
    tx?: TransactionScope,
  ) => Promise<boolean>;
  /**
   * Reads `sales.payment_window_minutes`, and nothing else.
   *
   * The window a manual transfer is held open for. Here rather than as a constant
   * because the owner fixed a CEILING rather than a value — at most one hour — so a
   * tenant selling into a market where bank transfers clear slowly may shorten it and
   * nobody may lengthen it past what the owner set.
   */
  readonly settings: SettingsResolver;
  /**
   * NEXA-OWNER-BATCH-1 PR-5: whether a late approval's order is still SELLABLE — its product
   * orderable by this customer now, by the catalogue's own rule (`unorderableReason`), read in
   * the delivery's transaction. Absent: never sellable, so a delivery goes to the wallet.
   */
  readonly lateDeliveryCatalog?: {
    sellable(scope: TenantContext, order: OrderRecord, tx: TransactionScope): Promise<boolean>;
  };
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  /**
   * The lane that tells a customer their transfer was not accepted.
   *
   * `OQ-4G-01`: 4G made the rejection reachable and nothing told the customer, so they
   * met it by tapping a dead button. Enqueued inside the rejection's own transaction.
   */
  readonly notifier: CustomerNotifier;
  /**
   * Gives the money back when this installation cannot deliver what was bought.
   *
   * One collaborator rather than five calls, because the state change, the ledger
   * entry, the released slot, the event and the customer's message all have to
   * happen together and there are two lanes that need them: see
   * `UndeliverableOrderRefunder`.
   */
  readonly undeliverable: UndeliverableOrderRefunder;
  /**
   * The ONE credit path (`RefundService.refundUndeliverable`), for the reconciliation of an
   * UNKNOWN gateway payment whose order another payment has already settled: the money
   * moved, so it is returned to the wallet (OQ-TPTG-17, decided).
   *
   * And `refusalOf`: the refund service's own answer to "would an operator refund be refused",
   * passed through to the situation guide (review of PR #248, CX4) rather than re-derived.
   */
  readonly refunds: Pick<RefundService, 'refundUndeliverable' | 'refusalOf'>;
  /** Where an undecided refund refusal is reported (`refundRefusalForGuide`). */
  readonly logger?: { warn: (context: Record<string, unknown>, message: string) => void };
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly outbox: OutboxWriter;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Derives a payment's reference from an idempotency key. See `referenceFor`. */
  readonly operationId: (idempotencyKey: string) => OperationId;
  /**
   * The external gateway's side of an attempt (WP11A): opened in the transaction that
   * creates the payment, and read to hand an open attempt back. This module writes the
   * row's FIRST state only; the invoice lane owns everything after.
   */
  readonly operatorCancels?: Pick<GatewayProviderRequestRepository, 'request'>;
  readonly gatewayInvoices: Pick<
    GatewayInvoiceRepository,
    | 'open'
    | 'findOpenAttempt'
    | 'findOpenTonPaysCustomerInvoice'
    | 'findByPayment'
    | 'requestReconcileInquiry'
    | 'requestInquiry'
    | 'markLateCredited'
    | 'lockByProviderOrderId'
    | 'recordOutcome'
    | 'closeTonPaysV2Rejection'
    | 'recordTetraPayWalletApplication'
    | 'providerOrderIdTaken'
    | 'customerNumberFor'
  >;
  /**
   * TonPays Telegram (§9.6.3 c): the two rows the acknowledgement's own transaction also
   * writes — the submission that opened the review, and the capture windows it closes.
   */
  readonly cardTransfer: Pick<
    GatewayCardTransferRepository,
    'decideSubmission' | 'markOpenedReview' | 'closeCapturesForPayment'
  >;
  /**
   * The adapter for a provider, or null for a route that is not an external gateway.
   * Consulted for the three things an attempt needs before any call: the amount in the
   * provider's unit, a fresh provider order id, and the attempt's lifetime.
   */
  readonly gatewayAdapters: (
    provider: PaymentGatewayProvider,
  ) => Pick<
    ExternalGatewayAdapter,
    'unit' | 'providerAmountOf' | 'newOrderId' | 'newCustomerNumber' | 'attemptLifetimeMs'
  > | null;
  /** Whether a route's API key is stored — READ only; never the key. */
  readonly gatewayCredentials: Pick<GatewayCredentialStore, 'setAt' | 'lockTonPaysV2Account'>;
  /**
   * The central exchange rate (package FX), for a route whose conversion resolves to
   * `CENTRAL_FX`: the quote is READ inside the attempt's transaction and snapshotted
   * onto the invoice, and a stale one's use is recorded in the same transaction. Nothing
   * here dials a source — that is the worker's lane.
   */
  readonly fx: Pick<FxService, 'quoteFor' | 'recordStaleUse'>;
}

/**
 * The `reason` a `PAYMENT_GATEWAY_UNAVAILABLE` refusal carries when a central-rate route
 * has no usable quote (package FX). The Telegram surface answers it with its own sentence.
 */
export const FX_UNAVAILABLE_REASON = 'FX_UNAVAILABLE';

/** A previous Telegram invoice needs attention before another provider attempt can be issued. */
export class OpenTonPaysInvoice extends Error {
  constructor(readonly paymentId: PaymentId) {
    super('A previous payment invoice is open.');
  }
}

/**
 * An external-gateway attempt as the customer's command answers it: the payment and the
 * gateway's side of it. `reissued` is true when an open attempt was handed back.
 */
export interface GatewayAttempt {
  readonly payment: PaymentRecord;
  readonly invoice: GatewayInvoiceRecord;
  readonly reissued: boolean;
}

/**
 * How a gateway approval was received by the one settlement path (WP11A §5.5).
 *
 * - `SETTLED` — this call confirmed the payment and settled the order, or credited the
 *   wallet. Settled includes the automatic undeliverable refund to the wallet: the money
 *   moved, and the order took one of its two terminal outcomes.
 * - `ALREADY_CONFIRMED` — somebody got there first; nothing further happened.
 * - `NOT_ELIGIBLE` — nothing happened, and `reason` says why: the attempt's deadline
 *   passed, the payment was already closed another way, or its order is no longer
 *   awaiting payment. The caller records this as an anomaly and moves no money.
 */
export type GatewayConfirmation =
  | {
      readonly outcome: 'SETTLED';
      readonly payment: PaymentRecord;
      /** The settled order's purpose; absent for a top-up. Evidence only (FIX-01). */
      readonly orderPurpose?: OrderPurpose;
      /** R12 F1: the order's other open link attempts this settlement closed. */
      readonly closedSiblings?: readonly PaymentId[];
    }
  | { readonly outcome: 'ALREADY_CONFIRMED'; readonly payment: PaymentRecord }
  | {
      readonly outcome: 'NOT_ELIGIBLE';
      readonly reason:
        | 'DEADLINE_PASSED'
        | 'PAYMENT_NOT_PENDING'
        | 'NOT_A_GATEWAY_PAYMENT'
        | 'ORDER_NOT_AWAITING_PAYMENT'
        /*
         * R5A item 4: this payment's late approval was already credited to the wallet
         * (`<paymentId>:late-credit`). It never also settles its order or top-up.
         */
        | 'LATE_CREDIT_ALREADY_APPLIED'
        /*
         * R12 F1 item 6: a recorded charge (Stars) that Telegram reported refunded before it
         * settled. Never settled; recorded as a late completion for the operator.
         */
        | 'PROVIDER_PAYMENT_REFUNDED'
        /*
         * CentralPay: the provider reference the lane bound is not this attempt's under the
         * payment's lock — the money is not provably this payment's. Held, never settled.
         */
        | 'PROVIDER_REFERENCE_MISMATCH';
      readonly payment: PaymentRecord;
    };

/**
 * R5A item 4: the answer of `creditLateGatewayApproval`.
 *
 * - `CREDITED` — the payment's late credit exists: this call wrote it (`credited`), or an
 *   earlier call had (a webhook, a repeated inquiry, a polling pass or a replica racing this
 *   one) and nothing more happened. The wallet holds the payment's amount ONCE either way.
 * - `NOT_ELIGIBLE` — nothing moved, and `reason` says why. The caller records the approval as
 *   a late completion for an operator, exactly as it did before the credit existed.
 */
export type LateGatewayCredit =
  | {
      readonly outcome: 'CREDITED';
      readonly payment: PaymentRecord;
      readonly entryId: string;
      readonly amount: Money;
      /** True only for the call that wrote the ledger entry. */
      readonly credited: boolean;
    }
  | {
      readonly outcome: 'NOT_ELIGIBLE';
      readonly reason: LateCreditRefusal;
      readonly payment: PaymentRecord;
    };

/** Why a late approval was not credited (and so not delivered either). */
export type LateCreditRefusal =
  | 'NOT_A_GATEWAY_PAYMENT'
  | 'ROUTE_HAS_NO_LATE_CREDIT'
  /* The route's policy is REVIEW (the old switch OFF): an operator decides. */
  | 'SETTING_OFF'
  | 'APPROVAL_NOT_VERIFIED'
  | 'ALREADY_CONFIRMED'
  | 'PAYMENT_CLOSED'
  | 'STILL_PAYABLE'
  | 'AMOUNT_MISMATCH'
  | 'CURRENCY_UNSUPPORTED';

/**
 * NEXA-OWNER-BATCH-1 PR-5: the answer of `deliverLateGatewayApproval`.
 *
 * - `DELIVERED` — this call paid the order's service from the late credit (one transaction).
 * - `CREDITED` — the WALLET path ran instead: `fallbackReason` says why (null for a top-up,
 *   whose wallet IS its delivery). The money is in the wallet once.
 * - `ALREADY_SETTLED` — the payment's late credit already existed: a delivery or a credit
 *   happened before, once, and nothing moved now.
 * - `DEFERRED` — the payment is still PENDING just past its deadline; nothing moved, and the
 *   lane asks again once the expiry sweep has closed it.
 * - `NOT_ELIGIBLE` — the credit's own refusal; nothing moved (a late completion, as before).
 */
export type LateGatewayDelivery =
  | { readonly outcome: 'DELIVERED'; readonly paymentId: PaymentId; readonly orderId: OrderId }
  | {
      readonly outcome: 'CREDITED';
      readonly paymentId: PaymentId;
      readonly fallbackReason: LateDeliveryFallbackReason | null;
      readonly credit: LateGatewayCredit;
    }
  | {
      readonly outcome: 'ALREADY_SETTLED';
      readonly paymentId: PaymentId;
      /** An operator's retried request (the same idempotency key): answered, not refused. */
      readonly replayed?: boolean;
    }
  | { readonly outcome: 'DEFERRED'; readonly paymentId: PaymentId }
  | {
      readonly outcome: 'NOT_ELIGIBLE';
      readonly paymentId: PaymentId;
      readonly reason: LateCreditRefusal | string;
    };

/** The audit action of every late credit this path writes. */
export const GATEWAY_LATE_CREDIT_ACTION = 'payment.gateway_late_credit';
/** NEXA-OWNER-BATCH-1 PR-5: the audit action of an operator's late-completion decision. */
export const LATE_DECISION_ACTION = 'payment.late_decision';

/**
 * R12 F1: the routes whose open attempts an order's settlement closes — approved by the
 * provider's inquiry and paid on a LINK. A card transfer keeps its receipt path (the customer
 * may already have transferred), and a Stars invoice is charged by Telegram itself.
 */
const LINK_INQUIRY_PROVIDERS: readonly PaymentGatewayProvider[] = PAYMENT_GATEWAY_PROVIDERS.filter(
  (provider) =>
    PAYMENT_GATEWAY_DESCRIPTORS[provider].approval === 'INQUIRY' &&
    PAYMENT_GATEWAY_DESCRIPTORS[provider].invoiceForm === 'LINK',
);

/** The one TonPays V2 checkout that may name its payer by something other than a Telegram id. */
function isCustomWeb({ paymentMode }: TonPaysV2Attempt): boolean {
  return paymentMode.mode === 'custom' && paymentMode.source === 'web';
}

/** How many random order ids a `numericIdentity` attempt draws before refusing (§3). */
const NUMERIC_ORDER_ID_DRAWS = 5;

/** The action every gateway audit row carries, one per command. */
const GATEWAY_REQUEST_ACTION = 'payment.gateway_request';
const GATEWAY_CONFIRM_ACTION = 'payment.gateway_confirm';
const GATEWAY_FAIL_ACTION = 'payment.gateway_fail';
/** TonPays Telegram (§9.4): the review window and the reconciliation of an UNKNOWN payment. */
const PROVIDER_REVIEW_ACTION = 'payment.provider_review_started';
export const RECONCILE_CONFIRM_ACTION = 'payment.reconcile_confirmed';
export const RECONCILE_FAIL_ACTION = 'payment.reconcile_failed';
/**
 * An operator's "ask the provider again". Exported because its SUCCESS rows with
 * `after.requested = true` are the payment timeline's durable record of each request: the
 * invoice's `reconcile_inquiry_requested_at` is cleared by the inquiry that answers it.
 */
export const RECONCILE_INQUIRY_ACTION = 'gateway_invoice.reconcile_inquiry_requested';

/** What reconciling an UNKNOWN gateway payment acts under (OQ-TPTG-19). */
export const PAYMENT_RECONCILE_PERMISSION: PermissionKey = 'payments.reconcile';

type ListPaymentOperation = Exclude<PaymentOperation, PaymentCaseReview['action']>;

/** An operator's "ask the provider again" is spaced at least this far apart. */
const RECONCILE_INQUIRY_SPACING_MS = 60_000;

/**
 * What a customer's payment command carries. An ORDER ID AND NOTHING ELSE.
 *
 * There is deliberately no amount, no currency and no customer here, and that absence
 * IS the invariant: a Telegram callback is an intent and an identifier, never a
 * quantity. Every figure that decides how much money moves is re-read from the database
 * inside the transaction that moves it — the amount and currency from
 * `orders.total_amount` and `orders.currency`, which `nexa_orders_snapshot_guard` froze
 * at confirmation, and the owner from the order row rather than from the update.
 *
 * A field added here would be a field a client could set.
 */
export interface PaymentIntent {
  readonly idempotencyKey: string;
  readonly orderId: string;
}

/**
 * What a customer's TOP-UP command carries: an amount, and it is the one exception to
 * the rule above — so here is why it is not a hole in it.
 *
 * A top-up has no order to read a figure off, so the amount has to come from somewhere.
 * It comes from `wallet.topup.presets`, and this field is MATCHED against that list
 * rather than believed: `requestWalletTopup` refuses anything the tenant does not
 * currently offer, in the currency it sells in. So the authority is still server-side
 * configuration; the tap only says WHICH of the offered amounts the customer pressed.
 *
 * An INDEX into the list would have been the smaller field and the worse one: indexes
 * are positional, so an operator reordering or editing the presets between the keyboard
 * being drawn and the button being tapped would invoice an amount the customer never
 * chose. A stale amount is refused with `TOPUP_NOT_OFFERED`; a stale index would be
 * silently honoured as a different amount.
 */
export interface WalletTopupIntent {
  readonly idempotencyKey: string;
  /** Minor units. Money is never a float and never a bare number in this codebase. */
  readonly amountMinor: bigint;
}

/**
 * What a customer's TYPED top-up carries (customer UX completion §F): the figure they
 * gave, already parsed into money by `parseCustomerAmount`, and the route they chose.
 *
 * The amount is `Money` rather than bare minor units because it did not come from
 * configuration: it is the customer's own figure, and the currency it was parsed in has
 * to travel with it so the service can refuse one in a denomination this installation
 * does not sell in. The provider is a member of the closed catalogue; whether that
 * route is offered for THIS top-up is re-decided inside the transaction.
 */
export interface WalletTopupTypedIntent {
  readonly idempotencyKey: string;
  readonly amount: Money;
  readonly provider: PaymentGatewayProvider;
}

/**
 * A pending transfer and the destination it was ISSUED against.
 *
 * Returned as a pair rather than as a payment the surface then looks a destination up
 * for, so there is no call site that can render an instruction without one. The pairing
 * is what makes "the message says where to send the money" a type rather than a habit.
 *
 * `destination` is null for a payment created before 5A existed. The surface falls back
 * to `bot.payment.manual_instructions` for exactly those, which is the only thing it can
 * truthfully say about a payment whose destination was never recorded.
 */
export interface ManualTransferInstruction {
  readonly payment: PaymentRecord;
  readonly destination: PaymentDestinationSnapshot | null;
}

/** What an operator's confirmation carries. Also no amount — see `PaymentRepository.confirm`. */
export interface ManualConfirmation {
  readonly idempotencyKey: string;
  readonly note: string;
  /**
   * Set by every RECEIPT-REVIEW caller: the transfer must carry a stored receipt, checked
   * inside the transaction. A forged callback naming a pending transfer the customer never
   * sent evidence for is refused `PAYMENT_STATE_INVALID` (`reason: NO_RECEIPT`) and the
   * transfer stays an ordinary pending one. Receipts are append-only
   * (`payment_receipts_no_delete`), so a receipt seen here cannot vanish before the commit.
   */
  readonly requireReceipt?: true;
}

/**
 * What an operator's REJECTION carries. A note, and nothing else.
 *
 * No amount for the reason a confirmation carries none, and no reason CODE: a closed
 * list would be this module inventing a taxonomy of why bank transfers fail, and the
 * operator is the one who just read the statement. `rejectPaymentRequestSchema` states
 * the same on the wire.
 */
export interface ManualRejection {
  readonly idempotencyKey: string;
  /**
   * WHY, and it is MANDATORY (File 01 §7, the owner's correction to the WP10 follow-up): the
   * customer's `PAYMENT_REJECTED` sentence reads it back from `resolution_note`. Trimmed, one
   * to `ADMIN_CAPTURE_REASON_MAX_LENGTH` characters; anything else is refused before any write.
   */
  readonly note: string;
  /** As `ManualConfirmation.requireReceipt`: a receipt-review rejection needs a stored receipt. */
  readonly requireReceipt?: true;
}

/**
 * What a customer's WITHDRAWAL carries: a payment id and an idempotency key.
 *
 * A payment id rather than an order id, unlike `PaymentIntent`, because a withdrawal
 * names the thing being withdrawn. It is still only an IDENTIFIER — the ownership, the
 * state and the money are all re-read from the row inside the transaction, and there is
 * no field here a client could use to say anything about any of them.
 */
export interface PaymentWithdrawal {
  readonly idempotencyKey: string;
  readonly paymentId: string;
}

/**
 * A customer saying they have sent the transfer. The same two fields, a different verb.
 *
 * Its own type rather than a reuse of `PaymentWithdrawal`, because the two commands
 * mean opposite things and a shared type is one rename away from a surface calling the
 * wrong one with a name that still reads correctly.
 */
export interface PaymentSentSignal {
  readonly idempotencyKey: string;
  readonly paymentId: string;
  /**
   * The bot this tap arrived on, which is the bot the upload window belongs to.
   *
   * Carried on the command rather than read from `TenantContext.botInstanceId`, which is
   * nullable: a window opened under one bot and looked for under another would answer a
   * customer's photo with "nothing was expected", and a nullable field makes that a
   * runtime possibility instead of a compile error. It is an identifier and nothing else
   * — the customer, the payment and the amount are all re-read from rows.
   */
  readonly botInstanceId: BotInstanceId;
}

/**
 * The claim, and the upload window it opened.
 *
 * A pair rather than a payment the surface then opens a window for, the same shape and
 * for the same reason as `ManualTransferInstruction`: there is no call site that can ask
 * a customer for a receipt without a window existing, because the type does not offer
 * one.
 *
 * `receiptWindow` is null in two real cases, and the surface says something different in
 * each: a redelivered tap whose window has since closed, and a payment already past its
 * own deadline — where a window would be asking for evidence nobody could act on.
 */
export interface TransferSignalResult {
  readonly payment: PaymentRecord;
  readonly receiptWindow: ReceiptWindow | null;
}

/** Roadmap E1: one payment's situation guide, and the queues it was derived beside. */
export interface PaymentSituationRead {
  readonly guide: PaymentSituationGuide;
  readonly queues: readonly PaymentOpsQueue[];
}

export interface ReceiptWindow {
  readonly expiresAt: Date;
  /** What the customer is told, so the sentence and the deadline cannot disagree. */
  readonly minutes: number;
}

/**
 * When the upload window closes: the sooner of `RECEIPT_CAPTURE_MINUTES` and the
 * payment's own deadline.
 *
 * Null when that instant is not after `now`. Two things produce it — a payment still
 * `PENDING` past its deadline because the sweep has not reached it, and a window of zero
 * minutes — and in both a window would accept evidence for something already over.
 * `receipt_captures_expiry_check` refuses `expires_at <= opened_at` one layer down, so
 * this returning null is what keeps that from being a 500.
 *
 * A NULL payment deadline means the payment has none, and then the cap is the only bound
 * there is — the same reading `paymentDeadline` gives a null order deadline, and the
 * reason this takes `Date | null` rather than making the caller decide.
 *
 * Pure and module-level so the rule is one expression rather than two branches at the
 * call site, exactly as `paymentDeadline` is.
 */
export function receiptWindowExpiry(now: Date, paymentExpiresAt: Date | null): Date | null {
  const capped = new Date(now.getTime() + RECEIPT_CAPTURE_MINUTES * 60_000);
  const chosen =
    paymentExpiresAt !== null && paymentExpiresAt.getTime() < capped.getTime()
      ? paymentExpiresAt
      : capped;
  return chosen.getTime() > now.getTime() ? chosen : null;
}

/**
 * How many minutes to tell the customer they have.
 *
 * Rounded UP and floored at one. Down would say "you have 29 minutes" for 29 minutes and
 * 59 seconds, and a truthful zero is useless to somebody holding a phone — the caller
 * only reaches this with a window that is genuinely open.
 */
export function receiptWindowMinutes(expiresAt: Date, now: Date): number {
  return Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 60_000));
}

export interface PaymentListQuery {
  readonly limit?: number;
  readonly cursor?: PaymentCursor;
  readonly search: PaymentSearch;
}

/**
 * The deadline a manual transfer carries: the EARLIER of the order's and the window's.
 *
 * Pure and module-level so it can be tested without a service, and so the rule is one
 * expression rather than two branches at the call site. A null order deadline means the
 * order has none, in which case the payment window is the only bound there is — and it
 * is still a bound, which is the difference between this and the `order.expiresAt` this
 * replaced.
 */
export function paymentDeadline(
  orderExpiresAt: Date | null,
  now: Date,
  windowMinutes: number,
): Date {
  const window = new Date(now.getTime() + windowMinutes * 60_000);
  if (orderExpiresAt === null) return window;
  return orderExpiresAt.getTime() < window.getTime() ? orderExpiresAt : window;
}

/**
 * The customer's fee on one payment: the rate, the fee it makes on the principal (half-up, on
 * `bigint`, by the one function in contracts) and the payable the invoice asks for. Used by
 * the external gateways (WP18) and, since R6 item 4, the manual card-to-card route — one
 * calculation, so the two cannot disagree about what "10 %" is. The principal stays the
 * payment's `amount`.
 *
 * A payable past the largest amount a money column holds is refused HERE, as a domain answer,
 * before anything is written (Codex review of #82): the principal and the rate each passed
 * their own bound, their sum need not, and the database's numeric overflow is not an answer a
 * customer or an operator can read.
 */
function customerFeeSnapshot(principal: Money, basisPoints: number): PaymentCustomerFee {
  const fee = gatewayCustomerFeeMinor(principal.amountMinor, basisPoints);
  if (principal.amountMinor > MAX_MONEY_AMOUNT_MINOR - fee) {
    throw errors.conflict(
      COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
      'This amount cannot be paid through this route.',
      { reason: 'AMOUNT_NOT_REPRESENTABLE' },
    );
  }
  return {
    basisPoints,
    fee: money(fee, principal.currency),
    payable: money(principal.amountMinor + fee, principal.currency),
  };
}

/** The administrator behind an actor, or null for a flow. `confirmed_by_admin_id` is an FK. */
function adminIdOf(actor: ActorContext): string | null {
  return actor.type === 'WEB_ADMIN' || actor.type === 'TELEGRAM_ADMIN' ? actor.id : null;
}

/**
 * Payments, and the settlement they fund.
 *
 * Two customer paths and one operator path, and every one of them commits the money,
 * the payment and the order state in ONE transaction. There is no arrangement of
 * failures that leaves money moved and an order unpaid, or an order paid and no money:
 * a partial commit is not a state this code can be in, because there is no second
 * commit to fail.
 *
 * **No external network call happens inside any of these transactions.** There is
 * nothing to call — the two rails this release implements need no third party, which is
 * why they are the two. A gateway is refused rather than simulated.
 *
 * ## What this does NOT do
 *
 * **It touches no panel and contacts no provider.** Settling an order moves it to
 * `PAID` and, in the same transaction, RECORDS that a service is owed — a row in
 * `PENDING_PROVISION` and an operation in `PLANNED`, written by
 * `ProvisioningService.planForSettledOrder`. Not one byte leaves this process on this
 * path; the `provisioner` role picks the work up afterwards, outside every transaction.
 *
 * So no message this sends may tell a customer their service is ready. It is not, and
 * a product that claims an effect that did not happen is the defect class this codebase
 * is organised around. The announcement is the delivery sweep's, after a provider has
 * actually answered.
 */
export class PaymentService {
  constructor(private readonly deps: PaymentServiceDeps) {}

  /** A page of payments for an operator. Reading money is `payments.view`. */
  async list(
    scope: TenantContext,
    actor: ActorContext,
    query: PaymentListQuery,
  ): Promise<PaymentPage> {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION);
    const limit = Math.min(Math.max(query.limit ?? PAYMENT_PAGE_DEFAULT, 1), PAYMENT_PAGE_MAX);
    return this.deps.repository.list(scope, query.search, limit, query.cursor ?? null);
  }

  /**
   * Round 9, C5: one of the customer's OWN payments, or null — the same null for another
   * customer's payment and one that does not exist, so an id is no oracle. Under the
   * customer's own permission; a read, as `ReceiptService.filedForCustomer` reads it.
   */
  async paymentForCustomer(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    id: string,
  ): Promise<PaymentRecord | null> {
    await this.deps.guard.check(scope, actor, PAYMENT_PLACE_PERMISSION);
    const parsed = paymentIdSchema.safeParse(id);
    if (!parsed.success) return null;
    const payment = await this.deps.repository.findById(scope, parsed.data);
    return payment === null || payment.customerId !== customerId ? null : payment;
  }

  /**
   * Round 9, C5 (owner correction 2026-10-25): the customer's OWN payments, newest first,
   * for the mini app. The operator list's repository read, narrowed to this one customer by
   * the search it already supports, under the customer's own permission
   * (`PAYMENT_PLACE_PERMISSION`, `maintenance.run`) — never `payments.view`. The id is the
   * authenticated customer's, never a client's.
   */
  async historyForCustomer(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    query: { readonly limit?: number; readonly cursor?: PaymentCursor | null },
  ): Promise<PaymentPage> {
    await this.deps.guard.check(scope, actor, PAYMENT_PLACE_PERMISSION);
    const limit = Math.min(Math.max(query.limit ?? PAYMENT_PAGE_DEFAULT, 1), PAYMENT_PAGE_MAX);
    return this.deps.repository.list(scope, { customerId }, limit, query.cursor ?? null);
  }

  /**
   * Who a page of payments' customers are on Telegram, for the Web Admin's list and
   * detail (Payment File 02 §21, D7). Reading payments is `payments.view`, and this is
   * part of reading them.
   */
  async customerIdentities(
    scope: TenantContext,
    actor: ActorContext,
    payments: readonly PaymentRecord[],
  ): Promise<ReadonlyMap<UserId, PaymentCustomerIdentity>> {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION);
    return this.deps.repository.customerIdentities(
      scope,
      payments.map((payment) => payment.customerId),
    );
  }

  /**
   * How each payment's receipt left review, derived (WP10 follow-up §5). Charged like every
   * other read of a payment, and one query for a page.
   */
  async receiptDispositions(
    scope: TenantContext,
    actor: ActorContext,
    payments: readonly Pick<PaymentRecord, 'id'>[],
  ): Promise<ReadonlyMap<PaymentId, ReceiptDisposition>> {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION);
    return this.deps.repository.receiptDispositions(
      scope,
      payments.map((payment) => payment.id),
    );
  }

  /**
   * What each gateway attempt on a page last recorded (Payment Operations Center): states,
   * codes and times. Charged like every other read of a payment; one query for a page.
   */
  async gatewaySignals(
    scope: TenantContext,
    actor: ActorContext,
    payments: readonly PaymentRecord[],
  ): Promise<ReadonlyMap<PaymentId, PaymentGatewaySignalRecord>> {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION);
    return this.deps.repository.gatewaySignals(
      scope,
      payments.filter((payment) => payment.method === 'GATEWAY').map((payment) => payment.id),
    );
  }

  /**
   * Roadmap E1 (`docs/payments-under-review-ux.md`): each payment's situation, from the ONE
   * classifier (`paymentSituationOf`) over facts read in ONE statement, plus the queues
   * themselves. `payments.view`; read-only.
   */
  async situations(
    scope: TenantContext,
    actor: ActorContext,
    records: readonly PaymentRecord[],
  ): Promise<ReadonlyMap<PaymentId, PaymentSituationRead>> {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION);
    const facts = await this.deps.repository.situationFacts(
      scope,
      records.map((record) => record.id),
    );
    const byId = new Map(records.map((record) => [record.id, record]));
    const found = new Map<PaymentId, PaymentSituationRead>();
    for (const [id, recorded] of facts) {
      const record = byId.get(id);
      if (record === undefined) continue;
      // CX4: whether ISSUE_REFUND is offered is the refund service's decision, not a copy.
      const refundRefusal = await this.refundRefusalForGuide(scope, record);
      const guide = paymentSituationOf({
        ...recorded,
        refundRefusal,
        lateDecisionOpen: lateDecisionOpen(record),
      });
      found.set(id, {
        /*
         * `needsAction` is the SQL facet's answer, from the same statement as every other
         * fact: ONE definition of NEEDS_ACTION, so the badge and the queue that lists the
         * payment cannot disagree (review of PR #243, m1). `paymentNeedsAction` is the
         * specification both are tested against.
         */
        guide: { ...guide, needsAction: recorded.queues.includes('NEEDS_ACTION') },
        queues: recorded.queues,
      });
    }
    return found;
  }

  /**
   * The refund service's refusal, for the advisory guide only. A decision that cannot be made
   * (the order it reads does not load — CI on PR #248: a stored quote that does not parse) is
   * UNDECIDED, which offers no refund, rather than an error for the whole page of payments: the
   * guide never offered more than the server accepts, and the server decides again on the write.
   * Logged, because a row the refund service cannot read is somebody's to look at.
   */
  private async refundRefusalForGuide(
    scope: TenantContext,
    record: PaymentRecord,
  ): Promise<RefundRefusalReason | null | typeof REFUND_REFUSAL_UNDECIDED> {
    try {
      return await this.deps.refunds.refusalOf(scope, record);
    } catch (error) {
      this.deps.logger?.warn(
        { paymentId: record.id, err: error instanceof Error ? error.message : String(error) },
        'payment situation: refund refusal undecided; no refund offered',
      );
      return REFUND_REFUSAL_UNDECIDED;
    }
  }

  async get(scope: TenantContext, actor: ActorContext, id: string): Promise<PaymentRecord> {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION);
    const payment = await this.deps.repository.findById(scope, this.paymentId(id));
    if (payment === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }
    return payment;
  }

  /**
   * Where this payment's instructions told the customer to send the money.
   *
   * A separate read rather than a field on `get`, because the three routes that render a
   * payment detail — the GET, and the answers to a confirmation and a rejection — all
   * need it and only one of them goes through `get`. Charging `payments.view` again is
   * the point: this is a read of the payment, and a caller who may not see the payment
   * may not see where it pointed.
   *
   * Null for a wallet settlement and for a manual transfer issued before 5A existed. The
   * snapshot itself is immutable, so what comes back is what the customer was told even
   * after the account has been renamed or disabled — which is the question the
   * reviewer with a bank statement is asking, and until the Codex review of PR #34 no
   * operator surface could answer it.
   */
  async destinationFor(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
  ): Promise<PaymentDestinationRecord | null> {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION);
    return this.deps.destinations.findByPayment(scope, this.paymentId(id));
  }

  /**
   * A customer settling an order from their own wallet balance.
   *
   * The whole movement is one transaction: the `PURCHASE` debit, the payment, its
   * confirmation on `WALLET_DEBIT` evidence, and the order's `SETTLE`. `LGR-BR-002`
   * measures the rule the debit follows — a legacy wallet purchase where
   * `موجودی قبل − موجودی بعد = قیمت نهایی` exactly — and `settlementIsFunded` is what
   * enforces it here rather than a comment.
   *
   * The amount is `orders.total_amount`. It is not re-priced, and re-pricing is not
   * merely forbidden: `nexa_orders_snapshot_guard` froze the total when the order was
   * confirmed, so the number cannot have changed since the customer agreed to it.
   */
  async settleFromWallet(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    intent: PaymentIntent,
    authority: WalletSettlementAuthority = CUSTOMER_WALLET_SETTLEMENT,
  ): Promise<{ readonly payment: PaymentRecord; readonly order: OrderRecord }> {
    const orderId = this.orderId(intent.orderId);
    const denial = { action: 'payment.wallet_settle', entityType: 'Order', entityId: orderId };
    await this.authorize(scope, actor, authority.permission, denial);

    const requestHash = hashRequest({ customerId, orderId });
    const replay = await this.replayed(
      scope,
      authority.namespace,
      intent.idempotencyKey,
      requestHash,
    );
    if (replay !== null) return replay;

    const now = this.deps.clock.now();
    const reference = this.referenceFor(intent.idempotencyKey, 'wallet');
    const paymentId = this.deps.ids.uuid() as PaymentId;

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      authority.permission,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        // R12 F1: the caller's own first lock (the renewal's service row), before every other.
        if (authority.beforeSettlement !== undefined) await authority.beforeSettlement(tx);

        /*
         * A wallet payment and an open transfer cannot both settle this order (P2, D2).
         *
         * FIRST the transfers nobody vouched for are withdrawn, with the conditional
         * UPDATE the customer's own cancellation uses: `cancelPendingForOrder` refuses a
         * signalled row IN the statement, so a signal committing between any read and
         * this write keeps its payment. Left alone, such a transfer lapsed an hour later
         * and told the customer `PAYMENT_EXPIRED` about an order they had already paid.
         *
         * THEN the claim is asked, after the write — the order `cancelByCustomer` asks it
         * in, for the reason it gives. A transfer the customer SAID they sent may be
         * money in flight, and only a reviewer may decide it; debiting the wallet as well
         * would be two payments for one order and the customer's own money stranded on
         * the second. So the whole command is refused, and throwing rolls the
         * withdrawals back with it: nothing is debited and nothing is cancelled.
         *
         * BEFORE the customer's lock, and that placement is a deadlock avoided rather
         * than a preference. `signalTransferSent` updates the transfer's row and then
         * opens a receipt window, whose foreign key takes `FOR KEY SHARE` on the
         * customer's row — so a settlement holding the customer and waiting for the
         * transfer's row, beside a signal holding the row and waiting for the customer,
         * is a cycle PostgreSQL aborts with `40P01`. Taking the transfer's row first puts
         * both commands in the same order: row, then customer. `confirmManualTransfer`
         * already takes them that way round.
         *
         * Behind an OWNERSHIP read, so another customer's order is refused as unknown
         * before anything about its transfers — a signalled one included — can shape the
         * answer. Unlocked, and it does not need to be: `orders.customer_id` is frozen,
         * and every other fact is re-read under the customer's lock below.
         */
        const owned = await this.deps.orders.findById(scope, orderId, tx);
        if (owned === null || owned.customerId !== customerId) {
          throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
        }
        /*
         * R12 F3 lead review: whether a payment held the order open BEFORE the wallet withdraws
         * the unclaimed transfer below — if the deadline then refuses, this whole transaction
         * rolls back and that transfer is live again, which is what the refusal must say.
         */
        const liveBeforeWithdrawal =
          (await this.deps.orders.livePaymentOf(scope, orderId, tx)) !== null;
        const withdrawn = await this.deps.repository.cancelPendingForOrder(scope, orderId, now, tx);
        if (await this.deps.repository.hasClaimedPendingForOrder(scope, orderId, tx)) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
            'A transfer for this order is waiting to be reviewed.',
          );
        }
        /*
         * A Stars payment approved at checkout is money in flight too (Codex review of
         * #85): debiting the wallet as well would be two payments for one order. Refused,
         * and the withdrawals above roll back with it.
         */
        if (await this.deps.repository.hasCheckoutHeldPendingForOrder(scope, orderId, now, tx)) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_CHECKOUT_IN_PROGRESS,
            'A Telegram Stars payment for this order is being completed.',
          );
        }
        /*
         * And a payment in a provider review, or one whose review lapsed UNKNOWN (TonPays
         * Telegram, §9.6.3 f): the customer has very probably sent that money. Debiting the
         * wallet as well would be two payments for one order. `cancelPendingForOrder` above
         * left such a row behind; refused, and the withdrawals roll back with it.
         */
        if (await this.deps.repository.hasProviderReviewOrUnknownForOrder(scope, orderId, tx)) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
            'A payment for this order is being reviewed by the gateway.',
          );
        }

        /*
         * The customer row next, and everything authoritative is read AFTER it.
         *
         * Two reasons, and the second was found by review rather than by design.
         *
         * An admin debit racing this purchase must not let both take the last of the
         * money. The ledger is append-only and gives two appends nothing to contend
         * on, so the serialisation point is the customer row — see
         * `WalletRepository.lockCustomer`.
         *
         * And the ORDER must be read inside that serialised window, not before it. It
         * used to be read first: two taps on one order both saw `AWAITING_PAYMENT`, the
         * loser then blocked here, and resumed holding an order row that had since been
         * PAID. It went on to pass `canCover`, append a second debit and only fail at
         * `payments_order_confirmed_key` — a raw 23505 nothing maps, which the webhook
         * swallows, so the customer who double-tapped got silence. Reading after the
         * lock makes the loser see `PAID` and refuse in the ordinary way.
         */
        if (!(await this.deps.wallet.lockCustomer(scope, customerId, tx))) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        await this.assertCustomerMayPay(scope, customerId, tx);
        if (authority.afterCustomerLock !== undefined) await authority.afterCustomerLock(tx);

        /*
         * Everything the callback could have carried is discarded in favour of this
         * row: the amount, the currency, the owner, the state and the deadline. A
         * tampered or stale callback fails at MUTATION time rather than at render time.
         */
        const order = await this.orderAwaitingPayment(
          scope,
          orderId,
          customerId,
          tx,
          now,
          'REFUSE_AFTER_DEADLINE',
          liveBeforeWithdrawal,
          true,
        );

        for (const cancelledId of withdrawn) {
          await this.deps.audit.record(
            scope,
            actor,
            {
              action: 'payment.withdraw',
              entityType: 'Payment',
              entityId: cancelledId,
              before: { state: 'PENDING' },
              after: {
                state: 'CANCELLED',
                orderId,
                // Why this installation closed it: the customer paid the order another way.
                withdrawnBy: 'WALLET_SETTLEMENT',
              },
              result: 'SUCCESS',
            },
            tx,
          );
        }

        const total = order.totals.total;
        const free = total.amountMinor === 0n;
        if (
          free &&
          !(
            (order.purpose === 'ADD_TRAFFIC' || order.purpose === 'ADD_TIME') &&
            order.totals.quote.trace.some(
              (step) =>
                (step.step === 'TIER_PRICE' || step.step === 'USER_OVERRIDE') &&
                step.ruleId !== null &&
                step.amountBefore.amountMinor > 0n &&
                step.amountAfter.amountMinor === 0n &&
                step.amountAfter.currency === total.currency,
            )
          )
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_STATE_INVALID,
            'This order lacks an authorized zero price.',
          );
        }

        const balance = await this.deps.wallet.balanceOf(scope, customerId, total.currency, tx);
        /*
         * The allowance below zero, read HERE, under the customer's lock taken above. It is
         * zero for every customer: reseller credit (WP9-B R8) was removed by owner decision
         * (2026-10-01, `docs/reseller-phase3-closure.md` §3), so no wallet purchase takes a
         * balance below zero. Two concurrent purchases serialise on that lock, so the second
         * sees the first's debit.
         */
        const allowance = await this.deps.resellers.creditAllowance(
          scope,
          customerId,
          total.currency,
          tx,
        );
        if (!canCover(balance.amountMinor, total.amountMinor, allowance)) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.WALLET_INSUFFICIENT_FUNDS,
            'This wallet does not hold enough to pay for that order.',
            {
              shortfallMinor: shortfallMinor(
                balance.amountMinor + allowance,
                total.amountMinor,
              ).toString(),
              // The CURRENCY travels with the figure, always. A shortfall without one is
              // a bare number, and `bot.wallet.insufficient` declares a MONEY
              // placeholder precisely so a customer is never shown one.
              currency: total.currency,
            },
          );
        }

        const payment = await this.deps.repository.create(
          scope,
          {
            id: paymentId,
            customerId,
            sourceSurface: actor.surface,
            orderId,
            method: 'WALLET',
            amount: total,
            reference,
            expiresAt: null,
            // A wallet settlement goes through no route, and promises no gift.
            gatewayProvider: null,
            topupCashbackPercent: null,
            now,
          },
          tx,
        );

        /*
         * The DEBIT names the payment, and its reference is derived from the same
         * idempotency key with a different role suffix.
         *
         * So a retry of this command recomputes both references, and both the payment
         * insert and the ledger insert land on a unique index that already holds their
         * row. One command, two idempotent writes, no process memory.
         */
        const debit = free
          ? null
          : await this.deps.wallet.append(
              scope,
              {
                id: this.deps.ids.uuid(),
                customerId,
                direction: 'DEBIT',
                reason: 'PURCHASE',
                amount: total,
                reference: this.referenceFor(intent.idempotencyKey, 'purchase'),
                orderId,
                paymentId: payment.id,
                note: null,
                now,
              },
              tx,
            );

        const confirmed = await this.confirmAndSettle(
          scope,
          actor,
          tx,
          payment,
          order,
          {
            evidenceKind: free ? 'AUTHORIZED_ZERO_PRICE' : 'WALLET_DEBIT',
            evidenceNote: null,
            confirmedByAdminId: null,
            confirmedAt: now,
          },
          now,
          // The SAME action its refusals carry. See `confirmAndSettle`'s `action`.
          denial.action,
        );

        /*
         * The event follows the MOVEMENT, not the command succeeding.
         *
         * `inserted` is false when this transaction re-read an entry that was already
         * there. On THIS path that is currently unreachable, and the gate is defensive:
         * the entry and the order's settlement commit together, so an existing entry
         * implies a PAID order and `orderAwaitingPayment` refuses before reaching here.
         * The falsification records it as such — mutating it away leaves the suite
         * green, for the same reason W06, T06 and H01 do.
         *
         * It is written anyway because the rule is the same one `WalletService.adjust`
         * needs and `OrderService` applies to `OrderConfirmed` with `changed`: the
         * event follows the movement. A later phase that separates the debit from the
         * settlement would make this reachable, and a gate added then would be a gate
         * somebody had to notice was missing.
         */
        if (debit?.inserted) {
          const { entry } = debit;
          await this.deps.outbox.write(tx, actor, {
            eventType: 'WalletEntryRecorded',
            aggregateType: 'Wallet',
            aggregateId: entry.customerId,
            payload: {
              customerId: entry.customerId,
              entryId: entry.id,
              direction: entry.direction,
              reason: entry.reason,
              amountMinor: entry.amount.amountMinor.toString(),
              currency: entry.amount.currency,
            },
          });
        }

        if (authority.inTransaction !== undefined) await authority.inTransaction(tx, confirmed);

        await rememberOnce(
          this.deps.idempotency,
          scope,
          authority.namespace,
          intent.idempotencyKey,
          requestHash,
          { paymentId: confirmed.payment.id },
          tx,
        );
        return confirmed;
      },
    );
  }

  /**
   * A customer choosing to pay out of band, which creates a PENDING payment and
   * nothing else.
   *
   * No money moves here and no order settles. What the customer gets is the reference
   * to quote — `bot.payment.manual_instructions` declares exactly `{total}` and
   * `{reference}` — and what an operator gets is a row in a review queue. This is the
   * mechanism the research actually documents, and the human in the loop is its point.
   *
   * The reference is GENERATED. `payments.reference` is described in the schema as
   * *"never customer-supplied"*, because a customer who could choose it could choose
   * somebody else's.
   */
  /**
   * Whether a manual transfer can be issued AT ALL right now.
   *
   * Two facts, and they belong together: the operator must have somewhere for the money
   * to arrive (an enabled account) AND must not have switched the route off. A surface
   * that asked only the first drew a button for a route an operator had disabled, which
   * is what this method exists to stop — and asking one question rather than two keeps
   * the pair from drifting apart the next time a third condition appears.
   *
   * The operator's rollout applies to each buyer. The per-customer amount and payment
   * thresholds for order transfers remain governed by `OQ-5C-01`.
   *
   * The answer can be stale by the time a customer taps — an operator can disable either
   * side in between — so `requestManualTransfer` refuses both cases again inside its
   * transaction. This decides whether to OFFER; that decides whether to ISSUE.
   */
  async manualTransferOffered(
    scope: TenantContext,
    /*
     * What the route is being offered FOR (customer UX completion §D/§F). A purchase by
     * default, because every caller before the switches existed was drawing a button
     * for an order; a caller drawing a top-up control passes `WALLET_TOPUP` and is
     * told about the route's other switch.
     */
    purpose: PaymentPurpose = 'SERVICE_PURCHASE',
    customerId?: UserId,
  ): Promise<boolean> {
    if (
      !(await this.deps.gateways.methodIsOffered(
        scope,
        'MANUAL_TRANSFER',
        undefined,
        purpose,
        customerId,
      ))
    ) {
      return false;
    }
    return this.deps.accounts.hasEnabled(scope);
  }

  async requestManualTransfer(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    intent: PaymentIntent,
  ): Promise<ManualTransferInstruction> {
    const orderId = this.orderId(intent.orderId);
    const denial = { action: 'payment.manual_request', entityType: 'Order', entityId: orderId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);

    const requestHash = hashRequest({ customerId, orderId, method: 'MANUAL_TRANSFER' });
    const replayed = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      CUSTOMER_NAMESPACE,
      intent.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) {
      const existing = await this.deps.repository.findById(
        scope,
        replayed.result.paymentId as PaymentId,
      );
      /*
       * The snapshot is READ, never re-derived. A replay of a week-old request must
       * answer with the destination that request was issued against, and the tenant may
       * have changed their default twice since.
       */
      if (existing !== null) return this.instructionFor(scope, existing);
    }

    const now = this.deps.clock.now();
    const reference = this.referenceFor(intent.idempotencyKey, 'manual');
    const paymentId = this.deps.ids.uuid() as PaymentId;

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        /*
         * The customer row FIRST, for the reason `requestWalletTopup` gives: an
         * administrator's block committing between an unlocked status read and the
         * insert would issue a live transfer reference to an account that is BLOCKED.
         * Taken before the order, in the same order `settleFromWallet` takes them, so the
         * two issuing paths cannot deadlock against each other.
         *
         * The order's PENDING payments are locked before it, as the wallet purchase does,
         * for the money-in-flight read below (OQ-TPTG-17, decided).
         */
        await this.deps.repository.lockPendingForOrder(scope, orderId, tx);
        if (!(await this.deps.wallet.lockCustomer(scope, customerId, tx))) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        await this.assertCustomerMayPay(scope, customerId, tx);
        await this.assertNoPreviousTelegramInvoice(scope, actor, customerId, tx);
        const order = await this.orderAwaitingPayment(
          scope,
          orderId,
          customerId,
          tx,
          now,
          'REFUSE_AFTER_DEADLINE',
        );

        /*
         * ONE pending transfer per order, because two are indistinguishable to everybody.
         *
         * The idempotency key is the UPDATE's, so a second tap is a different key, a
         * different derived reference and — without this — a second PENDING row. Nothing
         * in the schema forbade it: `payments_order_confirmed_key` is partial on
         * CONFIRMED. The customer would hold two codes for one order, transfer the money
         * quoting one of them, and the operator would see two identical pending rows with
         * no way to tell which the bank reference names. Confirming either settles the
         * order and strands the other PENDING for ever — there is no cancel, fail or
         * expire path in this release.
         *
         * Answering with the EXISTING payment rather than refusing is what makes the
         * second tap useful: the customer gets the same reference and the same amount
         * back, which is what they were reaching for.
         */
        const windowMinutes = await this.paymentWindowMinutes(scope, tx);

        const pending = await this.deps.repository.list(
          scope,
          { orderId, state: 'PENDING', method: 'MANUAL_TRANSFER' },
          1,
          null,
          tx,
        );
        const found = pending.items[0];

        /*
         * A PENDING payment whose own deadline has passed is NOT one to hand back.
         *
         * The sweep closes these, and the sweep runs on a timer: between a payment's
         * deadline and the next pass there is a window — a minute normally, longer if
         * the sweep is working through a backlog or the tenant is stopped — in which the
         * row still reads PENDING and is stale. Answering a tap with it prints bank
         * instructions for a reference that is already dead and becomes permanently
         * unconfirmable the moment the sweep catches up, which is the exact failure
         * `PAYMENT_WINDOW_TOO_SHORT` was added to prevent one step earlier.
         *
         * It is closed HERE rather than refused, because that is what the sweep would
         * have done a moment later and doing it now lets the customer walk away with a
         * live reference instead of an error. The same conditional UPDATE, so a sweep
         * running concurrently and this path produce one transition between them; the
         * audit row carries the CUSTOMER as its actor, which is truthful — their tap is
         * what made this installation notice.
         */
        /*
         * Past its deadline AND carrying no receipt. A transfer with a receipt never
         * expires (Payment File 02 §9, D1) — the sweep skips it — so it is not stale
         * whatever the clock says, and it is handed back rather than closed: the order
         * has ONE transfer, and it is under review.
         */
        const stale =
          found !== undefined &&
          found.expiresAt !== null &&
          found.expiresAt.getTime() <= now.getTime() &&
          (await this.deps.receipts.countForPayment(scope, found.id, tx)) === 0;
        if (found !== undefined && stale) {
          const closed = await this.deps.repository.resolve(
            scope,
            found.id,
            'EXPIRED',
            { resolvedByAdminId: null, resolutionNote: null, resolvedAt: now },
            now,
            tx,
          );
          if (closed) {
            await this.deps.audit.record(
              scope,
              actor,
              {
                action: 'payment.expire',
                entityType: 'Payment',
                entityId: found.id,
                before: { state: 'PENDING', expiresAt: found.expiresAt?.toISOString() ?? null },
                after: { state: 'EXPIRED', orderId, noticedBy: 'CUSTOMER_REQUEST' },
                result: 'SUCCESS',
              },
              tx,
            );
          }
        }
        /*
         * Only a payment still inside its own window is reissued. A stale one has just
         * been closed above, so this path creates a fresh reference — and the window
         * floor below decides whether there is enough of the ORDER left to be worth one.
         */
        const already = stale ? undefined : found;
        /*
         * NOT an early return: the audit row and the idempotency row below are the point.
         *
         * Returning here would leave this command unaudited and its key unremembered,
         * so the NEXT redelivery of this very update would take the create path again —
         * which is the defect this block exists to close, reintroduced one line above it.
         */
        /*
         * A window too short to transfer money in is refused, not issued.
         *
         * Only on the CREATE path. A customer who already holds a reference for this
         * order gets it back whatever the clock says — refusing them would take away
         * the instruction they are looking at, which is strictly worse than letting a
         * short window run out.
         *
         * `PAYMENT_WINDOW_MINUTES_MIN` bounded only the SETTING until now, and the
         * order's own remaining time could be shorter than any configured window: the
         * customer passes `REFUSE_AFTER_DEADLINE` with thirty seconds left, is handed
         * bank details, and the sweep closes both rows before they reach the app.
         * `PAYMENT_WINDOW_TOO_SHORT` says that in the one place it is still fixable.
         */
        const deadline = paymentDeadline(order.expiresAt, now, windowMinutes);
        if (
          already === undefined &&
          deadline.getTime() - now.getTime() < PAYMENT_WINDOW_MINUTES_MIN * 60_000
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_WINDOW_TOO_SHORT,
            'There is not enough time left on this order to pay for it out of band.',
          );
        }
        /*
         * No NEW transfer while the order has money in flight through a provider — a
         * payment in review, UNKNOWN, or with a receipt sent and unanswered (OQ-TPTG-17,
         * decided). The customer has very probably paid already; inviting a second
         * transfer is how one order is paid twice. A transfer already issued is handed
         * back above; only a new reference is refused.
         */
        if (
          already === undefined &&
          (await this.deps.repository.hasProviderReviewOrUnknownForOrder(scope, orderId, tx))
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
            'A payment for this order is being reviewed by the gateway.',
          );
        }

        /*
         * The ROUTE has to be switched on, and this is where an order payment learns it.
         *
         * `FBR-002` records the toggle as deciding "whether customers can pay through
         * that route at all", and 5C bound it to the wallet top-up path only — so an
         * operator could disable MANUAL_TRANSFER on the Payment Gateways screen and
         * watch order payments keep arriving through it. A switch that does not switch
         * anything off is the write-only-setting class of defect with money attached.
         *
         * `methodIsOffered` enforces rollout and purpose. The route's amount bounds and
         * its eligibility thresholds are `OQ-5C-01`, an open product decision — a route
         * maximum below a product's price would make that product unbuyable with the
         * refusal landing on the customer at checkout — so this asks the one question
         * that has no product ambiguity and leaves that decision open.
         *
         * Only on the CREATE path, beside the destination check below and for the same
         * reason: a customer holding a live reference is answered with it.
         */
        if (
          already === undefined &&
          !(await this.deps.gateways.methodIsOffered(
            scope,
            'MANUAL_TRANSFER',
            tx,
            'SERVICE_PURCHASE',
            customerId,
          ))
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE,
            'This installation is not accepting transfers right now.',
          );
        }
        /*
         * R11 B7: the route's verified-phone rule DOES apply to an order's transfer, unlike
         * its customer thresholds (`OQ-5C-01` above) — it is not a figure that could make a
         * product unbuyable, it is one step the customer can take. Decided here, inside the
         * transaction, whatever the screen drew; create path only, like the two checks
         * beside it, so a customer already holding a reference gets it back.
         */
        if (
          already === undefined &&
          (await this.deps.gateways.phoneVerificationRequired(
            scope,
            customerId,
            'MANUAL_TRANSFER',
            tx,
          ))
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PHONE_VERIFICATION_REQUIRED,
            'This payment route is offered only to customers with a verified phone number.',
          );
        }

        /*
         * The destination is chosen INSIDE the transaction, and its absence is a refusal.
         *
         * A manual-transfer payment with nowhere to send the money is a reference number
         * and an amount, which is what `bot.payment.manual_instructions` used to be. The
         * Telegram surface does not draw the button when this would be the answer, but it
         * draws it from a read that can be a moment stale — so the last enabled account
         * can be disabled between the button and the tap, and this is where that lands.
         *
         * Only on the CREATE path. A customer holding a live reference gets it back with
         * the destination it was issued against, whatever the tenant has configured since.
         */
        const account =
          already === undefined ? await this.deps.accounts.selectDestination(scope, tx) : null;
        /*
         * R6 item 4: the card-to-card route's customer fee, read here and snapshotted below,
         * only when a NEW payment is created — a payment handed back keeps the snapshot it was
         * issued with. Rate 0 snapshots nothing, so a route with no fee behaves exactly as it
         * did before this existed.
         */
        const manualFeeBasisPoints =
          already === undefined
            ? await this.deps.gateways.manualTransferFeeBasisPoints(scope, 'SERVICE_PURCHASE', tx)
            : 0;
        if (already === undefined && account === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_DESTINATION_UNCONFIGURED,
            'This installation has no account configured to receive a transfer.',
          );
        }

        const payment =
          already ??
          (await this.deps.repository.create(
            scope,
            {
              id: paymentId,
              customerId,
              sourceSurface: actor.surface,
              orderId,
              method: 'MANUAL_TRANSFER',
              // The order's frozen total, never a figure the request carried.
              amount: order.totals.total,
              reference,
              /*
               * The EARLIER of the order's own deadline and the payment window.
               *
               * It used to be `order.expiresAt` alone, with the comment that the order
               * already has a deadline and a payment outliving it would be an
               * instruction to send money for something that can no longer be bought.
               * Both halves of that are still true and it was never the whole rule: the
               * order's window is `sales.order_expiry_minutes`, whose ceiling is
               * fourteen days, so a tenant who lengthened it was handing out bank
               * instructions that stayed live for a fortnight.
               *
               * The owner fixed the other bound — at most one hour for a PAYMENT — and
               * `sales.payment_window_minutes` is where it now lives. Taking the earlier
               * of the two means neither can be escaped by configuring the other, and a
               * payment created near the end of an order's window inherits the little
               * that is left of it rather than a fresh hour past the order's own death.
               */
              expiresAt: deadline,
              /*
               * The route it was offered through (D7), and NO gift: an order payment buys
               * something, and File 02 §17's gift is a top-up's alone. Null rather than
               * 0, so "this payment could never earn one" and "its route offered none"
               * stay two facts.
               */
              gatewayProvider: 'MANUAL_TRANSFER',
              topupCashbackPercent: null,
              // The fee beside the principal, frozen by 0124 once written (R6 item 4).
              ...(manualFeeBasisPoints > 0
                ? { customerFee: customerFeeSnapshot(order.totals.total, manualFeeBasisPoints) }
                : {}),
              now,
            },
            tx,
          ));

        /*
         * The snapshot is written in the SAME transaction as the payment.
         *
         * Not afterwards, and not lazily on first render. A payment row that exists with
         * no destination is one whose instructions cannot be produced — and the renderer
         * would fall back to the pre-5A template, quietly telling the customer to follow
         * instructions that do not exist. One transaction means a payment either has its
         * destination or was never created.
         */
        const destination =
          already === undefined && account !== null
            ? await this.deps.destinations.capture(
                scope,
                { paymentId: payment.id, account, now },
                tx,
              )
            : await this.deps.destinations.findByPayment(scope, payment.id, tx);

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'payment.manual_request',
            entityType: 'Payment',
            entityId: payment.id,
            before: null,
            after: {
              orderId,
              method: payment.method,
              state: payment.state,
              amountMinor: payment.amount.amountMinor.toString(),
              currency: payment.amount.currency,
              reference: payment.reference,
              /*
               * Whether this command issued a code or read back the one already open.
               * Same ACTION either way — one command, one name, the rule S2 records —
               * and the difference stated in the row rather than by splitting it.
               */
              reissued: already !== undefined,
              /*
               * WHICH account this instruction names, by id. The snapshot holds the
               * values; this says where they came from, which is what an operator
               * reconciling a bank statement against an audit trail actually asks.
               *
               * Read from the SNAPSHOT when this is a reissue, since the Codex review of
               * PR #34. `account` is deliberately null on that path — nothing is
               * selected, because the destination was chosen when the reference was
               * issued — and writing that null through made a post-5A payment's audit
               * row indistinguishable from a legacy one with no captured destination.
               * The snapshot was already in hand one statement above.
               */
              destinationAccountId: account?.id ?? destination?.accountId ?? null,
            },
            result: 'SUCCESS',
          },
          tx,
        );

        await rememberOnce(
          this.deps.idempotency,
          scope,
          CUSTOMER_NAMESPACE,
          intent.idempotencyKey,
          requestHash,
          { paymentId: payment.id },
          tx,
        );
        return { payment, destination };
      },
    );
  }

  /**
   * A customer topping their wallet up, funded by the transfer rail 5A built.
   *
   * The whole of 5B's create path, and it is `requestManualTransfer` with the order
   * removed and the amount moved to configuration. What that costs is stated here rather
   * than inherited:
   *
   * - **There is no order, and nothing is provisioned.** `orderId` is null, which is
   *   what `confirmAndCredit` dispatches on; no service is created, no panel is
   *   contacted, and neither purpose predicate is consulted, because there is no
   *   purpose to consult it about.
   * - **The amount comes from `wallet.topup.presets`**, matched exactly, in the currency
   *   this installation sells in. The tap's own figure is evidence of which button was
   *   pressed and authority for nothing.
   * - **ONE open top-up per customer**, the order rule with the order swapped out. Two
   *   references for one intention is a transfer the operator cannot attribute.
   */
  async requestWalletTopup(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    intent: WalletTopupIntent,
  ): Promise<ManualTransferInstruction> {
    const denial = {
      action: 'payment.topup_request',
      entityType: 'Customer',
      entityId: customerId,
    };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);

    /*
     * `purpose` is in the hash, so a top-up and an order payment cannot share a key.
     *
     * The same reasoning `confirmManualTransfer` states for its decision field: two
     * commands whose payloads could be identical must not be able to answer from each
     * other's record. A customer-side key is derived from the update, and an update that
     * taps a preset carries no order id to tell the two apart.
     */
    const requestHash = hashRequest({
      customerId,
      amountMinor: intent.amountMinor.toString(),
      method: 'MANUAL_TRANSFER',
      purpose: 'WALLET_TOPUP',
    });
    return this.issueTopup(scope, actor, customerId, {
      idempotencyKey: intent.idempotencyKey,
      requestHash,
      denial,
      resolve: async (tx) => {
        const amount = await this.offeredTopup(scope, intent.amountMinor, tx);
        /*
         * Its bounds bind TOGETHER with the installation-wide floor `offeredTopup`
         * already applied, not after it — most-restrictive-wins on both sides, which is
         * this product's answer to FBR-008's unresolved precedence.
         */
        const route = await this.topupGateway(scope, customerId, amount, tx);
        return { amount, gateway: route.gateway };
      },
    });
  }

  /**
   * A wallet top-up for an amount the customer TYPED, against a route they chose
   * (customer UX completion §F).
   *
   * The second entry into the same transaction as `requestWalletTopup`, and the only
   * things that differ are decided in `resolve`: the amount is checked against
   * `wallet.topup.minimum` and the NEW `wallet.topup.maximum` rather than matched
   * against the presets, and the route is the one NAMED, which must be among
   * `routesFor(WALLET_TOPUP, amount)` for this customer — ACTIVE, switched on for
   * top-ups, admitting the customer and admitting the amount — or the request is
   * refused with `TOPUP_NOT_OFFERED`, exactly as a preset nobody offers is. The chooser
   * re-decided the route before it drew the button; this decides it again inside the
   * transaction, because the answer can change in between.
   *
   * The named route's `topupCashbackPercent` is snapshotted onto the payment as before.
   * Everything else — the customer lock, the one-open-top-up rule, the destination
   * snapshot, the events and the audit — is the shared body, not a copy of it.
   */
  async requestWalletTopupTyped(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    intent: WalletTopupTypedIntent,
  ): Promise<ManualTransferInstruction> {
    const denial = {
      action: 'payment.topup_request',
      entityType: 'Customer',
      entityId: customerId,
    };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);

    /*
     * The currency and the provider are in the hash beside the amount, so the same key
     * with a different figure, denomination or route is a different command and is
     * refused as a payload mismatch rather than answered with the first payment. The
     * `entry` field keeps a typed request and a preset request for the same figure from
     * ever answering from each other's record.
     */
    const requestHash = hashRequest({
      customerId,
      amountMinor: intent.amount.amountMinor.toString(),
      currency: intent.amount.currency,
      provider: intent.provider,
      method: 'MANUAL_TRANSFER',
      purpose: 'WALLET_TOPUP',
      entry: 'TYPED',
    });
    return this.issueTopup(scope, actor, customerId, {
      idempotencyKey: intent.idempotencyKey,
      requestHash,
      denial,
      resolve: async (tx) => {
        const amount = await this.typedTopupAmount(scope, intent.amount, tx);
        const gateway = await this.typedTopupRoute(scope, customerId, amount, intent.provider, tx);
        return { amount, gateway };
      },
    });
  }

  /**
   * The shared transaction behind the two top-up entries.
   *
   * ONE body, parameterised by how the amount and the route are decided, rather than
   * two methods that agree today. Everything below the resolution is a rule about money
   * — the customer lock taken first, one open top-up per customer, the stale-row close,
   * the destination chosen inside the transaction, the snapshot of the route's promise
   * — and a second copy is a second place for one of them to be dropped.
   */
  private async issueTopup(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    command: {
      readonly idempotencyKey: string;
      readonly requestHash: string;
      readonly denial: { action: string; entityType: string; entityId: string };
      /** Decides the amount and the route, inside the issuing transaction. */
      readonly resolve: (
        tx: TransactionScope,
      ) => Promise<{ readonly amount: Money; readonly gateway: PaymentGatewayRecord }>;
    },
  ): Promise<ManualTransferInstruction> {
    const { requestHash, denial } = command;
    const replayed = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      CUSTOMER_NAMESPACE,
      command.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) {
      const existing = await this.deps.repository.findById(
        scope,
        replayed.result.paymentId as PaymentId,
      );
      // The snapshot is READ, for the reason the order path gives: a replay must answer
      // with the destination its request was issued against.
      if (existing !== null) return this.instructionFor(scope, existing);
    }

    const now = this.deps.clock.now();
    const reference = this.referenceFor(command.idempotencyKey, 'topup');
    const paymentId = this.deps.ids.uuid() as PaymentId;

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        /*
         * The customer row, taken FOR UPDATE — and taken FIRST, before the status is
         * read, before the presets and the route are consulted, before the open top-up
         * is looked for. Everything that decides whether and what to issue happens inside
         * this window.
         *
         * Two races end here. An administrator's block that commits between an unlocked
         * status read and the insert would otherwise leave a live pending payment, and
         * a live destination, on an account that is now BLOCKED; with the lock, the
         * block waits for this transaction or precedes it, and either order is
         * deterministic. And two callbacks carrying different idempotency keys — a
         * double tap, or the same customer in two Telegram clients — would otherwise
         * both read `findOpenTopup` as null and both insert: two live references for one
         * intended transfer, each independently confirmable, one bank transfer credited
         * twice. The store has nothing to replay because the keys differ.
         *
         * The same serialisation point the wallet settlement path takes, and for the
         * same reason it gives: the ledger is append-only and gives two writers nothing
         * to contend on, so the customer row is where they meet.
         * `payments_open_topup_key` is the database-level backstop for a path that
         * forgets this; the lock is what makes the ordinary racing pair serialise
         * quietly instead of one of them meeting a raw 23505 the webhook would swallow.
         */
        if (!(await this.deps.wallet.lockCustomer(scope, customerId, tx))) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        await this.assertCustomerMayPay(scope, customerId, tx);
        await this.assertNoPreviousTelegramInvoice(scope, actor, customerId, tx);

        /*
         * The AMOUNT and the ROUTE, decided by the entry that called — presets matched
         * against configuration, or a typed figure checked against the installation's
         * floor and ceiling and then against the routes offered for it — and decided
         * INSIDE the transaction that issues the payment. Inside, not before, for the
         * reason every other read here is inside: an operator can disable a route or
         * move a threshold between a check and an insert, and a top-up issued against a
         * route switched off a moment ago is a customer holding bank details this
         * installation has stopped honouring.
         */
        const { amount, gateway } = await command.resolve(tx);
        const windowMinutes = await this.paymentWindowMinutes(scope, tx);

        /*
         * The customer's existing top-up, and the same staleness rule the order path
         * applies: a PENDING row past its own deadline is closed here rather than handed
         * back, because the sweep would have closed it a moment later and printing bank
         * details for a dead reference is the failure `PAYMENT_WINDOW_TOO_SHORT` exists
         * to prevent one step earlier.
         */
        const found = await this.deps.repository.findOpenTopup(scope, customerId, tx);
        // Not stale while a receipt is on file, for the reason the order path gives (D1).
        const stale =
          found !== null &&
          found.expiresAt !== null &&
          found.expiresAt.getTime() <= now.getTime() &&
          (await this.deps.receipts.countForPayment(scope, found.id, tx)) === 0;
        if (found !== null && stale) {
          const closed = await this.deps.repository.resolve(
            scope,
            found.id,
            'EXPIRED',
            { resolvedByAdminId: null, resolutionNote: null, resolvedAt: now },
            now,
            tx,
          );
          if (closed) {
            await this.deps.audit.record(
              scope,
              actor,
              {
                action: 'payment.expire',
                entityType: 'Payment',
                entityId: found.id,
                before: { state: 'PENDING', expiresAt: found.expiresAt?.toISOString() ?? null },
                after: { state: 'EXPIRED', orderId: null, noticedBy: 'CUSTOMER_REQUEST' },
                result: 'SUCCESS',
              },
              tx,
            );
          }
        }
        /*
         * A live top-up is handed back WHATEVER amount was asked for now, and that is
         * deliberate: the customer holds one reference and the bank transfer they are
         * about to make quotes it. Issuing a second reference for a different amount is
         * the two-pending-rows defect; refusing them is taking away the instruction they
         * are looking at. So the open one wins, and the reply shows its amount — which is
         * the amount they will actually be credited.
         */
        const already = stale ? null : found;

        const deadline = paymentDeadline(null, now, windowMinutes);
        /*
         * No order deadline to be shorter than the window, so the floor here can only be
         * hit by a configured window below the contract's own minimum — which
         * `sales.payment_window_minutes` refuses at the schema. Checked anyway, on the
         * CREATE path only, because the alternative is trusting two settings to agree.
         */
        if (
          already === null &&
          deadline.getTime() - now.getTime() < PAYMENT_WINDOW_MINUTES_MIN * 60_000
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_WINDOW_TOO_SHORT,
            'There is not enough time in the configured window to transfer money.',
          );
        }

        /*
         * The destination is chosen INSIDE the transaction and its absence is a refusal,
         * exactly as for an order — the surface does not draw the button when there is no
         * enabled account, but it draws it from a read that can be a moment stale.
         *
         * `TOPUP_UNAVAILABLE` rather than `PAYMENT_DESTINATION_UNCONFIGURED`, with the
         * reason in the detail: to the customer these are one fact — top-up cannot be
         * done right now — and to an operator reading the log the detail says which half
         * of the configuration is missing.
         */
        const account =
          already === null ? await this.deps.accounts.selectDestination(scope, tx) : null;
        if (already === null && account === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.TOPUP_UNAVAILABLE,
            'This installation has no account configured to receive a transfer.',
            { reason: 'NO_DESTINATION' },
          );
        }

        const payment =
          already ??
          (await this.deps.repository.create(
            scope,
            {
              id: paymentId,
              customerId,
              sourceSurface: actor.surface,
              // NO ORDER. The column is nullable for exactly this, and it is what
              // `confirmManualTransfer` dispatches on.
              orderId: null,
              method: 'MANUAL_TRANSFER',
              // What `resolve` decided, never the figure the request carried.
              amount,
              reference,
              expiresAt: deadline,
              /*
               * The route this top-up was OFFERED through, and the gift it promises, both
               * snapshotted now (Payment File 02 §17, D5). Read under the route's FOR SHARE
               * lock inside this transaction, so an operator's edit either precedes this
               * read or waits for it; afterwards 0114 freezes both on the payment, and a
               * later change to the route changes only top-ups created after it.
               */
              gatewayProvider: gateway.provider,
              topupCashbackPercent: gateway.topupCashbackPercent,
              // R6 item 4: the route's customer fee, snapshotted beside the principal. The
              // wallet is credited `amount` (the principal) and never the fee.
              ...(gateway.customerFeeBasisPoints > 0
                ? { customerFee: customerFeeSnapshot(amount, gateway.customerFeeBasisPoints) }
                : {}),
              now,
            },
            tx,
          ));

        const destination =
          already === null && account !== null
            ? await this.deps.destinations.capture(
                scope,
                { paymentId: payment.id, account, now },
                tx,
              )
            : await this.deps.destinations.findByPayment(scope, payment.id, tx);

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'payment.topup_request',
            entityType: 'Payment',
            entityId: payment.id,
            before: null,
            after: {
              orderId: null,
              method: payment.method,
              state: payment.state,
              amountMinor: payment.amount.amountMinor.toString(),
              currency: payment.amount.currency,
              reference: payment.reference,
              /** Whether this issued a code or read back the one already open. */
              reissued: already !== null,
              /*
               * What the customer ASKED for, when it differs from what they hold. The
               * reissue rule above means a second tap on a different preset answers with
               * the open reference, and an operator reconciling a transfer needs to be
               * able to see that happened rather than infer it.
               */
              requestedMinor:
                already !== null && already.amount.amountMinor !== amount.amountMinor
                  ? amount.amountMinor.toString()
                  : null,
              destinationAccountId: account?.id ?? destination?.accountId ?? null,
            },
            result: 'SUCCESS',
          },
          tx,
        );

        await rememberOnce(
          this.deps.idempotency,
          scope,
          CUSTOMER_NAMESPACE,
          command.idempotencyKey,
          requestHash,
          { paymentId: payment.id },
          tx,
        );
        return { payment, destination };
      },
    );
  }

  /**
   * The ONE currency this installation sells in, and therefore the only one a wallet can
   * be credited in. Read inside the caller's transaction, like every other setting here.
   */
  private async sellingCurrency(
    scope: TenantContext,
    tx?: TransactionScope,
  ): Promise<SalesCurrencyCode> {
    return this.deps.settings.valueOf<SalesCurrencyCode>(scope, 'sales.currency', tx);
  }

  /**
   * The offered top-up amounts, in the currency this installation sells in.
   *
   * The READ the Telegram surface draws its keyboard from, and the same function the
   * write path matches against — so a button that exists is a button the service will
   * accept. Two readers of one setting cannot disagree; two derivations of one list can.
   *
   * A preset in another currency is DROPPED rather than rendered: `sales.currency` is the
   * one denomination a wallet can be credited in, no conversion exists anywhere in this
   * system, and offering an amount that `requestWalletTopup` would refuse is worse than
   * offering one fewer. The empty list is a real answer — top-up is off.
   */
  async topupPresets(scope: TenantContext, tx?: TransactionScope): Promise<readonly Money[]> {
    const configured = await this.deps.settings.valueOf<readonly MoneyWire[]>(
      scope,
      'wallet.topup.presets',
      tx,
    );
    const currency = await this.sellingCurrency(scope, tx);
    return configured
      .filter((preset) => preset.currency === currency)
      .map((preset) => money(BigInt(preset.amountMinor), preset.currency));
  }

  /**
   * Matches a requested amount against the offered presets, or refuses it.
   *
   * Three refusals, kept apart because they are three different facts and only one of
   * them is the customer's to act on:
   *
   * - nothing is offered at all — `TOPUP_UNAVAILABLE`, an operator has not configured it;
   * - the amount is not among the presets — `TOPUP_NOT_OFFERED`, a stale keyboard or a
   *   modified client;
   * - the amount is below `wallet.topup.minimum` — `TOPUP_BELOW_MINIMUM`, which is a
   *   MISCONFIGURATION (a preset under the floor) and is why it is not folded into the
   *   one above: telling a customer an amount is "not offered" while it sits on their
   *   screen sends them looking for a button that is right there.
   *
   * The minimum is compared only in the SAME currency. A floor in another currency is
   * not a floor this code can evaluate, and converting it would be the FX guess the
   * whole money model refuses — so it fails closed.
   */
  private async offeredTopup(
    scope: TenantContext,
    amountMinor: bigint,
    tx: TransactionScope,
  ): Promise<Money> {
    const presets = await this.topupPresets(scope, tx);
    if (presets.length === 0) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.TOPUP_UNAVAILABLE,
        'No top-up amount is configured.',
        { reason: 'NO_PRESETS' },
      );
    }
    const chosen = presets.find((preset) => preset.amountMinor === amountMinor);
    if (chosen === undefined) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.TOPUP_NOT_OFFERED,
        'That top-up amount is not offered.',
      );
    }

    await this.assertAboveTopupMinimum(scope, chosen, tx);
    return chosen;
  }

  /**
   * Refuses an amount below `wallet.topup.minimum`.
   *
   * The minimum is compared only in the SAME currency. A floor in another currency is
   * not a floor this code can evaluate, and converting it would be the FX guess the
   * whole money model refuses — so it fails closed. Shared by the preset entry, where a
   * breach is a MISCONFIGURATION (a preset under the floor), and the typed entry, where
   * it is the customer's figure and the refusal is theirs to act on.
   */
  private async assertAboveTopupMinimum(
    scope: TenantContext,
    amount: Money,
    tx: TransactionScope,
  ): Promise<void> {
    const minimum = await this.deps.settings.valueOf<MoneyWire>(scope, 'wallet.topup.minimum', tx);
    const floor = BigInt(minimum.amountMinor);
    if (floor > 0n && minimum.currency !== amount.currency) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.TOPUP_UNAVAILABLE,
        'The configured minimum top-up is in another currency.',
        { reason: 'MINIMUM_CURRENCY_MISMATCH' },
      );
    }
    if (floor > 0n && amount.amountMinor < floor) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.TOPUP_BELOW_MINIMUM,
        'That top-up amount is below the minimum this installation accepts.',
        { minimumMinor: minimum.amountMinor, currency: minimum.currency },
      );
    }
  }

  /**
   * Refuses a TYPED amount above `wallet.topup.maximum` (customer UX completion §F).
   *
   * Zero is no ceiling. The ceiling exists because the amount is now typed rather than
   * picked from presets, and a typed figure with a slipped digit is money a customer is
   * asked to transfer; so it binds the typed entry only — a preset is the operator's
   * own figure, and an operator who wants it lower edits the preset. The route's own
   * `maxAmountMinor` and `MAX_MONEY_AMOUNT_MINOR` still apply on top, most-restrictive
   * winning as everywhere on this path. A VALIDATION error, not a conflict: the figure
   * is the customer's input and the reply tells them the ceiling.
   */
  private async assertBelowTopupMaximum(
    scope: TenantContext,
    amount: Money,
    tx: TransactionScope,
  ): Promise<void> {
    const maximum = await this.deps.settings.valueOf<MoneyWire>(scope, 'wallet.topup.maximum', tx);
    const ceiling = BigInt(maximum.amountMinor);
    if (ceiling === 0n) return;
    if (maximum.currency !== amount.currency) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.TOPUP_UNAVAILABLE,
        'The configured maximum top-up is in another currency.',
        { reason: 'MAXIMUM_CURRENCY_MISMATCH' },
      );
    }
    if (amount.amountMinor > ceiling) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.TOPUP_ABOVE_MAXIMUM,
        'That top-up amount is above the maximum this installation accepts.',
        { maximumMinor: maximum.amountMinor, currency: maximum.currency },
      );
    }
  }

  /**
   * A typed top-up amount, admitted by the installation's own rules — or refused.
   *
   * In the currency this installation sells in, positive, at or above the floor, at or
   * below the ceiling. The positivity check is not decoration: `parseCustomerAmount`
   * refuses zero already, but this is the layer that issues the payment and
   * `payments_amount_check` would otherwise meet it as a 500.
   */
  private async typedTopupAmount(
    scope: TenantContext,
    amount: Money,
    tx: TransactionScope,
  ): Promise<Money> {
    const currency = await this.sellingCurrency(scope, tx);
    if (amount.currency !== currency) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'A top-up is denominated in the currency this installation sells in.',
        { expected: currency, received: amount.currency },
      );
    }
    if (amount.amountMinor <= 0n) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'A top-up amount must be greater than zero.',
      );
    }
    await this.assertAboveTopupMinimum(scope, amount, tx);
    await this.assertBelowTopupMaximum(scope, amount, tx);
    return amount;
  }

  /**
   * The route a typed top-up NAMED, if it is among the routes offered for it.
   *
   * `routesFor` applies every rule the chooser applied when it drew the button —
   * ACTIVE, switched on for top-ups, this customer's thresholds, this amount within the
   * route's bounds — and the named provider must be in that list. A route that is not
   * is refused with the same `TOPUP_NOT_OFFERED` a stale preset earns: a button that
   * was drawn a moment ago and is no longer true.
   *
   * The body below issues a MANUAL transfer, so a route whose descriptor settles any
   * other way is refused here rather than issued as one. Unreachable while every
   * provider settles by `MANUAL_TRANSFER`, and asserted so that the day one does not,
   * this is the branch that already refuses.
   */
  private async typedTopupRoute(
    scope: TenantContext,
    customerId: UserId,
    amount: Money,
    provider: PaymentGatewayProvider,
    tx: TransactionScope,
  ): Promise<PaymentGatewayRecord> {
    // NEXA v095 PR-4 C: the verified-phone gate, before any payment row (see `gatewayRouteFor`).
    await this.refuseUnverifiedPhone(scope, customerId, provider, tx);
    const routes = await this.deps.gateways.routesFor(
      scope,
      customerId,
      'WALLET_TOPUP',
      amount,
      tx,
    );
    const chosen = routes.find((route) => route.provider === provider);
    if (chosen === undefined) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.TOPUP_NOT_OFFERED,
        'That payment route is not offered for this top-up.',
      );
    }
    if (chosen.descriptor.settlesVia !== 'MANUAL_TRANSFER') {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'This payment route does not settle by transfer.',
        { reason: 'SETTLEMENT_NOT_MANUAL' },
      );
    }
    return chosen.gateway;
  }

  /**
   * The route this top-up is issued against, and the bounds it imposes.
   *
   * Two calls rather than one, because the amount check is the caller's to combine: the
   * installation-wide floor from `offeredTopup` and the route's own bounds both apply,
   * and most-restrictive wins on either side.
   */
  private async topupGateway(
    scope: TenantContext,
    customerId: UserId,
    amount: Money,
    tx: TransactionScope,
  ): Promise<OfferedGateway> {
    const offered = await this.deps.gateways.offer(scope, customerId, amount, tx);
    this.deps.gateways.assertAmountAccepted(offered, amount);
    return offered;
  }

  /**
   * A payment and the destination it was ISSUED against, read rather than recomputed.
   *
   * Null for a payment created before 5A existed. The surface falls back to the old
   * instructions key for exactly those, which is the only thing it can truthfully say
   * about a payment whose destination was never recorded.
   */
  private async instructionFor(
    scope: TenantContext,
    payment: PaymentRecord,
  ): Promise<ManualTransferInstruction> {
    return {
      payment,
      destination: await this.deps.destinations.findByPayment(scope, payment.id),
    };
  }

  /**
   * The commercial half of the settlement question: can this action be applied?
   *
   * A thin adapter over `ProvisioningService.prepareCommercialAction` that finds the
   * invoice line first. The missing line stays a THROW under both dispositions — it
   * means `service_commercial_actions_order_key` is broken, which no retry fixes, and
   * refunding an order whose purchase nothing describes would move money on the
   * strength of a row that should have been impossible.
   */
  private async prepareCommercialSettlement(
    scope: TenantContext,
    order: OrderRecord,
    tx: TransactionScope,
    onIneligible: 'REFUSE' | 'REFUND',
  ): Promise<
    | { readonly outcome: 'FULFILLABLE' }
    | { readonly outcome: 'UNFULFILLABLE'; readonly reason: string }
  > {
    const action = await this.deps.commercialActions.findByOrderId(scope, order.id, tx);
    if (action === null) {
      throw new Error(`order ${order.id} is ${order.purpose} and carries no commercial action`);
    }
    return this.deps.provisioning.prepareCommercialAction(
      scope,
      {
        serviceId: action.serviceId,
        kind: action.kind,
        customerId: order.customerId,
        purchasedTrafficBytes: action.purchasedTrafficBytes,
        purchasedDeviceCount: action.purchasedDeviceCount,
        // WP-A6: a location change's target is on the change request frozen with the order.
        orderId: order.id,
        paidAmountMinor: order.totals.total.amountMinor,
      },
      tx,
      onIneligible,
    );
  }

  /**
   * The receipt-review surfaces' invariant: a decision made FROM a receipt needs a receipt.
   * The same refusal `ReceiptDispositionService.creditToWallet` gives a transfer with none.
   */
  private async assertReceiptIfRequired(
    scope: TenantContext,
    payment: PaymentRecord,
    required: true | undefined,
    tx: TransactionScope,
  ): Promise<void> {
    if (required !== true) return;
    if ((await this.deps.receipts.countForPayment(scope, payment.id, tx)) > 0) return;
    throw errors.conflict(
      COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
      'This transfer carries no receipt to review.',
      { state: payment.state, reason: 'NO_RECEIPT' },
    );
  }

  /**
   * An operator confirming that an out-of-band transfer arrived.
   *
   * The confirmation carries a NOTE and nothing else. It cannot restate the amount —
   * `confirmPaymentRequestSchema` has no such field, `PaymentRepository.confirm` takes
   * no such parameter, and `nexa_payments_confirmation_guard` would refuse the write.
   * Three layers, because an operator able to adjust the amount at approval time is an
   * operator able to approve a different payment from the one the customer made.
   *
   * The settlement is in the same transaction, so an approved receipt and a paid order
   * are one fact rather than two that can disagree.
   */
  async confirmManualTransfer(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: ManualConfirmation,
  ): Promise<{ readonly payment: PaymentRecord; readonly order: OrderRecord | null }> {
    const paymentId = this.paymentId(id);
    const denial = { action: 'payment.confirm', entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_REVIEW_PERMISSION, denial);

    /*
     * The DECISION is part of the identity, not only the payment and the note.
     *
     * Approve and reject share this namespace and would otherwise share a hash: same
     * payment, same note shape. A caller deriving its key from the payment — which is
     * the obvious thing for an API client or the Telegram admin surface OQ-4C-03
     * contemplates to do — could then reject a receipt and later "confirm" it with the
     * same key, and the store would answer from its record: HTTP 200, no state change,
     * no audit row, and a caller told the order settled when it did not. The mismatch
     * guard cannot catch it because the payload really is identical; only the command
     * differs. `requestManualTransfer` discriminates itself from `settleFromWallet` the
     * same way, with `method` in the hash.
     */
    const requestHash = hashRequest({ paymentId, note: input.note, decision: 'CONFIRM' });
    const replayed = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      OPERATOR_NAMESPACE,
      input.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) {
      const existing = await this.deps.repository.findById(scope, paymentId);
      if (existing !== null) {
        return { payment: existing, order: await this.orderOf(scope, existing) };
      }
    }

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_REVIEW_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);

        const payment = await this.deps.repository.findById(scope, paymentId, tx);
        if (payment === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }
        this.assertMethodAvailable(payment.method);

        /*
         * Already CONFIRMED is the end state the caller asked for, not an error.
         *
         * Two operators pressing approve, or one pressing it twice, must not be told
         * the payment is broken. What they must NOT get is a second confirmation, and
         * they cannot: `confirm` is a conditional UPDATE on `state = 'PENDING'` and
         * `payments_order_confirmed_key` allows at most one CONFIRMED payment per order.
         */
        if (payment.state === 'CONFIRMED') {
          return { payment, order: await this.orderOf(scope, payment, tx) };
        }
        if (payment.state !== 'PENDING') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'This payment can no longer be confirmed.',
            // The standing state, so the loser of a disposition race can say which won.
            { state: payment.state },
          );
        }
        await this.assertReceiptIfRequired(scope, payment, input.requireReceipt, tx);
        /*
         * NO ORDER means a wallet top-up, and 5B is the phase that answers what it
         * settles: nothing. It credits.
         *
         * The dispatch is the COLUMN, not a purpose field or an inference — a payment
         * either names an order or it does not, and that is the whole distinction. So a
         * top-up cannot reach the settlement path and an order payment cannot reach the
         * credit path, whatever a caller believes it is confirming.
         */
        if (payment.orderId === null) {
          const credited = await this.confirmAndCredit(
            scope,
            actor,
            tx,
            payment,
            {
              evidenceKind: 'OPERATOR_REVIEW',
              evidenceNote: input.note,
              confirmedByAdminId: adminIdOf(actor),
              confirmedAt: now,
            },
            now,
            denial.action,
          );
          await rememberOnce(
            this.deps.idempotency,
            scope,
            OPERATOR_NAMESPACE,
            input.idempotencyKey,
            requestHash,
            { paymentId },
            tx,
          );
          return { payment: credited, order: null };
        }

        const order = await this.orderAwaitingPayment(
          scope,
          payment.orderId,
          payment.customerId,
          tx,
          now,
          'OPERATOR_MAY_CONFIRM_LATE',
        );

        return this.confirmAndSettle(
          scope,
          actor,
          tx,
          payment,
          order,
          {
            evidenceKind: 'OPERATOR_REVIEW',
            evidenceNote: input.note,
            confirmedByAdminId: adminIdOf(actor),
            confirmedAt: now,
          },
          now,
          denial.action,
          { idempotencyKey: input.idempotencyKey, requestHash, namespace: OPERATOR_NAMESPACE },
        );
      },
    );
  }

  /**
   * Confirming a top-up: the money is on record, so the wallet is credited. Once.
   *
   * `confirmAndSettle`'s sibling, and the differences are the point.
   *
   * ## What makes it exactly one credit
   *
   * Two things, and neither is a check this code performs:
   *
   * 1. `PaymentRepository.confirm` is a conditional UPDATE on `state = 'PENDING'`, so of
   *    two operators pressing approve together exactly one moves the row. The loser is
   *    told the outcome rather than given an error, which is the same courtesy the
   *    settlement path extends.
   * 2. The ledger reference is DERIVED FROM THE PAYMENT — `<payment id>:topup` — and
   *    `wallet_entries_tenant_reference_key` plus `wallet_entries_topup_payment_key`
   *    (migration 0068) refuse a second row under it. So a retry after a crash between
   *    the confirm and the append, a redelivered request, and a future gateway callback
   *    funding the same top-up all land on the row that is already there.
   *
   * The reference is deliberately NOT derived from the confirming command's idempotency
   * key, the way `settleFromWallet`'s debit is. That key belongs to one operator's
   * request; two operators have two keys, and two keys would have minted two references
   * for one payment. The payment is the thing that must be credited once, so the payment
   * is what the reference is made of.
   *
   * ## What it deliberately does not do
   *
   * No order is read, no order transitions, and nothing is provisioned — there is no
   * order to settle and no service to create. A top-up that reached
   * `planForSettledOrder` would be a customer charged for an account nobody bought.
   *
   * ## The currency check
   *
   * A payment's amount is frozen at request time and `sales.currency` can be changed
   * afterwards. Crediting the old denomination would put money in a wallet that no order
   * can be priced against — `WALLET_CURRENCY_UNSUPPORTED`'s own definition — so this
   * refuses, which rolls the confirmation back. The operator's remedy is to reject the
   * payment; the tenant's is to stop changing the currency under live payments.
   */
  private async confirmAndCredit(
    scope: TenantContext,
    actor: ActorContext,
    tx: TransactionScope,
    payment: PaymentRecord,
    confirmation: {
      readonly evidenceKind:
        | 'WALLET_DEBIT'
        | 'OPERATOR_REVIEW'
        | 'GATEWAY_INQUIRY'
        | 'GATEWAY_CALLBACK'
        | 'RECONCILIATION';
      readonly evidenceNote: string | null;
      readonly confirmedByAdminId: string | null;
      readonly confirmedAt: Date;
    },
    now: Date,
    action: string,
    /**
     * The state the confirmation leaves (§9.6.4): `PENDING` for every rail, `UNKNOWN` only
     * for an operator's reconciliation of a gateway payment whose review lapsed. The SAME
     * body either way — one settlement path, one credit, one set of ledger indexes.
     */
    from: 'PENDING' | 'UNKNOWN' = 'PENDING',
  ): Promise<PaymentRecord> {
    const selling = await this.sellingCurrency(scope, tx);
    if (payment.amount.currency !== selling) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.WALLET_CURRENCY_UNSUPPORTED,
        'This top-up is denominated in a currency this installation no longer sells in.',
      );
    }

    // The original quote stays frozen. An authenticated partial wallet top-up puts only
    // its exactly representable principal on the ledger and in the credited events.
    const providerInvoice =
      payment.gatewayProvider === 'TETRAPAY'
        ? await this.deps.gatewayInvoices.findByPayment(scope, payment.id, tx)
        : null;
    const creditAmount = this.tetraPayCreditAmount(payment, providerInvoice);
    if (creditAmount === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
        'TetraPay partial payment requires reconciliation.',
      );
    }

    const moved =
      from === 'UNKNOWN'
        ? await this.deps.repository.reconcileConfirm(scope, payment.id, confirmation, now, tx)
        : await this.deps.repository.confirm(scope, payment.id, confirmation, now, tx);
    if (!moved) {
      /*
       * Somebody else moved the row out of PENDING first — and WHICH way decides whether
       * this is a success.
       *
       * `confirm` and `resolve` both take the row from PENDING, so the racer is either
       * another confirmation or a rejection, a cancellation or the expiry sweep. Reading
       * the row back and returning it unconditionally reported all four as this
       * confirmation's outcome: the Web Admin showed its confirmation toast and the
       * Telegram admin path replied "approved" over a payment now FAILED or EXPIRED,
       * with no wallet credit written and nothing to tell the operator so.
       *
       * Only a CONFIRMED row is this command's result, and returning it is the idempotent
       * answer the losing duplicate is owed. Anything else is the rejection path's own
       * answer, and it is stated with the rejection path's own code.
       */
      const current = await this.deps.repository.findById(scope, payment.id, tx);
      if (current === null) {
        throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
      }
      if (current.state !== 'CONFIRMED') {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
          'This payment was already resolved another way and cannot be confirmed.',
          { state: current.state },
        );
      }
      return current;
    }

    const confirmed = await this.deps.repository.findById(scope, payment.id, tx);
    if (confirmed === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }
    /*
     * `payments_confirmed_check` makes this true. Restated as a check rather than a cast
     * for `confirmAndSettle`'s reason: a type cannot see a database constraint, and this
     * would fire if the constraint were ever dropped.
     */
    if (confirmed.evidenceKind === null) {
      throw new Error(`payment ${confirmed.id} is CONFIRMED with no evidence kind.`);
    }

    if (providerInvoice?.tetraPay?.partial === true) {
      const fee = gatewayCustomerFeeMinor(
        creditAmount.amountMinor,
        payment.customerFee?.basisPoints ?? 0,
      );
      const recorded = await this.deps.gatewayInvoices.recordTetraPayWalletApplication?.(
        scope,
        payment.id,
        {
          principalMinor: creditAmount.amountMinor.toString(),
          feeMinor: fee.toString(),
        },
        tx,
      );
      if (recorded !== true)
        throw new Error('The TetraPay partial wallet application could not be recorded.');
    }

    const { entry, inserted } = await this.deps.wallet.append(
      scope,
      {
        id: this.deps.ids.uuid(),
        customerId: confirmed.customerId,
        direction: 'CREDIT',
        /*
         * WHERE the money came from, by the payment's method: a card-to-card transfer an
         * operator reviewed is `TOPUP_RECEIPT`, an external gateway's approved payment is
         * `TOPUP_GATEWAY` (WP11A). Each has its own once-per-payment index, and both use
         * the same derived reference, so one payment is one principal whichever it is.
         */
        reason: confirmed.method === 'GATEWAY' ? 'TOPUP_GATEWAY' : 'TOPUP_RECEIPT',
        amount: creditAmount,
        reference: `${confirmed.id}:topup`,
        orderId: null,
        paymentId: confirmed.id,
        note: null,
        now,
      },
      tx,
    );

    /*
     * The ledger write announces itself (P4, D4), like every other writer of this ledger:
     * `WalletEntryRecorded`, in this transaction, and only when this transaction WROTE
     * the entry — the loser of two racing confirmations re-read it, and one movement is
     * one event.
     */
    if (inserted) {
      await this.deps.outbox.write(tx, actor, {
        eventType: 'WalletEntryRecorded',
        aggregateType: 'Wallet',
        aggregateId: entry.customerId,
        payload: {
          customerId: entry.customerId,
          entryId: entry.id,
          direction: entry.direction,
          reason: entry.reason,
          amountMinor: entry.amount.amountMinor.toString(),
          currency: entry.amount.currency,
        },
      });
    }

    /*
     * The top-up GIFT (Payment File 02 §17, D5), in the transaction that credited the
     * principal and only when this transaction WROTE the principal.
     *
     * - The percentage is the payment's own SNAPSHOT, taken from its route when it was
     *   created and frozen by 0114 — never the route's value now, so an operator's later
     *   edit cannot change a promise already made.
     * - The basis is the payment's PRINCIPAL, never a ledger entry, so a gift can never
     *   earn a gift (invariant 13).
     * - `floor(principal × percent / 100)` through the WP8 engine's own
     *   `cashbackAmountMinor`, written only when above zero: a 0% route earns nothing and
     *   says nothing.
     * - A separate `CASHBACK_TOPUP` entry under `<paymentId>:topup-cashback`, never folded
     *   into the principal. `wallet_entries_topup_cashback_payment_key` allows one per
     *   payment, so a replay or a racing confirmation converges on one gift even if a
     *   writer skipped the `inserted` gate above it (invariant 11).
     */
    let gift: { readonly entryId: string; readonly inserted: boolean } | null = null;
    const giftMinor = inserted
      ? cashbackAmountMinor(creditAmount.amountMinor, confirmed.topupCashbackPercent ?? 0)
      : 0n;
    if (giftMinor > 0n) {
      const credited = await this.deps.wallet.append(
        scope,
        {
          id: this.deps.ids.uuid(),
          customerId: confirmed.customerId,
          direction: 'CREDIT',
          reason: 'CASHBACK_TOPUP',
          amount: money(giftMinor, confirmed.amount.currency),
          reference: topupCashbackReference(confirmed.id),
          orderId: null,
          paymentId: confirmed.id,
          note: null,
          now,
        },
        tx,
      );
      gift = { entryId: credited.entry.id, inserted: credited.inserted };
      if (credited.inserted) {
        await this.deps.outbox.write(tx, actor, {
          eventType: 'WalletEntryRecorded',
          aggregateType: 'Wallet',
          aggregateId: credited.entry.customerId,
          payload: {
            customerId: credited.entry.customerId,
            entryId: credited.entry.id,
            direction: credited.entry.direction,
            reason: credited.entry.reason,
            amountMinor: credited.entry.amount.amountMinor.toString(),
            currency: credited.entry.amount.currency,
          },
        });
      }
    }

    await this.deps.audit.record(
      scope,
      actor,
      {
        action,
        entityType: 'Payment',
        entityId: confirmed.id,
        before: { state: payment.state },
        after: {
          state: confirmed.state,
          evidenceKind: confirmed.evidenceKind,
          orderId: null,
          /*
           * The gift, when this confirmation wrote one: its entry, and the snapshot it
           * was computed from, so the log answers "why this figure" without the route.
           */
          topupCashbackPercent: confirmed.topupCashbackPercent,
          giftEntryId: gift?.entryId ?? null,
          amountMinor: creditAmount.amountMinor.toString(),
          currency: confirmed.amount.currency,
          /*
           * WHICH ledger entry, and whether this transaction wrote it. `inserted` false
           * means the entry was already there under the derived reference — the second
           * of two racing confirmations, or a retry — and an audit row that claimed a
           * credit either way would make the log disagree with the ledger.
           */
          walletEntryId: entry.id,
          credited: inserted,
        },
        result: 'SUCCESS',
      },
      tx,
    );

    await this.deps.outbox.write(tx, actor, {
      eventType: 'PaymentConfirmed',
      aggregateType: 'Payment',
      aggregateId: confirmed.id,
      payload: {
        customerId: confirmed.customerId,
        // Null, and the event's shape already allows it. A consumer that assumed an
        // order here would be assuming every payment buys something.
        orderId: confirmed.orderId,
        method: confirmed.method,
        evidenceKind: confirmed.evidenceKind,
        amountMinor: creditAmount.amountMinor.toString(),
        currency: confirmed.amount.currency,
      },
    });

    /*
     * The customer is told, in THIS transaction.
     *
     * 4J's rule: the announcement is enqueued by the transaction that made the fact true,
     * so there is no window in which the credit is committed and the queue row is not.
     * Guarded on `inserted` so the loser of a race does not attempt a write it does not
     * need — but the GUARANTEE is `customer_notifications_subject_key`, unique on
     * (tenant, kind, subject), and the enqueue is `ON CONFLICT DO NOTHING` against it.
     * Stated that way round because the falsification pass proved it: forcing this
     * branch to `true` left the suite green, so a reader who believed the guard was the
     * invariant would be wrong, and the one place a duplicate is actually refused is the
     * index.
     *
     * A top-up is the only confirmed payment that buys nothing, so this lane is the only
     * thing that tells them. The answer is not checked, for `rejectManualTransfer`'s
     * reason: a customer with no durable bot link has nobody to tell, and a messaging
     * concern may not veto an operator's decision about money.
     */
    if (inserted) {
      await this.deps.notifier.notify(
        scope,
        confirmed.customerId,
        'WALLET_TOPUP_CREDITED',
        confirmed.id,
        now,
        tx,
      );
    }
    /*
     * And the gift, as its OWN fact (File 02 §18), enqueued after the principal's so the
     * customer reads them in that order. Once-only by `customer_notifications_subject_key`
     * on (tenant, kind, payment); never for a 0% route, which wrote no gift.
     */
    if (gift?.inserted === true) {
      await this.deps.notifier.notify(
        scope,
        confirmed.customerId,
        'WALLET_TOPUP_GIFT_CREDITED',
        confirmed.id,
        now,
        tx,
      );
    }

    return confirmed;
  }

  /**
   * An operator recording that the money did NOT arrive.
   *
   * The other half of `receipts.review`, which has read *"Approve or reject a receipt"*
   * since the permission catalogue was frozen and had only the approve half behind it
   * until this release. `docs/phase4g-audit.md` records what that cost: a transfer that
   * never came left its payment PENDING for ever, its reference live, and its order
   * sitting in the admin as awaiting payment with nothing an operator could do to it.
   *
   * It is the exact mirror of `confirmManualTransfer` and deliberately so — same
   * permission, same namespace, same replay, same conditional UPDATE — with one
   * difference that matters: **no money moves and no order changes.** There is no
   * settlement to perform, because a rejection is the assertion that there was never
   * anything to settle.
   *
   * ## What it deliberately does NOT do to the order
   *
   * The order stays `AWAITING_PAYMENT` until its own deadline. A rejected transfer is
   * not a withdrawn purchase: the customer still wants the thing and may pay for it
   * from their wallet, or transfer again with a new reference, inside the window they
   * were given. Cancelling the order here would be this method deciding that a failed
   * attempt ends the intent, which is a policy nobody has stated —
   * `docs/open-questions.md` carries it rather than this code inventing it.
   *
   * ## Why there is no un-reject
   *
   * `PAYMENT_MACHINE` has no edge out of `FAILED`, migration 0052 freezes the row, and
   * the remedy for a rejection that was wrong is a new payment rather than an edited
   * one — the same shape `commerce.ts` fixes for orders, where a settlement that turns
   * out to be wrong is a refund plus a new order and never a reopened one.
   */
  async rejectManualTransfer(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: ManualRejection,
  ): Promise<PaymentRecord> {
    const paymentId = this.paymentId(id);
    const denial = { action: 'payment.reject', entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_REVIEW_PERMISSION, denial);

    /*
     * The reason is mandatory HERE, not only in the Telegram capture that collects it: this
     * is the one path that rejects, and a caller that skipped the capture must not produce a
     * rejection the customer is told nothing about.
     */
    const note = input.note.trim();
    if (note === '' || Array.from(note).length > ADMIN_CAPTURE_REASON_MAX_LENGTH) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'A rejection needs a reason.',
        { reason: 'REJECT_REASON_REQUIRED' },
      );
    }

    // The decision is part of the identity — see `confirmManualTransfer`, where the
    // same line carries the reasoning and the other half of this pair.
    const requestHash = hashRequest({ paymentId, note, decision: 'REJECT' });
    const replayed = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      OPERATOR_NAMESPACE,
      input.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) {
      const existing = await this.deps.repository.findById(scope, paymentId);
      if (existing !== null) return existing;
    }

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_REVIEW_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);

        const payment = await this.deps.repository.findById(scope, paymentId, tx);
        if (payment === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }

        /*
         * Already FAILED is the end state the caller asked for, not an error.
         *
         * Two operators pressing reject, or one pressing it twice, must not be told the
         * payment is broken — the same rule `confirmManualTransfer` states for its own
         * end state. What they cannot get is a second rejection, and they cannot:
         * `resolve` is a conditional UPDATE on `state = 'PENDING'`.
         */
        if (payment.state === 'FAILED') {
          /*
           * ...unless the FAILED is a credit-to-wallet (Payment File 02 §11, D2). The
           * three dispositions are mutually exclusive, and a reject that arrives after a
           * credit is the LOSER of that race, not a repeat of itself: answering it with
           * the payment would tell the reviewer "rejected" over money that went to the
           * wallet. Refused, with the disposition that won.
           */
          if ((await this.deps.receiptCredits.findByPayment(scope, paymentId, tx)) !== null) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
              'This payment was credited to the wallet and cannot be rejected.',
              { state: payment.state, disposition: 'CREDITED_TO_WALLET' },
            );
          }
          return payment;
        }
        /*
         * Every other non-PENDING state is a real refusal, and CONFIRMED is the one
         * that matters: a confirmed payment is rejected by a REFUND, not by an edit.
         * There is deliberately no check that the method is `MANUAL_TRANSFER` — a
         * wallet payment is created and confirmed in the same transaction and is
         * therefore never PENDING, so this check already covers it without a second
         * rule that could disagree with the first.
         */
        if (payment.state !== 'PENDING') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'This payment can no longer be rejected.',
          );
        }
        await this.assertReceiptIfRequired(scope, payment, input.requireReceipt, tx);

        const moved = await this.deps.repository.resolve(
          scope,
          paymentId,
          'FAILED',
          {
            resolvedByAdminId: adminIdOf(actor),
            resolutionNote: note,
            resolvedAt: now,
          },
          now,
          tx,
        );
        /*
         * The row was PENDING a moment ago and is not now, so somebody else moved it —
         * the other operator's confirmation, or the expiry sweep. Refusing rather than
         * reporting success is the whole reason `resolve` returns a boolean: a caller
         * that ignored it would audit a rejection that did not happen.
         */
        if (!moved) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'This payment can no longer be rejected.',
          );
        }

        const rejected = await this.deps.repository.findById(scope, paymentId, tx);
        /* istanbul ignore next -- the UPDATE above reported one row; this cannot be null. */
        if (rejected === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'payment.reject',
            entityType: 'Payment',
            entityId: paymentId,
            before: { state: payment.state },
            after: {
              state: rejected.state,
              /*
               * The NOTE is not repeated here. It is on the row, frozen by 0052, and an
               * audit payload is not a second place to keep an operator's text about
               * somebody's bank transfer — `docs/conventions.md` keeps audit payloads to
               * what changed.
               */
              resolvedByAdminId: rejected.resolvedByAdminId,
              orderId: payment.orderId,
              /* Stated because it is the surprising part: a rejection leaves the order
               * open, and an operator reading this row should not have to infer it. */
              orderLeftAwaitingPayment: true,
            },
            result: 'SUCCESS',
          },
          tx,
        );

        /*
         * The customer learns of it. `OQ-4G-01`'s other half.
         *
         * Inside this transaction, so a rejection cannot commit without the notification
         * nor the notification without the rejection. The answer is not checked: a
         * customer with no durable bot link has nobody to tell, and refusing the whole
         * rejection because a messaging concern could not be addressed would let the
         * lane veto an operator's decision about money.
         */
        await this.deps.notifier.notify(
          scope,
          payment.customerId,
          'PAYMENT_REJECTED',
          paymentId,
          now,
          tx,
        );
        // The financial log hears of it (WP18) — after this commits, never inside it.
        await this.deps.outbox.write(tx, actor, {
          eventType: 'PaymentFailed',
          aggregateType: 'Payment',
          aggregateId: paymentId,
          payload: {
            customerId: payment.customerId,
            orderId: payment.orderId,
            method: payment.method,
            cause: 'REJECTED',
          },
        });

        await rememberOnce(
          this.deps.idempotency,
          scope,
          OPERATOR_NAMESPACE,
          input.idempotencyKey,
          requestHash,
          { paymentId },
          tx,
        );
        return rejected;
      },
    );
  }

  /**
   * One of a customer's OWN pending transfers, for a surface about to ask them a
   * question about it.
   *
   * Ownership is the authorization and there is no permission charged, which is the
   * shape `ProvisioningService.getForCustomer` already uses and states the reason for:
   * a customer asking for an id they do not own gets the same answer as one that does
   * not exist, because telling those apart lets somebody enumerate ids by watching
   * which refusal comes back. Here the answer is simply `null`, because the caller is
   * deciding whether to draw a question rather than performing anything.
   *
   * It returns only a PENDING one. A surface that asked "are you sure you want to
   * withdraw this?" about a payment already closed would be offering a question whose
   * answer is refused — the failure `serviceTerminateAsk` re-reads the service to
   * avoid.
   */
  async pendingTransferForCustomer(
    scope: TenantContext,
    customerId: UserId,
    id: string,
  ): Promise<PaymentRecord | null> {
    const parsed = paymentIdSchema.safeParse(id);
    if (!parsed.success) return null;
    const payment = await this.deps.repository.findById(scope, parsed.data);
    if (payment === null || payment.customerId !== customerId) return null;
    return payment.state === 'PENDING' ? payment : null;
  }

  /**
   * R12 F3 (lead review): one of a customer's OWN pending card-to-card transfers with the
   * destination it was ISSUED against — what the surface needs to draw that transfer's own
   * invoice again ("open the invoice"), instead of starting a new payment. Null for anything
   * else (another customer's, not pending, not a manual transfer), the same null each time.
   * A read: nothing is issued, extended or re-keyed.
   */
  async pendingTransferInstructionForCustomer(
    scope: TenantContext,
    customerId: UserId,
    id: string,
  ): Promise<ManualTransferInstruction | null> {
    const payment = await this.pendingTransferForCustomer(scope, customerId, id);
    if (payment === null || payment.method !== 'MANUAL_TRANSFER') return null;
    return this.instructionFor(scope, payment);
  }

  /**
   * A customer withdrawing a pending transfer they started and decided not to make.
   *
   * `PAYMENT_MACHINE`'s `CANCEL` edge, which had no caller. Until this release the only
   * way out of a manual transfer a customer changed their mind about was to never pay:
   * the row stayed PENDING with its reference live, and `requestManualTransfer`'s own
   * docblock records the consequence — one pending transfer per order exists precisely
   * because a second one could not be got rid of.
   *
   * ## What it names, and what it re-reads
   *
   * The command carries a payment id and an idempotency key. The OWNER is re-read from
   * the row and compared to the customer the surface authenticated, which is what makes
   * a guessed id useless; a payment that is not theirs answers exactly as one that does
   * not exist, for the reason `orderAwaitingPayment` gives — a distinct refusal is an
   * oracle for anybody willing to guess.
   *
   * ## Why it does not check for a block
   *
   * `assertCustomerMayPay` refuses a BLOCKED customer on the two paths that MOVE money.
   * A withdrawal moves none and reduces what is owed, so refusing it would leave a
   * blocked customer's payment live with no way for them to close it. The bot refuses a
   * blocked customer at the surface in any case.
   *
   * ## What it does NOT do to the order
   *
   * The same as a rejection: the order stays `AWAITING_PAYMENT` until its own deadline,
   * so a customer who withdrew a transfer can still pay from their wallet. Cancelling
   * the order would make "I would rather pay another way" mean "I do not want this",
   * and those are different facts about the same row — the distinction `commerce.ts`
   * keeps `CANCELLED` and `EXPIRED` apart for.
   */
  async withdrawPending(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    withdrawal: PaymentWithdrawal,
  ): Promise<PaymentRecord> {
    const paymentId = this.paymentId(withdrawal.paymentId);
    const denial = { action: 'payment.withdraw', entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);

    const requestHash = hashRequest({ paymentId, customerId });
    const replayed = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      CUSTOMER_NAMESPACE,
      withdrawal.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) {
      const existing = await this.deps.repository.findById(scope, paymentId);
      if (existing !== null) return existing;
    }

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);

        /*
         * FOR UPDATE, the lock `ReceiptService.submit` files a receipt under — so a
         * receipt and this withdrawal are serialised, and the count below cannot be
         * stale. An unlocked read let a receipt commit between the count and the
         * conditional UPDATE, and the UPDATE would then withdraw a transfer under review.
         */
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        if (payment === null || payment.customerId !== customerId) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }

        /* The end state the caller asked for. A second tap is not an error. */
        if (payment.state === 'CANCELLED') return payment;
        if (payment.state !== 'PENDING') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'This payment is no longer pending.',
          );
        }

        /*
         * A Stars payment approved at checkout moments ago is not theirs to withdraw
         * either (Codex review of #85): Telegram charges right after the approval. Read
         * from the row this transaction holds FOR UPDATE, which the approval also writes,
         * so the two are serialised.
         */
        if (
          payment.checkoutHeldUntil !== null &&
          payment.checkoutHeldUntil.getTime() > now.getTime()
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_CHECKOUT_IN_PROGRESS,
            'A Telegram Stars payment is being completed.',
          );
        }

        /*
         * Nor a payment whose receipt a provider is reviewing (TonPays Telegram, §9.6.3 f):
         * read from the row held FOR UPDATE, the lock the acknowledgement is recorded under.
         */
        if (payment.providerReviewUntil !== null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
            'The gateway is reviewing a receipt for this payment.',
          );
        }
        // Nor one whose receipt is on its way to the provider, or not yet answered (F3).
        if (await this.deps.repository.hasGatewayReceiptInFlight(scope, paymentId, tx)) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
            'A receipt for this payment has been sent to the gateway.',
          );
        }

        /*
         * A transfer the customer sent a RECEIPT for is not theirs to withdraw (Payment
         * File 02 §9, D1). The receipt has no timer and leaves review only through a
         * reviewer's approve, reject or credit — a withdrawal would be a fourth way out
         * that decides nothing about money the customer says they sent.
         */
        if ((await this.deps.receipts.countForPayment(scope, paymentId, tx)) > 0) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
            'A receipt for this transfer is waiting to be reviewed.',
          );
        }

        const moved = await this.deps.repository.resolve(
          scope,
          paymentId,
          'CANCELLED',
          /*
           * No administrator and no note. Nobody reviewed this and nothing was decided
           * about the money — `payments_resolution_reviewer_check` would refuse an
           * admin id here anyway, which is the schema saying the same thing where a
           * later edit to this file cannot disagree with it.
           */
          { resolvedByAdminId: null, resolutionNote: null, resolvedAt: now },
          now,
          tx,
        );
        if (!moved) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'This payment is no longer pending.',
          );
        }

        const cancelled = await this.deps.repository.findById(scope, paymentId, tx);
        /* istanbul ignore next -- the UPDATE above reported one row; this cannot be null. */
        if (cancelled === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }

        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'payment.withdraw',
            entityType: 'Payment',
            entityId: paymentId,
            before: { state: payment.state },
            after: {
              state: cancelled.state,
              orderId: payment.orderId,
              orderLeftAwaitingPayment: true,
            },
            result: 'SUCCESS',
          },
          tx,
        );

        await rememberOnce(
          this.deps.idempotency,
          scope,
          CUSTOMER_NAMESPACE,
          withdrawal.idempotencyKey,
          requestHash,
          { paymentId },
          tx,
        );
        return cancelled;
      },
    );
  }

  /**
   * A customer saying they have sent the transfer they were given a reference for.
   *
   * `docs/phase4h-audit.md` §4 measured the gap this closes: the bot hands out bank
   * details and a reference and the flow is then silent in both directions, so an
   * operator learns of a transfer from their bank rather than from the product, and
   * `bot.payment.received_for_review` — the frozen sentence for exactly this moment —
   * had no producer at all.
   *
   * ## It is a CLAIM, and the design turns on that
   *
   * Nothing about the money changes. The payment stays `PENDING`, `PAYMENT_MACHINE`
   * takes no edge, `PAYMENT_EVIDENCE_KINDS` is untouched and an operator with
   * `receipts.review` still has to confirm it against their bank. What changes is one
   * timestamp an operator can SEE, which is the whole of what the customer was unable
   * to communicate.
   *
   * A `SIGNALLED` state was the alternative and is rejected: it would put a customer's
   * assertion on the same axis as a reviewed confirmation, and the legacy receipt
   * review is what that looks like — `PRBR-004` records that "receipt" and "payment"
   * name one record there, so nobody can tell what was claimed from what was checked.
   *
   * ## Why it does not check for a block
   *
   * `withdrawPending` gives the reason and it applies unchanged: `assertCustomerMayPay`
   * refuses a BLOCKED customer on the two paths that MOVE money, and this moves none.
   * A blocked customer who has already sent a transfer is precisely somebody an
   * operator needs to hear from.
   *
   * ## What a second tap does
   *
   * Nothing, and it is not an error. `signalSent` requires `customer_signalled_at IS
   * NULL`, so the FIRST claim is the recorded one — the moment an operator compares
   * against their bank statement must not move when the customer taps again a day
   * later. A `false` from the repository is treated exactly as a replay is, which is
   * what makes the button safe to leave in a chat for ever.
   */
  async signalTransferSent(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    signal: PaymentSentSignal,
  ): Promise<TransferSignalResult> {
    const paymentId = this.paymentId(signal.paymentId);
    const denial = { action: 'payment.signal_sent', entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);

    const requestHash = hashRequest({ paymentId, customerId });
    const replayed = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      CUSTOMER_NAMESPACE,
      signal.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) {
      const existing = await this.deps.repository.findById(scope, paymentId);
      if (existing !== null) {
        /*
         * The window is READ on this path, never re-opened.
         *
         * This is one Telegram update delivered twice, not a second tap — a second tap
         * carries a different key and goes through the mutation below. Re-opening would
         * extend a deadline the customer was already told, and reporting the original
         * window as open when it has since closed would ask for a file that would then
         * be refused. So whatever is open now is what the customer is told, and null is
         * a real answer.
         */
        const open = await this.deps.receiptCaptures.findOpen(
          scope,
          signal.botInstanceId,
          customerId,
        );
        const stillOpen =
          open !== null &&
          open.paymentId === paymentId &&
          open.expiresAt.getTime() > this.deps.clock.now().getTime();
        return {
          payment: existing,
          receiptWindow: stillOpen
            ? {
                expiresAt: open.expiresAt,
                minutes: receiptWindowMinutes(open.expiresAt, this.deps.clock.now()),
              }
            : null,
        };
      }
    }

    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);

        const payment = await this.deps.repository.findById(scope, paymentId, tx);
        if (payment === null || payment.customerId !== customerId) {
          /*
           * The same answer a payment that does not exist gets, for the reason
           * `orderAwaitingPayment` states: a distinct refusal for "not yours" is an
           * oracle for anybody willing to guess ids.
           */
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }
        if (payment.state !== 'PENDING') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'This payment is no longer pending.',
          );
        }

        const stamped = await this.deps.repository.signalSent(scope, paymentId, now, tx);
        /*
         * `false` does NOT mean the claim is on record, and this used to assume it did.
         *
         * Three things produce it: the row was already signalled, it is not a transfer,
         * or it moved out of `PENDING` between the read above and this statement. The
         * first is a second tap and the reply is true; the third is a race with an
         * expiry, a rejection or a cancellation, and there the claim is NOT recorded,
         * no operator will ever see it, and the bot said "your transfer is on record"
         * anyway — with the idempotency store remembering that answer. Found by the
         * Codex review of PR #30.
         *
         * So the row is re-read and the reply follows the evidence: a
         * `customerSignalledAt` that exists is a claim on record whoever stamped it,
         * and its absence is reported as the terminal state the payment actually
         * reached. Throwing rolls back the idempotency row with it, so a retry after
         * the customer's next tap is answered by the state rather than by this reply.
         *
         * The audit row is written only when this call is the one that stamped it, so
         * the log does not grow a row per tap.
         */
        if (!stamped) {
          const settled = await this.deps.repository.findById(scope, paymentId, tx);
          if (settled === null) {
            throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
          }
          if (settled.customerSignalledAt === null) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
              'This payment is no longer pending.',
            );
          }
        }
        if (stamped) {
          await this.deps.audit.record(
            scope,
            actor,
            {
              action: 'payment.signal_sent',
              entityType: 'Payment',
              entityId: paymentId,
              before: { customerSignalledAt: null },
              after: { customerSignalledAt: now.toISOString(), state: payment.state },
              result: 'SUCCESS',
            },
            tx,
          );
        }

        await rememberOnce(
          this.deps.idempotency,
          scope,
          CUSTOMER_NAMESPACE,
          signal.idempotencyKey,
          requestHash,
          { paymentId },
          tx,
        );

        const current = await this.deps.repository.findById(scope, paymentId, tx);
        /* istanbul ignore next -- read inside the same transaction as the read above. */
        if (current === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }

        /*
         * The upload window, opened in THIS transaction.
         *
         * Opened whether or not this call is the one that stamped the claim. `stamped`
         * being false here means a second tap on a claim already recorded — the branch
         * above has already refused every other reading of it — and a customer tapping
         * again is a customer who wants to send the receipt. Refusing them a window
         * because the first tap recorded the claim would answer the photo that follows
         * with "nothing was expected".
         *
         * The audit row above is still written only when this call stamped it, because
         * that is a claim being recorded and this is not.
         */
        const expiresAt = receiptWindowExpiry(now, current.expiresAt);
        if (expiresAt === null) return { payment: current, receiptWindow: null };

        /*
         * The same lock `ReceiptService.submit` takes, and for the first of two reasons.
         *
         * A customer with two unpaid invoices can tap both buttons at once. Each of
         * these transactions closes what it can SEE and inserts; neither sees the
         * other's uncommitted row, so the second insert hits
         * `receipt_captures_open_key`, the webhook swallows the failure, and that tap is
         * answered with nothing while the window that survives names the other invoice.
         */
        await this.deps.receiptCaptures.lockForCustomer(
          scope,
          signal.botInstanceId,
          customerId,
          tx,
        );

        /*
         * And the second reason: a window is not promised when it cannot be used.
         *
         * After the fifth receipt the capture closed as `RECEIVED` and the payment is
         * still PENDING, so a later tap on the original button reached `open` and the
         * customer was told to send another — which `submit` then refuses with
         * `RECEIPT_LIMIT_REACHED` every time. `receiptWindow: null` answers with
         * `bot.payment.received_for_review` instead, which is true and promises
         * nothing. The count is read under the lock, so it cannot be stale.
         */
        const held = await this.deps.receipts.countForPayment(scope, paymentId, tx);
        if (held >= PAYMENT_RECEIPT_MAX_PER_PAYMENT) {
          return { payment: current, receiptWindow: null };
        }

        await this.deps.receiptCaptures.open(
          scope,
          {
            id: this.deps.ids.uuid() as ReceiptCaptureId,
            botInstanceId: signal.botInstanceId,
            customerId,
            paymentId,
            openedAt: now,
            expiresAt,
          },
          tx,
        );
        return {
          payment: current,
          receiptWindow: { expiresAt, minutes: receiptWindowMinutes(expiresAt, now) },
        };
      },
    );
  }

  // ---------------------------------------------------------------------------------------
  // WP11A — external gateway attempts (`docs/tonpays-gateway-audit.md` §5.4–§5.5).
  //
  // Three commands and nothing else. Creating an attempt is a DATABASE write: the call to
  // the provider happens later, in the worker, outside every transaction and never while
  // Telegram waits. Confirming one is the SAME settlement path every other rail uses —
  // `confirmAndSettle` or `confirmAndCredit` — with evidence `GATEWAY_INQUIRY`. Failing
  // one is `PENDING -> FAILED` with no administrator. None of the three knows TonPays.
  // ---------------------------------------------------------------------------------------

  /**
   * A customer choosing an external gateway to pay an ORDER.
   *
   * Carries an order id and a provider, and nothing else a figure could come from: the
   * amount is the order's frozen total, re-read inside the transaction. The route must be
   * among `routesFor(SERVICE_PURCHASE, total)` — the same question the pre-invoice asked
   * before it drew the button — and settle through `GATEWAY`.
   *
   * An OPEN attempt for this order through this provider — PENDING, inside its deadline,
   * its invoice being created or created — is handed back rather than doubled: two live
   * invoices for one order is a customer who can pay twice. A closed one (failed,
   * expired, or a create whose answer was lost) is not open, so the customer's next tap
   * is a NEW attempt with a new provider order id (brief §16). The order itself is never
   * cancelled by an attempt's failure.
   */
  async requestGatewayPayment(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    intent: {
      readonly idempotencyKey: string;
      readonly orderId: string;
      readonly provider: PaymentGatewayProvider;
    },
    beforeNewAttempt?: (now: Date, expiresAt: Date, tx: TransactionScope) => Promise<void>,
  ): Promise<GatewayAttempt> {
    const orderId = this.orderId(intent.orderId);
    const denial = { action: GATEWAY_REQUEST_ACTION, entityType: 'Order', entityId: orderId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);

    const requestHash = hashRequest({
      customerId,
      orderId,
      method: 'GATEWAY',
      provider: intent.provider,
    });
    const replayed = await this.replayedAttempt(scope, intent.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();
    const reference = this.referenceFor(intent.idempotencyKey, 'gateway');
    const paymentId = this.deps.ids.uuid() as PaymentId;

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        /*
         * The order's PENDING payments are locked BEFORE the customer — the order the wallet
         * purchase takes them in — so the money-in-flight read when a new attempt is opened
         * sees a provider receipt queued under one of those locks (OQ-TPTG-17, decided).
         */
        await this.deps.repository.lockPendingForOrder(scope, orderId, tx);
        // The customer row first, in the order every issuing path takes it.
        if (!(await this.deps.wallet.lockCustomer(scope, customerId, tx))) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        await this.assertCustomerMayPay(scope, customerId, tx);
        const order = await this.orderAwaitingPayment(
          scope,
          orderId,
          customerId,
          tx,
          now,
          'REFUSE_AFTER_DEADLINE',
        );
        const route = await this.gatewayRouteFor(
          scope,
          customerId,
          'SERVICE_PURCHASE',
          order.totals.total,
          intent.provider,
          now,
          tx,
        );
        return this.openGatewayAttempt(scope, actor, tx, {
          customerId,
          orderId,
          amount: order.totals.total,
          provider: route.provider,
          // An order payment promises no top-up gift (File 02 §17), exactly as the manual path.
          topupCashbackPercent: null,
          customerFeeBasisPoints: route.gateway.customerFeeBasisPoints,
          resolveConversion: route.resolveConversion,
          endpointBaseUrl: route.gateway.endpointBaseUrl ?? null,
          paymentLink: route.gateway.tonpaysPaymentLink ?? DEFAULT_TONPAYS_PAYMENT_LINK,
          gateway: route.gateway,
          paymentId,
          reference,
          now,
          idempotencyKey: intent.idempotencyKey,
          requestHash,
          beforeNewAttempt,
        });
      },
    );
  }

  /**
   * A customer topping their wallet up through an external gateway, for an amount they
   * typed or tapped (customer UX completion §F), through the route they chose.
   *
   * The amount is checked against the installation's floor and ceiling exactly as a
   * manual typed top-up is (`typedTopupAmount`), and the route must be among
   * `routesFor(WALLET_TOPUP, amount)` and settle through `GATEWAY`. The route's gift is
   * SNAPSHOTTED onto the payment now, frozen by 0114, and applied exactly once at
   * settlement by the existing top-up path.
   */
  async requestGatewayTopup(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    intent: {
      readonly idempotencyKey: string;
      readonly amount: Money;
      readonly provider: PaymentGatewayProvider;
    },
  ): Promise<GatewayAttempt> {
    const denial = { action: GATEWAY_REQUEST_ACTION, entityType: 'Customer', entityId: customerId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);

    const requestHash = hashRequest({
      customerId,
      amountMinor: intent.amount.amountMinor.toString(),
      currency: intent.amount.currency,
      provider: intent.provider,
      method: 'GATEWAY',
      purpose: 'WALLET_TOPUP',
    });
    const replayed = await this.replayedAttempt(scope, intent.idempotencyKey, requestHash);
    if (replayed !== null) return replayed;

    const now = this.deps.clock.now();
    const reference = this.referenceFor(intent.idempotencyKey, 'gateway-topup');
    const paymentId = this.deps.ids.uuid() as PaymentId;

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        if (!(await this.deps.wallet.lockCustomer(scope, customerId, tx))) {
          throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
        }
        await this.assertCustomerMayPay(scope, customerId, tx);
        const amount = await this.typedTopupAmount(scope, intent.amount, tx);
        const route = await this.gatewayRouteFor(
          scope,
          customerId,
          'WALLET_TOPUP',
          amount,
          intent.provider,
          now,
          tx,
        );
        return this.openGatewayAttempt(scope, actor, tx, {
          customerId,
          orderId: null,
          amount,
          provider: route.provider,
          topupCashbackPercent: route.gateway.topupCashbackPercent,
          customerFeeBasisPoints: route.gateway.customerFeeBasisPoints,
          resolveConversion: route.resolveConversion,
          endpointBaseUrl: route.gateway.endpointBaseUrl ?? null,
          paymentLink: route.gateway.tonpaysPaymentLink ?? DEFAULT_TONPAYS_PAYMENT_LINK,
          gateway: route.gateway,
          paymentId,
          reference,
          now,
          idempotencyKey: intent.idempotencyKey,
          requestHash,
        });
      },
    );
  }

  /**
   * An external gateway's INQUIRY said this payment was approved: confirm it, through the
   * one settlement path, if — and only if — it is still eligible (WP11A §5.5).
   *
   * Called by the gateway lane as `SYSTEM_JOB`, after the provider's answer is on record.
   * The whole decision is taken under the payment's row lock:
   *
   * - a payment already CONFIRMED is `ALREADY_CONFIRMED`, and nothing happens again —
   *   a webhook, a reconciliation pass and a second replica all converge here;
   * - a payment that is not a PENDING `GATEWAY` payment, or whose own deadline has
   *   passed (`now >= expires_at`, the sweep's own comparison, whether or not the sweep
   *   has run), is `NOT_ELIGIBLE` and NOTHING moves — the late completion the brief
   *   forbids settling;
   * - an order payment whose order is no longer `AWAITING_PAYMENT` is `NOT_ELIGIBLE`
   *   too, rather than the throw `confirmAndSettle` would give it: money that arrived for
   *   an order already paid or closed is an operator's anomaly, never a second settlement.
   *
   * Otherwise the order is settled (`confirmAndSettle`) or the wallet credited with its
   * gift (`confirmAndCredit`), with evidence `GATEWAY_INQUIRY` and no administrator. The
   * amount is the payment's own frozen snapshot; nothing the provider said about amounts
   * reaches this method, which is the owner's amount rule by construction.
   *
   * An undeliverable order is refunded to the wallet in the same transaction —
   * `onIneligible` is `REFUND` for any evidence but a wallet debit, because this money
   * has already moved. That is the existing one credit path, not a provider refund.
   */
  async confirmGatewayPayment(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      readonly evidenceNote: string | null;
      /**
       * The provider's reference for the money (CentralPay's `referenceId`), which the lane
       * bound to this attempt before calling: re-checked here, under the payment's lock.
       */
      readonly providerReference?: string | null;
    },
  ): Promise<GatewayConfirmation> {
    const paymentId = this.paymentId(id);
    const denial = { action: GATEWAY_CONFIRM_ACTION, entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx): Promise<GatewayConfirmation> => {
        await this.assertScopeActive(scope, tx);
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        /*
         * FIX10 BUG-2 (audit minor): the clock is read AFTER the lock is held. Read before,
         * an approval that waited on the lock across the deadline was judged at a moment
         * before it — the deadline and the state must be judged together, at the lock.
         */
        const now = this.deps.clock.now();
        if (payment === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }
        if (payment.method !== 'GATEWAY') {
          return { outcome: 'NOT_ELIGIBLE', reason: 'NOT_A_GATEWAY_PAYMENT', payment };
        }
        if (payment.state === 'CONFIRMED') return { outcome: 'ALREADY_CONFIRMED', payment };
        if (payment.state !== 'PENDING') {
          return { outcome: 'NOT_ELIGIBLE', reason: 'PAYMENT_NOT_PENDING', payment };
        }
        /*
         * R5A item 4: a payment already credited to the wallet as a late approval is never
         * settled into its order or top-up as well, whatever its deadline now says (a PENDING
         * payment credited past its deadline, a review deadline that moved).
         */
        if (
          (await this.deps.wallet.findByReference(scope, lateCreditReference(payment.id), tx)) !==
          null
        ) {
          return { outcome: 'NOT_ELIGIBLE', reason: 'LATE_CREDIT_ALREADY_APPLIED', payment };
        }
        /*
         * The attempt's own deadline, hard, with no grace (brief §3) — its EFFECTIVE one
         * (§9.6.3 d): the provider review deadline once a provider acknowledged the
         * receipt under this same lock, `expires_at` otherwise. Read from the row held FOR
         * UPDATE, so the deadline and the state are judged together whatever the caller
         * believed. A null is treated as past, never as "none". An approval at or after it
         * is DEADLINE_PASSED, which the lane records as LATE_COMPLETION.
         */
        const deadline = gatewaySettlementDeadline(payment);
        if (deadline === null || now.getTime() >= deadline.getTime()) {
          return { outcome: 'NOT_ELIGIBLE', reason: 'DEADLINE_PASSED', payment };
        }
        /*
         * CentralPay (`docs/centralpay-gateway-audit.md` §5.4): an approval that names the
         * provider's reference settles only if that reference is bound to THIS attempt — read
         * under the payment's lock. The charge id is write-once and unique per tenant and
         * provider, so a reference can pay one attempt and never two.
         */
        const reference = input.providerReference ?? null;
        if (
          reference !== null ||
          (payment.gatewayProvider !== null && requiresProviderReference(payment.gatewayProvider))
        ) {
          const bound = await this.deps.gatewayInvoices.findByPayment(scope, paymentId, tx);
          if (reference === null || bound === null || bound.providerChargeId !== reference) {
            return { outcome: 'NOT_ELIGIBLE', reason: 'PROVIDER_REFERENCE_MISMATCH', payment };
          }
        }
        /*
         * The evidence is what APPROVED it, by the route's own descriptor (Codex review of
         * #85): an inquiry route was asked server to server; a recorded-payment route (Stars)
         * was told, on the bot's authenticated webhook, and asked nothing. The payment's
         * route is its frozen snapshot, so this cannot drift from how it was offered.
         */
        const approval =
          payment.gatewayProvider === null
            ? 'INQUIRY'
            : PAYMENT_GATEWAY_DESCRIPTORS[payment.gatewayProvider].approval;
        /*
         * R12 F1 item 6: a recorded charge (Stars) settles only while it is still recorded as
         * paid, read under this lock — the lock `StarsPaymentService.recordRefundedPayment`
         * marks a refunded charge under. A charge Telegram refunded before it settled is never
         * settled; the lane records it as a late completion and the refund's alert is open.
         */
        if (payment.gatewayProvider === 'TETRAPAY') {
          const invoice = await this.deps.gatewayInvoices.findByPayment(scope, paymentId, tx);
          if (
            invoice?.providerPaid !== true ||
            invoice.provider !== 'TETRAPAY' ||
            this.tetraPayCreditAmount(payment, invoice) === null
          ) {
            return { outcome: 'NOT_ELIGIBLE', reason: 'PROVIDER_REFERENCE_MISMATCH', payment };
          }
        }
        if (approval === 'RECORDED_PAYMENT') {
          const recorded = await this.deps.gatewayInvoices.findByPayment(scope, paymentId, tx);
          if (recorded === null || recorded.providerPaid !== true) {
            return { outcome: 'NOT_ELIGIBLE', reason: 'PROVIDER_PAYMENT_REFUNDED', payment };
          }
        }
        const confirmation = {
          evidenceKind:
            approval === 'RECORDED_PAYMENT'
              ? ('GATEWAY_CALLBACK' as const)
              : ('GATEWAY_INQUIRY' as const),
          evidenceNote: input.evidenceNote,
          confirmedByAdminId: null,
          confirmedAt: now,
        };
        if (payment.orderId === null) {
          const credited = await this.confirmAndCredit(
            scope,
            actor,
            tx,
            payment,
            confirmation,
            now,
            GATEWAY_CONFIRM_ACTION,
          );
          return { outcome: 'SETTLED', payment: credited };
        }
        const order = await this.deps.orders.findById(scope, payment.orderId, tx);
        if (
          order === null ||
          order.customerId !== payment.customerId ||
          order.state !== 'AWAITING_PAYMENT'
        ) {
          return { outcome: 'NOT_ELIGIBLE', reason: 'ORDER_NOT_AWAITING_PAYMENT', payment };
        }
        const settled = await this.confirmAndSettle(
          scope,
          actor,
          tx,
          payment,
          order,
          confirmation,
          now,
          GATEWAY_CONFIRM_ACTION,
        );
        return {
          outcome: 'SETTLED',
          payment: settled.payment,
          orderPurpose: order.purpose,
          ...(settled.closedSiblings === undefined || settled.closedSiblings.length === 0
            ? {}
            : { closedSiblings: settled.closedSiblings }),
        };
      },
    );
  }

  /**
   * R5A item 4 — a gateway's LATE approval, credited to the customer's WALLET.
   *
   * The caller is the gateway lane, after the provider's own inquiry answered `completed`
   * AND `paid === true` for this attempt's identity and `confirmGatewayPayment` answered
   * `NOT_ELIGIBLE` (the deadline passed, or the payment was already EXPIRED / UNKNOWN). A
   * webhook never gets here: it only brings that inquiry forward. Everything below is decided
   * again under the payment's lock, whatever the caller believed:
   *
   * - an entry already under `<paymentId>:late-credit` means the credit was done: `CREDITED`,
   *   `credited: false`, and nothing is written twice — however many webhooks, inquiries,
   *   polling passes or replicas arrive, and whatever the setting says by now;
   * - for a LATE approval, the route must name a late-credit setting in its descriptor, and the
   *   setting must be ON (read in this transaction): OFF is today's behaviour exactly, a late
   *   completion. Money RETURNED for an attempt that can no longer pay its order (R12 F1: the
   *   payment was CANCELLED, or it is PENDING inside its deadline and its order was paid
   *   another way) is credited whatever the switch says — nothing else would ever give it back
   *   — on a recorded-payment route (Stars) as on an inquiry route (NEXA v096, OQ-V095-P4-02);
   * - the invoice's RECORDED answer must still be an approval by the route's own evidence
   *   table (the same one an operator's reconciliation needs), and the request amount the
   *   provider echoed must equal the amount Nexa sent. A mismatch credits nothing;
   * - the payment must be `EXPIRED`, `UNKNOWN`, `PENDING` past its effective deadline (a late
   *   approval), or `CANCELLED` / `PENDING` with its order no longer awaiting payment (money
   *   returned); `CONFIRMED` and `FAILED` are never credited (`lateCreditStateDecision`);
   * - and the amount is the payment's OWN frozen amount, in the currency this installation
   *   still sells in.
   *
   * It writes ONE `GATEWAY_LATE_CREDIT` entry, in the payment's currency, naming the payment
   * and never the order; `WalletEntryRecorded` and `PaymentLateCredited` in the outbox; an
   * audit row; the customer's `GATEWAY_LATE_PAYMENT_CREDITED` notice; and the invoice's
   * `LATE_CREDITED` outcome — all in this transaction. The payment row is not touched, the
   * order is not reopened, no service is built, and no top-up gift is earned (a late credit is
   * the principal only). The customer's wallet row is locked after the payment's.
   */
  async creditLateGatewayApproval(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      /**
       * The request amount the provider's inquiry echoed, or null when it named none.
       * Metadata, compared and never credited.
       */
      readonly providerRequestAmount: bigint | null;
      readonly evidenceNote: string | null;
      /**
       * NEXA-OWNER-BATCH-1 PR-5: an OPERATOR's «به کیف پول» (or the wallet fallback of their
       * «تحویل سرویس») on a late completion. It is charged `payments.reconcile` instead of the
       * lane's permission, and it credits under a `REVIEW` policy too — the operator is the
       * decision `REVIEW` waits for. Absent: the lane, behind the route's policy.
       */
      readonly operatorDecision?: boolean;
      /** Set when a delivery was asked for and this credit is its fallback (logged with it). */
      readonly fallbackReason?: LateDeliveryFallbackReason;
      /** The operator's idempotency key, remembered in the crediting transaction. */
      readonly remember?: { readonly idempotencyKey: string; readonly requestHash: string };
    },
  ): Promise<LateGatewayCredit> {
    const paymentId = this.paymentId(id);
    const denial = {
      action: GATEWAY_LATE_CREDIT_ACTION,
      entityType: 'Payment',
      entityId: paymentId,
    };
    const permission =
      input.operatorDecision === true ? PAYMENT_RECONCILE_PERMISSION : PAYMENT_PLACE_PERMISSION;
    await this.authorize(scope, actor, permission, denial);

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      permission,
      denial,
      async (tx): Promise<LateGatewayCredit> => {
        await this.assertScopeActive(scope, tx);
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        // After the lock, like `confirmGatewayPayment`: the deadline and the state are judged together.
        const now = this.deps.clock.now();
        if (payment === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }
        const verdict = await this.lateApprovalVerdict(scope, payment, input, now, tx);
        if (verdict.kind === 'NOT_ELIGIBLE') {
          return { outcome: 'NOT_ELIGIBLE', reason: verdict.reason, payment };
        }
        if (verdict.kind === 'EXISTING') {
          // Done already. Make sure the record says so, and write nothing else.
          await this.deps.gatewayInvoices.markLateCredited(scope, payment.id, now, tx);
          return {
            outcome: 'CREDITED',
            payment,
            entryId: verdict.entry.id,
            amount: verdict.entry.amount,
            credited: false,
          };
        }
        const { entry, inserted } = await this.writeLateCredit(
          scope,
          actor,
          payment,
          verdict,
          now,
          tx,
          {
            evidenceNote: input.evidenceNote,
            notify: true,
            disposition: input.fallbackReason === undefined ? 'WALLET' : 'DELIVERY_FALLBACK',
            ...(input.fallbackReason === undefined ? {} : { fallbackReason: input.fallbackReason }),
            decidedBy: input.operatorDecision === true ? 'OPERATOR' : 'POLICY',
          },
        );
        if (input.remember !== undefined) {
          await rememberOnce(
            this.deps.idempotency,
            scope,
            OPERATOR_NAMESPACE,
            input.remember.idempotencyKey,
            input.remember.requestHash,
            { paymentId: payment.id },
            tx,
          );
        }
        return {
          outcome: 'CREDITED',
          payment,
          entryId: entry.id,
          amount: entry.amount,
          credited: inserted,
        };
      },
    );
  }

  /**
   * Whether a LATE approval may be credited — every rule `creditLateGatewayApproval` states,
   * decided on the payment row the caller holds FOR UPDATE. Shared by the credit and by the
   * delivery (NEXA-OWNER-BATCH-1 PR-5), so both judge one approval by one table.
   *
   * `EXISTING`: the payment's late credit is already in the ledger (`<paymentId>:late-credit`):
   * whatever happened to it — a credit, or a delivery that the credit paid for — it happened
   * once and nothing is owed. `OK`: credit it, on `basis`, against `invoice`.
   */
  private async lateApprovalVerdict(
    scope: TenantContext,
    payment: PaymentRecord,
    input: {
      readonly providerRequestAmount: bigint | null;
      readonly operatorDecision?: boolean;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<
    | { readonly kind: 'EXISTING'; readonly entry: { readonly id: string; readonly amount: Money } }
    | { readonly kind: 'NOT_ELIGIBLE'; readonly reason: LateCreditRefusal }
    | {
        readonly kind: 'OK';
        readonly basis: LateCreditBasis;
        readonly invoice: GatewayInvoiceRecord;
        readonly provider: PaymentGatewayProvider;
      }
  > {
    if (payment.method !== 'GATEWAY' || payment.gatewayProvider === null) {
      return { kind: 'NOT_ELIGIBLE', reason: 'NOT_A_GATEWAY_PAYMENT' };
    }
    const existing = await this.deps.wallet.findByReference(
      scope,
      lateCreditReference(payment.id),
      tx,
    );
    if (existing !== null) return { kind: 'EXISTING', entry: existing };
    /*
     * R12 F1: whether the ORDER can still take this money, asked only of a PENDING payment
     * inside its deadline — the one case where the answer decides. Read under the payment's
     * lock, after it; an order leaves `AWAITING_PAYMENT` one way only, so an order read as
     * paid (or closed) here cannot be awaiting payment again by the time this commits.
     */
    const deadline = gatewaySettlementDeadline(payment);
    let orderAwaitingPayment: boolean | null = null;
    if (
      payment.state === 'PENDING' &&
      payment.orderId !== null &&
      deadline !== null &&
      now.getTime() < deadline.getTime()
    ) {
      const order = await this.deps.orders.findById(scope, payment.orderId, tx);
      orderAwaitingPayment =
        order !== null &&
        order.customerId === payment.customerId &&
        order.state === 'AWAITING_PAYMENT';
    }
    const state = lateCreditStateDecision({
      state: payment.state,
      deadline,
      now,
      orderAwaitingPayment,
    });
    if (!state.creditable) return { kind: 'NOT_ELIGIBLE', reason: state.reason };
    /*
     * Only a LATE approval waits for the route's policy (R5A item 4; NEXA-OWNER-BATCH-1 PR-5:
     * `WALLET` and `DELIVER` credit, `REVIEW` waits for an operator — whose own decision is
     * what `operatorDecision` carries). Money RETURNED for an attempt that can no longer pay its
     * order (R12 F1: a cancelled attempt, an order paid another way) is credited whatever the
     * policy says and on every inquiry route — off, nothing would ever give it back.
     *
     * NEXA v095 PR-4 G: a RECORDED-payment route (Stars) credits a LATE charge always (the
     * owner's decision; `recordedChargeApproves`). NEXA v096 (owner, closes OQ-V095-P4-02):
     * a recorded charge for an attempt that can no longer pay its order (a CANCELLED
     * attempt, an order another payment settled) is RETURNED here too, like every route's.
     */
    const recorded =
      PAYMENT_GATEWAY_DESCRIPTORS[payment.gatewayProvider].approval === 'RECORDED_PAYMENT';
    if (state.basis === 'LATE_APPROVAL' && !recorded) {
      const policy = await resolveLatePaymentPolicy(
        this.deps.settings,
        scope,
        payment.gatewayProvider,
        tx,
      );
      if (policy === null) return { kind: 'NOT_ELIGIBLE', reason: 'ROUTE_HAS_NO_LATE_CREDIT' };
      if (policy === 'REVIEW' && input.operatorDecision !== true) {
        return { kind: 'NOT_ELIGIBLE', reason: 'SETTING_OFF' };
      }
    }
    /*
     * The re-verify rule, held here as well as in the lane: the invoice's recorded inquiry
     * must be an approval by the route's own table (`completed` AND `paid === true`), and
     * the provider's echoed request amount must be the amount Nexa sent.
     */
    const invoice = await this.deps.gatewayInvoices.findByPayment(scope, payment.id, tx);
    if (
      invoice === null ||
      invoice.providerPaid !== true ||
      (recorded
        ? // G: the recorded charge is the approval (and a reported refund cleared it).
          !recordedChargeApproves(invoice)
        : !reconciliationEvidenceAllows(payment.gatewayProvider, 'CONFIRMED', {
            status: invoice.providerStatus,
            paid: invoice.providerPaid,
          }))
    ) {
      return { kind: 'NOT_ELIGIBLE', reason: 'APPROVAL_NOT_VERIFIED' };
    }
    // A reference-bound route (CentralPay) credits only with its reference bound, as it settles.
    if (requiresProviderReference(invoice.provider) && invoice.providerChargeId === null) {
      return { kind: 'NOT_ELIGIBLE', reason: 'APPROVAL_NOT_VERIFIED' };
    }
    if (
      !lateCreditAmountMatches({
        /*
         * An operator's decision carries no inquiry of its own: the echo the provider's last
         * recorded inquiry gave is compared instead, so a mismatch the lane refused stays refused.
         */
        providerRequestAmount:
          input.providerRequestAmount ??
          (input.operatorDecision === true ? invoice.requestAmount : null),
        sentAmount: invoice.sentAmount,
      })
    ) {
      return { kind: 'NOT_ELIGIBLE', reason: 'AMOUNT_MISMATCH' };
    }
    if (this.tetraPayCreditAmount(payment, invoice) === null) {
      return { kind: 'NOT_ELIGIBLE', reason: 'AMOUNT_MISMATCH' };
    }
    if (payment.amount.currency !== (await this.sellingCurrency(scope, tx))) {
      return { kind: 'NOT_ELIGIBLE', reason: 'CURRENCY_UNSUPPORTED' };
    }
    return { kind: 'OK', basis: state.basis, invoice, provider: payment.gatewayProvider };
  }

  /**
   * The ONE late-credit write: one `GATEWAY_LATE_CREDIT` entry under `<paymentId>:late-credit`
   * (the partial unique index `wallet_entries_gateway_late_credit_payment_key` allows one per
   * payment), the invoice's `LATE_CREDITED` outcome, and — for the entry this call inserted —
   * the two outbox events, the audit row and, unless a delivery will tell the customer by its
   * service instead, the customer's `GATEWAY_LATE_PAYMENT_CREDITED` notice. All in `tx`.
   */
  private tetraPayCreditAmount(
    payment: PaymentRecord,
    invoice: GatewayInvoiceRecord | null,
  ): Money | null {
    if (payment.gatewayProvider !== 'TETRAPAY') return payment.amount;
    if (invoice?.tetraPayEnvironment === 'SANDBOX') return null;
    if (invoice?.tetraPay?.partial !== true) return payment.amount;
    if (payment.orderId !== null || !invoice.providerPaid) return null;
    return tetraPayPartialWalletCredit(
      invoice.tetraPay,
      payment.amount,
      payment.customerFee?.basisPoints ?? 0,
    );
  }

  private async writeLateCredit(
    scope: TenantContext,
    actor: ActorContext,
    payment: PaymentRecord,
    verdict: {
      readonly basis: LateCreditBasis;
      readonly invoice: GatewayInvoiceRecord;
      readonly provider: PaymentGatewayProvider;
    },
    now: Date,
    tx: TransactionScope,
    options: {
      readonly evidenceNote: string | null;
      readonly notify: boolean;
      readonly disposition: 'WALLET' | 'DELIVERED' | 'DELIVERY_FALLBACK';
      readonly deliveredOrderId?: OrderId;
      readonly fallbackReason?: LateDeliveryFallbackReason;
      readonly decidedBy: 'POLICY' | 'OPERATOR';
    },
  ): Promise<{ readonly entry: WalletEntryRecord; readonly inserted: boolean }> {
    const creditAmount = this.tetraPayCreditAmount(payment, verdict.invoice);
    if (creditAmount === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
        'TetraPay partial payment requires reconciliation.',
      );
    }
    const reference = lateCreditReference(payment.id);
    if (!(await this.deps.wallet.lockCustomer(scope, payment.customerId, tx))) {
      throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
    }
    const before = await this.deps.wallet.balanceOf(
      scope,
      payment.customerId,
      payment.amount.currency,
      tx,
    );
    const { entry, inserted } = await this.deps.wallet.append(
      scope,
      {
        id: this.deps.ids.uuid(),
        customerId: payment.customerId,
        direction: 'CREDIT',
        reason: 'GATEWAY_LATE_CREDIT',
        amount: creditAmount,
        reference,
        // The wallet, never the order: the order is not reopened. A delivery pays from here.
        orderId: null,
        paymentId: payment.id,
        note: null,
        now,
      },
      tx,
    );
    // Written (or found) in this transaction either way; a replay changes nothing else.
    await this.deps.gatewayInvoices.markLateCredited(scope, payment.id, now, tx);
    if (!inserted) return { entry, inserted };
    // The plain WALLET path keeps its event exactly as before: no new field on it.
    const disposition =
      options.disposition === 'WALLET' && options.decidedBy === 'POLICY'
        ? {}
        : {
            disposition: options.disposition,
            decidedBy: options.decidedBy,
            ...(options.deliveredOrderId === undefined
              ? {}
              : { deliveredOrderId: options.deliveredOrderId }),
            ...(options.fallbackReason === undefined
              ? {}
              : { fallbackReason: options.fallbackReason }),
          };
    await this.deps.outbox.write(tx, actor, {
      eventType: 'WalletEntryRecorded',
      aggregateType: 'Wallet',
      aggregateId: entry.customerId,
      payload: {
        customerId: entry.customerId,
        entryId: entry.id,
        direction: entry.direction,
        reason: entry.reason,
        amountMinor: entry.amount.amountMinor.toString(),
        currency: entry.amount.currency,
      },
    });
    await this.deps.outbox.write(tx, actor, {
      eventType: 'PaymentLateCredited',
      aggregateType: 'Payment',
      aggregateId: payment.id,
      payload: {
        customerId: payment.customerId,
        orderId: payment.orderId,
        provider: verdict.provider,
        entryId: entry.id,
        amountMinor: entry.amount.amountMinor.toString(),
        currency: entry.amount.currency,
        basis: verdict.basis,
        ...disposition,
      },
    });
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: GATEWAY_LATE_CREDIT_ACTION,
        entityType: 'Payment',
        entityId: payment.id,
        before: { state: payment.state },
        after: {
          state: payment.state,
          gatewayProvider: verdict.provider,
          orderId: payment.orderId,
          walletEntryId: entry.id,
          amountMinor: entry.amount.amountMinor.toString(),
          currency: entry.amount.currency,
          balanceBeforeMinor: before.amountMinor.toString(),
          providerStatus: verdict.invoice.providerStatus,
          evidenceNote: options.evidenceNote,
          // R12 F1: a late approval (behind the policy), or money returned for an attempt
          // that could no longer pay its order (whatever the policy says).
          basis: verdict.basis,
          credited: true,
          ...disposition,
        },
        result: 'SUCCESS',
      },
      tx,
    );
    /*
     * Told in THIS transaction, like every credit: once, by
     * `customer_notifications_subject_key` on (tenant, kind, payment). The answer is not
     * checked — a customer with no durable bot link has nobody to tell, and a messaging
     * concern may not veto a credit. A delivery says nothing here: the customer's message is
     * the service the provisioner delivers, and "your money is in the wallet" would be false
     * a moment later.
     */
    if (options.notify) {
      await this.deps.notifier.notify(
        scope,
        payment.customerId,
        'GATEWAY_LATE_PAYMENT_CREDITED',
        payment.id,
        now,
        tx,
      );
    }
    return { entry, inserted };
  }

  /**
   * NEXA-OWNER-BATCH-1 PR-5 — a LATE approval delivered as the order's service (`DELIVER`),
   * by the route's policy (the lane) or by an operator's «تحویل سرویس» on the late-completion
   * queue (`operator`, under `payments.reconcile`).
   *
   * ## How, and why this way
   *
   * The money travels the two paths that already exist, in ONE transaction: the late credit
   * (`writeLateCredit`, the same single `<paymentId>:late-credit` entry the WALLET path writes)
   * and the customer's own wallet purchase (`settleFromWallet`: the `PURCHASE` debit of the
   * order's FROZEN total, the `WALLET_DEBIT` confirmation, `SETTLE`, the panel's capacity
   * under its lock, `planForSettledOrder` and the provisioner). Nothing is re-priced and no
   * settlement logic is copied. Either everything commits, or nothing does.
   *
   * The order paid is the ORIGINAL one while it still awaits payment. When it has EXPIRED
   * (the usual case: the order ends with its last attempt), a FULFILMENT ORDER tied to this
   * payment is created in the same transaction — the original's frozen line and totals, an id
   * derived from the payment (`lateDeliveryOrderId`) — and paid instead. Chosen over a
   * late-payment transition because the schema freezes an EXPIRED payment and a terminal
   * order (`nexa_payments_confirmation_guard`, 0052; the order machine has no edge out of
   * EXPIRED): a transition would have to reopen both, against triggers that exist for the
   * rollback case; a new order reopens nothing.
   *
   * ## When it falls back to the wallet
   *
   * The product is not sellable, the payment does not cover the order's total, the customer
   * is blocked, the panel has no room (the wallet purchase's own `prepareFulfilment` refuses),
   * the order was cancelled or paid another way, it is not a new-service order, the payment
   * is UNKNOWN, or the wallet purchase refuses for a reason of its own: the transaction rolls
   * back — no credit, no order, no debit — and the WALLET path runs on its own
   * (`creditLateGatewayApproval`, with the reason), so the customer is told the credit and
   * the operations group is told why.
   *
   * ## Exactly once
   *
   * Under the payment's row lock, the late credit entry is the one settlement a payment can
   * have, by the ledger's unique reference: a delivery writes it with the purchase, a credit
   * writes it alone, and whichever commits second finds it (`EXISTING`) and moves nothing.
   * A double callback, a callback racing an operator, and two operators all serialise on that
   * lock. The purchase's own references derive from `late-deliver:<paymentId>`, so even a
   * replay of the purchase lands on the rows already written.
   */
  async deliverLateGatewayApproval(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      readonly providerRequestAmount: bigint | null;
      readonly evidenceNote: string | null;
      /** The operator's command; absent for the lane (the route's DELIVER policy). */
      readonly operator?: { readonly idempotencyKey: string; readonly requestHash: string };
    },
  ): Promise<LateGatewayDelivery> {
    const paymentId = this.paymentId(id);
    const operator = input.operator !== undefined;
    const permission = operator ? PAYMENT_RECONCILE_PERMISSION : PAYMENT_PLACE_PERMISSION;
    const denial = { action: LATE_DELIVERY_ACTION, entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, permission, denial);

    let fallback: LateDeliveryFallbackReason | null = null;
    for (let attempt = 0; attempt < 2 && fallback === null; attempt += 1) {
      // Advisory: which order to pay. Decided again under the payment's lock.
      const advisory = await this.deps.repository.findById(scope, paymentId);
      if (advisory === null) {
        throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
      }
      if (advisory.orderId === null) {
        // A top-up: the wallet IS what it bought. The WALLET path, with no fallback to report.
        return this.lateCreditAsDelivery(scope, actor, paymentId, input, null);
      }
      const original = await this.deps.orders.findById(scope, advisory.orderId);
      const target = lateDeliveryTarget(advisory.id, original);
      if (target === null) {
        fallback = 'ORDER_CLOSED';
        break;
      }
      /* Set by the preamble: a purchase that never ran it was a REPLAY of an earlier delivery. */
      let ran = false;
      /* The late credit, written by the purchase after its customer lock (`afterCustomerLock`). */
      let credit: ((tx: TransactionScope) => Promise<void>) | null = null;
      try {
        const settled = await this.settleFromWallet(
          scope,
          actor,
          advisory.customerId,
          { orderId: target.orderId, idempotencyKey: lateDeliveryKey(advisory.id) },
          {
            permission,
            namespace: operator ? OPERATOR_NAMESPACE : 'SCHEDULER',
            beforeSettlement: async (tx) => {
              ran = true;
              credit = await this.lateDeliveryPreamble(scope, actor, paymentId, target, input, tx);
            },
            afterCustomerLock: async (tx) => {
              /* Unreachable without the preamble: the purchase calls both or neither. */
              if (credit === null) throw new Error('late delivery: no credit to write');
              await credit(tx);
            },
            ...(input.operator === undefined
              ? {}
              : {
                  inTransaction: async (tx: TransactionScope) => {
                    const remembered = input.operator;
                    if (remembered === undefined) return;
                    await rememberOnce(
                      this.deps.idempotency,
                      scope,
                      OPERATOR_NAMESPACE,
                      remembered.idempotencyKey,
                      remembered.requestHash,
                      { paymentId },
                      tx,
                    );
                  },
                }),
          },
        );
        // A replay moved nothing: the delivery it repeats happened once, before.
        if (!ran) return { outcome: 'ALREADY_SETTLED', paymentId };
        return { outcome: 'DELIVERED', paymentId, orderId: settled.order.id };
      } catch (error: unknown) {
        if (error instanceof LateDeliveryStop) {
          if (error.stop.kind === 'RETRY') continue;
          if (error.stop.kind === 'CREDIT') {
            return this.lateCreditAsDelivery(scope, actor, paymentId, input, null);
          }
          if (error.stop.kind === 'FALLBACK') {
            fallback = error.stop.reason;
            break;
          }
          return error.stop.kind === 'EXISTING'
            ? { outcome: 'ALREADY_SETTLED', paymentId }
            : error.stop.kind === 'DEFER'
              ? { outcome: 'DEFERRED', paymentId }
              : { outcome: 'NOT_ELIGIBLE', paymentId, reason: error.stop.reason };
        }
        const mapped = lateDeliveryFallbackOf(error);
        if (mapped === null) throw error;
        fallback = mapped;
      }
    }
    // Two advisory reads disagreed with the lock: the order is moving; the wallet is safe.
    return this.lateCreditAsDelivery(
      scope,
      actor,
      paymentId,
      input,
      fallback ?? 'PURCHASE_REFUSED',
    );
  }

  /**
   * NEXA-OWNER-BATCH-1 PR-5 — an operator's decision on a LATE completion, from the Web Admin
   * (the ops-group message's two buttons open it there): «تحویل سرویس» (`DELIVER`, the same
   * delivery, checks and wallet fallback as the route's DELIVER policy) or «به کیف پول»
   * (`WALLET`, the credit). Both under `payments.reconcile`, both on the provider's RECORDED
   * approval only, and both at most once per payment: the payment-level guard (one late credit
   * per payment, under its lock) decides between two operators, an operator and a callback,
   * and a double click; the idempotency key only makes a retried request answer the same.
   *
   * An UNKNOWN payment has its own operator exit (reconciliation) and is refused here.
   */
  async decideLateCompletion(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: { readonly choice: 'DELIVER' | 'WALLET'; readonly idempotencyKey: string },
  ): Promise<LateGatewayDelivery> {
    const paymentId = this.paymentId(id);
    const denial = { action: LATE_DECISION_ACTION, entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_RECONCILE_PERMISSION, denial);
    const requestHash = hashRequest({ paymentId, decision: `LATE_${input.choice}` });
    const replayed = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      OPERATOR_NAMESPACE,
      input.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) return { outcome: 'ALREADY_SETTLED', paymentId, replayed: true };
    const payment = await this.deps.repository.findById(scope, paymentId);
    if (payment === null || payment.method !== 'GATEWAY') {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }
    if (payment.state === 'UNKNOWN') {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
        'A payment whose outcome is unknown is resolved by reconciliation.',
        { reason: 'RECONCILE_INSTEAD' },
      );
    }
    const operator = { idempotencyKey: input.idempotencyKey, requestHash };
    const evidenceNote = `operator:late_${input.choice.toLowerCase()}`;
    const answer =
      input.choice === 'DELIVER'
        ? await this.deliverLateGatewayApproval(scope, actor, paymentId, {
            providerRequestAmount: null,
            evidenceNote,
            operator,
          })
        : await this.lateCreditAsDelivery(
            scope,
            actor,
            paymentId,
            { providerRequestAmount: null, evidenceNote, operator },
            null,
          );
    switch (answer.outcome) {
      case 'DELIVERED':
      case 'CREDITED':
        return answer;
      case 'ALREADY_SETTLED':
        /*
         * Two copies of one request both missed the key above; the one that waited for the
         * payment's lock finds the other's settlement. It is this command's own result, so it is
         * replayed. Anybody else's decision, under another key, is still a conflict.
         */
        if (
          (await this.deps.idempotency.find<{ paymentId: string }>(
            scope,
            OPERATOR_NAMESPACE,
            input.idempotencyKey,
            requestHash,
          )) !== null
        ) {
          return { outcome: 'ALREADY_SETTLED', paymentId, replayed: true };
        }
        throw errors.conflict(
          COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
          'This late payment was already delivered or credited.',
          { reason: 'LATE_PAYMENT_ALREADY_SETTLED' },
        );
      case 'DEFERRED':
        throw errors.conflict(
          COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
          'This payment is still closing; try again in a minute.',
          { reason: 'LATE_PAYMENT_STILL_CLOSING' },
        );
      case 'NOT_ELIGIBLE':
        throw errors.conflict(
          COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
          'The gateway’s recorded answer does not support that decision.',
          { reason: answer.reason },
        );
    }
  }

  /** The WALLET path a delivery falls back to (or a top-up's), answered as a delivery. */
  private async lateCreditAsDelivery(
    scope: TenantContext,
    actor: ActorContext,
    paymentId: PaymentId,
    input: {
      readonly providerRequestAmount: bigint | null;
      readonly evidenceNote: string | null;
      readonly operator?: { readonly idempotencyKey: string; readonly requestHash: string };
    },
    fallback: LateDeliveryFallbackReason | null,
  ): Promise<LateGatewayDelivery> {
    const credit = await this.creditLateGatewayApproval(scope, actor, paymentId, {
      providerRequestAmount: input.providerRequestAmount,
      evidenceNote: input.evidenceNote,
      ...(input.operator === undefined
        ? {}
        : {
            operatorDecision: true,
            remember: {
              idempotencyKey: input.operator.idempotencyKey,
              requestHash: input.operator.requestHash,
            },
          }),
      ...(fallback === null ? {} : { fallbackReason: fallback }),
    });
    if (credit.outcome === 'NOT_ELIGIBLE') {
      return { outcome: 'NOT_ELIGIBLE', paymentId, reason: credit.reason };
    }
    if (!credit.credited) return { outcome: 'ALREADY_SETTLED', paymentId };
    return { outcome: 'CREDITED', paymentId, fallbackReason: fallback, credit };
  }

  /**
   * The delivery's first step INSIDE the purchase's transaction, before any other lock: the
   * payment's row lock, the approval judged exactly as the credit judges it, the four
   * conditions, the late credit (silent: the service is the customer's message), and — when
   * the original order expired — the fulfilment order. A stop throws `LateDeliveryStop`,
   * which rolls the whole transaction back.
   */
  private async lateDeliveryPreamble(
    scope: TenantContext,
    actor: ActorContext,
    paymentId: PaymentId,
    target: LateDeliveryTarget,
    input: {
      readonly providerRequestAmount: bigint | null;
      readonly evidenceNote: string | null;
      readonly operator?: { readonly idempotencyKey: string };
    },
    tx: TransactionScope,
  ): Promise<(tx: TransactionScope) => Promise<void>> {
    const operator = input.operator !== undefined;
    const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
    const now = this.deps.clock.now();
    if (payment === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }
    const verdict = await this.lateApprovalVerdict(
      scope,
      payment,
      { providerRequestAmount: input.providerRequestAmount, operatorDecision: operator },
      now,
      tx,
    );
    if (verdict.kind === 'EXISTING') throw new LateDeliveryStop({ kind: 'EXISTING' });
    if (verdict.kind === 'NOT_ELIGIBLE') {
      throw new LateDeliveryStop({ kind: 'NOT_ELIGIBLE', reason: verdict.reason });
    }
    // The lane delivers only under the route's DELIVER policy, read here under the lock.
    if (!operator && verdict.basis === 'LATE_APPROVAL') {
      const policy = await resolveLatePaymentPolicy(
        this.deps.settings,
        scope,
        verdict.provider,
        tx,
      );
      // Changed since the lane read it: the credit decides under its own lock (WALLET credits,
      // REVIEW leaves it to an operator).
      if (policy !== 'DELIVER') throw new LateDeliveryStop({ kind: 'CREDIT' });
    }
    const order =
      payment.orderId === null ? null : await this.deps.orders.findById(scope, payment.orderId, tx);
    const decision = lateDeliveryDecision({ payment, basis: verdict.basis, order, target, now });
    if (decision !== null) throw new LateDeliveryStop(decision);
    /* `lateDeliveryDecision` returned null only for an order it read; restated for the type. */
    if (order === null) throw new LateDeliveryStop({ kind: 'FALLBACK', reason: 'ORDER_CLOSED' });
    const customer = await this.deps.customers.findById(scope, payment.customerId, tx);
    if (customer === null || customer.status === 'BLOCKED') {
      throw new LateDeliveryStop({ kind: 'FALLBACK', reason: 'CUSTOMER_BLOCKED' });
    }
    const sellable =
      this.deps.lateDeliveryCatalog === undefined
        ? false
        : await this.deps.lateDeliveryCatalog.sellable(scope, order, tx);
    if (!sellable) throw new LateDeliveryStop({ kind: 'FALLBACK', reason: 'PRODUCT_NOT_SELLABLE' });

    /*
     * The late credit is NOT written here (Codex P2 on #423). Writing it locks the customer's
     * row, and the purchase has yet to withdraw the original order's unclaimed transfers —
     * whose rows `signalTransferSent` locks BEFORE the customer. The purchase calls this back
     * after its own customer lock, so this path takes `payment → transfers → customer` like
     * every other. The payment's row lock, taken above and held to commit, still makes the
     * verdict and the write one decision: nothing can credit this payment in between.
     */
    const writeCredit = async (inner: TransactionScope): Promise<void> => {
      await this.writeLateCredit(scope, actor, payment, verdict, now, inner, {
        evidenceNote: input.evidenceNote,
        notify: false,
        disposition: 'DELIVERED',
        deliveredOrderId: target.orderId,
        decidedBy: operator ? 'OPERATOR' : 'POLICY',
      });
    };

    if (target.kind === 'FULFILMENT') {
      /*
       * The fulfilment order: the original's FROZEN line and totals, copied — never priced
       * again — and confirmed in this transaction, so the purchase below settles it like any
       * order a customer confirmed. Its panel slot is taken by the purchase's own
       * `prepareFulfilment`, under the panel's lock; the original's name hold was released
       * when it expired, so the service gets the default name (`planForSettledOrder`).
       */
      const created = await this.deps.orders.create(
        scope,
        {
          id: target.orderId,
          customerId: order.customerId,
          purpose: order.purpose,
          line: order.line,
          totals: order.totals,
          expiresAt: new Date(now.getTime() + LATE_DELIVERY_ORDER_HOLD_MS),
          now,
        },
        tx,
      );
      const confirmed = await this.deps.orders.transition(
        scope,
        created.id,
        'DRAFT',
        'AWAITING_PAYMENT',
        { confirmedAt: now },
        now,
        tx,
      );
      if (!confirmed) {
        throw new Error(`fulfilment order ${created.id} could not be confirmed`);
      }
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: LATE_DELIVERY_ORDER_ACTION,
          entityType: 'Order',
          entityId: created.id,
          before: null,
          after: {
            state: 'AWAITING_PAYMENT',
            lateOfPaymentId: payment.id,
            originalOrderId: order.id,
            totalMinor: order.totals.total.amountMinor.toString(),
            currency: order.totals.currency,
          },
          result: 'SUCCESS',
        },
        tx,
      );
    }
    return writeCredit;
  }

  /**
   * An external gateway definitively did NOT approve this attempt: `PENDING -> FAILED`,
   * with no administrator (`payments_resolution_reviewer_check`'s other half: that is
   * how a gateway-driven failure is told from a person's rejection).
   *
   * The note is a machine code (`<provider>:<status or error>`), never a provider body.
   * The order is untouched — a failed attempt is not a withdrawn purchase, and the
   * customer may pay again. `notifyCustomer` is false for a failure that is the
   * MERCHANT'S configuration (brief §19): that is never presented as the customer's
   * payment failing.
   *
   * Returns whether this call moved the row. A payment already closed is left alone.
   */
  async failGatewayPayment(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      readonly reasonCode: string;
      readonly notifyCustomer: boolean;
      readonly tonPaysOtherReadAt?: Date;
      /** Round 6: the provider's sanitised `reject_reasons`, recorded in the audit row. */
      readonly providerReasons?: readonly string[];
    },
  ): Promise<boolean> {
    const paymentId = this.paymentId(id);
    const denial = { action: GATEWAY_FAIL_ACTION, entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);
    const now = this.deps.clock.now();
    const note = input.reasonCode.slice(0, 120);

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        if (payment === null || payment.method !== 'GATEWAY') return false;
        const readAt = input.tonPaysOtherReadAt;
        if (payment.state !== 'PENDING' && !(payment.state === 'UNKNOWN' && readAt !== undefined))
          return false;
        if (
          readAt !== undefined &&
          (actor.type !== 'SYSTEM_JOB' ||
            payment.gatewayProvider !== 'TONPAYS_V2' ||
            !(await this.deps.gatewayInvoices.closeTonPaysV2Rejection?.(
              scope,
              paymentId,
              readAt,
              tx,
            )))
        )
          return false;
        const resolution = { resolvedByAdminId: null, resolutionNote: note, resolvedAt: now };
        const moved =
          payment.state === 'UNKNOWN'
            ? await this.deps.repository.reconcileFail(scope, paymentId, resolution, now, tx)
            : await this.deps.repository.resolve(scope, paymentId, 'FAILED', resolution, now, tx);
        if (!moved && readAt !== undefined)
          throw new Error('TonPays V2 payment changed during rejection');
        if (!moved) return false;
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: GATEWAY_FAIL_ACTION,
            entityType: 'Payment',
            entityId: paymentId,
            before: { state: payment.state },
            after: {
              state: 'FAILED',
              orderId: payment.orderId,
              gatewayProvider: payment.gatewayProvider,
              reason: note,
              ...((input.providerReasons ?? []).length === 0
                ? {}
                : { providerReasons: [...(input.providerReasons ?? [])] }),
            },
            result: 'SUCCESS',
          },
          tx,
        );
        // A historical UNKNOWN may be reconciled by an operator's read.
        // Check the locked state too, in case the worker claimed a live row.
        if (input.notifyCustomer && payment.state === 'PENDING') {
          await this.deps.notifier.notify(
            scope,
            payment.customerId,
            'GATEWAY_PAYMENT_FAILED',
            paymentId,
            now,
            tx,
          );
        }
        /*
         * The financial log hears of every final gateway failure (WP18), whether or not
         * the customer is told: an operator reconciling a provider wants the refused
         * create as much as the unsuccessful inquiry. The reason code stays on the row.
         */
        await this.deps.outbox.write(tx, actor, {
          eventType: 'PaymentFailed',
          aggregateType: 'Payment',
          aggregateId: paymentId,
          payload: {
            customerId: payment.customerId,
            orderId: payment.orderId,
            method: payment.method,
            cause: 'GATEWAY_FAILED',
          },
        });
        return true;
      },
    );
  }

  // ---------------------------------------------------------------------------------------
  // TonPays Telegram — the provider review window (owner decision of 2026-10-01) and the
  // reconciliation of a payment whose review lapsed (`docs/tonpays-telegram-gateway-audit.md`
  // §9.6). None of these settles on a provider's word: the review moves no money, and a
  // reconciliation is decided from the provider's RECORDED inquiry, never an operator's
  // recollection, through the one settlement path.
  // ---------------------------------------------------------------------------------------

  /**
   * Records a provider's ACKNOWLEDGEMENT of the customer's receipt (§9.6.3 c), opening the
   * 24-hour review window from `acknowledgedAt`. Called by the gateway lane as `SYSTEM_JOB`
   * after the upload answer, only when `receiptAcknowledged` said so.
   *
   * Under the payment's lock, FIRST, and refused with no write unless the payment is a
   * PENDING GATEWAY payment of a route that reviews, with `acknowledgedAt` strictly before
   * its own deadline — the interval is half-open, so an acknowledgement at exactly minute 70
   * opens nothing, and one after it never reopens an expired payment. The UPDATE is
   * conditional and there is no setter: a repeated acknowledgement moves nothing. The CHECK
   * and the guard trigger refuse the same things for any writer that forgets. In the same
   * transaction: the submission is marked as the one that opened the review, the capture
   * windows close, and the audit row records ids and the two times — never a file, a
   * caption or a card. Returns whether a review opened.
   */
  async recordProviderReview(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      readonly submissionId: string;
      readonly acknowledgedAt: Date;
      /** What the upload answer said — metadata recorded on the submission, never approval. */
      readonly providerStatus: string | null;
      readonly receiptReceived: boolean | null;
    },
  ): Promise<boolean> {
    const paymentId = this.paymentId(id);
    const denial = { action: PROVIDER_REVIEW_ACTION, entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);
    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        // The upload is answered either way; the submission records it in this transaction.
        const decided = await this.deps.cardTransfer.decideSubmission(
          scope,
          input.submissionId,
          'ACCEPTED',
          {
            errorCode: null,
            providerStatus: input.providerStatus,
            receiptReceived: input.receiptReceived,
          },
          now,
          tx,
        );
        const opened = await this.openProviderReview(scope, actor, payment, input, now, tx);
        /*
         * The acknowledgement is audited whether or not it opened anything (review F12): the
         * lane's own `decide('ACCEPTED')` finds the submission already decided here and moves
         * nothing, so without this row an acknowledgement at or after the deadline would
         * leave no record at all.
         */
        if (decided) {
          await this.deps.audit.record(
            scope,
            actor,
            {
              action: 'gateway_receipt.accepted',
              entityType: 'Payment',
              entityId: paymentId,
              before: { submissionId: input.submissionId, state: 'SENDING' },
              after: {
                submissionId: input.submissionId,
                state: 'ACCEPTED',
                providerStatus: input.providerStatus,
                receiptReceived: input.receiptReceived,
                openedReview: opened,
              },
              result: 'SUCCESS',
            },
            tx,
          );
        }
        return opened;
      },
    );
  }

  /**
   * NOWPayments (`docs/nowpayments-gateway-audit.md` §5.4): the provider's own inquiry
   * reported the customer's coins on their way (`confirming`, `confirmed`, `sending`) — the
   * acknowledgement that opens the bounded review window, so a slow chain can finish
   * confirming after the 70-minute customer window. The SAME window, decided the same way:
   * under the payment's lock, only on a PENDING GATEWAY payment of a route whose descriptor
   * says `providerReview`, with `detectedAt` strictly before its deadline, written once. It
   * moves no money and approves nothing; only a later `finished` inquiry settles.
   * Returns whether a review opened.
   */
  async recordProviderFundsDetected(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: { readonly detectedAt: Date; readonly providerStatus: string },
  ): Promise<boolean> {
    const paymentId = this.paymentId(id);
    const denial = { action: PROVIDER_REVIEW_ACTION, entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_PLACE_PERMISSION, denial);
    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_PLACE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        return this.openProviderReview(
          scope,
          actor,
          payment,
          {
            submissionId: null,
            acknowledgedAt: input.detectedAt,
            providerStatus: input.providerStatus,
          },
          now,
          tx,
        );
      },
    );
  }

  /** The review window itself, under the payment's lock (§9.6.3 c). True when it opened. */
  private async openProviderReview(
    scope: TenantContext,
    actor: ActorContext,
    payment: PaymentRecord | null,
    input: {
      /** The receipt whose acknowledgement opened it; null for coins detected on chain. */
      readonly submissionId: string | null;
      readonly acknowledgedAt: Date;
      readonly providerStatus?: string | null;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    if (
      payment === null ||
      payment.method !== 'GATEWAY' ||
      payment.gatewayProvider === null ||
      !PAYMENT_GATEWAY_DESCRIPTORS[payment.gatewayProvider].providerReview ||
      payment.state !== 'PENDING' ||
      payment.expiresAt === null ||
      input.acknowledgedAt.getTime() >= payment.expiresAt.getTime()
    ) {
      return false;
    }
    const reviewUntil = new Date(
      input.acknowledgedAt.getTime() + TONPAYS_TELEGRAM_REVIEW_WINDOW_MS,
    );
    const opened = await this.deps.repository.recordProviderReview(
      scope,
      payment.id,
      { acknowledgedAt: input.acknowledgedAt, reviewUntil },
      now,
      tx,
    );
    if (!opened) return false;
    if (input.submissionId !== null) {
      await this.deps.cardTransfer.markOpenedReview(scope, input.submissionId, tx);
    }
    /*
     * The review's first inquiry, in the review's own transaction (Codex review of #136):
     * the last inquiry before the 70-minute deadline may already have cleared the schedule,
     * and a worker that died after this commit would leave a review nothing ever asks about
     * — UNKNOWN in 24 hours, whatever TonPays had decided.
     */
    await this.deps.gatewayInvoices.requestInquiry(scope, payment.id, now, tx);
    if (input.submissionId !== null) {
      await this.deps.cardTransfer.closeCapturesForPayment(
        scope,
        payment.id,
        'PAYMENT_CLOSED',
        now,
        tx,
      );
    }
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: PROVIDER_REVIEW_ACTION,
        entityType: 'Payment',
        entityId: payment.id,
        before: { state: 'PENDING', providerReviewUntil: null },
        after: {
          state: 'PENDING',
          gatewayProvider: payment.gatewayProvider,
          submissionId: input.submissionId,
          // Coins the provider saw on chain (NOWPayments) rather than a receipt's acknowledgement.
          ...(input.submissionId === null
            ? { trigger: 'FUNDS_DETECTED', providerStatus: input.providerStatus ?? null }
            : {}),
          providerReviewStartedAt: input.acknowledgedAt.toISOString(),
          providerReviewUntil: reviewUntil.toISOString(),
          expiresAt: payment.expiresAt.toISOString(),
        },
        result: 'SUCCESS',
      },
      tx,
    );
    return true;
  }

  /**
   * An operator resolving an UNKNOWN gateway payment (§9.6.4), under `payments.reconcile`.
   *
   * Under the payment's lock it requires `UNKNOWN` — the only state `RECONCILE_*` leave —
   * and the `reconciliationEvidenceRecorded` guard from the RECORDED inquiry on the invoice:
   * `CONFIRMED` only when the provider's last identity-verified inquiry said `completed`
   * with `paid === true`; `FAILED` only when it said `rejected`, `expired` or `canceled`.
   * Anything else is refused and the payment stays UNKNOWN.
   *
   * `CONFIRMED` goes through the SAME settlement body every rail uses, from `UNKNOWN`,
   * with evidence `RECONCILIATION` and the operator as the confirming administrator. When the
   * order is no longer awaiting payment (another payment settled it), the payment's exact
   * amount is returned to the wallet through the one credit path and the payment resolved
   * FAILED (the order's one confirmed slot is taken), so an UNKNOWN always has a terminal
   * exit (OQ-TPTG-17, decided). `FAILED` is the
   * conditional `UNKNOWN -> FAILED` with the operator as the resolver, the customer told
   * `GATEWAY_PAYMENT_FAILED`, and `PaymentFailed` in the outbox. Both conditional, so a
   * double click moves once, and both close the payment's open operational condition.
   */
  async reconcileGatewayPayment(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      readonly to: 'CONFIRMED' | 'FAILED';
      readonly note: string | null;
      readonly idempotencyKey: string;
    },
  ): Promise<PaymentRecord> {
    const paymentId = this.paymentId(id);
    const action = input.to === 'CONFIRMED' ? RECONCILE_CONFIRM_ACTION : RECONCILE_FAIL_ACTION;
    const denial = { action, entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_RECONCILE_PERMISSION, denial);
    const note = input.note === null ? null : input.note.trim().slice(0, 500) || null;
    const requestHash = hashRequest({ paymentId, decision: `RECONCILE_${input.to}`, note });
    const replayed = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      OPERATOR_NAMESPACE,
      input.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) {
      const existing = await this.deps.repository.findById(scope, paymentId);
      if (existing !== null) return existing;
    }
    const now = this.deps.clock.now();

    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_RECONCILE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        if (payment === null || payment.method !== 'GATEWAY') {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }
        if (payment.state !== 'UNKNOWN') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'Only a payment whose outcome is unknown can be reconciled.',
            { state: payment.state },
          );
        }
        let invoice = await this.deps.gatewayInvoices.findByPayment(scope, paymentId, tx);
        if (input.to === 'FAILED' && invoice?.provider === 'TONPAYS_V2') {
          // The inbox FK takes a key-share lock on the account. Wait for any
          // incoming approval, then freeze the invoice before reading operationFacts.
          // Keep the payment → account → invoice order used by CONFIRM_ABSENCE.
          const account = await this.deps.gatewayCredentials.lockTonPaysV2Account?.(scope, tx);
          invoice = await this.deps.gatewayInvoices.lockByProviderOrderId(
            scope,
            'TONPAYS_V2',
            invoice.providerOrderId,
            tx,
          );
          if (
            account == null ||
            invoice?.paymentId !== paymentId ||
            invoice.tonPaysV2?.accountId !== account.id
          )
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
              'The TonPays account or payment evidence has changed.',
            );
        }
        const status = invoice?.providerStatus ?? null;
        /*
         * R5A item 4: a late approval already credited this payment's amount to the wallet
         * (`<paymentId>:late-credit`). Confirming it now would credit the same money a second
         * time, through the order or the top-up: refused. Closing it FAILED is the one exit
         * left, and it is allowed — the money is in the wallet, which is the evidence the
         * provider's `completed` could not be for a FAILED — and it moves nothing and tells the
         * customer nothing (they were told the credit).
         */
        const credit = await this.deps.wallet.findByReference(
          scope,
          lateCreditReference(paymentId),
          tx,
        );
        const lateCredited = credit !== null;
        const facts =
          lateCredited || invoice?.provider === 'TONPAYS_V2'
            ? (await this.deps.repository.operationFacts(scope, [paymentId], tx))[0]
            : undefined;
        if (invoice?.outcome === 'SETTLED' || invoice?.outcome === 'ALREADY_SETTLED') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'This invoice already records a settlement. Review the original records before proceeding.',
          );
        }
        const expected = this.tetraPayCreditAmount(payment, invoice);
        if (
          (invoice?.outcome === 'LATE_CREDITED' && !lateCredited) ||
          (credit !== null &&
            (expected === null ||
              credit.amount.amountMinor !== expected.amountMinor ||
              facts?.hasLateCredit !== true))
        ) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'The recorded late credit does not match the payment.',
            { reason: 'LATE_CREDIT_EVIDENCE_MISMATCH' },
          );
        }
        if (lateCredited && input.to === 'CONFIRMED') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'This payment was already credited to the wallet as a late approval.',
            { reason: 'LATE_CREDIT_ALREADY_APPLIED' },
          );
        }
        // The provider's own vocabulary, one table (`domain/gateway-reconciliation.ts`).
        const evidenceAllows =
          invoice !== null &&
          (lateCredited ||
            // Only a bound, terminal negative verdict persisted by the inquiry lane.
            // Expiry, a receipt refusal or a raw status on its own cannot close UNKNOWN.
            (input.to === 'FAILED' &&
              invoice.provider === 'TONPAYS_V2' &&
              invoice.outcome === 'UNSUCCESSFUL' &&
              facts?.canCloseV2 === true) ||
            (reconciliationEvidenceAllows(payment.gatewayProvider ?? invoice.provider, input.to, {
              status,
              paid: invoice.providerPaid,
            }) &&
              // A reference-bound route (CentralPay) confirms only with its reference bound.
              (input.to !== 'CONFIRMED' ||
                !requiresProviderReference(invoice.provider) ||
                invoice.providerChargeId !== null)));
        if (invoice === null || !evidenceAllows) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'The gateway’s recorded answer does not support that resolution.',
            { reason: 'RECONCILIATION_EVIDENCE_MISSING', providerStatus: status },
          );
        }
        const provider = (payment.gatewayProvider ?? invoice.provider).toLowerCase();
        let result: PaymentRecord;
        // Set only when the order was already settled elsewhere and the money went back.
        let returnedToWallet: string | null = null;
        if (input.to === 'CONFIRMED') {
          const confirmation = {
            evidenceKind: 'RECONCILIATION' as const,
            evidenceNote: `${provider}:${status}:paid`,
            confirmedByAdminId: adminIdOf(actor),
            confirmedAt: now,
          };
          if (payment.orderId === null) {
            result = await this.confirmAndCredit(
              scope,
              actor,
              tx,
              payment,
              confirmation,
              now,
              action,
              'UNKNOWN',
            );
          } else {
            const order = await this.deps.orders.findById(scope, payment.orderId, tx);
            if (order === null || order.customerId !== payment.customerId) {
              throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
            }
            if (order.state !== 'AWAITING_PAYMENT') {
              /*
               * Money for an order already paid or closed (OQ-TPTG-17, decided): never a
               * second settlement, and never an UNKNOWN left for ever. The provider's
               * recorded answer says the money moved, so its exact amount goes back to the
               * customer's wallet through the ONE credit path, in this transaction.
               *
               * The payment cannot be CONFIRMED: `payments_order_confirmed_key` allows one
               * confirmed payment per order, and the other payment holds it. It is resolved
               * FAILED by this operator — it did not pay the order — with a resolution note
               * that says the money was returned, and the customer is told about the refund,
               * not a failure. Unreachable through the guards above (a receipt is refused
               * while the order has another live or confirmed payment, and no new payment is
               * issued while one is in flight); this is the exit for what they did not stop.
               */
              const moved = await this.deps.repository.reconcileFail(
                scope,
                paymentId,
                {
                  resolvedByAdminId: adminIdOf(actor),
                  resolutionNote: `${provider}:${status}:paid:returned_to_wallet`.slice(0, 120),
                  resolvedAt: now,
                },
                now,
                tx,
              );
              if (!moved) {
                throw errors.conflict(
                  COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
                  'This payment was already resolved.',
                );
              }
              const resolved = await this.deps.repository.findById(scope, paymentId, tx);
              if (resolved === null) {
                throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
              }
              const refund = await this.deps.refunds.refundUndeliverable(
                scope,
                actor,
                { payment: resolved, now },
                tx,
              );
              returnedToWallet = refund === null ? null : refund.amount.amountMinor.toString();
              result = resolved;
            } else {
              result = (
                await this.confirmAndSettle(
                  scope,
                  actor,
                  tx,
                  payment,
                  order,
                  confirmation,
                  now,
                  action,
                  undefined,
                  'UNKNOWN',
                )
              ).payment;
            }
          }
        } else {
          const moved = await this.deps.repository.reconcileFail(
            scope,
            paymentId,
            {
              resolvedByAdminId: adminIdOf(actor),
              resolutionNote: (lateCredited
                ? `${provider}:${status ?? 'unknown'}:paid:late_credited`
                : `${provider}:${status ?? 'unknown'}`
              ).slice(0, 120),
              resolvedAt: now,
            },
            now,
            tx,
          );
          if (!moved) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
              'This payment was already resolved.',
            );
          }
          /*
           * Not for a payment whose late approval was credited to the wallet: it did not fail,
           * the customer was told the credit, and a "your payment failed" now would contradict
           * it (nor would the log's "payment failed" line be true).
           */
          // A verified rejection with explicit code other and historical funds
          // closes silently. A verified underpayment refund retains its own events.
          if (!lateCredited && facts?.historicalV2 !== true) {
            await this.deps.notifier.notify(
              scope,
              payment.customerId,
              'GATEWAY_PAYMENT_FAILED',
              paymentId,
              now,
              tx,
            );
            await this.deps.outbox.write(tx, actor, {
              eventType: 'PaymentFailed',
              aggregateType: 'Payment',
              aggregateId: paymentId,
              payload: {
                customerId: payment.customerId,
                orderId: payment.orderId,
                method: payment.method,
                cause: 'GATEWAY_FAILED',
              },
            });
          }
          const failed = await this.deps.repository.findById(scope, paymentId, tx);
          if (failed === null) {
            throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
          }
          result = failed;
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'Payment',
            entityId: paymentId,
            before: { state: 'UNKNOWN' },
            after: {
              state: result.state,
              gatewayProvider: payment.gatewayProvider,
              orderId: payment.orderId,
              providerStatus: status,
              providerPaid: invoice.providerPaid,
              lastInquiryAt: invoice.lastInquiryAt?.toISOString() ?? null,
              note,
              returnedToWallet,
            },
            result: 'SUCCESS',
          },
          tx,
        );
        const dedupeKey = `${GATEWAY_REVIEW_UNRESOLVED_CODE}:${paymentId}`;
        await this.deps.opsLog.record(
          scope,
          {
            code: GATEWAY_REVIEW_RECONCILED_CODE,
            severity: 'INFO',
            message: 'An operator reconciled a gateway payment whose outcome was unknown.',
            context: { paymentId, provider: payment.gatewayProvider, to: result.state },
            recoversCode: GATEWAY_REVIEW_UNRESOLVED_CODE,
            recoversDedupeKey: dedupeKey,
          },
          tx,
        );
        await rememberOnce(
          this.deps.idempotency,
          scope,
          OPERATOR_NAMESPACE,
          input.idempotencyKey,
          requestHash,
          { paymentId },
          tx,
        );
        return result;
      },
    );
  }

  // Review lives in the tenant's append-only audit log. Neither the payment
  // nor any queue predicate reads it to decide settlement or archival.
  async caseReviews(scope: TenantContext, actor: ActorContext, rows: readonly PaymentRecord[]) {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION);
    const reviews = new Map<string, PaymentCaseReview>();
    if (
      actor.type !== 'WEB_ADMIN' ||
      actor.impersonation !== undefined ||
      !(await this.deps.guard.permissionsOf(scope, actor)).has(PAYMENT_RECONCILE_PERMISSION)
    )
      return reviews;
    const plans = await this.caseReviewPlans(scope, rows);
    for (const [id, plan] of plans) reviews.set(id, plan.view);
    return reviews;
  }

  private async caseReviewPlans(
    scope: TenantContext,
    rows: readonly PaymentRecord[],
    tx?: TransactionScope,
  ) {
    const facts = await this.deps.repository.caseReviewFacts(
      scope,
      rows.map((row) => row.id),
      tx,
    );
    const plans = new Map<string, { view: PaymentCaseReview; basis: string; sequence: number }>();
    for (const row of rows) {
      const current = facts.find((item) => item.id === row.id);
      if (!current) continue;
      const { latest, evidence } = current;
      const basis = hashRequest({
        paymentId: row.id,
        state: row.state,
        updatedAt: row.updatedAt.toISOString(),
        evidence,
      });
      // Sequence is assigned under the payment lock, so tied clocks and
      // review → reopen → review cycles cannot revive an earlier preview.
      const sequence = latest?.sequence ?? 0;
      const status =
        latest === null
          ? 'OPEN'
          : latest.basis !== basis
            ? 'CHANGED'
            : latest.reviewed
              ? 'REVIEWED'
              : 'REOPENED';
      plans.set(row.id, {
        basis,
        sequence,
        view: {
          status,
          at: latest?.at ?? null,
          action: status === 'REVIEWED' ? 'REOPEN_REVIEW' : 'MARK_REVIEWED',
          revision: hashRequest({ basis, sequence }),
        },
      });
    }
    return plans;
  }

  async operationOptions(
    scope: TenantContext,
    actor: ActorContext,
    rows: readonly PaymentRecord[],
    tx?: TransactionScope,
  ) {
    await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION, tx);
    if (!(await this.deps.guard.permissionsOf(scope, actor, tx)).has(PAYMENT_RECONCILE_PERMISSION))
      return new Map<string, ListPaymentOperation[]>();
    const facts = await this.deps.repository.operationFacts(
      scope,
      rows.map((row) => row.id),
      tx,
    );
    const owner =
      facts.some((row) => row.canConfirmAbsence) && (await this.deps.isOwner?.(scope, actor, tx));
    const result = new Map<string, ListPaymentOperation[]>();
    const now = this.deps.clock.now();
    for (const payment of rows) {
      const row = facts.find((item) => item.id === payment.id);
      if (!row) continue;
      const actions: ListPaymentOperation[] = ['NOTE'];
      if (row.archived) actions.push('RESTORE');
      else if (row.canArchive) actions.push('ARCHIVE');
      if (
        payment.method === 'MANUAL_TRANSFER' &&
        payment.state === 'PENDING' &&
        row.untouched &&
        payment.customerSignalledAt === null &&
        payment.checkoutHeldUntil === null &&
        payment.providerReviewUntil === null &&
        payment.evidenceKind === null &&
        payment.expiresAt !== null
      ) {
        actions.push(payment.expiresAt <= now ? 'EXPIRE' : 'CANCEL');
      }
      if (
        this.deps.operatorCancels &&
        payment.gatewayProvider === 'TONPAYS_V2' &&
        payment.method === 'GATEWAY' &&
        row.canCancelV2 &&
        row.untouched &&
        payment.state === 'PENDING' &&
        payment.providerReviewUntil === null &&
        payment.expiresAt !== null &&
        payment.expiresAt > now
      )
        actions.push('CANCEL');
      if (
        payment.method === 'GATEWAY' &&
        payment.gatewayProvider !== null &&
        row.canInquire &&
        PAYMENT_GATEWAY_DESCRIPTORS[payment.gatewayProvider].approval === 'INQUIRY' &&
        (['UNKNOWN', 'PENDING', 'EXPIRED'].includes(payment.state) ||
          (payment.gatewayProvider === 'TONPAYS_V2' &&
            ['FAILED', 'CONFIRMED'].includes(payment.state)))
      )
        actions.push('REFRESH');
      if (
        owner &&
        row.canConfirmAbsence &&
        row.untouched &&
        payment.method === 'GATEWAY' &&
        payment.gatewayProvider === 'TONPAYS_V2' &&
        payment.state === 'EXPIRED' &&
        payment.expiresAt !== null &&
        payment.expiresAt <= now &&
        payment.customerSignalledAt === null &&
        payment.providerReviewUntil === null &&
        payment.evidenceKind === null
      )
        actions.push('CONFIRM_ABSENCE');
      result.set(payment.id, actions);
    }
    return result;
  }

  async operate(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: PaymentOperationRequest,
  ): Promise<boolean> {
    const paymentId = this.paymentId(id);
    const { operation, idempotencyKey } = input;
    const isReview = operation === 'MARK_REVIEWED' || operation === 'REOPEN_REVIEW';
    const note = isReview ? paymentOperationRequestSchema.parse(input).note : input.note;
    const denial = {
      action: 'payment.operations.' + operation.toLowerCase(),
      relatedPermissions: [PAYMENT_VIEW_PERMISSION] as const,
      entityType: 'Payment',
      entityId: paymentId,
    };
    await this.authorize(scope, actor, PAYMENT_RECONCILE_PERMISSION, denial);
    const requestHash = hashRequest({
      paymentId,
      operation,
      ...(input.absence === undefined ? {} : { absence: input.absence }),
      ...(isReview ? { reviewRevision: input.reviewRevision } : {}),
      note: note ?? null,
      admin: adminIdOf(actor),
    });
    const namespace = OPERATOR_NAMESPACE;
    const replay = (tx?: TransactionScope) =>
      this.deps.idempotency.find<{ requested: boolean }>(
        scope,
        namespace,
        idempotencyKey,
        requestHash,
        tx,
      );
    const prior = isReview ? null : await replay();
    if (prior !== null) return prior.result.requested;
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_RECONCILE_PERMISSION,
      denial,
      async (tx) => {
        if (isReview) await this.deps.guard.check(scope, actor, PAYMENT_VIEW_PERMISSION, tx);
        await this.assertScopeActive(scope, tx);
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        if (!payment)
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        const invalid = () =>
          errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'Payment operation is no longer available.',
          );
        if (isReview && (actor.type !== 'WEB_ADMIN' || actor.impersonation !== undefined))
          throw invalid();
        const repeated = await replay(tx);
        if (repeated !== null) return repeated.result.requested;
        // Freeze both the credential epoch and the invoice before rechecking the
        // operational predicates. A queued inquiry, provider hint or payout vetoes release.
        if (operation === 'CONFIRM_ABSENCE') {
          const proof = paymentAbsenceSchema.safeParse(input.absence);
          if (!proof.success || note !== undefined) throw invalid();
          const account = await this.deps.gatewayCredentials.lockTonPaysV2Account?.(scope, tx);
          const invoice = await this.deps.gatewayInvoices.lockByProviderOrderId(
            scope,
            'TONPAYS_V2',
            proof.data.orderId,
            tx,
          );
          if (
            account == null ||
            invoice?.paymentId !== paymentId ||
            invoice.tonPaysV2?.accountId !== account.id ||
            invoice.tonPaysV2.credentialSetAt !== account.setAt.toISOString()
          )
            throw invalid();
        }
        const options = await this.operationOptions(scope, actor, [payment], tx);
        const plan = isReview
          ? (await this.caseReviewPlans(scope, [payment], tx)).get(paymentId)
          : undefined;
        if (
          actor.type !== 'WEB_ADMIN' ||
          input.confirmed !== true ||
          (isReview
            ? plan?.view.action !== operation || plan.view.revision !== input.reviewRevision
            : !options.get(paymentId)?.includes(operation))
        )
          throw invalid();
        const now = this.deps.clock.now();
        let requested = true;
        let state = payment.state;
        switch (operation) {
          case 'CANCEL':
          case 'EXPIRE':
            if (payment.method === 'GATEWAY') {
              const invoice = await this.deps.gatewayInvoices.findByPayment(scope, paymentId, tx);
              if (
                !invoice?.botInstanceId ||
                invoice.provider !== 'TONPAYS_V2' ||
                operation !== 'CANCEL'
              )
                throw invalid();
              // Queue only. The V2 adapter must read the bound invoice, verify zero paid
              // and no receipts, then receive a matching cancellation before local closure.
              // The command replay above returns the original result. A new command after
              // a definite refusal needs its own row, still subject to the in-flight fence.
              const cancelId = this.deps.ids.uuid();
              const cancel = await this.deps.operatorCancels?.request(
                scope,
                {
                  id: cancelId,
                  paymentId,
                  botInstanceId: invoice.botInstanceId,
                  customerId: payment.customerId,
                  kind: 'CANCEL',
                  idempotencyKey: 'operator-cancel:' + cancelId,
                  now,
                  claimedUntil: null,
                  refund: null,
                },
                tx,
              );
              if (!cancel) throw invalid();
              break;
            }
            state = operation === 'CANCEL' ? 'CANCELLED' : 'EXPIRED';
            if (
              !(await this.deps.repository.resolve(
                scope,
                paymentId,
                state,
                { resolvedAt: now, resolvedByAdminId: null, resolutionNote: null },
                now,
                tx,
              ))
            )
              throw invalid();
            if (state === 'EXPIRED' && payment.orderId === null)
              await this.deps.notifier.notify(
                scope,
                payment.customerId,
                'PAYMENT_EXPIRED',
                payment.id,
                now,
                tx,
              );
            break;
          case 'ARCHIVE':
          case 'RESTORE':
            if (
              !(await this.deps.repository.setArchived(
                scope,
                paymentId,
                operation === 'ARCHIVE' ? now : null,
                tx,
              ))
            )
              throw invalid();
            break;
          case 'CONFIRM_ABSENCE':
            // Administrative closure only. The expired payment, order and ledger
            // stay intact. Retain the lost-create identity for late callback review.
            if (
              !(await this.deps.gatewayInvoices.recordOutcome(
                scope,
                paymentId,
                'UNSUCCESSFUL',
                now,
                tx,
              ))
            )
              throw invalid();
            break;
          case 'REFRESH':
            requested = await this.deps.gatewayInvoices.requestReconcileInquiry(
              scope,
              paymentId,
              now,
              RECONCILE_INQUIRY_SPACING_MS,
              tx,
            );
            break;
          case 'MARK_REVIEWED':
          case 'REOPEN_REVIEW':
          case 'NOTE':
            break;
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            ...denial,
            before: {
              state: payment.state,
              ...(plan ? { reviewStatus: plan.view.status } : {}),
              archived: options.get(paymentId)?.includes('RESTORE') === true,
            },
            after: {
              state,
              requested,
              ...(operation === 'ARCHIVE' || operation === 'RESTORE'
                ? { archived: operation === 'ARCHIVE' }
                : {}),
              ...(operation === 'CONFIRM_ABSENCE' && input.absence !== undefined
                ? {
                    providerOrderId: input.absence.orderId,
                    supportReference: input.absence.supportReference,
                    noObligation: true,
                    confirmedAt: now.toISOString(),
                  }
                : {}),
              ...(plan
                ? {
                    reviewStatus: operation === 'MARK_REVIEWED' ? 'REVIEWED' : 'REOPENED',
                    reviewSequence: plan.sequence + 1,
                    reviewBasis: plan.basis,
                    reviewAt: now.toISOString(),
                  }
                : {}),
              ...(note === undefined
                ? {}
                : { internalNote: isReview ? redactOperatorText(note).slice(0, 500) : note }),
            },
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(
          this.deps.idempotency,
          scope,
          namespace,
          idempotencyKey,
          requestHash,
          { requested },
          tx,
        );
        return requested;
      },
    );
  }

  /**
   * "Ask the provider again" on an UNKNOWN gateway payment (§9.6.4): a DATABASE write only —
   * the row is flagged and its next inquiry brought forward, spaced a minute apart; the
   * worker asks under the ordinary budget, past `POST_DEADLINE_INQUIRY_MAX`. Whatever the
   * answer, nothing settles or fails automatically: it is evidence for `reconcile`.
   * Returns whether a request was recorded (false: one was made in the last minute).
   */
  async reinquireGatewayPayment(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: { readonly idempotencyKey: string },
  ): Promise<boolean> {
    const paymentId = this.paymentId(id);
    const denial = { action: RECONCILE_INQUIRY_ACTION, entityType: 'Payment', entityId: paymentId };
    await this.authorize(scope, actor, PAYMENT_RECONCILE_PERMISSION, denial);
    const requestHash = hashRequest({ paymentId, decision: 'REINQUIRE' });
    const replayed = await this.deps.idempotency.find<{ requested: boolean }>(
      scope,
      OPERATOR_NAMESPACE,
      input.idempotencyKey,
      requestHash,
    );
    if (replayed !== null) return replayed.result.requested;
    const now = this.deps.clock.now();
    return runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      PAYMENT_RECONCILE_PERMISSION,
      denial,
      async (tx) => {
        await this.assertScopeActive(scope, tx);
        const payment = await this.deps.repository.findByIdForUpdate(scope, paymentId, tx);
        if (payment === null || payment.method !== 'GATEWAY') {
          throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
        }
        if (payment.state !== 'UNKNOWN') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
            'Only a payment whose outcome is unknown can be asked about again.',
            { state: payment.state },
          );
        }
        const options = await this.operationOptions(scope, actor, [payment], tx);
        let requested = false;
        if (options.get(paymentId)?.includes('REFRESH')) {
          requested = await this.deps.gatewayInvoices.requestReconcileInquiry(
            scope,
            paymentId,
            now,
            RECONCILE_INQUIRY_SPACING_MS,
            tx,
          );
        } else {
          // A late approval can close polling while the operator still has the button.
          // Honour the same spacing minute without scheduling a closed invoice again.
          const invoice = await this.deps.gatewayInvoices.findByPayment(scope, paymentId, tx);
          if (
            invoice?.outcome !== 'LATE_COMPLETION' ||
            invoice.provider !== payment.gatewayProvider ||
            (invoice.providerInvoiceId === null && invoice.hintedInvoiceId === null) ||
            invoice.providerPaid !== true ||
            invoice.lastInquiryErrorCode !== null ||
            invoice.lastInquiryAt === null ||
            invoice.lastInquiryAt > now ||
            now.getTime() - invoice.lastInquiryAt.getTime() >= RECONCILE_INQUIRY_SPACING_MS
          ) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
              'No inquiry is available for this payment.',
            );
          }
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: RECONCILE_INQUIRY_ACTION,
            entityType: 'Payment',
            entityId: paymentId,
            before: null,
            after: { gatewayProvider: payment.gatewayProvider, requested },
            result: 'SUCCESS',
          },
          tx,
        );
        await rememberOnce(
          this.deps.idempotency,
          scope,
          OPERATOR_NAMESPACE,
          input.idempotencyKey,
          requestHash,
          { requested },
          tx,
        );
        return requested;
      },
    );
  }

  /**
   * NEXA v095 PR-4 C: the route the customer chose refuses them a payment until their phone is
   * verified — the route has the verified-phone rule, and they are neither verified nor exempt
   * (`phoneRuleRefuses`), whatever `phone_verification` says. Otherwise returns.
   */
  private async refuseUnverifiedPhone(
    scope: TenantContext,
    customerId: UserId,
    provider: PaymentGatewayProvider,
    tx: TransactionScope,
  ): Promise<void> {
    if (await this.deps.gateways.phoneVerificationRequired(scope, customerId, provider, tx)) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PHONE_VERIFICATION_REQUIRED,
        'This payment route is offered only to customers with a verified phone number.',
      );
    }
  }

  /**
   * The route a gateway attempt is issued against, re-decided inside the transaction:
   * offered for this purpose, customer and amount, and settling through `GATEWAY` with an
   * adapter behind it and a stored key.
   */
  private async gatewayRouteFor(
    scope: TenantContext,
    customerId: UserId,
    purpose: PaymentPurpose,
    amount: Money,
    provider: PaymentGatewayProvider,
    now: Date,
    tx: TransactionScope,
  ): Promise<{
    readonly provider: PaymentGatewayProvider;
    readonly gateway: PaymentGatewayRecord;
    readonly resolveConversion: () => Promise<ResolvedConversion>;
  }> {
    /*
     * NEXA v095 PR-4 C, THE gate: a route with the verified-phone rule is shown to everybody
     * and refused here, inside the attempt's transaction and before any payment row is
     * written, to a customer who is neither verified nor exempt.
     */
    await this.refuseUnverifiedPhone(scope, customerId, provider, tx);
    const routes = await this.deps.gateways.routesFor(scope, customerId, purpose, amount, tx);
    const chosen = routes.find((route) => route.provider === provider);
    if (chosen === undefined || chosen.descriptor.settlesVia !== 'GATEWAY') {
      throw errors.conflict(
        purpose === 'WALLET_TOPUP'
          ? COMMERCE_ERROR_CODES.TOPUP_NOT_OFFERED
          : COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE,
        'That payment route is not offered for this payment.',
      );
    }
    const descriptor = PAYMENT_GATEWAY_DESCRIPTORS[provider];
    /*
     * What the invoice is sent WITH must exist: a stored key for a `GATEWAY_KEY` route, or
     * the bot the customer is talking to for a `BOT_TOKEN` one (Stars). A request from no
     * bot has no chat to send a Stars invoice to and no webhook it could be paid on.
     */
    if (
      descriptor.invoiceCredential === 'GATEWAY_KEY' &&
      (await this.deps.gatewayCredentials.setAt(scope, provider, tx)) === null
    ) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'This payment route is not configured.',
        { reason: 'CREDENTIAL_MISSING' },
      );
    }
    if (descriptor.boundToBot && scope.botInstanceId === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE,
        'That payment route is only offered inside the bot.',
      );
    }
    /*
     * A provider that REQUIRES the buyer's chat id (TonPays Telegram, §5.3): refused here,
     * before any row is written, when the customer's Telegram id is not a safe JSON integer.
     * Sending the create with the field dropped would be a guaranteed refusal after the
     * payment exists, and the adapter refuses it locally as a second line.
     */
    if (descriptor.requiresBuyerChatId) {
      const customer = await this.deps.customers.findById(scope, customerId, tx);
      const telegramUserId = customer?.telegramUserId ?? null;
      if (
        telegramUserId === null ||
        !/^-?\d{1,16}$/u.test(telegramUserId) ||
        !Number.isSafeInteger(Number(telegramUserId))
      ) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE,
          'That payment route needs a Telegram account this installation can name.',
        );
      }
    }
    /*
     * Resolved LAZILY: an open attempt for the same order or amount is handed back with
     * its own snapshot before any conversion is decided, so a repeat tap while the feed
     * is down or the feature is off is answered with the invoice the customer already
     * holds rather than refused (Codex review of #122).
     */
    return {
      provider: chosen.provider,
      gateway: chosen.gateway,
      resolveConversion: () =>
        this.resolveConversion(scope, descriptor.conversion, chosen.gateway, now, tx),
    };
  }

  /**
   * How THIS attempt's payable becomes the provider's amount (package FX), decided inside
   * the attempt's transaction from the route's descriptor and never from its name:
   *
   * - a single-policy route uses that policy;
   * - a route with a mode setting uses whatever the setting says NOW (read in this
   *   transaction), `FIXED_RATE` for any value that is not the central mode;
   * - `FIXED_RATE` needs the route's stored rate — enabling refuses without one, and a
   *   route read FOR SHARE here cannot lose it before this attempt commits;
   * - `CENTRAL_FX` needs a positive unit ratio and a usable quote: FRESH, or
   *   STALE_ALLOWED inside the stale limit. Anything else refuses the NEW attempt with
   *   `FX_UNAVAILABLE` and touches no attempt already open.
   *
   * What is resolved here is snapshotted whole onto the invoice by `openGatewayAttempt`.
   */
  private async resolveConversion(
    scope: TenantContext,
    spec: GatewayConversionSpec,
    gateway: PaymentGatewayRecord,
    now: Date,
    tx: TransactionScope,
  ): Promise<ResolvedConversion> {
    const mode =
      spec.modeSetting === null
        ? null
        : await this.deps.settings.valueOf<unknown>(scope, settingKeyOf(spec.modeSetting), tx);
    const policy = conversionPolicyFor(spec, mode);
    switch (policy) {
      case 'SAME_UNIT':
        return { policy: 'SAME_UNIT' };
      case 'FIXED_RATE': {
        if (gateway.providerUnitRateMinor === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route is not configured.',
            { reason: 'RATE_MISSING' },
          );
        }
        return { policy: 'FIXED_RATE', rateMinor: gateway.providerUnitRateMinor };
      }
      case 'CENTRAL_FX': {
        if (
          spec.fxBaseAsset === null ||
          (spec.unitRatioSetting === null && spec.fixedUnitRatio === undefined)
        ) {
          // A descriptor that names the central policy names its asset and its ratio.
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route is not configured.',
            { reason: FX_UNAVAILABLE_REASON, detail: 'SPEC_INCOMPLETE' },
          );
        }
        /*
         * A FIXED denomination (NOWPayments: 100 US cents per USDT) is the descriptor's own
         * constant; only a configured ratio is read from its setting.
         */
        const unitRatio =
          spec.fixedUnitRatio ??
          (spec.unitRatioSetting === null
            ? null
            : parseUnitRatio(
                await this.deps.settings.valueOf<string>(
                  scope,
                  settingKeyOf(spec.unitRatioSetting),
                  tx,
                ),
              ));
        if (unitRatio === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route has no unit ratio configured.',
            { reason: FX_UNAVAILABLE_REASON, detail: 'UNIT_RATIO_MISSING' },
          );
        }
        const answer = await this.deps.fx.quoteFor(scope, spec.fxBaseAsset, now, tx);
        if (answer.kind !== 'QUOTE') {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'No usable exchange rate is available for this payment route right now.',
            { reason: FX_UNAVAILABLE_REASON, detail: answer.reason },
          );
        }
        return { policy: 'CENTRAL_FX', quote: answer.quote, unitRatio };
      }
    }
  }

  /**
   * TonPays V2, 1 Dey 1405, pp. 19 and 49: the payer is the customer's numeric Telegram id on every
   * checkout but the custom Web one, whose payer may be the shop's own name for the customer.
   */
  private async telegramPayerOf(
    scope: TenantContext,
    customerId: UserId,
    tx: TransactionScope,
  ): Promise<string | null> {
    const id = (await this.deps.customers.findById(scope, customerId, tx))?.telegramUserId ?? '';
    return /^[1-9][0-9]{2,19}$/u.test(id) ? id : null;
  }

  private async tonPaysV2Attempt(
    scope: TenantContext,
    surface: ActorContext['surface'],
    gateway: PaymentGatewayRecord,
    tx: TransactionScope,
  ): Promise<TonPaysV2Attempt> {
    const credential = await this.deps.gatewayCredentials.lockTonPaysV2Account?.(scope, tx);
    if (credential == null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
        'TonPays V2 account is unavailable.',
      );
    }
    const account = { accountId: credential.id, credentialSetAt: credential.setAt.toISOString() };
    const returnUrl = gateway.tonpaysV2ReturnUrl ?? null;
    if (gateway.tonpaysV2Mode !== 'CUSTOM') {
      return { ...account, paymentMode: { mode: 'hosted', returnUrl } };
    }
    if (
      scope.botInstanceId !== null &&
      surface === 'MINI_APP' &&
      gateway.tonpaysV2Source === 'WEB' &&
      gateway.tonpaysV2WebOrigin != null
    ) {
      return {
        ...account,
        paymentMode: {
          mode: 'custom',
          source: 'web',
          webOrigin: gateway.tonpaysV2WebOrigin,
          returnUrl,
        },
      };
    }
    if (
      gateway.tonpaysV2Source === 'TELEGRAM' &&
      scope.botInstanceId !== null &&
      surface === 'TELEGRAM'
    ) {
      return { ...account, paymentMode: { mode: 'custom', source: 'telegram', returnUrl } };
    }
    throw errors.conflict(
      COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
      'TonPays V2 is unavailable for this channel.',
    );
  }

  /** Checked before confirming a draft and again under the customer lock when issuing. */
  async assertNoPreviousTelegramInvoice(
    scope: TenantContext,
    actor: ActorContext,
    customerId: UserId,
    tx?: TransactionScope,
    reissuing?: PaymentId,
  ): Promise<void> {
    if (actor.surface !== 'TELEGRAM' || scope.botInstanceId === null) return;
    const previous = await this.deps.gatewayInvoices.findOpenTonPaysCustomerInvoice(
      scope,
      { customerId, botInstanceId: scope.botInstanceId, now: this.deps.clock.now() },
      tx,
    );
    if (previous !== null && previous !== reissuing) throw new OpenTonPaysInvoice(previous);
  }

  /** The shared body of the two gateway requests: hand back an open attempt, or open one. */
  private async openGatewayAttempt(
    scope: TenantContext,
    actor: ActorContext,
    tx: TransactionScope,
    input: {
      readonly customerId: UserId;
      readonly orderId: OrderId | null;
      readonly amount: Money;
      readonly provider: PaymentGatewayProvider;
      readonly topupCashbackPercent: number | null;
      /** The route's customer fee rate (WP18), read in this transaction and snapshotted. */
      readonly customerFeeBasisPoints: number;
      /**
       * How the payable becomes the provider's amount (package FX), resolved in this
       * transaction by `resolveConversion` ONLY when a new attempt is opened, and
       * snapshotted whole onto the invoice: the fixed rate (Package A), or the central
       * quote and the unit ratio. An open attempt handed back is never re-priced.
       */
      readonly resolveConversion: () => Promise<ResolvedConversion>;
      /**
       * Round 10 C1: an `operatorEndpoint` route's bridge URL, read with the route in this
       * transaction and FROZEN onto a new attempt. Null for every other route.
       */
      readonly endpointBaseUrl: string | null;
      /** The route's TonPays link choice, frozen onto a new attempt. */
      readonly paymentLink: TonPaysPaymentLink;
      readonly gateway: PaymentGatewayRecord;
      readonly paymentId: PaymentId;
      readonly reference: string;
      readonly now: Date;
      readonly idempotencyKey: string;
      readonly requestHash: string;
      readonly beforeNewAttempt?:
        ((now: Date, expiresAt: Date, tx: TransactionScope) => Promise<void>) | undefined;
    },
  ): Promise<GatewayAttempt> {
    const adapter = this.deps.gatewayAdapters(input.provider);
    if (adapter === null) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE,
        'This installation cannot take a payment that way.',
      );
    }
    const descriptor = PAYMENT_GATEWAY_DESCRIPTORS[input.provider];
    // Preserve the initiating bot for bot-bound invoices and Telegram return links.
    const tonPaysV2 = input.provider === 'TONPAYS_V2';
    const botInstanceId =
      descriptor.boundToBot || descriptor.returnToBot || tonPaysV2 ? scope.botInstanceId : null;
    const candidate = await this.deps.gatewayInvoices.findOpenAttempt(
      scope,
      {
        provider: input.provider,
        orderId: input.orderId,
        customerId: input.customerId,
        amount: input.amount,
        botInstanceId,
        now: input.now,
        // What makes a created invoice payable, by the route's own invoice form (§5.3).
        payableForm:
          input.provider === 'TONPAYS_V2'
            ? 'ANY'
            : descriptor.invoiceForm === 'LINK'
              ? 'LINK'
              : descriptor.invoiceForm === 'CARD_TRANSFER'
                ? 'CARD'
                : 'ANY',
      },
      tx,
    );
    const open =
      tonPaysV2 &&
      candidate?.providerStatus === 'expired' &&
      (actor.surface === 'TELEGRAM' || actor.surface === 'MINI_APP')
        ? null
        : candidate;
    if (tonPaysV2 && actor.surface === 'MINI_APP' && botInstanceId !== null) {
      const previous = await this.deps.gatewayInvoices.findOpenTonPaysCustomerInvoice(
        scope,
        { customerId: input.customerId, botInstanceId, now: input.now },
        tx,
      );
      if (previous !== null && previous !== open?.paymentId)
        throw errors.conflict(
          COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
          'Check the previous TonPays invoice first.',
          { paymentId: previous },
        );
    }
    await this.assertNoPreviousTelegramInvoice(scope, actor, input.customerId, tx, open?.paymentId);
    let payment: PaymentRecord;
    let invoice: GatewayInvoiceRecord;
    if (open !== null) {
      const existing = await this.deps.repository.findById(scope, open.paymentId, tx);
      if (existing === null) {
        throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
      }
      payment = existing;
      invoice = open;
    } else {
      /*
       * OQ-TPTG-17 (decided): no NEW attempt — any route, any bot — for an order with money
       * in flight through a provider (in review, UNKNOWN, or a receipt sent and not yet
       * answered). Decided here, after the hand-back above, so the customer's own in-review
       * attempt is still shown to them. Read after `requestGatewayPayment` locked the order's
       * PENDING payments, so a receipt queued under one of those locks is seen here.
       */
      if (
        input.orderId !== null &&
        (await this.deps.repository.hasProviderReviewOrUnknownForOrder(scope, input.orderId, tx))
      ) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.ORDER_TRANSFER_UNDER_REVIEW,
          'A payment for this order is being reviewed by the gateway.',
        );
      }
      /*
       * The customer's gateway fee (WP18, owner decision): the principal stays
       * `input.amount` — what the order cost or the wallet receives, the figure every
       * settlement, credit, gift, refund and report reads — and the fee sits BESIDE it.
       * Half-up to the minor unit on `bigint`, by the one function in contracts. The
       * invoice asks for the PAYABLE, principal plus fee; nothing else ever does.
       */
      const customerFee = customerFeeSnapshot(input.amount, input.customerFeeBasisPoints);
      /*
       * The PAYABLE in the provider's unit, decided BEFORE anything is written. An amount
       * with no exact value there (an IRR figure that is not a whole Toman) is refused
       * rather than rounded: the invoice would be for a figure the customer never saw.
       */
      /*
       * For a `FIXED_RATE` route (Stars) this is `ceil(payable / rate)` at the rate read in
       * this transaction, and the rate is snapshotted beside it; for a `CENTRAL_FX` one it
       * is the same ceiling over the central quote and the unit ratio, both snapshotted
       * (package FX). The rounding excess is no figure Nexa holds: every settlement,
       * credit and refund reads the payment's Toman snapshot, never this.
       */
      const conversion = await input.resolveConversion();
      const conversionRateMinor = conversion.policy === 'FIXED_RATE' ? conversion.rateMinor : null;
      const sentAmount = adapter.providerAmountOf(customerFee.payable, conversion);
      if (sentAmount === null) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
          'This amount cannot be paid through this route.',
          { reason: 'AMOUNT_NOT_REPRESENTABLE' },
        );
      }
      const fx = fxSnapshotOf(conversion);
      /*
       * A NEW invoice priced by a quote past its TTL is recorded, in this transaction, so
       * the record and the invoice commit together. An open attempt handed back above
       * records nothing: it was priced when it opened, by whatever it snapshotted then.
       */
      if (conversion.policy === 'CENTRAL_FX' && conversion.quote.state === 'STALE_ALLOWED') {
        await this.deps.fx.recordStaleUse(scope, conversion.quote, tx);
      }
      const expiresAt = new Date(input.now.getTime() + adapter.attemptLifetimeMs);
      await input.beforeNewAttempt?.(input.now, expiresAt, tx);
      payment = await this.deps.repository.create(
        scope,
        {
          id: input.paymentId,
          customerId: input.customerId,
          sourceSurface: actor.surface,
          orderId: input.orderId,
          method: 'GATEWAY',
          // The order's frozen total, or the top-up amount `typedTopupAmount` accepted.
          amount: input.amount,
          reference: input.reference,
          // The attempt's own hard lifetime (brief §3), from its creation, no grace.
          expiresAt,
          gatewayProvider: input.provider,
          topupCashbackPercent: input.topupCashbackPercent,
          // The fee snapshot (WP18), frozen by 0124 in every state afterwards.
          customerFee,
          now: input.now,
        },
        tx,
      );
      /*
       * A `numericIdentity` route (CentralPay, `docs/centralpay-gateway-audit.md` §3): the
       * order id is a random ten-digit integer unique across EVERY tenant (tenants sharing one
       * merchant account share its namespace), redrawn a bounded number of times on a
       * collision; and the customer's stable random number, drawn once and kept. Both are in
       * this transaction, so a refused attempt leaves neither behind.
       */
      /*
       * Round 10 C1: an `operatorEndpoint` route with no bridge URL cannot be asked anything.
       * It cannot be ACTIVE without one (`setStatus`), so this is the last line, before any row
       * an attempt would leave.
       */
      if (descriptor.operatorEndpoint && input.endpointBaseUrl === null) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
          'This payment route cannot open an attempt right now.',
          { reason: 'ENDPOINT_MISSING' },
        );
      }
      const tonPaysV2 =
        input.provider === 'TONPAYS_V2'
          ? await this.tonPaysV2Attempt(scope, actor.surface, input.gateway, tx)
          : undefined;
      let providerOrderId = adapter.newOrderId({ paymentCode: payment.code });
      let providerUserId: string | null = null;
      if (descriptor.numericIdentity) {
        for (let draws = 1; ; draws += 1) {
          if (
            !(await this.deps.gatewayInvoices.providerOrderIdTaken(
              input.provider,
              providerOrderId,
              tx,
            ))
          ) {
            break;
          }
          if (draws >= NUMERIC_ORDER_ID_DRAWS) {
            throw errors.conflict(
              COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
              'This payment route cannot open an attempt right now.',
              { reason: 'ORDER_ID_UNAVAILABLE' },
            );
          }
          providerOrderId = adapter.newOrderId({ paymentCode: payment.code });
        }
        const drawCustomer = adapter.newCustomerNumber?.bind(adapter);
        providerUserId =
          tonPaysV2 !== undefined && !isCustomWeb(tonPaysV2)
            ? await this.telegramPayerOf(scope, input.customerId, tx)
            : drawCustomer === undefined
              ? null
              : await this.deps.gatewayInvoices.customerNumberFor(
                  scope,
                  input.provider,
                  input.customerId,
                  drawCustomer,
                  input.now,
                  tx,
                );
        if (providerUserId === null) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_UNAVAILABLE,
            'This payment route cannot open an attempt right now.',
            { reason: 'CUSTOMER_NUMBER_UNAVAILABLE' },
          );
        }
      }
      invoice = await this.deps.gatewayInvoices.open(
        scope,
        {
          paymentId: payment.id,
          provider: input.provider,
          providerOrderId,
          providerUserId,
          providerUnit: adapter.unit,
          sentAmount,
          conversionRateMinor,
          conversionPolicy: conversion.policy,
          fx,
          botInstanceId,
          // Round 10 C1: the bridge every inquiry of this attempt will ask, frozen here.
          endpointBaseUrl: descriptor.operatorEndpoint ? input.endpointBaseUrl : null,
          paymentLink: input.paymentLink,
          ...(tonPaysV2 === undefined ? {} : { tonPaysV2 }),
          now: input.now,
        },
        tx,
      );
    }
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: GATEWAY_REQUEST_ACTION,
        entityType: 'Payment',
        entityId: payment.id,
        before: null,
        after: {
          orderId: payment.orderId,
          method: payment.method,
          state: payment.state,
          amountMinor: payment.amount.amountMinor.toString(),
          currency: payment.amount.currency,
          reference: payment.reference,
          gatewayProvider: input.provider,
          providerOrderId: invoice.providerOrderId,
          expiresAt: payment.expiresAt?.toISOString() ?? null,
          topupCashbackPercent: payment.topupCashbackPercent,
          customerFeeBasisPoints: payment.customerFee?.basisPoints ?? null,
          customerFeeMinor: payment.customerFee?.fee.amountMinor.toString() ?? null,
          payableMinor: payment.customerFee?.payable.amountMinor.toString() ?? null,
          providerUnit: invoice.providerUnit,
          providerAmount: invoice.sentAmount.toString(),
          conversionRateMinor: invoice.conversionRateMinor?.toString() ?? null,
          // Package FX: the policy and, for the central rate, the quote and ratio it used.
          conversionPolicy: invoice.conversionPolicy,
          fxQuoteId: invoice.fx?.quoteId ?? null,
          fxSource: invoice.fx?.source ?? null,
          fxRate:
            invoice.fx === null
              ? null
              : `${invoice.fx.rate.mantissa.toString()}e-${String(invoice.fx.rate.scale)}`,
          fxUnitRatio:
            invoice.fx === null
              ? null
              : `${invoice.fx.unitRatio.mantissa.toString()}e-${String(invoice.fx.unitRatio.scale)}`,
          reissued: open !== null,
        },
        result: 'SUCCESS',
      },
      tx,
    );
    await rememberOnce(
      this.deps.idempotency,
      scope,
      CUSTOMER_NAMESPACE,
      input.idempotencyKey,
      input.requestHash,
      { paymentId: payment.id },
      tx,
    );
    return { payment, invoice, reissued: open !== null };
  }

  /** The attempt an identical earlier request produced, or null. */
  private async replayedAttempt(
    scope: TenantContext,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<GatewayAttempt | null> {
    const found = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      CUSTOMER_NAMESPACE,
      idempotencyKey,
      requestHash,
    );
    if (found === null) return null;
    const paymentId = found.result.paymentId as PaymentId;
    const [payment, invoice] = await Promise.all([
      this.deps.repository.findById(scope, paymentId),
      this.deps.gatewayInvoices.findByPayment(scope, paymentId),
    ]);
    if (payment === null || invoice === null) return null;
    return { payment, invoice, reissued: true };
  }

  /**
   * Confirm the payment, check the guard, settle the order. In that order, once.
   *
   * The ONE place `SETTLE` is taken, so there is one place to read to know what a paid
   * order means. The guard runs on the CONFIRMED payment and the re-read order rather
   * than on what the caller believed: `settlementIsFunded` is an assertion about two
   * rows, and letting it run on values a caller assembled would make it an assertion
   * about a caller.
   */
  private async confirmAndSettle(
    scope: TenantContext,
    actor: ActorContext,
    tx: TransactionScope,
    payment: PaymentRecord,
    order: OrderRecord,
    confirmation: SettlementConfirmation,
    now: Date,
    /**
     * The audit ACTION, supplied by the caller rather than fixed here.
     *
     * One command must not be split across two action names. `settleFromWallet` audits
     * its refusals as `payment.wallet_settle`, so its success has to say the same thing
     * — and a wallet settlement is a different act from an operator approving a
     * transfer, so they must not share a name either. Phase 4B has the identical defect
     * on record as M36: the pre-replay denial wrote `order.create` while success wrote
     * `order.draft_create`, and the rows that went missing were exactly the refusals.
     */
    action: string,
    remember?: {
      readonly idempotencyKey: string;
      readonly requestHash: string;
      readonly namespace: 'WEB' | 'TELEGRAM' | 'SCHEDULER';
    },
    /** As `confirmAndCredit`'s: `UNKNOWN` only for a reconciliation (§9.6.4). */
    from: 'PENDING' | 'UNKNOWN' = 'PENDING',
  ): Promise<{
    readonly payment: PaymentRecord;
    readonly order: OrderRecord;
    /** R12 F1: the other open link attempts this settlement closed (none on a replay). */
    readonly closedSiblings?: readonly PaymentId[];
  }> {
    const moved =
      from === 'UNKNOWN'
        ? await this.deps.repository.reconcileConfirm(scope, payment.id, confirmation, now, tx)
        : await this.deps.repository.confirm(scope, payment.id, confirmation, now, tx);
    if (!moved) {
      /*
       * Somebody else moved the row out of PENDING first, and `confirmAndCredit` states
       * the rule this shares: WHICH way decides whether this is a success.
       *
       * Another confirmation is the idempotent case and its row is returned. A rejection,
       * a cancellation or the expiry sweep is not — and reporting one of those as a
       * settlement is worse here than on the top-up path, because the reply also names an
       * order the operator is then told is paid for.
       */
      const current = await this.deps.repository.findById(scope, payment.id, tx);
      if (current === null) {
        throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
      }
      if (current.state !== 'CONFIRMED') {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID,
          'This payment was already resolved another way and cannot be confirmed.',
          { state: current.state },
        );
      }
      const settled = await this.deps.orders.findById(scope, order.id, tx);
      return { payment: current, order: settled ?? order };
    }

    const confirmed = await this.deps.repository.findById(scope, payment.id, tx);
    if (confirmed === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.PAYMENT_NOT_FOUND, 'Unknown payment.');
    }

    const refusal = settlementRefusal(order, confirmed);
    if (refusal !== null) {
      /*
       * The guard refused, so the WHOLE transaction rolls back — the confirmation and
       * the debit with it.
       *
       * That is the only honest outcome: a confirmed payment that funds nothing is a
       * customer's money recorded as having bought something it did not buy. Throwing
       * here is what makes "money moved but the order did not" unrepresentable.
       */
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SETTLEMENT_NOT_FUNDED,
        'This payment does not fund that order.',
        { reason: refusal },
      );
    }

    /*
     * `payments_confirmed_check` makes this true — `(state = 'CONFIRMED') =
     * (confirmed_at IS NOT NULL AND evidence_kind IS NOT NULL)` — and the guard above
     * has already established the state. Restated here because the TYPE cannot see a
     * database constraint, and the honest way to narrow it is a check that would fire
     * if the constraint were ever dropped, rather than a cast that would not.
     */
    if (confirmed.evidenceKind === null) {
      throw new Error(`payment ${confirmed.id} is CONFIRMED with no evidence kind.`);
    }

    /*
     * CAN this order be fulfilled — asked before the state is chosen, because the
     * answer chooses it.
     *
     * `SETTLE` and `SETTLE_UNFULFILLED` are different edges and there is no path from
     * `PAID` back, so discovering the answer after the transition would mean either a
     * backwards edge or a settled order with no service and nothing saying so. The
     * call also performs the slot handover under the panel's lock, which is why it
     * cannot simply be a read.
     *
     * Only for purposes that need a NEW service. A renewal acts on a service that
     * already exists and consumes no slot; `planCommercialAction` below is its path.
     */
    /*
     * The ORDER's lock, before `prepareFulfilment`/`prepareCommercialSettlement`
     * reach for the panel and the reservation below.
     *
     * `order → panel → reservation` is the canonical order of this domain, and
     * settlement is the second of the two places that used to take the order last —
     * `OrderService.confirm` is the other. Cancellation and the expiry sweep take
     * the order first and the reservation second, so a settlement holding the
     * reservation and waiting for the order closed a cycle: PostgreSQL aborted one
     * side with `40P01`, and a customer's purchase failed with a serialization error
     * rather than losing cleanly to their own cancellation. Found by the Codex review
     * of this branch; `tests/integration/lock-order.test.ts` reproduces it with real
     * code on both sides and passes only with this line.
     *
     * After the payment's own confirm above, which is deliberate: cancellation
     * withdraws pending payments before it touches the order, so payment-then-order
     * is the sequence both already share.
     */
    await this.deps.orders.lock(scope, order.id, tx);

    /*
     * And the CUSTOMER before the panel, which `settleFromWallet` already does.
     *
     * This path can credit the wallet — the automatic refund below does, through
     * `RefundService.creditWallet`, which locks the customer as every write to that
     * ledger must. But it reached that lock only AFTER `prepareFulfilment` had taken
     * the panel's row, so the two settlement paths took `customer -> panel` and
     * `panel -> customer` respectively: a cycle, aborted by PostgreSQL with `40P01`,
     * and `DrizzleUnitOfWork` has no retry, so one customer's payment request fails
     * outright instead of producing either its settlement or its refund. Found by
     * Codex; the same shape as the `order -> panel -> reservation` cycle above.
     *
     * Taken unconditionally rather than only on the refunding branch, because which
     * branch runs is not known until `prepareFulfilment` has already answered — and
     * by then the panel is held. A lock taken and not needed costs one row lock on a
     * customer this transaction is already about to write against.
     *
     * The canonical order is now `order -> customer -> panel -> reservation`.
     */
    if (!(await this.deps.wallet.lockCustomer(scope, order.customerId, tx))) {
      throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
    }

    if (this.deps.settleDigital !== undefined) {
      return this.settleDigitalOrder(
        this.deps.settleDigital,
        scope,
        actor,
        tx,
        { before: payment.state, payment: confirmed, order, now, action },
        remember,
      );
    }

    const createsNewService = orderPurposeCreatesNewService(order.purpose);
    /*
     * Whether money that has already moved is at stake, decided from the EVIDENCE
     * rather than from the caller.
     *
     * `WALLET_DEBIT` is written in this transaction and dies with it, so a refusal
     * costs the customer nothing and keeps the stricter rule: an installation that
     * cannot deliver does not take the money in the first place. Refunding a debit
     * this transaction is about to roll back would be a credit for money that never
     * left, so the wallet lane refuses and never refunds.
     *
     * `OPERATOR_REVIEW` is a bank transfer that arrived days ago — throwing cannot
     * un-receive it, and the refusal it used to produce left the payment PENDING,
     * which is neither confirmable nor refundable (Codex C4 on PR #50). So the
     * transfer is confirmed and the money goes straight back to the wallet.
     */
    const onIneligible = payment.method === 'WALLET' ? 'REFUSE' : 'REFUND';
    /*
     * BOTH branches ask, and that is Codex M1.
     *
     * A commercial order creates no service and consumes no slot, which is true and
     * was the wrong conclusion: `planCommercialAction` has three refusals of its own —
     * the service left a legal state, the panel stopped being operable, another action
     * is outstanding — and every one of them can become true between a customer's
     * confirmation and an operator's review of their transfer. Skipping the question
     * here meant the throw happened LATER, inside the same transaction, which rolled
     * the settlement back and left the arrived money as a `PENDING` payment. The exact
     * condition C4 exists to prevent, on the branch C4 carved out.
     */
    const fulfilment = createsNewService
      ? await this.deps.provisioning.prepareFulfilment(scope, order, tx, onIneligible)
      : await this.prepareCommercialSettlement(scope, order, tx, onIneligible);

    const undeliverable = fulfilment.outcome === 'UNFULFILLABLE';
    /*
     * The order moving out of `AWAITING_PAYMENT`, to one of the two places it can go.
     *
     * Both edges are conditional on `AWAITING_PAYMENT`, and the failure of either
     * means the same thing: somebody moved the order between the read and this
     * UPDATE. A confirmed payment against an order that is no longer awaiting one is
     * exactly what `settlementIsFunded` exists to refuse, so it rolls back with the
     * refusal the guard would have given had it seen the newer row.
     *
     * `REFUND` reaches `REFUNDED` WITHOUT passing through `PAID`, which `ORDER_MACHINE`
     * states the reason for: `PAID` is the state the provisioner claims work from, and
     * an order that momentarily wore it would be one a provisioner could pick up while
     * this transaction is in the middle of giving the money back.
     */
    const changed = undeliverable
      ? await this.deps.undeliverable.refund(
          scope,
          actor,
          {
            order,
            from: 'AWAITING_PAYMENT',
            payment: confirmed,
            reason: fulfilment.reason,
            now,
          },
          tx,
        )
      : await this.settleOrder(scope, order.id, now, tx);
    if (!changed) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.SETTLEMENT_NOT_FUNDED,
        'That order is no longer awaiting payment.',
        { reason: 'ORDER_NOT_AWAITING_PAYMENT' },
      );
    }

    /*
     * R12 F1: the order can take no more money, so the OTHER open link-invoice attempts for it
     * (a second provider the customer also opened) are closed in this transaction — their
     * screens stop offering a payable link and none is handed back as an open attempt. A
     * provider may still accept money on such a link until its own deadline; the lane keeps
     * asking until then, and anything it confirms is returned to the wallet.
     */
    const closedSiblings = await this.deps.repository.closeOpenGatewaySiblings(
      scope,
      { orderId: order.id, exceptPaymentId: confirmed.id, providers: LINK_INQUIRY_PROVIDERS },
      now,
      tx,
    );
    for (const siblingId of closedSiblings) {
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: 'payment.withdraw',
          entityType: 'Payment',
          entityId: siblingId,
          before: { state: 'PENDING' },
          after: {
            state: 'CANCELLED',
            orderId: order.id,
            // Why this installation closed it: another payment settled the order.
            withdrawnBy: 'ORDER_SETTLED',
            settledByPaymentId: confirmed.id,
          },
          result: 'SUCCESS',
        },
        tx,
      );
    }

    const settled = await this.deps.orders.findById(scope, order.id, tx);
    if (settled === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
    }

    /*
     * THE WORK, BEFORE THE EVENTS THAT ANNOUNCE IT.
     *
     * This block used to sit after the audit record and both outbox writes, and that
     * ordering was load-bearing in the wrong direction: the commercial arm can still
     * discover, on its second ask, that the order cannot be delivered after all — and
     * an `OrderSettled` already written is a promise to every consumer that a service
     * is coming. Planning first means the refund below happens before anything has
     * said otherwise, and `OrderSettled` is emitted only by a settlement that really
     * produced work.
     */
    let lateRefund = false;
    /*
     * What the customer just bought, recorded in THIS transaction — and WHICH of the two
     * it was, read off the order rather than guessed.
     *
     * Here rather than in a handler on `OrderSettled`, and that placement is the
     * exactly-once rule rather than a convenience. An order settles once, atomically, so
     * a row written inside the same transaction makes "one settled order produces at
     * most one effect" a consequence of `ORDER_MACHINE` plus a unique index. A handler
     * would make it depend on the handler being idempotent, which is strictly weaker for
     * no benefit — and on a replay that missed the outbox, no position at all.
     *
     * ## The branch, and why it exists
     *
     * This call used to be unconditional, and that was the defect Phase 4F opened by
     * naming: a renewal is a NEW order against the SAME service, so routed through
     * `planForSettledOrder` it would have created a SECOND provider account the customer
     * did not buy and would be billed for once while occupying twice.
     * `services_tenant_order_key` does not catch it — the index is unique on
     * `(tenant_id, order_id)` and a renewal has its own order id.
     *
     * The discriminator is `orders.purpose`, a column, rather than "does a service
     * already exist for this customer" — inference would make the settlement path depend
     * on the order things happen to be read in, and a column makes it a decision
     * somebody made. `orderPurposeTargetsExistingService` is the contract's own predicate, derived
     * by exclusion, so a purpose added without a thought lands on the side that does NOT
     * provision.
     *
     * Nothing on either branch contacts a provider. Rows are written and the
     * `provisioner` role picks the work up afterwards, outside every transaction.
     */
    if (undeliverable) {
      /*
       * Nothing. The refund already happened, above, in this same transaction — the
       * order is `REFUNDED`, the slot is back, the ledger has the credit and the
       * customer has been told.
       *
       * No service row and no operation, which is the point: there is no state in
       * which this installation owes a service it has been paid for, so there is
       * nothing here for a later lane to pick up.
       */
    } else if (orderPurposeTargetsExistingService(settled.purpose)) {
      const action = await this.deps.commercialActions.findByOrderId(scope, settled.id, tx);
      if (action === null) {
        /*
         * A commercial order with no invoice line.
         *
         * Unreachable — both rows are written in the same transaction by
         * `CommercialActionService.draft`, and `service_commercial_actions_order_key`
         * makes there be exactly one. Throwing rolls the settlement back, which is the
         * only honest outcome: the money has moved in this transaction and there is
         * nothing to say what it bought.
         */
        throw new Error(
          `order ${settled.id} is ${settled.purpose} and carries no commercial action`,
        );
      }
      /*
       * The SECOND ask, and the one that can disagree with the first.
       *
       * `onIneligible` is the caller's, not this method's: under READ COMMITTED
       * this read takes a fresh snapshot, so a settlement for another order on the
       * same service that committed between the two asks is invisible to the first
       * and visible to this one. It used to throw, unwinding a transaction that had
       * already confirmed an arrived bank transfer and leaving the money as a
       * `PENDING` payment — Codex's `STRAND` finding on PR #50, which outlived the
       * design it was raised against.
       */
      const planned = await this.deps.provisioning.planCommercialAction(
        scope,
        actor,
        settled,
        {
          serviceId: action.serviceId,
          kind: action.kind,
          purchasedTrafficBytes: action.purchasedTrafficBytes,
          purchasedDurationDays: action.purchasedDurationDays,
          purchasedDeviceCount: action.purchasedDeviceCount,
        },
        now,
        tx,
        onIneligible,
      );
      if (planned.outcome === 'UNFULFILLABLE') {
        /*
         * From `PAID` this time, not from `AWAITING_PAYMENT`: the order reached
         * `PAID` a few statements ago because the first ask said it could be
         * delivered. This is the same late-discovery path the provisioner takes when
         * a panel refuses an operation it accepted the order for, and it is the same
         * collaborator, so there is one credit path rather than two.
         *
         * `false` means somebody else moved the order between the settle and this,
         * which `changed` below refuses for exactly the same reason the first
         * transition does.
         */
        lateRefund = await this.deps.undeliverable.refund(
          scope,
          actor,
          { order: settled, from: 'PAID', payment: confirmed, reason: planned.reason, now },
          tx,
        );
        if (!lateRefund) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.SETTLEMENT_NOT_FUNDED,
            'That order is no longer awaiting payment.',
            { reason: 'ORDER_NOT_AWAITING_PAYMENT' },
          );
        }
      }
    } else {
      await this.deps.provisioning.planForSettledOrder(scope, actor, settled, now, tx);
    }

    /*
     * The order as it ACTUALLY ended, which after a late refund is not `settled`.
     *
     * `settled` was read when the order reached `PAID`, and the commercial arm may
     * have moved it to `REFUNDED` since. The audit record and this method's return
     * value are both read by somebody deciding what happened, so both have to carry
     * the state the transaction is about to commit rather than the one it passed
     * through.
     */
    const outcome = lateRefund
      ? ((await this.deps.orders.findById(scope, order.id, tx)) ?? settled)
      : settled;

    await this.deps.audit.record(
      scope,
      actor,
      {
        action,
        entityType: 'Payment',
        entityId: confirmed.id,
        before: { state: payment.state },
        after: {
          state: confirmed.state,
          evidenceKind: confirmed.evidenceKind,
          orderId: outcome.id,
          orderState: outcome.state,
          amountMinor: confirmed.amount.amountMinor.toString(),
          currency: confirmed.amount.currency,
        },
        result: 'SUCCESS',
      },
      tx,
    );

    await this.deps.outbox.write(tx, actor, {
      eventType: 'PaymentConfirmed',
      aggregateType: 'Payment',
      aggregateId: confirmed.id,
      payload: {
        customerId: confirmed.customerId,
        orderId: confirmed.orderId,
        method: confirmed.method,
        evidenceKind: confirmed.evidenceKind,
        amountMinor: confirmed.amount.amountMinor.toString(),
        currency: confirmed.amount.currency,
      },
    });

    /*
     * `OrderSettled` is what a consumer acts on when a service is coming, so an order
     * that produced none must not emit it: the two are different facts and a flag on
     * one event would be read by exactly the handlers that should not have run. The
     * refunded order's own event is `OrderRefunded`, written by
     * `UndeliverableOrderRefunder` in this same transaction.
     */
    if (!undeliverable && !lateRefund) {
      await this.deps.costs?.orderSettled(scope, settled.id, now, tx);
      await this.deps.attribution?.orderSettled(scope, settled.id, now, tx);
      const progressionDeferred = await this.deps.resellerTiers?.orderSettled(
        scope,
        settled,
        now,
        tx,
      );
      await this.deps.outbox.write(tx, actor, {
        eventType: 'OrderSettled',
        aggregateType: 'Order',
        aggregateId: settled.id,
        payload: {
          customerId: settled.customerId,
          // Required by the frozen event, and it is always present: an order settles
          // only through a confirmed payment, which is what `settlementIsFunded` says.
          paymentId: confirmed.id,
          totalMinor: settled.totals.total.amountMinor.toString(),
          currency: settled.totals.currency,
          ...(progressionDeferred === true ? { resellerTierProgressionDeferred: true } : {}),
        },
      });
    }

    if (remember !== undefined) {
      await rememberOnce(
        this.deps.idempotency,
        scope,
        remember.namespace,
        remember.idempotencyKey,
        remember.requestHash,
        { paymentId: confirmed.id },
        tx,
      );
    }

    return { payment: confirmed, order: outcome, closedSiblings };
  }

  /** The tail of `confirmAndSettle` for the digital shop's instance. */
  private async settleDigitalOrder(
    settle: SettleDigitalOrder,
    scope: TenantContext,
    actor: ActorContext,
    tx: TransactionScope,
    input: {
      readonly before: string;
      readonly payment: PaymentRecord;
      readonly order: OrderRecord;
      readonly now: Date;
      readonly action: string;
    },
    remember:
      | {
          readonly idempotencyKey: string;
          readonly requestHash: string;
          readonly namespace: 'WEB' | 'TELEGRAM' | 'SCHEDULER';
        }
      | undefined,
  ): Promise<{
    readonly payment: PaymentRecord;
    readonly order: OrderRecord;
    readonly closedSiblings: readonly PaymentId[];
  }> {
    const { payment, order, now } = input;
    await settle(scope, actor, { payment, order, now }, tx);
    const closedSiblings = await this.deps.repository.closeOpenGatewaySiblings(
      scope,
      { orderId: order.id, exceptPaymentId: payment.id, providers: LINK_INQUIRY_PROVIDERS },
      now,
      tx,
    );
    for (const siblingId of closedSiblings) {
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: 'payment.withdraw',
          entityType: 'Payment',
          entityId: siblingId,
          before: { state: 'PENDING' },
          after: {
            state: 'CANCELLED',
            orderId: order.id,
            withdrawnBy: 'ORDER_SETTLED',
            settledByPaymentId: payment.id,
          },
          result: 'SUCCESS',
        },
        tx,
      );
    }
    await this.deps.audit.record(
      scope,
      actor,
      {
        action: input.action,
        entityType: 'Payment',
        entityId: payment.id,
        before: { state: input.before },
        after: {
          state: payment.state,
          evidenceKind: payment.evidenceKind,
          orderId: order.id,
          businessDomain: 'DIGITAL',
          amountMinor: payment.amount.amountMinor.toString(),
          currency: payment.amount.currency,
        },
        result: 'SUCCESS',
      },
      tx,
    );
    if (remember !== undefined) {
      await rememberOnce(
        this.deps.idempotency,
        scope,
        remember.namespace,
        remember.idempotencyKey,
        remember.requestHash,
        { paymentId: payment.id },
        tx,
      );
    }
    const settled = (await this.deps.orders.findById(scope, order.id, tx)) ?? order;
    return { payment, order: settled, closedSiblings };
  }

  /**
   * `AWAITING_PAYMENT -> PAID`. False when somebody else moved the order first.
   *
   * A method rather than four lines inline, so the deliverable branch and the
   * refunded one read as the two symmetric halves they are — one call each, both
   * conditional on `AWAITING_PAYMENT`, both answering the same boolean. Inline, the
   * refunded branch was five lines and the settled one twenty, and the asymmetry
   * read as a difference in kind.
   */
  private async settleOrder(
    scope: TenantContext,
    orderId: OrderId,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const to = nextState(ORDER_MACHINE, 'AWAITING_PAYMENT', 'SETTLE');
    /* istanbul ignore next -- the edge is frozen; this is the assertion that says so. */
    if (to === null) {
      throw new Error('ORDER_MACHINE no longer allows SETTLE from AWAITING_PAYMENT.');
    }
    return this.deps.orders.transition(
      scope,
      orderId,
      'AWAITING_PAYMENT',
      to,
      { settledAt: now },
      now,
      tx,
    );
  }

  /**
   * The order this command is about, re-read and validated INSIDE the transaction.
   *
   * Three checks, and the order of the first two matters: another customer's order is
   * UNKNOWN rather than FORBIDDEN, because a distinct refusal would answer "does order
   * X exist" for anybody willing to guess ids — the rule `OrderService.confirm` states,
   * applied where money is at stake.
   */
  private async orderAwaitingPayment(
    scope: TenantContext,
    orderId: OrderId,
    customerId: UserId,
    tx: TransactionScope,
    now: Date,
    /*
     * Whether the order's own deadline refuses this caller, spelled out at every call
     * site rather than inferred.
     *
     * A CUSTOMER may not start paying for an order whose stated deadline has passed.
     * An OPERATOR confirming a transfer that already arrived is the opposite case:
     * the money is in the bank, and refusing the confirmation because the deadline
     * lapsed while the receipt sat in the queue would strand it — 4C has no refund
     * path, which is what OQ-4C-02 is about. So the operator lane is allowed to be
     * late, deliberately and by name.
     */
    deadline: 'REFUSE_AFTER_DEADLINE' | 'OPERATOR_MAY_CONFIRM_LATE',
    /** Read by a caller that withdraws payments before this check (`settleFromWallet`). */
    paymentLiveBefore?: boolean,
    allowsZero = false,
  ): Promise<OrderRecord> {
    const order = await this.deps.orders.findById(scope, orderId, tx);
    if (order === null || order.customerId !== customerId) {
      throw errors.notFound(COMMERCE_ERROR_CODES.ORDER_NOT_FOUND, 'Unknown order.');
    }
    if (
      order.state !== 'AWAITING_PAYMENT' ||
      (!allowsZero && order.totals.total.amountMinor === 0n)
    ) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.ORDER_STATE_INVALID,
        'That order is not awaiting payment.',
      );
    }
    /*
     * The deadline the CUSTOMER was shown, enforced where the money moves.
     *
     * `bot.order.awaiting_payment` renders «اعتبار تا: {expiresAt}» and 4C attaches the
     * two pay buttons to that same message. Those buttons live in the chat for ever, so
     * without this the sentence is false: a tap weeks later settled the order at a price
     * quoted with an expiry the customer had been told, and on the manual rail it
     * printed bank instructions for an order whose own `expires_at` was long past.
     *
     * The comparison is `>=` and against the ORDER's own column, which is the value the
     * customer read — not a second window invented here. `OrderService.confirm` refuses
     * a stale DRAFT the same way one state earlier; this is the same rule at the state
     * where it had been missing.
     *
     * This does NOT move the order to `EXPIRED` — nothing sweeps, which is the half of
     * OQ-4C-01 that stays open. Refusing is what 4C can do without inventing a window.
     */
    if (
      deadline === 'REFUSE_AFTER_DEADLINE' &&
      order.expiresAt !== null &&
      now.getTime() >= order.expiresAt.getTime()
    ) {
      /*
       * R12 F3 (lead review, OQ-R11-A11-04): past the deadline only because a payment of it is
       * still LIVE (the sweep's own states) — say so, so no surface answers "order again" to a
       * customer whose money may already be on its way. A fact for the caller, never a reason
       * to accept the payment.
       */
      const live =
        paymentLiveBefore ?? (await this.deps.orders.livePaymentOf(scope, order.id, tx)) !== null;
      throw errors.conflict(
        COMMERCE_ERROR_CODES.ORDER_EXPIRED,
        'The time allowed to pay for that order has passed.',
        live ? { paymentLive: true } : undefined,
      );
    }
    return order;
  }

  /**
   * A BLOCKED customer moves no money, checked INSIDE the committing transaction.
   *
   * `OrderService.assertCustomerMayOrder` is the same rule at order creation, and this
   * is the half that was missing: a block stopped a customer placing new orders while
   * leaving them free to spend their balance on orders they already had. A surface
   * checks on arrival and an operator can block in between, which is why the check
   * belongs here rather than at the surface.
   *
   * Only the two CUSTOMER-initiated paths call it. An operator confirming a transfer
   * that already arrived is a different act by a different actor, and refusing it would
   * strand real money with no refund path in this release — see OQ-4C-02.
   */
  private async assertCustomerMayPay(
    scope: TenantContext,
    customerId: UserId,
    tx: TransactionScope,
  ): Promise<void> {
    const customer = await this.deps.customers.findById(scope, customerId, tx);
    if (customer === null) {
      throw errors.notFound(COMMERCE_ERROR_CODES.CUSTOMER_NOT_FOUND, 'Unknown customer.');
    }
    if (customer.status === 'BLOCKED') {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.CUSTOMER_BLOCKED,
        'This account cannot pay for orders.',
      );
    }
  }

  private async orderOf(
    scope: TenantContext,
    payment: PaymentRecord,
    tx?: TransactionScope,
  ): Promise<OrderRecord | null> {
    if (payment.orderId === null) return null;
    return this.deps.orders.findById(scope, payment.orderId, tx);
  }

  /**
   * A rail this installation can actually perform, or a refusal.
   *
   * `GATEWAY` is refused and NOT simulated. There is no adapter, and a fake one would
   * be the Marzban descriptor defect with money attached — a product advertising an
   * operation no code can perform.
   */
  private assertMethodAvailable(method: PaymentMethod): void {
    if (!SELF_CONTAINED_PAYMENT_METHODS.includes(method)) {
      throw errors.preconditionFailed(
        COMMERCE_ERROR_CODES.PAYMENT_METHOD_UNAVAILABLE,
        'This installation cannot take a payment that way.',
      );
    }
  }

  /** The committed result of an identical earlier command, or null. */
  private async replayed(
    scope: TenantContext,
    namespace: 'WEB' | 'TELEGRAM' | 'SCHEDULER',
    idempotencyKey: string,
    requestHash: string,
  ): Promise<{ readonly payment: PaymentRecord; readonly order: OrderRecord } | null> {
    const found = await this.deps.idempotency.find<{ paymentId: string }>(
      scope,
      namespace,
      idempotencyKey,
      requestHash,
    );
    if (found === null) return null;
    const payment = await this.deps.repository.findById(scope, found.result.paymentId as PaymentId);
    if (payment === null) return null;
    const order = await this.orderOf(scope, payment);
    if (order === null) return null;
    return { payment, order };
  }

  /**
   * A payment's reference, DERIVED from the idempotency key and never generated.
   *
   * The role suffix is what lets ONE command produce a payment and a ledger entry
   * without their references colliding, and lets a retry recompute both. `operation.ts`
   * states the property: the same key yields the same id in any process, after any
   * restart, with no lookup.
   */
  private referenceFor(idempotencyKey: string, role: string): string {
    return `${this.deps.operationId(idempotencyKey)}:${role}`;
  }

  /** Charges the permission before the replay, and audits the refusal. */
  private async authorize(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    denial: { action: string; entityType: string; entityId: string | null },
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      await recordMutationDenial(this.mutationDeps(), scope, actor, permission, denial, error);
      throw error;
    }
  }

  private async assertScopeActive(scope: TenantContext, tx: TransactionScope): Promise<void> {
    if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
      throw errors.conflict(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'This installation has stopped accepting work.',
      );
    }
  }

  private mutationDeps() {
    return {
      uow: this.deps.uow,
      guard: this.deps.guard,
      audit: this.deps.audit,
      opsLog: this.deps.opsLog,
      sessions: this.deps.sessions,
      clock: this.deps.clock,
    };
  }

  /** The configured payment window, read inside the transaction that uses it. */
  private async paymentWindowMinutes(scope: TenantContext, tx: TransactionScope): Promise<number> {
    return this.deps.settings.valueOf<number>(scope, 'sales.payment_window_minutes', tx);
  }

  private orderId(candidate: string): OrderId {
    const parsed = orderIdSchema.safeParse(candidate);
    if (!parsed.success) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That is not an order id.',
      );
    }
    return parsed.data;
  }

  private paymentId(candidate: string): PaymentId {
    const parsed = paymentIdSchema.safeParse(candidate);
    if (!parsed.success) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'That is not a payment id.',
      );
    }
    return parsed.data;
  }
}

/**
 * A descriptor names its settings as strings (the contract cannot import the registry
 * without a cycle); the registry is what says whether the name exists. A descriptor
 * naming a key the registry does not declare is a programming error, not a refusal.
 */
function settingKeyOf(name: string): SettingKey {
  if (!isSettingKey(name))
    throw new Error(`A gateway descriptor names an unknown setting: ${name}`);
  return name;
}

/**
 * What a `CENTRAL_FX` attempt snapshots onto its invoice (package FX): the quote as it
 * was read and its state at this moment, the ratio, and the exact effective figure per
 * provider unit. Null for any other policy. The quote's state is one of the two usable
 * ones by construction — `resolveConversion` refused anything else.
 */
function fxSnapshotOf(conversion: ResolvedConversion): GatewayInvoiceFxSnapshot | null {
  if (conversion.policy !== 'CENTRAL_FX') return null;
  const { quote, unitRatio } = conversion;
  if (quote.state === 'UNAVAILABLE')
    throw new Error('an unavailable quote cannot price an attempt');
  const effectiveRate = effectiveMinorPerUnit(quote.rate, unitRatio);
  if (effectiveRate === null) throw new Error('a positive quote and ratio have an effective rate');
  return {
    quoteId: quote.quoteId,
    source: quote.source,
    baseAsset: quote.baseAsset,
    quoteCurrency: quote.quoteCurrency,
    rate: quote.rate,
    sourceAt: quote.sourceAt,
    fetchedAt: quote.fetchedAt,
    quoteState: quote.state,
    policyVersion: quote.policyVersion,
    unitRatio,
    effectiveRate,
  };
}
