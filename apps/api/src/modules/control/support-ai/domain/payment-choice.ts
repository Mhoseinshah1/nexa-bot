import { z } from 'zod';
import type { SupportAiDecision } from '@nexa/contracts';

const postgresId = z.string().regex(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu);

const paymentChoiceSchema = z
  .object({
    customerId: postgresId,
    paymentIds: z.array(postgresId).min(1).max(5),
    refundInquiry: z.boolean(),
    expiresAt: z.iso.datetime(),
    olderAfter: postgresId.nullable().optional(),
  })
  .strict()
  .refine(({ paymentIds }) => new Set(paymentIds).size === paymentIds.length);

export type PaymentChoice = z.infer<typeof paymentChoiceSchema>;

export function paymentChoiceDecision(needsReference: boolean): SupportAiDecision {
  return {
    decision: needsReference ? 'ASK_CLARIFYING_QUESTION' : 'REPLY',
    replyText: '',
    topic: 'PAYMENT_STATUS',
    confidence: 'HIGH',
    factRefs: [],
    knowledgeRefs: [],
    ticketAction: 'NONE',
    action: { kind: 'PAYMENT_STATUS', target: '' },
    summary: '',
    intent: '',
  };
}

export function newPaymentChoice(
  customerId: string,
  paymentIds: readonly string[],
  refundInquiry: boolean,
  now: Date,
  olderAfter: string | null,
  priorExpiry?: string,
): PaymentChoice | null {
  const expiry = new Date(
    Math.min(
      now.getTime() + 10 * 60_000,
      priorExpiry === undefined ? Infinity : Date.parse(priorExpiry),
    ),
  );
  if (!Number.isFinite(expiry.getTime())) return null;
  const parsed = paymentChoiceSchema.safeParse({
    customerId,
    paymentIds,
    refundInquiry,
    expiresAt: expiry.toISOString(),
    olderAfter,
  });
  return parsed.success ? parsed.data : null;
}

/** The exact request named in the scoped payment offer. */
export function asksForOlderPayments(text: string | null): boolean {
  return /^(?:پرداخت[ ‌]?های قدیمی[ ‌]?تر|older payments)$/iu.test(
    text?.normalize('NFKC').trim() ?? '',
  );
}

export function unexpiredPaymentChoice(
  candidate: unknown,
  customerId: string,
  now: Date,
): PaymentChoice | null {
  const parsed = paymentChoiceSchema.safeParse(candidate);
  return parsed.success &&
    parsed.data.customerId === customerId &&
    now.getTime() < Date.parse(parsed.data.expiresAt)
    ? parsed.data
    : null;
}

export function currentPaymentChoice(
  candidate: unknown,
  customerId: string,
  deliveredAt: Date | null,
  now: Date,
): PaymentChoice | null {
  return deliveredAt !== null && deliveredAt.getTime() <= now.getTime()
    ? unexpiredPaymentChoice(candidate, customerId, now)
    : null;
}
