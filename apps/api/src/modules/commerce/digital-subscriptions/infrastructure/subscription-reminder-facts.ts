import { sql } from 'drizzle-orm';
import type { TemplateValues } from '@nexa/contracts';
import type { Database } from '../../../../infrastructure/persistence/database.js';

const DAY_MS = 86_400_000;
/** After this long, «it ended» is no longer news. */
const ENDED_NOTICE_MS = 2 * DAY_MS;

interface Step {
  readonly days: number;
  readonly ends_at: string;
  readonly product_title: string;
  readonly holds: boolean;
}

/**
 * A reminder step with its subscription as it stands now. It holds only while the order is still
 * delivered, its end is still the one the step counted down to, and nobody turned reminders off.
 */
async function stepOf(db: Database, tenantId: string, id: string): Promise<Step | null> {
  const result = await db.execute(sql`
    SELECT r.days, r.ends_at, l.product_title,
           (s.reminders AND s.ends_at = r.ends_at AND f.state = 'DELIVERED') AS holds
      FROM dp_subscription_reminders r
      JOIN dp_subscriptions s ON s.tenant_id = r.tenant_id AND s.order_id = r.order_id
      JOIN dp_order_fulfillments f ON f.tenant_id = r.tenant_id AND f.order_id = r.order_id
      JOIN dp_order_lines l ON l.tenant_id = r.tenant_id AND l.order_id = r.order_id
     WHERE r.tenant_id = ${tenantId} AND r.id = ${id}
     LIMIT 1`);
  return (result.rows[0] as unknown as Step | undefined) ?? null;
}

export async function digitalSubscriptionReminderHolds(
  db: Database,
  tenantId: string,
  id: string,
  now: Date,
): Promise<boolean> {
  const step = await stepOf(db, tenantId, id);
  if (step?.holds !== true) return false;
  const past = now.getTime() - new Date(step.ends_at).getTime();
  return step.days === 0 ? past >= 0 && past < ENDED_NOTICE_MS : past < 0;
}

export async function digitalSubscriptionReminderValues(
  db: Database,
  tenantId: string,
  kind: 'DIGITAL_SUBSCRIPTION_ENDING' | 'DIGITAL_SUBSCRIPTION_ENDED',
  id: string,
  now: Date,
): Promise<TemplateValues | null> {
  const step = await stepOf(db, tenantId, id);
  if (step === null) return null;
  if (kind === 'DIGITAL_SUBSCRIPTION_ENDED') return { product: step.product_title };
  const until = new Date(step.ends_at);
  return {
    product: step.product_title,
    // What is left when it is sent: quiet hours may have held it.
    days: Math.max(1, Math.ceil((until.getTime() - now.getTime()) / DAY_MS)),
    until,
  };
}
