import { sql } from 'drizzle-orm';
import type { LegacyServiceReviewState } from '@nexa/contracts';
import type { Executor } from './database.js';

/** One archived invoice of a shop that holds an account's name. */
export interface LegacyNameHolder {
  readonly invoiceKey: string;
  readonly archiveId: string;
  readonly checksum: string;
  /** The legacy `id_user`: a Telegram id. */
  readonly ownerId: string | null;
  readonly live: boolean;
  /** Its owner is a user of the same import, its key has the known shape, and it is no test. */
  readonly proven: boolean;
  /** Null when the import made no service candidate of it. */
  readonly reviewState: LegacyServiceReviewState | null;
  readonly mappedPanelId: string | null;
}

/**
 * The invoices of ONE shop that `nexa_legacy_name_held_anywhere` holds this name for: whose they
 * are and where they stand, and nothing about what they cost. Beside `legacy-ownership-claims`,
 * so that no commerce module reads the archive itself.
 */
export async function legacyNameHolders(
  db: Executor,
  tenantId: string,
  canonical: string,
): Promise<readonly LegacyNameHolder[]> {
  const result = await db.execute<{
    invoiceKey: string;
    archiveId: string;
    checksum: string;
    ownerId: string | null;
    live: boolean;
    proven: boolean;
    reviewState: LegacyNameHolder['reviewState'];
    mappedPanelId: string | null;
  }>(sql`
    SELECT a.invoice_key AS "invoiceKey", a.id AS "archiveId", a.archive_checksum AS checksum,
           a.legacy_user_id AS "ownerId", a.live,
           (a.owner_present AND a.key_shape_evidenced AND a.is_test IS NOT TRUE) AS proven,
           CASE WHEN c.review_state = 'KEPT_AS_HISTORY' AND c.archive_id IS DISTINCT FROM a.id
                THEN 'OPEN' ELSE c.review_state END AS "reviewState",
           COALESCE(c.evidence->>'mappedPanelId', (
             SELECT binding->>'panelId'
               FROM legacy_nxpkg_imports i
              CROSS JOIN LATERAL jsonb_array_elements(
                CASE jsonb_typeof(i.panel_bindings) WHEN 'array' THEN i.panel_bindings
                     ELSE '[]'::jsonb END) binding
              WHERE i.tenant_id = a.tenant_id AND binding->>'codePanel' = a.panel_code
                AND i.status IN ('COMPLETED', 'COMPLETED_WITH_DISCREPANCY', 'ADOPT_DONE')
              ORDER BY i.finished_at DESC NULLS LAST, i.id DESC LIMIT 1
           )) AS "mappedPanelId"
      FROM legacy_invoice_archive a
      LEFT JOIN legacy_service_candidates c
        ON c.tenant_id = a.tenant_id AND c.invoice_key = a.invoice_key
     WHERE a.tenant_id = ${tenantId} AND lower(a.username) = ${canonical}
       AND a.status NOT IN ('unpaid', 'Unsuccessful')
       AND NOT EXISTS (SELECT 1 FROM legacy_invoice_archive newer
                        WHERE newer.tenant_id = a.tenant_id
                          AND newer.invoice_key = a.invoice_key AND newer.revision > a.revision)
       AND NOT EXISTS (SELECT 1 FROM services s
                        WHERE s.tenant_id = a.tenant_id
                          AND s.source_ref = 'invoice:' || a.invoice_key
                          AND s.state <> 'TERMINATED')
     ORDER BY a.invoice_key`);
  return result.rows;
}

/** An existing account was attached for this invoice: the import has nothing left to do with it. */
export async function settleLegacyInvoice(
  db: Executor,
  tenantId: string,
  settled: { readonly invoiceKey: string; readonly serviceId: string; readonly now: Date },
): Promise<void> {
  // The review queue's row of that invoice, answered: nobody is asked to adopt it again.
  await db.execute(sql`
    UPDATE legacy_service_candidates
       SET outcome = 'ALREADY_ADOPTED', blocker = NULL, service_id = ${settled.serviceId},
           review_state = 'ADOPTED', approved_panel_id = NULL, approved_checksum = NULL,
           approved_outcome = NULL, last_approval_refusal = NULL, version = version + 1,
           updated_at = ${settled.now}
     WHERE tenant_id = ${tenantId} AND invoice_key = ${settled.invoiceKey}`);
  // And the import's own map, which is what a later run of it reads first.
  await db.execute(sql`
    UPDATE legacy_import_map
       SET status = 'IMPORTED', reason_code = NULL, entity_type = 'SERVICE',
           entity_id = ${settled.serviceId}, review_state = NULL, review_resolution_code = NULL,
           reviewed_at = NULL, reviewed_by_actor_type = NULL, reviewed_by_actor_id = NULL,
           updated_at = ${settled.now}
     WHERE tenant_id = ${tenantId} AND legacy_table = 'invoice'
       AND legacy_id = ${settled.invoiceKey} AND status <> 'IMPORTED'`);
}
