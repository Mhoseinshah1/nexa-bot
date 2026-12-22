import { describe, expect, it } from 'vitest';
import {
  warrantyClaimBlock,
  warrantyRemedyConflict,
} from '../../apps/api/src/modules/commerce/digital-warranty/domain/warranty-eligibility.js';

const deliveredAt = new Date('2026-12-20T08:00:00Z');
const end = new Date('2026-12-22T08:00:00Z');
const line = {
  businessDomain: 'DIGITAL',
  orderState: 'PAID',
  deliveredAt,
  orderLinePolicy: { termsFa: 'ضمانت کالا', warrantyDays: 2 },
  hasOpenClaimForLine: false,
} as const;
const remedyFacts = {
  incidentAlreadyAccepted: false,
  hasCompensationForClaim: false,
  competingRemedy: null,
} as const;

describe('warranty claim triage', () => {
  it('uses the frozen order-line policy and includes delivery and the last millisecond', () => {
    expect(warrantyClaimBlock(line, deliveredAt)).toBeNull();
    expect(warrantyClaimBlock(line, new Date(end.getTime() - 1))).toBeNull();
  });

  it.each([new Date(deliveredAt.getTime() - 1), end, new Date(end.getTime() + 1), new Date(NaN)])(
    'refuses outside the half-open UTC window at %s',
    (at) => {
      expect(warrantyClaimBlock(line, at)).toBe('WARRANTY_WINDOW_CLOSED');
    },
  );

  it.each([
    { businessDomain: 'VPN' },
    { orderState: 'AWAITING_PAYMENT' },
    { orderState: 'REFUNDED' },
    { deliveredAt: null },
  ] as const)('requires a delivered and paid digital purchase (%j)', (override) => {
    expect(warrantyClaimBlock({ ...line, ...override }, deliveredAt)).toBe(
      'NOT_DELIVERED_DIGITAL_PURCHASE',
    );
  });

  it.each([null, '2', 0, 1.5, 100_001])(
    'refuses absent or invalid warranty duration %s',
    (days) => {
      expect(
        warrantyClaimBlock(
          {
            ...line,
            orderLinePolicy: { ...line.orderLinePolicy, warrantyDays: days },
          },
          deliveredAt,
        ),
      ).toBe('NO_WARRANTY');
    },
  );

  it('fails closed on a malformed delivery timestamp', () => {
    expect(warrantyClaimBlock({ ...line, deliveredAt: new Date(NaN) }, deliveredAt)).toBe(
      'WARRANTY_WINDOW_CLOSED',
    );
  });

  it('refuses another open case on the same line', () => {
    expect(warrantyClaimBlock({ ...line, hasOpenClaimForLine: true }, deliveredAt)).toBe(
      'OPEN_CLAIM',
    );
  });
});

describe('mutually exclusive warranty remedies', () => {
  it('recognizes the absence of a conflict without deciding eligibility for the remedy', () => {
    expect(warrantyRemedyConflict(remedyFacts)).toBeNull();
  });

  it('recognizes a prior accepted incident or compensation for the same claim', () => {
    expect(warrantyRemedyConflict({ ...remedyFacts, incidentAlreadyAccepted: true })).toBe(
      'INCIDENT_ALREADY_ACCEPTED',
    );
    expect(warrantyRemedyConflict({ ...remedyFacts, hasCompensationForClaim: true })).toBe(
      'CLAIM_ALREADY_COMPENSATED',
    );
  });

  it.each(['REFUND', 'REPLACEMENT'] as const)(
    'recognizes when a competing %s consumes the obligation',
    (remedy) => {
      expect(warrantyRemedyConflict({ ...remedyFacts, competingRemedy: remedy })).toBe(
        'COMPETING_REMEDY',
      );
    },
  );
});
