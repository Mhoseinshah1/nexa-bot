import { z } from 'zod';

const localId = z.string().regex(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu);
const owner = { version: z.literal(1), customerId: localId };
const exactPayment = { ...owner, paymentId: localId };

const paymentDispatchProofSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...exactPayment, kind: z.literal('PAYMENT_STATUS') }),
  z.strictObject({ ...exactPayment, kind: z.literal('REFUND_STATUS') }),
  z.strictObject({ ...exactPayment, kind: z.literal('VERIFIED_HANDOFF') }),
  z.strictObject({
    ...exactPayment,
    kind: z.literal('PAYMENT_SERVICE'),
    orderId: localId,
    serviceId: localId,
  }),
  z.strictObject({
    ...owner,
    // The choices and their expiry are already recorded separately by the job.
    kind: z.literal('PAYMENT_OPTIONS'),
  }),
]);

export type PaymentDispatchProof = z.infer<typeof paymentDispatchProofSchema>;

/** Old queued rows remain readable. Unknown or malformed proof must fail closed at dispatch. */
export function readPaymentDispatchProof(
  value: unknown,
):
  | { readonly kind: 'LEGACY' | 'INVALID' }
  | { readonly kind: 'PRESENT'; readonly proof: PaymentDispatchProof } {
  if (value === null) return { kind: 'LEGACY' };
  const parsed = paymentDispatchProofSchema.safeParse(value);
  return parsed.success ? { kind: 'PRESENT', proof: parsed.data } : { kind: 'INVALID' };
}
