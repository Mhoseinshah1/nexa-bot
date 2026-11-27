import {
  TETRAPAY_METHODS,
  TETRAPAY_ORDER_ID_PATTERN,
  TETRAPAY_PAID_EVENT,
  TETRAPAY_STATUSES,
  TETRAPAY_UNDERPAID_EVENT,
  gatewayCustomerFeeMinor,
  money,
  type Money,
  type TetraPayEnvironment,
  type TetraPayEvidence,
  type TetraPayFigures,
} from '@nexa/contracts';
import { parseRialAmount, tomanOfRial } from './tetrapay.js';

export function tetraPayObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isTetraPayToken(token: unknown): token is string {
  return (
    typeof token === 'string' &&
    /^[A-Za-z0-9._~-]{1,64}$/u.test(token) &&
    token !== '.' &&
    token !== '..'
  );
}

function rial(value: unknown): string | null {
  return parseRialAmount(value)?.toString() ?? null;
}

function utc(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/u.test(value))
    return null;
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

/** A record in rials, independent of the currency of the order and of Nexa's own fee. */
export function tetraPayFigures(body: Record<string, unknown>): TetraPayFigures | null {
  const amountRial = rial(body['amount']);
  const payableRial = rial(body['payable_amount']);
  const receivedRial = rial(body['received_amount']);
  const netRial = rial(body['net_amount']);
  const feeTotalRial = rial(body['fee_total']);
  const feePayerRial = rial(body['fee_payer']);
  const feeMerchantRial = rial(body['fee_merchant']);
  if (
    amountRial === null ||
    payableRial === null ||
    (body['received_amount'] != null && receivedRial === null) ||
    netRial === null ||
    feeTotalRial === null ||
    feePayerRial === null ||
    feeMerchantRial === null
  )
    return null;
  const amount = BigInt(amountRial);
  const payer = BigInt(feePayerRial);
  const merchant = BigInt(feeMerchantRial);
  const net = BigInt(netRial);
  const payable = BigInt(payableRial);
  if (payer + merchant !== BigInt(feeTotalRial)) return null;
  if (body['partial'] === true) {
    if (receivedRial === null) return null;
    const received = BigInt(receivedRial);
    if (
      received >= payable ||
      received !== net + payer + merchant ||
      received - payer <= 0n ||
      received - payer >= amount
    )
      return null;
  } else if (payable !== amount + payer || net + merchant !== amount) {
    return null;
  }
  return {
    amountRial,
    payableRial,
    receivedRial,
    netRial,
    feeTotalRial,
    feePayerRial,
    feeMerchantRial,
  };
}

function underpaidFacts(value: unknown, payable: bigint | null): TetraPayEvidence['underpaid'] {
  const body = tetraPayObject(value);
  if (body === null || payable === null) return null;
  const receivedRial = rial(body['received_amount']);
  const shortfallRial = rial(body['shortfall']);
  const netIfAcceptedRial = rial(body['net_amount_if_accepted']);
  const feeIfAcceptedRial = rial(body['fee_total_if_accepted']);
  const decideBy = utc(body['decide_by']);
  if (
    receivedRial === null ||
    shortfallRial === null ||
    netIfAcceptedRial === null ||
    feeIfAcceptedRial === null ||
    decideBy === null
  )
    return null;
  const received = BigInt(receivedRial);
  if (
    received <= 0n ||
    received >= payable ||
    received + BigInt(shortfallRial) !== payable ||
    BigInt(netIfAcceptedRial) + BigInt(feeIfAcceptedRial) !== received
  )
    return null;
  return { receivedRial, shortfallRial, netIfAcceptedRial, feeIfAcceptedRial, decideBy };
}

export function tetraPayEvidence(value: unknown, created = false): TetraPayEvidence | null {
  const body = tetraPayObject(value);
  if (body === null) return null;
  const status =
    TETRAPAY_STATUSES.find((one) => one === body['status']) ?? (created ? 'created' : null);
  if (status === null) return null;
  return {
    status,
    figures: tetraPayFigures(body),
    method: TETRAPAY_METHODS.find((one) => one === body['method']) ?? null,
    paidAt: utc(body['paid_at']),
    expiresAt: utc(body['expires_at']),
    verifiedBefore: typeof body['verified_before'] === 'boolean' ? body['verified_before'] : null,
    partial: body['partial'] === true,
    underpaid:
      status === 'pending'
        ? underpaidFacts(body['underpaid'], parseRialAmount(body['payable_amount']))
        : null,
  };
}

/** Principal paid after the provider's payer fee. The merchant fee is a merchant expense. */
export function tetraPayPartialPrincipal(evidence: TetraPayEvidence): bigint | null {
  const figures = evidence.figures;
  if (!evidence.partial || evidence.status !== 'paid' || figures?.receivedRial == null) return null;
  return BigInt(figures.receivedRial) - BigInt(figures.feePayerRial);
}

/** Re-use Nexa's frozen fee rate, and never round in either direction to credit a top-up. */
export function tetraPayPartialWalletCredit(
  evidence: TetraPayEvidence,
  requested: Money,
  basisPoints: number,
): Money | null {
  const rial = tetraPayPartialPrincipal(evidence);
  if (rial === null) return null;
  const payable =
    requested.currency === 'IRR' ? rial : requested.currency === 'IRT' ? tomanOfRial(rial) : null;
  if (payable === null || payable <= 0n) return null;

  let low = 1n;
  let high = requested.amountMinor - 1n;
  while (low <= high) {
    const principal = (low + high) / 2n;
    const gross = principal + gatewayCustomerFeeMinor(principal, basisPoints);
    if (gross === payable) return money(principal, requested.currency);
    if (gross < payable) low = principal + 1n;
    else high = principal - 1n;
  }
  return null;
}

export interface TetraPayWebhookHeaders {
  readonly event: unknown;
  readonly eventId: unknown;
  readonly sandbox: unknown;
}

/** An unsigned header can corroborate the signed marker, but cannot choose the environment. */
export function tetraPayWebhook(
  value: unknown,
  headers: TetraPayWebhookHeaders,
  environment: TetraPayEnvironment,
): {
  readonly eventId: string;
  readonly token: string;
  readonly orderId: string;
  readonly amount: bigint;
  readonly status: 'paid' | 'pending';
} | null {
  const body = tetraPayObject(value);
  if (body === null) return null;
  if (
    environment === 'SANDBOX'
      ? body['sandbox'] !== true || headers.sandbox !== 'true'
      : (body['sandbox'] !== undefined && body['sandbox'] !== false) ||
        (headers.sandbox !== undefined &&
          (headers.sandbox !== 'false' || body['sandbox'] !== false))
  )
    return null;
  const event = body['event'];
  const eventId = body['event_id'];
  const orderId = body['order_id'];
  const token = body['token'];
  const amount = parseRialAmount(body['amount']);
  if (
    event !== headers.event ||
    typeof eventId !== 'string' ||
    !/^[A-Za-z0-9_.:-]{1,128}$/u.test(eventId) ||
    eventId !== headers.eventId ||
    !isTetraPayToken(token) ||
    typeof orderId !== 'string' ||
    !TETRAPAY_ORDER_ID_PATTERN.test(orderId) ||
    amount === null ||
    amount <= 0n
  )
    return null;
  if (event === TETRAPAY_PAID_EVENT && body['status'] === 'paid')
    return { eventId, token, orderId, amount, status: 'paid' };
  if (event === TETRAPAY_UNDERPAID_EVENT && body['status'] === 'pending')
    return { eventId, token, orderId, amount, status: 'pending' };
  return null;
}
