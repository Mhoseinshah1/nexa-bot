import { z } from 'zod';

const localId = z.string().regex(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu);
const owner = { version: z.literal(1), customerId: localId };
const exactPayment = { ...owner, paymentId: localId };
const exactPaymentStatus = { ...exactPayment, choiceDerived: z.literal(true).optional() };

const paymentDispatchProofSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...exactPaymentStatus, kind: z.literal('PAYMENT_STATUS') }),
  z.strictObject({ ...exactPaymentStatus, kind: z.literal('REFUND_STATUS') }),
  z.strictObject({ ...exactPayment, kind: z.literal('VERIFIED_HANDOFF') }),
  z.strictObject({ ...exactPayment, kind: z.literal('CHECKED_HANDOFF') }),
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
  sqlNull: boolean,
):
  | { readonly kind: 'LEGACY' | 'INVALID' }
  | { readonly kind: 'PRESENT'; readonly proof: PaymentDispatchProof } {
  if (sqlNull) return { kind: value === null ? 'LEGACY' : 'INVALID' };
  const parsed = paymentDispatchProofSchema.safeParse(value);
  return parsed.success ? { kind: 'PRESENT', proof: parsed.data } : { kind: 'INVALID' };
}
