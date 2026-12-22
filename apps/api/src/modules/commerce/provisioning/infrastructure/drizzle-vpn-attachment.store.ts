import { sql } from 'drizzle-orm';
import type { TenantContext } from '@nexa/contracts';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import type {
  AttachmentPanel,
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

  async lockPanel(
    scope: TenantContext,
    panelId: string,
    tx: TransactionScope,
  ): Promise<AttachmentPanel | null> {
    const result = await tx.tx.execute<{ id: string; provider_type: string; base_url: string }>(sql`
      SELECT id, provider_type, base_url FROM panels
       WHERE tenant_id = ${requireTenantId(scope)} AND id = ${panelId} AND status = 'ACTIVE'
       FOR UPDATE`);
    const row = result.rows[0];
    return row === undefined
      ? null
      : { id: row.id, providerType: row.provider_type, baseUrl: row.base_url };
  }

  /**
   * Whether anybody, in any tenant, already has this account: a live or ended service, a held
   * name, or an imported invoice still waiting for its own review. Existence only.
   */
  async usernameClaimed(
    scope: TenantContext,
    input: { readonly panelId: string; readonly namespaceKey: string; readonly canonical: string },
    tx: TransactionScope,
  ): Promise<boolean> {
    const result = await tx.tx.execute<{ claimed: boolean }>(sql`
      SELECT nexa_service_username_taken(${input.panelId}, ${input.namespaceKey}, ${input.canonical})
          OR EXISTS (SELECT 1 FROM public.nexa_provider_usernames_in_use(
                              ARRAY[${input.canonical}]::text[]) held
                      WHERE held.namespace_key IS NULL OR held.namespace_key = ${input.namespaceKey})
          OR public.nexa_legacy_name_held_anywhere(${input.canonical})
          OR EXISTS (SELECT 1 FROM services
                      WHERE tenant_id = ${requireTenantId(scope)}
                        AND lower(provider_username) = ${input.canonical}
                        AND panel_id = ${input.panelId}) AS claimed`);
    return result.rows[0]?.claimed !== false;
  }

  async insert(
    scope: TenantContext,
    input: VpnAttachmentInsert,
    tx: TransactionScope,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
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
      INSERT INTO services
        (id, tenant_id, customer_id, order_id, panel_id, product_id, state, provider_username,
         subscription_ref, provider_client_id, subscription_url, expires_at,
         traffic_limit_bytes, traffic_used_bytes, usage_synced_at, delivery_state,
         delivered_at, provisioned_at, created_at, updated_at)
      VALUES
        (${input.serviceId}, ${tenantId}, ${input.customerId}, ${input.orderId},
         ${input.panelId}, ${input.productId}, ${s.state}, ${s.providerUsername},
         ${s.subscriptionRef}, ${s.providerClientId}::uuid, ${s.subscriptionUrl},
         ${s.expiresAt}, ${s.trafficLimitBytes}, ${s.trafficUsedBytes}, ${s.usageSyncedAt},
         'DELIVERED', ${input.now}, ${input.now}, ${input.now}, ${input.now})`);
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
