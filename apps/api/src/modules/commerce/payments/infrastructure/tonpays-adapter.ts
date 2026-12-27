import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  GATEWAY_PROVIDER_ID_MAX_LENGTH,
  GATEWAY_PROVIDER_STATUS_MAX_LENGTH,
  GATEWAY_PROVIDER_URL_MAX_LENGTH,
  GATEWAY_ERROR_CODE_MAX_LENGTH,
  TONPAYS_AMOUNT_UNIT,
  TONPAYS_ATTEMPT_LIFETIME_MINUTES,
  TONPAYS_CALL_BUDGET_PER_MINUTE,
  TONPAYS_INQUIRY_BUDGET_PER_MINUTE,
  TONPAYS_API_KEY_HEADER,
  TONPAYS_BASE_URL,
  TONPAYS_CHECK_PATH,
  TONPAYS_CREATE_PATH,
  type Money,
  type ResolvedConversion,
} from '@nexa/contracts';
import { assertOutsideTransaction } from '../../../../infrastructure/transaction-boundary.js';
import type {
  ExternalGatewayAdapter,
  GatewayCreateOutcome,
  GatewayCreateRequest,
  GatewayInquiryContext,
  GatewayInquiryOutcome,
  GatewayWebhookHint,
} from '../application/gateway-invoice-ports.js';
import {
  TONPAYS_HELD_CODE,
  TONPAYS_ORDER_ID_RANDOM_BYTES,
  classifyTonPaysError,
  tomanAmountOf,
  tonpaysOrderId,
  tonpaysInquiryVerdict,
} from '../domain/tonpays.js';
import { verifyTonPaysWebhook } from './tonpays-signature.js';
import {
  tonpaysRetryAfterMs,
  type TonPaysRateLimiter,
  type TonPaysRoute,
} from './tonpays-rate-limiter.js';

/**
 * TonPays over HTTP, and the only code in the installation that speaks it (WP11A).
 *
 * Everything here is read off `https://doc.tonpays.online/` and nothing is added to it:
 *
 * - The base URL is the documented constant. There is no sandbox and no configurable
 *   URL — a configurable base would be a place to send the API key somewhere else.
 * - `X-API-Key` carries the key, and the key appears NOWHERE else: not in a URL, not in
 *   an error message, not in a returned outcome, not in a log line. An outcome carries a
 *   machine code and the provider's documented fields only.
 * - `redirect: 'error'`, the rule `send-message.ts` states for the Telegram token: a 30x
 *   would carry the header to wherever it points.
 * - A readable `{ detail: { code } }` is the provider speaking; everything else is
 *   classified by what can honestly be concluded from it. A 5xx, a timeout, a network
 *   error and a body that will not parse are UNKNOWN on a create — the provider may have
 *   made the invoice — and transient on an inquiry.
 * - The webhook's signature header is not read. Its verification is undocumented, so a
 *   webhook is only ever a hint that schedules an inquiry.
 *
 * Never throws for anything the network or the provider does; every path returns an
 * outcome. Refuses to run inside a database transaction.
 */

/** A request that takes longer than this is abandoned and is UNKNOWN for a create. */
export const TONPAYS_TIMEOUT_MS = 15_000;
/** The largest response body read. The documented bodies are a few hundred bytes. */
const MAX_RESPONSE_BYTES = 64 * 1024;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export const bounded = (max: number) => z.string().min(1).max(max);

/**
 * A provider identifier: a non-empty bounded string, or a JSON integer, which is normalised
 * to its decimal string. The documentation names the fields and gives no types, and an id
 * the provider chose to send as a number is still the same id — refusing it would turn a
 * created invoice into an UNKNOWN one (F3, round N). Anything else is not an id.
 */
export const providerId = z
  .union([bounded(GATEWAY_PROVIDER_ID_MAX_LENGTH), z.number().int().nonnegative()])
  .transform((value) => String(value));

/**
 * The provider's amounts and a create's status are METADATA (CLAUDE.md, TonPays rules):
 * stored for support, never deciding approval or a credited figure. So a value of a shape
 * nobody documented is recorded as absent — it is NEVER a reason to discard the answer it
 * came in. Before round N a `null` or a decimal `final_amount` made the whole create
 * `unexpected_body`, and a created, payable invoice was shown to the customer as a lost one.
 */
export function metadataAmount(value: unknown): bigint | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === 'string' && /^\d{1,18}$/u.test(value)) return BigInt(value);
  return null;
}

export function metadataStatus(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= GATEWAY_PROVIDER_STATUS_MAX_LENGTH
    ? value
    : null;
}

/*
 * What decides a create is the invoice id and the echo of OUR order id; every other field
 * is read field by field below, so one of them in an undocumented shape costs that field
 * and nothing more.
 */
const createResponseSchema = z.object({
  invoice_id: providerId,
  order_id: providerId,
  request_amount: z.unknown().optional(),
  final_amount: z.unknown().optional(),
  status: z.unknown().optional(),
  invoice_url: z.unknown().optional(),
  web_invoice_url: z.unknown().optional(),
});

const inquiryResponseSchema = z.object({
  invoice_id: providerId,
  order_id: providerId,
  request_amount: z.unknown().optional(),
  final_amount: z.unknown().optional(),
  // The inquiry's status DECIDES (with `paid`), so it stays strict: a string or no answer.
  status: bounded(GATEWAY_PROVIDER_STATUS_MAX_LENGTH),
  /*
   * Kept as whatever JSON value it was, and judged by `tonpaysVerdict`, which accepts
   * only the boolean `true`. Parsing it to a boolean here would turn `"true"` or `1` into
   * an approval nobody documented.
   */
  paid: z.unknown().optional(),
});

export const errorBodySchema = z.object({
  detail: z.object({ code: z.string().min(1) }),
});

const webhookBodySchema = z.object({
  invoice_id: providerId,
  order_id: providerId,
  status: z.unknown().optional(),
  delivery_id: z.unknown().optional(),
  credit_amount: z.unknown().optional(),
});

/**
 * A link the customer may be sent: https only, and nothing a customer should not open. A
 * value that is not a string, or longer than the column holds, is no link — and costs only
 * itself, never the answer it came in.
 */
function safeLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (value.length > GATEWAY_PROVIDER_URL_MAX_LENGTH) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function boundedCode(code: string): string {
  return code.replace(/[^A-Za-z0-9_.:-]/gu, '_').slice(0, GATEWAY_ERROR_CODE_MAX_LENGTH);
}

/**
 * F3 (round N): what an answer that decided nothing LOOKED like, as a machine code an
 * operator can read on the payment and in the operational log — and nothing more. Never a
 * body, a header, a URL or an error message: those can quote the request, and the request
 * carries the key.
 *
 * - `http.<status>.unexpected_body:<field>` — a readable JSON answer missing, or carrying in
 *   an undocumented shape, the one field named (the first zod issue's path);
 * - `http.<status>.unreadable.<html|text|empty|too_large|stream>` — no JSON at all: an HTML
 *   page (a proxy, a firewall or a maintenance page in front of the provider), plain text,
 *   nothing, an answer over the bound, or a stream that broke;
 * - `http.<status>.validation:<field>` — a 4xx whose `detail` is a list of field errors
 *   (the framework's own validation answer) rather than the documented `{ code }`;
 * - `http.timeout`, `http.redirect`, `http.network[.<SYSTEM_CODE>]` — no answer, with the
 *   operating system's own error code (`ENOTFOUND`, `ECONNREFUSED`, a TLS code) when there
 *   is one.
 */
export type UnreadableShape = 'html' | 'text' | 'empty' | 'too_large' | 'stream';

/*
 * Round 11 A8: `retryAfterMs` rides on an answer whose status was 429 — how long every call on
 * this key now waits (the provider's `Retry-After`, else the limiter's back-off).
 */
export type Raw =
  | {
      readonly kind: 'BODY';
      readonly status: number;
      readonly body: unknown;
      readonly retryAfterMs?: number;
    }
  | {
      readonly kind: 'UNREADABLE';
      readonly status: number;
      readonly shape: UnreadableShape;
      readonly retryAfterMs?: number;
    }
  | { readonly kind: 'NO_RESPONSE'; readonly reason: string };

/** What a TonPays request produced: an answer, none, or — Round 11 A8 — HELD, never sent. */
export type TonPaysRaw = Raw | { readonly kind: 'HELD'; readonly retryAfterMs: number };

/** What a TonPays adapter is built with. `limiter` is the shared one (Round 11 A8). */
export interface TonPaysClientOptions {
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
  readonly random?: (size: number) => Uint8Array;
  readonly limiter?: TonPaysRateLimiter;
}

/**
 * The fields a RATE_LIMITED outcome takes from a held call or a 429: how long to wait, and —
 * only for a call the limiter held — that nothing was sent.
 */
export function rateLimitFacts(raw: TonPaysRaw): {
  readonly retryAfterMs?: number;
  readonly notSent?: true;
} {
  if (raw.kind === 'HELD') return { retryAfterMs: raw.retryAfterMs, notSent: true };
  if (raw.kind === 'NO_RESPONSE' || raw.retryAfterMs === undefined) return {};
  return { retryAfterMs: raw.retryAfterMs };
}

/** Why a request got no answer, from the error alone and never from its message text. */
export function transportReason(error: unknown, aborted: boolean): string {
  if (aborted) return 'timeout';
  const cause = (error as { cause?: unknown } | null)?.cause;
  // `redirect: 'error'` refuses a 30x this way; compared, never stored.
  if (cause instanceof Error && cause.message === 'unexpected redirect') return 'redirect';
  const code =
    (cause as { code?: unknown } | null | undefined)?.code ??
    (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/u.test(code)
    ? `network.${code}`
    : 'network';
}

/**
 * The fields of the two request bodies this adapter SENDS — `createInvoice`'s and
 * `inquire`'s, nothing else. The only names a provider's validation answer may put into a
 * code (Codex review of #113): its `loc` is the provider's content, and a code built from it
 * reaches `creation_error_code`, the operational log and the worker's log line, where only
 * a closed vocabulary belongs.
 */
const REQUEST_FIELDS: ReadonlySet<string> = new Set([
  'amount',
  'order_id',
  'callback_url',
  'buyer_chat_id',
  'invoice_id',
]);

/**
 * The response fields the three schemas below declare. A zod issue's path is built from
 * the SCHEMA's keys (these objects are not strict, so a key the provider added is stripped,
 * never reported) and from array indexes (none of these schemas has an array), so it
 * cannot carry response content today. It is checked against this set anyway, so a later
 * schema that does — a record, an array of provider objects — cannot turn a code into a
 * channel for the provider's text.
 */
const RESPONSE_FIELDS: ReadonlySet<string> = new Set([
  'invoice_id',
  'order_id',
  'request_amount',
  'final_amount',
  'status',
  'paid',
  'invoice_url',
  'web_invoice_url',
  'delivery_id',
  'credit_amount',
]);

/** The first field a zod parse refused, from `fields` (default `RESPONSE_FIELDS`) or `unknown`. */
export function firstIssuePath(
  error: z.ZodError,
  fields: ReadonlySet<string> = RESPONSE_FIELDS,
): string {
  const path = error.issues[0]?.path ?? [];
  if (path.length === 0) return 'root';
  const field = path[0];
  return typeof field === 'string' && fields.has(field) ? field : 'unknown';
}

/**
 * The request field a framework validation answer (`{ detail: [{ loc: [..., field] }] }`)
 * names — one of `REQUEST_FIELDS`, else `unknown` — or null when the body is not one. The
 * provider's `loc`, `msg` and `type` are never copied into anything.
 */
export function validationFieldOf(
  body: unknown,
  fields: ReadonlySet<string> = REQUEST_FIELDS,
): string | null {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (!Array.isArray(detail) || detail.length === 0) return null;
  const loc = (detail[0] as { loc?: unknown } | null)?.loc;
  if (!Array.isArray(loc) || loc.length === 0) return 'unknown';
  const last: unknown = loc[loc.length - 1];
  return typeof last === 'string' && fields.has(last) ? last : 'unknown';
}

/**
 * What a NON-2xx answer to a request that may have done work (a create, a card change, a
 * receipt upload) said — shared by both TonPays adapters, so the rule is written once.
 *
 * A 5xx is UNKNOWN whatever its body says, and is decided BEFORE any code is read: the
 * provider may have failed after doing the work. A readable RATE_LIMIT_EXCEEDED or
 * configuration code in a 500 would otherwise clear the send stamp and send the request
 * again — a second payable invoice, card change or receipt. Only a 4xx is taken at its
 * word. A 4xx/429 with no readable code says nothing documented, so it is UNKNOWN too — but
 * the request field a framework validation answer names is kept, because it is the one
 * thing that tells an operator which part of the request the provider would not take.
 */
export function tonpaysWriteAnswer(
  raw: Extract<Raw, { kind: 'BODY' }>,
  requestFields: ReadonlySet<string>,
):
  | { readonly kind: 'UNKNOWN'; readonly code: string }
  | { readonly kind: 'CODE'; readonly code: string } {
  if (raw.status >= 500) return { kind: 'UNKNOWN', code: `http.${String(raw.status)}` };
  const parsed = errorBodySchema.safeParse(raw.body);
  if (!parsed.success) {
    const field = validationFieldOf(raw.body, requestFields);
    return {
      kind: 'UNKNOWN',
      code: boundedCode(
        field === null
          ? `http.${String(raw.status)}`
          : `http.${String(raw.status)}.validation:${field}`,
      ),
    };
  }
  return { kind: 'CODE', code: parsed.data.detail.code };
}

export function unreadableCode(raw: {
  readonly status: number;
  readonly shape: UnreadableShape;
}): string {
  return `http.${String(raw.status)}.unreadable.${raw.shape}`;
}

export class TonPaysAdapter implements ExternalGatewayAdapter {
  readonly provider = 'TONPAYS' as const;
  readonly unit = TONPAYS_AMOUNT_UNIT;
  readonly attemptLifetimeMs = TONPAYS_ATTEMPT_LIFETIME_MINUTES * 60_000;
  readonly callBudgetPerMinute = TONPAYS_CALL_BUDGET_PER_MINUTE;
  readonly inquiryBudgetPerMinute = TONPAYS_INQUIRY_BUDGET_PER_MINUTE;

  constructor(private readonly options: TonPaysClientOptions = {}) {}

  /** TonPays bills in Toman: the same unit, or no amount. It never converts by a rate. */
  providerAmountOf(amount: Money, conversion: ResolvedConversion): bigint | null {
    if (conversion.policy !== 'SAME_UNIT') return null;
    return tomanAmountOf(amount);
  }

  newOrderId(): string {
    const random = this.options.random ?? ((size: number) => randomBytes(size));
    return tonpaysOrderId(random(TONPAYS_ORDER_ID_RANDOM_BYTES));
  }

  async createInvoice(
    apiKey: string,
    request: GatewayCreateRequest,
  ): Promise<GatewayCreateOutcome> {
    /*
     * The documented fields, and only the ones Nexa has: `callback_url` and
     * `buyer_chat_id` are OMITTED rather than sent empty when unknown (brief §10) — an
     * empty value is a value the provider may reject.
     */
    const body: Record<string, unknown> = {
      // A JSON integer. The amount is bounded far below 2^53 by the payment's own bound
      // divided into Toman; refuse rather than lose precision if it ever is not.
      amount: Number(request.amount),
      order_id: request.orderId,
      ...(request.callbackUrl === null ? {} : { callback_url: request.callbackUrl }),
      ...(request.buyerChatId === null ? {} : { buyer_chat_id: Number(request.buyerChatId) }),
    };
    if (!Number.isSafeInteger(body.amount)) {
      return { kind: 'REFUSED', code: 'nexa.amount_out_of_range', configuration: false };
    }
    if (request.buyerChatId !== null && !Number.isSafeInteger(body.buyer_chat_id)) {
      delete body.buyer_chat_id;
    }

    const raw = await this.call('POST', TONPAYS_CREATE_PATH, apiKey, body);
    // Held by Nexa's own limiter: never sent, so certainly not created — retried, same order id.
    if (raw.kind === 'HELD') {
      return { kind: 'RATE_LIMITED', code: TONPAYS_HELD_CODE, ...rateLimitFacts(raw) };
    }
    if (raw.kind === 'NO_RESPONSE') return { kind: 'UNKNOWN', code: `http.${raw.reason}` };
    if (raw.kind === 'UNREADABLE') {
      return { kind: 'UNKNOWN', code: boundedCode(unreadableCode(raw)) };
    }
    if (raw.status >= 200 && raw.status < 300) {
      const parsed = createResponseSchema.safeParse(raw.body);
      if (!parsed.success) {
        return {
          kind: 'UNKNOWN',
          code: boundedCode(
            `http.${String(raw.status)}.unexpected_body:${firstIssuePath(parsed.error)}`,
          ),
        };
      }
      /*
       * An answer for a DIFFERENT order id is not an answer to this request. It is not
       * adopted — adopting it would bind somebody else's invoice to this attempt — and it
       * is not a refusal either: the invoice for this order may exist. So UNKNOWN.
       */
      if (parsed.data.order_id !== request.orderId) {
        return { kind: 'UNKNOWN', code: 'nexa.order_id_mismatch' };
      }
      const invoiceUrl = safeLink(parsed.data.invoice_url);
      const webInvoiceUrl = safeLink(parsed.data.web_invoice_url);
      return {
        kind: 'CREATED',
        invoiceId: parsed.data.invoice_id,
        orderId: parsed.data.order_id,
        invoiceUrl,
        webInvoiceUrl,
        status: metadataStatus(parsed.data.status),
        requestAmount: metadataAmount(parsed.data.request_amount),
        finalAmount: metadataAmount(parsed.data.final_amount),
        // FIX-04: a link WAS sent and refused as unsafe — the fact, never the value.
        ...((parsed.data.invoice_url != null && invoiceUrl === null) ||
        (parsed.data.web_invoice_url != null && webInvoiceUrl === null)
          ? { linkRejected: true }
          : {}),
      };
    }
    const answered = tonpaysWriteAnswer(raw, REQUEST_FIELDS);
    if (answered.kind === 'UNKNOWN') return answered;
    const code = answered.code;
    // FIX-04: a readable refusal's code is the provider's word; its status is metadata.
    const httpStatus = raw.status;
    switch (classifyTonPaysError(code)) {
      case 'CONFIGURATION':
        return { kind: 'REFUSED', code: boundedCode(code), configuration: true, httpStatus };
      case 'RATE_LIMITED':
        return {
          kind: 'RATE_LIMITED',
          code: boundedCode(code),
          httpStatus,
          ...rateLimitFacts(raw),
        };
      case 'AMBIGUOUS':
        return { kind: 'AMBIGUOUS', code: boundedCode(code), httpStatus };
      case 'NOT_FOUND':
      case 'REFUSED':
        return { kind: 'REFUSED', code: boundedCode(code), configuration: false, httpStatus };
    }
  }

  async inquire(
    apiKey: string,
    invoiceId: string,
    context?: GatewayInquiryContext,
  ): Promise<GatewayInquiryOutcome> {
    // The documented POST form, so the invoice id travels in the body rather than a path.
    const raw = await this.call('POST', TONPAYS_CHECK_PATH, apiKey, { invoice_id: invoiceId });
    if (raw.kind === 'HELD') {
      return { kind: 'RATE_LIMITED', code: TONPAYS_HELD_CODE, ...rateLimitFacts(raw) };
    }
    if (raw.kind === 'NO_RESPONSE') return { kind: 'FAILED', code: `http.${raw.reason}` };
    if (raw.kind === 'UNREADABLE') {
      return { kind: 'FAILED', code: boundedCode(unreadableCode(raw)) };
    }
    if (raw.status >= 200 && raw.status < 300) {
      const parsed = inquiryResponseSchema.safeParse(raw.body);
      if (!parsed.success) {
        return {
          kind: 'FAILED',
          code: boundedCode(
            `http.${String(raw.status)}.unexpected_body:${firstIssuePath(parsed.error)}`,
          ),
        };
      }
      const requestAmount = metadataAmount(parsed.data.request_amount);
      /*
       * R12 F1 item 5: an approval whose `request_amount` is missing, unreadable or not the
       * amount Nexa sent (Toman, the provider's unit) is a MISMATCH, held and never settled.
       */
      const judged = tonpaysInquiryVerdict({
        status: parsed.data.status,
        paid: parsed.data.paid,
        requestAmount,
        sentAmount: context?.sentAmount ?? null,
      });
      return {
        kind: 'OBSERVED',
        invoiceId: parsed.data.invoice_id,
        orderId: parsed.data.order_id,
        status: parsed.data.status,
        paid: typeof parsed.data.paid === 'boolean' ? parsed.data.paid : null,
        verdict: judged.verdict,
        requestAmount,
        finalAmount: metadataAmount(parsed.data.final_amount),
        ...(judged.mismatchReason === null ? {} : { mismatchReason: judged.mismatchReason }),
      };
    }
    const code = this.errorCodeOf(raw.body);
    if (code === null) {
      return raw.status === 429
        ? { kind: 'RATE_LIMITED', code: 'http.429', ...rateLimitFacts(raw) }
        : { kind: 'FAILED', code: `http.${String(raw.status)}` };
    }
    switch (classifyTonPaysError(code)) {
      case 'CONFIGURATION':
        return { kind: 'CONFIGURATION', code: boundedCode(code) };
      case 'RATE_LIMITED':
        return { kind: 'RATE_LIMITED', code: boundedCode(code), ...rateLimitFacts(raw) };
      case 'NOT_FOUND':
        return { kind: 'NOT_FOUND', code: boundedCode(code) };
      case 'AMBIGUOUS':
      case 'REFUSED':
        return { kind: 'FAILED', code: boundedCode(code) };
    }
  }

  verifyWebhook(
    secret: string,
    _body: unknown,
    signature: string | undefined,
    context?: { readonly rawBody: Uint8Array | null; readonly now: Date },
  ): boolean {
    // Over the RAW bytes and the injected clock's `now`: with no context there is nothing to
    // verify against, and the signature is refused (never `Date.now()` here).
    if (context === undefined) return false;
    return verifyTonPaysWebhook(secret, context.rawBody, signature, context.now);
  }

  parseWebhook(body: unknown, deliveryIdHeader: string | undefined): GatewayWebhookHint | null {
    const parsed = webhookBodySchema.safeParse(body);
    if (!parsed.success) return null;
    const header =
      typeof deliveryIdHeader === 'string' && deliveryIdHeader.length > 0
        ? deliveryIdHeader.slice(0, 128)
        : null;
    const bodyDelivery = parsed.data.delivery_id;
    const deliveryFromBody =
      (typeof bodyDelivery === 'string' && bodyDelivery.length > 0) ||
      (typeof bodyDelivery === 'number' && Number.isSafeInteger(bodyDelivery))
        ? String(bodyDelivery).slice(0, 128)
        : null;
    // Documented: the header equals the body's `delivery_id`. Two different ids for one
    // delivery are not a notification TonPays sent, so it is refused, not guessed between.
    if (header !== null && deliveryFromBody !== null && header !== deliveryFromBody) return null;
    return {
      orderId: parsed.data.order_id,
      invoiceId: parsed.data.invoice_id,
      status: metadataStatus(parsed.data.status),
      deliveryId: header ?? deliveryFromBody,
      creditAmount: metadataAmount(parsed.data.credit_amount),
    };
  }

  private errorCodeOf(body: unknown): string | null {
    const parsed = errorBodySchema.safeParse(body);
    return parsed.success ? parsed.data.detail.code : null;
  }

  private async call(
    method: 'POST',
    path: string,
    apiKey: string,
    body: Record<string, unknown>,
  ): Promise<TonPaysRaw> {
    return tonpaysRequest(this.options, {
      method,
      url: `${TONPAYS_BASE_URL}${path}`,
      apiKey,
      body: { kind: 'JSON', value: body },
      route: 'TONPAYS',
    });
  }
}

/**
 * ONE TonPays HTTP request, for both adapters: the key in its header and nowhere else,
 * `redirect: 'error'`, the timeout, the bounded streaming read and the transport classifier.
 * Refuses to run inside a database transaction.
 *
 * Round 11 A8: with a limiter, every request first takes a token from its key's bucket (or is
 * HELD, unsent), and a 429 — readable or not — pauses the key and carries the pause back as
 * `retryAfterMs`. Every TonPays endpoint dials through here, so none can skip it.
 */
export async function tonpaysRequest(
  options: {
    readonly fetch?: FetchLike;
    readonly timeoutMs?: number;
    readonly limiter?: TonPaysRateLimiter;
  },
  request: TonPaysHttpRequest,
): Promise<TonPaysRaw> {
  // The provider is dialled only after the caller has committed. A call inside a
  // transaction could not be rolled back, and would hold a connection for its length.
  assertOutsideTransaction('A TonPays call');
  const limiter = options.limiter;
  if (limiter !== undefined) {
    const gate = await limiter.acquire(request.route, request.apiKey);
    if (gate.kind === 'HELD') return { kind: 'HELD', retryAfterMs: gate.retryAfterMs };
  }
  /*
   * Codex P2 on #351: the pause is taken the moment the STATUS and headers arrive, not after
   * the body. A 429 whose body then stalls until the timeout is NO_RESPONSE (a create stays
   * UNKNOWN), but the key is paused all the same — otherwise the next row hits it at once.
   */
  let retryAfterMs: number | undefined;
  const raw = await tonpaysSend(options, request, (status, retryAfter) => {
    if (status !== 429) {
      limiter?.answered(request.apiKey);
      return;
    }
    retryAfterMs =
      limiter !== undefined
        ? limiter.rateLimited(request.route, request.apiKey, retryAfter)
        : (tonpaysRetryAfterMs(retryAfter, new Date()) ?? undefined);
  });
  if (raw.kind === 'NO_RESPONSE' || raw.status !== 429 || retryAfterMs === undefined) return raw;
  return { ...raw, retryAfterMs };
}

export interface TonPaysHttpRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly apiKey: string;
  readonly body:
    | { readonly kind: 'JSON'; readonly value: Record<string, unknown> }
    | { readonly kind: 'MULTIPART'; readonly contentType: string; readonly bytes: Uint8Array }
    | { readonly kind: 'NONE' };
  /** Whose pace the call takes: the route the key belongs to (Round 11 A8). */
  readonly route: TonPaysRoute;
}

/**
 * The request itself. `onHeaders` is told the status and a 429's `Retry-After` as soon as the
 * headers arrive, before the body is read.
 */
async function tonpaysSend(
  options: { readonly fetch?: FetchLike; readonly timeoutMs?: number },
  request: TonPaysHttpRequest,
  onHeaders: (status: number, retryAfter: string | null) => void,
): Promise<Raw> {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TONPAYS_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      const body = request.body;
      response = await doFetch(request.url, {
        method: request.method,
        headers: {
          ...(body.kind === 'JSON'
            ? { 'content-type': 'application/json' }
            : body.kind === 'MULTIPART'
              ? { 'content-type': body.contentType }
              : {}),
          accept: 'application/json',
          [TONPAYS_API_KEY_HEADER]: request.apiKey,
        },
        ...(body.kind === 'JSON'
          ? { body: JSON.stringify(body.value) }
          : body.kind === 'MULTIPART'
            ? { body: body.bytes }
            : {}),
        signal: controller.signal,
        redirect: 'error',
      });
    } catch (error: unknown) {
      /*
       * Nothing about the error is kept but its system code: an undici error's MESSAGE can
       * quote the request, while `ENOTFOUND` or a TLS code cannot, and is exactly what an
       * operator needs to tell a DNS, firewall or certificate problem from a slow provider.
       */
      return { kind: 'NO_RESPONSE', reason: transportReason(error, controller.signal.aborted) };
    }
    onHeaders(
      response.status,
      response.status === 429 ? response.headers.get('retry-after') : null,
    );
    let text: string | null;
    try {
      text = await readBounded(response, MAX_RESPONSE_BYTES);
    } catch {
      return controller.signal.aborted
        ? { kind: 'NO_RESPONSE', reason: 'timeout' }
        : { kind: 'UNREADABLE', status: response.status, shape: 'stream' };
    }
    if (text === null) {
      return { kind: 'UNREADABLE', status: response.status, shape: 'too_large' };
    }
    try {
      return {
        kind: 'BODY',
        status: response.status,
        body: JSON.parse(text) as unknown,
      };
    } catch {
      const trimmed = text.trimStart();
      const contentType = response.headers.get('content-type') ?? '';
      const shape: UnreadableShape =
        trimmed === ''
          ? 'empty'
          : trimmed.startsWith('<') || /html/iu.test(contentType)
            ? 'html'
            : 'text';
      return { kind: 'UNREADABLE', status: response.status, shape };
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The body as text, or null once it is longer than `limit` BYTES. The bound is enforced
 * while the stream is read, never after: `response.text()` would buffer the whole body
 * first, so an oversized or endless answer would cost the worker its heap before the
 * limit was ever consulted. A declared length over the limit is refused unread.
 */
export async function readBounded(response: Response, limit: number): Promise<string | null> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
