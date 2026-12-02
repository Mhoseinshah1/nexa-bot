import { sql } from 'drizzle-orm';
import type { Executor } from './database.js';

/** Read under the legacy import/review lock, with the approved archive as the account anchor. */
export async function legacyOwnershipClaimantsSettled(
  tx: Executor,
  tenantId: string,
  invoiceKey: string,
  panelId: string,
  canonical?: string,
  telegramUserId?: string,
): Promise<boolean> {
  const result = await tx.execute<{ settled: boolean }>(sql`
    SELECT NOT EXISTS (
      SELECT 1
        FROM legacy_invoice_archive sibling
        LEFT JOIN legacy_service_candidates review
          ON review.tenant_id = sibling.tenant_id AND review.invoice_key = sibling.invoice_key
       WHERE sibling.tenant_id = own.tenant_id
         AND sibling.invoice_key <> own.invoice_key
         AND lower(sibling.username) = lower(own.username)
         AND sibling.live
         AND COALESCE(sibling.status NOT IN ('unpaid', 'Unsuccessful'), false)
         AND NOT EXISTS (
           SELECT 1 FROM legacy_invoice_archive newer
            WHERE newer.tenant_id = sibling.tenant_id AND newer.invoice_key = sibling.invoice_key
              AND newer.revision > sibling.revision
         )
         AND (review.evidence->>'mappedPanelId' IS NULL
              OR review.evidence->>'mappedPanelId' = ${panelId})
         AND (review.review_state IS DISTINCT FROM 'KEPT_AS_HISTORY'
              OR review.archive_id IS DISTINCT FROM sibling.id)
    ) AS settled
      FROM legacy_service_candidates candidate
      JOIN legacy_invoice_archive own
        ON own.tenant_id = candidate.tenant_id AND own.id = candidate.archive_id
     WHERE candidate.tenant_id = ${tenantId} AND candidate.invoice_key = ${invoiceKey}
       AND own.invoice_key = candidate.invoice_key
       AND own.owner_present AND own.key_shape_evidenced AND own.username ~ '^[!-~]+$'
       AND (candidate.evidence->>'mappedPanelId' IS NULL OR
            candidate.evidence->>'mappedPanelId' = ${panelId})
       AND NOT EXISTS (
         SELECT 1 FROM legacy_invoice_archive newer
          WHERE newer.tenant_id = own.tenant_id AND newer.invoice_key = own.invoice_key
            AND newer.revision > own.revision
       )
       ${canonical === undefined ? sql`` : sql`AND lower(own.username) = ${canonical}`}
       ${telegramUserId === undefined ? sql`` : sql`AND own.legacy_user_id = ${telegramUserId}`}
  `);
  return result.rows[0]?.settled === true;
}
