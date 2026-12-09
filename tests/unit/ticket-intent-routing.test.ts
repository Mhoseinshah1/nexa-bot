import { describe, expect, it } from 'vitest';
import {
  routeTicketReply,
  ticketMayAutoClose,
} from '../../apps/api/src/modules/commerce/tickets/application/ticket-intent-routing';

const now = new Date('2026-12-09T00:00:00Z');
const waiting = {
  enabled: true,
  status: 'WAITING_FOR_CUSTOMER',
  supportAnsweredLast: true,
  intents: ['ACKNOWLEDGEMENT'],
  financial: { state: 'CLEAR' },
  now,
} satisfies Parameters<typeof routeTicketReply>[0];

describe('verified ticket intent routing', () => {
  it('leaves acknowledgement as feedback and explicit resolution as a separate signal', () => {
    expect(routeTicketReply(waiting)).toEqual({
      next: 'WAITING_FOR_CUSTOMER',
      suppressAlert: true,
      signal: 'POSITIVE_FEEDBACK',
      recordsDisagree: false,
    });
    expect(
      routeTicketReply({ ...waiting, intents: ['ACKNOWLEDGEMENT', 'CONFIRMED_RESOLUTION'] }),
    ).toMatchObject({ signal: 'CUSTOMER_CONFIRMED', suppressAlert: true });
    expect(
      routeTicketReply({ ...waiting, intents: ['CONFIRMED_RESOLUTION', 'ACKNOWLEDGEMENT'] }),
    ).toMatchObject({ signal: 'POSITIVE_FEEDBACK', suppressAlert: true });
    expect(
      routeTicketReply({
        ...waiting,
        intents: ['CONFIRMED_RESOLUTION'],
        supportAnsweredLast: false,
      }),
    ).toMatchObject({ signal: null, suppressAlert: false, next: 'WAITING_FOR_SUPPORT' });
  });

  it('honors the original queue if disabled, unsure, or any turn after the support answer is actionable', () => {
    for (const candidate of [
      { ...waiting, enabled: false },
      { ...waiting, supportAnsweredLast: false },
      { ...waiting, intents: ['ACTIONABLE', 'ACKNOWLEDGEMENT'] as const },
      { ...waiting, intents: ['UNCERTAIN', 'CONFIRMED_RESOLUTION'] as const },
      { ...waiting, financial: { state: 'UNKNOWN' as const } },
    ]) {
      expect(routeTicketReply(candidate)).toMatchObject({
        next: 'WAITING_FOR_SUPPORT',
        signal: null,
        suppressAlert: false,
      });
    }
    expect(routeTicketReply({ ...waiting, status: 'CLOSED' })).toMatchObject({
      next: null,
      signal: null,
      suppressAlert: false,
    });
  });

  it('suppresses courtesy with open evidence only for an independently assigned case with a future deadline', () => {
    const financial = {
      state: 'OPEN',
      evidence: ['REFUND_OPEN'],
      nextActionDueAt: new Date(now.getTime() + 1),
    } as const;
    expect(routeTicketReply({ ...waiting, financial })).toMatchObject({
      next: 'WAITING_FOR_CUSTOMER',
      signal: null,
      suppressAlert: true,
    });
    expect(
      routeTicketReply({ ...waiting, financial, intents: ['CONFIRMED_RESOLUTION'] }),
    ).toMatchObject({
      next: 'WAITING_FOR_SUPPORT',
      signal: null,
      suppressAlert: false,
      recordsDisagree: true,
    });
    for (const nextActionDueAt of [null, now]) {
      expect(
        routeTicketReply({ ...waiting, financial: { ...financial, nextActionDueAt } }),
      ).toMatchObject({ next: 'WAITING_FOR_SUPPORT', signal: null, suppressAlert: false });
    }
  });

  it('closes only mature explicitly confirmed native tickets with current clear evidence', () => {
    const base = {
      enabled: true,
      status: 'WAITING_FOR_CUSTOMER',
      nativeTicket: true,
      keepOpen: false,
      pendingHumanWork: false,
      financial: { state: 'CLEAR' },
      signal: 'CUSTOMER_CONFIRMED',
      signalAt: new Date(now.getTime() - 1),
      latestCustomerMessageIsSignal: true,
      cutoff: now,
    } satisfies Parameters<typeof ticketMayAutoClose>[0];
    expect(ticketMayAutoClose(base)).toBe(true);
    for (const candidate of [
      { ...base, keepOpen: true },
      { ...base, nativeTicket: false },
      { ...base, pendingHumanWork: true },
      { ...base, latestCustomerMessageIsSignal: false },
      { ...base, signal: 'POSITIVE_FEEDBACK' as const },
      { ...base, signal: null },
      { ...base, signalAt: new Date(now.getTime() + 1) },
      { ...base, financial: { state: 'UNKNOWN' as const } },
    ]) {
      expect(ticketMayAutoClose(candidate)).toBe(false);
    }
  });
});
