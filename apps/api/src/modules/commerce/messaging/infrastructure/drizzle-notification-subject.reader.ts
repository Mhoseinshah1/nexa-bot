import { RECOVERY_NOTIFICATIONS, recoveryKindOf } from '../../growth/application/ports.js';
import type { PurchaseRecoveryService } from '../../growth/application/purchase-recovery.service.js';
import { and, asc, eq, gt, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import type { CustomerNotificationKind, ServiceReminderKind, TenantContext } from '@nexa/contracts';
import {
  CUSTOMER_NOTIFICATION_PRECONDITIONS,
  DIRECT_MESSAGE_STALE_AFTER_MS,
  INCIDENT_NOTICE_STALE_AFTER_MS,
  EXPIRY_REMINDER_KINDS,
  EXPIRY_REMINDER_STATES,
  featureFlagDefinition,
  SERVICE_REMINDER_NOTIFICATION_KINDS,
  SERVICE_UNRESOLVED_PROVISION_STATES,
  USAGE_REMINDER_KINDS,
  USAGE_REMINDER_STATES,
} from '@nexa/contracts';
import { digitalSubscriptionReminderHolds } from '../../digital-subscriptions/infrastructure/subscription-reminder-facts.js';
import type { Database } from '../../../../infrastructure/persistence/database.js';
import { requireTenantId } from '../../../../infrastructure/persistence/unit-of-work.js';
import { importedServiceNoticeRefused } from '../../../../infrastructure/persistence/imported-notice-guard.js';
import { customerRemindersOptedOutRefused } from '../../../../infrastructure/persistence/reminder-opt-out-guard.js';
import {
  customerDirectMessages,
  customerNotifications,
  serviceOwnershipTransfers,
  services,
} from '../../../../infrastructure/persistence/schema.js';
import type { NotificationSubjectReader } from '../application/customer-notification.service.js';
import {
  resellerMinimumAchievedHolds,
  resellerMinimumReminderHolds,
} from '../../resellers/infrastructure/drizzle-reseller-minimum-facts.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/**
 * WP-A9: which service reminder a notification kind carries, inverted from the contract's
 * own map so a kind added there is answerable here the moment it is.
 */
const REMINDER_KIND_OF: ReadonlyMap<CustomerNotificationKind, ServiceReminderKind> = new Map(
  (
    Object.entries(SERVICE_REMINDER_NOTIFICATION_KINDS) as [
      ServiceReminderKind,
      CustomerNotificationKind,
    ][]
  ).map(([reminder, notification]) => [notification, reminder]),
);

/**
 * The instant a direct message written at or before is stale: `stillHolds` keeps a message
 * created AFTER it, and `lapsedSubjects` names one created AT or BEFORE it — one boundary.
 */
function directMessageStaleBefore(now: Date): Date {
  return new Date(now.getTime() - DIRECT_MESSAGE_STALE_AFTER_MS);
}

/** The kinds this reader has a branch for. Naming them is the second guard below. */
const ANSWERABLE_KINDS: readonly CustomerNotificationKind[] = [
  'SERVICE_PROVISION_DELAYED',
  'SERVICE_TRANSFER_RECEIVED',
  // WP-A9: every service reminder, the wallet alert and the two pending reminders.
  ...REMINDER_KIND_OF.keys(),
  'WALLET_LOW_BALANCE',
  // Answered from the step's row, its subscription and the order's delivery.
  'DIGITAL_SUBSCRIPTION_ENDING',
  'DIGITAL_SUBSCRIPTION_ENDED',
  'PAYMENT_PENDING_REMINDER',
  'ORDER_PENDING_REMINDER',
  // Round N R2: answered from the notice row, the reseller and the month's sales.
  'RESELLER_MINIMUM_REMINDER',
  // Round 5A-2: and the achievement, refused for a month an import predates.
  'RESELLER_MINIMUM_ACHIEVED',
  // Phase A2: answered from the direct message's own row.
  'DIRECT_MESSAGE',
  'DIRECT_MESSAGE_MEDIA',
  // Phase E3: answered from the notice row and its incident.
  'INCIDENT_NOTICE',
  // Round 10, D1: answered from the auto-renew run, its service, the consent and the ledger.
  'SERVICE_AUTO_RENEW_FUNDS_SHORT',
  'SERVICE_AUTO_RENEW_PRICE_CHANGED',
  // Round 11, C2: answered from the notification's customer and the reseller row.
  'RESELLER_EXPIRED',
  // PR-3: answered from the auto-delete run, its service's current cycle and the flag.
  'SERVICE_AUTO_DELETE_WARNING',
  // W10: answered by the recovery rule itself, from the order the message is about.
  ...Object.values(RECOVERY_NOTIFICATIONS),
];

/**
 * Whether a kind's fact is still true, read from the subject.
 *
 * TWO guards, and they close opposite directions of the same hole.
 *
 * Only the kinds `CUSTOMER_NOTIFICATION_PRECONDITIONS` marks `true` are ever asked, and
 * this asserts that rather than trusting it: a kind reaching here that the table says
 * needs no precondition is a caller bug, and answering `true` would hide it.
 *
 * The second is `ANSWERABLE_KINDS`, and it exists because the first one alone made a
 * false promise. This reader interrogates the `services` table and nothing else, so
 * before the list existed, marking a PAYMENT or ORDER kind `true` did not fail loudly:
 * it read `services` with a payment id, found no row, and returned `false` — and the
 * customer's message was SUPERSEDED and never sent, silently, which is the outcome this
 * whole lane exists to prevent. Naming the kinds this reader can actually answer makes
 * that a refusal instead, and `tests/integration/customer-notifications.test.ts`
 * requires every kind declaring a precondition to appear here.
 *
 * WP-A9 added the eight service reminder kinds, the wallet low-balance alert and the two
 * pending-payment reminders, each with its own branch over its own subject table (below).
 * Before it there were two. `SERVICE_TRANSFER_RECEIVED` (Package F) has its own branch
 * below, over the transfer row. `SERVICE_PROVISION_DELAYED` says "your service is taking
 * longer than expected", which stops being true the moment the service is `ACTIVE` —
 * and arriving a second after the subscription link would be worse than not arriving at
 * all. It is equally untrue once the service is `TERMINATED`, `EXPIRED` or `SUSPENDED`,
 * which is why the test is against `SERVICE_UNRESOLVED_PROVISION_STATES` rather than
 * against `!== 'ACTIVE'`. Every other kind is a terminal fact that an hour's delay does
 * not make false.
 */
@ScopeBound()
export class DrizzleNotificationSubjectReader implements NotificationSubjectReader {
  constructor(
    private readonly db: Database,
    /** W10: whether a purchase-recovery message is still due, by the rule that queued it. */
    private readonly recovery?: Pick<PurchaseRecoveryService, 'holds'>,
  ) {}

  async stillHolds(
    scope: TenantContext,
    kind: CustomerNotificationKind,
    subjectId: string,
    now: Date,
  ): Promise<boolean> {
    if (!CUSTOMER_NOTIFICATION_PRECONDITIONS[kind]) {
      throw new Error(
        `stillHolds asked about ${kind}, which declares no precondition. The dispatcher must not ask.`,
      );
    }
    if (!ANSWERABLE_KINDS.includes(kind)) {
      throw new Error(
        `stillHolds asked about ${kind}, which declares a precondition this reader cannot answer. ` +
          'Give it a branch, or declare no precondition.',
      );
    }

    const tenantId = requireTenantId(scope);

    const reminder = REMINDER_KIND_OF.get(kind);
    if (reminder !== undefined) return this.reminderHolds(tenantId, reminder, subjectId, now);
    if (recoveryKindOf(kind) !== null) {
      return (await this.recovery?.holds(scope, kind, subjectId, now)) ?? false;
    }
    if (kind === 'WALLET_LOW_BALANCE') return this.walletStillLow(tenantId, subjectId, now);
    if (kind === 'DIGITAL_SUBSCRIPTION_ENDING' || kind === 'DIGITAL_SUBSCRIPTION_ENDED') {
      return digitalSubscriptionReminderHolds(this.db, tenantId, subjectId, now);
    }
    if (kind === 'PAYMENT_PENDING_REMINDER')
      return this.paymentStillPending(tenantId, subjectId, now);
    if (kind === 'ORDER_PENDING_REMINDER') return this.orderStillPending(tenantId, subjectId, now);
    if (kind === 'RESELLER_MINIMUM_REMINDER') {
      return resellerMinimumReminderHolds(this.db, tenantId, subjectId, now);
    }
    if (kind === 'RESELLER_MINIMUM_ACHIEVED') {
      return resellerMinimumAchievedHolds(this.db, tenantId, subjectId);
    }
    if (kind === 'DIRECT_MESSAGE' || kind === 'DIRECT_MESSAGE_MEDIA') {
      return this.directMessageFresh(tenantId, kind, subjectId, now);
    }
    if (kind === 'RESELLER_EXPIRED') return this.resellerExpiredHolds(tenantId, subjectId);
    if (kind === 'SERVICE_AUTO_RENEW_FUNDS_SHORT' || kind === 'SERVICE_AUTO_RENEW_PRICE_CHANGED') {
      return this.autoRenewNoticeHolds(tenantId, kind, subjectId, now);
    }
    if (kind === 'SERVICE_AUTO_DELETE_WARNING')
      return (await this.deletionWarningDisposition(scope, subjectId)) === 'SEND';
    /*
     * Phase E3: a notice holds while its incident is still SCHEDULED or ACTIVE and the
     * notice is younger than `INCIDENT_NOTICE_STALE_AFTER_MS` by the dispatcher's clock.
     * A cancelled or resolved window, or a notice held back a day, is superseded unsent.
     */
    if (kind === 'INCIDENT_NOTICE') {
      const result = await this.db.execute(sql`
        SELECT 1
          FROM incident_notices n
          JOIN incidents i ON i.tenant_id = n.tenant_id AND i.id = n.incident_id
         WHERE n.tenant_id = ${tenantId}
           AND n.id = ${subjectId}
           AND i.status IN ('SCHEDULED', 'ACTIVE')
           AND n.created_at > ${new Date(now.getTime() - INCIDENT_NOTICE_STALE_AFTER_MS)}
         LIMIT 1`);
      return result.rows.length > 0;
    }

    /*
     * Package F: "a service was given to you" holds while the transfer's recipient still
     * owns the service. Its subject is the TRANSFER row, so this branch reads that row and
     * the service it names — never `services` by the subject id, which would find nothing
     * and supersede every such message. A service passed on again, or a transfer row that
     * is not there, is SUPERSEDED: nothing is announced that the recipient does not have.
     */
    if (kind === 'SERVICE_TRANSFER_RECEIVED') {
      const [held] = await this.db
        .select({ id: serviceOwnershipTransfers.id })
        .from(serviceOwnershipTransfers)
        .innerJoin(
          services,
          and(
            eq(services.tenantId, serviceOwnershipTransfers.tenantId),
            eq(services.id, serviceOwnershipTransfers.serviceId),
            eq(services.customerId, serviceOwnershipTransfers.toCustomerId),
          ),
        )
        .where(
          and(
            eq(serviceOwnershipTransfers.tenantId, tenantId),
            eq(serviceOwnershipTransfers.id, subjectId),
          ),
        )
        .limit(1);
      return held !== undefined;
    }

    const [row] = await this.db
      .select({ state: services.state })
      .from(services)
      .where(and(eq(services.tenantId, tenantId), eq(services.id, subjectId)))
      .limit(1);

    /*
     * A service that is gone is not delayed either.
     *
     * `false` rather than `true`, so the row is SUPERSEDED rather than sent. Telling a
     * customer their provisioning is slow for a service no longer in the table is the
     * fabricated claim this codebase refuses, and the absence is the evidence.
     */
    if (row === undefined) return false;
    /*
     * The states that ARE unresolved provisioning, not "everything except ACTIVE".
     *
     * `TERMINATE` is legal from `PENDING_PROVISION` and from `UNRECONCILED`, so a
     * queued delay notice can be claimed after the customer ended the service — and a
     * not-ACTIVE test would then tell them their provisioning was taking longer than
     * expected for a service they had already terminated. `EXPIRED` and `SUSPENDED`
     * are the same mistake one state over. Found by the Codex review of PR #30.
     */
    return (SERVICE_UNRESOLVED_PROVISION_STATES as readonly string[]).includes(row.state);
  }

  /**
   * WP-A9: a service reminder holds while the service still has the PERIOD it was raised
   * against, in a state its family speaks about.
   *
   * Read by the REMINDER's id and joined to the service it names — never `services` by the
   * subject id, which would find nothing and supersede every reminder in silence. The
   * period comparison is `IS NOT DISTINCT FROM` in SQL, for the microsecond reason
   * `ServiceReminderBasis` gives: a deadline read into a `Date` and compared in JavaScript
   * would differ from the column it came from, and every reminder would be superseded.
   *
   *   - Every kind: the deadline is the one the reminder was raised against. A RENEW or an
   *     ADD_TIME moves it, and "expires in one day" about the old deadline is superseded.
   *   - The usage kinds: the allowance too — an ADD_TRAFFIC re-arms them — and the service
   *     still ACTIVE or SUSPENDED.
   *   - The expiry kinds: the service still in `EXPIRY_REMINDER_STATES`, so a terminated
   *     service is told nothing; and every ADVANCE warning needs its deadline still ahead,
   *     because "one day left" delivered after the deadline is false. `EXPIRED` needs no
   *     such test: its basis IS a deadline in the past.
   *   - HF-A9: no MORE URGENT slot of the same family has been raised for the same period
   *     since. The sweep already refuses to raise a less urgent slot after a more urgent one
   *     (it records the prefix); this is the same rule for a message still QUEUED when the
   *     more urgent one was raised. Quiet hours make that the ordinary case — "expires
   *     tomorrow" raised at 23:30 and held, then "expires today" raised at local midnight
   *     and held — and releasing both at the window's end would tell the customer something
   *     already false beside something true. The older one is superseded; the more urgent
   *     one is what they are told. "Raised" by the dispatcher's own clock: `raised_at` is
   *     the sweep's `Clock`, so only news that exists at the moment of sending counts.
   *
   *   - Round 11, B6: the customer has not turned the reminders off (and the installation
   *     honours it). A reminder raised before they did, still queued, is superseded here —
   *     `customerRemindersOptedOutRefused`.
   *
   * A reminder row that is gone is `false`: nothing is announced about a subject that does
   * not exist.
   */
  private async reminderHolds(
    tenantId: string,
    reminder: ServiceReminderKind,
    subjectId: string,
    now: Date,
  ): Promise<boolean> {
    const expiry = (EXPIRY_REMINDER_KINDS as readonly string[]).includes(reminder);
    const states = expiry ? EXPIRY_REMINDER_STATES : USAGE_REMINDER_STATES;
    const advance = expiry && reminder !== 'EXPIRED';
    // Both families are listed least urgent first; the slots after this one are the later news.
    const family: readonly string[] = expiry ? EXPIRY_REMINDER_KINDS : USAGE_REMINDER_KINDS;
    const moreUrgent = family.slice(family.indexOf(reminder) + 1);
    const result = await this.db.execute(sql`
      SELECT 1
      FROM service_reminders r
      JOIN services s ON s.tenant_id = r.tenant_id AND s.id = r.service_id
      WHERE r.tenant_id = ${tenantId}
        AND r.id = ${subjectId}
        AND r.basis_expires_at IS NOT DISTINCT FROM s.expires_at
        AND s.state = ANY(${sql.param([...states])}::text[])
        ${expiry ? sql`` : sql`AND r.basis_traffic_limit_bytes = s.traffic_limit_bytes`}
        AND NOT ${importedServiceNoticeRefused(expiry ? 'EXPIRY' : 'USAGE')}
        AND NOT ${customerRemindersOptedOutRefused()}
        ${advance ? sql`AND s.expires_at > ${now}` : sql``}
        ${
          moreUrgent.length === 0
            ? sql``
            : sql`AND NOT EXISTS (
                SELECT 1 FROM service_reminders later
                WHERE later.tenant_id = r.tenant_id
                  AND later.service_id = r.service_id
                  AND later.kind = ANY(${sql.param(moreUrgent)}::text[])
                  AND later.basis_expires_at IS NOT DISTINCT FROM r.basis_expires_at
                  AND later.raised_at <= ${now}
                  ${expiry ? sql`` : sql`AND later.basis_traffic_limit_bytes = r.basis_traffic_limit_bytes`}
              )`
        }
      LIMIT 1
    `);
    return result.rows.length > 0;
  }

  /**
   * WP-A9: "your balance is low" holds while the ledger still says so.
   *
   * The balance is DERIVED, here as everywhere — the sum of the wallet's entries in the
   * alert's currency — and compared with the threshold the alert recorded rather than
   * today's setting, so an operator moving the threshold afterwards changes nothing about
   * a message already owed. A top-up that landed before the send supersedes it.
   *
   * HF-A9: so does a LATER crossing of the same wallet raised by now. A wallet that
   * recovered and fell again while the first alert was held by quiet hours has two alerts
   * queued, and releasing both at the window's end would tell the customer the same thing
   * twice; the later one is the one that describes the wallet now.
   */
  /**
   * Round 10, D1: an automatic-renewal notice holds while its period is still the service's
   * period (not renewed since, automatically or by hand — `expires_at` is the run's basis, an
   * exact `timestamptz` comparison in SQL), the service still belongs to the customer the run
   * was for and their consent is still on, and the run still states the kind's fact:
   *
   *   - FUNDS_SHORT: the run is `FUNDS_SHORT`, the deadline is still ahead (a "top up before
   *     the deadline" after it is false), the feature is still on, and the wallet still does
   *     NOT cover the quote — re-derived from the ledger, never a stored balance.
   *   - PRICE_CHANGED: the run was refused for its price.
   *
   * A run that is gone is `false`: nothing is announced about a subject that does not exist.
   */
  /**
   * Round 11, C2: the notice (its subject is a per-suspension id) belongs to a customer; it
   * holds while that customer's reseller is still SUSPENDED by the expiry. An extension, a
   * manual re-activation or a cleared standing makes the sentence false, so it is not sent.
   *
   * It must also be THIS suspension's notice. The sweep stamps the row's `expiry_suspended_at`
   * and queues the notice with the same clock reading in one transaction, so the notice's
   * `created_at` is the generation marker: a reseller that expired, was extended and expired
   * again while delivery was held has two queued notices, and only the one whose
   * `created_at` equals the current `expiry_suspended_at` describes the suspension in force.
   * The earlier one is superseded unsent instead of telling the reseller twice.
   */
  private async resellerExpiredHolds(tenantId: string, subjectId: string): Promise<boolean> {
    const result = await this.db.execute(sql`
      SELECT 1
        FROM customer_notifications n
        JOIN resellers r ON r.tenant_id = n.tenant_id AND r.customer_id = n.customer_id
       WHERE n.tenant_id = ${tenantId}
         AND n.kind = 'RESELLER_EXPIRED'
         AND n.subject_id = ${subjectId}
         AND r.status = 'SUSPENDED'
         AND r.expiry_suspended_at IS NOT NULL
         AND n.created_at = r.expiry_suspended_at
       LIMIT 1`);
    return result.rows.length > 0;
  }

  /**
   * PR-3: "this service will be deleted" holds while the cycle is still SCHEDULED, the service
   * is still in the cycle's state since the cycle's moment (not renewed, resumed or
   * terminated), still owned by the customer it was scheduled under (not transferred), and the
   * feature is on.
   */
  async deletionWarningDisposition(
    scope: TenantContext,
    subjectId: string,
  ): Promise<'SEND' | 'DISABLED' | 'STALE'> {
    const tenantId = requireTenantId(scope);
    // One snapshot distinguishes a valid cycle with its cause explicitly disabled
    // from a stale subject or emergency pause. Never infer the cause after dispatch.
    const result = await this.db.execute(sql`
      SELECT v.value='0'::jsonb AS disabled
        FROM service_auto_delete_runs r
        JOIN services s
          ON s.tenant_id = r.tenant_id AND s.id = r.service_id
         AND nexa_deletion_clock(s, r.cause) = r.cycle_since
         AND s.panel_id = r.panel_id AND s.provider_username = r.service_label
         AND s.customer_id = r.customer_id
        JOIN setting_values v ON v.tenant_id=r.tenant_id AND v.setting_key=CASE r.cause
             WHEN 'TRAFFIC' THEN 'service.auto_delete.after_traffic_days'
             WHEN 'TIME' THEN 'service.auto_delete.after_time_days'
             ELSE 'service.auto_delete.after_suspend_days' END
         AND jsonb_typeof(v.value)='number' AND v.value>='0'::jsonb
       WHERE r.tenant_id = ${tenantId}
         AND r.id = ${subjectId}
         AND r.state = 'SCHEDULED'
         AND NOT EXISTS (SELECT 1 FROM setting_values pause WHERE pause.tenant_id=r.tenant_id
           AND pause.setting_key='customer_notices.pause_automated' AND pause.value='true'::jsonb)
         AND COALESCE((SELECT f.enabled FROM feature_flag_states f
                        WHERE f.tenant_id = r.tenant_id AND f.flag_key = 'service_auto_delete'),
                      ${featureFlagDefinition('service_auto_delete').defaultEnabled})
       LIMIT 1`);
    const row = result.rows[0];
    return !row ? 'STALE' : row['disabled'] === true ? 'DISABLED' : 'SEND';
  }

  private async autoRenewNoticeHolds(
    tenantId: string,
    kind: 'SERVICE_AUTO_RENEW_FUNDS_SHORT' | 'SERVICE_AUTO_RENEW_PRICE_CHANGED',
    subjectId: string,
    now: Date,
  ): Promise<boolean> {
    const fact =
      kind === 'SERVICE_AUTO_RENEW_FUNDS_SHORT'
        ? sql`r.state = 'FUNDS_SHORT'
              AND r.basis_expires_at > ${now}
              AND COALESCE((SELECT f.enabled FROM feature_flag_states f
                             WHERE f.tenant_id = r.tenant_id AND f.flag_key = 'service_auto_renew'),
                           ${featureFlagDefinition('service_auto_renew').defaultEnabled})
              AND r.quoted_total_minor IS NOT NULL
              AND (SELECT COALESCE(SUM(CASE WHEN e.direction = 'CREDIT' THEN e.amount
                                            ELSE -e.amount END), 0)
                     FROM wallet_entries e
                    WHERE e.tenant_id = r.tenant_id AND e.customer_id = r.customer_id
                      AND e.currency = r.quoted_currency) < r.quoted_total_minor`
        : sql`r.state = 'REFUSED' AND r.refusal = 'PRICE_ROSE'`;
    const result = await this.db.execute(sql`
      SELECT 1
        FROM service_auto_renew_runs r
        JOIN services s
          ON s.tenant_id = r.tenant_id AND s.id = r.service_id
         AND s.customer_id = r.customer_id
         AND s.expires_at = r.basis_expires_at
        JOIN service_auto_renew_preferences p
          ON p.tenant_id = r.tenant_id AND p.service_id = r.service_id
         AND p.customer_id = r.customer_id AND p.enabled
       WHERE r.tenant_id = ${tenantId}
         AND r.id = ${subjectId}
         AND ${fact}
       LIMIT 1`);
    return result.rows.length > 0;
  }

  private async walletStillLow(tenantId: string, subjectId: string, now: Date): Promise<boolean> {
    const result = await this.db.execute(sql`
      SELECT 1
      FROM wallet_threshold_alerts a
      WHERE a.tenant_id = ${tenantId}
        AND a.id = ${subjectId}
        AND (
          SELECT COALESCE(SUM(CASE WHEN e.direction = 'CREDIT' THEN e.amount ELSE -e.amount END), 0)
          FROM wallet_entries e
          WHERE e.tenant_id = a.tenant_id
            AND e.customer_id = a.customer_id
            AND e.currency = a.currency
        ) < a.threshold_amount
        AND NOT EXISTS (
          SELECT 1 FROM wallet_threshold_alerts later
          WHERE later.tenant_id = a.tenant_id
            AND later.customer_id = a.customer_id
            AND later.currency = a.currency
            AND (later.crossed_at, later.crossing_entry_id) > (a.crossed_at, a.crossing_entry_id)
            AND later.raised_at <= ${now}
        )
      LIMIT 1
    `);
    return result.rows.length > 0;
  }

  /**
   * See the port. The direct-message kinds and the incident notice — the preconditions that
   * lapse by the clock or by another record's end — read against the SAME instant `directMessageFresh` compares with, so
   * the two can only agree: a row named here is one `stillHolds` would answer `false`.
   * Whatever the customer's status; that is the point.
   */
  async lapsedSubjects(
    scope: TenantContext,
    now: Date,
    limit: number,
  ): Promise<readonly { readonly kind: CustomerNotificationKind; readonly subjectId: string }[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.db
      .select({ kind: customerNotifications.kind, subjectId: customerNotifications.subjectId })
      .from(customerNotifications)
      .innerJoin(
        customerDirectMessages,
        and(
          eq(customerDirectMessages.tenantId, customerNotifications.tenantId),
          eq(customerDirectMessages.id, customerNotifications.subjectId),
        ),
      )
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          inArray(customerNotifications.kind, ['DIRECT_MESSAGE', 'DIRECT_MESSAGE_MEDIA']),
          eq(customerNotifications.state, 'PENDING'),
          isNull(customerNotifications.sendStartedAt),
          lte(customerDirectMessages.createdAt, directMessageStaleBefore(now)),
        ),
      )
      .orderBy(asc(customerDirectMessages.createdAt), asc(customerDirectMessages.id))
      .limit(limit);
    /*
     * Phase E3: an incident notice lapses the same way — when its incident is no longer
     * SCHEDULED or ACTIVE, or it is older than `INCIDENT_NOTICE_STALE_AFTER_MS` — and a
     * customer who stays blocked would otherwise hold it QUEUED for ever (Codex, #162).
     * The exact negation of the `INCIDENT_NOTICE` branch of `stillHolds`, same instant.
     */
    const notices = await this.db.execute(sql`
      SELECT cn.kind, cn.subject_id, n.created_at AS queued_at
        FROM customer_notifications cn
        JOIN incident_notices n ON n.tenant_id = cn.tenant_id AND n.id = cn.subject_id
        JOIN incidents i ON i.tenant_id = n.tenant_id AND i.id = n.incident_id
       WHERE cn.tenant_id = ${tenantId}
         AND cn.kind = 'INCIDENT_NOTICE'
         AND cn.state = 'PENDING'
         AND cn.send_started_at IS NULL
         AND (i.status NOT IN ('SCHEDULED', 'ACTIVE')
              OR n.created_at <= ${new Date(now.getTime() - INCIDENT_NOTICE_STALE_AFTER_MS)})
       UNION ALL
       -- A blocked customer never reaches the regular pre-send relevance check.
       -- Retire only reminders with definitive expiry or a closed deletion cycle.
       -- A signed-in customer who later becomes active must not get an obsolete warning.
       SELECT cn.kind, cn.subject_id, cn.created_at AS queued_at
        FROM customer_notifications cn
        JOIN customers c ON c.tenant_id = cn.tenant_id AND c.id = cn.customer_id
       WHERE cn.tenant_id = ${tenantId}
         AND cn.state = 'PENDING' AND cn.send_started_at IS NULL
         AND c.status = 'BLOCKED'
         AND ((cn.kind = 'PAYMENT_PENDING_REMINDER' AND EXISTS (
           SELECT 1 FROM payments p WHERE p.tenant_id=cn.tenant_id AND p.id=cn.subject_id
             AND p.customer_id=cn.customer_id AND p.expires_at <= ${now}))
           OR (cn.kind = 'SERVICE_AUTO_DELETE_WARNING' AND EXISTS (
           SELECT 1 FROM service_auto_delete_runs r WHERE r.tenant_id=cn.tenant_id AND r.id=cn.subject_id
             AND r.customer_id=cn.customer_id AND r.state <> 'SCHEDULED')))
       ORDER BY queued_at, subject_id
       LIMIT ${Math.max(0, limit - rows.length)}`);
    return [
      ...rows.map((row) => ({
        kind: row.kind as CustomerNotificationKind,
        subjectId: row.subjectId,
      })),
      ...(notices.rows as { kind: string; subject_id: string }[]).map((row) => ({
        kind: row.kind as CustomerNotificationKind,
        subjectId: row.subject_id,
      })),
    ];
  }

  /**
   * Phase A2: what an operator wrote holds while it is younger than
   * `DIRECT_MESSAGE_STALE_AFTER_MS` — by the dispatcher's clock, half-open — and is the
   * kind its row says it is. Read by the MESSAGE's id from its own table, never another
   * table by the subject id. A row that is not there is `false`: nothing is sent about it.
   */
  private async directMessageFresh(
    tenantId: string,
    kind: 'DIRECT_MESSAGE' | 'DIRECT_MESSAGE_MEDIA',
    subjectId: string,
    now: Date,
  ): Promise<boolean> {
    const since = directMessageStaleBefore(now);
    const [row] = await this.db
      .select({ id: customerDirectMessages.id })
      .from(customerDirectMessages)
      .where(
        and(
          eq(customerDirectMessages.tenantId, tenantId),
          eq(customerDirectMessages.id, subjectId),
          kind === 'DIRECT_MESSAGE'
            ? eq(customerDirectMessages.contentKind, 'TEXT')
            : ne(customerDirectMessages.contentKind, 'TEXT'),
          gt(customerDirectMessages.createdAt, since),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /**
   * WP-A9: a pending-payment reminder holds while the payment can still be completed and
   * the customer has not already acted on it.
   *
   * PENDING, a manual transfer, before its deadline, with no "I have paid" signal and no
   * receipt filed. Anything else — confirmed, rejected, cancelled, expired, a receipt
   * under review — and a reminder to pay would be wrong, so it is SUPERSEDED.
   */
  private async paymentStillPending(
    tenantId: string,
    subjectId: string,
    now: Date,
  ): Promise<boolean> {
    const result = await this.db.execute(sql`
      SELECT 1
      FROM payments p
      WHERE p.tenant_id = ${tenantId}
        AND p.id = ${subjectId}
        AND p.state = 'PENDING'
        AND p.method = 'MANUAL_TRANSFER'
        AND p.expires_at IS NOT NULL
        AND p.expires_at > ${now}
        AND p.customer_signalled_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM payment_receipts pr
          WHERE pr.tenant_id = p.tenant_id AND pr.payment_id = p.id
        )
      LIMIT 1
    `);
    return result.rows.length > 0;
  }

  /**
   * WP-A9: an unpaid-order reminder holds while the order is still awaiting payment before
   * its deadline and no payment for it is under way or unresolved — a PENDING transfer has
   * its own reminder, and one whose outcome is UNKNOWN must never be chased.
   */
  private async orderStillPending(
    tenantId: string,
    subjectId: string,
    now: Date,
  ): Promise<boolean> {
    const result = await this.db.execute(sql`
      SELECT 1
      FROM orders o
      WHERE o.tenant_id = ${tenantId}
        AND o.id = ${subjectId}
        AND o.state = 'AWAITING_PAYMENT'
        AND o.expires_at IS NOT NULL
        AND o.expires_at > ${now}
        AND NOT EXISTS (
          SELECT 1 FROM payments p
          WHERE p.tenant_id = o.tenant_id
            AND p.order_id = o.id
            AND p.state IN ('PENDING', 'CONFIRMED', 'UNKNOWN')
        )
      LIMIT 1
    `);
    return result.rows.length > 0;
  }
}
