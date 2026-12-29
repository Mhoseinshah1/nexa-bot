import {
  MINIAPP_RECEIPT_MAX_BYTES,
  type ActorContext,
  type Clock,
  type IdempotencyStore,
  type MiniAppTonPaysV2ActionResult,
  type MiniAppTonPaysV2Payment,
  type PaymentId,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { CustomerRepository } from '../../customers/application/ports.js';
import type {
  GatewayInvoiceRecord,
  GatewayInvoiceRepository,
  GatewayProviderRequestRepository,
} from '../../payments/application/gateway-invoice-ports.js';
import type { GatewayReceiptCaptureService } from '../../payments/application/gateway-receipt-capture.service.js';
import type { PaymentRepository } from '../../payments/application/ports.js';
import { gatewaySettlementDeadline } from '../../payments/domain/settlement.js';
import {
  tonPaysV2Unverified,
  type TonPaysV2InvoiceObservation,
} from '../../payments/domain/tonpays-v2.js';
import { checkReceiptImage } from '../domain/receipt-image.js';
import { uploadMiniAppReceiptFile } from './miniapp-receipt.service.js';
import type { ReceiptImageUploader } from './ports.js';

type CustomerPayment = {
  readonly paymentId: string;
  readonly botInstanceId: string;
  readonly customerId: UserId;
};
type CustomerPaymentView = Omit<CustomerPayment, 'botInstanceId'> & {
  readonly botInstanceId: string | null;
};

type CustomerAction =
  | { readonly kind: 'CANCEL' }
  | { readonly kind: 'CHANGE_CARD' }
  | { readonly kind: 'RECEIPT'; readonly bytes: Uint8Array; readonly declaredMimeType: string }
  | {
      readonly kind: 'REFUND_DESTINATION';
      readonly cardNumber: string;
      readonly cardName: string;
      readonly confirmed: true;
    };

type RefundProjection = {
  readonly status: NonNullable<MiniAppTonPaysV2Payment['refundStatus']>;
  readonly destinationRegistered: boolean;
};

export class TonPaysV2CustomerService {
  constructor(
    private readonly deps: {
      readonly payments: Pick<PaymentRepository, 'findById'>;
      readonly invoices: Pick<GatewayInvoiceRepository, 'findByPayment'>;
      readonly requests: Pick<GatewayProviderRequestRepository, 'factsFor'>;
      readonly customers: Pick<CustomerRepository, 'findById'>;
      readonly refund: (
        scope: TenantContext,
        paymentId: PaymentId,
      ) => Promise<RefundProjection | null>;
      readonly captures: Pick<
        GatewayReceiptCaptureService,
        | 'cancelOffered'
        | 'refundCardOffered'
        | 'tonPaysV2ReceiptOffered'
        | 'tonPaysV2CardChangeDecision'
        | 'requestCancel'
        | 'requestCardChange'
        | 'requestRefund'
        | 'openReceiptCapture'
        | 'receivePhoto'
      >;
      readonly uploader: ReceiptImageUploader;
      readonly idempotency: IdempotencyStore;
      readonly clock: Clock;
    },
  ) {}

  async view(
    scope: TenantContext,
    _actor: ActorContext,
    input: CustomerPaymentView,
  ): Promise<MiniAppTonPaysV2Payment | null> {
    const attempt = await this.ownedAttempt(scope, input);
    if (attempt === null) return null;
    const { invoice, payment } = attempt;
    const config = invoice.tonPaysV2?.paymentMode;
    if (config === undefined) return null;
    const [facts, refund] = await Promise.all([
      this.deps.requests.factsFor(scope, payment.id),
      this.deps.refund(scope, payment.id),
    ]);
    const status = invoiceStatus(invoice);
    const common = {
      status,
      finalAmountRial: invoice.finalAmount?.toString() ?? null,
      paidAmountRial: invoice.tonPaysV2PaidAmount?.toString() ?? null,
      remainingAmountRial: invoice.tonPaysV2RemainingAmount?.toString() ?? null,
      overpaymentAmountRial: invoice.tonPaysV2OverpaymentAmount?.toString() ?? null,
      rejectionCode: (facts?.rejectReasons[0] ?? null) as MiniAppTonPaysV2Payment['rejectionCode'],
      refundStatus: refund?.status ?? null,
      ...(invoice.tonPaysV2Verification === undefined
        ? {}
        : { verification: invoice.tonPaysV2Verification }),
      ...(invoice.tonPaysV2RefundUrl === undefined
        ? {}
        : { refundUrl: invoice.tonPaysV2RefundUrl }),
    };
    if (config.mode === 'hosted') {
      // The provider also accepts proof of an earlier transfer on the expired page.
      const showPage =
        (status === 'expired' && payment.state !== 'CONFIRMED') ||
        (payment.state === 'PENDING' &&
          invoice.creationState === 'CREATED' &&
          ((status === 'need_action_less' &&
            (gatewaySettlementDeadline(payment)?.getTime() ?? 0) >
              this.deps.clock.now().getTime()) ||
            ((status === null || status === 'pending') &&
              payment.providerReviewUntil === null &&
              payment.expiresAt !== null &&
              payment.expiresAt > this.deps.clock.now() &&
              (invoice.tonPaysV2PaidAmount ?? 0n) === 0n)));
      return {
        kind: 'HOSTED',
        ...common,
        webUrl: showPage ? invoice.webInvoiceUrl : null,
        telegramUrl: showPage ? invoice.invoiceUrl : null,
        ...(input.botInstanceId !== null && invoice.botInstanceId === scope.botInstanceId
          ? {
              actions: {
                canCancel: await this.deps.captures.cancelOffered(scope, {
                  ...input,
                  botInstanceId: input.botInstanceId,
                }),
                canSetRefundDestination:
                  refund?.destinationRegistered !== true &&
                  (await this.deps.captures.refundCardOffered(scope, {
                    ...input,
                    botInstanceId: input.botInstanceId,
                  })),
              },
            }
          : {}),
      };
    }
    if (config.source === 'telegram') return { kind: 'CUSTOM_TELEGRAM', ...common };
    if (input.botInstanceId === null) return null;
    const botPayment = { ...input, botInstanceId: input.botInstanceId };

    const at = this.deps.clock.now();
    const active = payment.state === 'PENDING' && invoice.creationState === 'CREATED';
    const beforeTransfer =
      active &&
      payment.expiresAt !== null &&
      payment.expiresAt > at &&
      (status === 'pending' || status === null) &&
      payment.providerReviewUntil === null &&
      (invoice.tonPaysV2PaidAmount ?? 0n) === 0n;
    const reviewDeadline = gatewaySettlementDeadline(payment);
    const remaining = invoice.tonPaysV2RemainingAmount;
    const supplemental =
      active &&
      status === 'need_action_less' &&
      reviewDeadline !== null &&
      reviewDeadline > at &&
      invoice.providerInvoiceId !== null &&
      facts?.need === 'LESS' &&
      facts.remainingInvoiceId === invoice.providerInvoiceId &&
      remaining !== undefined &&
      remaining > 0n &&
      facts.remainingAmount === remaining &&
      (facts.remainingCardNumber === null || facts.remainingCardNumber === invoice.cardNumber);
    const destination =
      !tonPaysV2Unverified(invoice.tonPaysV2Verification) &&
      (beforeTransfer || supplemental) &&
      invoice.cardNumber !== null &&
      invoice.cardName !== null &&
      invoice.tonPaysV2CardBankName !== undefined
        ? {
            cardNumber: invoice.cardNumber,
            holderName: invoice.cardName,
            bankName: invoice.tonPaysV2CardBankName,
          }
        : null;
    const change =
      beforeTransfer && destination !== null
        ? await this.deps.captures.tonPaysV2CardChangeDecision(scope, invoice)
        : null;
    return {
      kind: 'CUSTOM_WEB',
      ...common,
      destination,
      cardChangeAvailableAt:
        change?.kind === 'COOLDOWN'
          ? new Date(at.getTime() + change.retryAfterSeconds * 1000).toISOString()
          : null,
      actions: {
        canCancel: beforeTransfer && (await this.deps.captures.cancelOffered(scope, botPayment)),
        canChangeCard: change?.kind === 'AVAILABLE',
        canSubmitReceipt: await this.deps.captures.tonPaysV2ReceiptOffered(scope, payment, invoice),
        canSetRefundDestination:
          status === 'need_action_more' &&
          refund?.destinationRegistered !== true &&
          (await this.deps.captures.refundCardOffered(scope, botPayment)),
      },
    };
  }

  async action(
    scope: TenantContext,
    actor: ActorContext,
    input: CustomerPayment & {
      readonly idempotencyKey: string;
      readonly action: CustomerAction;
    },
  ): Promise<MiniAppTonPaysV2ActionResult> {
    const attempt = await this.ownedAttempt(scope, input);
    const mode = attempt?.invoice.tonPaysV2?.paymentMode;
    if (
      attempt === null ||
      mode === undefined ||
      attempt.invoice.botInstanceId !== scope.botInstanceId ||
      (mode.mode === 'custom' && mode.source !== 'web') ||
      (mode.mode === 'hosted' &&
        input.action.kind !== 'CANCEL' &&
        input.action.kind !== 'REFUND_DESTINATION')
    ) {
      return { accepted: false };
    }
    switch (input.action.kind) {
      case 'CANCEL':
        return { accepted: await this.deps.captures.requestCancel(scope, actor, input) };
      case 'CHANGE_CARD':
        return { accepted: await this.deps.captures.requestCardChange(scope, actor, input) };
      case 'REFUND_DESTINATION':
        return {
          accepted:
            (await this.deps.captures.requestRefund(scope, actor, {
              ...input,
              text: `${input.action.cardNumber}\n${input.action.cardName}`,
              confirmed: input.action.confirmed,
            })) === 'REQUESTED',
        };
      case 'RECEIPT': {
        const image = checkReceiptImage({
          bytes: input.action.bytes,
          declaredMimeType: input.action.declaredMimeType,
          maxBytes: MINIAPP_RECEIPT_MAX_BYTES,
        });
        if (image.outcome === 'REFUSED' || scope.botInstanceId === null) return { accepted: false };
        const customer = await this.deps.customers.findById(scope, input.customerId);
        if (customer == null || customer.telegramUserId == null) return { accepted: false };
        const capture = await this.deps.captures.openReceiptCapture(scope, actor, input);
        if (capture === null) return { accepted: false };
        const file = await uploadMiniAppReceiptFile(
          this.deps,
          { scope, botInstanceId: scope.botInstanceId, telegramUserId: customer.telegramUserId },
          {
            bytes: input.action.bytes,
            idempotencyKey: `${input.idempotencyKey}:tonpays-v2:${attempt.payment.id}`,
          },
          image.mimeType,
        );
        const received = await this.deps.captures.receivePhoto(scope, actor, {
          ...input,
          file,
          expectedPaymentId: attempt.payment.id,
        });
        return { accepted: received === 'QUEUED' || received === 'ALREADY_SENT' };
      }
    }
  }

  private async ownedAttempt(scope: TenantContext, input: CustomerPaymentView) {
    if (scope.botInstanceId !== input.botInstanceId || !/^[0-9a-f-]{36}$/u.test(input.paymentId))
      return null;
    const payment = await this.deps.payments.findById(scope, input.paymentId as PaymentId);
    if (
      payment === null ||
      payment.customerId !== input.customerId ||
      payment.gatewayProvider !== 'TONPAYS_V2'
    ) {
      return null;
    }
    const invoice = await this.deps.invoices.findByPayment(scope, payment.id);
    if (invoice?.tonPaysV2 === undefined || invoice.provider !== 'TONPAYS_V2') return null;
    if (
      invoice.tonPaysV2.paymentMode.mode === 'custom' &&
      (scope.botInstanceId === null || invoice.botInstanceId !== scope.botInstanceId)
    )
      return null;
    return { payment, invoice };
  }
}

function invoiceStatus(
  invoice: GatewayInvoiceRecord,
): TonPaysV2InvoiceObservation['status'] | null {
  switch (invoice.providerStatus) {
    case 'pending':
    case 'processing':
    case 'need_action_less':
    case 'need_action_more':
    case 'approved':
    case 'rejected':
    case 'cancelled':
    case 'expired':
      return invoice.providerStatus;
    default:
      return null;
  }
}
