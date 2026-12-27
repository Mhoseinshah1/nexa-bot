import { MINIAPP_ERROR_CODES, errors, miniAppReceiptRequestSchema } from '@nexa/contracts';
import { parseWith } from './miniapp-request.js';

/** A receipt image as the client sends it: its bytes, and the type it says they are. */
export function receiptInput(body: unknown): { bytes: Uint8Array; declaredMimeType: string } {
  const input = parseWith(miniAppReceiptRequestSchema, body);
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(input.imageBase64) || input.imageBase64.length % 4 !== 0) {
    throw errors.validation(MINIAPP_ERROR_CODES.MINIAPP_RECEIPT_REFUSED, 'Not base64.', {
      reason: 'NOT_AN_IMAGE',
    });
  }
  return {
    bytes: new Uint8Array(Buffer.from(input.imageBase64, 'base64')),
    declaredMimeType: input.mimeType,
  };
}
