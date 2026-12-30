import { randomBytes } from 'node:crypto';
import type { Money, ResolvedConversion } from '@nexa/contracts';
import type {
  CardTransferGatewayAdapter,
  GatewayCancelOutcome,
  GatewayCardChangeOutcome,
  GatewayCardChangePolicy,
  GatewayCardInstructions,
  GatewayCreateOutcome,
  GatewayCreateRequest,
  GatewayInquiryContext,
  GatewayInquiryOutcome,
  GatewayProviderFacts,
  GatewayReceiptFile,
  GatewayReceiptOutcome,
  GatewayRefundCard,
  GatewayRefundOutcome,
  TonPaysV2CredentialProbe,
  TonPaysV2CredentialWitness,
  TonPaysV2PaymentMode,
  TonPaysV2WriteContext,
} from '../application/gateway-invoice-ports.js';
import {
  tonPaysV2AmountOf,
  tonPaysV2InvoiceVerdict,
  tonPaysV2MatchesInvoice,
  tonPaysV2ReceiptAvailable,
  tonPaysV2Unverified,
  TONPAYS_V2_CARD_CHANGE_COOLDOWN_SECONDS,
  TONPAYS_V2_RECEIPT_LIMIT,
  type TonPaysV2InvoiceIdentity,
  type TonPaysV2InvoiceObservation,
  type TonPaysV2Verification,
} from '../domain/tonpays-v2.js';
import { TonPaysV2Client, TonPaysV2Error, type TonPaysV2Invoice } from './tonpays-v2-client.js';
import { CENTRALPAY_INTEGER_RANDOM_BYTES, centralpayInteger } from '../domain/centralpay.js';

type ClientOptions = ConstructorParameters<typeof TonPaysV2Client>[0];

const ATTEMPT_LIFETIME_MINUTES = 60;
const RECEIPT_LIMIT_BYTES = 10 * 1024 * 1024;
const missingOperation = {
  kind: 'REFUSED',
  code: 'nexa.tonpays_v2_operation_unavailable',
  configuration: true,
} as const;
const writeMismatch = { kind: 'UNKNOWN', code: 'nexa.tonpays_v2_write_mismatch' } as const;
/** P. 37: a receipt and a card change are refused until the payer has verified. */
const verificationRequired = {
  kind: 'REFUSED',
  code: 'verification_required',
  configuration: false,
} as const;
const writeUnavailable = {
  kind: 'REFUSED',
  code: 'nexa.tonpays_v2_state_changed',
  configuration: false,
} as const;

export class TonPaysV2Adapter implements CardTransferGatewayAdapter {
  readonly provider = 'TONPAYS_V2' as const;
  readonly unit = 'IRR' as const;
  readonly attemptLifetimeMs = ATTEMPT_LIFETIME_MINUTES * 60_000;
  // Local worker budgets, separate from the provider's dynamic rate limits.
  readonly callBudgetPerMinute = 20;
  readonly inquiryBudgetPerMinute = 12;
  readonly receiptMaxBytes = RECEIPT_LIMIT_BYTES;

  constructor(
    private readonly fetch?: ClientOptions['fetch'],
    private readonly onResponseTime?: ClientOptions['onResponseTime'],
  ) {}

  providerAmountOf(amount: Money, conversion: ResolvedConversion): bigint | null {
    return tonPaysV2AmountOf(amount, conversion);
  }

  newOrderId(): string {
    return `NX${randomBytes(9).toString('hex')}`;
  }

  newCustomerNumber(): string {
    return centralpayInteger(randomBytes(CENTRALPAY_INTEGER_RANDOM_BYTES));
  }

  async probeCredential(
    apiKey: string,
    witness: TonPaysV2CredentialWitness | null,
  ): Promise<TonPaysV2CredentialProbe> {
    const mode = witness?.paymentMode ?? { mode: 'hosted', returnUrl: null };
    try {
      const invoice = await this.client(apiKey, mode).getInvoice(
        witness?.invoiceId ?? this.newOrderId(),
        mode.mode === 'custom' ? mode.source : undefined,
      );
      return {
        kind: 'ACCEPTED',
        ownership:
          witness !== null && tonPaysV2MatchesInvoice(witness, invoiceObservation(invoice))
            ? 'MATCHED_INVOICE'
            : 'UNVERIFIED',
      };
    } catch (error: unknown) {
      if (!(error instanceof TonPaysV2Error))
        return { kind: 'UNAVAILABLE', code: 'unexpected_response' };
      // The documented merchant-scoped 404 follows authentication. It proves access to
      // the API, while the invoice may belong to another store or no longer be present.
      if (error.status === 404 && error.code === 'not_found') {
        return { kind: 'ACCEPTED', ownership: 'UNVERIFIED' };
      }
      return { kind: error.status === 403 ? 'REFUSED' : 'UNAVAILABLE', code: error.code };
    }
  }

  async createInvoice(
    apiKey: string,
    request: GatewayCreateRequest,
  ): Promise<GatewayCreateOutcome> {
    const config = request.tonPaysV2?.paymentMode;
    const payer = request.providerUserId;
    if (config === undefined || payer == null || request.callbackUrl === null) {
      return { kind: 'REFUSED', code: 'nexa.tonpays_v2_config_missing', configuration: true };
    }

    try {
      const invoice = await this.client(apiKey, config).createInvoice({
        orderId: request.orderId,
        amount: request.amount,
        payer,
        mode: config.mode,
        ...(config.mode === 'custom' ? { source: config.source } : {}),
        callbackUrl: request.callbackUrl,
        ...(config.returnUrl === null ? {} : { returnUrl: config.returnUrl }),
        // The invoice closes when this attempt does, whatever the merchant's panel is set to.
        expirationMinutes: ATTEMPT_LIFETIME_MINUTES,
      });
      const observed = invoiceObservation(invoice);
      if (
        !tonPaysV2MatchesInvoice(
          {
            invoiceId: null,
            orderId: request.orderId,
            payer,
            requestAmount: request.amount,
            finalAmount: null,
          },
          observed,
        ) ||
        observed.status !== 'pending'
      ) {
        return { kind: 'UNKNOWN', code: 'nexa.tonpays_v2_create_mismatch' };
      }
      if (request.customerFeeCharged !== false && observed.payerFeeAmount > 0n) {
        return {
          kind: 'REFUSED',
          code: 'nexa.tonpays_v2_duplicate_payer_fee',
          configuration: true,
          providerInvoiceId: observed.invoiceId,
        };
      }

      const card = config.mode === 'custom' ? invoiceCard(invoice) : null;
      return {
        kind: 'CREATED',
        invoiceId: observed.invoiceId,
        orderId: observed.orderId,
        status: observed.status,
        requestAmount: observed.requestAmount,
        finalAmount: observed.finalAmount,
        invoiceUrl: config.mode === 'hosted' ? (invoice.bot_invoice_url ?? null) : null,
        webInvoiceUrl: config.mode === 'hosted' ? (invoice.web_invoice_url ?? null) : null,
        instructions: card,
        cardChange: card === null ? null : invoiceCardPolicy(invoice),
        tonPaysV2: observed,
      };
    } catch (error: unknown) {
      if (!(error instanceof TonPaysV2Error))
        return { kind: 'UNKNOWN', code: 'nexa.tonpays_v2_create_failed' };
      const details =
        error.status === null
          ? { code: error.code }
          : { code: error.code, httpStatus: error.status };
      if (error.code === 'order_id_already_used') return { kind: 'AMBIGUOUS', ...details };
      if (error.outcomeUnknown) return { kind: 'UNKNOWN', ...details };
      if (
        error.status === 429 ||
        (error.status === 503 && error.code === 'payment_card_unavailable')
      ) {
        return { kind: 'RATE_LIMITED', ...details, ...retryDelay(error) };
      }
      return { kind: 'REFUSED', ...details, configuration: error.status === 403 };
    }
  }

  async inquire(
    apiKey: string,
    invoiceId: string,
    context?: GatewayInquiryContext,
  ): Promise<GatewayInquiryOutcome> {
    const attempt = context?.tonPaysV2;
    const payer = context?.providerUserId;
    if (context === undefined || attempt === undefined || payer == null) {
      return { kind: 'CONFIGURATION', code: 'nexa.tonpays_v2_config_missing' };
    }
    const config = attempt.paymentMode;
    try {
      const client = this.client(apiKey, config);
      const source = config.mode === 'custom' ? config.source : undefined;
      const invoice = await client.getInvoice(invoiceId, source);
      const observed = invoiceObservation(invoice);
      const expected: TonPaysV2InvoiceIdentity = {
        invoiceId: context.byOrderId === true ? null : invoiceId,
        orderId: context.providerOrderId,
        payer,
        requestAmount: context.sentAmount,
        finalAmount: attempt.finalAmount,
      };
      const duplicateFee = attempt.customerFeeCharged !== false && observed.payerFeeAmount > 0n;
      const verdict =
        duplicateFee || (invoice.rejection != null && observed.status !== 'rejected')
          ? 'MISMATCH'
          : tonPaysV2InvoiceVerdict(expected, observed, attempt.signedApproval);
      const refundUrl =
        verdict !== 'MISMATCH' &&
        invoice.web_refund_url === undefined &&
        observed.status === 'rejected' &&
        observed.rejectionCode === 'underpaid'
          ? await refundPage(client, observed.invoiceId, source)
          : invoice.web_refund_url;
      return {
        kind: 'OBSERVED',
        invoiceId: observed.invoiceId,
        orderId: observed.orderId,
        status: observed.status,
        paid: verdict === 'APPROVED',
        verdict,
        requestAmount: observed.requestAmount,
        finalAmount: observed.finalAmount,
        ...(verdict === 'MISMATCH'
          ? {
              ...(context.byOrderId === true &&
              !duplicateFee &&
              observed.status === 'rejected' &&
              observed.rejectionCode == null &&
              tonPaysV2MatchesInvoice(expected, observed)
                ? { tonPaysV2IdentityOnly: true as const }
                : {}),
              mismatchReason: duplicateFee
                ? 'TONPAYS_V2_DUPLICATE_PAYER_FEE'
                : 'TONPAYS_V2_EVIDENCE_MISMATCH',
            }
          : {
              tonPaysV2: {
                ...observed,
                ...(invoice.receipts.length === 0 ? {} : { hasReceipts: true as const }),
                ...(invoice.expires_at == null ? {} : { expiresAt: new Date(invoice.expires_at) }),
                // An omitted field or failed lookup cannot revoke a previously observed page.
                ...(refundUrl === undefined ? {} : { refundUrl }),
                merchantFeeAmount:
                  verdict === 'APPROVED'
                    ? (attempt.signedApproval?.merchantFeeAmount ?? null)
                    : null,
              },
              facts: invoiceFacts(invoice, observed),
              tonPaysV2Payable: payableInvoice(invoice, config),
            }),
        fundsDetected: observed.status === 'processing' && invoice.receipts.length > 0,
      };
    } catch (error: unknown) {
      if (!(error instanceof TonPaysV2Error))
        return { kind: 'FAILED', code: 'nexa.tonpays_v2_inquiry_failed' };
      if (error.status === 404) return { kind: 'NOT_FOUND', code: error.code };
      if (error.status === 429 || (error.status === 503 && error.retryAfterSeconds !== null)) {
        return { kind: 'RATE_LIMITED', code: error.code, ...retryDelay(error) };
      }
      if (error.status === 403) return { kind: 'CONFIGURATION', code: error.code };
      return { kind: 'FAILED', code: error.code };
    }
  }

  parseWebhook(): null {
    // V2 uses the separate authenticated, durable inbox. The legacy hint endpoint cannot
    // interpret evidence for this provider.
    return null;
  }

  async changeCard(
    apiKey: string,
    invoiceId: string,
    context?: TonPaysV2WriteContext,
  ): Promise<GatewayCardChangeOutcome> {
    if (context?.paymentMode.mode !== 'custom') return missingOperation;
    try {
      const { source } = context.paymentMode;
      const client = this.client(apiKey, context.paymentMode);
      const before = await client.getInvoice(invoiceId, source);
      if (!matchesWrite(context, invoiceId, invoiceObservation(before))) return writeMismatch;
      if (tonPaysV2Unverified(verificationOf(before))) return verificationRequired;
      if (invoiceCardPolicy(before).showChangeCard !== true) return writeUnavailable;
      if (before.card_change_available_at != null) {
        const retryAfterMs = Date.parse(before.card_change_available_at) - Date.now();
        if (retryAfterMs > 0) {
          return {
            kind: 'RATE_LIMITED',
            code: 'card_change_too_soon',
            retryAfterMs,
            notSent: true,
          };
        }
      }
      const invoice = await client.changeCard(invoiceId, 'transfer_failed', source);
      const observed = invoiceObservation(invoice);
      const instructions = invoiceCard(invoice);
      if (
        !matchesWrite(context, invoiceId, observed) ||
        observed.status !== 'pending' ||
        observed.paidAmount !== 0n ||
        invoice.receipts.length !== 0 ||
        instructions === null
      ) {
        return writeMismatch;
      }
      return {
        kind: 'CHANGED',
        instructions,
        policy: invoiceCardPolicy(invoice, TONPAYS_V2_CARD_CHANGE_COOLDOWN_SECONDS),
        finalAmount: observed.finalAmount,
      };
    } catch (error: unknown) {
      return classifyWriteError(error);
    }
  }

  async uploadReceipt(
    apiKey: string,
    invoiceId: string,
    file: GatewayReceiptFile,
    context?: TonPaysV2WriteContext,
  ): Promise<GatewayReceiptOutcome> {
    if (context?.paymentMode.mode !== 'custom')
      return { ...missingOperation, receiptRefused: false };
    try {
      const { source } = context.paymentMode;
      const client = this.client(apiKey, context.paymentMode);
      const before = await client.getInvoice(invoiceId, source);
      if (!matchesWrite(context, invoiceId, invoiceObservation(before))) return writeMismatch;
      if (tonPaysV2Unverified(verificationOf(before))) {
        return { ...verificationRequired, receiptRefused: false };
      }
      if (
        !tonPaysV2ReceiptAvailable(before.status, [], verificationOf(before)) ||
        before.receipts.length >= TONPAYS_V2_RECEIPT_LIMIT
      ) {
        return { ...writeUnavailable, receiptRefused: false };
      }
      const invoice = await client.submitReceipt(
        invoiceId,
        {
          bytes: file.bytes,
          filename: file.fileName,
          contentType: file.mimeType,
        },
        source,
      );
      const observed = invoiceObservation(invoice);
      if (
        !matchesWrite(context, invoiceId, observed) ||
        observed.status !== 'processing' ||
        invoice.receipts.length <= before.receipts.length
      ) {
        return writeMismatch;
      }
      return { kind: 'ACCEPTED', status: 'processing', paid: false, receiptReceived: true };
    } catch (error: unknown) {
      const result = classifyWriteError(error);
      return result.kind === 'REFUSED'
        ? {
            ...result,
            receiptRefused: error instanceof TonPaysV2Error && error.code === 'validation_failed',
          }
        : result;
    }
  }

  async cancelInvoice(
    apiKey: string,
    invoiceId: string,
    context?: TonPaysV2WriteContext,
  ): Promise<GatewayCancelOutcome> {
    if (context === undefined) return missingOperation;
    const config = context.paymentMode;
    try {
      const source = config.mode === 'custom' ? config.source : undefined;
      const client = this.client(apiKey, config);
      const before = await client.getInvoice(invoiceId, source);
      if (!matchesWrite(context, invoiceId, invoiceObservation(before))) return writeMismatch;
      if (before.status !== 'pending' || before.paid_amount !== 0 || before.receipts.length !== 0) {
        return writeUnavailable;
      }
      const invoice = await client.cancelInvoice(invoiceId, source);
      const observed = invoiceObservation(invoice);
      if (
        !matchesWrite(context, invoiceId, observed) ||
        observed.status !== 'cancelled' ||
        observed.paidAmount !== 0n
      ) {
        return writeMismatch;
      }
      return { kind: 'CANCELLED' };
    } catch (error: unknown) {
      return classifyWriteError(error);
    }
  }

  async refundInvoice(
    apiKey: string,
    invoiceId: string,
    card: GatewayRefundCard,
    context?: TonPaysV2WriteContext,
  ): Promise<GatewayRefundOutcome> {
    if (
      context === undefined ||
      context.overpaymentAmount === null ||
      context.overpaymentAmount <= 0n
    ) {
      return { ...missingOperation, notSent: true };
    }
    const config = context.paymentMode;
    const source = config.mode === 'custom' ? config.source : undefined;
    let client: TonPaysV2Client;
    try {
      client = this.client(apiKey, config);
      const before = await client.getInvoice(invoiceId, source);
      if (!matchesWrite(context, invoiceId, invoiceObservation(before))) {
        return { kind: 'REFUSED', code: writeMismatch.code, configuration: false, notSent: true };
      }
      if (
        before.status !== 'need_action_more' ||
        -BigInt(before.remaining_amount) !== context.overpaymentAmount
      ) {
        return { ...writeUnavailable, notSent: true };
      }
    } catch (error: unknown) {
      // This block never issues the registration POST. A new customer confirmation is safe.
      const refusal = classifyWriteError(error);
      if (refusal.kind === 'RATE_LIMITED') return { ...refusal, notSent: true };
      return {
        kind: 'REFUSED',
        code: refusal.code,
        notSent: true,
        configuration: refusal.kind === 'REFUSED' && refusal.configuration,
      };
    }
    try {
      const refund = await client.registerRefundDestination(
        {
          invoiceId,
          cardNumber: card.cardNumber,
          cardName: card.cardHolder,
        },
        source,
      );
      if (
        refund.invoice_id !== invoiceId ||
        BigInt(refund.amount) !== context.overpaymentAmount ||
        refund.card_number !== card.cardNumber ||
        refund.status !== 'pending'
      ) {
        return writeMismatch;
      }
      return { kind: 'ACCEPTED', tonPaysV2RefundId: BigInt(refund.public_id) };
    } catch (error: unknown) {
      return classifyWriteError(error);
    }
  }

  client(apiKey: string, config: TonPaysV2PaymentMode): TonPaysV2Client {
    return new TonPaysV2Client({
      apiKey,
      ...(this.fetch === undefined ? {} : { fetch: this.fetch }),
      ...(this.onResponseTime === undefined ? {} : { onResponseTime: this.onResponseTime }),
      ...(config.mode === 'custom' && config.source === 'web'
        ? { webOrigin: config.webOrigin }
        : {}),
    });
  }
}

function matchesWrite(
  context: TonPaysV2WriteContext,
  invoiceId: string,
  observed: TonPaysV2InvoiceObservation,
): boolean {
  return (
    context.finalAmount !== null &&
    tonPaysV2MatchesInvoice(
      {
        invoiceId,
        payer: context.payer,
        orderId: context.orderId,
        requestAmount: context.sentAmount,
        finalAmount: context.finalAmount,
      },
      observed,
    )
  );
}

function classifyWriteError(error: unknown) {
  if (!(error instanceof TonPaysV2Error))
    return { kind: 'UNKNOWN', code: 'nexa.tonpays_v2_write_failed' } as const;
  if (error.outcomeUnknown) return { kind: 'UNKNOWN', code: error.code } as const;
  if (error.status === 404) return { kind: 'NOT_FOUND', code: error.code } as const;
  if (error.status === 429)
    return { kind: 'RATE_LIMITED', code: error.code, ...retryDelay(error) } as const;
  return { kind: 'REFUSED', code: error.code, configuration: error.status === 403 } as const;
}

function retryDelay(error: TonPaysV2Error): { readonly retryAfterMs?: number } {
  return error.retryAfterSeconds === null ? {} : { retryAfterMs: error.retryAfterSeconds * 1_000 };
}

function invoiceObservation(invoice: TonPaysV2Invoice): TonPaysV2InvoiceObservation {
  return {
    invoiceId: invoice.invoice_id,
    orderId: invoice.order_id,
    payer: invoice.payer,
    currency: invoice.currency,
    status: invoice.status,
    requestAmount: BigInt(invoice.amount),
    finalAmount: BigInt(invoice.final_amount),
    paidAmount: BigInt(invoice.paid_amount),
    payerFeeAmount: BigInt(invoice.payer_fee_amount),
    merchantFeeAmount: null,
    remainingAmount: BigInt(invoice.remaining_amount),
    rejectionCode: invoice.rejection?.documented ? invoice.rejection.code : null,
    verification: verificationOf(invoice),
  };
}

function verificationOf(invoice: TonPaysV2Invoice): TonPaysV2Verification | null {
  const { verification } = invoice;
  return verification === null
    ? null
    : {
        status: verification.status,
        url: verification.url,
        attemptsLeft: verification.attempts_left,
      };
}

/**
 * The provider's own page for getting back what it did not accept (p. 59). A read, and a courtesy:
 * failing to find it changes nothing about the invoice.
 */
async function refundPage(
  client: TonPaysV2Client,
  invoiceId: string,
  source: 'telegram' | 'web' | undefined,
): Promise<string | null | undefined> {
  try {
    const refund = await client.getRefund(invoiceId, source);
    return refund.invoice_id === invoiceId ? refund.web_refund_url : undefined;
  } catch {
    return undefined;
  }
}

function invoiceCard(invoice: TonPaysV2Invoice): GatewayCardInstructions | null {
  const card = invoice.card;
  return card == null || tonPaysV2Unverified(verificationOf(invoice))
    ? null
    : { cardNumber: card.card_number, cardName: card.card_name, bankName: card.bank_name };
}

function invoiceCardPolicy(
  invoice: TonPaysV2Invoice,
  minimumCooldownSeconds = 0,
): GatewayCardChangePolicy {
  const now = Date.now();
  const allowed =
    invoice.status === 'pending' &&
    (invoice.expires_at == null || Date.parse(invoice.expires_at) > now) &&
    invoice.receipts.length === 0 &&
    invoice.paid_amount === 0
      ? (invoice.can_change_card ?? null)
      : false;
  const providerSeconds =
    invoice.card_change_available_at == null
      ? 0
      : Math.ceil((Date.parse(invoice.card_change_available_at) - now) / 1000);
  return {
    showChangeCard: allowed,
    cooldownSeconds: Math.max(minimumCooldownSeconds, providerSeconds),
    exhausted: allowed === null ? null : !allowed,
  };
}

function payableInvoice(invoice: TonPaysV2Invoice, config: TonPaysV2PaymentMode) {
  const instructions = config.mode === 'custom' ? invoiceCard(invoice) : null;
  return {
    invoiceUrl: config.mode === 'hosted' ? (invoice.bot_invoice_url ?? null) : null,
    webInvoiceUrl: config.mode === 'hosted' ? (invoice.web_invoice_url ?? null) : null,
    card: instructions === null ? null : { instructions, policy: invoiceCardPolicy(invoice) },
  };
}

function invoiceFacts(
  invoice: TonPaysV2Invoice,
  observed: TonPaysV2InvoiceObservation,
): GatewayProviderFacts {
  const less = observed.status === 'need_action_less';
  const more = observed.status === 'need_action_more';
  return {
    need: less ? 'LESS' : more ? 'MORE' : null,
    remainingAmount: less ? observed.remainingAmount : null,
    remainingCardNumber: less ? (invoice.card?.card_number ?? null) : null,
    remainingCardHolder: less ? (invoice.card?.card_name ?? null) : null,
    remainingInvoiceId: less ? observed.invoiceId : null,
    remainingReceiptReceived: null,
    refundAmount: more ? -observed.remainingAmount : null,
    refundPending: null,
    rejectReasons: invoice.rejection == null ? [] : [invoice.rejection.code],
  };
}
