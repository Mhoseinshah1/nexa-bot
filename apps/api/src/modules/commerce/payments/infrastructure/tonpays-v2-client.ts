import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import {
  PAYMENT_RECEIPT_MAX_BYTES,
  TONPAYS_V2_REJECTION_CODES,
  TONPAYS_V2_VERIFICATION_STATUSES,
  isTonPaysPage,
} from '@nexa/contracts';
import { assertOutsideTransaction } from '../../../../infrastructure/transaction-boundary.js';
import { receiptFileName, sniffReceiptImage } from '../domain/tonpays-telegram.js';
import {
  isTonPaysV2ApiKey,
  TONPAYS_V2_MAXIMUM_RIAL,
  TONPAYS_V2_MINIMUM_RIAL,
} from '../domain/tonpays-v2.js';
import { readBounded, type FetchLike } from './tonpays-adapter.js';
import { tonpaysRetryAfterMs } from './tonpays-rate-limiter.js';

/** Vendor wire contract: TonPays API v2, 6 Dey 1405, pp. 4–5, 11–39, 54–73. */
export const TONPAYS_V2_BASE_URL = 'https://api.tonpays.org/api/v2';
const REQUEST_TIMEOUT_MS = 15_000;
const RECEIPT_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_RETRY_AFTER_SECONDS = 3600;

const safeSegment = (value: string): boolean =>
  value.trim().length > 0 && value !== '.' && value !== '..' && !/[/\\\p{Cc}]/u.test(value);

export const tonPaysV2InvoiceIdSchema = z.string().min(1).max(128).refine(safeSegment);
export const tonPaysV2OrderIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,20}$/u);
export const tonPaysV2PayerSchema = z.string().regex(/^[A-Za-z0-9._+-][A-Za-z0-9._+@-]{2,63}$/u);
export const tonPaysV2AmountSchema = z.number().int().nonnegative();
export const tonPaysV2DateTimeSchema = z.iso.datetime({ offset: true });
export const tonPaysV2InvoiceStatusSchema = z.enum([
  'pending',
  'processing',
  'need_action_less',
  'need_action_more',
  'approved',
  'rejected',
  'cancelled',
  'expired',
]);

function httpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.username === '' &&
      url.password === ''
      ? url
      : null;
  } catch {
    return null;
  }
}

function providerLink(value: string, origin: string): boolean {
  const url = httpUrl(value);
  return url !== null && url.origin === origin;
}

const optionalUrl = (maximum: number) =>
  z
    .string()
    .max(maximum)
    .refine((value) => value === '' || httpUrl(value) !== null)
    .nullish();
const webLink = z
  .string()
  .max(2048)
  .refine((value) => value === '' || providerLink(value, 'https://pay.tonpays.org'))
  .nullish()
  .transform((value) => (value === '' ? null : value));
const telegramLink = z
  .string()
  .max(2048)
  .refine(
    (value) =>
      value === '' ||
      (providerLink(value, 'https://t.me') &&
        new URL(value).pathname.toLowerCase() === '/tonpaysinvoiceapp'),
  )
  .nullish()
  .transform((value) => (value === '' ? null : value));

export const tonPaysV2RejectionSchema = z
  .object({
    code: z.string().min(1).max(128),
    user_message: z.string().max(2048),
  })
  .transform(({ code, user_message }) => {
    // The display fallback is NOT the support-confirmed financial decision.
    const known = z.enum(TONPAYS_V2_REJECTION_CODES).safeParse(code);
    return {
      user_message,
      code: known.success ? known.data : ('other' as const),
      documented: known.success,
    };
  })
  .nullable();

/** Pp. 36–38. Null, or absent from an answer of the earlier document, asks for nothing. */
export const tonPaysV2VerificationSchema = z
  .object({
    status: z.enum(TONPAYS_V2_VERIFICATION_STATUSES),
    url: z
      .string()
      .nullish()
      .transform((url) => (url != null && isTonPaysPage(url) ? url : null)),
    attempts_left: z.number().int().nonnegative(),
  })
  .nullish()
  .transform((value) => value ?? null);

const cardNumberSchema = z.string().regex(/^\d{16}$/u);
const cardNameSchema = z.string().trim().min(1).max(255);
const invoiceSchema = z
  .object({
    invoice_id: tonPaysV2InvoiceIdSchema,
    order_id: tonPaysV2OrderIdSchema,
    description: z.string().max(4096).nullish(),
    payer: tonPaysV2PayerSchema,
    currency: z.literal('IRR'),
    amount: tonPaysV2AmountSchema.positive(),
    payer_fee_amount: tonPaysV2AmountSchema,
    final_amount: tonPaysV2AmountSchema.positive(),
    paid_amount: tonPaysV2AmountSchema,
    remaining_amount: z.number().int(),
    web_invoice_url: webLink,
    bot_invoice_url: telegramLink,
    web_refund_url: z
      .string()
      .nullable()
      .transform((url) => (url !== null && isTonPaysPage(url) ? url : null))
      .optional(),
    callback_url: optionalUrl(200),
    return_url: optionalUrl(500),
    status: tonPaysV2InvoiceStatusSchema,
    rejection: tonPaysV2RejectionSchema,
    verification: tonPaysV2VerificationSchema,
    receipts: z
      .array(
        z.object({
          file: z
            .string()
            .max(2048)
            .refine((value) => httpUrl(value)?.protocol === 'https:'),
          created_at: tonPaysV2DateTimeSchema,
        }),
      )
      .max(3),
    created_at: tonPaysV2DateTimeSchema,
    expires_at: tonPaysV2DateTimeSchema.nullish(),
    // Null until the payer has verified (p. 21), and for a gateway that is not custom.
    card: z
      .object({
        bank_name: z.string().trim().min(1).max(255),
        card_name: cardNameSchema,
        card_number: cardNumberSchema,
      })
      .nullish(),
    can_change_card: z.boolean().nullish(),
    card_change_available_at: tonPaysV2DateTimeSchema.nullable().optional(),
  })
  .refine((invoice) => invoice.remaining_amount === invoice.final_amount - invoice.paid_amount);

const refundSchema = z.object({
  public_id: z.number().int().positive(),
  invoice_id: tonPaysV2InvoiceIdSchema,
  card_number: cardNumberSchema.nullish(),
  card_name: cardNameSchema.nullish(),
  amount: z.number().int().positive(),
  status: z.enum(['pending', 'processing', 'paid', 'rejected', 'cancelled']),
  web_refund_url: z
    .string()
    .nullable()
    .transform((url) => (url !== null && isTonPaysPage(url) ? url : null))
    .optional(),
  // The provider defines an array here but does not publish an item schema for refund receipts.
  receipts: z.array(z.unknown()),
  created_at: tonPaysV2DateTimeSchema,
  updated_at: tonPaysV2DateTimeSchema,
  cancelled_at: tonPaysV2DateTimeSchema.nullable(),
});

/** Contains provider wire numbers (safe integers in IRR). Convert to bigint at the app boundary. */
export type TonPaysV2Invoice = z.infer<typeof invoiceSchema>;
/** Card details and receipt data are sensitive. Project only authorized or redacted fields. */
export type TonPaysV2Refund = z.infer<typeof refundSchema>;
export type TonPaysV2InvoiceStatus = z.infer<typeof tonPaysV2InvoiceStatusSchema>;
export type TonPaysV2Source = 'telegram' | 'web';
export type TonPaysV2CardChangeReason = 'card_blocked' | 'transfer_failed' | 'other';

const sourceSchema = z.enum(['telegram', 'web']);
const cardChangeReasonSchema = z.enum(['card_blocked', 'transfer_failed', 'other']);

export interface TonPaysV2CreateInvoice {
  readonly orderId: string;
  readonly amount: bigint;
  readonly payer: string;
  readonly description?: string;
  readonly callbackUrl?: string;
  readonly returnUrl?: string;
  /** P. 19: whole minutes, 10 to 4320. Unsent, the merchant panel's own setting applies. */
  readonly expirationMinutes?: number;
  readonly mode?: 'hosted' | 'custom';
  readonly source?: TonPaysV2Source;
}

export interface TonPaysV2Receipt {
  readonly bytes: Uint8Array;
  /** The source filename is never transmitted. */
  readonly filename?: string;
  readonly contentType: string;
}

export interface TonPaysV2RefundDestination {
  readonly invoiceId: string;
  readonly cardNumber: string;
  readonly cardName: string;
}

const providerErrorCodeSchema = z.enum([
  'throttled',
  'not_authenticated',
  'invalid_api_key',
  'merchant_not_approved',
  'merchant_suspended',
  'merchant_inactive',
  'account_banned',
  'not_found',
  'validation_failed',
  'order_id_already_used',
  'source_required',
  'origin_required',
  'origin_mismatch',
  'amount_below_minimum',
  'amount_above_maximum',
  'invoice_creation_disabled',
  'payable_amount_unavailable',
  'custom_gateway_not_approved',
  'verification_required',
  'payment_card_unavailable',
  'receipt_not_allowed',
  'receipt_already_used',
  'receipt_limit_reached',
  'invoice_not_cancellable',
  'card_change_not_allowed',
  'no_other_card_available',
  'custom_gateway_required',
  'card_change_too_soon',
  'refund_destination_already_set',
  'refund_not_pending',
  'refund_not_allowed',
]);

const errorEnvelopeSchema = z.object({
  success: z.literal(false),
  code: z.unknown(),
  data: z.unknown(),
});

const errorDataSchema = z.object({
  retry_after: z.number().int().nonnegative().optional(),
  minimum_amount: tonPaysV2AmountSchema.optional(),
  maximum_amount: tonPaysV2AmountSchema.optional(),
  request_amount: tonPaysV2AmountSchema.optional(),
  status: tonPaysV2InvoiceStatusSchema.optional(),
});

type ProviderErrorCode = z.infer<typeof providerErrorCodeSchema>;
export type TonPaysV2ErrorCode =
  | ProviderErrorCode
  | 'invalid_configuration'
  | 'invalid_request'
  | 'transport_error'
  | 'request_timeout'
  | 'unexpected_response'
  | 'http_error';

export class TonPaysV2Error extends Error {
  constructor(
    readonly code: TonPaysV2ErrorCode,
    readonly status: number | null,
    readonly outcomeUnknown: boolean,
    readonly retryAfterSeconds: number | null = null,
    readonly details: Readonly<z.infer<typeof errorDataSchema>> = {},
  ) {
    // Provider message and arbitrary validation fields may echo a credential or customer data.
    super(`TonPays V2: ${code}`);
    this.name = 'TonPaysV2Error';
  }
}

interface TonPaysV2ClientOptions {
  readonly apiKey: string;
  /** Verified custom Web origin from the gateway configuration, never from an HTTP request. */
  readonly webOrigin?: string;
  readonly fetch?: FetchLike;
  /** Best effort time to HTTP response headers. No sample if the transport rejects. */
  readonly onResponseTime?: (elapsedMs: number) => void;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

function requestError(): never {
  throw new TonPaysV2Error('invalid_request', null, false);
}

function providerError(
  response: Response,
  body: unknown,
  write: boolean,
  now: Date,
): TonPaysV2Error {
  const failure = errorEnvelopeSchema.safeParse(body);
  const knownCode = failure.success && providerErrorCodeSchema.safeParse(failure.data.code);
  const code = knownCode && knownCode.success ? knownCode.data : 'http_error';
  const parsedDetails = errorDataSchema.safeParse(failure.success ? failure.data.data : null);
  const details = parsedDetails.success ? parsedDetails.data : {};
  const headDelay = tonpaysRetryAfterMs(response.headers.get('retry-after'), now);
  const wait = Math.max(details.retry_after ?? 0, Math.ceil((headDelay ?? 0) / 1000));
  const retryAfterSeconds = wait === 0 ? null : Math.min(wait, MAX_RETRY_AFTER_SECONDS);

  const priorEffectNeedsInquiry =
    code === 'order_id_already_used' ||
    code === 'receipt_already_used' ||
    code === 'refund_destination_already_set';
  const definiteRefusal =
    (response.status === 503 && code === 'payment_card_unavailable') ||
    response.status === 429 ||
    (response.status >= 400 && response.status < 500 && code !== 'http_error');
  return new TonPaysV2Error(
    code,
    response.status,
    write && (priorEffectNeedsInquiry || !definiteRefusal),
    retryAfterSeconds,
    details,
  );
}

export class TonPaysV2Client {
  private readonly fetch: FetchLike;
  private readonly origin: string | null;
  private readonly now: () => Date;

  constructor(private readonly options: TonPaysV2ClientOptions) {
    if (!isTonPaysV2ApiKey(options.apiKey)) {
      throw new TonPaysV2Error('invalid_configuration', null, false);
    }
    const candidateOrigin = options.webOrigin === undefined ? null : httpUrl(options.webOrigin);
    if (
      options.webOrigin !== undefined &&
      (candidateOrigin === null ||
        candidateOrigin.protocol !== 'https:' ||
        candidateOrigin.pathname !== '/' ||
        candidateOrigin.search !== '' ||
        candidateOrigin.hash !== '')
    ) {
      throw new TonPaysV2Error('invalid_configuration', null, false);
    }
    if (
      options.timeoutMs !== undefined &&
      (!Number.isSafeInteger(options.timeoutMs) ||
        options.timeoutMs <= 0 ||
        options.timeoutMs > RECEIPT_TIMEOUT_MS)
    ) {
      throw new TonPaysV2Error('invalid_configuration', null, false);
    }
    this.fetch = options.fetch ?? globalThis.fetch;
    this.origin = candidateOrigin?.origin ?? null;
    this.now = options.now ?? (() => new Date());
  }

  async createInvoice(input: TonPaysV2CreateInvoice): Promise<TonPaysV2Invoice> {
    const source = input.mode === 'custom' ? input.source : undefined;
    if (
      !tonPaysV2OrderIdSchema.safeParse(input.orderId).success ||
      typeof input.amount !== 'bigint' ||
      input.amount < TONPAYS_V2_MINIMUM_RIAL ||
      input.amount > TONPAYS_V2_MAXIMUM_RIAL ||
      !tonPaysV2PayerSchema.safeParse(input.payer).success ||
      (input.mode !== undefined && input.mode !== 'hosted' && input.mode !== 'custom') ||
      (input.source !== undefined && source === undefined) ||
      (input.mode === 'custom' && !sourceSchema.safeParse(source).success) ||
      (input.callbackUrl !== undefined &&
        (input.callbackUrl.length > 200 || httpUrl(input.callbackUrl) === null)) ||
      (input.returnUrl !== undefined &&
        (input.returnUrl.length > 500 || httpUrl(input.returnUrl) === null)) ||
      (input.expirationMinutes !== undefined &&
        (!Number.isSafeInteger(input.expirationMinutes) ||
          input.expirationMinutes < 10 ||
          input.expirationMinutes > 4320)) ||
      // Pp. 19, 54–55: a name in place of a numeric Telegram id is for the custom Web gateway alone.
      (source !== 'web' && !/^[0-9]{3,64}$/u.test(input.payer))
    ) {
      requestError();
    }
    return this.request('/invoices/', invoiceSchema, {
      method: 'POST',
      source,
      body: {
        order_id: input.orderId,
        amount: Number(input.amount),
        payer: input.payer,
        description: input.description,
        callback_url: input.callbackUrl,
        return_url: input.returnUrl,
        expiration_minutes: input.expirationMinutes,
        mode: input.mode,
        source,
      },
    });
  }

  async getInvoice(id: string, source?: TonPaysV2Source): Promise<TonPaysV2Invoice> {
    return this.request(`/invoices/${this.segment(id)}/`, invoiceSchema, { method: 'GET', source });
  }

  async submitReceipt(
    id: string,
    receipt: TonPaysV2Receipt,
    source?: TonPaysV2Source,
  ): Promise<TonPaysV2Invoice> {
    const mimeType = sniffReceiptImage(receipt.bytes);
    if (
      receipt.bytes.byteLength > PAYMENT_RECEIPT_MAX_BYTES ||
      mimeType === null ||
      mimeType === 'image/gif' ||
      mimeType !== receipt.contentType
    ) {
      requestError();
    }
    const form = new FormData();
    form.set(
      'file',
      new Blob([Uint8Array.from(receipt.bytes)], { type: mimeType }),
      receiptFileName(mimeType),
    );
    return this.request(`/invoices/${this.segment(id)}/receipt/`, invoiceSchema, {
      method: 'POST',
      source,
      body: form,
      receipt: true,
    });
  }

  async cancelInvoice(id: string, source?: TonPaysV2Source): Promise<TonPaysV2Invoice> {
    return this.request(`/invoices/${this.segment(id)}/cancel/`, invoiceSchema, {
      method: 'POST',
      source,
    });
  }

  async changeCard(
    id: string,
    reason: TonPaysV2CardChangeReason = 'other',
    source?: TonPaysV2Source,
  ): Promise<TonPaysV2Invoice> {
    if (!cardChangeReasonSchema.safeParse(reason).success) requestError();
    return this.request(`/invoices/${this.segment(id)}/change-card/`, invoiceSchema, {
      method: 'POST',
      source,
      body: { reason },
    });
  }

  async registerRefundDestination(
    input: TonPaysV2RefundDestination,
    source?: TonPaysV2Source,
  ): Promise<TonPaysV2Refund> {
    const cardName = cardNameSchema.safeParse(input.cardName);
    if (
      !tonPaysV2InvoiceIdSchema.safeParse(input.invoiceId).success ||
      !cardNumberSchema.safeParse(input.cardNumber).success ||
      !cardName.success
    ) {
      requestError();
    }
    return this.request('/refunds/', refundSchema, {
      method: 'POST',
      source,
      body: {
        invoice_id: input.invoiceId,
        card_number: input.cardNumber,
        card_name: cardName.data,
      },
    });
  }

  async getRefund(invoiceId: string, source?: TonPaysV2Source): Promise<TonPaysV2Refund> {
    return this.request(`/refunds/${this.segment(invoiceId)}/`, refundSchema, {
      method: 'GET',
      source,
    });
  }

  private segment(value: string): string {
    if (!tonPaysV2InvoiceIdSchema.safeParse(value).success) requestError();
    return encodeURIComponent(value);
  }

  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    options: {
      readonly method: 'GET' | 'POST';
      readonly source: TonPaysV2Source | undefined;
      readonly body?: FormData | Readonly<Record<string, unknown>>;
      readonly receipt?: boolean;
    },
  ): Promise<T> {
    assertOutsideTransaction('The TonPays V2 transport');
    const headers = new Headers({ Accept: 'application/json', 'X-API-Key': this.options.apiKey });
    if (options.source === 'web') {
      if (this.origin === null) {
        throw new TonPaysV2Error('invalid_configuration', null, false);
      }
      headers.set('Origin', this.origin);
    }
    let body: RequestInit['body'];
    if (options.body instanceof FormData) {
      body = options.body;
    } else if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(options.body);
    }
    const timeoutMs =
      this.options.timeoutMs ?? (options.receipt ? RECEIPT_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
    const signal = AbortSignal.timeout(timeoutMs);
    const write = options.method === 'POST';
    let response: Response | null = null;
    try {
      const started = performance.now();
      response = await this.fetch(`${TONPAYS_V2_BASE_URL}${path}`, {
        method: options.method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal,
        redirect: 'error',
      });
      try {
        this.options.onResponseTime?.(performance.now() - started);
      } catch {
        // Diagnostics must not change the provider response or its error classification.
      }
      const { status } = response;
      const raw = await readBounded(response, MAX_RESPONSE_BYTES);
      const envelope = raw === null ? null : parseJson(raw);
      const verdict = z.object({ success: z.literal(true), data: schema }).safeParse(envelope);
      if (status === (write ? 201 : 200) && verdict.success) return verdict.data.data;
      if (
        !response.ok ||
        (typeof envelope === 'object' &&
          envelope !== null &&
          'success' in envelope &&
          envelope.success === false)
      ) {
        throw providerError(response, envelope, write, this.now());
      }
      throw new TonPaysV2Error('unexpected_response', status, write);
    } catch (error) {
      if (error instanceof TonPaysV2Error) throw error;
      // Preserve a documented HTTP backoff even if its response body fails to arrive.
      if (response !== null && !response.ok) {
        throw providerError(response, null, write, this.now());
      }
      throw new TonPaysV2Error(
        signal.aborted ? 'request_timeout' : 'transport_error',
        response?.status ?? null,
        write,
      );
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
