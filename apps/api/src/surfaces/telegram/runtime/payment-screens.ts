// The payment screens: a gateway attempt, a card transfer, a provider's need, a refusal.
// Pure renderers, moved verbatim out of bot-runtime.ts, which still re-exports their names.
import {
  COMMERCE_ERROR_CODES,
  type InlineButtonKey,
  isNexaError,
  money,
  type Money,
  PAYMENT_GATEWAY_DESCRIPTORS,
  type PaymentGatewayProvider,
  paymentRouteAmountLimitDetailsSchema,
  paymentTrackingCode,
  PERSIAN_THOUSANDS,
  plainAmount,
  RIALIT_AMOUNT_OUT_OF_RANGE_STORED,
  RIALIT_DOUBLE_FEE_STORED,
  RIALIT_PAYER_AMOUNT_MISMATCH_STORED,
  RIALIT_PAYER_AMOUNT_UNREADABLE_STORED,
  type TemplateKey,
  TETRAPAY_AMOUNT_OUT_OF_RANGE_STORED,
  TETRAPAY_DAILY_LIMIT_STORED,
  TONPAYS_TELEGRAM_STATUS_LESS,
  TONPAYS_TELEGRAM_STATUS_MORE,
} from '@nexa/contracts';
import type { PaymentRecord } from '../../../modules/commerce/payments/application/ports.js';
import type { CustomerButton } from '../../../modules/commerce/messaging/application/ports.js';
import { inlineLabel } from '../../../modules/commerce/messaging/application/inline-buttons.js';
import type { GatewayAttempt } from '../../../modules/commerce/payments/application/payment.service.js';
import type {
  GatewayAttemptView,
  GatewayCardFacts,
} from '../../../modules/commerce/payments/application/gateway-payment.service.js';
import {
  type GatewayInvoiceRecord,
  type GatewayProviderRequestRecord,
  gatewayInvoiceHasCardTransfer,
  tonPaysV2HasPaymentNeed,
} from '../../../modules/commerce/payments/application/gateway-invoice-ports.js';
import {
  tonPaysV2RefundMayRequest,
  tonPaysV2VerifiedOverpayment,
} from '../../../modules/commerce/payments/application/tonpays-v2-refund.ports.js';
import {
  asciiDigits,
  cancelAvailable,
  cardChangeOffered,
  createEndedRateLimited,
  customerMessageKeyOfError,
  isBuyerConflictCode,
  legacyRemainderInvoiceId,
  legacyRemainderReceiptSubmitted,
  receiptUploadAvailable,
  refundCardAvailable,
  remainderReceiptAvailable,
} from '../../../modules/commerce/payments/domain/tonpays-telegram.js';
import {
  tonPaysV2ReceiptAvailable,
  tonPaysV2RemainderFacts,
  tonPaysV2RemainderReceiptSubmitted,
  tonPaysV2Unverified,
} from '../../../modules/commerce/payments/domain/tonpays-v2.js';
import { gatewaySettlementDeadline } from '../../../modules/commerce/payments/domain/settlement.js';
import { failureStatusOf } from '../../../modules/commerce/payments/domain/payment-failure-outcome.js';
import { rialitLinkDeadline } from '../../../modules/commerce/payments/domain/rialit.js';
import { chooseTonPaysLink } from '../../../modules/commerce/payments/domain/tonpays.js';
import {
  CARD_INVOICE_ROW,
  cardInvoiceAmountValues,
  cardInvoiceCardValues,
  copyCardNumberButton,
  copyRialAmountButton,
} from '../card-invoice.js';
import type { WizardDirective } from '../wizard-state.js';
import {
  GATEWAY_CANCEL_ASK_CALLBACK_PREFIX,
  GATEWAY_CARD_CHANGE_CALLBACK_PREFIX,
  GATEWAY_CHECK_CALLBACK_PREFIX,
  GATEWAY_RECEIPT_CALLBACK_PREFIX,
  GATEWAY_REFUND_CARD_CALLBACK_PREFIX,
  PAY_METHODS_CALLBACK_PREFIX,
  TOPUP_MENU_CALLBACK_PREFIX,
} from './callbacks.js';
import { mainMenuButton } from './keyboards.js';
import type { PendingReply } from './replies.js';

/**
 * «🧾 ثبت پرداخت»: opens the order's payment-method selector (`pm:`). It is the generic
 * entry to every route, never card-to-card itself; drawn only when at least one route is
 * offered for the order, because a selector with nothing in it is a button with no outcome.
 */
export function payMethodsButton(orderId: string): CustomerButton {
  return {
    ...inlineLabel('payment.methods'),
    data: `${PAY_METHODS_CALLBACK_PREFIX}${orderId}`,
  };
}

/**
 * The Stars summary for one attempt, from its snapshot: principal, fee and payable in the
 * sales currency, and the Stars the invoice asks for. With no fee the payable is all three.
 */
function starsInvoiceBody(
  payment: PaymentRecord,
  stars: bigint,
): Pick<PendingReply, 'key' | 'values'> {
  const fee = payment.customerFee;
  const expiresAt = payment.expiresAt ?? new Date(0);
  // FIX-02: the payment's one public code, on the invoice before anything is paid.
  const reference = paymentTrackingCode(payment);
  if (fee !== null && fee.fee.amountMinor > 0n) {
    return {
      key:
        payment.orderId === null
          ? 'bot.payment.stars_invoice_topup_fee'
          : 'bot.payment.stars_invoice_order_fee',
      values: {
        principal: payment.amount,
        fee: fee.fee,
        payable: fee.payable,
        stars,
        expiresAt,
        reference,
      },
    };
  }
  return {
    key:
      payment.orderId === null
        ? 'bot.payment.stars_invoice_topup'
        : 'bot.payment.stars_invoice_order',
    values: { payable: fee?.payable ?? payment.amount, stars, expiresAt, reference },
  };
}

/**
 * «🔎 بررسی وضعیت» on a TonPays Telegram screen: the same `gc:` tap, its own label.
 */
export function cardCheck(paymentId: string): CustomerButton {
  return {
    ...inlineLabel('payment.gateway_card_check'),
    data: `${GATEWAY_CHECK_CALLBACK_PREFIX}${paymentId}`,
  };
}

/**
 * R6 item 2: the amount a card-transfer invoice tells the customer to transfer. TonPays
 * approves automatically only on the EXACT amount it named (its odd `final_amount`); when it
 * named none, what Nexa asked for (`sentAmount`, the payable in the provider's own unit).
 * Display and clipboard only — what Nexa settles, credits and refunds is the payment's own
 * principal. One function, so the invoice, its follow-ups and the review screen (R10 B6)
 * cannot state two different figures.
 */
function cardTransferAmount(invoice: GatewayInvoiceRecord): Money {
  return money(
    invoice.finalAmount !== null ? invoice.finalAmount : invoice.sentAmount,
    invoice.providerUnit === 'IRR' ? 'IRR' : 'IRT',
  );
}

/**
 * A created TonPays Telegram attempt in its customer window (`docs/tonpays-telegram-gateway-
 * audit.md` §8.1): the payable from the payment's own snapshot, TonPays' transfer figure when
 * it differs (labelled as TonPays', never what Nexa settles), the CURRENT card, the deadline,
 * and the three actions — each drawn only while the rule behind it allows it, and each
 * re-decided against the rows when tapped. Never says paid.
 */
function cardTransferScreen(
  payment: PaymentRecord,
  invoice: GatewayInvoiceRecord,
  orderId: string | null,
  at: Date,
  facts: GatewayCardFacts | null,
): PendingReply {
  const isV2 = invoice.provider === 'TONPAYS_V2';
  const kind = payment.orderId === null ? ('TOPUP' as const) : ('ORDER' as const);
  const retry: CustomerButton =
    payment.orderId === null ? topupButton() : payMethodsButton(payment.orderId);
  const wizard = { kind, step: 'INVOICE' as const, paymentId: payment.id };
  // FIX-02: every screen of this attempt quotes the same public code.
  const reference = paymentTrackingCode(payment);
  if (invoice.creationErrorCode !== null) {
    // Created without a card: it cannot be paid from here, and a new attempt is the way on.
    return {
      key: isV2
        ? 'bot.payment.tonpays_v2_waiting_for_evidence'
        : 'bot.payment.gateway_card_missing',
      values: { reference },
      buttons: [isV2 ? cardCheck(payment.id) : retry, mainMenuButton()],
      orderId,
      wizard: { kind, step: 'NOTICE', paymentId: payment.id },
    };
  }
  const expiresAt = payment.expiresAt ?? new Date(0);
  const fee = payment.customerFee;
  const payable = fee?.payable ?? payment.amount;
  const submissions = facts?.submissions ?? [];
  const latest = facts?.latestChange ?? null;
  const windowOpen =
    payment.state === 'PENDING' &&
    (payment.providerReviewUntil ?? null) === null &&
    payment.expiresAt !== null &&
    at.getTime() < payment.expiresAt.getTime();
  // R8 A2: the owner-approved rows — copies, the card switch, receipt and cancel, main menu.
  const receipt: CustomerButton = {
    ...inlineLabel('payment.gateway_receipt'),
    data: `${GATEWAY_RECEIPT_CALLBACK_PREFIX}${payment.id}`,
    row: CARD_INVOICE_ROW.ACTIONS,
  };
  const change: CustomerButton = {
    ...inlineLabel('payment.gateway_change_card'),
    data: `${GATEWAY_CARD_CHANGE_CALLBACK_PREFIX}${payment.id}`,
    row: CARD_INVOICE_ROW.SWITCH,
  };
  const cancelRequest = facts?.latestCancel ?? null;
  const cancel: CustomerButton = {
    ...inlineLabel('payment.gateway_cancel'),
    data: `${GATEWAY_CANCEL_ASK_CALLBACK_PREFIX}${payment.id}`,
    row: CARD_INVOICE_ROW.ACTIONS,
  };
  /*
   * R6 item 2: TonPays approves automatically only on the EXACT amount it named (its odd
   * `final_amount`), so that is what the customer is told and what the copy button carries.
   * When TonPays named none, the exact amount IS what Nexa asked for - `sentAmount`, the
   * payable in the provider's own unit (Toman), never the payment-currency payable (an IRR
   * payment would show rial as Toman). R8 A2: shown in RIAL (Toman beside it) and copied as
   * bare rial digits. It is display and clipboard only: what Nexa settles, credits and
   * refunds is still the payment's own principal.
   */
  const exact = cardTransferAmount(invoice);
  const transferAmount = plainAmount(exact);
  const copyExact = copyRialAmountButton(exact);
  const copyCard = invoice.cardNumber === null ? null : copyCardNumberButton(invoice.cardNumber);
  /*
   * R8 A2: «🔄 تعویض کارت» is drawn while a change is allowed now OR after a cooldown — the
   * invoice is drawn the moment its card arrives, inside the first minute, so a button that
   * waited for the cooldown to pass was never on the screen. The tap decides again under the
   * payment's lock and answers a cooldown with the seconds left. The owner's R5C-1 limits
   * (`changeAllowance`) bound it like the manual switch.
   */
  const menu = mainMenuButton();
  const checkStatus = cardCheck(payment.id);
  const cancelOffered =
    facts !== null &&
    windowOpen &&
    (!isV2 || (invoice.tonPaysV2PaidAmount ?? 0n) === 0n) &&
    cancelAvailable(invoice, cancelRequest, submissions);
  const mayChangeV2Card =
    invoice.cardNumber !== null &&
    (invoice.providerStatus === 'pending' || invoice.providerStatus === null) &&
    invoice.cardChangeShown === true &&
    (invoice.tonPaysV2PaidAmount ?? 0n) === 0n &&
    !submissions.some(
      (one) =>
        one.state === 'ACCEPTED' ||
        one.state === 'QUEUED' ||
        one.state === 'SENDING' ||
        (one.state === 'UNKNOWN' && one.inquiryResolvedAt === null),
    );
  const maySubmitReceipt =
    windowOpen &&
    (isV2
      ? (invoice.providerStatus === null ||
          invoice.providerStatus === 'pending' ||
          invoice.providerStatus === 'expired') &&
        tonPaysV2ReceiptAvailable(
          invoice.providerStatus,
          submissions,
          invoice.tonPaysV2Verification,
        )
      : receiptUploadAvailable(invoice, submissions));
  const actions = [
    copyExact,
    ...(copyCard === null ? [] : [copyCard]),
    ...(facts !== null &&
    windowOpen &&
    (!isV2 || mayChangeV2Card) &&
    cardChangeOffered(invoice, latest, at, facts.changeAllowance ?? null)
      ? [change]
      : []),
    ...(facts !== null && maySubmitReceipt ? [receipt] : []),
    ...(cancelOffered ? [cancel] : []),
    ...(isV2 ? [checkStatus] : []),
    menu,
  ];
  const copies = (button: CustomerButton): boolean => button !== copyExact && button !== copyCard;
  const reviewingActions = [...tonPaysV2ReceiptOptionsButton(invoice, facts), checkStatus, menu];

  const brief = {
    payable,
    transferAmount,
    expiresAt,
    expiresTime: expiresAt,
    reference,
    ...cardInvoiceAmountValues(exact),
  };
  // Round 6: a cancel with the provider, or one it refused / lost and no inquiry has answered since.
  if (cancelRequest !== null) {
    const cancelKey = cancelNoticeKey(cancelRequest, invoice);
    if (cancelKey !== null) {
      /*
       * R11 A8 (owner): a LOST answer is not a cancellation. While the invoice is still open as
       * far as Nexa knows, the notice keeps «❌ لغو فاکتور» so the customer can ask again (the
       * tap asks first, and re-decides under the payment's lock).
       */
      const retry =
        (cancelKey === 'bot.payment.gateway_cancel_unknown' ||
          cancelKey === 'bot.payment.gateway_cancel_rate_limited') &&
        cancelOffered
          ? [
              {
                ...inlineLabel('payment.gateway_cancel'),
                data: `${GATEWAY_CANCEL_ASK_CALLBACK_PREFIX}${payment.id}`,
              },
            ]
          : [];
      /*
       * R12 F3 lead review: the rate-limited notice asks the customer to tap «❌ لغو فاکتور»
       * again — true only while that button is offered. Otherwise the same notice without it.
       */
      const shownKey =
        cancelKey === 'bot.payment.gateway_cancel_rate_limited' && !cancelOffered
          ? 'bot.payment.gateway_cancel_rate_limited_closed'
          : cancelKey;
      return {
        key: shownKey,
        values: { reference },
        buttons: [...retry, cardCheck(payment.id), mainMenuButton()],
        orderId,
        wizard,
      };
    }
  }
  const newest = submissions.at(-1) ?? null;
  // A receipt on its way, accepted without a review, or whose answer was lost: shown as sent.
  if (
    newest !== null &&
    (newest.state === 'QUEUED' ||
      newest.state === 'SENDING' ||
      newest.state === 'ACCEPTED' ||
      (newest.state === 'UNKNOWN' && newest.inquiryResolvedAt === null))
  ) {
    return {
      key: 'bot.payment.gateway_card_receipt_sent',
      values: brief,
      buttons: isV2 ? reviewingActions : actions,
      orderId,
      wizard,
    };
  }
  // TonPays itself says the receipt is being checked (an inquiry, not an acknowledgement).
  if (invoice.providerStatus === 'processing') {
    return {
      key: 'bot.payment.gateway_card_receipt_sent',
      values: brief,
      buttons: isV2 ? reviewingActions : actions,
      orderId,
      wizard,
    };
  }
  if (latest !== null && (latest.state === 'REQUESTED' || latest.state === 'SENT')) {
    return {
      key: 'bot.payment.gateway_card_changing',
      values: brief,
      // No copy buttons: the new card may carry a new exact amount, copied once it shows.
      buttons: actions.filter(copies),
      orderId,
      wizard,
    };
  }
  if (invoice.cardNumber === null) {
    // The last card change's answer was lost: no card is shown, never a stale one.
    return {
      key: 'bot.payment.gateway_card_unconfirmed',
      values: brief,
      // No card is shown, so no exact amount is offered for copying either. Its text offers a
      // status check, so the check stays on this one screen.
      buttons: [
        ...actions.filter((button) => copies(button) && button !== menu && button !== checkStatus),
        checkStatus,
        menu,
      ],
      orderId,
      wizard,
    };
  }
  const card = {
    cardNumber: invoice.cardNumber,
    ...cardInvoiceCardValues(invoice.cardNumber),
    ...(invoice.cardName === null ? {} : { cardName: invoice.cardName }),
  };
  if (newest !== null && (newest.state === 'REFUSED' || newest.state === 'ABANDONED')) {
    // Round 6: the provider's own words for an empty image or a receipt it could not match.
    const refusedKey = customerMessageKeyOfError(newest.errorCode);
    return {
      key:
        refusedKey === 'bot.payment.gateway_card_receipt_empty' ||
        refusedKey === 'bot.payment.gateway_card_receipt_invoice'
          ? refusedKey
          : 'bot.payment.gateway_card_receipt_refused',
      values: { ...brief, ...card },
      buttons: actions,
      orderId,
      wizard,
    };
  }
  return {
    key: isV2 ? 'bot.payment.tonpays_v2_card_invoice' : 'bot.payment.gateway_card_invoice',
    values: {
      ...brief,
      ...card,
      ...(invoice.tonPaysV2CardBankName === undefined
        ? {}
        : { bankName: invoice.tonPaysV2CardBankName }),
      ...(fee !== null && fee.fee.amountMinor > 0n
        ? { principal: payment.amount, fee: fee.fee }
        : {}),
    },
    buttons: actions,
    orderId,
    wizard,
  };
}

/**
 * An external-gateway attempt, as the customer sees it (brief §11, §23) — and, since R2
 * (item 4), the SAME screen whether the turn draws it or the gateway worker edits the wizard
 * message into it once the invoice is ready (`WizardInvoiceScreens`). A pure function of the
 * attempt and the moment, so the two can never show different things for one attempt.
 *
 * Only a CONFIRMED payment is ever called paid, and a payment is CONFIRMED only by the
 * gateway's own inquiry through the one settlement path. The link is the invoice's web link
 * when the gateway returned one, else its Telegram link; nothing is fabricated.
 *
 * Every screen that ends the attempt without an invoice — refused, not approved, closed, or
 * a create whose answer was lost — says so truthfully and offers a way back to choosing how
 * to pay (the order's method selector, or the top-up's amount), never a retry of THIS
 * attempt: an attempt whose create is unknown is never created again (TonPays rule three).
 */
/**
 * The notice a customer's cancel request leaves on the invoice (Round 6): "cancelling…" while
 * it is with the provider; the provider's refusal or a lost answer until the next inquiry has
 * answered (that inquiry says what the invoice is now, and replaces the notice). A request that
 * was applied, or answered before the latest inquiry, leaves none; since R11 A8 the customer's
 * rate-limited one reads as a lost answer.
 */
function cancelNoticeKey(
  request: GatewayProviderRequestRecord,
  invoice: Pick<GatewayInvoiceRecord, 'lastInquiryAt'>,
): TemplateKey | null {
  if (request.state === 'REQUESTED' || request.state === 'SENT') {
    return 'bot.payment.gateway_cancel_requested';
  }
  const answeredSince =
    request.decidedAt !== null &&
    invoice.lastInquiryAt !== null &&
    invoice.lastInquiryAt.getTime() >= request.decidedAt.getTime();
  if (answeredSince) return null;
  if (request.state === 'UNKNOWN') return 'bot.payment.gateway_cancel_unknown';
  /*
   * R11 A8: the customer's cancel that TonPays rate-limited did not go through either (one the
   * TonPays client's own limiter HELD is not decided at all: the lane puts it back and sends it
   * when the key may be used, so it reads "cancelling…" meanwhile), with the same way on as a
   * lost answer: the cancel button, which `cancelAvailable` keeps. Nexa's own rate-limited cancel
   * (before a new create) is asked again by Nexa and says nothing here.
   *
   * R12 F3 item 10: but it is NOT a lost answer. A readable RATE_LIMIT_EXCEEDED (or a cancel
   * Nexa's limiter held past the customer window) is the provider's — or our own — definite
   * "not processed": the answer is known, and `gateway_cancel_unknown` («پاسخ تون‌پی دریافت نشد»)
   * would say the opposite. Its own sentence: not cancelled yet, may be asked again, do not pay
   * again. A genuinely lost answer (`UNKNOWN`: timeout, 5xx, a bare 429) keeps the old key.
   */
  if (request.state === 'RATE_LIMITED' && request.requestedByNexa !== true) {
    return 'bot.payment.gateway_cancel_rate_limited';
  }
  if (request.state === 'REFUSED') {
    const key = customerMessageKeyOfError(request.errorCode);
    // Only the cancel refusals have a sentence of their own here; others change nothing.
    return key !== null &&
      (key.startsWith('bot.payment.gateway_cancel_not_allowed_') ||
        key === 'bot.payment.gateway_not_pending')
      ? key
      : null;
  }
  return null;
}

function tonPaysV2ReceiptOptionsButton(
  invoice: GatewayInvoiceRecord,
  facts: GatewayCardFacts | null,
): CustomerButton[] {
  const mode = invoice.tonPaysV2?.paymentMode;
  return invoice.provider === 'TONPAYS_V2' &&
    invoice.providerStatus === 'processing' &&
    mode?.mode === 'custom' &&
    mode.source === 'telegram' &&
    invoice.botInstanceId !== null &&
    facts?.tonPaysV2ReceiptOffered === true
    ? [
        {
          ...inlineLabel('payment.tonpays_receipt_options'),
          data: `${GATEWAY_RECEIPT_CALLBACK_PREFIX}${invoice.paymentId}.options`,
        },
      ]
    : [];
}

function tonPaysV2RemainderReceiptButton(
  invoice: GatewayInvoiceRecord,
  facts: GatewayCardFacts,
): CustomerButton[] {
  const stage = tonPaysV2RemainderFacts(
    invoice,
    facts.providerFacts ?? null,
  )?.remainingStageStartedAt;
  return stage !== undefined &&
    tonPaysV2ReceiptAvailable(
      invoice.providerStatus,
      facts.submissions,
      invoice.tonPaysV2Verification,
    )
    ? [
        {
          ...inlineLabel('payment.gateway_remainder_receipt'),
          data: `${GATEWAY_RECEIPT_CALLBACK_PREFIX}${invoice.paymentId}.r${stage.getTime().toString(36)}`,
        },
      ]
    : [];
}

function tonPaysV2RefundPageButton(invoice: GatewayInvoiceRecord): CustomerButton[] {
  if (invoice.provider !== 'TONPAYS_V2' || invoice.tonPaysV2RefundUrl === undefined) return [];
  if (tonPaysV2HasPaymentNeed(invoice, 'less')) {
    const mode = invoice.tonPaysV2?.paymentMode;
    if (invoice.botInstanceId === null || (mode?.mode === 'custom' && mode.source !== 'telegram')) {
      return [];
    }
    return [
      {
        ...inlineLabel('payment.tonpays_withdraw'),
        data: `${GATEWAY_CANCEL_ASK_CALLBACK_PREFIX}${invoice.paymentId}.withdraw`,
      },
    ];
  }
  return [{ ...inlineLabel('payment.tonpays_refund_page'), url: invoice.tonPaysV2RefundUrl }];
}

/**
 * An under- or overpaid TonPays Telegram invoice (Round 6): `action_required_less` shows the
 * remainder, the card to pay it to (tap-to-copy buttons for the card and the exact amount) and
 * «📤 ارسال رسید مابقی»; `action_required_more` asks for the refund card. Null for any other
 * status — and for one whose settlement deadline has passed. Every figure is TonPays' own
 * instruction to the customer; none of it is what Nexa settles, credits or refunds.
 */
function tonPaysV2OverpaymentScreen(
  payment: PaymentRecord,
  invoice: GatewayInvoiceRecord,
  orderId: string | null,
  facts: GatewayCardFacts,
): PendingReply | null {
  const amount = tonPaysV2VerifiedOverpayment(invoice);
  const mode = invoice.tonPaysV2?.paymentMode;
  if (
    amount === null ||
    invoice.botInstanceId === null ||
    !(mode?.mode === 'hosted' || (mode?.mode === 'custom' && mode.source === 'telegram'))
  )
    return null;
  const latest = facts.latestRefund ?? null;
  const reference = paymentTrackingCode(payment);
  const tail = [...tonPaysV2RefundPageButton(invoice), cardCheck(payment.id), mainMenuButton()];
  const heading = {
    orderId,
    wizard: {
      kind: payment.orderId === null ? ('TOPUP' as const) : ('ORDER' as const),
      step: 'INVOICE' as const,
      paymentId: payment.id,
    },
  };
  if (latest?.state === 'UNKNOWN') {
    return {
      ...heading,
      key: 'bot.payment.gateway_refund_unknown',
      values: { reference },
      buttons: tail,
    };
  }
  const provider = facts.providerFacts;
  const refund = money(amount, 'IRR');
  const values = {
    reference,
    refundAmount: refund,
    amountRial: cardInvoiceAmountValues(refund).amountRial,
  };
  if (
    latest?.state === 'REQUESTED' ||
    latest?.state === 'SENT' ||
    latest?.state === 'APPLIED' ||
    provider?.refundPending === true
  ) {
    return {
      ...heading,
      key: 'bot.payment.tonpays_v2_refund_pending',
      values: {
        ...values,
        ...(latest?.refundCardMasked == null ? {} : { maskedCard: latest.refundCardMasked }),
      },
      buttons: tail,
    };
  }
  if (
    provider?.need !== 'MORE' ||
    provider.refundAmount !== amount ||
    !tonPaysV2RefundMayRequest(latest)
  ) {
    return {
      ...heading,
      key: 'bot.payment.gateway_refund_not_allowed',
      values: { reference },
      buttons: tail,
    };
  }
  return {
    ...heading,
    key: 'bot.payment.tonpays_v2_refund_destination_due',
    values,
    buttons: [
      {
        ...inlineLabel('payment.gateway_refund_card'),
        data: `${GATEWAY_REFUND_CARD_CALLBACK_PREFIX}${payment.id}`,
      },
      ...tail,
    ],
  };
}

function providerNeedScreen(
  payment: PaymentRecord,
  invoice: GatewayInvoiceRecord,
  orderId: string | null,
  at: Date,
  facts: GatewayCardFacts,
): PendingReply | null {
  const isV2 = invoice.provider === 'TONPAYS_V2';
  const less = isV2
    ? tonPaysV2HasPaymentNeed(invoice, 'less')
    : invoice.providerStatus === TONPAYS_TELEGRAM_STATUS_LESS;
  const more = !isV2 && invoice.providerStatus === TONPAYS_TELEGRAM_STATUS_MORE;
  if (!less && !more) return null;
  if (isV2) {
    const mode = invoice.tonPaysV2?.paymentMode;
    const customTelegram = mode?.mode === 'custom' && mode.source === 'telegram';
    if (
      invoice.botInstanceId === null ||
      !customTelegram ||
      tonPaysV2Unverified(invoice.tonPaysV2Verification)
    ) {
      return null;
    }
  }
  const deadline = gatewaySettlementDeadline(payment);
  if (payment.state !== 'PENDING' || deadline === null || at.getTime() >= deadline.getTime()) {
    return null;
  }
  const kind = payment.orderId === null ? ('TOPUP' as const) : ('ORDER' as const);
  const wizard = { kind, step: 'INVOICE' as const, paymentId: payment.id };
  const reference = paymentTrackingCode(payment);
  const provider = facts.providerFacts ?? null;
  const amountUnit = isV2 ? 'IRR' : 'IRT';
  const base = { expiresAt: deadline, reference };
  const tail = [...tonPaysV2RefundPageButton(invoice), cardCheck(payment.id), mainMenuButton()];
  const submissions = facts.submissions;
  if (less) {
    /*
     * v0.8.2 hotfix: TonPays reports the remainder in Toman (`remaining_amount`, OQ-TPTG-23),
     * and a customer types what they read or copy into a banking app, which takes RIAL. So it
     * is shown in rial with Toman beside it and copied as bare rial digits — the R8 A2 card
     * invoice's own helpers — never as the Toman figure, which was transferred ten times too
     * little. `{shortfall}` stays supplied for an override written for the earlier text.
     * Display and clipboard only: nothing Nexa settles, credits or refunds reads it.
     */
    const remaining = isV2
      ? (invoice.tonPaysV2RemainingAmount ?? null)
      : (provider?.remainingAmount ?? null);
    const remainder = remaining === null || remaining <= 0n ? null : money(remaining, amountUnit);
    const figures = remainder === null ? null : cardInvoiceAmountValues(remainder);
    const shortfall =
      remainder === null || figures === null
        ? {}
        : {
            shortfall: remainder,
            amountRial: asciiDigits(figures.amountRial).replaceAll(PERSIAN_THOUSANDS, ','),
            ...(figures.amountToman === undefined
              ? {}
              : {
                  amountToman: asciiDigits(figures.amountToman).replaceAll(PERSIAN_THOUSANDS, ','),
                }),
          };
    const remainderInvoiceId = isV2
      ? invoice.providerInvoiceId
      : legacyRemainderInvoiceId(invoice, provider);
    const sending = isV2
      ? tonPaysV2RemainderReceiptSubmitted(invoice, provider, submissions)
      : legacyRemainderReceiptSubmitted(invoice, provider, submissions);
    if (sending) {
      return {
        key: 'bot.payment.gateway_card_underpaid_receipt_sent',
        values: { ...base, ...shortfall },
        buttons: tail,
        orderId,
        wizard,
      };
    }
    const remainderFacts = isV2 ? tonPaysV2RemainderFacts(invoice, provider) : provider;
    const remainingCardNumber =
      remainderFacts?.remainingCardNumber ?? (isV2 ? invoice.cardNumber : null);
    const remainingCardHolder =
      remainderFacts?.remainingCardHolder ?? (isV2 ? invoice.cardName : null);
    if (remainder === null || remainingCardNumber === null || remainderInvoiceId === null) {
      // TonPays said "less" without a usable remainder: nothing is invented.
      return {
        key: 'bot.payment.gateway_card_underpaid_unavailable',
        values: base,
        buttons: tail,
        orderId,
        wizard,
      };
    }
    const receiptButtons = isV2
      ? tonPaysV2RemainderReceiptButton(invoice, facts)
      : remainderReceiptAvailable(invoice, provider, submissions)
        ? [
            {
              ...inlineLabel('payment.gateway_remainder_receipt'),
              data: `${GATEWAY_RECEIPT_CALLBACK_PREFIX}${payment.id}`,
            },
          ]
        : [];
    return {
      key: 'bot.payment.gateway_card_underpaid',
      values: {
        ...base,
        ...shortfall,
        cardNumber: remainingCardNumber,
        ...(remainingCardHolder === null ? {} : { cardName: remainingCardHolder }),
      },
      buttons: [
        // The card invoice's first row: the remainder in rial digits, then the card's digits.
        copyRialAmountButton(remainder),
        copyCardNumberButton(remainingCardNumber),
        ...receiptButtons,
        ...tail,
      ],
      orderId,
      wizard,
    };
  }
  // action_required_more
  /*
   * R10 B6: TonPays' `refund_amount` is Toman, like its remainder; shown in RIAL with Toman
   * beside it, as every other amount of this attempt is. `{refundAmount}` stays supplied for an
   * override written for the earlier text. Display only: nothing Nexa credits reads it.
   */
  const overpaid = provider?.refundAmount ?? null;
  const refund = overpaid === null ? null : money(overpaid, 'IRT');
  const refundAmount =
    refund === null ? {} : { refundAmount: refund, ...cardInvoiceAmountValues(refund) };
  const latest = facts.latestRefund ?? null;
  const masked = latest?.refundCardMasked == null ? {} : { maskedCard: latest.refundCardMasked };
  const retryCard: CustomerButton = {
    ...inlineLabel('payment.gateway_refund_card'),
    data: `${GATEWAY_REFUND_CARD_CALLBACK_PREFIX}${payment.id}`,
  };
  if (
    (latest !== null && (latest.state === 'REQUESTED' || latest.state === 'SENT')) ||
    provider?.refundPending === true ||
    latest?.state === 'APPLIED'
  ) {
    return {
      key: 'bot.payment.gateway_card_overpaid_pending',
      values: { ...base, ...refundAmount, ...masked },
      buttons: tail,
      orderId,
      wizard,
    };
  }
  if (latest !== null && latest.state === 'UNKNOWN') {
    return {
      key: 'bot.payment.gateway_refund_unknown',
      values: { reference },
      buttons: [retryCard, ...tail],
      orderId,
      wizard,
    };
  }
  if (latest !== null && latest.state === 'REFUSED') {
    const key = customerMessageKeyOfError(latest.errorCode);
    if (
      key === 'bot.payment.gateway_refund_not_allowed' ||
      key === 'bot.payment.gateway_refund_already_open'
    ) {
      return { key, values: { reference }, buttons: tail, orderId, wizard };
    }
    if (
      key === 'bot.payment.gateway_refund_card_refused' ||
      key === 'bot.payment.gateway_refund_holder_refused'
    ) {
      return { key, values: { reference }, buttons: [retryCard, ...tail], orderId, wizard };
    }
  }
  return {
    key: 'bot.payment.gateway_card_overpaid',
    values: { ...base, ...refundAmount },
    buttons: [...(refundCardAvailable(invoice, provider, latest) ? [retryCard] : []), ...tail],
    orderId,
    wizard,
  };
}

/**
 * A FAILED card-transfer attempt that deserves its own words (Round 6): one the customer
 * cancelled, one TonPays rejected WITH reasons (shown as TonPays worded them, sanitised), and
 * a create TonPays refused because the buyer already holds an open invoice (the invoice that
 * blocks is one tap away when Nexa knows it). Null for everything else.
 */
/**
 * A custom invoice whose payer has still to verify: the provider's own page, and no card. Null
 * once there is nothing to verify, and while a cancel the customer asked for has its own answer.
 */
function tonPaysV2VerificationScreen(
  payment: PaymentRecord,
  invoice: GatewayInvoiceRecord,
  at: Date,
  facts: GatewayCardFacts | null,
  [check, retry]: readonly [CustomerButton, CustomerButton],
): {
  readonly key: TemplateKey;
  readonly buttons: readonly CustomerButton[];
  readonly with: Pick<PendingReply, 'values'>;
} | null {
  const verification = invoice.tonPaysV2Verification;
  const asked = facts?.latestCancel ?? null;
  if (
    verification === undefined ||
    !tonPaysV2Unverified(verification) ||
    (asked !== null && cancelNoticeKey(asked, invoice) !== null)
  ) {
    return null;
  }
  const reference = paymentTrackingCode(payment);
  const cancel: readonly CustomerButton[] =
    facts !== null &&
    payment.state === 'PENDING' &&
    payment.expiresAt !== null &&
    at < payment.expiresAt &&
    cancelAvailable(invoice, asked, facts.submissions)
      ? [
          {
            ...inlineLabel('payment.gateway_cancel'),
            data: `${GATEWAY_CANCEL_ASK_CALLBACK_PREFIX}${payment.id}`,
          },
        ]
      : [];
  if (verification.status === 'blocked' || verification.url === null) {
    return {
      key: 'bot.payment.tonpays_v2_verification_blocked',
      buttons: [...cancel, retry, check],
      with: { values: { reference } },
    };
  }
  return {
    key: 'bot.payment.tonpays_v2_verify',
    buttons: [
      { ...inlineLabel('payment.tonpays_verify'), url: verification.url },
      check,
      ...cancel,
    ],
    with: {
      values: {
        reference,
        amountRial: cardInvoiceAmountValues(cardTransferAmount(invoice)).amountRial,
        attemptsLeft: verification.attemptsLeft,
        expiresAt: payment.expiresAt ?? at,
      },
    },
  };
}

function failedCardScreen(
  payment: PaymentRecord,
  invoice: GatewayInvoiceRecord,
  orderId: string | null,
  facts: GatewayCardFacts | null,
  screen: (
    key: TemplateKey,
    buttons: readonly CustomerButton[],
    step: WizardDirective['step'],
    pending?: boolean,
  ) => PendingReply,
): PendingReply | null {
  if (!gatewayInvoiceHasCardTransfer(invoice) && invoice.provider !== 'TONPAYS_V2') return null;
  const retry: CustomerButton =
    payment.orderId === null ? topupButton() : payMethodsButton(payment.orderId);
  if (facts?.latestCancel?.state === 'APPLIED') {
    return screen('bot.payment.gateway_cancelled', [retry], 'NOTICE');
  }
  /*
   * R11 A8: the customer's cancel whose answer was lost (or the retry the provider then refused
   * as no longer pending) DID cancel it — the inquiry read `canceled` and failed the payment.
   * The customer asked for exactly that, so it reads "cancelled", not "failed".
   */
  const asked = facts?.latestCancel ?? null;
  if (
    asked !== null &&
    asked.requestedByNexa !== true &&
    failureStatusOf(payment.resolutionNote) === 'canceled'
  ) {
    return screen('bot.payment.gateway_cancelled', [retry], 'NOTICE');
  }
  if (invoice.creationState === 'CREATE_FAILED' && isBuyerConflictCode(invoice.creationErrorCode)) {
    const key = customerMessageKeyOfError(invoice.creationErrorCode);
    if (key === null) return null;
    const open = facts?.openElsewherePaymentId ?? null;
    return screen(
      key,
      [
        ...(open === null
          ? []
          : [
              {
                ...inlineLabel('payment.gateway_open_invoice'),
                data: `${GATEWAY_CHECK_CALLBACK_PREFIX}${open}`,
              },
            ]),
        retry,
      ],
      'NOTICE',
    );
  }
  // V2 displays only the application's allow-listed Persian projection. V1 keeps its fallback.
  const providerReasons =
    invoice.provider === 'TONPAYS_V2' ? [] : facts?.providerFacts?.rejectReasons;
  const reasons = facts?.rejectReasonsShown ?? providerReasons ?? [];
  if (reasons.length > 0) {
    // The provider is giving back what it did not accept, on a page of its own.
    const refund: readonly CustomerButton[] =
      invoice.tonPaysV2RefundUrl === undefined
        ? []
        : [{ ...inlineLabel('payment.tonpays_refund_page'), url: invoice.tonPaysV2RefundUrl }];
    return {
      ...screen(
        'bot.payment.gateway_card_rejected',
        [
          ...refund,
          ...(invoice.provider === 'TONPAYS_V2' && invoice.providerStatus === 'rejected'
            ? [cardCheck(payment.id)]
            : []),
          retry,
        ],
        'NOTICE',
      ),
      values: { reasons: reasons.join('\n'), reference: paymentTrackingCode(payment) },
    };
  }
  return null;
}

/**
 * The review-window and needs-review sentences per provider, for a route whose own words
 * differ from TonPays Telegram's receipt wording (NOWPayments: coins confirming on chain,
 * `docs/nowpayments-gateway-audit.md` §5.8). A provider absent here keeps the original keys.
 */
const PROVIDER_REVIEW_SCREEN_KEYS: Partial<
  Record<
    PaymentGatewayProvider,
    { readonly inReview: TemplateKey; readonly unresolved: TemplateKey }
  >
> = {
  NOWPAYMENTS: {
    inReview: 'bot.payment.nowpayments_in_review',
    unresolved: 'bot.payment.nowpayments_review_unresolved',
  },
  /*
   * CentralPay has no review window (`docs/centralpay-gateway-audit.md` §5.8): it reaches
   * UNKNOWN only when a verify did not match the payment, which its own sentence says.
   */
  CENTRALPAY: {
    inReview: 'bot.payment.gateway_in_review',
    unresolved: 'bot.payment.centralpay_review_unresolved',
  },
  /*
   * TetraPay has no review window either: it reaches UNKNOWN only when a verify said `paid` for
   * an amount, order id or receipt that does not match the payment, which its own sentence says.
   */
  TETRAPAY: {
    inReview: 'bot.payment.gateway_in_review',
    unresolved: 'bot.payment.tetrapay_review_unresolved',
  },
  /*
   * Rialit has no review window: it reaches UNKNOWN only when its status read said `paid` for an
   * amount, payer amount or order id that does not match the payment.
   */
  RIALIT: {
    inReview: 'bot.payment.gateway_in_review',
    unresolved: 'bot.payment.rialit_review_unresolved',
  },
};

/**
 * The label of the URL button that opens a provider's invoice page. NOWPayments carries the
 * owner's «💳 پرداخت با ارز دیجیتال» under its OWN key, isolated so the central inline-button
 * registry can take it over as `payment.nowpayments_open` without touching any other route;
 * CentralPay's «💳 پرداخت با CentralPay» is isolated the same way (`payment.centralpay_open`).
 */
const PROVIDER_PAY_BUTTON_KEYS: Partial<Record<PaymentGatewayProvider, InlineButtonKey>> = {
  NOWPAYMENTS: 'payment.nowpayments_open',
  CENTRALPAY: 'payment.centralpay_open',
};

/**
 * The screen for a TetraPay create refusal the customer can act on, or null for any other code.
 * Pure: the code is what the attempt recorded (`tetrapay.DAILY_LIMIT_REACHED`, or
 * `tetrapay.AMOUNT_OUT_OF_RANGE:<min Toman>:<max Toman>` with 0 for a bound not stated).
 */
export function tetrapayRefusalScreen(
  code: string | null,
  reference: string,
  retry: CustomerButton,
  orderId: string | null,
  kind: 'ORDER' | 'TOPUP',
  paymentId: string,
): PendingReply | null {
  if (code === null) return null;
  const wizard = { kind, step: 'NOTICE' as const, paymentId };
  if (code === TETRAPAY_DAILY_LIMIT_STORED) {
    return {
      key: 'bot.payment.tetrapay_daily_limit',
      values: { reference },
      buttons: [retry, mainMenuButton()],
      orderId,
      wizard,
    };
  }
  const range = new RegExp(
    `^${TETRAPAY_AMOUNT_OUT_OF_RANGE_STORED.replace('.', '\\.')}:(\\d{1,18}):(\\d{1,18})$`,
    'u',
  ).exec(code);
  if (range === null) return null;
  const min = BigInt(range[1] ?? '0');
  const max = BigInt(range[2] ?? '0');
  return {
    key: 'bot.payment.tetrapay_amount_out_of_range',
    // A bound the provider did not state (0) is left out, and its line is dropped with it.
    values: {
      reference,
      ...(min > 0n ? { min: money(min, 'IRT') } : {}),
      ...(max > 0n ? { max: money(max, 'IRT') } : {}),
    },
    buttons: [retry, mainMenuButton()],
    orderId,
    wizard,
  };
}

/**
 * What the exact rial amount of a TonPays V2 invoice is made of, all of it in rials so the lines
 * add up: the purchase, Nexa's own fee, and what TonPays put on top (its payer fee and the few
 * rials that make the amount unique). Nothing when there is nothing on top, or when the parts do
 * not add up to what the invoice asks for: a total alone is better than a sum that is wrong.
 */
function tonPaysV2Breakdown(
  payment: Pick<PaymentRecord, 'amount' | 'customerFee'>,
  invoice: Pick<GatewayInvoiceRecord, 'sentAmount'>,
  total: bigint,
): NonNullable<PendingReply['values']> {
  const rials = ({ amountMinor, currency }: Money): bigint | null =>
    currency === 'IRR' ? amountMinor : currency === 'IRT' ? amountMinor * 10n : null;
  const principal = rials(payment.amount);
  const fee = payment.customerFee === null ? 0n : rials(payment.customerFee.fee);
  if (principal === null || fee === null || principal + fee !== invoice.sentAmount) return {};
  const provider = total - invoice.sentAmount;
  if (provider < 0n || provider + fee === 0n) return {};
  return {
    principal: money(principal, 'IRR'),
    ...(fee === 0n ? {} : { fee: money(fee, 'IRR') }),
    ...(provider === 0n ? {} : { providerFee: money(provider, 'IRR') }),
  };
}

/**
 * The screen for a Rialit create refusal the customer can act on, or null for any other code.
 * Pure: the code is what the attempt recorded — `rialit.AMOUNT_OUT_OF_RANGE:<min>:<max>` (the
 * payable outside Rialit's range, refused before any call) or a misconfiguration (both Nexa and
 * Rialit would charge a fee, or Rialit's payer figures did not add up), whose link was never shown.
 */
export function rialitRefusalScreen(
  code: string | null,
  reference: string,
  retry: CustomerButton,
  orderId: string | null,
  kind: 'ORDER' | 'TOPUP',
  paymentId: string,
): PendingReply | null {
  if (code === null) return null;
  const wizard = { kind, step: 'NOTICE' as const, paymentId };
  if (
    code === RIALIT_DOUBLE_FEE_STORED ||
    code === RIALIT_PAYER_AMOUNT_MISMATCH_STORED ||
    code === RIALIT_PAYER_AMOUNT_UNREADABLE_STORED
  ) {
    return {
      key: 'bot.payment.rialit_misconfigured',
      values: { reference },
      buttons: [retry, mainMenuButton()],
      orderId,
      wizard,
    };
  }
  const range = new RegExp(
    `^${RIALIT_AMOUNT_OUT_OF_RANGE_STORED.replace('.', '\\.')}:(\\d{1,18}):(\\d{1,18})$`,
    'u',
  ).exec(code);
  if (range === null) return null;
  return {
    key: 'bot.payment.rialit_amount_out_of_range',
    values: {
      reference,
      min: money(BigInt(range[1] ?? '0'), 'IRT'),
      max: money(BigInt(range[2] ?? '0'), 'IRT'),
    },
    buttons: [retry, mainMenuButton()],
    orderId,
    wizard,
  };
}

export function openInvoiceNotice(
  attempt: GatewayAttempt | GatewayAttemptView,
  at: Date,
  facts: GatewayCardFacts | null,
): PendingReply {
  const { payment, invoice } = attempt;
  const screen = gatewayAttemptScreen(attempt, payment.orderId, at, facts);
  if (screen.key === 'bot.payment.tonpays_v2_waiting_for_evidence') return screen;
  const paying = screen.buttons.some((button) => button.inline === 'payment.copy_card');
  const remaining = paying ? screen.values.amountRial : undefined;
  const cardNumber = paying ? screen.values.cardNumber : undefined;
  const cardName = paying ? screen.values.cardName : undefined;
  const deadline = gatewaySettlementDeadline(payment);
  const buttons = screen.buttons.filter(
    (button) => button.inline !== 'payment.methods' && button.inline !== 'wallet.topup',
  );
  if (
    !buttons.some(
      (button) =>
        button.inline === 'payment.gateway_check' || button.inline === 'payment.gateway_card_check',
    )
  ) {
    buttons.unshift(cardCheck(payment.id));
  }
  return {
    ...screen,
    key: 'bot.payment.open_invoice_notice',
    values: {
      payable:
        invoice.finalAmount === null
          ? (payment.customerFee?.payable ?? payment.amount)
          : cardTransferAmount(invoice),
      reference: paymentTrackingCode(payment),
      ...(typeof remaining === 'string' ? { remainingRial: remaining } : {}),
      ...(typeof cardNumber === 'string' ? { cardNumber } : {}),
      ...(typeof cardName === 'string' ? { cardName } : {}),
      ...(deadline === null ? {} : { expiresAt: deadline }),
    },
    buttons,
    wizard: {
      kind: payment.orderId === null ? 'TOPUP' : 'ORDER',
      step: 'INVOICE',
      placement: 'NEW_REGISTERED',
      subjectId: payment.orderId,
      paymentId: payment.id,
    },
  };
}

export function gatewayAttemptScreen(
  attempt: GatewayAttempt | GatewayAttemptView,
  orderId: string | null,
  at: Date,
  /**
   * A card-transfer attempt's card-change and receipt facts (TonPays Telegram, §8.1); null
   * for every other route — and absent, the card screen offers neither the receipt nor the
   * card-change button, never a stale one.
   */
  cardFacts: GatewayCardFacts | null = null,
): PendingReply {
  const { payment, invoice } = attempt;
  const kind = payment.orderId === null ? ('TOPUP' as const) : ('ORDER' as const);
  /*
   * FIX-02: the payment's ONE public tracking code, on every screen of this attempt — the
   * preparing screen, the invoice, the review and every end — computed from the payment's
   * own stored reference, so a re-render, a worker edit or a replayed tap shows the same code.
   */
  const reference = paymentTrackingCode(payment);
  const check: CustomerButton = {
    ...inlineLabel('payment.gateway_check'),
    data: `${GATEWAY_CHECK_CALLBACK_PREFIX}${payment.id}`,
  };
  const retry: CustomerButton =
    payment.orderId === null ? topupButton() : payMethodsButton(payment.orderId);
  const screen = (
    key: TemplateKey,
    buttons: readonly CustomerButton[],
    step: WizardDirective['step'],
    pending = false,
  ): PendingReply => ({
    key,
    values: { reference },
    buttons: [...buttons, mainMenuButton()],
    orderId,
    wizard: {
      kind,
      step,
      paymentId: payment.id,
      ...(pending ? { invoicePending: true } : {}),
    },
  });
  if (invoice.provider === 'TONPAYS_V2') {
    switch (cardFacts?.tonPaysV2RefundStatus) {
      case 'paid': {
        const amount =
          invoice.providerStatus === 'rejected'
            ? invoice.tonPaysV2PaidAmount
            : invoice.tonPaysV2OverpaymentAmount;
        return {
          ...screen('bot.payment.tonpays_v2_refund_paid', [], 'CLOSED'),
          values: {
            reference,
            ...(amount === undefined || amount <= 0n
              ? {}
              : {
                  amountRial: cardInvoiceAmountValues(money(amount, 'IRR')).amountRial,
                }),
          },
        };
      }
      case 'rejected':
        return screen('bot.payment.tonpays_v2_refund_rejected', [], 'CLOSED');
      case 'cancelled':
        return screen('bot.payment.tonpays_v2_refund_cancelled', [], 'CLOSED');
    }
    const overpayment =
      cardFacts === null ? null : tonPaysV2OverpaymentScreen(payment, invoice, orderId, cardFacts);
    if (overpayment !== null) return overpayment;
    if (cardFacts?.tonPaysV2RefundStatus === 'unknown' && invoice.providerStatus !== 'rejected') {
      return screen(
        'bot.payment.gateway_refund_unknown',
        [...tonPaysV2RefundPageButton(invoice), check],
        'INVOICE',
      );
    }
  }
  if (payment.state === 'CONFIRMED') {
    const observedOverpayment =
      invoice.provider === 'TONPAYS_V2' && (invoice.tonPaysV2OverpaymentAmount ?? 0n) > 0n;
    const refund = tonPaysV2RefundPageButton(invoice);
    return observedOverpayment ||
      (invoice.provider === 'TONPAYS_V2' && invoice.providerStatus === 'approved')
      ? screen('bot.payment.gateway_confirmed', [...refund, check], 'INVOICE')
      : screen('bot.payment.gateway_confirmed', refund, 'CLOSED');
  }
  /*
   * R5A item 4: the gateway approved after the payment closed and the amount went to the
   * wallet. Decided BEFORE the unresolved / closed / failed screens below, which would all
   * still tell this customer the payment is open, expired or lost. It offers no way to pay.
   */
  if (invoice.outcome === 'LATE_CREDITED') {
    return screen(
      'bot.payment.gateway_late_credited_screen',
      tonPaysV2RefundPageButton(invoice),
      'CLOSED',
    );
  }
  const isV2 = invoice.provider === 'TONPAYS_V2';
  if (
    isV2 &&
    invoice.creationState === 'CREATED' &&
    invoice.providerStatus === 'need_action_less' &&
    (payment.state === 'UNKNOWN' ||
      (payment.state === 'EXPIRED' && !cardFacts?.tonPaysV2ReceiptOffered))
  ) {
    const paid = invoice.tonPaysV2PaidAmount;
    const remaining = invoice.tonPaysV2RemainingAmount;
    if (
      paid !== undefined &&
      remaining !== undefined &&
      paid > 0n &&
      remaining > 0n &&
      invoice.finalAmount === paid + remaining &&
      invoice.providerPaid !== true
    ) {
      const rial = (value: bigint) => cardInvoiceAmountValues(money(value, 'IRR')).amountRial;
      return {
        ...screen(
          'bot.payment.tonpays_v2_partial_review',
          [...tonPaysV2RefundPageButton(invoice), check],
          'INVOICE',
        ),
        values: {
          reference,
          finalRial: rial(invoice.finalAmount),
          paidRial: rial(paid),
          remainingRial: rial(remaining),
          ...(payment.expiresAt === null ? {} : { expiresAt: payment.expiresAt }),
        },
      };
    }
  }
  if (
    isV2 &&
    payment.state === 'UNKNOWN' &&
    invoice.outcome === 'UNSUCCESSFUL' &&
    invoice.providerPaid === false &&
    (invoice.providerStatus === 'rejected' || invoice.providerStatus === 'cancelled')
  ) {
    return (
      failedCardScreen(payment, invoice, orderId, cardFacts, screen) ??
      screen(
        invoice.providerStatus === 'cancelled'
          ? 'bot.payment.gateway_cancelled'
          : 'bot.payment.gateway_failed',
        [...tonPaysV2RefundPageButton(invoice), retry],
        'NOTICE',
      )
    );
  }
  const v2Configuration = invoice.tonPaysV2?.paymentMode;
  if (
    isV2 &&
    (payment.state === 'UNKNOWN' ||
      ((payment.state === 'PENDING' || payment.state === 'EXPIRED') &&
        invoice.providerStatus === 'approved'))
  ) {
    return screen(
      'bot.payment.tonpays_v2_waiting_for_evidence',
      [...tonPaysV2RefundPageButton(invoice), check],
      'INVOICE',
    );
  }
  if (
    (payment.state === 'EXPIRED' || invoice.providerStatus === 'expired') &&
    isV2 &&
    v2Configuration?.mode === 'custom' &&
    v2Configuration.source === 'telegram' &&
    invoice.botInstanceId !== null &&
    cardFacts?.tonPaysV2ReceiptOffered === true
  ) {
    const providerFacts = cardFacts.providerFacts ?? null;
    const receiptActions =
      invoice.providerStatus === 'need_action_less'
        ? tonPaysV2RemainderReceiptSubmitted(invoice, providerFacts, cardFacts.submissions)
          ? []
          : tonPaysV2RemainderReceiptButton(invoice, cardFacts)
        : invoice.providerStatus === 'processing'
          ? tonPaysV2ReceiptOptionsButton(invoice, cardFacts)
          : [
              {
                ...inlineLabel('payment.gateway_receipt'),
                data: `${GATEWAY_RECEIPT_CALLBACK_PREFIX}${payment.id}`,
              },
            ];
    if (receiptActions.length > 0) {
      return screen(
        'bot.payment.tonpays_v2_waiting_for_evidence',
        [...receiptActions, ...tonPaysV2RefundPageButton(invoice), check],
        'INVOICE',
      );
    }
  }
  /*
   * TonPays Telegram, the owner's review window (§8.1, §9.6.6), decided BEFORE the "closed"
   * test below: a payment whose receipt the provider is reviewing is not closed, and one
   * whose review ended unresolved has neither failed nor closed. Neither invites a new
   * payment, a new receipt or a card change. Both stay `INVOICE` so the worker's edit of the
   * outcome (confirmed, failed) replaces them in place.
   */
  const reviewKeys = PROVIDER_REVIEW_SCREEN_KEYS[invoice.provider] ?? {
    inReview: 'bot.payment.gateway_in_review',
    unresolved: 'bot.payment.gateway_review_unresolved',
  };
  if (
    isV2 &&
    invoice.outcome === null &&
    (payment.state === 'PENDING' || payment.state === 'EXPIRED') &&
    (invoice.creationState === 'CREATE_UNKNOWN' ||
      (invoice.creationState === 'CREATED' &&
        (invoice.providerStatus !== 'expired' ||
          invoice.lastInquiryErrorCode !== null ||
          (invoice.tonPaysV2PaidAmount ?? 0n) > 0n ||
          invoice.tonPaysV2RefundUrl != null ||
          cardFacts?.submissions.some((submission) => submission.state === 'ACCEPTED') === true) &&
        (payment.state !== 'PENDING' ||
          (gatewaySettlementDeadline(payment)?.getTime() ?? 0) <= at.getTime())))
  ) {
    return screen(
      'bot.payment.tonpays_v2_waiting_for_evidence',
      [...tonPaysV2RefundPageButton(invoice), check],
      'INVOICE',
    );
  }
  if (payment.state === 'UNKNOWN') {
    return screen(reviewKeys.unresolved, [], 'INVOICE');
  }
  /*
   * Round 6: an under- or overpaid invoice is never shown as plain open (or "in review"): it
   * has a next step, decided from what the provider's latest inquiry said. Before the review
   * and closed tests because a review window may be what the invoice is inside when the
   * provider finds the mismatch.
   */
  if (payment.state === 'PENDING' && cardFacts !== null && invoice.creationState === 'CREATED') {
    const needed = providerNeedScreen(payment, invoice, orderId, at, cardFacts);
    if (needed !== null) return needed;
  }
  const reviewUntil = payment.providerReviewUntil ?? null;
  if (payment.state === 'PENDING' && reviewUntil !== null) {
    if (reviewUntil.getTime() > at.getTime()) {
      /*
       * R10 B6: the amount in RIAL, Toman beside it, as the card invoice states it. On a
       * card-transfer route that is the exact figure the invoice and its receipt-sent screen
       * told the customer to transfer (TonPays' `final_amount`), not the payable it differs
       * from by TonPays' marker; elsewhere the payable. `{payable}` stays for an old override.
       */
      const payable = payment.customerFee?.payable ?? payment.amount;
      const shown =
        gatewayInvoiceHasCardTransfer(invoice) || (isV2 && invoice.finalAmount !== null)
          ? cardTransferAmount(invoice)
          : payable;
      return {
        key: reviewKeys.inReview,
        values: {
          payable,
          ...cardInvoiceAmountValues(shown),
          reviewUntil,
          reference,
        },
        buttons: [
          ...tonPaysV2ReceiptOptionsButton(invoice, cardFacts),
          cardCheck(payment.id),
          mainMenuButton(),
        ],
        orderId,
        wizard: { kind, step: 'INVOICE', paymentId: payment.id },
      };
    }
    // Lapsed and not yet swept: the same truth the sweep is about to record.
    return screen(reviewKeys.unresolved, [], 'INVOICE');
  }
  /*
   * TetraPay's two create refusals a customer can act on: the daily limit (the route is hidden
   * until 00:00 Tehran) and an amount outside the provider's range (its own bounds, in Toman).
   * Read from the code the attempt recorded; every other refusal keeps the generic sentence.
   */
  const refusal =
    invoice.creationState === 'CREATE_FAILED'
      ? (tetrapayRefusalScreen(
          invoice.creationErrorCode,
          reference,
          retry,
          orderId,
          kind,
          payment.id,
        ) ??
        rialitRefusalScreen(invoice.creationErrorCode, reference, retry, orderId, kind, payment.id))
      : null;
  if (refusal !== null && (payment.state === 'FAILED' || payment.state === 'PENDING')) {
    return refusal;
  }
  if (payment.state === 'FAILED') {
    // Round 6: the customer's own cancel, a rejection with reasons, a buyer with another invoice.
    const failed = failedCardScreen(payment, invoice, orderId, cardFacts, screen);
    if (failed !== null) return failed;
    // A create the gateway refused is "unavailable" — or, Round 11 A8, "busy" when it was the
    // provider's own rate limit; an invoice it did not approve failed.
    return screen(
      invoice.creationState === 'CREATE_FAILED'
        ? createEndedRateLimited(invoice.provider, invoice.creationErrorCode)
          ? 'bot.payment.gateway_busy'
          : 'bot.payment.gateway_unavailable'
        : 'bot.payment.gateway_failed',
      [...tonPaysV2RefundPageButton(invoice), retry],
      'NOTICE',
    );
  }
  if (
    payment.state !== 'PENDING' ||
    payment.expiresAt === null ||
    payment.expiresAt.getTime() <= at.getTime()
  ) {
    return screen(
      'bot.payment.gateway_closed',
      [...tonPaysV2RefundPageButton(invoice), retry],
      'NOTICE',
    );
  }
  /*
   * Telegram Stars (Package A): the invoice is its own Telegram message, sent by this bot —
   * Telegram cannot turn a text message into an invoice, so it follows this one. The summary
   * shows the principal, the fee when there is one, the payable in the sales currency and the
   * Stars asked for — all from THIS attempt's snapshot — while the invoice is being sent and
   * once it has been.
   *
   * B12: no «check payment status» button here. A Stars payment settles from Telegram's own
   * `successful_payment`, never from a status read, so the button could only ever answer
   * "still waiting"; the invoice message's Pay button (Telegram's own, the first and only
   * button of an invoice sent with no keyboard) is the one action, and the way back stays.
   */
  if (
    PAYMENT_GATEWAY_DESCRIPTORS[invoice.provider].invoiceCredential === 'BOT_TOKEN' &&
    (invoice.creationState === 'CREATING' || invoice.creationState === 'CREATED')
  ) {
    return {
      ...starsInvoiceBody(payment, invoice.sentAmount),
      buttons: [mainMenuButton()],
      orderId,
      wizard: { kind, step: 'INVOICE', paymentId: payment.id },
    };
  }
  /*
   * The loading screen: the worker edits this very message into the invoice once it exists.
   * Landed at `INVOICE_LOADING` and marked `INVOICE_PENDING` by the turn once its edit has
   * been asked for (`editWizard`). It carries the check button, gated from both, so a
   * worker edit that did not land is one tap from the current attempt.
   */
  if (invoice.creationState === 'CREATING') {
    return screen('bot.payment.gateway_preparing', [check], 'INVOICE_LOADING', true);
  }
  /*
   * F3 (round N): each end says what actually happened, and each offers a way on that opens
   * a NEW attempt — none of these is an open attempt (`findOpenAttempt`), so the retry is
   * never handed this one back.
   *
   * - A create the gateway REFUSED is "unavailable" even while its payment is still PENDING
   *   (the failure's own write did not land): it was a refusal, never a lost answer.
   * - An invoice the gateway reported CREATED with no link a customer can open: its answer
   *   was received, so it is not "the answer was lost".
   * - Only a create whose answer really was lost (`CREATE_UNKNOWN`) is `gateway_unknown`.
   */
  if (invoice.creationState === 'CREATE_FAILED') {
    const failed = failedCardScreen(payment, invoice, orderId, cardFacts, screen);
    if (failed !== null) return failed;
    return screen(
      createEndedRateLimited(invoice.provider, invoice.creationErrorCode)
        ? 'bot.payment.gateway_busy'
        : 'bot.payment.gateway_unavailable',
      [retry],
      'NOTICE',
    );
  }
  if (isV2) {
    const mode = invoice.tonPaysV2?.paymentMode;
    if (invoice.creationState !== 'CREATED' || mode === undefined || invoice.finalAmount === null) {
      return screen('bot.payment.tonpays_v2_waiting_for_evidence', [check], 'INVOICE');
    }
    if (invoice.providerStatus === 'expired') {
      return screen('bot.payment.tonpays_v2_waiting_for_evidence', [check], 'INVOICE');
    }
    if (invoice.providerStatus === 'cancelled') {
      return screen('bot.payment.gateway_cancelled', [retry], 'NOTICE');
    }
    if (invoice.providerStatus === 'rejected') {
      return (
        failedCardScreen(payment, invoice, orderId, cardFacts, screen) ??
        screen('bot.payment.gateway_failed', [retry], 'NOTICE')
      );
    }
    if (mode.mode === 'custom') {
      const unverified = tonPaysV2VerificationScreen(payment, invoice, at, cardFacts, [
        check,
        retry,
      ]);
      if (unverified !== null && mode.source === 'telegram' && invoice.botInstanceId !== null) {
        return { ...screen(unverified.key, unverified.buttons, 'INVOICE'), ...unverified.with };
      }
      return mode.source === 'telegram' && invoice.botInstanceId !== null
        ? cardTransferScreen(payment, invoice, orderId, at, cardFacts)
        : screen('bot.payment.gateway_no_link', [check], 'NOTICE');
    }
    if (invoice.providerStatus === 'processing') {
      return screen('bot.payment.tonpays_v2_waiting_for_evidence', [check], 'INVOICE');
    }
    const exact = tonPaysV2HasPaymentNeed(invoice, 'less')
      ? invoice.tonPaysV2RemainingAmount
      : invoice.finalAmount;
    const links: CustomerButton[] = [];
    if (invoice.webInvoiceUrl !== null)
      links.push({
        // Beside the bot's link, «online payment» says nothing: each button names its place.
        ...inlineLabel(
          invoice.invoiceUrl === null ? 'payment.gateway_pay' : 'payment.tonpays_web_open',
        ),
        url: invoice.webInvoiceUrl,
        paymentMethod: invoice.provider,
      });
    if (invoice.invoiceUrl !== null)
      links.push({
        ...inlineLabel('payment.tonpays_bot_open'),
        url: invoice.invoiceUrl,
        paymentMethod: invoice.provider,
      });
    if (exact === undefined || exact <= 0n || links.length === 0) {
      return screen('bot.payment.gateway_no_link', [check], 'NOTICE');
    }
    if (tonPaysV2HasPaymentNeed(invoice, 'more')) {
      return screen('bot.payment.tonpays_v2_waiting_for_evidence', [check], 'INVOICE');
    }
    return {
      ...screen(
        'bot.payment.gateway_invoice',
        [...links, ...tonPaysV2RefundPageButton(invoice), check],
        'INVOICE',
      ),
      values: {
        total: money(exact, 'IRR'),
        expiresAt: payment.expiresAt,
        reference,
        ...(links.length > 1 ? { ways: links.length } : {}),
        ...(exact === invoice.finalAmount ? tonPaysV2Breakdown(payment, invoice, exact) : {}),
      },
    };
  }
  if (gatewayInvoiceHasCardTransfer(invoice) && invoice.creationState === 'CREATED') {
    return cardTransferScreen(payment, invoice, orderId, at, cardFacts);
  }
  // TonPays (website) holds two links; the route's «لینک پرداخت» chose one, frozen on the attempt.
  const chosen = chooseTonPaysLink(invoice.paymentLink, invoice);
  const link = chosen?.url ?? null;
  if (invoice.creationState === 'CREATED' && link === null) {
    return screen('bot.payment.gateway_no_link', [retry], 'NOTICE');
  }
  if (invoice.creationState !== 'CREATED' || link === null) {
    return screen('bot.payment.gateway_unknown', [retry], 'NOTICE');
  }
  /*
   * A route that charges a customer fee shows the three figures apart (WP18): the
   * principal — the order amount, or the top-up the wallet receives — the gateway fee, and
   * the payable the invoice asks for. From THIS attempt's snapshot, never the route's
   * current rate. With no fee the single amount is already all three.
   */
  const fee = payment.customerFee;
  /*
   * Rialit's link lives thirty minutes while the attempt lives seventy (owner rule): the
   * customer is shown the LINK's deadline, and once it has passed the pay button is no longer
   * offered — the check button stays, since Rialit can still report a payment made in time.
   */
  const payBy =
    invoice.provider === 'RIALIT'
      ? rialitLinkDeadline(invoice.createdInvoiceAt ?? invoice.createdAt, payment.expiresAt)
      : payment.expiresAt;
  const linkOpen = payBy.getTime() > at.getTime();
  /*
   * Rialit, with Nexa's own fee off and Rialit's payer fee on (owner rule: only ONE side
   * charges): the customer pays Rialit's `payer_amount`, so that is the figure shown — the
   * order (or top-up) as sent, Rialit's fee, and what the page will ask for, all in Rialit's
   * Toman. Display only: the payment settles and credits its principal as on every route.
   */
  const rialitPayerFee =
    invoice.provider === 'RIALIT' &&
    (fee === null || fee.fee.amountMinor === 0n) &&
    invoice.finalAmount !== null &&
    invoice.finalAmount > invoice.sentAmount
      ? invoice.finalAmount - invoice.sentAmount
      : null;
  const invoiceBody: Pick<PendingReply, 'key' | 'values'> =
    rialitPayerFee !== null && invoice.finalAmount !== null
      ? {
          key:
            payment.orderId === null
              ? 'bot.payment.gateway_invoice_topup_fee'
              : 'bot.payment.gateway_invoice_order_fee',
          values: {
            principal: money(invoice.sentAmount, 'IRT'),
            fee: money(rialitPayerFee, 'IRT'),
            payable: money(invoice.finalAmount, 'IRT'),
            expiresAt: payBy,
            reference,
          },
        }
      : fee !== null && fee.fee.amountMinor > 0n
        ? {
            key:
              payment.orderId === null
                ? 'bot.payment.gateway_invoice_topup_fee'
                : 'bot.payment.gateway_invoice_order_fee',
            values: {
              principal: payment.amount,
              fee: fee.fee,
              payable: fee.payable,
              expiresAt: payBy,
              reference,
            },
          }
        : {
            key: 'bot.payment.gateway_invoice',
            values: { total: payment.amount, expiresAt: payBy, reference },
          };
  return {
    ...invoiceBody,
    buttons: [
      ...(linkOpen
        ? [
            {
              ...inlineLabel(
                invoice.provider === 'TONPAYS' && chosen?.kind === 'TELEGRAM_BOT'
                  ? 'payment.tonpays_bot_open'
                  : (PROVIDER_PAY_BUTTON_KEYS[invoice.provider] ?? 'payment.gateway_pay'),
              ),
              url: link,
              paymentMethod: invoice.provider,
            },
          ]
        : []),
      check,
      mainMenuButton(),
    ],
    orderId,
    wizard: { kind, step: 'INVOICE', paymentId: payment.id },
  };
}

export function topupButton(): CustomerButton {
  return {
    ...inlineLabel('wallet.topup'),
    data: TOPUP_MENU_CALLBACK_PREFIX,
  };
}

export function paymentAmountRefusal(error: unknown): Pick<PendingReply, 'key' | 'values'> | null {
  if (!isNexaError(error) || error.code !== COMMERCE_ERROR_CODES.PAYMENT_GATEWAY_AMOUNT_REJECTED) {
    return null;
  }
  const parsed = paymentRouteAmountLimitDetailsSchema.safeParse(error.details);
  if (!parsed.success) return null;
  const { side, amountMinor, boundMinor, currency } = parsed.data;
  return {
    key:
      side === 'BELOW_MINIMUM'
        ? 'bot.payment.amount_below_minimum'
        : 'bot.payment.amount_above_maximum',
    values: {
      amount: money(BigInt(amountMinor), currency),
      limit: money(BigInt(boundMinor), currency),
    },
  };
}
