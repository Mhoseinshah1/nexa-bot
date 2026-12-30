import { sql } from 'drizzle-orm';
import type { TenantContext } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type {
  AdoptedServiceRecord,
  AdoptionInsert,
  AdoptionPanel,
  LegacyAdoptionStore,
  LegacyAdoptionCommand,
} from '../application/legacy-adoption-ports.js';
import { legacyInvoiceLockName } from '../../../platform/legacy-import/application/legacy-import-ports.js';
import { lockLegacyImportExclusion } from '../../../../infrastructure/persistence/legacy-import-exclusion.js';
import { legacyOwnershipClaimantsSettled } from '../../../../infrastructure/persistence/legacy-ownership-claims.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * Migration P6 — the adoption's storage, in PostgreSQL.
 *
 * Raw SQL for the three inserts, because each writes a row no other repository may: an
 * order that is `PAID` at birth with `origin = LEGACY_ADOPTION`, a service in its live
 * state with no provisioning operation, and a username hold funded at creation. The
 * database's own rules still decide what is valid — `orders_legacy_adoption_shape_check`,
 * `nexa_service_requires_purchase_order`, `services_provisioned_at_check`,
 * `services_usage_synced_check`, `services_delivered_at_check`, the per-panel username and
 * subscription-ref unique indexes and the namespace unique index — so a wrong value here
 * is a refused statement, not a stored one.
 */
@ScopeBound()
export class DrizzleLegacyAdoptionStore implements LegacyAdoptionStore {
  constructor(private readonly db: Database) {}

  async lockReview(scope: TenantContext, tx: TransactionScope): Promise<void> {
    await lockLegacyImportExclusion(tx.tx, requireTenantId(scope));
  }

  async approvalStillValid(
    scope: TenantContext,
    command: LegacyAdoptionCommand,
    tx: TransactionScope,
  ): Promise<boolean> {
    const { approval, match } = command;
    if (approval === undefined || match.kind !== 'ELIGIBLE') return false;
    const tenantId = requireTenantId(scope);
    const result = await tx.tx.execute(sql`
      SELECT 1 FROM legacy_service_candidates
       WHERE tenant_id = ${tenantId} AND id = ${approval.candidateId}
         AND invoice_key = ${command.legacyInvoiceKey} AND version = ${approval.version}
         AND review_state = 'ADOPTING' AND approved_outcome = ${approval.outcome}
         AND invoice_checksum = ${command.sourceChecksum} AND approved_checksum = invoice_checksum
         AND COALESCE(approved_panel_id::text, evidence->>'mappedPanelId') = ${match.panelId}
       FOR NO KEY UPDATE`);
    return (
      result.rows.length === 1 &&
      (approval.outcome !== 'AMBIGUOUS_OWNERSHIP' ||
        (await legacyOwnershipClaimantsSettled(
          tx.tx,
          tenantId,
          command.legacyInvoiceKey,
          match.panelId,
          match.username,
          command.telegramUserId,
        )))
    );
  }

  async activeAdoptionForInvoice(
    scope: TenantContext,
    sourceRef: string,
    telegramUserId: string,
    tx: TransactionScope,
  ): Promise<AdoptedServiceRecord | null> {
    const rows = await tx.tx.execute<{
      serviceId: string;
      orderId: string;
      customerId: string;
      panelId: string;
    }>(sql`
      SELECT s.id AS "serviceId", s.order_id AS "orderId",
             s.customer_id AS "customerId", s.panel_id AS "panelId"
        FROM services s
        JOIN orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id AND o.customer_id = s.customer_id
        JOIN customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
       WHERE s.tenant_id = ${requireTenantId(scope)} AND s.source_ref = ${sourceRef}
         AND o.source_ref = s.source_ref AND o.origin = 'LEGACY_ADOPTION'
         AND s.state <> 'TERMINATED' AND c.telegram_user_id = ${telegramUserId}
       FOR SHARE OF s, o, c`);
    return rows.rows[0] ?? null;
  }

  async supersedeEndedInvoice(
    scope: TenantContext,
    key: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const from = `invoice:${key}`;
    const to = `invoice-superseded:${key}`;
    const pair = await tx.tx.execute<{ service_id: string; order_id: string }>(sql`
      SELECT s.id AS service_id, o.id AS order_id
        FROM services s
        JOIN orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id AND o.customer_id = s.customer_id
       WHERE s.tenant_id = ${tenantId} AND s.source_ref = ${from} AND o.source_ref = ${from}
         AND s.state = 'TERMINATED' AND s.source = 'MIRZA' AND o.origin = 'LEGACY_HISTORY'
         AND NOT EXISTS (SELECT 1 FROM services extra WHERE extra.tenant_id = s.tenant_id
           AND extra.source_ref = s.source_ref AND extra.id <> s.id)
         AND NOT EXISTS (SELECT 1 FROM orders extra WHERE extra.tenant_id = o.tenant_id
           AND extra.source_ref = o.source_ref AND extra.id <> o.id)
       FOR NO KEY UPDATE OF s, o`);
    if (pair.rows.length !== 1) return false;
    const row = pair.rows[0]!;
    const service = await tx.tx.execute(sql`UPDATE services SET source_ref = ${to}
      WHERE tenant_id = ${tenantId} AND id = ${row.service_id} AND source_ref = ${from}
        AND state = 'TERMINATED' AND source = 'MIRZA'`);
    const order = await tx.tx.execute(sql`UPDATE orders SET source_ref = ${to}
      WHERE tenant_id = ${tenantId} AND id = ${row.order_id} AND source_ref = ${from}
        AND origin = 'LEGACY_HISTORY'`);
    if (service.rowCount !== 1 || order.rowCount !== 1)
      throw new Error('Locked legacy history pair changed');
    return true;
  }

  /**
   * A transaction-scoped advisory lock on `(tenant, invoice key)`, the `legacy-shape:` form
   * (`hashtextextended` of a namespaced string). Taken FIRST in the adoption transaction and
   * never together with another advisory lock, so it adds no edge to any lock order.
   */
  async lockInvoice(
    scope: TenantContext,
    legacyInvoiceKey: string,
    tx: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await tx.tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${legacyInvoiceLockName(tenantId, legacyInvoiceKey)}, 0))`,
    );
  }

  /**
   * Mirza PR5: whether a person kept this invoice's service candidate as history. Read under
   * the invoice lock, which every operator decision on the candidate also takes first.
   */
  async keptAsHistory(
    scope: TenantContext,
    legacyInvoiceKey: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await tx.tx.execute<{ held: boolean }>(
      sql`SELECT review_state = 'KEPT_AS_HISTORY' AS held FROM legacy_service_candidates
          WHERE tenant_id = ${tenantId} AND invoice_key = ${legacyInvoiceKey}`,
    );
    return rows.rows[0]?.held === true;
  }

  async findCustomerByTelegramId(
    scope: TenantContext,
    telegramUserId: string,
    tx: TransactionScope,
  ): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const result = await tx.tx.execute(sql`
      SELECT id FROM customers
       WHERE tenant_id = ${tenantId} AND telegram_user_id = ${telegramUserId}
       LIMIT 1 FOR SHARE`);
    const row = (result.rows as { id: string }[])[0];
    return row?.id ?? null;
  }

  async lockPanel(
    scope: TenantContext,
    panelId: string,
    tx: TransactionScope,
  ): Promise<AdoptionPanel | null> {
    const tenantId = requireTenantId(scope);
    const result = await tx.tx.execute(sql`
      SELECT id, provider_type, base_url FROM panels
       WHERE tenant_id = ${tenantId} AND id = ${panelId}
       FOR UPDATE`);
    const row = (result.rows as { id: string; provider_type: string; base_url: string }[])[0];
    return row === undefined
      ? null
      : { id: row.id, providerType: row.provider_type, baseUrl: row.base_url };
  }

  async shapeIdForProduct(
    scope: TenantContext,
    productId: string,
    tx: TransactionScope,
  ): Promise<string | null> {
    const tenantId = requireTenantId(scope);
    const result = await tx.tx.execute(sql`
      SELECT id FROM legacy_product_shapes
       WHERE tenant_id = ${tenantId} AND product_id = ${productId}
       LIMIT 1`);
    const row = (result.rows as { id: string }[])[0];
    return row?.id ?? null;
  }

  /**
   * Any NON-TERMINATED service on the panel whose name folds to the candidate — any tenant
   * (`services_panel_provider_username_key` is per panel, not per tenant) — or any hold of the
   * lowercase name in the namespace, which is the host's and not the tenant's. A TERMINATED
   * row no longer holds its spelling: the index is partial, the Mirza import records ended
   * services under names a live account may since have taken, and a name that stayed
   * "taken" by an ended row would refuse a live adoption of the very account it describes.
   */
  async usernameTaken(
    _scope: TenantContext,
    input: { readonly panelId: string; readonly namespaceKey: string; readonly canonical: string },
    tx: TransactionScope,
  ): Promise<boolean> {
    // Through `nexa_service_username_taken` (0317): the question is across tenants, asked
    // inside this tenant's transaction, where row-level security would hide every other
    // tenant's service and hold (ADR-0037). The function answers existence and no more.
    const result = await tx.tx.execute(sql`
      SELECT nexa_service_username_taken(${input.panelId}, ${input.namespaceKey},
                                         ${input.canonical}) AS taken`);
    return (result.rows as { taken: boolean }[])[0]?.taken === true;
  }

  async invoiceCarried(
    scope: TenantContext,
    sourceRef: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const result = await tx.tx.execute(sql`
      SELECT EXISTS (SELECT 1 FROM orders WHERE tenant_id = ${tenantId} AND source_ref = ${sourceRef})
          OR EXISTS (SELECT 1 FROM services WHERE tenant_id = ${tenantId} AND source_ref = ${sourceRef})
             AS carried`);
    return (result.rows as { carried: boolean }[])[0]?.carried === true;
  }

  async insertAdoption(
    scope: TenantContext,
    input: AdoptionInsert,
    tx: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const quote = JSON.stringify({
      productId: input.productId,
      quotedAt: input.settledAt.toISOString(),
      currency: input.currency,
      finalAmount: { amountMinor: '0', currency: input.currency },
      trace: [
        {
          step: 'BASE_PRICE',
          effect: 'REPLACES',
          ruleId: null,
          ruleLabel: 'legacy adoption',
          amountBefore: { amountMinor: '0', currency: input.currency },
          amountAfter: { amountMinor: '0', currency: input.currency },
        },
      ],
    });
    /*
     * The order: NEW_SERVICE + LEGACY_ADOPTION, PAID at birth, every amount zero, no code,
     * no deadline, no category snapshot (null = unknown, never invented). The line is the
     * resolved product's specification at unit price 0 — never the legacy price.
     */
    await tx.tx.execute(sql`
      INSERT INTO orders
        (id, tenant_id, customer_id, state, purpose, origin, product_id, panel_id, line_title,
         line_duration_days, line_traffic_bytes, line_device_limit, line_unit_price_amount,
         line_quantity, subtotal_amount, discount_amount, total_amount, currency, quote,
         confirmed_at, settled_at, created_at, updated_at, source, source_ref)
      VALUES
        (${input.orderId}, ${tenantId}, ${input.customerId}, 'PAID', 'NEW_SERVICE',
         'LEGACY_ADOPTION', ${input.productId}, ${input.panelId}, ${input.line.title},
         ${input.line.durationDays}, ${input.line.trafficBytes}, ${input.line.deviceLimit}, 0,
         1, 0, 0, 0, ${input.currency}, ${quote}::jsonb,
         ${input.settledAt}, ${input.settledAt}, ${input.now}, ${input.now},
         'MIRZA', ${input.sourceRef})`);
    /*
     * The service, live: provisioned and delivered at adoption (the customer already holds
     * the account and its link), usage measured at `observedAt`. No operation is written —
     * an adopted service is never on a CREATE path (C3 constraint 5).
     */
    const s = input.service;
    await tx.tx.execute(sql`
      -- A live panel account brought into NEXA can predate the rollout.
      -- Only a fresh healthy observation can take it out of quarantine.
      INSERT INTO services
        (id, tenant_id, customer_id, order_id, panel_id, product_id, state, provider_username,
         subscription_ref, provider_client_id, subscription_url, expires_at,
         traffic_limit_bytes, traffic_used_bytes, usage_synced_at, auto_delete_legacy, delivery_state,
         delivered_at, provisioned_at, created_at, updated_at, source, source_ref, customer_note)
      VALUES
        (${input.serviceId}, ${tenantId}, ${input.customerId}, ${input.orderId},
         ${input.panelId}, ${input.productId}, ${s.state}, ${s.providerUsername},
         ${s.subscriptionRef}, ${s.providerClientId}::uuid, ${s.subscriptionUrl},
         ${s.expiresAt}, ${s.trafficLimitBytes}, ${s.trafficUsedBytes}, ${s.usageSyncedAt}, true,
         'DELIVERED', ${input.now}, ${input.now}, ${input.now}, ${input.now},
         'MIRZA', ${input.sourceRef}, ${s.customerNote ?? null})`);
    /*
     * The name's hold in the panel's namespace, funded now: it is never reapable, exactly as
     * a purchased name after settlement. `expires_at` is required and meaningless once
     * funded; it is set to the adoption time.
     */
    await tx.tx.execute(sql`
      INSERT INTO service_username_reservations
        (id, tenant_id, namespace_key, username, panel_id, order_id, customer_id, mode,
         funded_at, expires_at, created_at)
      VALUES
        (${input.reservationId}, ${tenantId}, ${input.reservation.namespaceKey},
         ${input.reservation.username}, ${input.panelId}, ${input.orderId}, ${input.customerId},
         'CUSTOM', ${input.now}, ${input.now}, ${input.now})`);
  }
}
