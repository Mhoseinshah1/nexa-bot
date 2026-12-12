import { sql } from 'drizzle-orm';
import { SUPPORT_TICKET_OUTCOME_CLASSES, type SupportTicketOutcomeClass } from '@nexa/contracts';
import type { Executor } from '../../../../infrastructure/persistence/database.js';
import type { SupportAnalyticsFacts } from '../domain/support-analytics.js';

type CohortCount = {
  readonly channel: 'BUSINESS' | 'TICKET';
  readonly outcome: SupportTicketOutcomeClass;
  readonly count: number;
  readonly recorded: string;
  readonly priced: string;
  readonly with_calls: number;
  readonly priced_cost: string;
};

/** Use the scheduled snapshot only when it fully covers the selected historical window. */
export async function readScheduledSupportSessionOutcomes(
  tx: Pick<Executor, 'execute'>,
  tenantId: string,
  start: string,
  end: string,
): Promise<Pick<SupportAnalyticsFacts, 'businessOutcomes' | 'ticketOutcomes'> | null> {
  const [stamp] = (
    await tx.execute<{ at: string }>(sql`
    SELECT observed_at::text AS at
    FROM support_session_outcome_watermarks
    WHERE tenant_id = ${tenantId}::uuid
      AND window_start <= ${start}::timestamptz AND observed_at >= ${end}::timestamptz
      AND observed_at >= transaction_timestamp() - interval '36 hours'
  `)
  ).rows;
  if (stamp === undefined) return null;
  const { rows } = await tx.execute<CohortCount>(sql`
    SELECT channel, outcome, count(*)::int AS count,
           sum(recorded_calls)::text AS recorded, sum(priced_calls)::text AS priced,
           count(*) FILTER (WHERE recorded_calls > 0)::int AS with_calls,
           sum(priced_cost_micros)::text AS priced_cost
    FROM support_session_outcomes
    WHERE tenant_id = ${tenantId}::uuid
      AND opened_at >= ${start}::timestamptz AND opened_at < ${end}::timestamptz
    GROUP BY channel, outcome
  `);
  const cohort = (channel: CohortCount['channel']) => {
    const samples = rows.filter((row) => row.channel === channel);
    const outcomes = new Map(samples.map(({ outcome, count }) => [outcome, count]));
    const counts = SUPPORT_TICKET_OUTCOME_CLASSES.map((outcome) => ({
      outcome,
      count: outcomes.get(outcome) ?? 0,
    }));
    return {
      eligible: samples.reduce((sum, row) => sum + row.count, 0),
      asOf: new Date(stamp.at).toISOString(),
      observationHours: 72 as const,
      counts,
      samples,
    };
  };
  const business = cohort('BUSINESS');
  const { samples: ticketSamples, ...ticketOutcomes } = cohort('TICKET');
  const costOf = (samples: readonly CohortCount[]) => {
    const recordedCalls = samples.reduce((sum, row) => sum + Number(row.recorded), 0);
    const pricedCalls = samples.reduce((sum, row) => sum + Number(row.priced), 0);
    return {
      recordedCalls,
      pricedCalls,
      withCalls: samples.reduce((sum, row) => sum + row.with_calls, 0),
      confirmed: samples.find(({ outcome }) => outcome === 'CONFIRMED_RESOLVED_AI')?.count ?? 0,
      total:
        recordedCalls === 0 || recordedCalls !== pricedCalls
          ? null
          : samples.reduce((sum, row) => sum + BigInt(row.priced_cost), 0n).toString(),
    };
  };
  const businessCost = costOf(business.samples);
  const ticketCost = costOf(ticketSamples);
  return {
    businessOutcomes: {
      eligible: business.eligible,
      asOf: business.asOf,
      observationHours: business.observationHours,
      counts: business.counts,
      recordedCost: {
        recordedCalls: businessCost.recordedCalls,
        pricedCalls: businessCost.pricedCalls,
        sessionsWithRecordedCalls: businessCost.withCalls,
        confirmedAiSessions: businessCost.confirmed,
        totalEstimatedUsdMicros: businessCost.total,
      },
    },
    ticketOutcomes: {
      ...ticketOutcomes,
      recordedCost: {
        recordedCalls: ticketCost.recordedCalls,
        pricedCalls: ticketCost.pricedCalls,
        ticketsWithRecordedCalls: ticketCost.withCalls,
        confirmedAiTickets: ticketCost.confirmed,
        totalEstimatedUsdMicros: ticketCost.total,
      },
    },
  };
}
