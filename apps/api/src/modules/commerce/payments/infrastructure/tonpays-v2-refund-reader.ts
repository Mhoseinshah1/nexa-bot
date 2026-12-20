import type { TonPaysV2PaymentMode } from '../application/gateway-invoice-ports.js';
import type { TonPaysV2RefundLookup } from '../application/tonpays-v2-refund.ports.js';
import { TonPaysV2Error, type TonPaysV2Client } from './tonpays-v2-client.js';

/** Project only authenticated, typed refund facts. A 404 is an ambiguous read, even after 201. */
export async function readTonPaysV2Refund(
  client: Pick<TonPaysV2Client, 'getRefund'>,
  invoiceId: string,
  paymentMode: TonPaysV2PaymentMode,
): Promise<TonPaysV2RefundLookup> {
  try {
    const refund = await client.getRefund(
      invoiceId,
      paymentMode.mode === 'custom' ? paymentMode.source : undefined,
    );
    if (
      !Number.isSafeInteger(refund.amount) ||
      !Number.isSafeInteger(refund.public_id) ||
      (refund.cancelled_at !== null && refund.status !== 'cancelled')
    ) {
      return { kind: 'UNKNOWN', reason: 'INQUIRY_FAILED' };
    }
    return {
      kind: 'OBSERVED',
      invoiceId: refund.invoice_id,
      amount: BigInt(refund.amount),
      publicId: BigInt(refund.public_id),
      status: refund.status,
      updatedAt: refund.updated_at,
      ...(refund.card_number == null ? {} : { destinationRegistered: true }),
    };
  } catch (error) {
    if (error instanceof TonPaysV2Error) {
      const reason =
        error.status === 404
          ? 'NOT_FOUND'
          : error.status === 403
            ? 'ACCOUNT_UNAVAILABLE'
            : error.status === 429
              ? 'RATE_LIMITED'
              : 'INQUIRY_FAILED';
      return {
        kind: 'UNKNOWN',
        reason,
        ...(error.retryAfterSeconds === null
          ? {}
          : { retryAfterMs: error.retryAfterSeconds * 1000 }),
      };
    }
    return { kind: 'UNKNOWN', reason: 'INQUIRY_FAILED' };
  }
}
