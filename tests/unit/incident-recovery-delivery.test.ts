import { describe, expect, it } from 'vitest';
import {
  exclusionOf,
  recoveryDelivery,
  type FollowupCandidate,
} from '../../apps/api/src/modules/control/support-ops/domain/followup-eligibility';
import { tenantArchiveClassOf } from '../../apps/api/src/modules/platform/backup/application/tenant-archive-inventory';

describe('incident recovery delivery across Business, Telegram tickets and RickPanel', () => {
  const now = new Date('2027-01-02T09:00:00Z');
  const gate = { automation: { BUSINESS: true, TICKET: true }, now };
  const waiting: FollowupCandidate = {
    customerId: 'customer',
    threadId: 'thread',
    channel: 'TICKET',
    state: 'WAITING',
    source: 'REPLY',
    delivery: 'DELIVERED',
    blocked: false,
    optedOut: false,
    told: false,
    recoveryDeliveries: [],
    otherIncident: false,
    serviceLive: true,
    threadOpen: true,
    human: false,
    connected: true,
    unanswered: false,
    lastInboundAt: now,
    newestInboundId: 'message',
  };

  it('only retries after all previous attempts definitively failed', () => {
    const attempts = ['FAILED', 'SUPERSEDED', 'DROPPED'];
    expect(recoveryDelivery(attempts)).toBe('FAILED');
    expect(exclusionOf({ ...waiting, recoveryDeliveries: attempts }, gate)).toBeNull();
    expect(exclusionOf({ ...waiting, recoveryDeliveries: attempts, optedOut: true }, gate)).toBe(
      'OPTED_OUT',
    );
    for (const state of ['PENDING', 'SENDING', 'UNKNOWN', 'UNCONFIRMED']) {
      const deliveries = [state, ...attempts];
      expect(recoveryDelivery(deliveries)).toBe(
        state === 'SENDING' || state === 'PENDING' ? 'PENDING' : 'UNKNOWN',
      );
      expect(exclusionOf({ ...waiting, recoveryDeliveries: deliveries }, gate)).toBe(
        'CHANNEL_UNAVAILABLE',
      );
    }
    for (const state of ['SENT', 'DELIVERED']) {
      const deliveries = [state, ...attempts, 'UNKNOWN'];
      expect(recoveryDelivery(deliveries)).toBe('SENT');
      expect(exclusionOf({ ...waiting, recoveryDeliveries: deliveries }, gate)).toBe(
        'ALREADY_TOLD',
      );
    }
  });

  it('archives the original notice, recovery references and matching delivery lanes together', () => {
    for (const table of [
      'incident_customers',
      'incident_recovery_notices',
      'business_outbound_messages',
      'customer_notifications',
      'rickpanel_ticket_messages',
    ]) {
      expect(tenantArchiveClassOf(table), table).toBe('TENANT');
    }
  });
});
