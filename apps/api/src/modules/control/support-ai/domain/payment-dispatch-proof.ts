import { createHash } from 'node:crypto';
import {
  SUPPORT_AI_AUTO_STALE_SECONDS,
  SUPPORT_TROUBLESHOOTING_REPLY_KINDS,
} from '@nexa/contracts';
import { z } from 'zod';

const localId = z.string().regex(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu);
const owner = { version: z.literal(1), customerId: localId };
const exactPayment = { ...owner, paymentId: localId };
const exactPaymentStatus = { ...exactPayment, choiceDerived: z.literal(true).optional() };

const paymentDispatchProofSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    customerId: localId,
    version: z.literal(2),
    kind: z.literal('SUBSCRIPTION_SERVICE'),
    serviceId: localId,
    referenceDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .nullable(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/u),
  }),
  z.strictObject({ ...owner, kind: z.literal('SUBSCRIPTION_OPTIONS') }),
  z.strictObject({
    ...owner,
    kind: z.literal('TROUBLESHOOTING'),
    episodeId: localId,
    revision: z.number().int().positive(),
    epoch: z.number().int().nonnegative(),
    sourceMessageId: localId,
    sourceVersion: z.number().int().positive().nullable(),
    serviceId: localId.nullable(),
    replyKind: z.enum(SUPPORT_TROUBLESHOOTING_REPLY_KINDS),
  }),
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

export type ExactPaymentStatusProof = Extract<
  PaymentDispatchProof,
  { readonly kind: 'PAYMENT_STATUS' | 'REFUND_STATUS' }
>;

export type PaymentStatusProof =
  ExactPaymentStatusProof | Extract<PaymentDispatchProof, { readonly kind: 'PAYMENT_OPTIONS' }>;

export type PaymentHandoffProof = Extract<
  PaymentDispatchProof,
  { readonly kind: 'VERIFIED_HANDOFF' | 'CHECKED_HANDOFF' }
>;

export type PaymentServiceProof = Extract<
  PaymentDispatchProof,
  { readonly kind: 'PAYMENT_SERVICE' }
>;

export type TroubleshootingDispatchProof = Extract<
  PaymentDispatchProof,
  { readonly kind: 'TROUBLESHOOTING' }
>;

export type SubscriptionServiceProof = Extract<
  PaymentDispatchProof,
  { readonly kind: 'SUBSCRIPTION_SERVICE' | 'SUBSCRIPTION_OPTIONS' }
>;

export function subscriptionReferenceDigest(reference: string | null): string | null {
  return reference === null ? null : createHash('sha256').update(reference).digest('hex');
}

export function subscriptionServiceProof(
  customerId: string,
  service: { readonly serviceId: string; readonly username: string; readonly link: string | null },
  referenceDigest: string | null,
): Extract<SubscriptionServiceProof, { readonly kind: 'SUBSCRIPTION_SERVICE' }> {
  return {
    version: 2,
    kind: 'SUBSCRIPTION_SERVICE',
    customerId,
    serviceId: service.serviceId,
    referenceDigest,
    contentHash: createHash('sha256')
      .update(JSON.stringify([service.username, service.link]))
      .digest('hex'),
  };
}

export function paymentDispatchProofCutoff(now: Date): Date {
  return new Date(now.getTime() - SUPPORT_AI_AUTO_STALE_SECONDS * 1000);
}

export interface PaymentReviewAtDispatch {
  readonly reason: 'TONPAYS_REVIEW_OVERDUE' | 'PROVISIONING_UNRECONCILED';
  readonly paymentCode: string | null;
  readonly reviewStartedAt: string | null;
  readonly reviewExpectedMinutes: number | null;
  readonly reviewUntil: string | null;
}

export type PaymentStatusDispatch =
  | { readonly kind: 'VERIFIED' | 'BLOCKED' }
  | { readonly kind: 'REVIEW'; readonly evidence: PaymentReviewAtDispatch };

export function paymentStatusProof(
  status:
    | {
        readonly paymentId: string | null;
        readonly customerId: string;
        readonly refundInquiry: boolean;
        readonly selectionChanged: boolean;
        readonly needsReference: boolean;
        readonly offer: { readonly customerId: string } | null;
      }
    | undefined,
  choiceDerived = false,
): PaymentStatusProof | null {
  if (status === undefined) return null;
  if (status.offer?.customerId === status.customerId) {
    return { version: 1, kind: 'PAYMENT_OPTIONS', customerId: status.customerId };
  }
  if (status.paymentId === null || status.selectionChanged || status.needsReference) return null;
  return {
    version: 1,
    kind: status.refundInquiry ? 'REFUND_STATUS' : 'PAYMENT_STATUS',
    customerId: status.customerId,
    paymentId: status.paymentId,
    ...(choiceDerived ? { choiceDerived: true } : {}),
  };
}

export function requiresPaymentSelection(proof: PaymentStatusProof): boolean {
  return proof.kind === 'PAYMENT_OPTIONS' || proof.choiceDerived === true;
}

export function isPaymentStatusProof(proof: PaymentDispatchProof): proof is PaymentStatusProof {
  return (
    proof.kind === 'PAYMENT_STATUS' ||
    proof.kind === 'REFUND_STATUS' ||
    proof.kind === 'PAYMENT_OPTIONS'
  );
}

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
