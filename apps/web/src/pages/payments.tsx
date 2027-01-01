import { TetraPayProductionStatus, TetraPaySettlementFacts } from './tetrapay-console';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { keepPageWhileTurning } from '../ui/paging';
import {
  COMMERCE_ERROR_CODES,
  PAYMENT_GATEWAY_PROVIDERS,
  PAYMENT_METHODS,
  PAYMENT_OPS_QUEUES,
  formatBasisPointsPercent,
  PAYMENT_STATES,
  RECEIPT_DISPOSITIONS,
  type RefundChannel,
  type RefundRefusalReason,
  type RefundResponse,
  type RefundState,
  type RefundView,
  type GatewayConversionPolicy,
  paymentAbsenceSchema,
  type PaymentOperation,
  type PaymentMethod,
  type PaymentReceiptView,
  type PaymentState,
  type PaymentSummaryResponse,
  type PaymentDetailResponse,
  type PaymentAttentionResponse,
  type PaymentGatewayProvider,
  type PaymentOpsQueue,
  type ReceiptDisposition,
  type ReportRange,
  type PaymentSituation,
  type PaymentMoneySignal,
  type PaymentCustomerGuidance,
  type PaymentOperatorAction,
  type PaymentSituationView,
  type GatewayRateAuthority,
  type GatewayRateProvenance,
  type GatewayProviderRequestState,
  type TonPaysV2InvoiceDiagnostics,
  paymentTrackingCode,
} from '@nexa/contracts';
import {
  ApiError,
  completeRefund,
  failRefund,
  fetchOrder,
  fetchPayment,
  fetchPaymentAttention,
  fetchPaymentReceipts,
  fetchPaymentReceiptBytes,
  fetchPayments,
  fetchRefunds,
  decideLatePayment,
  reconcilePayment,
  operatePayment,
  reinquirePayment,
  requestRefund,
} from '../api/client';
import {
  formatNumber,
  formatDecimalText,
  formatTimestamp,
  splitBytes,
  timestampForExport,
  formatPercent,
} from '../format';
import { useSubmissionKey } from '../submission-key';
import { mayRequest, queryState, staleAfterError } from '../view-state';
import { t, type WebKey } from '../i18n/web.fa';
import { navigate, setQuery, useLinkHandler, type Route } from '../router';
import { ListFreshness, ListSearchBox, appliedListSearch } from '../ui/list-search';
import { CustomerIdentityLink } from '../ui/customer-identity';
import {
  CopyCodeButton,
  CopyIdButton,
  RecordLink,
  TechnicalIds,
  recordHref,
} from '../ui/record-ref';
import { messageFor } from './settings';
import { PaymentTimelineCard } from './payment-timeline';
import { ReceiptReviewCard } from './payment-receipt-review';
import { ListExportBar, selectColumn, useRowSelection, type ExportColumn } from '../ui/row-export';
import { PageMoreMenu } from '../ui/page-more-menu';
import { AttentionStrip, CardRows, KpiRow } from '../ui/redesign';
import { Modal } from '../ui/overlays';
import { CodeName } from './code-name';
import { queryChipFilter } from './money-filters';
import { SourceBadge } from '../ui/source-badge';
import { ListFilterBar } from '../ui/filter-bar';
import { SavedViewsMenu } from '../ui/saved-views-menu';
import { routeViewRegistration, type SavedViewsRegistration } from '../ui/saved-views';
import {
  LIST_PAGE_SIZE,
  Disclosure,
  Badge,
  Banner,
  Button,
  Card,
  Copyable,
  IdText,
  CursorPager,
  DataTable,
  RowActions,
  Empty,
  Field,
  Checkbox,
  Input,
  KV,
  Ltr,
  Money,
  PageHead,
  StateSwitch,
  useToast,
  useConfirmedClose,
  useUnsavedChanges,
  type Column,
  type Tone,
  Num,
} from '../ui/kit';
import {
  PAYMENT_EVIDENCE_KIND_LABELS,
  PAYMENT_GATEWAY_LABELS,
  PROVIDER_STATUS_LABELS,
  GATEWAY_CREATION_STATE_LABELS,
  GATEWAY_CARD_CHANGE_STATE_LABELS,
  GATEWAY_PROVIDER_REQUEST_STATE_LABELS,
  GATEWAY_RECEIPT_SUBMISSION_STATE_LABELS,
  providerPaidKey,
  PAYMENT_METHOD_LABELS as METHOD_LABELS,
  DISPOSITION_LABELS,
  DISPOSITION_TONES,
  paymentOutcome,
  PAYMENT_STATE_TONES as STATE_TONES,
  PAYMENT_STATE_LABELS as STATE_LABELS,
  TONPAYS_V2_REFUND_LABELS,
} from '../payment-labels';
import { ErrorCodeLabel, ErrorRef } from '../ui/technical-details';
import { useListClearAll } from './commerce-parts';

// Review N8: the vocabulary moved to `payment-labels.ts`; these names stay importable from
// here under their old spelling, so a workstream that reads them from this page still builds.
export { STATE_LABELS, STATE_TONES, METHOD_LABELS };

/**
 * Payments — the money, and where it came from.
 *
 * The one write here is a REFUND. Card-to-card review — approve, reject, or credit to the
 * wallet — is performed in Telegram only (Payment File 02 §10, D3), and this page shows
 * what it decided and never offers to decide it. There is no create, no fail, no cancel
 * and no retry, and each absence is deliberate rather than unfinished. A payment is
 * created by a CUSTOMER choosing how to pay; `payments.retry` is a frozen permission for
 * a gateway that does not ship; and a retry button with nothing behind it is the legacy
 * silent-success pattern.
 *
 * **PAID means the money arrived and nothing else.** Nothing on this page says a
 * service was created, is being prepared or is on its way, because nothing in this
 * release does any of that. The banner at the bottom of the detail says so in words,
 * which is what `planned.tsx` argues for: an operator who confirms a payment and sees
 * no service needs to know that is the design rather than a failure.
 *
 * `UNKNOWN` is rendered as what it is — an ABSENCE of an outcome. `payment.ts` leaves
 * it non-terminal precisely so reconciliation is legal, and the banner tells an operator
 * that it is neither a success nor a failure until somebody establishes which.
 */

/** Package FX: how a gateway invoice's provider figure was derived from the payable. */
const CONVERSION_POLICY_LABELS: Readonly<Record<GatewayConversionPolicy, WebKey>> = {
  SAME_UNIT: 'web.fx_policy_same_unit',
  FIXED_RATE: 'web.fx_policy_fixed_rate',
  CENTRAL_FX: 'web.fx_policy_central_fx',
  FIXED_STARS: 'web.fx_policy_fixed_stars',
};

const REFUND_STATE_LABELS: Readonly<Record<RefundState, WebKey>> = {
  REQUESTED: 'web.refund_state_requested',
  AWAITING_EXTERNAL: 'web.refund_state_awaiting',
  COMPLETED: 'web.refund_state_completed',
  FAILED: 'web.refund_state_failed',
};

/*
 * `AWAITING_EXTERNAL` is `warn` and `FAILED` is neutral, which is the opposite of the
 * payment table's instinct and is correct here. A refund awaiting an external transfer
 * is money somebody still owes and a thing an operator must act on; a FAILED refund is
 * a decision that was cleanly abandoned and released its amount, which is not an
 * error — it is the honest alternative to deleting the row.
 */
const REFUND_STATE_TONES: Readonly<Record<RefundState, Tone>> = {
  REQUESTED: 'warn',
  AWAITING_EXTERNAL: 'warn',
  COMPLETED: 'ok',
  FAILED: 'neutral',
};

/**
 * Roadmap E3 (`docs/refund-audit.md`): why a payment cannot be refunded AT ALL, in the
 * server's own words (`refusalReason`), each with what exists instead. Total over the
 * contract's reasons. There is no control behind any of them: where no domain operation
 * exists, the page says so rather than offering one.
 */
const REFUND_REFUSAL_TEXT: Readonly<Record<RefundRefusalReason, WebKey>> = {
  PAYMENT_NOT_SETTLED: 'web.refund_refusal_not_settled',
  CHANNEL_UNSUPPORTED: 'web.refund_refusal_channel_unsupported',
  TOPUP_CREDITED_TO_WALLET: 'web.refund_refusal_topup',
  CURRENCY_MISMATCH: 'web.refund_refusal_currency',
  DELIVERY_IN_PROGRESS: 'web.refund_refusal_delivery',
};

/** R12 F1 item 3: the purposes whose FULL refund suspends the order's service (the server's list). */
const REFUND_SUSPENDS_PURPOSES: ReadonlySet<string> = new Set([
  'NEW_SERVICE',
  'CUSTOM_SERVICE',
  'RENEW',
]);

const REFUND_CHANNEL_LABELS: Readonly<Record<RefundChannel, WebKey>> = {
  WALLET_CREDIT: 'web.refund_channel_wallet',
  EXTERNAL_MANUAL: 'web.refund_channel_manual',
  PROVIDER: 'web.refund_channel_provider',
};

/**
 * A refund refusal, naming P3's delivery reason when — and only when — the SERVER named
 * it. `REFUND_NOT_PERMITTED` carries its reason as a detail; any other reason keeps the
 * server's own message, which names what to change.
 */
function refundMessageFor(error: unknown): string {
  if (
    error instanceof ApiError &&
    error.code === COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED &&
    error.details?.['reason'] === 'DELIVERY_IN_PROGRESS'
  ) {
    return t('web.refund_delivery_in_progress');
  }
  /*
   * Every other refusal names its reason as a detail too; the server's English sentence is
   * never shown (W6), so the reason's own Persian sentence says what is wrong.
   */
  if (error instanceof ApiError && error.code === COMMERCE_ERROR_CODES.REFUND_NOT_PERMITTED) {
    const reason = error.details?.['reason'];
    if (typeof reason === 'string' && reason in REFUND_REFUSAL_TEXT) {
      return t(REFUND_REFUSAL_TEXT[reason as RefundRefusalReason]);
    }
  }
  return messageFor(error);
}

/**
 * Digits only, as a decimal STRING of minor units.
 *
 * Never parsed to a number: JSON has no bigint and a `number` is the float the money
 * model refuses, silently, above 2^53. Anything that is not digits collapses to `'0'`,
 * which the button below reads as "nothing to submit" — the server's own schema is what
 * refuses a malformed amount, and this only stops the form offering to send one.
 */
function digitsOf(value: string): string {
  const trimmed = value.trim();
  return /^[0-9]{1,19}$/u.test(trimmed) ? trimmed.replace(/^0+(?=[0-9])/u, '') : '0';
}

/**
 * How a card-to-card receipt left review (WP10 follow-up §5), derived by the server.
 *
 * The point is the credited one: a receipt credited to the wallet is FAILED by state, and a
 * state badge alone reads exactly like a rejection. `ok` for the credit because money DID
 * reach the customer; the state badge beside it still says the order was not paid by it.
 */
function DispositionBadge({ value }: { value: ReceiptDisposition | null }) {
  if (value === null) return <Dash />;
  return (
    <Badge tone={DISPOSITION_TONES[value]} outline>
      {t(DISPOSITION_LABELS[value])}
    </Badge>
  );
}

function OutcomeBadge({
  row,
}: {
  row: Pick<PaymentSummaryResponse, 'state' | 'receiptDisposition'>;
}) {
  const outcome = paymentOutcome(row);
  return (
    <Badge tone={outcome.tone} dot>
      {t(outcome.label)}
    </Badge>
  );
}

/**
 * A TonPays Telegram payment whose receipt the provider acknowledged in time
 * (`docs/tonpays-telegram-gateway-audit.md` §9.6): still PENDING, its deadline moved to the
 * end of the 24-hour review. Neither paid nor failed — the badge says only that.
 */
function inProviderReview(row: Pick<PaymentSummaryResponse, 'state' | 'providerReviewUntil'>) {
  return row.state === 'PENDING' && row.providerReviewUntil !== null;
}

function Dash() {
  return <span className="faint">—</span>;
}

/**
 * Who paid, as Telegram knows them: the numeric id, and the username when they have one
 * (Payment File 02 §21). The id is the identity; a username is chosen by the person it
 * names, so it is shown beside the id and never instead of it.
 */
export function TelegramIdentity({
  telegramUserId,
  username,
}: {
  telegramUserId: string | null;
  username: string | null;
}) {
  if (telegramUserId === null) return <Dash />;
  return (
    <span className="nowrap">
      <Ltr>{telegramUserId}</Ltr>
      {username !== null && (
        <>
          {' '}
          <span className="muted small">
            <Ltr>{`@${username}`}</Ltr>
          </span>
        </>
      )}
    </span>
  );
}

/** The route a payment was offered through, by name, or a dash for a wallet settlement. */
const GATEWAY_LABELS = PAYMENT_GATEWAY_LABELS;

function gatewayLabel(provider: PaymentGatewayProvider): string {
  return t(GATEWAY_LABELS[provider]);
}

function GatewayName({ provider }: { provider: string | null }) {
  if (provider === null) return <Dash />;
  if (provider === 'MANUAL_TRANSFER')
    return <>{t('web.payment_gateway_provider_manual_transfer')}</>;
  if (provider === 'TONPAYS_V2') return <>{gatewayLabel(provider)}</>;
  if (provider === 'TONPAYS') return <>{t('web.payment_gateway_provider_tonpays')}</>;
  if (provider === 'TONPAYS_TELEGRAM') {
    return <>{t('web.payment_gateway_provider_tonpays_telegram')}</>;
  }
  if (provider === 'TELEGRAM_STARS') {
    return <>{t('web.payment_gateway_provider_telegram_stars')}</>;
  }
  if (provider === 'NOWPAYMENTS') return <>{t('web.payment_gateway_provider_nowpayments')}</>;
  if (provider === 'CENTRALPAY') return <>{t('web.payment_gateway_provider_centralpay')}</>;
  if (provider === 'TETRAPAY') return <>{t('web.payment_gateway_provider_tetrapay')}</>;
  if (provider === 'RIALIT') return <>{t('web.payment_gateway_provider_rialit')}</>;
  if (provider === 'CUSTOM') return <>{t('web.payment_gateway_provider_custom')}</>;
  return <Ltr>{provider}</Ltr>;
}

// ---------------------------------------------------------------------------
// The situation guide (roadmap E1, `docs/payments-under-review-ux.md`)
// ---------------------------------------------------------------------------

/*
 * Each map is TOTAL over its contract enum, so a situation added to the contract without
 * words here is a compile error rather than a blank cell. The page renders the SERVER's
 * classification (`payment.situation`) and never classifies: no state, receipt or provider
 * status is read here to decide what a payment means.
 */
const SITUATION_LABELS: Readonly<Record<PaymentSituation, WebKey>> = {
  AWAITING_PAYMENT: 'web.payment_situation_awaiting_payment',
  INVOICE_NOT_ISSUED: 'web.payment_situation_invoice_not_issued',
  CUSTOMER_SIGNALLED: 'web.payment_situation_customer_signalled',
  RECEIPT_UNDER_REVIEW: 'web.payment_situation_receipt_under_review',
  PROVIDER_REVIEW: 'web.payment_situation_provider_review',
  OUTCOME_UNKNOWN: 'web.payment_situation_outcome_unknown',
  MISMATCH: 'web.payment_situation_mismatch',
  PARTIAL: 'web.payment_situation_partial',
  LATE_COMPLETION: 'web.payment_situation_late_completion',
  LATE_CREDITED: 'web.payment_situation_late_credited',
  CONFIRMED: 'web.payment_situation_confirmed',
  REFUND_IN_PROGRESS: 'web.payment_situation_refund_in_progress',
  REFUNDED: 'web.payment_situation_refunded',
  CREDITED_TO_WALLET: 'web.payment_situation_credited_to_wallet',
  REJECTED: 'web.payment_situation_rejected',
  FAILED: 'web.payment_situation_failed',
  EXPIRED: 'web.payment_situation_expired',
  CANCELLED: 'web.payment_situation_cancelled',
};

const SITUATION_WHAT: Readonly<Record<PaymentSituation, WebKey>> = {
  AWAITING_PAYMENT: 'web.payment_situation_what_awaiting_payment',
  INVOICE_NOT_ISSUED: 'web.payment_situation_what_invoice_not_issued',
  CUSTOMER_SIGNALLED: 'web.payment_situation_what_customer_signalled',
  RECEIPT_UNDER_REVIEW: 'web.payment_situation_what_receipt_under_review',
  PROVIDER_REVIEW: 'web.payment_situation_what_provider_review',
  OUTCOME_UNKNOWN: 'web.payment_situation_what_outcome_unknown',
  MISMATCH: 'web.payment_situation_what_mismatch',
  PARTIAL: 'web.payment_situation_what_partial',
  LATE_COMPLETION: 'web.payment_situation_what_late_completion',
  LATE_CREDITED: 'web.payment_situation_what_late_credited',
  CONFIRMED: 'web.payment_situation_what_confirmed',
  REFUND_IN_PROGRESS: 'web.payment_situation_what_refund_in_progress',
  REFUNDED: 'web.payment_situation_what_refunded',
  CREDITED_TO_WALLET: 'web.payment_situation_what_credited_to_wallet',
  REJECTED: 'web.payment_situation_what_rejected',
  FAILED: 'web.payment_situation_what_failed',
  EXPIRED: 'web.payment_situation_what_expired',
  CANCELLED: 'web.payment_situation_what_cancelled',
};

const SITUATION_SAFE: Readonly<Record<PaymentSituation, WebKey>> = {
  AWAITING_PAYMENT: 'web.payment_situation_safe_awaiting_payment',
  INVOICE_NOT_ISSUED: 'web.payment_situation_safe_invoice_not_issued',
  CUSTOMER_SIGNALLED: 'web.payment_situation_safe_customer_signalled',
  RECEIPT_UNDER_REVIEW: 'web.payment_situation_safe_receipt_under_review',
  PROVIDER_REVIEW: 'web.payment_situation_safe_provider_review',
  OUTCOME_UNKNOWN: 'web.payment_situation_safe_outcome_unknown',
  MISMATCH: 'web.payment_situation_safe_mismatch',
  PARTIAL: 'web.payment_situation_safe_partial',
  LATE_COMPLETION: 'web.payment_situation_safe_late_completion',
  LATE_CREDITED: 'web.payment_situation_safe_late_credited',
  CONFIRMED: 'web.payment_situation_safe_confirmed',
  REFUND_IN_PROGRESS: 'web.payment_situation_safe_refund_in_progress',
  REFUNDED: 'web.payment_situation_safe_refunded',
  CREDITED_TO_WALLET: 'web.payment_situation_safe_credited_to_wallet',
  REJECTED: 'web.payment_situation_safe_rejected',
  FAILED: 'web.payment_situation_safe_failed',
  EXPIRED: 'web.payment_situation_safe_expired',
  CANCELLED: 'web.payment_situation_safe_cancelled',
};

/*
 * The tone says how much attention, never which way the money went: every situation where
 * money MAY have moved is `warn`, not `danger` and not `ok` — the rule `STATE_TONES` states
 * for UNKNOWN.
 */
const SITUATION_TONES: Readonly<Record<PaymentSituation, Tone>> = {
  AWAITING_PAYMENT: 'neutral',
  INVOICE_NOT_ISSUED: 'neutral',
  CUSTOMER_SIGNALLED: 'info',
  RECEIPT_UNDER_REVIEW: 'warn',
  PROVIDER_REVIEW: 'info',
  OUTCOME_UNKNOWN: 'warn',
  MISMATCH: 'warn',
  PARTIAL: 'warn',
  LATE_COMPLETION: 'warn',
  LATE_CREDITED: 'ok',
  CONFIRMED: 'ok',
  REFUND_IN_PROGRESS: 'warn',
  REFUNDED: 'neutral',
  CREDITED_TO_WALLET: 'ok',
  REJECTED: 'danger',
  FAILED: 'danger',
  EXPIRED: 'neutral',
  CANCELLED: 'neutral',
};

const MONEY_LABELS: Readonly<Record<PaymentMoneySignal, WebKey>> = {
  NOT_YET: 'web.payment_money_not_yet',
  NO: 'web.payment_money_no',
  CLAIMED: 'web.payment_money_claimed',
  POSSIBLY: 'web.payment_money_possibly',
  PARTIALLY: 'web.payment_money_partially',
  AT_PROVIDER: 'web.payment_money_at_provider',
  YES: 'web.payment_money_yes',
  TO_WALLET: 'web.payment_money_to_wallet',
  RETURNING: 'web.payment_money_returning',
  RETURNED: 'web.payment_money_returned',
};

const CUSTOMER_GUIDANCE_LABELS: Readonly<Record<PaymentCustomerGuidance, WebKey>> = {
  PAY_WITHIN_WINDOW: 'web.payment_customer_guidance_pay_within_window',
  SEND_RECEIPT: 'web.payment_customer_guidance_send_receipt',
  START_AGAIN: 'web.payment_customer_guidance_start_again',
  WAIT_DO_NOT_PAY_AGAIN: 'web.payment_customer_guidance_wait_do_not_pay_again',
  MAY_PAY_AGAIN: 'web.payment_customer_guidance_may_pay_again',
  NOTHING: 'web.payment_customer_guidance_nothing',
};

const OPERATOR_ACTION_LABELS: Readonly<Record<PaymentOperatorAction, WebKey>> = {
  REVIEW_RECEIPT_IN_TELEGRAM: 'web.payment_operator_action_review_receipt_in_telegram',
  ASK_PROVIDER_AGAIN: 'web.payment_operator_action_ask_provider_again',
  RECONCILE: 'web.payment_operator_action_reconcile',
  VERIFY_AT_PROVIDER: 'web.payment_operator_action_verify_at_provider',
  MANUAL_WALLET_ADJUSTMENT: 'web.payment_operator_action_manual_wallet_adjustment',
  ISSUE_REFUND: 'web.payment_operator_action_issue_refund',
  SETTLE_REFUND: 'web.payment_operator_action_settle_refund',
  LATE_DELIVER: 'web.payment_operator_action_late_deliver',
  LATE_TO_WALLET: 'web.payment_operator_action_late_to_wallet',
};

/** The server's situation, as a badge; a dash for a response from before it existed. */
export function SituationBadge({ value }: { value: PaymentSituationView | null }) {
  if (value === null) return <Dash />;
  return (
    <Badge tone={SITUATION_TONES[value.situation]} outline={!value.needsAction}>
      {t(SITUATION_LABELS[value.situation])}
    </Badge>
  );
}

/**
 * The guidance card: what happened, whether money probably moved, what the customer should
 * do, which EXISTING operator actions apply, and what is safe. Every line is the server's
 * classification rendered through a total map; the controls themselves stay on the cards
 * that hold the evidence (reconcile, refunds), each still gated by its own permission.
 */
export function SituationCard({
  value,
  mayView = false,
  mayReview = false,
  mayCredit = false,
}: {
  value: PaymentSituationView | null;
  mayView?: boolean;
  mayReview?: boolean;
  mayCredit?: boolean;
}) {
  if (value === null) return null;
  const situation: PaymentSituation = value.situation;
  const receipt = situation === 'RECEIPT_UNDER_REVIEW';
  const actions = value.actions.filter(
    (action) => action !== 'REVIEW_RECEIPT_IN_TELEGRAM' || (receipt && mayReview),
  );
  const guidance = (): WebKey => {
    if (!receipt) return SITUATION_SAFE[situation];
    if (!mayReview || !actions.includes('REVIEW_RECEIPT_IN_TELEGRAM'))
      return mayView ? 'web.receipt_read_only' : 'web.receipt_wait';
    if (!mayView) return 'web.receipt_evidence_hidden';
    return mayCredit ? SITUATION_SAFE[situation] : 'web.receipt_check_bank';
  };
  // ONE «وضعیت و اقدام» block: what happened, where the money is, what to tell the customer
  // and which existing actions apply. A callout only when the server says an action is needed.
  const body = (
    <>
      <p className="pay-status-what">
        <SituationBadge value={value} /> <span>{t(SITUATION_WHAT[situation])}</span>
      </p>
      <p className="pay-status-facts">
        <span>
          <span className="muted">{t('web.payment_situation_money')}: </span>
          <span>{t(MONEY_LABELS[value.money])}</span>
        </span>
        <span>
          <span className="muted">{t('web.payment_situation_customer')}: </span>
          <span>{t(CUSTOMER_GUIDANCE_LABELS[value.customer])}</span>
        </span>
      </p>
      {actions.length === 0 ? (
        <p className="muted small">{t('web.payment_situation_no_action')}</p>
      ) : (
        <ul className="plain pay-status-actions">
          {actions.map((action) => (
            <li key={action}>
              {t(
                action === 'REVIEW_RECEIPT_IN_TELEGRAM' && !mayCredit
                  ? 'web.receipt_review_only'
                  : OPERATOR_ACTION_LABELS[action],
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">{t(guidance())}</p>
    </>
  );
  return value.needsAction ? (
    <Banner tone="warn" title={t('web.payment_situation_card')}>
      <div className="pay-status">
        <Badge tone="warn" dot>
          {t('web.payment_situation_needs_action')}
        </Badge>
        {body}
      </div>
    </Banner>
  ) : (
    <section className="pay-status plain-status" aria-label={t('web.payment_situation_card')}>
      <strong>{t('web.payment_situation_card')}</strong>
      {body}
    </section>
  );
}

/** Rows whose value is empty are not drawn: never a «—» row. */
function present(items: [ReactNode, ReactNode | null | undefined][]): [ReactNode, ReactNode][] {
  return items.filter((item): item is [ReactNode, ReactNode] => {
    const value = item[1];
    return value !== null && value !== undefined && value !== '' && value !== false;
  });
}

/**
 * The payment's header card: a meta line of links — the method, the customer (named here once
 * and nowhere else on the page), the order, when it was made. Demo parity: the state is part
 * of the page title, and there is no quick-action strip (it only scrolled to cards): the
 * receipt review, the reconcile, the late-payment decision and the refund form keep their own
 * hooks, permissions, confirmations and reason fields on the cards that hold them.
 */
function PaymentHeaderCard({
  row,
  onLink,
}: {
  row: PaymentDetailResponse;
  onLink: ReturnType<typeof useLinkHandler>;
}) {
  return (
    <Card className="pay-head">
      <span className="meta-links muted small">
        {/* Demo parity: the state is part of the title; the method is a fact of this line. */}
        <span>
          {t('web.payment_method')}{' '}
          <span>
            {t(METHOD_LABELS[row.method])}
            {row.gatewayProvider === null || row.gatewayProvider === 'MANUAL_TRANSFER' ? null : (
              <>
                {' · '}
                <GatewayName provider={row.gatewayProvider} />
              </>
            )}
          </span>
        </span>
        <span>
          {t('web.payment_customer')}{' '}
          <span className="nowrap record-ref">
            <CustomerIdentityLink
              customerId={row.customerId}
              telegramUserId={row.customerTelegramUserId}
              username={row.customerUsername}
              onLink={onLink}
            />
            <CopyIdButton id={row.customerId} />
          </span>
        </span>
        <span>
          {t('web.payment_order')}{' '}
          {row.orderId === null ? (
            <span className="muted small">{t('web.payment_topup')}</span>
          ) : (
            <RecordLink
              href={recordHref.order(row.orderId)}
              id={row.orderId}
              code={row.orderCode}
            />
          )}
        </span>
        <span>
          {t('web.payment_created_at')} {formatTimestamp(row.createdAt)}
        </span>
      </span>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Money and rate provenance (roadmap E4, E5 — `docs/payment-fees-fx.md`)
// ---------------------------------------------------------------------------

/**
 * The payment's money as the server computed it (`paymentAmountsOf`): every figure is a
 * decimal string the page renders with its currency and never adds, subtracts or derives a
 * percentage from. Merchant net is named as not recorded, because no record holds it.
 */
export function AmountsCard({
  value,
  providerFigures = false,
}: {
  value: PaymentDetailResponse['amounts'];
  providerFigures?: boolean;
}) {
  if (value === null) return null;
  const money = (key: string, amountMinor: string) => (
    <Money key={key} value={{ amountMinor, currency: value.currency }} />
  );
  return (
    <Card title={t('web.payment_amounts')} hint={t('web.payment_amounts_hint')}>
      <KV
        items={[
          [t('web.payment_amounts_principal'), money('p', value.principal)],
          // The rate the fee was snapshotted at (WP18), shown as stored — never recomputed.
          ...(value.customerFeeBasisPoints === null
            ? []
            : ([
                [
                  t('web.payment_customer_fee_rate'),
                  <Num
                    key="b"
                    value={formatPercent(formatBasisPointsPercent(value.customerFeeBasisPoints))}
                  />,
                ],
              ] as [ReactNode, ReactNode][])),
          [t('web.payment_customer_fee_amount'), money('f', value.customerFee)],
          // What the customer was ASKED to pay, in every state; `received` is what arrived.
          [t('web.payment_customer_fee_payable'), money('c', value.payable)],
          ...(providerFigures
            ? []
            : [
                [t('web.payment_amounts_received'), money('r', value.received)] as [
                  ReactNode,
                  ReactNode,
                ],
              ]),
          [t('web.payment_amounts_wallet_credit'), money('w', value.walletCredit)],
          [t('web.payment_amounts_wallet_debit'), money('d', value.walletDebit)],
          ...(providerFigures
            ? []
            : [
                [
                  t('web.payment_amounts_merchant_net'),
                  <span key="n" className="muted small">
                    {t('web.payment_amounts_merchant_net_not_recorded')}
                  </span>,
                ] as [ReactNode, ReactNode],
              ]),
        ]}
      />
      {value.customerFeeBasisPoints !== null && (
        <p className="muted small">{t('web.payment_customer_fee_hint')}</p>
      )}
    </Card>
  );
}

const RATE_AUTHORITY_LABELS: Readonly<Record<GatewayRateAuthority, WebKey>> = {
  NONE: 'web.payment_rate_authority_none',
  OPERATOR: 'web.payment_rate_authority_operator',
  MARKET: 'web.payment_rate_authority_market',
};

/**
 * Which authority priced a gateway attempt, at what rate and when (E5), from the attempt's
 * own frozen snapshot — never today's rate. A missing rate is said, not borrowed.
 */
export function RateProvenanceCard({ value }: { value: GatewayRateProvenance | null }) {
  if (value === null) return null;
  const when = (iso: string | null, key: string) =>
    iso === null ? <Dash key={key} /> : <span key={key}>{formatTimestamp(iso)}</span>;
  return (
    <Card title={t('web.payment_rate_provenance')} hint={t('web.payment_rate_provenance_hint')}>
      <KV
        items={[
          [t('web.payment_rate_authority'), t(RATE_AUTHORITY_LABELS[value.authority])],
          ...(value.authority === 'NONE'
            ? []
            : ([
                [
                  t('web.payment_rate_value'),
                  value.rate === null ? (
                    <span key="v" className="muted small">
                      {t('web.payment_rate_missing')}
                    </span>
                  ) : (
                    <Num key="v" value={formatDecimalText(value.rate)} />
                  ),
                ],
              ] as [ReactNode, ReactNode][])),
          ...(value.authority === 'MARKET'
            ? ([
                [
                  t('web.payment_rate_source'),
                  value.source === null ? <Dash key="s" /> : <Ltr key="s">{value.source}</Ltr>,
                ],
                [t('web.payment_rate_quoted_at'), when(value.quotedAt, 'q')],
                [t('web.payment_rate_fetched_at'), when(value.fetchedAt, 'g')],
                [
                  t('web.payment_rate_quote_state'),
                  value.quoteState === null ? (
                    <Dash key="st" />
                  ) : (
                    <Ltr key="st">{value.quoteState}</Ltr>
                  ),
                ],
                [
                  t('web.payment_rate_quote_id'),
                  value.quoteId === null ? (
                    <Dash key="id" />
                  ) : (
                    <Copyable key="id" value={value.quoteId} />
                  ),
                ],
              ] as [ReactNode, ReactNode][])
            : []),
          [t('web.payment_rate_frozen_at'), formatTimestamp(value.frozenAt)],
        ]}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

/**
 * The chips, attention first (roadmap E2): `NEEDS_ACTION` — everything a person must act on,
 * oldest first — leads, then the facets in the contract's own order. A display order only;
 * every queue is the server's predicate.
 */
const QUEUE_ORDER: readonly PaymentOpsQueue[] = [
  'NEEDS_ACTION',
  ...PAYMENT_OPS_QUEUES.filter((one) => one !== 'NEEDS_ACTION'),
];

const QUEUE_LABELS: Readonly<Record<PaymentOpsQueue, WebKey>> = {
  PENDING: 'web.payment_ops_queue_pending',
  UNKNOWN: 'web.payment_ops_queue_unknown',
  NEEDS_RECONCILIATION: 'web.payment_ops_queue_needs_reconciliation',
  MISMATCH: 'web.payment_ops_queue_mismatch',
  PARTIAL: 'web.payment_ops_queue_partial',
  LATE_COMPLETION: 'web.payment_ops_queue_late_completion',
  PROVIDER_ERROR: 'web.payment_ops_queue_provider_error',
  REFUND_RELATED: 'web.payment_ops_queue_refund_related',
  NEEDS_ACTION: 'web.payment_ops_queue_needs_action',
  RECEIPT_REVIEW: 'web.payment_ops_queue_receipt_review',
};

const QUEUE_HINTS: Readonly<Record<PaymentOpsQueue, WebKey>> = {
  PENDING: 'web.payment_ops_queue_hint_pending',
  UNKNOWN: 'web.payment_ops_queue_hint_unknown',
  NEEDS_RECONCILIATION: 'web.payment_ops_queue_hint_needs_reconciliation',
  MISMATCH: 'web.payment_ops_queue_hint_mismatch',
  PARTIAL: 'web.payment_ops_queue_hint_partial',
  LATE_COMPLETION: 'web.payment_ops_queue_hint_late_completion',
  PROVIDER_ERROR: 'web.payment_ops_queue_hint_provider_error',
  REFUND_RELATED: 'web.payment_ops_queue_hint_refund_related',
  NEEDS_ACTION: 'web.payment_ops_queue_hint_needs_action',
  RECEIPT_REVIEW: 'web.payment_ops_queue_hint_receipt_review',
};

/** The created-at presets the workspace offers; the server resolves each in the tenant calendar. */
const RANGE_LABELS: readonly (readonly [ReportRange, WebKey])[] = [
  ['TODAY', 'web.payment_ops_range_today'],
  ['YESTERDAY', 'web.payment_ops_range_yesterday'],
  ['LAST_7_DAYS', 'web.payment_ops_range_7d'],
  ['LAST_30_DAYS', 'web.payment_ops_range_30d'],
  ['THIS_MONTH', 'web.payment_ops_range_month'],
];
const RANGES: readonly ReportRange[] = RANGE_LABELS.map(([one]) => one);

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

type QueueCounts = PaymentAttentionResponse['totals'];

/**
 * The queue counts a chip shows: the selected route's row, or the totals. A real server
 * count (the chip's rule), from the same predicate the list filters by. A route the server
 * returned no row for has nothing in any queue.
 */
export function queueCountsFor(
  attention: PaymentAttentionResponse | undefined,
  gateway: PaymentGatewayProvider | null,
): QueueCounts | null {
  if (attention === undefined) return null;
  if (gateway === null) return attention.totals;
  const row = attention.byGateway.find((one) => one.gatewayProvider === gateway);
  if (row !== undefined) return row.counts;
  return Object.fromEntries(PAYMENT_OPS_QUEUES.map((queue) => [queue, 0])) as QueueCounts;
}

/** What the gateway side last said, compactly, for a queue row. */
function SignalCell({ row }: { row: PaymentSummaryResponse }) {
  const signal = row.gatewaySignal;
  if (signal === null) return <Dash />;
  return (
    <span className="small">
      {signal.creationState !== 'CREATED' && (
        <>
          <Badge tone={signal.creationState === 'CREATING' ? 'info' : 'warn'}>
            {t('web.payment_ops_signal_create')} <ErrorCodeLabel code={signal.creationState} />
            {signal.creationErrorCode === null ? null : (
              <>
                {' · '}
                <ErrorCodeLabel code={signal.creationErrorCode} />
              </>
            )}
          </Badge>{' '}
        </>
      )}
      <CodeName value={signal.providerStatus} labels={PROVIDER_STATUS_LABELS} />
      {signal.providerPaid === null ? null : (
        <>
          {' · '}
          <span title={`paid=${String(signal.providerPaid)}`}>
            {t(providerPaidKey(signal.providerPaid))}
          </span>
        </>
      )}
      {signal.lastInquiryErrorCode !== null && (
        <>
          {' '}
          <Badge tone="danger">
            {t('web.payment_ops_signal_inquiry_error')}{' '}
            <ErrorCodeLabel code={signal.lastInquiryErrorCode} />
          </Badge>
        </>
      )}
      {signal.lateCompletionObservedAt !== null && (
        <>
          {' '}
          <Badge tone="warn">{t('web.payment_ops_queue_late_completion')}</Badge>
        </>
      )}
    </span>
  );
}

/**
 * "Ask the provider again" from a queue row: the SAME command the detail's reconcile card
 * sends (`payments.reconcile`, a database write that brings the next inquiry forward), with
 * an idempotency key held per submission. It decides nothing; the answer is evidence for
 * the reconciliation on the payment's own page.
 */
function ReinquireButton({ paymentId }: { paymentId: string }) {
  const notify = useToast();
  const queries = useQueryClient();
  const asking = useSubmissionKey();
  const reinquire = useMutation({
    meta: { queue: 'payments' },
    mutationFn: () =>
      reinquirePayment({ paymentId, idempotencyKey: asking.current({ id: paymentId }) }),
    onSuccess: (response) => {
      asking.settle();
      notify({
        tone: 'ok',
        message: t(
          response.requested ? 'web.payment_reinquire_done' : 'web.payment_reinquire_recent',
        ),
      });
      void queries.invalidateQueries({ queryKey: ['payments'] });
      void queries.invalidateQueries({ queryKey: ['payment-attention'] });
      void queries.invalidateQueries({ queryKey: ['nav-counters'] });
      void queries.invalidateQueries({ queryKey: ['payment-timeline', paymentId] });
    },
    onError: (error) => {
      asking.settleOn(error);
      notify({ tone: 'danger', message: messageFor(error), error });
    },
  });
  return (
    <Button size="sm" disabled={reinquire.isPending} onClick={() => reinquire.mutate()}>
      {t('web.payment_reinquire')}
    </Button>
  );
}

const operationLabels: Record<PaymentOperation, WebKey> = {
  ARCHIVE: 'web.payment_manage_archive',
  RESTORE: 'web.payment_manage_restore',
  CANCEL: 'web.payment_manage_cancel',
  EXPIRE: 'web.payment_manage_expire',
  REFRESH: 'web.payment_manage_refresh',
  CONFIRM_ABSENCE: 'web.payment_manage_absence',
  NOTE: 'web.payment_manage_note',
  MARK_REVIEWED: 'web.payment_case_mark',
  REOPEN_REVIEW: 'web.payment_case_reopen',
};
const skippedLabels: Record<PaymentOperation, WebKey> = {
  ARCHIVE: 'web.payment_skip_archive',
  RESTORE: 'web.payment_skip_restore',
  CANCEL: 'web.payment_skip_cancel',
  EXPIRE: 'web.payment_skip_expire',
  REFRESH: 'web.payment_skip_refresh',
  CONFIRM_ABSENCE: 'web.payment_manage_skip_reason',
  NOTE: 'web.payment_manage_skip_reason',
  MARK_REVIEWED: 'web.payment_case_already_reviewed',
  REOPEN_REVIEW: 'web.payment_case_not_reviewed',
};
const bulkOperations: readonly PaymentOperation[] = [
  'REFRESH',
  'CANCEL',
  'EXPIRE',
  'ARCHIVE',
  'RESTORE',
  'MARK_REVIEWED',
  'REOPEN_REVIEW',
];

function availableOperations(row: PaymentSummaryResponse): readonly PaymentOperation[] {
  return row.caseReview
    ? [...(row.operations ?? []), row.caseReview.action]
    : (row.operations ?? []);
}

function CaseReviewBadge({
  review,
}: {
  review: NonNullable<PaymentSummaryResponse['caseReview']>;
}) {
  const labels: Record<typeof review.status, WebKey> = {
    OPEN: 'web.payment_case_open',
    CHANGED: 'web.payment_case_changed',
    REVIEWED: 'web.payment_case_reviewed',
    REOPENED: 'web.payment_case_reopened',
  };
  return (
    <Badge tone={review.status === 'CHANGED' ? 'warn' : 'info'} outline>
      {t(labels[review.status])}
      {review.at ? ' · ' + formatTimestamp(review.at) : null}
    </Badge>
  );
}

function OperationDialog({
  previewChanged = false,
  rows,
  operation,
  close,
  clear,
}: {
  rows: readonly PaymentSummaryResponse[];
  operation: PaymentOperation;
  close: () => void;
  clear?: () => void;
  previewChanged?: boolean;
}) {
  const [note, setNote] = useState('');
  const [orderId, setOrderId] = useState('');
  const [supportReference, setSupportReference] = useState('');
  const [noObligation, setNoObligation] = useState(false);
  const proof = paymentAbsenceSchema.safeParse({ orderId, supportReference, noObligation });
  const absence = operation === 'CONFIRM_ABSENCE' && proof.success ? proof.data : undefined;
  const queries = useQueryClient();
  const key = useSubmissionKey();
  const isReview = operation === 'MARK_REVIEWED' || operation === 'REOPEN_REVIEW';
  const needsNote = operation === 'NOTE' || isReview;
  const eligible = rows.filter((row) => availableOperations(row).includes(operation));
  const submit = useMutation({
    meta: { queue: 'payments' },
    retry: false,
    mutationFn: async () => {
      const batch = key.current({
        ids: rows.map((row) => row.id),
        operation,
        note,
        absence,
        ...(isReview ? { revisions: rows.map((row) => row.caseReview?.revision) } : {}),
      });
      const results = new Map<string, string>();
      for (const row of eligible) {
        try {
          const response = await operatePayment(row.id, {
            operation,
            confirmed: true,
            idempotencyKey: batch + '-' + row.id,
            ...(needsNote ? { note } : {}),
            ...(isReview && row.caseReview ? { reviewRevision: row.caseReview.revision } : {}),
            ...(absence === undefined ? {} : { absence }),
          });
          results.set(
            row.id,
            t(
              !response.requested
                ? 'web.payment_reinquire_recent'
                : operation === 'CANCEL' && row.method === 'GATEWAY'
                  ? 'web.payment_cancel_queued'
                  : operation === 'REFRESH'
                    ? 'web.payment_reinquire_done'
                    : 'web.payment_manage_done',
            ),
          );
        } catch (error) {
          results.set(
            row.id,
            isReview &&
              error instanceof ApiError &&
              error.code === COMMERCE_ERROR_CODES.PAYMENT_STATE_INVALID
              ? t('web.payment_case_stale')
              : messageFor(error),
          );
        }
      }
      return results;
    },
    onSuccess: () => {
      clear?.();
      for (const queryKey of [
        ['payments'],
        ['payment-attention'],
        ['nav-counters'],
        ['payment'],
        ['payment-timeline'],
      ])
        void queries.invalidateQueries({ queryKey });
    },
  });
  const dirty = needsNote && note.trim() !== '' && !submit.data;
  useUnsavedChanges(dirty);
  const { requestClose, dialog } = useConfirmedClose(dirty, close);
  const dismiss = () => {
    if (!submit.isPending) requestClose();
  };
  const modal = (
    <Modal
      open
      onClose={dismiss}
      title={t(operationLabels[operation])}
      foot={
        <>
          <Button disabled={submit.isPending} onClick={dismiss}>
            {t('web.money_cancel')}
          </Button>
          {!submit.data && (
            <Button
              variant="primary"
              disabled={
                submit.isPending ||
                previewChanged ||
                !eligible.length ||
                (needsNote && !note.trim()) ||
                (operation === 'CONFIRM_ABSENCE' && (rows.length !== 1 || !absence))
              }
              onClick={() => submit.mutate()}
            >
              {t('web.payment_manage_confirm')}
            </Button>
          )}
        </>
      }
    >
      <p>
        {t('web.payment_manage_eligible')} {formatNumber(eligible.length)} ·{' '}
        {t('web.payment_manage_skipped')} {formatNumber(rows.length - eligible.length)}
      </p>
      {operation === 'ARCHIVE' && <p>{t('web.payment_archive_hint')}</p>}
      {operation === 'CONFIRM_ABSENCE' && (
        <fieldset disabled={submit.isPending || !!submit.data}>
          <p>{t('web.payment_absence_hint')}</p>
          <Field htmlFor="absence-order" label={t('web.payment_absence_order')}>
            <Input
              id="absence-order"
              dir="ltr"
              maxLength={20}
              value={orderId}
              onChange={(event) => setOrderId(event.target.value)}
            />
          </Field>
          <Field htmlFor="absence-ticket" label={t('web.payment_absence_ticket')}>
            <Input
              id="absence-ticket"
              dir="ltr"
              maxLength={80}
              value={supportReference}
              onChange={(event) => setSupportReference(event.target.value)}
            />
          </Field>
          <Checkbox
            checked={noObligation}
            onChange={setNoObligation}
            label={t('web.payment_absence_confirm')}
          />
        </fieldset>
      )}
      {previewChanged && !submit.data && !submit.isPending && (
        <Banner tone="warn">{t('web.payment_preview_changed')}</Banner>
      )}
      {isReview && <p>{t('web.payment_case_hint')}</p>}
      {needsNote && (
        <label>
          {t('web.payment_manage_privacy')}
          <textarea
            maxLength={500}
            disabled={submit.isPending || !!submit.data}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
      )}
      <ul aria-live="polite">
        {rows.map((row) => (
          <li key={row.id}>
            <Ltr>{paymentTrackingCode(row)}</Ltr> ·{' '}
            <span>
              {submit.data?.get(row.id) ??
                t(
                  eligible.includes(row)
                    ? 'web.payment_manage_eligible'
                    : isReview && !row.caseReview
                      ? 'web.payment_manage_skip_reason'
                      : skippedLabels[operation],
                )}
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
  return (
    <>
      {modal}
      {dialog}
    </>
  );
}

/** The URL parameters a saved filter holds on this list: the search and every filter. */
const PAYMENT_VIEW_KEYS = [
  'workspace',
  'q',
  'queue',
  'gateway',
  'range',
  'state',
  'method',
  'disposition',
  'chronology',
];

/**
 * Saved filters (W1.4) on the payments list. A view is the list's filter parameters; applying
 * one is the same navigation the chips make, and it starts at the first page. The presets are
 * the approved demo's, in its order.
 */
export function paymentsViews(route: Route): SavedViewsRegistration {
  return routeViewRegistration(route, 'payments', PAYMENT_VIEW_KEYS, [
    {
      id: 'needs-action',
      name: 'web.payments_view_needs_action',
      state: { queue: 'NEEDS_ACTION' },
    },
    {
      id: 'manual-pending',
      name: 'web.payments_view_manual_pending',
      state: { method: 'MANUAL_TRANSFER', state: 'PENDING' },
    },
    { id: 'unknown', name: 'web.payments_view_unknown', state: { state: 'UNKNOWN' } },
  ]);
}

/**
 * The Payment Operations Center (program §10): every payment, every route, with queues for
 * what needs attention. Reached at `/payments`: this list was already the cross-provider
 * one, and a second page would be a second list.
 *
 * A queue is a facet of what has been RECORDED about a payment, never a state: the state
 * column still says where the payment is. The chip counts are the server's, over the same
 * predicate the list filters by. The only command on this page is "ask again" on an
 * UNKNOWN gateway payment (`payments.reconcile`); reconciling and refunding stay on the
 * payment's own page, beside the evidence they rest on. There is no "mark as paid".
 */
export function PaymentsPage({
  route,
  denied,
  mayViewReceipts = false,
  mayReviewReceipts = false,
  mayViewRefunds = false,
  mayIssueRefunds = false,
  mayReconcile = false,
}: {
  route: Route;
  denied: boolean;
  mayViewReceipts?: boolean;
  mayReviewReceipts?: boolean;
  mayViewRefunds?: boolean;
  mayIssueRefunds?: boolean;
  /** `payments.reconcile`: draws the queue rows' "ask again". The server charges it itself. */
  mayReconcile?: boolean;
}) {
  const onLink = useLinkHandler();
  // «پاک کردن همه»: every filter, the search and the cursor in one navigation (PR #285, A1).
  const { searchKey, clearAll } = useListClearAll(route, PAYMENT_VIEW_KEYS);
  const cursor = route.query.get('cursor');
  const oldest = route.query.get('chronology') === 'oldest';
  const state = route.query.get('state');
  const method = route.query.get('method');
  const disposition = route.query.get('disposition');
  const workspace = oneOf(route.query.get('workspace'), ['archived', 'refund'] as const);
  const [batch, setBatch] = useState<{
    rows: readonly PaymentSummaryResponse[];
    operation: PaymentOperation;
  } | null>(null);
  const queue = oneOf(route.query.get('queue'), PAYMENT_OPS_QUEUES);
  const gateway = oneOf(route.query.get('gateway'), PAYMENT_GATEWAY_PROVIDERS);
  const range = oneOf(route.query.get('range'), RANGES);
  /*
   * ONE search box (spec §10), in the URL as `q`: a Telegram id, a reference or bank
   * reference, a gateway's own order / invoice / payment id, a payment / order / customer
   * id, or an `@username`.
   */
  const appliedSearch = appliedListSearch(route);

  const payments = useQuery(
    keepPageWhileTurning(
      {
        queryKey: [
          'payments',
          cursor,
          workspace,
          state,
          method,
          disposition,
          appliedSearch,
          queue,
          gateway,
          range,
          oldest,
        ],
        queryFn: ({ signal }) =>
          fetchPayments(
            {
              workspace: workspace ?? 'active',
              // W1.8: ten rows a page; the keyset cursor is unchanged.
              limit: LIST_PAGE_SIZE,
              ...(oldest ? { chronology: 'oldest' } : {}),
              ...(cursor === null ? {} : { cursor }),
              ...(state === null ? {} : { state: state as PaymentState }),
              ...(method === null ? {} : { method: method as PaymentMethod }),
              ...(disposition === null ? {} : { disposition: disposition as ReceiptDisposition }),
              ...(appliedSearch === '' ? {} : { q: appliedSearch }),
              ...(queue === null ? {} : { queue }),
              ...(gateway === null ? {} : { gateway }),
              ...(range === null ? {} : { range }),
            },
            signal,
          ),
        enabled: !denied,
      },
      [1],
    ),
  );
  const attention = useQuery({
    queryKey: ['payment-attention', range],
    queryFn: () => fetchPaymentAttention(range === null ? {} : { range }),
    enabled: !denied,
  });
  const counts = workspace === null ? queueCountsFor(attention.data, gateway) : null;

  // R12 F3 item 8: the ticked rows of this page, exported as the columns below print them.
  const paymentRows = payments.data?.payments ?? [];
  const paymentKey = useCallback((row: PaymentSummaryResponse) => row.id, []);
  const selection = useRowSelection(paymentRows, paymentKey);
  const currentPage = !denied && payments.isSuccess && !payments.isPlaceholderData;
  const mayBatch = currentPage && mayReconcile;
  // A preview authorizes no action on a replacement page or changed row.
  // Structural sharing preserves identity for unchanged server records.
  const canReadBatch =
    !denied &&
    mayReconcile &&
    !payments.isPlaceholderData &&
    (payments.isSuccess || staleAfterError(payments));
  if (batch && !canReadBatch) setBatch(null);
  const exportColumns: readonly ExportColumn<PaymentSummaryResponse>[] = [
    { header: t('web.payment_reference'), value: (row) => paymentTrackingCode(row) },
    { header: t('web.payment_state'), value: (row) => t(STATE_LABELS[row.state]) },
    {
      header: t('web.payment_ops_situation'),
      value: (row) => (row.situation === null ? '' : t(SITUATION_LABELS[row.situation.situation])),
    },
    { header: t('web.payment_method'), value: (row) => t(METHOD_LABELS[row.method]) },
    {
      header: t('web.payment_gateway'),
      value: (row) => (row.gatewayProvider === null ? '' : gatewayLabel(row.gatewayProvider)),
    },
    {
      header: t('web.payment_disposition'),
      value: (row) =>
        row.receiptDisposition === null ? '' : t(DISPOSITION_LABELS[row.receiptDisposition]),
    },
    { header: t('web.payment_amount'), value: (row) => row.amount },
    { header: t('web.payment_currency'), value: (row) => row.currency },
    { header: t('web.order_created_at'), value: (row) => timestampForExport(row.createdAt) },
  ];

  const columns: readonly Column<PaymentSummaryResponse>[] = [
    {
      /*
       * PR-C: the payment by its tracking code — its 8-character public code, the one the
       * customer, the bot and the ops log quote. The uuid is behind «کپی شناسه» only.
       */
      key: 'reference',
      header: t('web.payment_reference'),
      render: (row) => (
        <span className="nowrap record-ref">
          <a href={`/payments/${encodeURIComponent(row.id)}`} onClick={onLink} className="strong">
            <Ltr>{paymentTrackingCode(row)}</Ltr>
          </a>
          <CopyCodeButton code={paymentTrackingCode(row)} />
          <SourceBadge source={row.source} />
        </span>
      ),
    },
    {
      /*
       * Demo parity: one column per fact, as the demo draws them — the payment's state, the
       * server's situation (roadmap E1) as «وضعیت عملیاتی» beside it and never instead of it,
       * the method, «درگاه», and how the receipt left review (WP10 follow-up §5) as
       * «نتیجهٔ رسید» — instead of the one badge cell the redesign merged them into.
       */
      key: 'state',
      header: t('web.payment_state'),
      wrap: true,
      render: (row) => (
        <span className="pay-state-cell">
          <OutcomeBadge row={row} />
          {mayReconcile && row.caseReview && <CaseReviewBadge review={row.caseReview} />}
          {inProviderReview(row) && (
            <Badge tone="info">{t('web.payment_provider_review_badge')}</Badge>
          )}
        </span>
      ),
    },
    {
      key: 'situation',
      header: t('web.payment_ops_situation'),
      wrap: true,
      render: (row) => <SituationBadge value={row.situation} />,
    },
    {
      key: 'method',
      header: t('web.payment_method'),
      wrap: true,
      render: (row) => <span>{t(METHOD_LABELS[row.method])}</span>,
    },
    {
      key: 'gateway',
      header: t('web.payment_gateway'),
      wrap: true,
      render: (row) => <GatewayName provider={row.gatewayProvider} />,
    },
    {
      key: 'disposition',
      header: t('web.payment_disposition'),
      wrap: true,
      render: (row) => <DispositionBadge value={row.receiptDisposition} />,
    },
    {
      // What the gateway last said (program §10): the provider's word, never Nexa's state.
      key: 'signal',
      header: t('web.payment_ops_signal'),
      wrap: true,
      /*
       * "Ask the provider again" sits under what the provider last said, the answer it asks
       * for: on the row, never behind its detail, because an UNKNOWN is what the queue is for.
       */
      render: (row) => (
        <>
          <div onClick={(event) => event.stopPropagation()}>
            <Disclosure size="sm" summary={t('web.payment_actions')}>
              <a href={recordHref.payment(row.id)} onClick={onLink}>
                {t('web.payment_inspect')}
              </a>
              <div className="form-actions">
                <a href={recordHref.payment(row.id) + '?focus=timeline'} onClick={onLink}>
                  {t('web.payment_timeline')}
                </a>
                {mayViewReceipts && row.method === 'MANUAL_TRANSFER' && (
                  <a href={recordHref.payment(row.id) + '?focus=receipts'} onClick={onLink}>
                    {t('web.payment_manage_receipts')}
                  </a>
                )}
                {mayReviewReceipts &&
                  mayViewReceipts &&
                  row.situation?.actions.includes('REVIEW_RECEIPT_IN_TELEGRAM') && (
                    <a href={recordHref.payment(row.id) + '?focus=review'} onClick={onLink}>
                      {t('web.payment_manage_review')}
                    </a>
                  )}
                {mayReconcile && row.state === 'UNKNOWN' && row.method === 'GATEWAY' && (
                  <a href={recordHref.payment(row.id) + '?focus=reconcile'} onClick={onLink}>
                    {t('web.payment_reconcile_title')}
                  </a>
                )}
                {mayReconcile && row.situation?.actions.includes('LATE_DELIVER') && (
                  <a href={recordHref.payment(row.id) + '?focus=late'} onClick={onLink}>
                    {t('web.payment_manage_late')}
                  </a>
                )}
                {mayViewRefunds && row.state === 'CONFIRMED' && (
                  <a href={recordHref.payment(row.id) + '?focus=refunds'} onClick={onLink}>
                    {t(
                      mayIssueRefunds && row.situation?.actions.includes('ISSUE_REFUND')
                        ? 'web.payment_manage_refund'
                        : 'web.payment_manage_track',
                    )}
                  </a>
                )}
              </div>
              {mayReconcile && (
                <div className="form-actions">
                  {availableOperations(row).map((operation) => (
                    <Button
                      key={operation}
                      size="sm"
                      onClick={() => setBatch({ operation, rows: [row] })}
                    >
                      {t(operationLabels[operation])}
                    </Button>
                  ))}
                </div>
              )}
            </Disclosure>
          </div>
          <SignalCell row={row} />
          {mayReconcile &&
            row.operations === undefined &&
            row.state === 'UNKNOWN' &&
            row.method === 'GATEWAY' && (
              <span className="pay-signal-action">
                <ReinquireButton paymentId={row.id} />
              </span>
            )}
        </>
      ),
    },
    {
      key: 'amount',
      header: t('web.payment_amount'),
      align: 'end',
      render: (row) => <Money value={{ amountMinor: row.amount, currency: row.currency }} />,
    },
    selectColumn(selection, paymentKey),
  ];

  /*
   * Demo parity X9: the list shows the reference's nine columns, as the demo draws them at
   * 1440; the rest of what a row says — who paid, the order, the customer's own claim, the
   * gateway's external reference, both times and the row's actions — is its DETAIL, one
   * toggle away on the same line. Nothing is dropped: every fact the columns used to carry is
   * here, rendered the same way.
   */
  const rowDetail = (row: PaymentSummaryResponse) => (
    <div className="pay-row-detail">
      <KV
        inline
        items={[
          [
            // Who paid, by their Telegram numeric id (spec §10), as the link.
            t('web.payment_customer'),
            <CustomerIdentityLink
              key="customer"
              customerId={row.customerId}
              telegramUserId={row.customerTelegramUserId}
              username={row.customerUsername}
              onLink={onLink}
            />,
          ],
          [
            t('web.payment_order'),
            // No order means a WALLET TOP-UP, and saying so is the point.
            row.orderId === null ? (
              <span key="order" className="muted small">
                {t('web.payment_topup')}
              </span>
            ) : (
              <RecordLink
                key="order"
                href={recordHref.order(row.orderId)}
                id={row.orderId}
                code={row.orderCode}
              />
            ),
          ],
          [
            // The customer's own claim: not a state and not evidence.
            t('web.payment_customer_signalled'),
            row.customerSignalledAt === null ? (
              <Dash key="signalled" />
            ) : (
              <span key="signalled" className="nowrap" data-testid="payment-signalled">
                {formatTimestamp(row.customerSignalledAt)}
              </span>
            ),
          ],
          [
            t('web.payment_external_reference'),
            row.externalReference === null ? (
              <Dash key="external" />
            ) : (
              <Ltr key="external">{row.externalReference}</Ltr>
            ),
          ],
          [
            t('web.payment_created_at'),
            <span key="created" className="nowrap">
              {formatTimestamp(row.createdAt)}
            </span>,
          ],
          [
            t('web.payment_updated_at'),
            <span key="updated" className="nowrap">
              {formatTimestamp(row.updatedAt)}
            </span>,
          ],
        ]}
      />
    </div>
  );

  // Hidden while the list cannot answer: a control that mints a new query key is
  // a fresh request against a question the server has just refused.
  const toolbarHidden = !mayRequest(payments, denied);

  return (
    <>
      <PageHead
        title={t('web.payment_ops_title')}
        // Redesign PR-2: no count chip — `GET /payments` sends a keyset page and no total (the
        // queue counts below are per queue, not the list's). The intro moved into a fold.
        actions={
          <>
            <ListFreshness query={payments} hidden={toolbarHidden} />
            {/* Demo parity: the page head's more-menu — the page's own secondary moves, each
                one something the page already did (clear its filters) or a link to a page
                that checks its own permission. */}
            {!denied && (
              <PageMoreMenu
                items={[
                  { key: 'clear', label: t('web.filters_clear_all'), onSelect: clearAll },
                  {
                    key: 'methods',
                    label: t('web.payment_gateways_title'),
                    onSelect: () => navigate('/payment-gateways'),
                  },
                ]}
              />
            )}
          </>
        }
      />

      <Card className="ca-list pay-list">
        <div hidden={toolbarHidden}>
          <ListFilterBar
            first="search"
            label={t('web.payment_ops_title')}
            search={
              <ListSearchBox
                key={searchKey}
                route={route}
                id="payments-search"
                slim
                // FIX-01: typing or pasting searches by itself, debounced, as on /users.
                autoApply
                hint={t('web.payments_search_hint')}
                hidden={toolbarHidden}
                // A new search starts at the first page: this list keeps its cursor in the URL.
                resetKeys={['cursor']}
              />
            }
            filters={[
              queryChipFilter({
                route,
                param: 'workspace',
                label: t('web.payment_workspace'),
                value: workspace,
                allLabel: t('web.payment_active'),
                items: [
                  { id: 'archived', label: t('web.payment_archived') },
                  { id: 'refund', label: t('web.payment_pending_payout') },
                ],
              }),
              queryChipFilter({
                route,
                param: 'chronology',
                label: t('web.chronology'),
                value: oldest ? 'oldest' : null,
                allLabel: t('web.chronology_newest'),
                items: [{ id: 'oldest', label: t('web.chronology_oldest') }],
              }),
              queryChipFilter({
                route,
                param: 'queue',
                label: t('web.payment_ops_queue'),
                value: queue,
                allLabel: t('web.payment_ops_queue_all'),
                items: QUEUE_ORDER.map((one) => ({
                  id: one,
                  label: t(QUEUE_LABELS[one]),
                  ...(counts === null ? {} : { count: counts[one] }),
                })),
              }),
              queryChipFilter({
                route,
                param: 'gateway',
                label: t('web.payment_gateway'),
                value: gateway,
                allLabel: t('web.payment_ops_gateway_all'),
                items: PAYMENT_GATEWAY_PROVIDERS.map((one) => ({
                  id: one,
                  label: gatewayLabel(one),
                })),
              }),
              queryChipFilter({
                route,
                param: 'range',
                label: t('web.payment_ops_range'),
                value: range,
                allLabel: t('web.payment_ops_range_all'),
                items: RANGE_LABELS.map(([id, label]) => ({ id, label: t(label) })),
              }),
              queryChipFilter({
                route,
                param: 'state',
                label: t('web.payment_state'),
                value: state as PaymentState | null,
                allLabel: t('web.payments_filter_all'),
                items: PAYMENT_STATES.map((one) => ({ id: one, label: t(STATE_LABELS[one]) })),
              }),
              queryChipFilter({
                route,
                param: 'method',
                label: t('web.payment_method'),
                value: method as PaymentMethod | null,
                allLabel: t('web.payments_filter_all'),
                items: PAYMENT_METHODS.map((one) => ({ id: one, label: t(METHOD_LABELS[one]) })),
              }),
              queryChipFilter({
                route,
                param: 'disposition',
                label: t('web.payment_disposition'),
                value: disposition as ReceiptDisposition | null,
                allLabel: t('web.payments_filter_all'),
                items: RECEIPT_DISPOSITIONS.map((one) => ({
                  id: one,
                  label: t(DISPOSITION_LABELS[one]),
                })),
              }),
            ]}
            onClearAll={clearAll}
            savedViews={<SavedViewsMenu registration={paymentsViews(route)} />}
          />
          {/* The counts' own failure, said under the bar rather than drawn over the list —
              including a refresh that failed behind counts still on screen. */}
          {(queryState(attention) === 'error' || staleAfterError(attention)) && (
            <p className="muted small">{t('web.payment_ops_counts_error')}</p>
          )}
          {queue !== null && (
            <Disclosure className="lc-queue-hint" size="sm" summary={t('web.payment_queue_help')}>
              <p className="muted small">{t(QUEUE_HINTS[queue])}</p>
            </Disclosure>
          )}
        </div>

        <p className="muted small ca-list-note" hidden={toolbarHidden}>
          {t('web.payment_ops_no_force_paid')}
        </p>
        {mayBatch && selection.chosen.length > 0 && (
          <div className="form-actions" role="group" aria-label={t('web.payment_selected_actions')}>
            {bulkOperations
              .filter((operation) =>
                selection.chosen.some((row) => availableOperations(row).includes(operation)),
              )
              .map((operation) => (
                <Button
                  key={operation}
                  size="sm"
                  onClick={() => setBatch({ operation, rows: selection.chosen })}
                >
                  {t(operationLabels[operation])}
                </Button>
              ))}
          </div>
        )}
        {batch && canReadBatch && (
          <OperationDialog
            previewChanged={!mayBatch || batch.rows.some((row) => !paymentRows.includes(row))}
            {...batch}
            close={() => setBatch(null)}
            clear={selection.clear}
          />
        )}
        <StateSwitch query={payments} denied={denied}>
          {payments.data === undefined ? null : payments.data.payments.length === 0 ? (
            <Empty title={t('web.payments_empty')} />
          ) : (
            <>
              <DataTable
                displayOptions
                pageSelection={selection}
                stack
                caption={t('web.payment_ops_title')}
                columns={[...columns].sort((a, b) => {
                  const order = [
                    'reference',
                    'amount',
                    'state',
                    'situation',
                    'method',
                    'gateway',
                    'disposition',
                    'signal',
                    'select',
                  ];
                  return order.indexOf(a.key) - order.indexOf(b.key);
                })}
                rows={payments.data.payments}
                rowKey={(row) => row.id}
                // On a phone these facts sit behind the row's toggle, and an empty one is left out.
                rowClassName={(row) =>
                  [
                    row.gatewayProvider === null ? 'pay-no-gateway' : '',
                    row.receiptDisposition === null ? 'pay-no-disposition' : '',
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                dense
                sticky
                toolbar={
                  <ListExportBar
                    selection={selection}
                    columns={exportColumns}
                    filename="payments"
                    excel
                    allowed={currentPage}
                  />
                }
                detail={{ label: t('web.payment_row_detail'), render: rowDetail }}
              />

              <CursorPager
                order={oldest ? 'oldest-first' : 'newest-first'}
                shown={payments.data.payments.length}
                hasPrevious={cursor !== null}
                hasNext={payments.data.nextCursor !== null}
                onPrevious={() => setQuery(route, 'cursor', null)}
                onNext={() => setQuery(route, 'cursor', payments.data?.nextCursor ?? null)}
              />
            </>
          )}
        </StateSwitch>
      </Card>
    </>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

/**
 * What the customer SENT, and a way to look at it.
 *
 * A receipt is a claim with a file attached. Nothing here confirms a payment — the
 * confirm form below is the only thing that does, and it charges `receipts.review`
 * while this card charges `receipts.view`.
 *
 * The bytes are read through the API rather than from Telegram: the bot token stays in
 * the API process, and the file id a receipt stores is useless without it. The API
 * serves them as `application/octet-stream` with `nosniff` and `attachment`, so the
 * type shown here is decided from what the RECORD says it is and never from the
 * response — a customer's «receipt» that is really an SVG cannot become a script on
 * this origin.
 */
function ReceiptsCard({ paymentId, usesReceipts }: { paymentId: string; usesReceipts: boolean }) {
  const receipts = useQuery({
    queryKey: ['payment-receipts', paymentId],
    queryFn: () => fetchPaymentReceipts(paymentId),
  });
  const rows = receipts.data?.receipts ?? [];
  // A method that takes no receipts and has none shows no card, not an empty state.
  if (!usesReceipts && rows.length === 0) return null;

  return (
    <Card title={t('web.payment_receipts')}>
      <StateSwitch
        query={receipts}
        isEmpty={rows.length === 0}
        empty={<Empty variant="compact" title={t('web.payment_receipts_empty')} />}
      >
        <p className="muted small">{t('web.payment_receipts_note')}</p>
        <div className="receipt-list">
          {rows.map((receipt) => (
            <ReceiptRow key={receipt.id} paymentId={paymentId} receipt={receipt} />
          ))}
        </div>
      </StateSwitch>
    </Card>
  );
}

/** One receipt: what it is, when it arrived, and the control that fetches its bytes. */
function ReceiptRow({ paymentId, receipt }: { paymentId: string; receipt: PaymentReceiptView }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  /*
   * An object URL is a document-lifetime handle, so it is revoked when this row goes
   * away or replaces it. Without this, every open leaks the file until the tab closes.
   */
  useEffect(
    () => () => {
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    },
    [objectUrl],
  );

  /*
   * From the RECORD, never from the response, and for a PHOTO from `kind` ALONE.
   *
   * A photo carries no mime type: Telegram re-encodes it and declares none, so
   * `receiptFileOf` stores null rather than fabricating one. Requiring `image/` here
   * therefore made every real photo a download, and the fixture claiming `image/jpeg`
   * was the only thing that said otherwise.
   *
   * Safe without one because the ELEMENT decides: an `<img>` decodes an image or shows
   * nothing, and a script inside an SVG does not run when the SVG is an `<img>` source.
   * A DOCUMENT is a download whatever it claims to be.
   */
  const renderable = receipt.kind === 'PHOTO';
  /*
   * The Blob carries the record's type when the record has one and NOTHING otherwise —
   * never a type this code invented. An untyped blob in an `<img>` is sniffed by the
   * browser, which is the one place sniffing an image is what should happen.
   */
  const photoType =
    receipt.mimeType !== null && receipt.mimeType.startsWith('image/') ? receipt.mimeType : '';

  const load = useMutation({
    mutationFn: () => fetchPaymentReceiptBytes(paymentId, receipt.id),
    onSuccess: (blob) => {
      setFailed(false);
      setObjectUrl(
        URL.createObjectURL(
          new Blob([blob], {
            type: renderable ? photoType : 'application/octet-stream',
          }),
        ),
      );
    },
    onError: () => setFailed(true),
  });

  const size = receipt.fileSize === null ? null : splitBytes(BigInt(receipt.fileSize));

  return (
    <div className="receipt">
      <KV
        items={present([
          [
            t('web.payment_receipt_kind'),
            t(
              receipt.kind === 'PHOTO'
                ? 'web.payment_receipt_kind_photo'
                : 'web.payment_receipt_kind_document',
            ),
          ],
          [t('web.payment_receipt_file'), receipt.fileName],
          [t('web.payment_receipt_size'), size === null ? null : `${size.value} ${t(size.unit)}`],
          [t('web.payment_receipt_sent_at'), formatTimestamp(receipt.createdAt)],
        ])}
      />
      <div className="btn-group">
        <Button
          size="sm"
          icon={renderable ? 'eye' : 'download'}
          disabled={load.isPending}
          onClick={() => load.mutate()}
        >
          {t(renderable ? 'web.payment_receipt_view' : 'web.payment_receipt_download')}
        </Button>
      </div>
      {failed && (
        <Banner tone="warn" title={t('web.payment_receipt_failed')}>
          {t('web.payment_receipt_failed_hint')}
        </Banner>
      )}
      {objectUrl !== null &&
        (renderable ? (
          <img className="receipt-image" src={objectUrl} alt={t('web.payment_receipt_alt')} />
        ) : (
          <div className="btn-group">
            {/* The file the operator asked for, named as the customer sent it. */}
            <a className="btn sm" href={objectUrl} download={receipt.fileName ?? receipt.id}>
              {t('web.payment_receipt_save')}
            </a>
          </div>
        ))}
    </div>
  );
}

/**
 * Money going back, and how much of this payment is left to give back.
 *
 * `refundableMinor` is the SERVER's figure, rendered rather than recomputed. This tab
 * holds the rows it was handed and could subtract them, and the number it produced
 * would be a second opinion about money — the one an operator acts on if the two ever
 * disagreed. The server derives it inside a transaction under a lock on the payment,
 * which is also why a stale form here is refused rather than honoured.
 *
 * Two permissions, and they are not the same decision: `refunds.view` reads the history,
 * `refunds.issue` moves money. A reader who may see a refund does not get to make one.
 *
 * A wallet-funded refund arrives COMPLETED, because the ledger IS the wallet and its
 * credit committed in the same transaction. A manual transfer arrives
 * AWAITING_EXTERNAL and STAYS there until an operator says the money left — this
 * installation has no bank API, and a screen that reported otherwise would be the
 * silent success the whole lifecycle exists to refuse.
 */
function RefundsCard({
  paymentId,
  orderId,
  mayIssue,
  mayViewOrders,
}: {
  paymentId: string;
  /** The order this payment settled, or null for a top-up. */
  orderId: string | null;
  mayIssue: boolean;
  /** `orders.view`: whether the order's own state may be read to say it is REFUNDED. */
  mayViewOrders: boolean;
}) {
  const onLink = useLinkHandler();
  const notify = useToast();
  const queries = useQueryClient();
  const request = useSubmissionKey();
  const completion = useSubmissionKey();
  const abandonment = useSubmissionKey();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  /** Which AWAITING_EXTERNAL refund the operator is answering, and with what. */
  const [answering, setAnswering] = useState<string | null>(null);
  /** Which answer's dialog is open for `answering`; the request has its own. */
  const [answerKind, setAnswerKind] = useState<'complete' | 'abandon' | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [note, setNote] = useState('');
  const [externalReference, setExternalReference] = useState('');

  const refunds = useQuery({
    queryKey: ['refunds', paymentId],
    queryFn: () => fetchRefunds(paymentId),
  });
  const data = refunds.data;
  const rows = data?.refunds ?? [];

  /*
   * The ORDER, read rather than inferred (WP10 P3).
   *
   * A refund whose completed total reaches the payment moves the order PAID -> REFUNDED in
   * the same transaction. Whether that happened is the order's own state, and this reads
   * it — summing the rows above to decide it would be this tab's second opinion about
   * money, and it would be wrong for an order the automatic lane refunded. Without
   * `orders.view` nothing is said about the order at all.
   */
  const order = useQuery({
    queryKey: ['order', orderId],
    queryFn: () => fetchOrder(orderId ?? ''),
    enabled: mayViewOrders && orderId !== null,
  });
  const orderRefunded = order.data?.order.state === 'REFUNDED';
  /*
   * R12 F1 item 3: a refund that makes a service purchase or renewal whole SUSPENDS that
   * service on the panel. Warned before the operator confirms — and when the order cannot be
   * read (no `orders.view`), warned anyway: the server decides from the order, not this page.
   */
  const refundMaySuspendService =
    orderId !== null &&
    (order.data === undefined || REFUND_SUSPENDS_PURPOSES.has(order.data.order.purpose));

  const refresh = (response: RefundResponse) => {
    void response;
    void queries.invalidateQueries({ queryKey: ['refunds', paymentId] });
    /*
     * The WALLET too, and not only on the wallet channel.
     *
     * A wallet refund appends a ledger entry in the same transaction, so a balance
     * rendered from a cached query would be behind by exactly the amount just returned.
     * Invalidating unconditionally is cheaper than deciding per channel and cannot be
     * wrong in the direction that matters.
     */
    void queries.invalidateQueries({ queryKey: ['wallet'] });
    /*
     * And the ORDER: the refund that completes the payment moves it to REFUNDED in the
     * same transaction (WP10 P3), so a cached order would still say PAID.
     */
    void queries.invalidateQueries({ queryKey: ['order'] });
    void queries.invalidateQueries({ queryKey: ['orders'] });
    /*
     * And the payment's HISTORY, drawn on this same page: the refund just recorded is a
     * row in it, and a cached timeline would omit what the operator just did.
     */
    void queries.invalidateQueries({ queryKey: ['payment-timeline', paymentId] });
  };

  /*
   * After ANY error from the three refund commands. A refusal means the figures here were
   * stale, and a 5xx or a lost response may have committed, so the ledger is read again,
   * and so is the history beside it: a refund that committed behind a 5xx is a row there
   * too, and the refund card would otherwise show one the history omits (Codex review of
   * #81).
   */
  const rereadAfterError = () => {
    void queries.invalidateQueries({ queryKey: ['refunds', paymentId] });
    void queries.invalidateQueries({ queryKey: ['payment-timeline', paymentId] });
  };

  const issue = useMutation({
    mutationFn: () =>
      requestRefund({
        paymentId,
        // Bound to the amount AND the reason, so an edited figure is a new command
        // rather than a replay the store refuses as a payload mismatch.
        idempotencyKey: request.current({ paymentId, amount, reason }),
        amountMinor: digitsOf(amount),
        reason: reason.trim(),
      }),
    onSuccess: (response) => {
      request.settle();
      notify({ tone: 'ok', message: t('web.refund_requested') });
      setAmount('');
      setReason('');
      setIssueOpen(false);
      refresh(response);
    },
    /*
     * A 5xx may have committed. A fresh key on the retry would be a SECOND refund of
     * somebody's money — the one failure mode on this card that cannot be undone.
     */
    onError: (error) => {
      request.settleOn(error);
      /*
       * A refusal means the figures on this card were stale — the delivery started, or
       * another operator refunded — so they are re-read, and `refundable` becomes the
       * server's answer again rather than the one the form was drawn from.
       */
      rereadAfterError();
    },
  });

  const complete = useMutation({
    mutationFn: () => {
      if (answering === null) throw new Error('no refund is being answered');
      return completeRefund({
        refundId: answering,
        idempotencyKey: completion.current({ answering, note, externalReference }),
        note: note.trim(),
        externalReference: externalReference.trim() === '' ? null : externalReference.trim(),
      });
    },
    onSuccess: (response) => {
      completion.settle();
      notify({ tone: 'ok', message: t('web.refund_completed') });
      setAnswering(null);
      setAnswerKind(null);
      setNote('');
      setExternalReference('');
      refresh(response);
    },
    // A 5xx or a lost response may have committed, as on `issue` above.
    onError: (error) => {
      completion.settleOn(error);
      rereadAfterError();
    },
  });

  const abandon = useMutation({
    mutationFn: () => {
      if (answering === null) throw new Error('no refund is being answered');
      return failRefund({
        refundId: answering,
        idempotencyKey: abandonment.current({ answering, note }),
        note: note.trim(),
      });
    },
    onSuccess: (response) => {
      abandonment.settle();
      notify({ tone: 'ok', message: t('web.refund_failed_done') });
      setAnswering(null);
      setAnswerKind(null);
      setNote('');
      setExternalReference('');
      refresh(response);
    },
    onError: (error) => {
      abandonment.settleOn(error);
      rereadAfterError();
    },
  });

  const currency = data?.currency ?? 'IRT';
  const remaining = data === undefined ? 0n : BigInt(data.refundableMinor);
  const awaiting = rows.filter((row) => row.state === 'AWAITING_EXTERNAL');
  /*
   * Whether each form is ON SCREEN, decided once and used both to draw it and to
   * guard it (Codex review on PR #125). A refusal re-reads the ledger, and the
   * answer can take a form away — `refundable: false`, or the refund being answered
   * no longer AWAITING_EXTERNAL — while its typed strings stay in state. Guarded on
   * the strings alone, the page then asked "discard your changes?" about a form the
   * operator could no longer see. The strings are kept, not cleared: if the form
   * comes back, so does what was typed, and the guard with it.
   */
  const issueFormShown = data !== undefined && data.refundable && remaining > 0n && mayIssue;
  const answerFormShown =
    mayIssue && answering !== null && awaiting.some((row) => row.id === answering);
  const answeredRow = awaiting.find((row) => row.id === answering);

  /**
   * Opens one answer's dialog for one awaiting refund. Choosing ANOTHER refund starts a new
   * note: what was typed was about the refund it was typed for.
   */
  const openAnswer = (refundId: string, kind: 'complete' | 'abandon') => {
    if (refundId !== answering) {
      setNote('');
      setExternalReference('');
      complete.reset();
      abandon.reset();
    }
    setAnswering(refundId);
    setAnswerKind(kind);
  };

  // A typed refund or answer is lost by navigating away; the guard asks first.
  useUnsavedChanges(
    (issueFormShown && (amount.trim() !== '' || reason.trim() !== '')) ||
      (answerFormShown && (note.trim() !== '' || externalReference.trim() !== '')),
  );

  const columns: readonly Column<RefundView>[] = [
    {
      key: 'amount',
      header: t('web.refund_amount'),
      render: (row) => <Money value={{ amountMinor: row.amountMinor, currency: row.currency }} />,
    },
    {
      key: 'state',
      header: t('web.refund_state'),
      render: (row) => (
        <Badge tone={REFUND_STATE_TONES[row.state]} dot>
          {t(REFUND_STATE_LABELS[row.state])}
        </Badge>
      ),
    },
    {
      key: 'channel',
      header: t('web.refund_channel'),
      render: (row) => t(REFUND_CHANNEL_LABELS[row.channel]),
    },
    { key: 'reason', header: t('web.refund_reason'), wrap: true, render: (row) => row.reason },
    {
      key: 'requested',
      header: t('web.refund_requested_by'),
      render: (row) =>
        row.requestedByAdminId === null ? (
          <Dash />
        ) : (
          <IdText value={row.requestedByAdminId} display={row.requestedByAdminId.slice(0, 8)} />
        ),
    },
    {
      key: 'completed',
      header: t('web.refund_completed_by'),
      render: (row) =>
        // A SENTENCE for the one state where the absence is the point: nobody has said
        // the money left yet, which is a different fact from a missing value.
        row.state === 'AWAITING_EXTERNAL' ? (
          <span className="muted small">{t('web.refund_awaiting_hint')}</span>
        ) : row.completedByAdminId === null ? (
          <Dash />
        ) : (
          <IdText value={row.completedByAdminId} display={row.completedByAdminId.slice(0, 8)} />
        ),
    },
    {
      key: 'createdAt',
      header: t('web.refund_created_at'),
      wrap: 'tight',
      render: (row) => formatTimestamp(row.createdAt),
    },
    {
      key: 'completedAt',
      wrap: 'tight',
      header: t('web.refund_completed_at'),
      render: (row) => (row.completedAt === null ? <Dash /> : formatTimestamp(row.completedAt)),
    },
    {
      key: 'externalReference',
      wrap: 'tight',
      header: t('web.refund_external_reference'),
      render: (row) =>
        row.externalReference === null ? <Dash /> : <Ltr>{row.externalReference}</Ltr>,
    },
    ...(mayIssue && awaiting.length > 0
      ? [
          {
            key: 'answer',
            header: t('web.refund_answer_column'),
            wrap: true,
            render: (row: RefundView) =>
              row.state === 'AWAITING_EXTERNAL' ? (
                <RowActions wrap>
                  <Button size="sm" onClick={() => openAnswer(row.id, 'complete')}>
                    {t('web.refund_complete')}
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => openAnswer(row.id, 'abandon')}>
                    {t('web.refund_abandon')}
                  </Button>
                </RowActions>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <Card title={t('web.refunds')}>
      <StateSwitch query={refunds}>
        {data === undefined ? null : (
          <>
            <KV
              inline
              items={[
                [
                  t('web.refund_paid'),
                  <Money key="p" value={{ amountMinor: data.paidMinor, currency }} />,
                ],
                [
                  t('web.refund_consumed'),
                  <Money key="c" value={{ amountMinor: data.consumedMinor, currency }} />,
                ],
                [
                  t('web.refund_remaining'),
                  <Money key="r" value={{ amountMinor: data.refundableMinor, currency }} />,
                ],
              ]}
            />

            {/*
              NOT refundable at all is a different statement from nothing left, and the
              two get different sentences. A payment that never settled has no money to
              return; a GATEWAY payment has no channel in this release, and a screen
              that offered a button for it would promise a reversal nobody can perform.
            */}
            {!data.refundable && (
              <Banner tone="info">
                {t(
                  data.refusalReason === null
                    ? 'web.refund_unavailable'
                    : REFUND_REFUSAL_TEXT[data.refusalReason],
                )}
              </Banner>
            )}

            {/*
              What a full refund did and did NOT do (WP10 P3). The order's state is the
              server's; the sentence about the service is the design — a refund never
              suspends or terminates one, and the operator's own service action is the
              way to do either. Linked to the order, which is where its service is shown.
            */}
            {orderRefunded && orderId !== null && (
              <Banner tone="info" title={t('web.refund_order_refunded_title')}>
                <p>{t('web.refund_order_refunded_body')}</p>
                <a href={`/orders/${encodeURIComponent(orderId)}`} onClick={onLink}>
                  {t('web.refund_order_link')}
                </a>
              </Banner>
            )}

            {rows.length === 0 ? (
              <Empty variant="compact" title={t('web.refunds_empty')} />
            ) : (
              <DataTable
                columns={columns}
                rows={rows}
                rowKey={(row) => row.id}
                caption={t('web.refunds')}
                dense
              />
            )}

            {/*
              W3: the request is a button that opens a dialog with the same fields, hint,
              figures and rules; what was typed is kept while the dialog is closed. Without
              `refunds.issue` the sentence naming the permission stays on the card.
            */}
            {data.refundable &&
              remaining > 0n &&
              (mayIssue ? (
                <div className="form-actions">
                  <Button variant="primary" size="sm" onClick={() => setIssueOpen(true)}>
                    {t('web.refund_request_title')}
                  </Button>
                </div>
              ) : (
                // No disabled button: a disabled control and this sentence make the
                // same claim, and only one of them names the permission.
                <Banner tone="info">{t('web.refund_denied')}</Banner>
              ))}

            {/*
              The refusal is said inside the dialog while it is open, and on the card
              otherwise. A refusal re-reads the ledger, and for DELIVERY_IN_PROGRESS the
              server then answers `refundable: false` — which takes the dialog away. The
              card keeps the one sentence that said why.
            */}
            {issue.error !== null && !(issueOpen && issueFormShown) && (
              <Banner tone="danger">
                {refundMessageFor(issue.error)}
                <ErrorRef error={issue.error} />
              </Banner>
            )}

            <Modal
              open={issueOpen && issueFormShown}
              onClose={() => setIssueOpen(false)}
              title={t('web.refund_request_title')}
              foot={
                <>
                  <Button size="sm" onClick={() => setIssueOpen(false)}>
                    {t('web.money_cancel')}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={
                      issue.isPending || digitsOf(amount) === '0' || reason.trim().length < 3
                    }
                    onClick={() => issue.mutate()}
                  >
                    {t('web.refund_request')}
                  </Button>
                </>
              }
            >
              <p className="muted small">{t('web.refund_request_hint')}</p>
              {refundMaySuspendService && (
                <Banner tone="warn">{t('web.refund_full_suspends_service')}</Banner>
              )}
              <KV
                inline
                items={[
                  [
                    t('web.refund_remaining'),
                    <Money key="r" value={{ amountMinor: data.refundableMinor, currency }} />,
                  ],
                ]}
              />
              <div className="form-grid">
                <Field label={t('web.refund_amount_minor')} htmlFor="refund-amount">
                  <span className="ca-inline-control">
                    <Input
                      id="refund-amount"
                      size="sm"
                      dir="ltr"
                      value={amount}
                      inputMode="numeric"
                      maxLength={19}
                      onChange={(event) => setAmount(event.target.value)}
                    />
                    {/* The server's own remaining figure, not one computed here. */}
                    <Button size="sm" onClick={() => setAmount(data.refundableMinor)}>
                      {t('web.refund_amount_all')}
                    </Button>
                  </span>
                </Field>
                <Field label={t('web.refund_reason')} htmlFor="refund-reason">
                  <Input
                    id="refund-reason"
                    size="sm"
                    value={reason}
                    maxLength={500}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </Field>
              </div>
              {issue.error !== null && (
                <Banner tone="danger">
                  {refundMessageFor(issue.error)}
                  <ErrorRef error={issue.error} />
                </Banner>
              )}
            </Modal>

            {/*
              The manual channel's second step, and the reason `AWAITING_EXTERNAL`
              exists. An operator says the money left, or says it never will — and
              saying the second RELEASES the amount back to the refundable balance
              rather than deleting the evidence, which is the over-refund achieved by
              destroying the record. Each awaiting row carries both answers; each opens
              its own dialog, and the external reference is asked only where it is kept.
            */}
            <Modal
              open={answerFormShown && answerKind !== null}
              onClose={() => setAnswerKind(null)}
              title={t(answerKind === 'abandon' ? 'web.refund_abandon' : 'web.refund_complete')}
              {...(answerKind === 'abandon' ? { danger: true } : {})}
              foot={
                <>
                  <Button size="sm" onClick={() => setAnswerKind(null)}>
                    {t('web.money_cancel')}
                  </Button>
                  {answerKind === 'abandon' ? (
                    <button
                      type="button"
                      className="btn danger sm"
                      disabled={complete.isPending || abandon.isPending || note.trim().length < 3}
                      onClick={() => abandon.mutate()}
                    >
                      {t('web.refund_abandon')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn primary sm"
                      /*
                       * Either answer in flight disables BOTH, for the reason the
                       * confirm/reject pair carries: the two commands race one row
                       * with different keys, and the operator gets whichever the
                       * database serves second. Neither can be undone.
                       */
                      disabled={complete.isPending || abandon.isPending || note.trim().length < 3}
                      onClick={() => complete.mutate()}
                    >
                      {t('web.refund_complete')}
                    </button>
                  )}
                </>
              }
            >
              <p className="muted small">{t('web.refund_answer_hint')}</p>
              {answeredRow !== undefined && (
                <KV
                  inline
                  items={[
                    [
                      t('web.refund_answer_which'),
                      <span key="w">
                        <Money
                          value={{
                            amountMinor: answeredRow.amountMinor,
                            currency: answeredRow.currency,
                          }}
                        />{' '}
                        <CopyIdButton id={answeredRow.id} />
                      </span>,
                    ],
                  ]}
                />
              )}
              <div className="form-grid">
                <Field label={t('web.refund_answer_note')} htmlFor="refund-note">
                  <Input
                    id="refund-note"
                    size="sm"
                    value={note}
                    maxLength={500}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </Field>
                {answerKind === 'complete' && (
                  <Field
                    label={t('web.refund_external_reference')}
                    htmlFor="refund-external-reference"
                  >
                    <Input
                      id="refund-external-reference"
                      size="sm"
                      dir="ltr"
                      value={externalReference}
                      maxLength={140}
                      onChange={(event) => setExternalReference(event.target.value)}
                    />
                  </Field>
                )}
              </div>
              {/* R12 F1: the completion that makes the payment whole suspends the service too. */}
              {answerKind === 'complete' && refundMaySuspendService && (
                <Banner tone="warn">{t('web.refund_full_suspends_service')}</Banner>
              )}
              {complete.error !== null && (
                <Banner tone="danger">
                  {refundMessageFor(complete.error)}
                  <ErrorRef error={complete.error} />
                </Banner>
              )}
              {abandon.error !== null && (
                <Banner tone="danger">
                  {messageFor(abandon.error)}
                  <ErrorRef error={abandon.error} />
                </Banner>
              )}
            </Modal>
          </>
        )}
      </StateSwitch>
    </Card>
  );
}

export function PaymentDetailPage({
  focusCard,
  id,
  mayViewReceipts,
  mayViewRefunds,
  mayIssueRefunds,
  mayViewOrders = false,
  mayViewWallet = false,
  mayViewAudit = false,
  mayReconcile = false,
  mayReviewReceipts = false,
  mayCreditWallet = false,
  denied,
}: {
  id: string;
  focusCard?: string | null;
  /** `receipts.view`: reading evidence. Deciding it is Telegram's (Payment File 02 §10). */
  mayViewReceipts: boolean;
  /** `refunds.view`. Reading a refund history is not the same right as making one. */
  mayViewRefunds: boolean;
  /** `refunds.issue`. The CRITICAL half: it moves money. */
  mayIssueRefunds: boolean;
  /**
   * `orders.view`, for the one sentence the refund card says about the ORDER after a
   * full refund. Optional and false by default: without it the card says nothing about
   * an order it may not read.
   */
  mayViewOrders?: boolean;
  /**
   * `users.view`, the key the history's wallet section sits behind. Never used to draw or
   * hide anything here — the server decides what is withheld — only to make a change in it
   * a new question for the history card.
   */
  mayViewWallet?: boolean;
  /**
   * `audit.view` (`orders.view` is `mayViewOrders`): the history's AUDIT and ORDER sections
   * are decided by the server; these only make a change in either a new question for it.
   */
  mayViewAudit?: boolean;
  /**
   * `payments.reconcile`: resolving an `UNKNOWN` gateway payment from the provider's
   * recorded answer. The server charges it itself; this only decides whether the controls
   * are drawn, and without it the card names the permission instead.
   */
  mayReconcile?: boolean;
  /**
   * R12 F3 item 8: `receipts.review` — approving or rejecting a card-to-card receipt here (the
   * owner decided review happens in both the Web Admin and Telegram). The server charges it.
   */
  mayReviewReceipts?: boolean;
  /** `users.wallet.credit`: the credit-to-wallet disposition also needs this key. */
  mayCreditWallet?: boolean;
  denied: boolean;
}) {
  const onLink = useLinkHandler();
  const timelineSections = [
    mayViewReceipts ? 'receipts' : '',
    mayViewRefunds ? 'refunds' : '',
    mayViewWallet ? 'wallet' : '',
    mayViewOrders ? 'order' : '',
    mayViewAudit ? 'audit' : '',
  ].join(',');
  const payment = useQuery({
    queryKey: ['payment', id],
    queryFn: () => fetchPayment(id),
    enabled: !denied,
  });
  const row = payment.data?.payment;
  useEffect(() => {
    if (
      row &&
      focusCard &&
      ['receipts', 'review', 'refunds', 'reconcile', 'timeline', 'late'].includes(focusCard)
    ) {
      document.getElementById('pay-card-' + focusCard)?.scrollIntoView?.({ block: 'start' });
    }
  }, [row?.id, focusCard]);
  const usesReceipts =
    row !== undefined &&
    (row.method === 'MANUAL_TRANSFER' ||
      (row.gatewayInvoice !== null &&
        (row.gatewayInvoice.cardSeq !== null || row.gatewayInvoice.receiptSubmissions.length > 0)));
  // Legacy responses have no situation. On newer ones the server must offer review.
  const reviewOpen =
    row?.state === 'PENDING' &&
    row.method === 'MANUAL_TRANSFER' &&
    row.receiptDisposition === null &&
    (row.situation === null ||
      (row.situation.situation === 'RECEIPT_UNDER_REVIEW' &&
        row.situation.actions.includes('REVIEW_RECEIPT_IN_TELEGRAM')));
  const hasReview = mayReviewReceipts && reviewOpen;
  const [reviewDraft, setReviewDraft] = useState<string | null>(null);
  const [casePreview, setCasePreview] = useState<PaymentSummaryResponse | null>(null);
  const hasLateDecision = mayReconcile && (row?.situation?.actions ?? []).includes('LATE_DELIVER');
  const jumpTo = (anchor: string) =>
    document.getElementById(anchor)?.scrollIntoView?.({ block: 'start' });

  return (
    <>
      {row === undefined ? (
        <PageHead title={t('web.payment_detail')} />
      ) : (
        <PageHead
          title={
            <span className="ca-title-id">
              <Ltr>{paymentTrackingCode(row)}</Ltr>
              <CopyCodeButton code={paymentTrackingCode(row)} />
            </span>
          }
          // Demo parity: the state is part of the title, as the demo draws it.
          badge={
            <span className="ca-badges">
              <OutcomeBadge row={row} />
              {inProviderReview(row) && (
                <Badge tone="info">{t('web.payment_provider_review_badge')}</Badge>
              )}
            </span>
          }
        />
      )}

      <StateSwitch query={payment} denied={denied}>
        {row === undefined ? null : (
          <>
            <PaymentHeaderCard row={row} onLink={onLink} />
            {mayReconcile && row.caseReview && (
              <div className="form-actions">
                <CaseReviewBadge review={row.caseReview} />
                <Button size="sm" disabled={!payment.isSuccess} onClick={() => setCasePreview(row)}>
                  {t(operationLabels[row.caseReview.action])}
                </Button>
                {casePreview?.id === row.id && casePreview.caseReview && (
                  <OperationDialog
                    previewChanged={
                      !payment.isSuccess ||
                      casePreview.caseReview.revision !== row.caseReview.revision ||
                      casePreview.caseReview.action !== row.caseReview.action
                    }
                    rows={[casePreview]}
                    operation={casePreview.caseReview.action}
                    close={() => setCasePreview(null)}
                  />
                )}
              </div>
            )}
            {(row.state === 'UNKNOWN' || hasReview || hasLateDecision) && (
              /* The yellow strip (redesign PR-2): what waits for a decision on this payment. */
              <AttentionStrip>
                {row.state === 'UNKNOWN' && (
                  <span className="attn-item">{t('web.payment_unknown_banner')}</span>
                )}
                {hasReview && (
                  <button
                    type="button"
                    className="attn-item"
                    onClick={() => jumpTo('pay-card-review')}
                  >
                    {t('web.pay_attn_review')}
                  </button>
                )}
                {hasLateDecision && (
                  <button
                    type="button"
                    className="attn-item"
                    onClick={() => jumpTo('pay-card-late')}
                  >
                    {t('web.pay_attn_late')}
                  </button>
                )}
              </AttentionStrip>
            )}
            {inProviderReview(row) && row.providerReviewUntil !== null && (
              <Banner tone="info">
                {t('web.payment_provider_review_banner')}{' '}
                <strong>{formatTimestamp(row.providerReviewUntil)}</strong>
              </Banner>
            )}
            <KpiRow
              items={[
                {
                  key: 'amount',
                  label: t('web.payment_amount'),
                  value: <Money value={{ amountMinor: row.amount, currency: row.currency }} />,
                },
                ...(row.customerFee === null
                  ? []
                  : [
                      {
                        key: 'payable',
                        label: t('web.payment_transfer_payable'),
                        value: (
                          <Money
                            value={{ amountMinor: row.customerFee.payable, currency: row.currency }}
                          />
                        ),
                      },
                    ]),
                ...(row.receiptDisposition === null
                  ? []
                  : [
                      {
                        key: 'disposition',
                        label: t('web.payment_disposition'),
                        value: <DispositionBadge value={row.receiptDisposition} />,
                      },
                    ]),
                {
                  key: 'updated',
                  label: t('web.payment_updated_at'),
                  value: formatTimestamp(row.updatedAt),
                },
                ...(row.expiresAt === null
                  ? []
                  : [
                      {
                        key: 'expires',
                        label: t('web.payment_expires_at'),
                        value: formatTimestamp(row.expiresAt),
                      },
                    ]),
              ]}
            />
            <SituationCard
              value={row.situation}
              mayView={mayViewReceipts}
              mayReview={hasReview}
              mayCredit={mayCreditWallet}
            />
            {(() => {
              // The receipts card exists only where receipts are part of the method or one was
              // sent. Anywhere else it is gone, not an empty state: it then draws nothing at all
              // until a receipt is read, and sits in the full-width stack rather than the side.
              const showReceipts = mayViewReceipts && usesReceipts;
              const sideItems: readonly (readonly [string, ReactNode])[] = [
                /*
              An UNKNOWN gateway payment (TonPays Telegram §9.6.4): resolved from the
              provider's RECORDED answer, never from the operator's choice.
            */
                [
                  'reconcile',
                  row.state === 'UNKNOWN' && row.method === 'GATEWAY' && (
                    <div id="pay-card-reconcile" className="pay-anchor">
                      <ReconcileCard
                        key={row.id + ':' + (row.gatewayInvoice?.outcome ?? '')}
                        payment={row}
                        mayReconcile={mayReconcile}
                      />
                    </div>
                  ),
                ],
                /*
              NEXA-OWNER-BATCH-1 PR-5: a late completion on a route with a late-payment
              policy — deliver the service, or credit the wallet; each once, re-decided on the
              server under the payment's lock from the provider's recorded approval.
            */
                [
                  'late',
                  (row.situation?.actions ?? []).includes('LATE_DELIVER') && (
                    <div id="pay-card-late" className="pay-anchor">
                      <LateDecisionCard payment={row} mayDecide={mayReconcile} />
                    </div>
                  ),
                ],
                /*
              Card-to-card review (R12 F3 item 8): approve, reject and credit-to-wallet are
              also decided here, through the SAME services as the Telegram panel; the card
              asks first and draws only the controls the viewer's permissions allow.
            */
                [
                  'review',
                  (reviewOpen ||
                    (mayReviewReceipts &&
                      row.method === 'MANUAL_TRANSFER' &&
                      reviewDraft === row.id)) && (
                    <div id="pay-card-review" className="pay-anchor">
                      <ReceiptReviewCard
                        key={row.id}
                        resolved={!reviewOpen}
                        onDraft={setReviewDraft}
                        paymentId={row.id}
                        amountMinor={row.amount}
                        payableMinor={row.customerFee?.payable ?? null}
                        currency={row.currency}
                        mayView={mayViewReceipts}
                        mayReview={hasReview}
                        mayCredit={mayCreditWallet}
                      />
                    </div>
                  ),
                ],
                /*
              WHERE the customer was told to send it.
              Its own card because it is neither the payment nor the evidence: it is
              what the instructions SAID, frozen when the reference was issued, so it
              still answers "which account should this have arrived in" after the
              account has been renamed, edited or disabled. That is the reconciliation
              question, and until this card existed no operator screen could answer it.

              Absent for a wallet settlement and for a manual transfer issued before
              5A — both of which genuinely have no destination, which is why the card
              is hidden rather than filled with dashes.

              Four digits, never sixteen. `paymentDestinationViewSchema` is what stops
              the rest reaching this bundle at all.
            */
                [
                  'destination',
                  row.destination !== null && (
                    <Card title={t('web.payment_destination')}>
                      <p className="muted small">{t('web.payment_destination_last_hint')}</p>
                      <KV
                        items={[
                          [t('web.payment_destination_label'), row.destination.label],
                          [t('web.payment_destination_bank'), row.destination.bankName],
                          [t('web.payment_destination_holder'), row.destination.holderName],
                          [
                            t('web.payment_destination_card'),
                            <Ltr key="dc">{`\u2022\u2022\u2022\u2022 ${row.destination.cardLast4}`}</Ltr>,
                          ],
                          [
                            t('web.payment_destination_sheba'),
                            t(
                              row.destination.hasIban
                                ? 'web.payment_destination_sheba_given'
                                : 'web.payment_destination_sheba_absent',
                            ),
                          ],
                          [
                            t('web.payment_destination_account'),
                            <Copyable key="da" value={row.destination.accountId} />,
                          ],
                        ]}
                      />
                    </Card>
                  ),
                ],
                /*
              The top-up gift this payment promised (Payment File 02 §17, D5): the
              percentage SNAPSHOTTED from its route when it was created. Null for anything
              that is not a top-up, which is why the card is absent rather than dashed.
            */
                [
                  'topup',
                  row.topupCashbackPercent !== null && (
                    <Card title={t('web.payment_topup_gift')}>
                      <p className="strong">
                        <Num value={formatPercent(row.topupCashbackPercent)} />
                      </p>
                      <p className="muted small">{t('web.payment_topup_gift_hint')}</p>
                    </Card>
                  ),
                ],
                /*
              What the customer sent, when they sent anything.
              Its own card and its own permission: `receipts.view` reads the evidence,
              `receipts.review` decides. A reader who may see a payment does not
              automatically get to open a customer's bank screenshot.
            */
                [
                  'receipts',
                  showReceipts && (
                    <div id="pay-card-receipts" className="pay-anchor">
                      <ReceiptsCard paymentId={id} usesReceipts />
                    </div>
                  ),
                ],
              ];
              const mainItems: readonly (readonly [string, ReactNode])[] = [
                [
                  'detail',
                  <Card title={t('web.payment_detail')}>
                    <KV
                      columns
                      items={present([
                        /*
                         * The amount, what the customer had to TRANSFER (R6 item 4, from the
                         * payment's frozen snapshot), the receipt result, the last change and the
                         * expiry are the KPI row above (redesign PR-2); the facts below are
                         * what that row does not say.
                         */
                        [
                          t('web.payment_external_reference'),
                          row.externalReference === null ? null : (
                            <Copyable key="x" value={row.externalReference} />
                          ),
                        ],
                        [t('web.payment_created_at'), formatTimestamp(row.createdAt)],
                        [
                          t('web.payment_customer_signalled'),
                          row.customerSignalledAt === null ? (
                            // A SENTENCE, not a dash. "The customer has said nothing" is the
                            // answer here rather than a missing value, and it is the half of
                            // the picture a reviewer weighs before opening their bank.
                            <span key="cs" className="muted small">
                              {t('web.payment_customer_signalled_none')}
                            </span>
                          ) : (
                            formatTimestamp(row.customerSignalledAt)
                          ),
                        ],
                      ])}
                    />
                    {row.customerSignalledAt !== null && (
                      <p className="muted small">{t('web.payment_customer_signalled_hint')}</p>
                    )}
                  </Card>,
                ],
                [
                  'evidence',
                  (row.evidenceKind !== null ||
                    row.evidenceNote !== null ||
                    row.confirmedByAdminId !== null ||
                    row.confirmedAt !== null) && (
                    <Card title={t('web.payment_evidence_kind')}>
                      <KV
                        columns
                        items={present([
                          [
                            t('web.payment_evidence_kind'),
                            row.evidenceKind === null ? null : (
                              <CodeName
                                key="k"
                                value={row.evidenceKind}
                                labels={PAYMENT_EVIDENCE_KIND_LABELS}
                              />
                            ),
                          ],
                          [t('web.payment_evidence_note'), row.evidenceNote],
                          [
                            t('web.payment_reviewer'),
                            row.confirmedByAdminId === null ? null : (
                              <Copyable key="w" value={row.confirmedByAdminId} />
                            ),
                          ],
                          [
                            t('web.payment_confirmed_at'),
                            row.confirmedAt === null ? null : formatTimestamp(row.confirmedAt),
                          ],
                        ])}
                      />
                    </Card>
                  ),
                ],
                [
                  'resolution',
                  row.resolvedAt !== null && (
                    <Card title={t('web.payment_resolution')}>
                      <KV
                        columns
                        items={present([
                          [t('web.payment_resolved_at'), formatTimestamp(row.resolvedAt)],
                          [
                            t('web.payment_resolver'),
                            row.resolvedByAdminId === null ? null : (
                              <Copyable key="rw" value={row.resolvedByAdminId} />
                            ),
                          ],
                          [t('web.payment_resolution_note'), row.resolutionNote],
                        ])}
                      />
                    </Card>
                  ),
                ],
                [
                  'credit',
                  row.receiptCredit !== null && (
                    <Card title={t('web.payment_receipt_credit')}>
                      <KV
                        columns
                        items={present([
                          [
                            t('web.payment_receipt_credit_amount'),
                            <Money
                              key="ca"
                              value={{
                                amountMinor: row.receiptCredit.amountMinor,
                                currency: row.receiptCredit.currency,
                              }}
                            />,
                          ],
                          [
                            t('web.payment_receipt_credit_admin'),
                            <Copyable key="cw" value={row.receiptCredit.decidedByAdminId} />,
                          ],
                          [
                            t('web.payment_receipt_credit_at'),
                            formatTimestamp(row.receiptCredit.decidedAt),
                          ],
                          [t('web.payment_receipt_credit_note'), row.receiptCredit.note],
                        ])}
                      />
                      <p className="muted small">{t('web.payment_receipt_credit_hint')}</p>
                    </Card>
                  ),
                ],
                [
                  'amounts',
                  row.amounts !== null && (
                    <AmountsCard
                      value={row.amounts}
                      providerFigures={row.gatewayInvoice?.tetraPay?.figures != null}
                    />
                  ),
                ],
                [
                  'rate',
                  (row.gatewayInvoice?.rateProvenance ?? null) !== null && (
                    <RateProvenanceCard value={row.gatewayInvoice?.rateProvenance ?? null} />
                  ),
                ],
                [
                  'invoice',
                  row.gatewayInvoice !== null && (
                    <Card
                      title={t('web.payment_gateway_invoice')}
                      hint={t('web.payment_gateway_invoice_hint')}
                    >
                      {row.gatewayInvoice.tetraPay != null && (
                        <Disclosure size="sm" summary={t('web.tetrapay_settlement_details')}>
                          <TetraPaySettlementFacts evidence={row.gatewayInvoice.tetraPay} />
                        </Disclosure>
                      )}
                      {row.gatewayProvider === 'TONPAYS_V2' &&
                        row.gatewayInvoice.providerStatus === 'need_action_less' && (
                          <Banner tone="warn">{t('web.payment_v2_short')}</Banner>
                        )}
                      {row.gatewayProvider === 'TONPAYS_V2' &&
                        row.gatewayInvoice.creationState === 'CREATE_UNKNOWN' &&
                        row.gatewayInvoice.outcome === null && (
                          <Banner tone="warn">
                            {t('web.payment_absence_escalate')}{' '}
                            <Copyable value={row.gatewayInvoice.providerOrderId} />
                          </Banner>
                        )}
                      {row.gatewayInvoice.tonPaysV2 !== undefined && (
                        <TonPaysV2InvoiceFacts invoice={row.gatewayInvoice.tonPaysV2} />
                      )}
                      {row.gatewayInvoice.provider === 'TETRAPAY' &&
                        mayReconcile &&
                        row.gatewayInvoice.providerInvoiceId !== null && (
                          <TetraPayProductionStatus paymentId={row.id} />
                        )}
                      <Disclosure size="sm" summary={t('web.payment_tech_details')}>
                        <KV
                          items={[
                            [
                              t('web.payment_gateway_invoice_order_id'),
                              <Copyable key="po" value={row.gatewayInvoice.providerOrderId} />,
                            ],
                            [
                              t('web.payment_gateway_invoice_id'),
                              row.gatewayInvoice.providerInvoiceId === null ? (
                                <Dash key="pi" />
                              ) : (
                                <Copyable key="pi" value={row.gatewayInvoice.providerInvoiceId} />
                              ),
                            ],
                            /*
                             * The provider's own id for the CHARGE (Telegram Stars'
                             * `telegram_payment_charge_id`): what an operator reconciles or refunds by,
                             * so it is shown and copyable (Codex review of #85). Absent for a route
                             * that has none, rather than a dash that suggests one is missing.
                             */
                            ...(row.gatewayInvoice.providerChargeId === null
                              ? []
                              : [
                                  [
                                    t('web.payment_gateway_charge_id'),
                                    <Copyable
                                      key="pc"
                                      value={row.gatewayInvoice.providerChargeId}
                                    />,
                                  ] as [ReactNode, ReactNode],
                                ]),
                            /*
                             * NOWPayments: the provider payment a verified IPN (or the invoice's
                             * payment list) last named — what the next status read follows, and
                             * what an operator looks up in the NOWPayments dashboard.
                             */
                            ...(row.gatewayInvoice.hintedPaymentId === null
                              ? []
                              : [
                                  [
                                    t('web.payment_gateway_provider_payment_id'),
                                    <Copyable
                                      key="pp"
                                      value={row.gatewayInvoice.hintedPaymentId}
                                    />,
                                  ] as [ReactNode, ReactNode],
                                ]),
                            /*
                             * CentralPay: the integer the gateway knows this customer by —
                             * what an operator matches against CentralPay's own records.
                             */
                            ...(row.gatewayInvoice.providerUserId === null
                              ? []
                              : [
                                  [
                                    t('web.payment_gateway_provider_user_id'),
                                    <Copyable key="pu" value={row.gatewayInvoice.providerUserId} />,
                                  ] as [ReactNode, ReactNode],
                                ]),
                            [
                              t('web.payment_gateway_invoice_creation'),
                              <span key="cs">
                                <CodeName
                                  value={row.gatewayInvoice.creationState}
                                  labels={GATEWAY_CREATION_STATE_LABELS}
                                />
                                {row.gatewayInvoice.creationErrorCode === null ? null : (
                                  <>
                                    {' · '}
                                    <ErrorCodeLabel code={row.gatewayInvoice.creationErrorCode} />
                                  </>
                                )}
                              </span>,
                            ],
                            [
                              t('web.payment_gateway_invoice_status'),
                              <span key="st">
                                <CodeName
                                  value={row.gatewayInvoice.providerStatus}
                                  labels={PROVIDER_STATUS_LABELS}
                                />
                                {row.gatewayInvoice.providerPaid === null ? null : (
                                  <>
                                    {' · '}
                                    <span title={`paid=${String(row.gatewayInvoice.providerPaid)}`}>
                                      {t(providerPaidKey(row.gatewayInvoice.providerPaid))}
                                    </span>
                                  </>
                                )}
                              </span>,
                            ],
                            [
                              t('web.payment_gateway_invoice_last_inquiry'),
                              row.gatewayInvoice.lastInquiryAt === null ? (
                                <Dash key="li" />
                              ) : (
                                <span key="li">
                                  {formatTimestamp(row.gatewayInvoice.lastInquiryAt)}
                                  {row.gatewayInvoice.lastInquiryErrorCode === null ? null : (
                                    <>
                                      {' '}
                                      <ErrorCodeLabel
                                        code={row.gatewayInvoice.lastInquiryErrorCode}
                                      />
                                    </>
                                  )}
                                </span>
                              ),
                            ],
                            [
                              t('web.payment_gateway_invoice_webhook'),
                              <span key="wh">
                                <Ltr>{row.gatewayInvoice.webhookStatusHint ?? '—'}</Ltr>
                                {` · ${formatNumber(row.gatewayInvoice.webhookCount)}`}
                              </span>,
                            ],
                            [
                              t('web.payment_gateway_invoice_amounts'),
                              <Ltr key="am">
                                {`${row.gatewayInvoice.sentAmount} / ${row.gatewayInvoice.requestAmount ?? '—'} / ${row.gatewayInvoice.finalAmount ?? '—'} / ${row.gatewayInvoice.creditAmount ?? '—'} ${row.gatewayInvoice.providerUnit}`}
                              </Ltr>,
                            ],
                            ...creditAmountFacts(row.gatewayInvoice),
                            /*
                             * Package FX: how the provider figure was derived, and — for the central
                             * rate — the snapshot it was derived from: the quote, its source and
                             * times, the ratio and the effective figure per unit. Read from the
                             * invoice row, never recomputed from today's rate.
                             */
                            [
                              t('web.payment_gateway_invoice_policy'),
                              t(CONVERSION_POLICY_LABELS[row.gatewayInvoice.conversionPolicy]),
                            ],
                            ...(row.gatewayInvoice.fx === null
                              ? []
                              : [
                                  [
                                    t('web.payment_gateway_invoice_fx'),
                                    <Ltr key="fx">
                                      {`${row.gatewayInvoice.fx.rate} ${row.gatewayInvoice.fx.quoteCurrency}/${row.gatewayInvoice.fx.baseAsset} · ${row.gatewayInvoice.fx.source} · ${row.gatewayInvoice.fx.quoteState} · ${formatTimestamp(row.gatewayInvoice.fx.fetchedAt)} · ×${row.gatewayInvoice.fx.unitRatio} → ${row.gatewayInvoice.fx.effectiveRate} ${row.gatewayInvoice.fx.quoteCurrency}/${row.gatewayInvoice.providerUnit} · v${String(row.gatewayInvoice.fx.policyVersion)}`}
                                    </Ltr>,
                                  ] as [ReactNode, ReactNode],
                                ]),
                            [
                              t('web.payment_gateway_invoice_outcome'),
                              <Ltr key="oc">{row.gatewayInvoice.outcome ?? '—'}</Ltr>,
                            ],
                            [
                              t('web.payment_gateway_invoice_late'),
                              row.gatewayInvoice.lateCompletionObservedAt === null ? (
                                <Dash key="lt" />
                              ) : (
                                <Badge key="lt" tone="warn">
                                  {formatTimestamp(row.gatewayInvoice.lateCompletionObservedAt)}
                                </Badge>
                              ),
                            ],
                            ...reviewFacts(row),
                            ...tonPaysV2RetryFacts(row.gatewayInvoice.tonPaysV2),
                            ...cardTransferFacts(row.gatewayInvoice),
                            ...providerNextStepFacts(row.gatewayInvoice),
                          ]}
                        />
                      </Disclosure>
                    </Card>
                  ),
                ],
              ];
              /*
               * Redesign PR-2: cards side by side are the same height, row by row — the payment's
               * own cards on the main side, the decision and evidence cards beside them. Each
               * row pairs the next main card with the next side card; a card with no partner
               * runs the whole row. Nothing is dropped: every card of the old two columns is here.
               */
              const mains = mainItems.filter(([, node]) => node !== false && node !== null);
              const sides = sideItems.filter(([, node]) => node !== false && node !== null);
              const rowCount = Math.max(mains.length, sides.length);
              return (
                <CardRows
                  rows={Array.from({ length: rowCount }, (_, index) => {
                    const main = mains[index];
                    const side = sides[index];
                    return main === undefined && side !== undefined
                      ? { key: side[0], main: side[1] }
                      : {
                          key: main?.[0] ?? String(index),
                          main: main?.[1],
                          ...(side === undefined ? {} : { side: side[1] }),
                        };
                  })}
                />
              );
            })()}
            {mayViewReceipts && !usesReceipts && (
              <ReceiptsCard paymentId={id} usesReceipts={false} />
            )}
            {/*
              Money going BACK, under its own two permissions.
              Placed after the evidence and before the decision forms, because that is
              the order an operator reads in: what arrived, what was sent back, and only
              then what is left to decide. Hidden entirely without `refunds.view` — a
              refund history is financial evidence about a customer.
            */}
            {mayViewRefunds && (
              <div id="pay-card-refunds" className="pay-anchor">
                <RefundsCard
                  paymentId={id}
                  orderId={row.orderId}
                  mayIssue={mayIssueRefunds}
                  mayViewOrders={mayViewOrders}
                />
              </div>
            )}
            {/*
              What has happened to this payment, in order (WP17). Read-only, and its own
              request: the server decides which sections this viewer may see and names the
              ones it withheld, so the card never guesses from the permissions it was given.
              It is handed the state this page read, and reads whichever side is older again
              when the two disagree.
            */}
            <div className="pay-anchor" id="pay-card-timeline" />
            <PaymentTimelineCard
              paymentId={id}
              paymentState={row.state}
              signalled={row.customerSignalledAt !== null}
              sections={timelineSections}
            />
            <Card tone="muted">
              <p className="muted small">{t('web.payment_not_settled_here')}</p>
            </Card>
            <TechnicalIds id={row.id} />
          </>
        )}
      </StateSwitch>
    </>
  );
}

type PaymentDetail = PaymentDetailResponse;
type GatewayInvoiceDetail = NonNullable<PaymentDetail['gatewayInvoice']>;

function TonPaysV2InvoiceFacts({ invoice }: { invoice: TonPaysV2InvoiceDiagnostics }) {
  const amounts = [
    ['web.payment_tonpays_v2_request', invoice.requestAmount],
    ['web.payment_tonpays_v2_final', invoice.finalAmount],
    ['web.payment_tonpays_v2_paid', invoice.paidAmount],
    ['web.payment_tonpays_v2_remaining', invoice.remainingAmount],
    ['web.payment_tonpays_v2_payer_fee', invoice.payerFee],
    ['web.payment_tonpays_v2_merchant_fee', invoice.merchantFee],
    ['web.payment_tonpays_v2_unique_adjustment', invoice.uniqueAmountAdjustment],
    ['web.payment_tonpays_v2_overpayment', invoice.overpaymentAmount],
  ] as const;
  const items: [ReactNode, ReactNode][] = amounts.map(([label, amountMinor]) => [
    t(label),
    amountMinor === null ? <Dash /> : <Money value={{ amountMinor, currency: invoice.currency }} />,
  ]);
  if (invoice.lastSuccessfulInquiryAt !== undefined)
    items.push([
      t('web.payment_v2_last_success'),
      invoice.lastSuccessfulInquiryAt ? formatTimestamp(invoice.lastSuccessfulInquiryAt) : <Dash />,
    ]);
  if (invoice.refundPageAvailable)
    items.push([t('web.payment_manage_track'), t('web.payment_v2_refund_page')]);
  items.push([
    t('web.payment_tonpays_v2_refund_status'),
    invoice.refundStatus === null ? <Dash /> : t(TONPAYS_V2_REFUND_LABELS[invoice.refundStatus]),
  ]);
  return (
    <Disclosure size="sm" summary={t('web.payment_tonpays_v2_provider_facts')}>
      <KV items={items} />
    </Disclosure>
  );
}

function tonPaysV2RetryFacts(
  invoice: TonPaysV2InvoiceDiagnostics | undefined,
): [string, ReactNode][] {
  if (invoice === undefined) return [];
  return [
    [t('web.payment_tonpays_v2_creation_attempts'), <Num value={invoice.creationAttempts} />],
    [
      t('web.payment_tonpays_v2_creation_retry'),
      invoice.creationRetryAt === null ? <Dash /> : formatTimestamp(invoice.creationRetryAt),
    ],
    [t('web.payment_tonpays_v2_inquiry_attempts'), <Num value={invoice.inquiryAttempts} />],
    [
      t('web.payment_tonpays_v2_next_inquiry'),
      invoice.nextInquiryAt === null ? <Dash /> : formatTimestamp(invoice.nextInquiryAt),
    ],
  ];
}

/** When the provider's review opened and when it ends (§9.6). Absent for any other payment. */
function reviewFacts(row: PaymentDetail): [string, ReactNode][] {
  if (row.providerReviewStartedAt === null || row.providerReviewUntil === null) return [];
  return [
    [
      t('web.payment_provider_review_window'),
      <span key="rw">
        {formatTimestamp(row.providerReviewStartedAt)}
        {' → '}
        {formatTimestamp(row.providerReviewUntil)}
      </span>,
    ],
  ];
}

/**
 * A card-transfer attempt's two lanes (TonPays Telegram §10): which card is current — its
 * sequence and when it arrived, never its number — the last card change, and what happened
 * to each receipt. States and codes only: the receipt itself never reaches this page.
 */
function cardTransferFacts(invoice: GatewayInvoiceDetail): [string, ReactNode][] {
  if (invoice.cardSeq === null && invoice.receiptSubmissions.length === 0) return [];
  const change = invoice.latestCardChange;
  return [
    [
      t('web.payment_gateway_card'),
      invoice.cardSeq === null ? (
        <Dash key="cs" />
      ) : (
        <span key="cs">
          <Ltr>{`#${String(invoice.cardSeq)}`}</Ltr>
          {invoice.cardReceivedAt === null ? null : ` · ${formatTimestamp(invoice.cardReceivedAt)}`}
          {invoice.cardChangeExhausted === true ? (
            <>
              {' '}
              <Badge tone="neutral">{t('web.payment_gateway_card_change_exhausted')}</Badge>
            </>
          ) : null}
        </span>
      ),
    ],
    [
      t('web.payment_gateway_card_change'),
      change === null ? (
        <Dash key="cc" />
      ) : (
        <span key="cc">
          <CodeName value={change.state} labels={GATEWAY_CARD_CHANGE_STATE_LABELS} />
          {change.errorCode === null ? null : (
            <>
              {' · '}
              <ErrorCodeLabel code={change.errorCode} />
            </>
          )}
          {` · ${formatTimestamp(change.requestedAt)}`}
        </span>
      ),
    ],
    [
      t('web.payment_gateway_receipts'),
      invoice.receiptSubmissions.length === 0 ? (
        <Dash key="rs" />
      ) : (
        <span key="rs">
          {invoice.receiptSubmissions.map((one) => (
            <div key={one.id}>
              <CodeName value={one.state} labels={GATEWAY_RECEIPT_SUBMISSION_STATE_LABELS} />
              {one.errorCode === null ? null : (
                <>
                  {' · '}
                  <ErrorCodeLabel code={one.errorCode} />
                </>
              )}
              {one.providerStatus === null ? null : (
                <>
                  {' · '}
                  <CodeName value={one.providerStatus} labels={PROVIDER_STATUS_LABELS} />
                </>
              )}
              {` · ${formatTimestamp(one.createdAt)}`}
              {one.openedReview ? (
                <>
                  {' '}
                  <Badge tone="info">{t('web.payment_gateway_receipt_opened_review')}</Badge>
                </>
              ) : null}
            </div>
          ))}
        </span>
      ),
    ],
  ];
}

/**
 * R9 C1: the webhook's `credit_amount` on its own line, labelled, with a flag when it is
 * neither the principal nor what Nexa invoiced (the server decides). Metadata: never credited.
 */
function creditAmountFacts(invoice: GatewayInvoiceDetail): [string, ReactNode][] {
  if (invoice.creditAmount === null) return [];
  return [
    [
      t('web.payment_gateway_credit_amount'),
      <span key="ca">
        <Ltr>{`${invoice.creditAmount} ${invoice.providerUnit}`}</Ltr>
        {invoice.creditAmountDiffers ? (
          <>
            {' '}
            <Badge tone="warn">{t('web.payment_gateway_credit_amount_differs')}</Badge>
          </>
        ) : null}
        <div className="muted small">{t('web.payment_gateway_credit_amount_note')}</div>
      </span>,
    ],
  ];
}

/** A provider cancel or refund request: its state, its code, when it was asked. */
function providerRequestLine(request: {
  readonly state: GatewayProviderRequestState;
  readonly errorCode: string | null;
  readonly requestedAt: string;
}): ReactNode {
  return (
    <>
      <CodeName value={request.state} labels={GATEWAY_PROVIDER_REQUEST_STATE_LABELS} />
      {request.errorCode === null ? null : (
        <>
          {' · '}
          <ErrorCodeLabel code={request.errorCode} />
        </>
      )}
      {` · ${formatTimestamp(request.requestedAt)}`}
    </>
  );
}

/**
 * R9 C1: what TonPays last said the customer owes next — the remainder of an underpaid invoice
 * or a refund card for an overpaid one — as the provider worded it (never what Nexa settles),
 * and the customer's refund-card and cancel requests. Nothing is drawn for a fact not reported.
 */
function providerNextStepFacts(invoice: GatewayInvoiceDetail): [string, ReactNode][] {
  const rows: [string, ReactNode][] = [];
  const need = invoice.providerNeed;
  if (need !== null && need.need !== null) {
    rows.push([
      t('web.payment_gateway_next_step'),
      <Badge key="ns" tone="warn">
        {t(
          need.need === 'LESS' ? 'web.payment_gateway_need_less' : 'web.payment_gateway_need_more',
        )}
      </Badge>,
    ]);
    if (need.need === 'LESS') {
      rows.push([
        t('web.payment_gateway_remaining'),
        need.remainingAmount === null ? (
          <Dash key="ra" />
        ) : (
          <Ltr key="ra">{`${need.remainingAmount} ${invoice.providerUnit}`}</Ltr>
        ),
      ]);
      rows.push([
        t('web.payment_gateway_remaining_invoice'),
        need.remainingInvoiceId === null ? (
          <Dash key="ri" />
        ) : (
          <Copyable key="ri" value={need.remainingInvoiceId} />
        ),
      ]);
      rows.push([
        t('web.payment_gateway_remaining_receipt'),
        need.remainingReceiptReceived === null ? (
          <Dash key="rr" />
        ) : (
          <span key="rr">
            {t(
              need.remainingReceiptReceived
                ? 'web.payment_gateway_remaining_receipt_received'
                : 'web.payment_gateway_remaining_receipt_missing',
            )}
          </span>
        ),
      ]);
    } else {
      rows.push([
        t('web.payment_gateway_refund_amount'),
        need.refundAmount === null ? (
          <Dash key="fa" />
        ) : (
          <span key="fa">
            <Ltr>{`${need.refundAmount} ${invoice.providerUnit}`}</Ltr>
            {need.refundPending === true ? (
              <>
                {' '}
                <Badge tone="info">{t('web.payment_gateway_refund_pending')}</Badge>
              </>
            ) : null}
          </span>
        ),
      ]);
    }
  }
  const refund = invoice.latestRefund;
  if (refund !== null) {
    rows.push([
      t('web.payment_gateway_refund_request'),
      <span key="rq">
        {refund.refundCardMasked === null ? null : (
          <>
            <Ltr>{refund.refundCardMasked}</Ltr>
            {' · '}
          </>
        )}
        {providerRequestLine(refund)}
      </span>,
    ]);
  }
  const cancel = invoice.latestCancel;
  if (cancel !== null) {
    rows.push([
      t('web.payment_gateway_cancel_request'),
      <span key="cq">
        {providerRequestLine(cancel)}
        {' · '}
        {t(
          cancel.byNexa
            ? 'web.payment_gateway_cancel_by_nexa'
            : 'web.payment_gateway_cancel_by_customer',
        )}
      </span>,
    ]);
  }
  return rows;
}

/**
 * Resolving an `UNKNOWN` gateway payment (TonPays Telegram audit §9.6.4).
 *
 * The provider's RECORDED answer is shown first because it is the only thing that can
 * decide: the server refuses CONFIRMED without a recorded `completed` + `paid`, and FAILED
 * without a recorded `rejected`/`expired`/`canceled`. "Ask again" writes a request for the
 * worker's next inquiry and decides nothing. Both commands carry an idempotency key bound
 * to what was submitted, kept across a 5xx so a retry is a replay and never a second move.
 */
function ReconcileCard({
  payment,
  mayReconcile,
}: {
  payment: PaymentDetail;
  mayReconcile: boolean;
}) {
  const notify = useToast();
  const queries = useQueryClient();
  const decision = useSubmissionKey();
  const asking = useSubmissionKey();
  const [note, setNote] = useState('');
  /** Which decision's dialog is open. */
  const [deciding, setDeciding] = useState<'CONFIRMED' | 'FAILED' | null>(null);
  const invoice = payment.gatewayInvoice;
  const credited =
    invoice?.outcome === 'LATE_CREDITED' || payment.situation?.situation === 'LATE_CREDITED';
  const ask = !credited && payment.operations?.includes('REFRESH') === true;
  const recordedSettlement =
    invoice?.outcome === 'SETTLED' || invoice?.outcome === 'ALREADY_SETTLED';
  const canDecide = !recordedSettlement && payment.queues.includes('NEEDS_RECONCILIATION');
  // Older servers omitted operations on detail. Retain the recorded approval
  // prompt there, but do not infer a V2 failure from raw status or a balance.
  const showApproval =
    !credited &&
    !recordedSettlement &&
    invoice?.providerPaid === true &&
    (canDecide || payment.operations === undefined) &&
    (invoice.provider !== 'TONPAYS_V2' || invoice.providerStatus === 'approved');
  const showFailure = canDecide && invoice !== null && !showApproval;
  const failureLabel = t(credited ? 'web.payment_close_credited' : 'web.payment_reconcile_fail');
  const hint = t(
    credited && canDecide ? 'web.payment_close_credited_hint' : 'web.payment_reconcile_hint',
  );
  const decidingAllowed =
    deciding === 'FAILED' ? showFailure : deciding === 'CONFIRMED' && showApproval;

  const refresh = () => {
    void queries.invalidateQueries({ queryKey: ['payment', payment.id] });
    void queries.invalidateQueries({ queryKey: ['payments'] });
    void queries.invalidateQueries({ queryKey: ['payment-attention'] });
    void queries.invalidateQueries({ queryKey: ['nav-counters'] });
    void queries.invalidateQueries({ queryKey: ['payment-timeline', payment.id] });
    void queries.invalidateQueries({ queryKey: ['order'] });
    void queries.invalidateQueries({ queryKey: ['wallet'] });
  };

  const reconcile = useMutation({
    meta: { queue: 'payments' },
    mutationFn: (to: 'CONFIRMED' | 'FAILED') =>
      reconcilePayment({
        paymentId: payment.id,
        idempotencyKey: decision.current({ id: payment.id, to, note }),
        to,
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      }),
    onSuccess: () => {
      decision.settle();
      notify({ tone: 'ok', message: t('web.payment_reconcile_done') });
      setNote('');
      setDeciding(null);
      refresh();
    },
    onError: (error) => {
      decision.settleOn(error);
      refresh();
    },
  });

  const reinquire = useMutation({
    mutationFn: () =>
      reinquirePayment({
        paymentId: payment.id,
        idempotencyKey: asking.current({ id: payment.id }),
      }),
    onSuccess: (response) => {
      asking.settle();
      notify({
        tone: 'ok',
        message: t(
          response.requested ? 'web.payment_reinquire_done' : 'web.payment_reinquire_recent',
        ),
      });
      refresh();
    },
    onError: (error) => {
      asking.settleOn(error);
    },
  });

  useUnsavedChanges(mayReconcile && note.trim() !== '');
  const busy = reconcile.isPending || reinquire.isPending;

  /** The recorded answer, in words: the provider's status, and whether money arrived. */
  const evidence =
    invoice === null ? (
      <Dash key="ev" />
    ) : (
      <span key="ev">
        <CodeName value={invoice.providerStatus} labels={PROVIDER_STATUS_LABELS} />
        {' · '}
        {invoice.providerPaid === null ? (
          <Dash />
        ) : (
          <span title={`paid=${String(invoice.providerPaid)}`}>
            {t(providerPaidKey(invoice.providerPaid))}
          </span>
        )}
      </span>
    );
  const evidenceFacts: [string, ReactNode][] = [
    [t('web.payment_reconcile_evidence'), evidence],
    [
      t('web.payment_gateway_invoice_last_inquiry'),
      invoice?.lastInquiryAt == null ? (
        <Dash key="li" />
      ) : (
        <span key="li">{formatTimestamp(invoice.lastInquiryAt)}</span>
      ),
    ],
  ];

  return (
    <Card title={t('web.payment_reconcile_title')} hint={hint}>
      <KV items={evidenceFacts} />
      {mayReconcile ? (
        <>
          {/*
            W3: the two decisions open a dialog with the rule, the recorded answer and the
            note; the server's refusal of a decision the answer does not support is said
            inside it. "Ask again" decides nothing and still runs at once.
          */}
          <div className="form-actions">
            {showApproval && (
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => setDeciding('CONFIRMED')}
              >
                {t('web.payment_reconcile_confirm')}
              </Button>
            )}
            {showFailure && (
              <Button size="sm" disabled={busy} onClick={() => setDeciding('FAILED')}>
                {failureLabel}
              </Button>
            )}
            {ask && (
              <Button size="sm" disabled={busy} onClick={() => reinquire.mutate()}>
                {t('web.payment_reinquire')}
              </Button>
            )}
            {!ask && !showFailure && !showApproval && (
              <Banner tone="info">
                {t(
                  recordedSettlement
                    ? 'web.payment_settled_discrepancy'
                    : 'web.payment_reconcile_wait',
                )}
              </Banner>
            )}
          </div>
          {reconcile.error !== null && deciding === null && (
            <Banner tone="danger">
              {messageFor(reconcile.error)}
              <ErrorRef error={reconcile.error} />
            </Banner>
          )}
          {reinquire.error !== null && (
            <Banner tone="danger">
              {messageFor(reinquire.error)}
              <ErrorRef error={reinquire.error} />
            </Banner>
          )}
          <Modal
            open={decidingAllowed}
            onClose={() => setDeciding(null)}
            title={deciding === 'FAILED' ? failureLabel : t('web.payment_reconcile_confirm')}
            foot={
              <>
                <Button size="sm" onClick={() => setDeciding(null)}>
                  {t('web.money_cancel')}
                </Button>
                <Button
                  variant={deciding === 'FAILED' ? 'default' : 'primary'}
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (deciding !== null && decidingAllowed) reconcile.mutate(deciding);
                  }}
                >
                  {deciding === 'FAILED' ? failureLabel : t('web.payment_reconcile_confirm')}
                </Button>
              </>
            }
          >
            <p className="muted small">{hint}</p>
            <KV items={evidenceFacts} />
            <Field label={t('web.payment_reconcile_note')} htmlFor="reconcile-note">
              <Input
                id="reconcile-note"
                size="sm"
                value={note}
                maxLength={500}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
            {reconcile.error !== null && (
              <Banner tone="danger">
                {messageFor(reconcile.error)}
                <ErrorRef error={reconcile.error} />
              </Banner>
            )}
          </Modal>
        </>
      ) : (
        <Banner tone="info">{t('web.payment_reconcile_denied')}</Banner>
      )}
    </Card>
  );
}

/**
 * NEXA-OWNER-BATCH-1 PR-5: the two decisions on a late completion. «تحویل سرویس» delivers the
 * order's service as if it had been paid on time — at the order's own total, when the product
 * still sells, the payment covers it, the panel has room and the customer is not blocked —
 * and otherwise credits the wallet; «به کیف پول» credits the payment's own amount. Each asks
 * first (the ops-group message's buttons open the matching dialog: `?late=deliver|wallet`),
 * carries one idempotency key per attempt, and is refused by the server if the payment was
 * already delivered or credited — by another operator, or by a late callback.
 */
function LateDecisionCard({ payment, mayDecide }: { payment: PaymentDetail; mayDecide: boolean }) {
  const notify = useToast();
  const queries = useQueryClient();
  const submission = useSubmissionKey();
  const [deciding, setDeciding] = useState<'DELIVER' | 'WALLET' | null>(() => {
    if (!mayDecide || typeof window === 'undefined') return null;
    const asked = new URLSearchParams(window.location.search).get('late');
    return asked === 'deliver' ? 'DELIVER' : asked === 'wallet' ? 'WALLET' : null;
  });
  const decide = useMutation({
    meta: { queue: 'payments' },
    mutationFn: (choice: 'DELIVER' | 'WALLET') =>
      decideLatePayment({
        paymentId: payment.id,
        idempotencyKey: submission.current({ id: payment.id, choice }),
        choice,
      }),
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.payment_late_decision_done') });
      setDeciding(null);
      void queries.invalidateQueries({ queryKey: ['payment', payment.id] });
      void queries.invalidateQueries({ queryKey: ['payments'] });
      void queries.invalidateQueries({ queryKey: ['payment-timeline', payment.id] });
      void queries.invalidateQueries({ queryKey: ['wallet'] });
    },
    onError: (error) => {
      submission.settleOn(error);
      void queries.invalidateQueries({ queryKey: ['payment', payment.id] });
    },
  });
  const title = (choice: 'DELIVER' | 'WALLET') =>
    t(choice === 'DELIVER' ? 'web.payment_late_deliver' : 'web.payment_late_to_wallet');
  return (
    <Card title={t('web.payment_late_decision_title')} hint={t('web.payment_late_decision_hint')}>
      {mayDecide ? (
        <>
          <div className="form-actions">
            <Button
              variant="primary"
              size="sm"
              disabled={decide.isPending}
              onClick={() => setDeciding('DELIVER')}
            >
              {title('DELIVER')}
            </Button>
            <Button size="sm" disabled={decide.isPending} onClick={() => setDeciding('WALLET')}>
              {title('WALLET')}
            </Button>
          </div>
          {decide.error !== null && deciding === null && (
            <Banner tone="danger">
              {messageFor(decide.error)}
              <ErrorRef error={decide.error} />
            </Banner>
          )}
          <Modal
            open={deciding !== null}
            onClose={() => setDeciding(null)}
            title={deciding === null ? '' : title(deciding)}
            foot={
              <>
                <Button size="sm" onClick={() => setDeciding(null)}>
                  {t('web.money_cancel')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={decide.isPending}
                  onClick={() => {
                    if (deciding !== null) decide.mutate(deciding);
                  }}
                >
                  {deciding === null ? '' : title(deciding)}
                </Button>
              </>
            }
          >
            <p className="small">
              {t(
                deciding === 'WALLET'
                  ? 'web.payment_late_to_wallet_explain'
                  : 'web.payment_late_deliver_explain',
              )}
            </p>
            {decide.error !== null && (
              <Banner tone="danger">
                {messageFor(decide.error)}
                <ErrorRef error={decide.error} />
              </Banner>
            )}
          </Modal>
        </>
      ) : (
        <Banner tone="info">{t('web.payment_late_decision_denied')}</Banner>
      )}
    </Card>
  );
}

/** Re-exported so the shell can read a query's state without importing the page's guts. */
export { queryState };
