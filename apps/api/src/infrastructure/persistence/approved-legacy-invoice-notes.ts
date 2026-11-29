import { sql } from 'drizzle-orm';
import type { Executor } from './database.js';

/**
 * The caller's keys come from the approved v1 source, whose digest includes invoice keys
 * and owners. A completed archive promotes the latest revision only when its facts
 * change. Read at the approved run's boundary to keep the revision for unchanged rows
 * and exclude later revisions, including a later change or removal of the note.
 */
export async function readApprovedLegacyInvoiceNotes(
  db: Executor,
  tenantId: string,
  sourceFingerprint: string,
  archiveFingerprint: string,
  keys: readonly string[],
): Promise<Map<string, { owner: string; note: string }>> {
  const notes = new Map<string, { owner: string; note: string }>();
  if (keys.length === 0) return notes;

  const result = await db.execute<{
    invoice_key: string;
    owner_present: boolean;
    legacy_user_id: string | null;
    note: string | null;
  }>(sql`
    WITH approved AS (
      SELECT id, started_at
        FROM legacy_invoice_archive_runs
       WHERE tenant_id = ${tenantId}
         AND source_fingerprint = ${sourceFingerprint}
         AND read_set_fingerprint = ${archiveFingerprint}
         AND state = 'COMPLETED'
       ORDER BY started_at DESC, id DESC
       LIMIT 1
    )
    SELECT invoices.invoice_key, revision.*
      FROM unnest(${sql.param([...keys])}::text[]) AS invoices(invoice_key)
      CROSS JOIN approved
      JOIN LATERAL (
        SELECT a.owner_present, a.legacy_user_id, a.raw_row->>'note' AS note
          FROM legacy_invoice_archive a
          JOIN legacy_invoice_archive_runs r ON r.tenant_id = a.tenant_id AND r.id = a.run_id
         WHERE a.tenant_id = ${tenantId}
           AND a.invoice_key = invoices.invoice_key
           AND r.state = 'COMPLETED'
           AND (r.id = approved.id OR (
             r.finished_at <= approved.started_at
             AND (r.started_at, r.id) < (approved.started_at, approved.id)
           ))
         ORDER BY a.revision DESC
         LIMIT 1
      ) revision ON true`);
  for (const row of result.rows) {
    if (row.owner_present && row.legacy_user_id !== null && row.note !== null) {
      notes.set(row.invoice_key, { owner: row.legacy_user_id, note: row.note });
    }
  }
  return notes;
}
