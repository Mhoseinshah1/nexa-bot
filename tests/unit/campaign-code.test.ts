import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_NOTIFICATION_AUTOMATED,
  CUSTOMER_NOTIFICATION_PRECONDITIONS,
  CUSTOMER_NOTIFICATION_QUIET_HOURS,
  RECOVERY_KINDS,
  campaignCodeOf,
  referralTargetFromStartPayload,
} from '@nexa/contracts';
import { RECOVERY_NOTIFICATIONS } from '../../apps/api/src/modules/commerce/growth/application/ports';

describe('campaign links (W11) and recovery messages (W10)', () => {
  it('a campaign code is never a referral, and nothing else is a campaign code', () => {
    expect(campaignCodeOf('cmp-abc123def4')).toBe('abc123def4');
    expect(referralTargetFromStartPayload('cmp-abc123def4')).toBeNull();
    for (const other of [
      null,
      '',
      'cmp-',
      'cmp-ABC123DEF4',
      'cmp-abc',
      'ref-abc123def4',
      'sai-buy',
    ]) {
      expect(campaignCodeOf(other), String(other)).toBeNull();
    }
  });

  it('every recovery message waits out quiet hours, stops with the emergency switch, and is asked again', () => {
    for (const kind of RECOVERY_KINDS) {
      const type = RECOVERY_NOTIFICATIONS[kind];
      expect(CUSTOMER_NOTIFICATION_PRECONDITIONS[type]).toBe(true);
      expect(CUSTOMER_NOTIFICATION_QUIET_HOURS[type]).toBe(true);
      expect(CUSTOMER_NOTIFICATION_AUTOMATED[type]).toBe(true);
    }
  });
});
