import { recoveryKindOf } from '../../growth/application/ports.js';
import { sql } from 'drizzle-orm';
import {
  minutesLeft,
  money,
  paymentTrackingCode,
  type CurrencyCode,
  type CustomerNotificationKind,
  type TemplateValues,
  type TenantContext,
} from '@nexa/contracts';
import { digitalSubscriptionReminderValues } from '../../digital-subscriptions/infrastructure/subscription-reminder-facts.js';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import { resellerMinimumValues } from '../../resellers/infrastructure/drizzle-reseller-minimum-facts.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * WP-A9: what the three non-service reminders render, read at send time from their subject.
 *
 * A READER, not a payload (ADR 0030 §1): the producer enqueued a kind and an id, and these
 * values are derived from the row the id names — the payment's reference and deadline, the
 * order's total and deadline, the wallet's balance off the ledger and the threshold its
 * alert recorded. Read-only by construction: the dispatcher that holds it can render a
 * sentence and do nothing else.
 *
 * `null` means the subject is gone, and the dispatcher then sends nothing — a reminder
 * with an empty reference or a missing amount is worse than silence.
 */
@ScopeBound()
export class DrizzleCustomerReminderFactsReader {
  constructor(private readonly db: Database) {}

  async digitalRecovery(scope: TenantContext, subjectId: string): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const result = await this.db.execute(sql`
      SELECT 1 FROM orders WHERE tenant_id=${tenantId} AND id=${subjectId} AND business_domain='DIGITAL'
      UNION ALL SELECT 1 FROM digital_recovery_selections WHERE tenant_id=${tenantId} AND id=${subjectId}
      LIMIT 1`);
    return result.rows.length > 0;
  }

  async valuesFor(
    scope: TenantContext,
    kind: CustomerNotificationKind,
    subjectId: string,
    now: Date,
  ): Promise<TemplateValues | null> {
    const tenantId = requireTenantId(scope);
    if (kind === 'PAYMENT_PENDING_REMINDER') {
      const result = await this.db.execute(sql`
        SELECT reference, code, expires_at FROM (SELECT * FROM payments WHERE business_domain = 'VPN') payments
        WHERE tenant_id = ${tenantId} AND id = ${subjectId} AND expires_at IS NOT NULL
        LIMIT 1`);
      const row = result.rows[0] as
        { reference: string; code: string | null; expires_at: string } | undefined;
      if (row === undefined) return null;
      const expiresAt = new Date(row.expires_at);
      return {
        reference: paymentTrackingCode(row),
        expiresAt,
        minutes: minutesLeft(expiresAt, now),
      };
    }
    if (kind === 'DIGITAL_SUBSCRIPTION_ENDING' || kind === 'DIGITAL_SUBSCRIPTION_ENDED') {
      return digitalSubscriptionReminderValues(this.db, tenantId, kind, subjectId, now);
    }
    // W10: what the order was for and what it came to, as they were quoted.
    if (kind === 'RECOVERY_INACTIVE') return {};
    if (recoveryKindOf(kind) !== null) {
      const result = await this.db.execute(sql`
        SELECT line_title, total_amount, currency,business_domain
        FROM orders
        WHERE tenant_id = ${tenantId} AND id = ${subjectId}
          AND (business_domain='VPN' OR (business_domain='DIGITAL' AND purpose='DIGITAL_PRODUCT'))
        UNION ALL
        SELECT v.title_fa,NULL,NULL,'DIGITAL' FROM digital_recovery_selections d
        JOIN dp_variants v ON v.tenant_id=d.tenant_id AND v.id=d.variant_id AND v.revision=d.revision
        WHERE d.tenant_id=${tenantId} AND d.id=${subjectId} AND ${kind === 'RECOVERY_SELECTION'}
        LIMIT 1`);
      const row = result.rows[0] as
        | { line_title: string; total_amount: string; currency: string; business_domain: string }
        | undefined;
      if (row === undefined) return null;
      return {
        title: row.line_title,
        ...(kind === 'RECOVERY_CHECKOUT' && row.business_domain === 'VPN'
          ? { total: money(BigInt(row.total_amount), row.currency as CurrencyCode) }
          : {}),
      };
    }
    if (kind === 'ORDER_PENDING_REMINDER') {
      const result = await this.db.execute(sql`
        SELECT total_amount, currency, expires_at FROM (SELECT * FROM orders WHERE business_domain = 'VPN') orders
        WHERE tenant_id = ${tenantId} AND id = ${subjectId} AND expires_at IS NOT NULL
        LIMIT 1`);
      const row = result.rows[0] as
        { total_amount: string; currency: string; expires_at: string } | undefined;
      if (row === undefined) return null;
      const expiresAt = new Date(row.expires_at);
      return {
        // `BigInt(string)`: the column is bigint and the driver hands back its text.
        total: money(BigInt(row.total_amount), row.currency as CurrencyCode),
        expiresAt,
        minutes: minutesLeft(expiresAt, now),
      };
    }
    // Round N R2: the reseller monthly minimum, from its notice row and the month's sales.
    if (kind === 'RESELLER_MINIMUM_REMINDER' || kind === 'RESELLER_MINIMUM_ACHIEVED') {
      return resellerMinimumValues(this.db, tenantId, kind, subjectId, now);
    }
    // PR-5: the reseller's daily reports, from the day's frozen row (ADR 0030 §1).
    if (kind === 'RESELLER_WEB_EXPIRING_DIGEST' || kind === 'RESELLER_WEB_DAILY_SALES') {
      const result = await this.db.execute(sql`
        SELECT kind, facts FROM reseller_web_daily_reports
        WHERE tenant_id = ${tenantId} AND id = ${subjectId}
        LIMIT 1`);
      const row = result.rows[0] as { kind: string; facts: Record<string, unknown> } | undefined;
      if (row === undefined) return null;
      return resellerDailyReportValues(kind, row.kind, row.facts);
    }
    if (kind === 'WALLET_LOW_BALANCE') {
      const result = await this.db.execute(sql`
        SELECT a.currency, a.threshold_amount,
               (SELECT COALESCE(SUM(CASE WHEN e.direction = 'CREDIT'
                                         THEN e.amount ELSE -e.amount END), 0)
                FROM wallet_entries e
                WHERE e.tenant_id = a.tenant_id
                  AND e.customer_id = a.customer_id
                  AND e.currency = a.currency) AS derived
        FROM wallet_threshold_alerts a
        WHERE a.tenant_id = ${tenantId} AND a.id = ${subjectId}
        LIMIT 1`);
      const row = result.rows[0] as
        { currency: string; threshold_amount: string; derived: string } | undefined;
      if (row === undefined) return null;
      const currency = row.currency as CurrencyCode;
      return {
        balance: money(BigInt(row.derived), currency),
        threshold: money(BigInt(row.threshold_amount), currency),
      };
    }
    return null;
  }
}

/**
 * PR-5: what a reseller's daily report renders, from its frozen facts. Null when the row is
 * not the kind asked about or its facts do not hold what the sentence names.
 */
export function resellerDailyReportValues(
  kind: CustomerNotificationKind,
  rowKind: string,
  facts: Record<string, unknown>,
): TemplateValues | null {
  if (kind === 'RESELLER_WEB_EXPIRING_DIGEST' && rowKind === 'EXPIRING_DIGEST') {
    const lines = Array.isArray(facts['lines']) ? facts['lines'].map(String) : null;
    if (lines === null || lines.length === 0) return null;
    return { count: Number(facts['count'] ?? lines.length), list: lines.join('\n') };
  }
  if (kind === 'RESELLER_WEB_DAILY_SALES' && rowKind === 'DAILY_SALES') {
    const day = typeof facts['day'] === 'string' ? new Date(facts['day']) : null;
    const amount = typeof facts['amountMinor'] === 'string' ? facts['amountMinor'] : null;
    const currency = typeof facts['currency'] === 'string' ? facts['currency'] : null;
    if (day === null || Number.isNaN(day.getTime()) || amount === null || currency === null) {
      return null;
    }
    return {
      date: day,
      count: Number(facts['count'] ?? 0),
      amount: money(BigInt(amount), currency as CurrencyCode),
    };
  }
  return null;
}
