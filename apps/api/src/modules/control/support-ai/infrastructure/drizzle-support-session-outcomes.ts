import { eq, sql } from 'drizzle-orm';
import type { TenantContext } from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  supportSessionOutcomes,
  supportSessionOutcomeWatermarks,
} from '../../../../infrastructure/persistence/schema.js';
import type { CollectSessionOutcomeSamples } from '../domain/support-session-outcome.js';
import { readBusinessCohort } from './support-business-cohort.js';
import { readTicketCohort } from './drizzle-support-ai-ticket.repository.js';

const LOOKBACK_MS = 30 * 86_400_000;

/** The caller supplies one tenant-bound, write-gated transaction. */
export async function refreshSupportSessionOutcomes(
  scope: TenantContext,
  tx: TransactionScope,
): Promise<void> {
  const tenant = scope.tenantId;
  // Defer refreshes until after midnight, and stagger tenants across the first hour.
  const [schedule] = (
    await tx.tx.execute<{
      day: string;
      due: boolean;
      observed_at: string;
    }>(sql`
    SELECT to_char(local.at, 'YYYY-MM-DD') AS day,
           local.at >= date_trunc('day', local.at) +
             mod(get_byte(decode(md5(t.id::text), 'hex'), 0), 60) * interval '1 minute' AS due,
           transaction_timestamp()::text AS observed_at
    FROM tenants t CROSS JOIN LATERAL (
      SELECT transaction_timestamp() AT TIME ZONE t.display_timezone AS at
    ) local
    WHERE t.id = ${tenant} AND t.status = 'ACTIVE'
  `)
  ).rows;
  if (schedule?.due !== true) return;
  const [held] = (
    await tx.tx.execute<{ acquired: boolean }>(sql`
    SELECT pg_try_advisory_xact_lock(hashtextextended(${`support-session-outcomes:${tenant}`}, 0))
      AS acquired
  `)
  ).rows;
  if (held?.acquired !== true) return;
  const [last] = await tx.tx
    .select({ day: supportSessionOutcomeWatermarks.calendarDay })
    .from(supportSessionOutcomeWatermarks)
    .where(eq(supportSessionOutcomeWatermarks.tenantId, tenant));
  if (last !== undefined && last.day >= schedule.day) return;

  const observedAt = new Date(schedule.observed_at);
  const windowStart = new Date(observedAt.getTime() - LOOKBACK_MS);
  const start = windowStart.toISOString();
  const end = observedAt.toISOString();
  // Rebuild this derived window atomically. Deleted or superseded source evidence leaves no
  // stale session row. Cover an empty result with the same transactional watermark.
  await tx.tx.delete(supportSessionOutcomes).where(eq(supportSessionOutcomes.tenantId, tenant));
  const collect: CollectSessionOutcomeSamples = async (rows) => {
    await tx.tx.insert(supportSessionOutcomes).values(
      rows.map(({ reopenedTicketId: _reopenedTicketId, ...row }) => ({
        ...row,
        tenantId: tenant,
      })),
    );
    // Tickets are written first. Only the exact native continuation gets this Business source.
    const crossChannel = rows.flatMap(({ sessionKey, reopenedTicketId }) =>
      reopenedTicketId === undefined ? [] : [sql`(${reopenedTicketId}::text, ${sessionKey}::text)`],
    );
    if (crossChannel.length > 0) {
      await tx.tx.execute(sql`
        UPDATE support_session_outcomes target
        SET reopened_from = relation.source
        FROM (VALUES ${sql.join(crossChannel, sql`, `)}) AS relation (ticket, source)
        WHERE target.tenant_id = ${tenant}::uuid AND target.channel = 'TICKET'
          AND target.session_key = relation.ticket AND target.reopened_from IS NULL
      `);
    }
  };
  await readTicketCohort(tx.tx, tenant, start, end, undefined, collect);
  await readBusinessCohort(tx.tx, tenant, start, end, undefined, collect);
  const watermark = { calendarDay: schedule.day, observedAt, windowStart };
  await tx.tx
    .insert(supportSessionOutcomeWatermarks)
    .values({ tenantId: tenant, ...watermark })
    .onConflictDoUpdate({ target: supportSessionOutcomeWatermarks.tenantId, set: watermark });
}
