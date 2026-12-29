import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import {
  FUNNEL_STAGES,
  GROWTH_NOT_CONFIGURED,
  RECOVERY_KINDS,
  SALE_ORDER_ORIGINS,
  SALE_ORDER_PURPOSES,
  salesChannelSchema,
  type BotInstanceId,
  type CurrencyCode,
  type FunnelStage,
  type GrowthSettings,
  type GrowthSurface,
  type ObservedFunnelStage,
  type RecoveryKind,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  botInstances,
  campaignLinks,
  growthSettings,
  purchaseRecoveryRules,
} from '../../../../infrastructure/persistence/schema.js';
import {
  requireTenantId,
  scopeRef,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  RECOVERY_NOTIFICATIONS,
  type CampaignFigures,
  type CampaignLinkRecord,
  type GrowthRepository,
  type RecoveryLookup,
} from '../application/ports.js';

const list = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );
const SALE_ORIGINS = list(SALE_ORDER_ORIGINS);
const SOLD = list([...SALE_ORDER_PURPOSES, 'DIGITAL_PRODUCT']);
/** A purchase from the shop window. A renewal or an add-on has no product view before it. */
const SHOP = list(['NEW_SERVICE', 'CUSTOM_SERVICE', 'DIGITAL_PRODUCT']);
const RECOVERY_KIND_LIST = list(Object.values(RECOVERY_NOTIFICATIONS));

/** The moment a kind became true, and the state its order has to be in still. */
const RECOVERY: Readonly<Record<RecoveryKind, { readonly at: SQL; readonly holds: SQL }>> = {
  // A plan was chosen, which makes a draft, and it was never confirmed.
  SELECTION: {
    at: sql`o.created_at`,
    holds: sql`o.confirmed_at IS NULL AND o.state IN ('DRAFT', 'EXPIRED')`,
  },
  CHECKOUT: {
    at: sql`o.confirmed_at`,
    holds: sql`o.state = 'AWAITING_PAYMENT' AND o.total_amount > 0`,
  },
  EXPIRED: {
    at: sql`o.expires_at`,
    holds: sql`o.state = 'EXPIRED' AND o.confirmed_at IS NOT NULL`,
  },
  INACTIVE: { at: sql`o.settled_at`, holds: sql`o.settled_at IS NOT NULL` },
};

@ScopeBound()
export class DrizzleGrowthRepository implements GrowthRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: TransactionScope): Executor {
    return tx?.tx ?? this.db;
  }

  async settings(scope: TenantContext, tx?: TransactionScope): Promise<GrowthSettings> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select()
      .from(growthSettings)
      .where(eq(growthSettings.tenantId, tenantId));
    if (row === undefined) return GROWTH_NOT_CONFIGURED;
    const rules = await this.exec(tx)
      .select()
      .from(purchaseRecoveryRules)
      .where(eq(purchaseRecoveryRules.tenantId, tenantId));
    return {
      retentionDays: row.retentionDays,
      funnelEnabled: row.funnelSince !== null,
      attributionEnabled: row.attributionSince !== null,
      attributionWindowHours: row.attributionWindowHours,
      recoveryEnabled: row.recoveryEnabled,
      recoveryMaxMessages: row.recoveryMaxMessages,
      recoveryPerDays: row.recoveryPerDays,
      rules: RECOVERY_KINDS.flatMap((kind) =>
        rules
          .filter((rule) => rule.kind === kind)
          .map(
            ({ enabled, delayMinutes, windowMinutes, digitalBot, digitalMiniApp, digitalWeb }) => ({
              ...(digitalBot ? { digitalBot: true } : {}),
              ...(digitalMiniApp ? { digitalMiniApp: true } : {}),
              ...(digitalWeb ? { digitalWeb: true } : {}),
              kind,
              enabled,
              delayMinutes,
              windowMinutes,
            }),
          ),
      ),
      version: row.version,
      funnelCollectingSince: row.funnelSince?.toISOString() ?? null,
      attributionCollectingSince: row.attributionSince?.toISOString() ?? null,
    };
  }

  async saveSettings(
    scope: TenantContext,
    settings: GrowthSettings,
    expected: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const instant = (at: string | null) => (at === null ? null : new Date(at));
    const values = {
      retentionDays: settings.retentionDays,
      funnelSince: instant(settings.funnelCollectingSince),
      attributionSince: instant(settings.attributionCollectingSince),
      attributionWindowHours: settings.attributionWindowHours,
      recoveryEnabled: settings.recoveryEnabled,
      recoveryMaxMessages: settings.recoveryMaxMessages,
      recoveryPerDays: settings.recoveryPerDays,
      version: settings.version,
      updatedAt: now,
    };
    const written =
      expected === 0
        ? await this.exec(tx)
            .insert(growthSettings)
            .values({ tenantId, ...values })
            .onConflictDoNothing()
            .returning({ version: growthSettings.version })
        : await this.exec(tx)
            .update(growthSettings)
            .set(values)
            .where(and(eq(growthSettings.tenantId, tenantId), eq(growthSettings.version, expected)))
            .returning({ version: growthSettings.version });
    if (written.length === 0) return false;
    await this.exec(tx)
      .delete(purchaseRecoveryRules)
      .where(eq(purchaseRecoveryRules.tenantId, tenantId));
    if (settings.rules.length > 0) {
      await this.exec(tx)
        .insert(purchaseRecoveryRules)
        .values(settings.rules.map((rule) => ({ tenantId, ...rule })));
    }
    return true;
  }

  async links(scope: TenantContext, tx?: TransactionScope): Promise<CampaignLinkRecord[]> {
    return this.exec(tx)
      .select({
        id: campaignLinks.id,
        botInstanceId: campaignLinks.botInstanceId,
        code: campaignLinks.code,
        name: campaignLinks.name,
        active: campaignLinks.active,
        createdAt: campaignLinks.createdAt,
        botUsername: botInstances.username,
      })
      .from(campaignLinks)
      .innerJoin(
        botInstances,
        and(
          eq(botInstances.tenantId, campaignLinks.tenantId),
          eq(botInstances.id, campaignLinks.botInstanceId),
        ),
      )
      .where(eq(campaignLinks.tenantId, requireTenantId(scope)))
      .orderBy(desc(campaignLinks.createdAt), asc(campaignLinks.id));
  }

  async insertLink(
    scope: TenantContext,
    { adminId, ...link }: Omit<CampaignLinkRecord, 'botUsername'> & { readonly adminId: string },
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx)
      .insert(campaignLinks)
      .values({ tenantId: requireTenantId(scope), createdByAdminId: adminId, ...link });
  }

  async setLinkActive(scope: TenantContext, id: string, active: boolean, tx: TransactionScope) {
    await this.exec(tx)
      .update(campaignLinks)
      .set({ active })
      .where(and(eq(campaignLinks.tenantId, requireTenantId(scope)), eq(campaignLinks.id, id)));
  }

  async botExists(scope: TenantContext, id: string, tx: TransactionScope): Promise<boolean> {
    const rows = await this.exec(tx)
      .select({ id: botInstances.id })
      .from(botInstances)
      .where(and(eq(botInstances.tenantId, requireTenantId(scope)), eq(botInstances.id, id)));
    return rows.length === 1;
  }

  async selectDigital(
    scope: TenantContext,
    customerId: UserId,
    variantId: string,
    revision: number,
    at: Date,
  ) {
    if (!scope.botInstanceId) return;
    await this.db.execute(sql`
      INSERT INTO digital_recovery_selections
        (tenant_id,customer_id,bot_instance_id,variant_id,revision,selected_at,expires_at)
      SELECT c.tenant_id,c.id,c.first_bot_instance_id,v.id,v.revision,
        ${at}::timestamptz,${at}::timestamptz + make_interval(mins => r.delay_minutes+r.window_minutes)
      FROM customers c
      JOIN growth_settings s ON s.tenant_id=c.tenant_id AND s.recovery_enabled
      JOIN purchase_recovery_rules r ON r.tenant_id=c.tenant_id AND r.kind='SELECTION' AND r.digital_bot
      JOIN dp_variants v ON v.tenant_id=c.tenant_id AND v.id=${variantId} AND v.revision=${revision}
      WHERE c.tenant_id=${requireTenantId(scope)} AND c.id=${customerId} AND c.status='ACTIVE'
        AND c.marketing_opt_out_at IS NULL AND c.first_bot_instance_id=${scope.botInstanceId}
        AND v.status='PUBLISHED' AND v.publishable
      ON CONFLICT (tenant_id,customer_id) DO UPDATE SET id=excluded.id,variant_id=excluded.variant_id,
        revision=excluded.revision,bot_instance_id=excluded.bot_instance_id,
        selected_at=excluded.selected_at,expires_at=excluded.expires_at
      WHERE digital_recovery_selections.selected_at < excluded.selected_at`);
  }

  async observe(
    scope: TenantContext,
    customerId: UserId,
    stage: ObservedFunnelStage,
    surface: GrowthSurface,
    now: Date,
  ): Promise<void> {
    await this.db.execute(sql`
      INSERT INTO funnel_observations (tenant_id, customer_id, stage, surface, day, observed_at)
      SELECT s.tenant_id, ${customerId}::uuid, ${stage}, ${surface},
             (${now}::timestamptz AT TIME ZONE 'UTC')::date, ${now}::timestamptz
        FROM growth_settings s
       WHERE s.tenant_id = ${requireTenantId(scope)} AND s.funnel_since IS NOT NULL
      ON CONFLICT DO NOTHING`);
  }

  async touch(
    scope: TenantContext,
    input: {
      readonly customerId: UserId;
      readonly botInstanceId: string;
      readonly code: string;
      readonly surface: GrowthSurface;
      readonly eventKey: string;
    },
    now: Date,
  ): Promise<void> {
    // Customer intake durably records this update or verified launch in the TELEGRAM
    // namespace. Use that original timestamp at database precision on every delivery.
    const tenantId = requireTenantId(scope);
    await this.db.execute(sql`
      INSERT INTO campaign_touches (tenant_id, customer_id, link_id, surface, touched_at)
      SELECT l.tenant_id, ${input.customerId}::uuid, l.id, ${input.surface}, intake.created_at
        FROM campaign_links l
        JOIN growth_settings s ON s.tenant_id = l.tenant_id
        JOIN request_idempotency intake
          ON intake.scope_ref = ${scopeRef(scope, 'TELEGRAM')}
         AND intake.key = ${input.eventKey}
         AND intake.result ->> 'customerId' = ${input.customerId}
       WHERE l.tenant_id = ${tenantId}
         AND l.code = ${input.code} AND l.active AND l.bot_instance_id = ${input.botInstanceId}
         AND intake.created_at >= s.attribution_since
         AND intake.created_at >= l.created_at
         AND intake.created_at >= ${now}::timestamptz - make_interval(days => s.retention_days)
      ON CONFLICT DO NOTHING`);
  }

  async attribute(
    scope: TenantContext,
    orderId: string,
    now: Date,
    tx: TransactionScope,
  ): Promise<void> {
    await this.exec(tx).execute(sql`
      INSERT INTO order_attributions
        (tenant_id, order_id, link_id, touched_at, window_hours, attributed_at)
      SELECT o.tenant_id, o.id, t.link_id, t.touched_at, s.attribution_window_hours,
             ${now}::timestamptz
        FROM orders o
        JOIN growth_settings s ON s.tenant_id = o.tenant_id AND s.attribution_since IS NOT NULL
        JOIN LATERAL (
          SELECT link_id, touched_at FROM campaign_touches
           WHERE tenant_id = o.tenant_id AND customer_id = o.customer_id
             AND touched_at <= o.created_at
             AND touched_at > o.created_at - make_interval(hours => s.attribution_window_hours)
           ORDER BY touched_at DESC, link_id LIMIT 1) t ON true
       WHERE o.tenant_id = ${requireTenantId(scope)} AND o.id = ${orderId}
         AND o.origin IN (${SALE_ORIGINS}) AND o.source = 'NEXA' AND o.purpose IN (${SOLD})
      ON CONFLICT DO NOTHING`);
  }

  async stages(scope: TenantContext, from: Date, to: Date) {
    const tenantId = requireTenantId(scope);
    const { rows: observed } = await this.db.execute(sql`
      SELECT stage, count(DISTINCT customer_id)::int AS customers
        FROM funnel_observations
       WHERE tenant_id = ${tenantId} AND observed_at >= ${from} AND observed_at < ${to}
       GROUP BY stage`);
    /*
     * One set of orders, the ones MADE in the range, followed to where they are now, so no later
     * stage can count an order an earlier one did not.
     */
    const { rows: sold } = await this.db.execute(sql`
      WITH made AS (
        SELECT o.customer_id, o.confirmed_at, o.settled_at, o.state,
               EXISTS (SELECT 1 FROM payments p
                        WHERE p.tenant_id = o.tenant_id AND p.order_id = o.id) AS paying,
               EXISTS (SELECT 1 FROM provisioning_operations op
                        WHERE op.tenant_id = o.tenant_id AND op.order_id = o.id
                          AND op.type = 'PROVISION' AND op.state = 'SUCCEEDED')
                 OR EXISTS (SELECT 1 FROM dp_order_fulfillments f
                             WHERE f.tenant_id = o.tenant_id AND f.order_id = o.id
                               AND f.state = 'DELIVERED') AS delivered
          FROM orders o
         WHERE o.tenant_id = ${tenantId} AND o.created_at >= ${from} AND o.created_at < ${to}
           AND o.origin IN (${SALE_ORIGINS}) AND o.source = 'NEXA' AND o.purpose IN (${SHOP}))
      SELECT s.stage, count(DISTINCT m.customer_id)::int AS customers, count(*)::int AS orders
        FROM made m
       CROSS JOIN LATERAL (VALUES
         ('QUOTE_CREATED', true),
         ('CHECKOUT_ENTERED', m.confirmed_at IS NOT NULL),
         ('PAYMENT_STARTED', m.paying OR m.settled_at IS NOT NULL),
         ('PAYMENT_CONFIRMED', m.settled_at IS NOT NULL),
         ('FULFILLED', m.settled_at IS NOT NULL AND m.delivered),
         ('ABANDONED', m.settled_at IS NULL AND m.state IN ('EXPIRED', 'CANCELLED'))
       ) AS s(stage, reached)
       WHERE s.reached GROUP BY s.stage`);
    const seen = new Map([...observed, ...sold].map((row) => [String(row['stage']), row]));
    const recorded = new Set<FunnelStage>(FUNNEL_STAGES.slice(0, 3));
    return FUNNEL_STAGES.map((stage) => ({
      stage,
      customers: Number(seen.get(stage)?.['customers'] ?? 0),
      orders: recorded.has(stage) ? null : Number(seen.get(stage)?.['orders'] ?? 0),
    }));
  }

  async campaigns(scope: TenantContext, from: Date, to: Date): Promise<CampaignFigures[]> {
    const tenantId = requireTenantId(scope);
    const { rows: visits } = await this.db.execute(sql`
      SELECT l.id, l.name, count(DISTINCT t.customer_id)::int AS visitors
        FROM campaign_links l
        LEFT JOIN campaign_touches t
          ON t.tenant_id = l.tenant_id AND t.link_id = l.id
         AND t.touched_at >= ${from} AND t.touched_at < ${to}
       WHERE l.tenant_id = ${tenantId}
       GROUP BY l.id, l.name, l.created_at ORDER BY l.created_at DESC, l.id`);
    const { rows: sales } = await this.db.execute(sql`
      SELECT a.link_id, o.currency, count(*)::int AS orders, sum(o.total_amount)::text AS revenue,
             count(*) FILTER (WHERE o.state = 'REFUNDED')::int AS refunded
        FROM order_attributions a
        JOIN orders o ON o.tenant_id = a.tenant_id AND o.id = a.order_id
       WHERE a.tenant_id = ${tenantId} AND a.attributed_at >= ${from} AND a.attributed_at < ${to}
       GROUP BY a.link_id, o.currency ORDER BY o.currency`);
    const { rows: buyers } = await this.db.execute(sql`
      SELECT a.link_id, count(DISTINCT o.customer_id)::int AS buyers
        FROM order_attributions a
        JOIN orders o ON o.tenant_id = a.tenant_id AND o.id = a.order_id
       WHERE a.tenant_id = ${tenantId} AND a.attributed_at >= ${from} AND a.attributed_at < ${to}
       GROUP BY a.link_id`);
    return visits.map((link) => {
      const own = sales.filter((row) => row['link_id'] === link['id']);
      const sum = (field: string) => own.reduce((total, row) => total + Number(row[field]), 0);
      return {
        linkId: String(link['id']),
        name: String(link['name']),
        visitors: Number(link['visitors']),
        buyers: Number(buyers.find((row) => row['link_id'] === link['id'])?.['buyers'] ?? 0),
        orders: sum('orders'),
        revenue: own.map((row) => ({
          amountMinor: String(row['revenue']),
          currency: row['currency'] as CurrencyCode,
        })),
        refundedOrders: sum('refunded'),
      };
    });
  }

  async recoverable(
    scope: TenantContext,
    kind: RecoveryKind,
    now: Date,
    limit: number,
    options: RecoveryLookup,
  ) {
    const { at, holds } = RECOVERY[kind];
    const type = RECOVERY_NOTIFICATIONS[kind];
    const inactive = kind === 'INACTIVE';
    const tenantId = requireTenantId(scope);
    const selection = kind === 'SELECTION';
    const audience = 'digitalAudience' in options ? options.digitalAudience : 'PUBLIC';
    const digitalAccess =
      audience === 'PUBLIC'
        ? sql`TRUE`
        : audience.length === 0
          ? sql`FALSE`
          : sql`c.telegram_user_id = ANY(${sql.param(audience)}::text[])`;
    const stock =
      kind === 'CHECKOUT'
        ? sql`i.state='RESERVED' AND i.reserved_order_line_id=l.id AND i.reserved_until>${now}`
        : sql`i.state='AVAILABLE'`;
    const available = sql`v.status='PUBLISHED' AND v.publishable
      AND EXISTS (SELECT 1 FROM dp_activation_records a WHERE a.tenant_id=v.tenant_id
        AND a.variant_id=v.id AND a.revision=v.revision)
      AND (v.fulfillment_plan->>'strategy'='MANUAL' OR
        (SELECT count(*) FROM dp_inventory_items i WHERE i.tenant_id=v.tenant_id
        AND i.variant_id=v.id AND ${stock}) >= ${selection ? sql`v.min_quantity` : sql`l.quantity`})
      AND ((v.availability->>'startsAt') IS NULL OR (v.availability->>'startsAt')::timestamptz<=${now})
      AND ((v.availability->>'endsAt') IS NULL OR (v.availability->>'endsAt')::timestamptz>${now})`;
    const digitalSource = selection
      ? sql`
      SELECT d.id,d.tenant_id,d.customer_id,d.selected_at AS started,true AS digital,
             d.variant_id,'TELEGRAM_BOT'::text AS channel
      FROM digital_recovery_selections d
      JOIN customers c ON c.tenant_id=d.tenant_id AND c.id=d.customer_id AND c.first_bot_instance_id=d.bot_instance_id
      JOIN dp_variants v ON v.tenant_id=d.tenant_id AND v.id=d.variant_id AND v.revision=d.revision
      JOIN purchase_recovery_rules r ON r.tenant_id=d.tenant_id AND r.kind='SELECTION' AND r.digital_bot
      WHERE d.tenant_id=${tenantId} AND d.expires_at>${now} AND ${available}
      AND NOT EXISTS (SELECT 1 FROM orders n WHERE n.tenant_id=d.tenant_id AND n.customer_id=d.customer_id
          AND (n.created_at>=d.selected_at OR n.settled_at>=d.selected_at))`
      : sql`
      SELECT o.id,o.tenant_id,o.customer_id,${at} AS started,true AS digital,
             l.variant_id,l.sales_channel::text AS channel
      FROM orders o
      JOIN dp_order_lines l ON l.tenant_id=o.tenant_id AND l.order_id=o.id
      JOIN customers c ON c.tenant_id=o.tenant_id AND c.id=o.customer_id AND c.first_bot_instance_id=l.bot_instance_id
      JOIN purchase_recovery_rules r ON r.tenant_id=o.tenant_id AND r.kind=${kind}
       AND ((l.sales_channel='TELEGRAM_BOT' AND r.digital_bot) OR (l.sales_channel='TELEGRAM_MINIAPP' AND r.digital_mini_app)
         OR (l.sales_channel='EXTERNAL_WEB' AND r.digital_web))
      JOIN dp_variants v ON v.tenant_id=l.tenant_id AND v.id=l.variant_id
      WHERE o.tenant_id=${tenantId} AND o.source='NEXA' AND o.origin IN (${SALE_ORIGINS})
        AND o.business_domain='DIGITAL' AND o.purpose='DIGITAL_PRODUCT' AND ${holds}
        AND ${
          inactive
            ? sql`o.state='PAID'
          AND NOT EXISTS (SELECT 1 FROM payments p JOIN refunds rf ON rf.tenant_id=p.tenant_id AND rf.payment_id=p.id
             WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id)
          AND EXISTS (SELECT 1 FROM dp_order_fulfillments f
          WHERE f.tenant_id=o.tenant_id AND f.order_id=o.id AND f.state='DELIVERED')`
            : sql`o.settled_at IS NULL AND ${available} AND v.revision=l.variant_revision
            AND NOT EXISTS (SELECT 1 FROM payments p LEFT JOIN gateway_invoices g
              ON g.tenant_id=p.tenant_id AND g.payment_id=p.id
             WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id AND (p.state NOT IN ('FAILED','EXPIRED','CANCELLED')
                OR p.checkout_held_until IS NOT NULL OR p.provider_review_until IS NOT NULL OR p.method='MANUAL_TRANSFER'
                OR EXISTS (SELECT 1 FROM refunds rf WHERE rf.tenant_id=p.tenant_id AND rf.payment_id=p.id)
                OR EXISTS (SELECT 1 FROM gateway_receipt_submissions rs WHERE rs.tenant_id=p.tenant_id AND rs.payment_id=p.id)
                OR (p.method='GATEWAY' AND (g.outcome IS DISTINCT FROM 'UNSUCCESSFUL' OR g.provider_paid IS DISTINCT FROM false
                  OR g.last_inquiry_error_code IS NOT NULL OR g.late_completion_observed_at IS NOT NULL
                  OR g.last_successful_inquiry_at IS NULL OR g.last_successful_inquiry_at IS DISTINCT FROM g.last_inquiry_at
                  OR g.last_webhook_at>g.last_successful_inquiry_at OR g.provider_status IS NULL
                  OR (g.provider='TONPAYS_V2' AND (g.tonpays_v2_paid_amount IS DISTINCT FROM 0
                    OR g.tonpays_v2_refund_url IS NOT NULL OR g.tonpays_v2_overpayment_amount>0
                    OR EXISTS (SELECT 1 FROM digital_tonpays_v2_callback_inbox cb WHERE cb.tenant_id=g.tenant_id
                      AND cb.provider_account_id=g.digital_account_id AND cb.invoice_id=g.provider_invoice_id
                      AND cb.event='invoice.approved')))
                  OR g.provider_status NOT IN ('cancelled','rejected','expired')))))`
        }
        AND ${kind === 'CHECKOUT' ? sql`o.expires_at>${now}` : sql`TRUE`}
        AND NOT EXISTS (SELECT 1 FROM orders n WHERE n.tenant_id=o.tenant_id AND n.customer_id=o.customer_id
          AND n.id<>o.id AND (n.created_at>=o.created_at OR n.settled_at>=o.created_at))
        AND NOT EXISTS (SELECT 1 FROM digital_recovery_selections d WHERE d.tenant_id=o.tenant_id
          AND d.customer_id=o.customer_id AND d.selected_at>o.created_at)`;
    const { rows } = await this.exec(options.tx).execute(sql`
      WITH candidates AS (
        SELECT o.id,o.tenant_id,o.customer_id,${at} AS started,false AS digital,
               NULL::uuid AS variant_id,NULL::text AS channel
        FROM orders o JOIN purchase_recovery_rules r ON r.tenant_id=o.tenant_id AND r.kind=${kind} AND r.enabled
        WHERE o.tenant_id=${tenantId} AND o.origin IN (${SALE_ORIGINS}) AND o.source='NEXA'
        AND o.business_domain='VPN' AND ${inactive ? sql`o.purpose IN (${SOLD})` : sql`o.purpose='NEW_SERVICE'`}
        AND ${holds}
        AND ${kind === 'CHECKOUT' ? sql`(o.expires_at IS NULL OR o.expires_at > ${now}::timestamptz)` : sql`true`}
        AND ${
          inactive
            ? sql`true`
            : sql`EXISTS (SELECT 1 FROM products p WHERE p.tenant_id=o.tenant_id
          AND p.id=o.product_id AND p.status='ACTIVE') AND NOT EXISTS (SELECT 1 FROM payments p
          WHERE p.tenant_id=o.tenant_id AND p.order_id=o.id AND p.state IN ('PENDING','CONFIRMED','UNKNOWN'))`
        }
        AND NOT EXISTS (SELECT 1 FROM orders n WHERE n.tenant_id=o.tenant_id AND n.customer_id=o.customer_id
          AND n.id<>o.id AND n.origin IN (${SALE_ORIGINS})
          AND (n.settled_at>=${inactive ? sql`o.settled_at` : sql`o.created_at`} OR n.created_at>o.created_at))
        UNION ALL
        ${digitalSource}
      )
      SELECT o.id,o.customer_id,o.digital,o.variant_id,o.channel,c.first_bot_instance_id FROM candidates o
        JOIN growth_settings s ON s.tenant_id=o.tenant_id AND s.recovery_enabled
        JOIN purchase_recovery_rules r ON r.tenant_id=o.tenant_id AND r.kind=${kind}
        JOIN customers c ON c.tenant_id=o.tenant_id AND c.id=o.customer_id
       WHERE o.tenant_id=${tenantId}
         ${'orderId' in options ? sql`AND o.id=${options.orderId}` : sql`AND (NOT o.digital OR ${digitalAccess})`}
         AND (NOT o.digital OR NOT EXISTS (SELECT 1 FROM payments p WHERE p.tenant_id=o.tenant_id
           AND p.customer_id=o.customer_id AND p.state IN ('PENDING','UNKNOWN')))
         AND o.started <= ${now}::timestamptz - make_interval(mins => r.delay_minutes)
         AND o.started > ${now}::timestamptz - make_interval(mins => r.delay_minutes+r.window_minutes)
         AND c.status='ACTIVE' AND c.marketing_opt_out_at IS NULL AND c.first_bot_instance_id IS NOT NULL
         -- Once per order and kind; the message being sent is not counted against itself.
         AND ${
           !('orderId' in options)
             ? sql`NOT EXISTS (SELECT 1 FROM customer_notifications n
                                WHERE n.tenant_id = o.tenant_id AND n.kind = ${type}
                                  AND n.subject_id = o.id)`
             : sql`true`
         }
         AND (SELECT count(*) FROM customer_notifications n
               WHERE n.tenant_id = o.tenant_id AND n.customer_id = o.customer_id
                 AND n.kind IN (${RECOVERY_KIND_LIST}) AND n.state <> 'SUPERSEDED'
                 AND NOT (n.kind = ${type} AND n.subject_id = o.id)
                 AND n.created_at > ${now}::timestamptz - make_interval(days => s.recovery_per_days)
             ) < s.recovery_max_messages
       ORDER BY o.started, o.id
       LIMIT ${limit}`);
    return rows.map((row) => ({
      orderId: String(row['id']),
      ...(row['digital'] === true ? { digital: true } : {}),
      ...('orderId' in options &&
      typeof row['variant_id'] === 'string' &&
      typeof row['first_bot_instance_id'] === 'string'
        ? {
            offer: {
              botInstanceId: row['first_bot_instance_id'] as BotInstanceId,
              channel: salesChannelSchema.parse(row['channel']),
              variantId: row['variant_id'],
            },
          }
        : {}),
      customerId: String(row['customer_id']) as UserId,
    }));
  }

  async purge(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const purged = await this.exec(tx).execute(sql`
      DELETE FROM digital_recovery_selections WHERE tenant_id=${tenantId} AND ctid IN (
        SELECT d.ctid FROM digital_recovery_selections d WHERE d.tenant_id=${tenantId}
         AND (d.expires_at<=${now} OR NOT EXISTS (SELECT 1 FROM growth_settings s
           JOIN purchase_recovery_rules r ON r.tenant_id=s.tenant_id AND r.kind='SELECTION' AND r.digital_bot
           WHERE s.tenant_id=d.tenant_id AND s.recovery_enabled))
        LIMIT ${limit})`);
    let removed = purged.rowCount ?? 0;
    for (const [table, at] of [
      ['funnel_observations', 'observed_at'],
      ['campaign_touches', 'touched_at'],
    ] as const) {
      const result = await this.exec(tx).execute(sql`
        DELETE FROM ${sql.identifier(table)} WHERE ctid IN (
          SELECT t.ctid FROM ${sql.identifier(table)} t
            JOIN growth_settings s ON s.tenant_id = t.tenant_id
           WHERE t.tenant_id = ${tenantId} AND s.retention_days IS NOT NULL
             AND ${sql.identifier('t')}.${sql.identifier(at)}
                 < ${now}::timestamptz - make_interval(days => s.retention_days)
           LIMIT ${limit})`);
      removed += result.rowCount ?? 0;
    }
    return removed;
  }
}
