import { describe, expect, it } from 'vitest';
import { supportTroubleshootingEvidenceSchema } from '@nexa/contracts';
import {
  nextTroubleshootingQuestion,
  observeTroubleshootingTurn,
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

  it('retains earlier platform and app facts while deriving a later verified error reference', () => {
    const client = { id: '325f0532-7e5f-4453-999d-d1bab35b76a5', displayName: 'Sing-box' };
    const input = {
      clientApps: [client],
      approvedArticles: [
        {
          id: '75553f28-c752-476b-bbf0-01bb5e17e71b',
          revision: 2,
          title: 'Import failure',
          body: 'Reviewed help',
          tags: [],
          portableMetadata: { errorSignatures: ['ERR_42'], automation: 'HUMAN_REVIEW' },
        },
      ],
    } satisfies Pick<
      Parameters<typeof observeTroubleshootingTurn>[1],
      'clientApps' | 'approvedArticles'
    >;
    const first = observeTroubleshootingTurn(
      {},
      {
        ...input,
        latestCustomerText: 'روی اندروید از Sing-box استفاده می‌کنم',
      },
    );
    expect(first).toEqual({ platform: 'ANDROID', clientAppId: client.id });
    const later = observeTroubleshootingTurn(first, {
      ...input,
      latestCustomerText: 'روی وای‌فای وارد نمیشه و خطای ERR_۴۲ میده',
    });
    expect(later).toEqual({
      ...first,
      network: 'WIFI',
      symptom: 'IMPORT_FAILED',
      errorReferences: [{ articleId: input.approvedArticles[0]!.id, ordinal: 0, revision: 2 }],
    });
    expect(supportTroubleshootingEvidenceSchema.parse(later)).toEqual(later);
    expect(JSON.stringify(later)).not.toContain('ERR_');
  });

  it('leaves ambiguous or negated observations alone and clears an app on a platform change', () => {
    const prior = {
      platform: 'ANDROID',
      clientAppId: '325f0532-7e5f-4453-999d-d1bab35b76a5',
      network: 'WIFI',
      symptom: 'IMPORT_FAILED',
      evidenceAsked: 'SCREENSHOT',
    } as const;
    const input = {
      clientApps: [{ id: '75553f28-c752-476b-bbf0-01bb5e17e71b', displayName: 'Sing-box' }],
      approvedArticles: [],
    };
    for (const latestCustomerText of [
      'android or ios',
      'not windows',
      'نه، ویندوز استفاده نمی‌کنم.',
      'برای اندروید هم هست؟',
      '«اندروید»',
      'it is not very slow',
      'Do you support Sing-box?',
      'یه سؤال دیگه دارم',
    ]) {
      expect(observeTroubleshootingTurn(prior, { ...input, latestCustomerText })).toEqual(prior);
    }
    expect(
      observeTroubleshootingTurn(prior, { ...input, latestCustomerText: 'الان روی ویندوز هستم' }),
    ).toEqual({ platform: 'WINDOWS' });
    expect(
      observeTroubleshootingTurn(prior, { ...input, latestCustomerText: 'مرسی بازم قطع میشه' }),
    ).toMatchObject({ platform: 'ANDROID', symptom: 'DISCONNECTS' });
  });

  it('attributes a stated result only to a prior unresolved step and keeps a question open', () => {
    const step = {
      articleId: '75553f28-c752-476b-bbf0-01bb5e17e71b',
      revision: 1,
      number: 1,
      author: 'STAFF',
      result: 'UNKNOWN',
      recordedAt: now.toISOString(),
    } as const;
    const prior = { steps: [step] };
    const latestCustomerText = 'الان درست شد';
    const input = {
      latestCustomerText,
      clientApps: [],
      approvedArticles: [],
      customerAt: new Date(now.getTime() + 1),
      expectedStep: step,
    };
    expect(observeTroubleshootingTurn(prior, input).steps?.[0]?.result).toBe('WORKED');
    expect(
      observeTroubleshootingTurn(prior, { ...input, latestCustomerText: 'هنوز وصل نمیشه' })
        .steps?.[0]?.result,
    ).toBe('FAILED');
    for (const text of ['شد؟', 'رسید', 'ممنون ازتون']) {
      expect(observeTroubleshootingTurn(prior, { ...input, latestCustomerText: text })).toEqual(
        prior,
      );
    }
    expect(observeTroubleshootingTurn(prior, { ...input, customerAt: now })).toEqual(prior);
    const { expectedStep, ...unproven } = input;
    expect(observeTroubleshootingTurn(prior, unproven)).toEqual(prior);
    expect(
      observeTroubleshootingTurn(prior, {
        ...input,
        expectedStep: { ...expectedStep, number: 2 },
      }),
    ).toEqual(prior);
  });
});
