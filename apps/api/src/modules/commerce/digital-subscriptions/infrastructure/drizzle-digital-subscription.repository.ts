import { sql, type SQL } from 'drizzle-orm';
import {
  classifyListSearch,
  DIGITAL_SUBSCRIPTION_SOON_DAYS,
  DIGITAL_SUBSCRIPTION_STATES,
  type DigitalPeriodStart,
  type DigitalSubscriptionListQuery,
  type DigitalSubscriptionState,
  type TenantContext,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';
import {
  escapeLike,
  publicCodeOfTerm,
} from '../../../../infrastructure/persistence/list-search.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { digitalDeliveredAt } from '../../digital-fulfillment/infrastructure/delivered-at-sql.js';
import type {
  DigitalSubscriptionRepository,
  DigitalSubscriptionRow,
  DueReminder,
  HeldSubscription,
} from '../application/ports.js';

interface Row {
  readonly order_id: string;
  readonly code: string | null;
  readonly customer_id: string;
  readonly customer_name: string;
  readonly variant_id: string;
  readonly product_title: string;
  readonly variant_title: string;
  readonly quantity: number;
  readonly duration_days: number;
  readonly period_start: DigitalPeriodStart;
  readonly delivered_at: string;
  readonly starts_at: string | null;
  readonly ends_at: string | null;
  readonly state: DigitalSubscriptionState;
  readonly reminders: boolean;
  readonly position: string;
}

const instant = (value: string) => new Date(value).toISOString();
const optionalInstant = (value: string | null) => (value === null ? null : instant(value));

/** Whether the order behind a period still stands: delivered, and nothing owed or given back. */
const STANDING = sql`(f.state = 'DELIVERED' AND o.state = 'PAID')`;

function stateOf(now: Date): SQL {
  return sql`(CASE
    WHEN NOT ${STANDING} THEN 'CANCELLED'
    WHEN s.ends_at IS NULL THEN 'PENDING'
    WHEN s.ends_at <= ${now} THEN 'ENDED'
    WHEN s.ends_at <= ${now}::timestamptz + make_interval(days => ${DIGITAL_SUBSCRIPTION_SOON_DAYS}) THEN 'ENDING'
    ELSE 'ACTIVE' END)`;
}

const FROM = sql`dp_subscriptions s
  JOIN orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id
  JOIN dp_order_lines l ON l.tenant_id = s.tenant_id AND l.order_id = s.order_id
  JOIN dp_order_fulfillments f ON f.tenant_id = s.tenant_id AND f.order_id = s.order_id
  JOIN customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id`;
const CUSTOMER_NAME = sql`COALESCE(NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), ''),
  '@' || c.username, c.telegram_user_id)`;

function columns(now: Date): SQL {
  return sql`s.order_id, o.code, s.customer_id, ${CUSTOMER_NAME} AS customer_name, s.variant_id,
    l.product_title, l.variant_title, l.quantity, s.duration_days, s.period_start, s.delivered_at,
    s.starts_at, s.ends_at, s.reminders, ${stateOf(now)} AS state,
    to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || s.order_id AS position`;
}

function toRow(row: Row): DigitalSubscriptionRow {
  return {
    orderId: row.order_id,
    orderCode: row.code,
    customer: { id: row.customer_id, name: row.customer_name },
    variantId: row.variant_id,
    productTitle: row.product_title,
    variantTitle: row.variant_title,
    quantity: row.quantity,
    durationDays: row.duration_days,
    periodStart: row.period_start,
    deliveredAt: instant(row.delivered_at),
    startsAt: optionalInstant(row.starts_at),
    endsAt: optionalInstant(row.ends_at),
    state: row.state,
    reminders: row.reminders,
    cursor: row.position,
  };
}

/** An order's code, or the start of a name, a username or a Telegram id. */
function searched(search: string, searchCustomer: boolean): SQL {
  const term = classifyListSearch(search);
  const code = term === null ? null : publicCodeOfTerm(term);
  if (!searchCustomer) return sql`o.code = ${code}`;
  const prefix = `${escapeLike(search.replace(/^@/u, '').toLowerCase())}%`;
  return sql`(o.code = ${code} OR lower(c.username) LIKE ${prefix} OR c.telegram_user_id = ${search}
    OR lower(btrim(concat_ws(' ', c.first_name, c.last_name))) LIKE ${prefix})`;
}

@ScopeBound()
export class DrizzleDigitalSubscriptionRepository implements DigitalSubscriptionRepository {
  constructor(private readonly db: Database) {}

  private async rows<T>(executor: Executor, query: SQL): Promise<readonly T[]> {
    return (await executor.execute(query)).rows as unknown as readonly T[];
  }

  async open(
    scope: TenantContext,
    orderId: string,
    now: Date,
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const written = await this.rows(
      tx,
      sql`INSERT INTO dp_subscriptions (tenant_id, order_id, customer_id, variant_id, duration_days,
              period_start, delivered_at, starts_at, ends_at, period_set_at, created_at)
          SELECT d.tenant_id, d.order_id, d.customer_id, d.variant_id, d.days, d.period_start, d.at,
                 CASE WHEN d.period_start = 'DELIVERY' THEN d.at END,
                 CASE WHEN d.period_start = 'DELIVERY' THEN d.at + make_interval(days => d.days) END,
                 ${now}, ${now}
            FROM (SELECT o.tenant_id, o.id AS order_id, o.customer_id, l.variant_id,
                         (o.quote -> 'variant' ->> 'durationDays')::int AS days,
                         COALESCE(o.quote -> 'variant' ->> 'periodStart', 'DELIVERY') AS period_start,
                         ${digitalDeliveredAt(sql`f`)} AS at
                    FROM orders o
                    JOIN dp_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
                    JOIN dp_order_fulfillments f ON f.tenant_id = o.tenant_id AND f.order_id = o.id
                   WHERE o.tenant_id = ${requireTenantId(scope)} AND o.id = ${orderId}
                     AND o.business_domain = 'DIGITAL') d
           WHERE d.at IS NOT NULL AND d.days > 0
          ON CONFLICT (tenant_id, order_id) DO NOTHING
          RETURNING order_id`,
    );
    return written.length > 0;
  }

  async page(
    scope: TenantContext,
    query: DigitalSubscriptionListQuery & { readonly searchCustomer: boolean },
    now: Date,
    { tx }: TransactionScope,
  ) {
    const [at, id] = query.cursor?.split('|') ?? [];
    const matching = sql.join(
      [
        sql`s.tenant_id = ${requireTenantId(scope)}`,
        ...(query.search === undefined ? [] : [searched(query.search, query.searchCustomer)]),
        ...(query.variantId === undefined ? [] : [sql`s.variant_id = ${query.variantId}`]),
        ...(query.customerId === undefined ? [] : [sql`s.customer_id = ${query.customerId}`]),
      ],
      sql` AND `,
    );
    const found = await this.rows<Row>(
      tx,
      sql`SELECT ${columns(now)} FROM ${FROM}
           WHERE ${matching}
             ${query.state === undefined ? sql`` : sql`AND ${stateOf(now)} = ${query.state}`}
             ${
               at === undefined || id === undefined
                 ? sql``
                 : sql`AND (s.created_at, s.order_id) < (${at}::timestamptz, ${id}::uuid)`
             }
           ORDER BY s.created_at DESC, s.order_id DESC LIMIT ${query.limit}`,
    );
    const counted = await this.rows<{ state: DigitalSubscriptionState; orders: number }>(
      tx,
      sql`SELECT ${stateOf(now)} AS state, count(*)::int AS orders FROM ${FROM}
           WHERE ${matching} GROUP BY 1`,
    );
    const totals = Object.fromEntries(
      DIGITAL_SUBSCRIPTION_STATES.map((state) => [
        state,
        counted.find((one) => one.state === state)?.orders ?? 0,
      ]),
    ) as Record<DigitalSubscriptionState, number>;
    return { rows: found.map(toRow), totals };
  }

  async detail(scope: TenantContext, orderId: string, now: Date, { tx }: TransactionScope) {
    const tenantId = requireTenantId(scope);
    const [row] = await this.rows<
      Row & {
        corrected_at: string | null;
        correction_reason: string | null;
        corrected_by: string | null;
        activated_by: string | null;
      }
    >(
      tx,
      sql`SELECT ${columns(now)}, s.corrected_at, s.correction_reason,
                 (SELECT a.username FROM admins a
                   WHERE a.tenant_id = s.tenant_id AND a.id = s.corrected_by_admin_id) AS corrected_by,
                 (SELECT a.username FROM admins a
                   WHERE a.tenant_id = s.tenant_id AND a.id = s.activated_by_admin_id) AS activated_by
            FROM ${FROM} WHERE s.tenant_id = ${tenantId} AND s.order_id = ${orderId}`,
    );
    if (row === undefined) return null;
    const sent = await this.rows<{ days: number; created_at: string }>(
      tx,
      sql`SELECT days, created_at FROM dp_subscription_reminders
           WHERE tenant_id = ${tenantId} AND order_id = ${orderId}
           ORDER BY created_at DESC, id DESC LIMIT 50`,
    );
    return {
      subscription: toRow(row),
      correction:
        row.corrected_at === null || row.correction_reason === null
          ? null
          : {
              at: instant(row.corrected_at),
              by: row.corrected_by,
              reason: row.correction_reason,
            },
      activatedBy: row.activated_by,
      sent: sent.map((one) => ({ days: one.days, at: instant(one.created_at) })),
    };
  }

  async forOrder(scope: TenantContext, orderId: string, now: Date) {
    const [row] = await this.rows<Row>(
      this.db,
      sql`SELECT ${columns(now)} FROM ${FROM}
           WHERE s.tenant_id = ${requireTenantId(scope)} AND s.order_id = ${orderId}`,
    );
    if (row === undefined) return null;
    const { state, startsAt, endsAt } = toRow(row);
    return { state, startsAt, endsAt };
  }

  async hold(
    scope: TenantContext,
    orderId: string,
    { tx }: TransactionScope,
  ): Promise<HeldSubscription | null> {
    const [row] = await this.rows<{
      duration_days: number;
      period_start: DigitalPeriodStart;
      delivered_at: string;
      starts_at: string | null;
      ends_at: string | null;
      reminders: boolean;
      standing: boolean;
    }>(
      tx,
      sql`SELECT s.duration_days, s.period_start, s.delivered_at, s.starts_at, s.ends_at, s.reminders,
                 ${STANDING} AS standing
            FROM dp_subscriptions s
            JOIN orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id
            JOIN dp_order_fulfillments f ON f.tenant_id = s.tenant_id AND f.order_id = s.order_id
           WHERE s.tenant_id = ${requireTenantId(scope)} AND s.order_id = ${orderId}
             FOR UPDATE OF s`,
    );
    return row === undefined
      ? null
      : {
          durationDays: row.duration_days,
          periodStart: row.period_start,
          deliveredAt: new Date(row.delivered_at),
          startsAt: row.starts_at === null ? null : new Date(row.starts_at),
          endsAt: row.ends_at === null ? null : new Date(row.ends_at),
          reminders: row.reminders,
          standing: row.standing,
        };
  }

  async activate(
    scope: TenantContext,
    input: { orderId: string; startsAt: Date; endsAt: Date; adminId: string; at: Date },
    { tx }: TransactionScope,
  ): Promise<void> {
    await tx.execute(sql`UPDATE dp_subscriptions
      SET starts_at = ${input.startsAt}, ends_at = ${input.endsAt},
          activated_by_admin_id = ${input.adminId}, period_set_at = ${input.at}
      WHERE tenant_id = ${requireTenantId(scope)} AND order_id = ${input.orderId}`);
  }

  async correct(
    scope: TenantContext,
    input: { orderId: string; endsAt: Date; reason: string; adminId: string; at: Date },
    { tx }: TransactionScope,
  ): Promise<void> {
    await tx.execute(sql`UPDATE dp_subscriptions
      SET ends_at = ${input.endsAt}, correction_reason = ${input.reason},
          corrected_by_admin_id = ${input.adminId}, corrected_at = ${input.at},
          period_set_at = ${input.at}
      WHERE tenant_id = ${requireTenantId(scope)} AND order_id = ${input.orderId}`);
  }

  async setReminders(
    scope: TenantContext,
    orderId: string,
    enabled: boolean,
    { tx }: TransactionScope,
  ): Promise<void> {
    await tx.execute(sql`UPDATE dp_subscriptions SET reminders = ${enabled}
      WHERE tenant_id = ${requireTenantId(scope)} AND order_id = ${orderId}`);
  }

  async due(
    scope: TenantContext,
    input: {
      readonly before: boolean;
      readonly days: readonly number[];
      readonly ended: boolean;
      readonly respectOptOut: boolean;
      readonly now: Date;
      readonly limit: number;
    },
    { tx }: TransactionScope,
  ): Promise<readonly DueReminder[]> {
    const { now } = input;
    const shop = sql`ARRAY[${sql.join(
      input.days.map((day) => sql`${day}::int`),
      sql`, `,
    )}]::int[]`;
    const rows = await this.rows<{
      order_id: string;
      customer_id: string;
      ends_at: string;
      days: number;
    }>(
      tx,
      sql`SELECT DISTINCT ON (s.order_id) s.order_id, s.customer_id, s.ends_at, step.days
            FROM dp_subscriptions s
            JOIN orders o ON o.tenant_id = s.tenant_id AND o.id = s.order_id
            JOIN dp_order_fulfillments f ON f.tenant_id = s.tenant_id AND f.order_id = s.order_id
            JOIN dp_variants v ON v.tenant_id = s.tenant_id AND v.id = s.variant_id
            JOIN customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
           CROSS JOIN LATERAL (
                 SELECT u.day AS days FROM unnest(COALESCE(v.reminder_days, ${shop})) AS u(day)
                  WHERE ${input.before} AND u.day < s.duration_days AND s.ends_at > ${now}
                 UNION ALL
                 SELECT 0 WHERE ${input.ended} AND s.ends_at <= ${now}
               ) step
           WHERE s.tenant_id = ${requireTenantId(scope)} AND s.reminders AND ${STANDING}
             AND s.ends_at > ${now}::timestamptz - interval '1 day'
             AND s.ends_at <= ${now}::timestamptz + interval '90 days'
             AND s.ends_at - make_interval(days => step.days) <= ${now}
             AND s.ends_at - make_interval(days => step.days) > s.period_set_at
             AND NOT (${input.respectOptOut} AND c.reminders_opt_out_at IS NOT NULL)
             AND NOT EXISTS (
                   SELECT 1 FROM dp_subscription_reminders r
                    WHERE r.tenant_id = s.tenant_id AND r.order_id = s.order_id
                      AND r.ends_at = s.ends_at AND r.days <= step.days)
           ORDER BY s.order_id, step.days
           LIMIT ${input.limit}`,
    );
    return rows.map((row) => ({
      orderId: row.order_id,
      customerId: row.customer_id,
      endsAt: new Date(row.ends_at),
      days: row.days,
    }));
  }

  async recordReminder(
    scope: TenantContext,
    input: DueReminder & { readonly id: string; readonly at: Date },
    { tx }: TransactionScope,
  ): Promise<boolean> {
    const written = await this.rows(
      tx,
      sql`INSERT INTO dp_subscription_reminders (tenant_id, id, order_id, ends_at, days, created_at)
          SELECT s.tenant_id, ${input.id}, s.order_id, s.ends_at, ${input.days}, ${input.at}
            FROM dp_subscriptions s
           WHERE s.tenant_id = ${requireTenantId(scope)} AND s.order_id = ${input.orderId}
             AND date_trunc('milliseconds', s.ends_at) = ${input.endsAt}
          ON CONFLICT (tenant_id, order_id, ends_at, days) DO NOTHING
          RETURNING id`,
    );
    return written.length > 0;
  }
}
