import { expect, it, vi } from 'vitest';
import { readTicketCohort } from '../../apps/api/src/modules/control/support-ai/infrastructure/drizzle-support-ai-ticket.repository';

it('includes every confirmed AI resolution in the cost denominator and every priced call in the numerator', async () => {
  const opened = '2026-10-01T10:00:00Z';
  const asOf = '2026-10-06T10:00:00Z';
  const shared = {
    created_at: opened,
    closed_at: null,
    keep_open: false,
    latest_customer: opened,
    last_admin: null,
    first_admin: null,
    closed_by_support: null,
    financial_open: false,
    confirmed_before_reopen: null,
    accepted_before_reopen: null,
    answering_before_reopen: null,
    close_before_reopen: null,
    verified_praise: null,
    reopened_at: null,
  };
  const rows = [
    {
      ...shared,
      recorded_calls: 0,
      priced_calls: 0,
      estimated_cost_micros: '0',
      last_message_at: '2026-10-01T10:03:00Z',
      resolution_signal: null,
      resolution_signal_at: null,
      accepted_ai: '2026-10-01T10:02:00Z',
      verified_confirmation: '2026-10-01T10:03:00Z',
      active_handoff: null,
    },
    {
      ...shared,
      recorded_calls: 1,
      priced_calls: 1,
      estimated_cost_micros: '17',
      last_message_at: opened,
      resolution_signal: null,
      resolution_signal_at: null,
      accepted_ai: null,
      verified_confirmation: null,
      active_handoff: '2026-10-01T10:04:00Z',
    },
  ];
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ as_of: asOf }] })
    .mockResolvedValueOnce({ rows });
  const result = await readTicketCohort(
    { execute },
    '01900000-0000-7000-8000-000000000001',
    opened,
    asOf,
  );

  expect(result.counts).toContainEqual({ outcome: 'CONFIRMED_RESOLVED_AI', count: 1 });
  expect(result.counts).toContainEqual({ outcome: 'UNRESOLVED', count: 1 });
  expect(result.recordedCost).toEqual({
    recordedCalls: 1,
    pricedCalls: 1,
    ticketsWithRecordedCalls: 1,
    confirmedAiTickets: 1,
    totalEstimatedUsdMicros: '17',
  });
});
