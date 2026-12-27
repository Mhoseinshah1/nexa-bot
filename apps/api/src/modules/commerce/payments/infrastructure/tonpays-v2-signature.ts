import { TONPAYS_V2_CALLBACK_EVENTS } from '@nexa/contracts';
import { z } from 'zod';
import { isTonPaysV2SigningSecret } from '../domain/tonpays-v2.js';
import { verifyTimestampedWebhook } from './timestamped-webhook-signature.js';
import {
  tonPaysV2AmountSchema,
  tonPaysV2DateTimeSchema,
  tonPaysV2InvoiceIdSchema,
  tonPaysV2InvoiceStatusSchema,
  tonPaysV2OrderIdSchema,
  tonPaysV2PayerSchema,
  tonPaysV2RejectionSchema,
  tonPaysV2VerificationSchema,
} from './tonpays-v2-client.js';

export const TONPAYS_V2_CALLBACK_MAX_BYTES = 16 * 1024;
const TOLERANCE_SECONDS = 300;
const MAX_SIGNATURE_HEADER_BYTES = 512;

export interface TonPaysV2SigningKeys {
  readonly active: string;
  readonly previous?: { readonly secret: string; readonly validUntil: Date };
}

const signatureSegment = /^v1=[0-9a-fA-F]{64}$/u;
const timestampSegment = /^t=[1-9]\d{0,11}$/u;

/** Standard timestamped HMAC-SHA256 using the raw bytes, API v2 pp. 45–48. */
export function verifyTonPaysV2Signature(
  rawBody: Uint8Array | null,
  header: string | undefined,
  keys: TonPaysV2SigningKeys,
  now = new Date(),
): boolean {
  if (
    rawBody === null ||
    rawBody.byteLength === 0 ||
    rawBody.byteLength > TONPAYS_V2_CALLBACK_MAX_BYTES ||
    header === undefined ||
    header.length > MAX_SIGNATURE_HEADER_BYTES ||
    !isTonPaysV2SigningSecret(keys.active)
  ) {
    return false;
  }
  const segments = header.split(',').map((segment) => segment.trim());
  const timestamps = segments.filter((segment) => timestampSegment.test(segment));
  const signedAt = Number(timestamps[0]?.slice(2));
  if (
    timestamps.length !== 1 ||
    !Number.isFinite(now.getTime()) ||
    Math.abs(now.getTime() - signedAt * 1000) > TOLERANCE_SECONDS * 1000 ||
    !segments.some((segment) => signatureSegment.test(segment)) ||
    !segments.every((segment) => timestampSegment.test(segment) || signatureSegment.test(segment))
  ) {
    return false;
  }
  const activeMatches = verifyTimestampedWebhook(
    keys.active,
    rawBody,
    header,
    now,
    TOLERANCE_SECONDS,
  );
  const previous = keys.previous;
  const previousMatches =
    previous !== undefined &&
    previous.validUntil.getTime() > now.getTime() &&
    isTonPaysV2SigningSecret(previous.secret) &&
    verifyTimestampedWebhook(previous.secret, rawBody, header, now, TOLERANCE_SECONDS);
  return activeMatches || previousMatches;
}

/**
 * An event names the status it left the invoice in, except the two about the payer (p. 37): the
 * invoice is still `pending` in those, and the verification is what they are about.
 */
function eventAgrees(event: string, status: string, verification: string | undefined): boolean {
  if (event === 'invoice.verified') return status === 'pending' && verification === 'verified';
  if (event === 'invoice.verification_blocked') {
    return status === 'pending' && verification === 'blocked';
  }
  return status !== 'pending' && event === `invoice.${status}`;
}

const callbackSchema = z
  .object({
    event: z.enum(TONPAYS_V2_CALLBACK_EVENTS),
    invoice_id: tonPaysV2InvoiceIdSchema,
    order_id: tonPaysV2OrderIdSchema,
    status: tonPaysV2InvoiceStatusSchema,
    payer: tonPaysV2PayerSchema,
    currency: z.literal('IRR'),
    request_amount: tonPaysV2AmountSchema.positive(),
    final_amount: tonPaysV2AmountSchema.positive(),
    paid_amount: tonPaysV2AmountSchema,
    payer_fee_amount: tonPaysV2AmountSchema,
    merchant_fee_amount: tonPaysV2AmountSchema,
    rejection: tonPaysV2RejectionSchema,
    verification: tonPaysV2VerificationSchema,
    created_at: tonPaysV2DateTimeSchema,
    updated_at: tonPaysV2DateTimeSchema,
  })
  .refine(
    (body) =>
      eventAgrees(body.event, body.status, body.verification?.status) &&
      (body.status === 'rejected') === (body.rejection !== null) &&
      Date.parse(body.updated_at) >= Date.parse(body.created_at),
  );

export type TonPaysV2CallbackPayload = z.infer<typeof callbackSchema>;
type CallbackHeaders = Readonly<Record<string, string | readonly string[] | undefined>>;

export interface TonPaysV2Callback {
  readonly deliveryId: string;
  readonly attempt: number;
  readonly payload: TonPaysV2CallbackPayload;
}

function readHeader(headers: CallbackHeaders, header: string): string | null {
  const values = Object.entries(headers).filter(([key]) => key.toLowerCase() === header);
  const value = values[0]?.[1];
  return values.length === 1 && typeof value === 'string' ? value : null;
}

/**
 * Parse only after signature verification. Delivery and attempt headers are diagnostic metadata;
 * the independent signed deduplication key is the invoice ID and event (API v2 pp. 39–43).
 */
export function parseTonPaysV2Callback(
  rawBody: Uint8Array | null,
  headers: CallbackHeaders,
): TonPaysV2Callback | null {
  if (
    rawBody === null ||
    rawBody.byteLength === 0 ||
    rawBody.byteLength > TONPAYS_V2_CALLBACK_MAX_BYTES
  ) {
    return null;
  }
  const deliveryId = readHeader(headers, 'x-tonpays-delivery');
  const attempt = readHeader(headers, 'x-tonpays-attempt');
  if (
    deliveryId === null ||
    !/^[A-Za-z0-9._:-]{1,128}$/u.test(deliveryId) ||
    attempt === null ||
    !/^[1-9]\d{0,6}$/u.test(attempt)
  ) {
    return null;
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody)) as unknown;
  } catch {
    return null;
  }
  const parsed = callbackSchema.safeParse(body);
  if (
    !parsed.success ||
    readHeader(headers, 'x-tonpays-event') !== parsed.data.event ||
    readHeader(headers, 'x-tonpays-invoice-id') !== parsed.data.invoice_id
  ) {
    return null;
  }
  return { deliveryId, attempt: Number(attempt), payload: parsed.data };
}
