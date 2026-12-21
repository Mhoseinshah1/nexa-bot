import { describe, expect, it } from 'vitest';
import {
  observeStarsRefund,
  type StarsHistoryEntry,
  type StarsHistoryObservation,
  type StarsRefundIdentity,
} from '../../apps/api/src/modules/commerce/payments/domain/stars-refund-observation';

const charge: StarsRefundIdentity = {
  tenantId: 'tenant-a',
  botInstanceId: 'bot-a',
  chargeId: 'charge-a',
  payerTelegramUserId: '7001',
  amountXtr: 120n,
  chargeAtSeconds: 100,
};
const outgoing = {
  chargeId: charge.chargeId,
  direction: 'OUTGOING',
  recipientTelegramUserId: charge.payerTelegramUserId,
  amountXtr: charge.amountXtr,
  nanostarAmount: 0,
  occurredAtSeconds: 105,
} satisfies StarsHistoryEntry;

function read(
  entries: readonly StarsHistoryEntry[],
  scope: Partial<
    Pick<StarsHistoryObservation, 'tenantId' | 'botInstanceId' | 'readAtSeconds'>
  > = {},
): StarsHistoryObservation {
  return { tenantId: 'tenant-a', botInstanceId: 'bot-a', readAtSeconds: 110, entries, ...scope };
}

describe('Telegram Stars refund read evidence', () => {
  it('distinguishes the original incoming charge and unrelated transfers from a refund witness', () => {
    expect(
      observeStarsRefund(
        charge,
        read([
          { chargeId: charge.chargeId, direction: 'INCOMING' },
          { ...outgoing, chargeId: 'unrelated' },
        ]),
      ),
    ).toEqual({ kind: 'NO_MATCH' });
    expect(observeStarsRefund(charge, read([]))).toEqual({ kind: 'NO_MATCH' });
  });

  it('accepts a matching outgoing transaction, including duplicate observations of the same row', () => {
    expect(
      observeStarsRefund(
        charge,
        read([{ chargeId: charge.chargeId, direction: 'INCOMING' }, outgoing, outgoing]),
      ),
    ).toEqual({ kind: 'MATCH', occurredAtSeconds: 105 });
    expect(observeStarsRefund(charge, read([{ ...outgoing, occurredAtSeconds: 100 }]))).toEqual({
      kind: 'MATCH',
      occurredAtSeconds: 100,
    });
  });

  it.each([{ tenantId: 'other-tenant' }, { botInstanceId: 'other-bot' }])(
    'rejects evidence outside the original bot and tenant scope (%o)',
    (scope) => {
      expect(observeStarsRefund(charge, read([outgoing], scope))).toEqual({
        kind: 'INCONSISTENT',
      });
    },
  );

  it.each([
    { recipientTelegramUserId: 'other-payer' },
    { recipientTelegramUserId: null },
    { amountXtr: 119n },
    { nanostarAmount: 1 },
    { occurredAtSeconds: 99 },
    { occurredAtSeconds: 111 },
    { occurredAtSeconds: Number.NaN },
  ])('does not trust conflicting outgoing details (%o)', (change) => {
    expect(observeStarsRefund(charge, read([{ ...outgoing, ...change }]))).toEqual({
      kind: 'INCONSISTENT',
    });
  });

  it('does not choose a witness when rows disagree, even if a matching row appears first', () => {
    const conflicting = { ...outgoing, occurredAtSeconds: 106 };
    expect(observeStarsRefund(charge, read([outgoing, conflicting]))).toEqual({
      kind: 'INCONSISTENT',
    });
    expect(observeStarsRefund(charge, read([conflicting, outgoing]))).toEqual({
      kind: 'INCONSISTENT',
    });
  });

  it('refuses invalid invoice or reader time without classifying absence', () => {
    expect(observeStarsRefund({ ...charge, amountXtr: 0n }, read([]))).toEqual({
      kind: 'INCONSISTENT',
    });
    expect(observeStarsRefund(charge, read([], { readAtSeconds: 99 }))).toEqual({
      kind: 'INCONSISTENT',
    });
  });
});
