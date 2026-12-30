import { sql } from 'drizzle-orm';
import type { TenantContext, VpnAttachRefusal } from '@nexa/contracts';
import {
  legacyCompactionActive,
  lockLegacyImportExclusion,
} from '../../../../infrastructure/persistence/legacy-import-exclusion.js';
import {
  legacyNameHolders,
  settleLegacyInvoice,
} from '../../../../infrastructure/persistence/legacy-name-custody.js';
import { legacyInvoiceLockName } from '../../../platform/legacy-import/application/legacy-import-ports.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import { legacyClaim } from '../domain/legacy-name-claim.js';
import type {
  VpnAttachmentClaim,
  VpnAttachmentInsert,
  VpnAttachmentStore,
} from '../application/vpn-attachment.service.js';

/**
 * The three rows of an attached account, written together. Raw SQL for the reason the legacy
 * adoption's store gives: no ordinary repository may write an order that is PAID at birth or
 * a live service with no provisioning operation. What is valid is still the database's to
 * say — `orders_service_attachment_shape_check`, the purchase-order trigger, the per-panel
 * username index and the namespace index.
 */
@ScopeBound()
export class DrizzleVpnAttachmentStore implements VpnAttachmentStore {
  async lockUsername(
    _scope: TenantContext,
    canonical: string,
    tx: TransactionScope,
  ): Promise<void> {
    // By name alone: the same account can sit behind two panel rows with different hosts.
    await tx.tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`vpn-attach:${canonical}`}, 0))`,
    );
  }

  async activeCustomer(
    scope: TenantContext,
    customerId: string,
    tx: TransactionScope,
  ): Promise<boolean> {
    const result = await tx.tx.execute(sql`
      SELECT id FROM customers
       WHERE tenant_id = ${requireTenantId(scope)} AND id = ${customerId} AND status = 'ACTIVE'
       FOR SHARE`);
    return result.rows.length === 1;
  }

  /**
   * Holds this shop's import, compaction and adoption still for the invoices that name this
   * account. In the adoption's own order, and before the panel's lock, as it takes them.
   */
  async lockLegacy(scope: TenantContext, canonical: string, tx: TransactionScope): Promise<void> {
    const tenantId = requireTenantId(scope);
    if ((await legacyNameHolders(tx.tx, tenantId, canonical)).length === 0) return;
    await lockLegacyImportExclusion(tx.tx, tenantId);
    const keys = (await legacyNameHolders(tx.tx, tenantId, canonical)).map(
      ({ invoiceKey }) => invoiceKey,
    );
    for (const key of [...new Set(keys)].sort()) {
      await tx.tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${legacyInvoiceLockName(tenantId, key)}, 0))`,
      );
    }
  }

  /**
   * Whether anybody, in any tenant, already has this account: a live or ended service, a held
   * name, or an imported invoice. The last is not always a refusal. An invoice of THIS shop that
   * proves the chosen customer owns the account is what the account is attached to.
   */
  async claimOn(
    scope: TenantContext,
    input: {
      readonly panelId: string;
      readonly namespaceKey: string;
      readonly canonical: string;
      readonly customerId: string;
    },
    tx: TransactionScope,
  ): Promise<VpnAttachmentClaim> {
    const tenantId = requireTenantId(scope);
    const { panelId, namespaceKey, canonical } = input;
    const [found] = (
      await tx.tx.execute<{
        attached: boolean;
        ended: boolean;
        held: boolean;
        legacy: boolean;
        elsewhere: boolean;
      }>(sql`
      SELECT EXISTS (SELECT 1 FROM services
                      WHERE tenant_id = ${tenantId} AND lower(provider_username) = ${canonical}
                        AND panel_id = ${panelId} AND state <> 'TERMINATED') AS attached,
             EXISTS (SELECT 1 FROM services
                      WHERE tenant_id = ${tenantId} AND lower(provider_username) = ${canonical}
                        AND panel_id = ${panelId} AND state = 'TERMINATED') AS ended,
             nexa_service_username_taken(${panelId}, ${namespaceKey}, ${canonical})
               OR EXISTS (SELECT 1 FROM public.nexa_provider_usernames_in_use(
                                    ARRAY[${canonical}]::text[]) held
                           WHERE held.namespace_key IS NULL
                              OR held.namespace_key = ${namespaceKey}) AS held,
             public.nexa_legacy_name_held_anywhere(${canonical}) AS legacy,
             public.nexa_legacy_name_held_elsewhere(${canonical}, ${tenantId}) AS elsewhere`)
    ).rows;
    const refused = (reason: VpnAttachRefusal) => ({ kind: 'REFUSED', reason }) as const;
    if (found === undefined) return refused('NAME_HELD');
    if (found.attached) return refused('ALREADY_ATTACHED');
    if (found.held || found.elsewhere) return refused('NAME_HELD');
    if (found.ended) return refused('SERVICE_ENDED');
    if (!found.legacy) return { kind: 'FREE' };
    if (await legacyCompactionActive(tx.tx, tenantId)) return refused('LEGACY_REVIEW');

    const [customer] = (
      await tx.tx.execute<{ telegramUserId: string | null }>(sql`
        SELECT telegram_user_id AS "telegramUserId" FROM customers
         WHERE tenant_id = ${tenantId} AND id = ${input.customerId}`)
    ).rows;
    return legacyClaim(
      await legacyNameHolders(tx.tx, tenantId, canonical),
      customer?.telegramUserId ?? null,
      panelId,
    );
  }

  async insert(
    scope: TenantContext,
    input: VpnAttachmentInsert,
    tx: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    const { legacy } = input;
    const nothing = { amountMinor: '0', currency: input.currency };
    const quote = JSON.stringify({
      productId: input.productId,
      quotedAt: input.now.toISOString(),
      currency: input.currency,
      finalAmount: nothing,
      trace: [
        {
          step: 'BASE_PRICE',
          effect: 'REPLACES',
          ruleId: null,
          ruleLabel: 'service attachment',
          amountBefore: nothing,
          amountAfter: nothing,
        },
      ],
    });
    await tx.tx.execute(sql`
      INSERT INTO orders
        (id, tenant_id, customer_id, state, purpose, origin, product_id, panel_id, line_title,
         line_duration_days, line_traffic_bytes, line_device_limit, line_unit_price_amount,
         line_quantity, subtotal_amount, discount_amount, total_amount, currency, quote,
         confirmed_at, settled_at, created_at, updated_at)
      VALUES
        (${input.orderId}, ${tenantId}, ${input.customerId}, 'PAID', 'NEW_SERVICE',
         'SERVICE_ATTACHMENT', ${input.productId}, ${input.panelId}, ${input.line.title},
         ${input.line.durationDays}, ${input.line.trafficBytes}, ${input.line.deviceLimit}, 0,
         1, 0, 0, 0, ${input.currency}, ${quote}::jsonb,
         ${input.now}, ${input.now}, ${input.now}, ${input.now})`);
    // DELIVERED: whoever uses the account already holds its link; PENDING would send it again.
    const s = input.service;
    await tx.tx.execute(sql`
      -- A live panel account brought into NEXA can predate the rollout.
      -- Only a fresh healthy observation can take it out of quarantine.
      INSERT INTO services
        (id, tenant_id, customer_id, order_id, panel_id, product_id, state, provider_username,
         subscription_ref, provider_client_id, subscription_url, expires_at,
         traffic_limit_bytes, traffic_used_bytes, usage_synced_at, auto_delete_legacy, delivery_state,
         delivered_at, provisioned_at, created_at, updated_at, source, source_ref)
      VALUES
        (${input.serviceId}, ${tenantId}, ${input.customerId}, ${input.orderId},
         ${input.panelId}, ${input.productId}, ${s.state}, ${s.providerUsername},
         ${s.subscriptionRef}, ${s.providerClientId}::uuid, ${s.subscriptionUrl},
         ${s.expiresAt}, ${s.trafficLimitBytes}, ${s.trafficUsedBytes}, ${s.usageSyncedAt}, true,
         'DELIVERED', ${input.now}, ${input.now}, ${input.now}, ${input.now},
         ${legacy === null ? 'NEXA' : 'MIRZA'}, ${legacy === null ? null : `invoice:${legacy.invoiceKey}`})`);
    if (legacy !== null) {
      await settleLegacyInvoice(tx.tx, tenantId, {
        invoiceKey: legacy.invoiceKey,
        serviceId: input.serviceId,
        now: input.now,
      });
    }
    // The name's hold, funded now, exactly as a purchased name after its settlement.
    await tx.tx.execute(sql`
      INSERT INTO service_username_reservations
        (id, tenant_id, namespace_key, username, panel_id, order_id, customer_id, mode,
         funded_at, expires_at, created_at)
      VALUES
        (${input.reservationId}, ${tenantId}, ${input.namespaceKey}, ${input.canonical},
         ${input.panelId}, ${input.orderId}, ${input.customerId}, 'CUSTOM', ${input.now},
         ${input.now}, ${input.now})`);
  }
}
