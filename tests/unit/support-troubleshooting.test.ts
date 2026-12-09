import { describe, expect, it } from 'vitest';
import { supportTroubleshootingEvidenceSchema } from '@nexa/contracts';
import {
  nextTroubleshootingQuestion,
  troubleshootingAccount,
} from '../../apps/api/src/modules/control/support-ai/domain/troubleshooting';

describe('structured troubleshooting', () => {
  const now = new Date('2026-12-08T21:00:00Z');
  const workingAge = 10 * 60_000;
  const service = {
    state: 'ACTIVE',
    expiresAt: new Date(now.getTime() + 500),
    trafficLimitBytes: 100n,
    trafficUsedBytes: 100n,
    usageSyncedAt: now,
    now,
  } as const;

  it('distinguishes trusted exhaustion, stale usage and an elapsed deadline', () => {
    expect(troubleshootingAccount(service, workingAge)).toBe('EXHAUSTED');
    expect(
      troubleshootingAccount(
        { ...service, usageSyncedAt: new Date(now.getTime() - workingAge - 1) },
        workingAge,
      ),
    ).toBe('UNKNOWN_USAGE');
    expect(troubleshootingAccount({ ...service, usageSyncedAt: null }, workingAge)).toBe(
      'UNKNOWN_USAGE',
    );
    const staleExhausted = { ...service, usageSyncedAt: new Date(now.getTime() - workingAge - 1) };
    expect(troubleshootingAccount({ ...staleExhausted, state: 'SUSPENDED' }, workingAge)).toBe(
      'SUSPENDED',
    );
    expect(troubleshootingAccount({ ...staleExhausted, state: 'EXPIRED' }, workingAge)).toBe(
      'EXPIRED',
    );
    expect(
      troubleshootingAccount({ ...staleExhausted, state: 'SUSPENDED', expiresAt: now }, workingAge),
    ).toBe('EXPIRED');
    expect(
      troubleshootingAccount({ ...service, expiresAt: now, usageSyncedAt: null }, workingAge),
    ).toBe('EXPIRED');
    expect(troubleshootingAccount({ ...service, trafficUsedBytes: 1n }, workingAge)).toBe(
      'CURRENT_ACCOUNT',
    );
  });

  it('uses known facts across turns and requests a screenshot only for an eligible error', () => {
    const state = { linked: true, needsServiceChoice: false, visionEnabled: true };
    expect(nextTroubleshootingQuestion({ ...state, evidence: {} })).toBe('PLATFORM');
    expect(nextTroubleshootingQuestion({ ...state, evidence: { platform: 'WINDOWS' } })).toBe(
      'APP',
    );
    const evidence = {
      platform: 'WINDOWS',
      clientAppId: '325f0532-7e5f-4453-999d-d1bab35b76a5',
      symptom: 'IMPORT_FAILED',
    } as const;
    expect(nextTroubleshootingQuestion({ ...state, evidence })).toBe('SCREENSHOT');
    expect(nextTroubleshootingQuestion({ ...state, evidence, visionEnabled: false })).toBe(
      'ERROR_TEXT',
    );
    expect(
      nextTroubleshootingQuestion({
        ...state,
        evidence: { ...evidence, evidenceAsked: 'SCREENSHOT' },
      }),
    ).toBeNull();
    expect(nextTroubleshootingQuestion({ ...state, evidence, needsServiceChoice: true })).toBe(
      'CHOOSE_SERVICE',
    );
    expect(nextTroubleshootingQuestion({ ...state, evidence, linked: false })).toBe('LINK_ACCOUNT');
  });

  it('does not accept raw customer transcripts or media in the persistence contract', () => {
    expect(
      supportTroubleshootingEvidenceSchema.safeParse({ transcript: 'synthetic' }).success,
    ).toBe(false);
    expect(
      supportTroubleshootingEvidenceSchema.safeParse({ screenshot: 'synthetic' }).success,
    ).toBe(false);
  });
});
