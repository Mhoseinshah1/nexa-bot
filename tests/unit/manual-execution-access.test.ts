import { describe, expect, it } from 'vitest';
import { manualExecutionBlock } from '../../apps/api/src/modules/commerce/digital-fulfillment/domain/manual-execution-access.js';

const at = new Date('2026-12-20T08:00:00Z');
const lease = { operatorId: 'original-operator', version: 4, expiresAt: new Date(+at + 500) };
const claimed = {
  state: 'CLAIMED',
  verifiedPayment: true,
  fulfillmentEligible: true,
  deadline: new Date(+at + 1000),
  lease,
  activeIntent: null,
} as const;
const start = {
  action: 'START',
  operatorId: lease.operatorId,
  leaseVersion: lease.version,
} as const;
const intent = {
  id: 'committed-intent',
  operatorId: lease.operatorId,
  leaseVersion: lease.version,
};
const executing = { ...claimed, state: 'EXECUTING', activeIntent: intent } as const;
const read = { ...start, action: 'READ_INPUTS', intentId: intent.id } as const;

describe('manual execution access prerequisites', () => {
  it('passes the locked CLAIMED facts for the current unexpired holder before the deadline', () => {
    expect(manualExecutionBlock(claimed, start, at)).toBeNull();
  });

  it('requires verified payment and eligibility before starting or exposing any inputs', () => {
    expect(manualExecutionBlock({ ...claimed, verifiedPayment: false }, start, at)).toBe(
      'PAYMENT_OR_FULFILLMENT_INELIGIBLE',
    );
    expect(manualExecutionBlock({ ...executing, fulfillmentEligible: false }, read, at)).toBe(
      'PAYMENT_OR_FULFILLMENT_INELIGIBLE',
    );
  });

  it.each([0, -1])('blocks at or after the order deadline (%d ms remaining)', (remainingMs) => {
    expect(
      manualExecutionBlock({ ...claimed, deadline: new Date(+at + remainingMs) }, start, at),
    ).toBe('DEADLINE_CLOSED');
  });

  it('blocks both a different holder and a stale version for the same holder', () => {
    expect(manualExecutionBlock(claimed, { ...start, operatorId: 'new-operator' }, at)).toBe(
      'LEASE_NOT_HELD',
    );
    expect(manualExecutionBlock(claimed, { ...start, leaseVersion: lease.version - 1 }, at)).toBe(
      'LEASE_NOT_HELD',
    );
  });

  it('blocks at the exact end of a lease, even with time left on the order', () => {
    expect(manualExecutionBlock(claimed, start, lease.expiresAt)).toBe('LEASE_NOT_HELD');
  });

  it('blocks missing or malformed lease and clock facts', () => {
    expect(manualExecutionBlock({ ...claimed, lease: null }, start, at)).toBe('LEASE_NOT_HELD');
    expect(
      manualExecutionBlock(
        { ...claimed, lease: { ...lease, expiresAt: new Date(NaN) } },
        start,
        at,
      ),
    ).toBe('LEASE_NOT_HELD');
    expect(manualExecutionBlock(claimed, start, new Date(NaN))).toBe('DEADLINE_CLOSED');
  });

  it('requires an active, committed, matching intent before reading private inputs', () => {
    expect(manualExecutionBlock(executing, read, at)).toBeNull();
    expect(manualExecutionBlock({ ...executing, activeIntent: null }, read, at)).toBe(
      'INTENT_NOT_OWNED',
    );
    expect(manualExecutionBlock(executing, { ...read, intentId: 'other-intent' }, at)).toBe(
      'INTENT_NOT_OWNED',
    );
    expect(
      manualExecutionBlock(
        { ...executing, activeIntent: { ...intent, leaseVersion: 3 } },
        read,
        at,
      ),
    ).toBe('INTENT_NOT_OWNED');
  });

  it('blocks restarting an executing or reconciliation step or issuing a competing intent', () => {
    expect(manualExecutionBlock(executing, start, at)).toBe('STEP_STATE_MISMATCH');
    expect(manualExecutionBlock({ ...executing, state: 'RECONCILING' }, read, at)).toBe(
      'STEP_STATE_MISMATCH',
    );
    expect(manualExecutionBlock({ ...claimed, activeIntent: intent }, start, at)).toBe(
      'INTENT_ALREADY_ACTIVE',
    );
  });
});
