import type { AuthenticateTonPaysV2Callback } from '../application/tonpays-v2-callback-ingress.js';
import { parseTonPaysV2Callback, verifyTonPaysV2Signature } from './tonpays-v2-signature.js';

export const authenticateTonPaysV2Callback: AuthenticateTonPaysV2Callback = (
  { body, headers },
  keys,
  now,
) => {
  const signature = headers['x-tonpays-signature'];
  if (
    !verifyTonPaysV2Signature(
      body,
      typeof signature === 'string' ? signature : undefined,
      keys,
      now,
    )
  ) {
    return 'UNVERIFIED';
  }

  const contentType = headers['content-type'];
  if (
    typeof contentType !== 'string' ||
    contentType.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json'
  ) {
    return 'MALFORMED';
  }
  const callback = parseTonPaysV2Callback(body, headers);
  if (callback === null) return 'MALFORMED';

  const { payload } = callback;
  return {
    deliveryId: callback.deliveryId,
    event: payload.event,
    invoiceId: payload.invoice_id,
    orderId: payload.order_id,
    payer: payload.payer,
    currency: payload.currency,
    requestAmount: BigInt(payload.request_amount),
    finalAmount: BigInt(payload.final_amount),
    paidAmount: BigInt(payload.paid_amount),
    payerFeeAmount: BigInt(payload.payer_fee_amount),
    merchantFeeAmount: BigInt(payload.merchant_fee_amount),
    providerCreatedAt: payload.created_at,
    providerUpdatedAt: payload.updated_at,
  };
};
