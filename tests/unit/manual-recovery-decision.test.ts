import { describe, expect, it } from 'vitest';
import {
  manualDeadlineDecision,
  manualResolutionDecision,
} from '../../apps/api/src/modules/commerce/digital-fulfillment/domain/manual-recovery-decision.js';

const deadline = new Date('2026-12-20T08:00:00Z');
const beforeDeadline = new Date(deadline.getTime() - 1);
const clean = {
  state: 'QUEUED',
  deadline,
  claims: { complete: true, active: false, unresolved: false, prior: [] },
  verifiedPaidAndRefundEligible: true,
  externalFulfillment: 'RULED_OUT',
  executionUncertain: false,
  executionLeaseExpiresAt: null,
  competingAction: false,
} as const;

describe('M-1 deadline and ambiguity decisions', () => {
  it('only treats a safely documented paid obligation as an automatic refund candidate at deadline', () => {
    expect(manualDeadlineDecision(clean, beforeDeadline)).toBe('WAIT_FOR_DEADLINE');
    expect(manualDeadlineDecision(clean, deadline)).toBe('AUTOMATIC_REFUND_CANDIDATE');
    expect(
      manualDeadlineDecision({ ...clean, verifiedPaidAndRefundEligible: false }, deadline),
    ).toBe('NO_ACTION');
    expect(
      manualDeadlineDecision(
        {
          ...clean,
          claims: { ...clean.claims, prior: ['SAFE_RELEASE_ATTESTED', 'SAFE_RELEASE_ATTESTED'] },
        },
        deadline,
      ),
    ).toBe('AUTOMATIC_REFUND_CANDIDATE');
  });

  it.each([
    { ...clean.claims, active: true },
    { ...clean.claims, unresolved: true },
    { ...clean.claims, complete: false },
    { ...clean.claims, prior: ['SAFE_RELEASE_ATTESTED', 'NO_RELIABLE_RELEASE'] },
  ] as const)(
    'leaves unsafe, unresolved or undocumented claim history for reconciliation (%j)',
    (claims) => {
      expect(manualDeadlineDecision({ ...clean, claims }, deadline)).toBe('RECONCILE');
    },
  );

  it('does not determine nonexecution from loss of execution continuity or lack of a resolution', () => {
    expect(manualDeadlineDecision({ ...clean, executionUncertain: true }, beforeDeadline)).toBe(
      'RECONCILE',
    );
    expect(manualDeadlineDecision({ ...clean, externalFulfillment: 'POSSIBLE' }, deadline)).toBe(
      'RECONCILE',
    );
    expect(manualDeadlineDecision({ ...clean, competingAction: true }, beforeDeadline)).toBe(
      'RECONCILE',
    );
  });

  it('reconciles immediately when a running execution lease expires before the order deadline', () => {
    const executing = {
      ...clean,
      state: 'EXECUTING',
      claims: { ...clean.claims, active: true },
      executionLeaseExpiresAt: beforeDeadline,
    } as const;
    expect(manualDeadlineDecision(executing, new Date(beforeDeadline.getTime() - 1))).toBe(
      'WAIT_FOR_DEADLINE',
    );
    expect(manualDeadlineDecision(executing, beforeDeadline)).toBe('RECONCILE');
  });

  it.each(['DELIVERED', 'REFUNDED', 'REFUND_REQUESTED'] as const)(
    'leaves %s already decided',
    (state) => {
      expect(manualDeadlineDecision({ ...clean, state, competingAction: true }, deadline)).toBe(
        'NO_ACTION',
      );
    },
  );

  it('never classifies an order already in reconciliation as an automatic refund candidate', () => {
    expect(manualDeadlineDecision({ ...clean, state: 'RECONCILING' }, deadline)).toBe('RECONCILE');
  });
});

const originalReference = { kind: 'INTENT', id: 'original-intent' } as const;
const evidence = {
  outcome: 'EXECUTED',
  reference: originalReference,
  reliable: true,
  sourceRef: 'source-receipt',
} as const;
const resolution = {
  state: 'RECONCILING',
  verifiedPayment: true,
  mayReconcile: true,
  competingAction: false,
  originalReference,
  reason: 'Reason recorded by the authorized reviewer',
  decision: 'RECORD_EXECUTED',
  evidence,
} as const;

describe('M-1 authorized, evidenced reconciliation decisions', () => {
  it('records only the original confirmed fulfillment and leaves terminal duplicates as no-ops', () => {
    expect(manualResolutionDecision(resolution)).toBe('RECORD_ORIGINAL_FULFILLMENT');
    expect(manualResolutionDecision({ ...resolution, state: 'DELIVERED' })).toBe('NO_ACTION');
  });

  it.each([
    { verifiedPayment: false },
    { mayReconcile: false },
    { competingAction: true },
    { reason: '  ' },
    { originalReference: null },
    { evidence: { ...evidence, reliable: false } },
    { evidence: { ...evidence, sourceRef: '  ' } },
    { evidence: { ...evidence, reference: { kind: 'INTENT', id: 'stale-intent' } } },
    { evidence: { outcome: 'UNKNOWN' } },
  ] as const)('leaves uncertain outcomes for reconciliation (%j)', (override) => {
    expect(manualResolutionDecision({ ...resolution, ...override })).toBe('KEEP_RECONCILING');
  });

  it.each(['NOT_EXECUTED', 'FAILED_SAFELY'] as const)(
    'only identifies a next authorized action after %s',
    (outcome) => {
      const knownFailure = { ...resolution, evidence: { ...evidence, outcome } };
      expect(manualResolutionDecision(knownFailure)).toBe('KEEP_RECONCILING');
      expect(manualResolutionDecision({ ...knownFailure, decision: 'RECORD_NOT_EXECUTED' })).toBe(
        'REVIEW_NEXT_AUTHORIZED_ACTION',
      );
    },
  );

  it('recognizes provable nonexecution of a claim that has no intent without recording a delivery', () => {
    const claimReference = { kind: 'CLAIM', id: 'original-claim' } as const;
    const claimResolution = {
      ...resolution,
      originalReference: claimReference,
      evidence: { ...evidence, reference: claimReference },
    };
    expect(manualResolutionDecision(claimResolution)).toBe('KEEP_RECONCILING');
    expect(
      manualResolutionDecision({
        ...claimResolution,
        decision: 'RECORD_NOT_EXECUTED',
        evidence: { ...claimResolution.evidence, outcome: 'NOT_EXECUTED' },
      }),
    ).toBe('REVIEW_NEXT_AUTHORIZED_ACTION');
  });
});
