import { and, asc, eq, gt, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import { CUSTOMER_NOTIFICATION_KINDS, CUSTOMER_NOTIFICATION_QUIET_HOURS } from '@nexa/contracts';
import type {
  BotInstanceId,
  CustomerNotificationKind,
  CustomerNotificationState,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { customerNotifications, customers } from '../../../../infrastructure/persistence/schema.js';
import type {
  CustomerNotificationEnqueue,
  CustomerNotificationRecord,
  CustomerNotificationRepository,
} from '../application/ports.js';
import { REMINDER_RATE_HOUR_MS, REMINDER_RATE_MINUTE_MS } from '../application/reminder-rate.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

type Row = typeof customerNotifications.$inferSelect;

/**
 * HF-A9: the kinds quiet hours hold — the reminders. Everything else is IMMEDIATE: a reply,
 * a payment or order outcome, a ticket answer. See `claimDue`'s ordering.
 */
const QUIET_KINDS: readonly CustomerNotificationKind[] = CUSTOMER_NOTIFICATION_KINDS.filter(
  (kind) => CUSTOMER_NOTIFICATION_QUIET_HOURS[kind],
);

function toRecord(row: Row): CustomerNotificationRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    customerId: row.customerId as UserId,
    botInstanceId: row.botInstanceId as BotInstanceId,
    kind: row.kind as CustomerNotificationKind,
    subjectId: row.subjectId,
    state: row.state as CustomerNotificationState,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    screenSettlingMs: row.screenSettlingMs,
    sendStartedAt: row.sendStartedAt,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
  };
}

/**
 * The lane's storage. Every write is a CONDITIONAL UPDATE naming the state it moves from.
 *
 * There is no `setState`, for the reason ADR 0028 gives about the recovery lane and that
 * applies unchanged here: that one mechanism is what makes a replay, a double-click and
 * two dispatcher replicas all safe, and a convenience setter would quietly remove it
 * from all three.
 */
@ScopeBound()
export class DrizzleCustomerNotificationRepository implements CustomerNotificationRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /**
   * Queues one, and answers whether this caller is the one that queued it.
   *
   * `ON CONFLICT DO NOTHING` against `customer_notifications_subject_key`. The returning
   * clause is what makes the answer truthful: a conflict returns no row, so `false`
   * means somebody already queued this exact fact. Told-once is the lane's contract and
   * this constraint is where it lives — not in a read-then-write in the service, which
   * two replicas would both pass.
   */
  async enqueue(
    scope: TenantContext,
    input: CustomerNotificationEnqueue,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .insert(customerNotifications)
      .values({
        id: input.id,
        tenantId,
        customerId: input.customerId,
        botInstanceId: input.botInstanceId,
        kind: input.kind,
        subjectId: input.subjectId,
        state: 'PENDING',
        attempts: 0,
        nextAttemptAt: input.nextAttemptAt ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: customerNotifications.id });
    return rows.length > 0;
  }

  async sweepState(
    scope: TenantContext,
    rateAt: Date | null,
  ): Promise<'PENDING' | 'RATE' | 'IDLE'> {
    const tenantId = requireTenantId(scope);
    // Skip only an initialized, current window with no alarm, no raises
    // and no fresh count that a changed threshold could turn into an alarm.
    const needsRate =
      rateAt === null
        ? sql`false`
        : sql`NOT EXISTS (
      SELECT 1 FROM customer_notification_rate_windows w
      LEFT JOIN customer_reminder_raise_counters c ON c.tenant_id = w.tenant_id
      WHERE w.tenant_id = ${tenantId} AND NOT w.burst_open AND w.hour_fresh = 0
        AND w.raised_seen >= coalesce(c.raised_total, 0)
        AND w.minute_started_at > ${new Date(rateAt.getTime() - REMINDER_RATE_MINUTE_MS)}
        AND w.hour_started_at > ${new Date(rateAt.getTime() - REMINDER_RATE_HOUR_MS)}
    )`;
    // Include leased sends and quiet holds. Either can need maintenance
    // even when nothing appears immediately deliverable.
    const [row] = (
      await this.exec().execute(sql`
      SELECT CASE
        WHEN EXISTS (SELECT 1 FROM customer_notifications
                      WHERE tenant_id = ${tenantId} AND state = 'PENDING') THEN 'PENDING'
        WHEN ${needsRate} THEN 'RATE'
        ELSE 'IDLE'
      END AS state`)
    ).rows;
    if (row?.state === 'IDLE' || row?.state === 'RATE') return row.state;
    return 'PENDING';
  }

  /**
   * Claims the due rows for this pass, oldest first, and leases them.
   *
   * A sub-select of candidates and a conditional UPDATE re-checking the SAME predicates,
   * which is `ServiceRepository.claimDeliveryDue`'s shape and defeats two replicas
   * without `SKIP LOCKED`: the loser blocks on the row lock, re-evaluates
   * `next_attempt_at` after the winner committed, finds it in the future and updates
   * nothing.
   *
   * The lease is the only thing written. `attempts` is untouched here and advanced by
   * `record`, so an attempt always means an outcome somebody saw — a pass that died
   * holding a lease would otherwise spend one on a message never submitted.
   */
  async claimDue(
    scope: TenantContext,
    now: Date,
    leaseUntil: Date,
    limit: number,
    tx?: unknown,
    only?: 'IMMEDIATE' | 'QUIET',
    exceptKinds: readonly CustomerNotificationKind[] = [],
  ): Promise<readonly CustomerNotificationRecord[]> {
    const tenantId = requireTenantId(scope);
    // Round 4 PR-H: one class of kinds, when the caller bounds the reminders separately.
    const quiet = inArray(customerNotifications.kind, [...QUIET_KINDS]);
    const kindClass = only === undefined ? undefined : only === 'QUIET' ? quiet : sql`NOT ${quiet}`;
    const ready = or(
      isNull(customerNotifications.nextAttemptAt),
      lte(customerNotifications.nextAttemptAt, now),
    );
    const due = this.exec(tx)
      .select({ id: customerNotifications.id })
      .from(customerNotifications)
      /*
       * Joined to the customer so a BLOCKED one is not due AT THE QUERY.
       *
       * The reasoning is `claimDeliveryDue`'s and it is worth repeating rather than
       * cross-referencing, because getting it wrong is silent: a row the pass picked up
       * and then declined would either burn an attempt against the ceiling — punishing
       * a customer for a moderation decision that may be reversed — or be skipped
       * without one, which returns the same row on every tick for ever and crowds out
       * notifications that could be delivered.
       */
      .innerJoin(
        customers,
        and(
          eq(customers.tenantId, customerNotifications.tenantId),
          eq(customers.id, customerNotifications.customerId),
        ),
      )
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.state, 'PENDING'),
          eq(customers.status, 'ACTIVE'),
          /*
           * A send nobody has accounted for is NOT due, whatever its lease says.
           *
           * `reapStranded` resolves such a row to `UNCONFIRMED`, and this predicate is
           * what stops the claim racing it: without it an expired lease makes a row
           * whose message may already have reached Telegram due again, which is the
           * duplicate the stamp exists to prevent.
           */
          isNull(customerNotifications.sendStartedAt),
          ready,
          kindClass,
          exceptKinds.length === 0
            ? undefined
            : notInArray(customerNotifications.kind, [...exceptKinds]),
        ),
      )
      /*
       * IMMEDIATE kinds first, then oldest first within each group (HF-A9, Codex review of
       * PR #107). When a quiet window ends, every reminder it held becomes due at the same
       * instant; oldest-first alone would let that backlog fill every slot of a bounded pass
       * ahead of a payment outcome, an order result or a ticket reply queued after it. A
       * reminder that waited all night can wait one more pass; the customer who just paid
       * cannot. The expression sorts only the due set the partial index already bounds.
       */
      .orderBy(
        sql`${inArray(customerNotifications.kind, [...QUIET_KINDS])}`,
        asc(customerNotifications.createdAt),
        asc(customerNotifications.id),
      )
      .limit(limit);

    /*
     * Selected first, in the ORDER BY's order, and claimed by id (Codex review of #108):
     * `UPDATE ... RETURNING` promises no order, and the dispatcher sends a batch in the
     * order it is handed — so a reply's file could leave before the reply's own text,
     * enqueued a moment earlier. The UPDATE repeats every predicate, so a row another
     * replica claimed in between is still not claimed twice.
     */
    const selected = await due;
    if (selected.length === 0) return [];
    const rows = await this.exec(tx)
      .update(customerNotifications)
      .set({ nextAttemptAt: leaseUntil, updatedAt: now })
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          inArray(
            customerNotifications.id,
            selected.map((row) => row.id),
          ),
          eq(customerNotifications.state, 'PENDING'),
          isNull(customerNotifications.sendStartedAt),
          ready,
        ),
      )
      .returning();
    // RETURNING has no order: hand the batch back in the SELECT's — immediate kinds first,
    // then oldest, then id — so a reply's text still precedes its file.
    const position = new Map(selected.map((row, index) => [String(row.id), index]));
    return rows
      .sort((a, b) => (position.get(String(a.id)) ?? 0) - (position.get(String(b.id)) ?? 0))
      .map(toRecord);
  }

  /** Stamps the send as in flight. `false` means somebody else moved the row first. */
  async markSendStarted(
    scope: TenantContext,
    id: string,
    now: Date,
    tx: TransactionScope,
    lease: Date | null,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customerNotifications)
      .set({ sendStartedAt: now, updatedAt: now })
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.id, id),
          eq(customerNotifications.state, 'PENDING'),
          isNull(customerNotifications.sendStartedAt),
          lease === null
            ? isNull(customerNotifications.nextAttemptAt)
            : and(
                eq(customerNotifications.nextAttemptAt, lease),
                gt(customerNotifications.nextAttemptAt, now),
              ),
        ),
      )
      .returning({ id: customerNotifications.id });
    return rows.length > 0;
  }

  /**
   * Records an observed outcome and spends one attempt.
   *
   * Moves only from `PENDING`, which is what makes a replay and a second replica safe:
   * whichever records first wins, and the other updates nothing. `send_started_at` is
   * cleared by the SAME statement, so the two can never disagree — a row with a stamp is
   * a send nobody has accounted for, and that is the only thing `reapStranded` may act
   * on.
   */
  async record(
    scope: TenantContext,
    id: string,
    to: CustomerNotificationState,
    stamps: {
      readonly resolvedAt: Date | null;
      readonly nextAttemptAt: Date | null;
      readonly supersession?: { readonly lease: Date | null; readonly policyDisabled: boolean };
      readonly renderedText?: string | null;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const claim = to === 'SUPERSEDED' ? stamps.supersession : undefined;
    if (to === 'SUPERSEDED' && !claim) return false;
    const rows = await this.exec(tx)
      .update(customerNotifications)
      .set({
        state: to,
        ...(claim?.policyDisabled ? { policySupersededAt: now } : {}),
        attempts: sql`${customerNotifications.attempts} + 1`,
        resolvedAt: stamps.resolvedAt,
        nextAttemptAt: stamps.nextAttemptAt,
        sendStartedAt: null,
        // R11 B1: the words of a DELIVERED message only (see `rendered_text`'s column note).
        ...(to === 'DELIVERED' && stamps.renderedText != null
          ? { renderedText: stamps.renderedText }
          : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.id, id),
          eq(customerNotifications.state, 'PENDING'),
          claim
            ? and(
                isNull(customerNotifications.sendStartedAt),
                claim.lease === null
                  ? isNull(customerNotifications.nextAttemptAt)
                  : and(
                      eq(customerNotifications.nextAttemptAt, claim.lease),
                      gt(customerNotifications.nextAttemptAt, now),
                    ),
                claim.policyDisabled
                  ? eq(customerNotifications.kind, 'SERVICE_AUTO_DELETE_WARNING')
                  : undefined,
              )
            : undefined,
        ),
      )
      .returning({ id: customerNotifications.id });
    return rows.length > 0;
  }

  async supersedePendingOfKinds(
    scope: TenantContext,
    kinds: readonly CustomerNotificationKind[],
    createdAtOrBefore: Date,
    now: Date,
    tx: TransactionScope,
  ): Promise<number> {
    if (kinds.length === 0) return 0;
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customerNotifications)
      .set({ state: 'SUPERSEDED', resolvedAt: now, nextAttemptAt: null, updatedAt: now })
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.state, 'PENDING'),
          isNull(customerNotifications.sendStartedAt),
          inArray(customerNotifications.kind, [...kinds]),
          lte(customerNotifications.createdAt, createdAtOrBefore),
        ),
      )
      .returning({ id: customerNotifications.id });
    return rows.length;
  }

  /**
   * Puts a claimed row back on the queue at `retryAt`: still `PENDING`, NO attempt spent.
   *
   * The whole method exists so that the attempt counter cannot move here. ADR 0030 §2
   * and audit §6b carry the argument for the rate-limit case; the consequence of the
   * alternative is that three bursts fail a message Telegram never rejected on its
   * merits, in exactly the conditions that produce bursts.
   *
   * `send_started_at` is cleared, because the send definitely did not happen. That is
   * the one place this differs from every other unresolved outcome, and it is why the
   * row becomes claimable again rather than waiting for `reapStranded`.
   *
   * Named for what it DOES rather than for the first caller that needed it. The Codex
   * review of PR #30 found the second: a customer blocked between the claim and the
   * contact lookup was recorded terminally `FAILED`, while the very same customer
   * blocked one moment earlier was simply not claimed — `claimDue` excludes them at the
   * query, and its comment argues at length that burning an attempt would punish a
   * customer for a moderation decision that may be reversed. Two halves of one rule
   * disagreeing, decided by a race. Both now defer.
   */
  async deferUntil(
    scope: TenantContext,
    id: string,
    retryAt: Date,
    now: Date,
    tx: TransactionScope,
    settling?: { readonly lease: Date | null; readonly stamp: Date | null },
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customerNotifications)
      .set({
        nextAttemptAt: retryAt,
        sendStartedAt: null,
        updatedAt: now,
        ...(settling !== undefined
          ? {
              screenSettlingMs: sql`${customerNotifications.screenSettlingMs} + ${Math.max(0, retryAt.getTime() - now.getTime())}`,
            }
          : {}),
      })
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.id, id),
          eq(customerNotifications.state, 'PENDING'),
          settling === undefined
            ? undefined
            : and(
                settling.lease === null
                  ? isNull(customerNotifications.nextAttemptAt)
                  : eq(customerNotifications.nextAttemptAt, settling.lease),
                settling.stamp === null
                  ? isNull(customerNotifications.sendStartedAt)
                  : eq(customerNotifications.sendStartedAt, settling.stamp),
              ),
        ),
      )
      .returning({ id: customerNotifications.id });
    return rows.length > 0;
  }

  /** See the port: `deferUntil` plus the quiet-hours mark, `updated_at = next_attempt_at`. */
  async holdUntil(
    scope: TenantContext,
    id: string,
    until: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customerNotifications)
      .set({ nextAttemptAt: until, sendStartedAt: null, updatedAt: until })
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.id, id),
          eq(customerNotifications.state, 'PENDING'),
        ),
      )
      .returning({ id: customerNotifications.id });
    return rows.length > 0;
  }

  /**
   * See the port. Bound the work and skip rows being changed by another transaction,
   * so one locked hold cannot delay unrelated deliveries in this pass.
   */
  async releaseQuietHolds(
    scope: TenantContext,
    kinds: readonly CustomerNotificationKind[],
    releaseAt: Date | null,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number> {
    if (kinds.length === 0 || limit <= 0) return 0;
    const tenantId = requireTenantId(scope);
    const db = this.exec(tx);
    const held = db.$with('quiet_holds').as(
      db
        .select({ id: customerNotifications.id })
        .from(customerNotifications)
        .where(
          and(
            eq(customerNotifications.tenantId, tenantId),
            eq(customerNotifications.state, 'PENDING'),
            isNull(customerNotifications.sendStartedAt),
            inArray(customerNotifications.kind, [...kinds]),
            // The mark: only `holdUntil` leaves these two equal on a waiting row.
            sql`${customerNotifications.updatedAt} = ${customerNotifications.nextAttemptAt}`,
            sql`${customerNotifications.nextAttemptAt} > ${releaseAt ?? now}`,
          ),
        )
        .limit(limit)
        .for('update', { skipLocked: true }),
    );
    const rows = await db
      .with(held)
      .update(customerNotifications)
      .set(
        releaseAt === null
          ? { nextAttemptAt: null, updatedAt: now }
          : { nextAttemptAt: releaseAt, updatedAt: releaseAt },
      )
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          inArray(customerNotifications.id, db.select({ id: held.id }).from(held)),
        ),
      )
      .returning({ id: customerNotifications.id });
    return rows.length;
  }

  /**
   * Resolves stranded sends to `UNCONFIRMED`, spending no attempt.
   *
   * A stamped row whose lease has run out was held by a process that died somewhere
   * between the stamp and the outcome, so the message MAY have arrived — and the rule
   * this lane inherits is that an unknown send is never retried automatically. Without
   * this the row would sit `PENDING` behind nothing but a lease and the next pass would
   * tell the customer again, which an ordinary container restart is enough to cause.
   */
  async reapStranded(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const stranded = this.exec(tx)
      .select({ id: customerNotifications.id })
      .from(customerNotifications)
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.state, 'PENDING'),
          sql`${customerNotifications.sendStartedAt} IS NOT NULL`,
          or(
            isNull(customerNotifications.nextAttemptAt),
            lte(customerNotifications.nextAttemptAt, now),
          ),
        ),
      )
      .limit(limit);

    const rows = await this.exec(tx)
      .update(customerNotifications)
      .set({
        state: 'UNCONFIRMED',
        resolvedAt: now,
        nextAttemptAt: null,
        sendStartedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          sql`${customerNotifications.id} IN ${stranded}`,
          eq(customerNotifications.state, 'PENDING'),
          sql`${customerNotifications.sendStartedAt} IS NOT NULL`,
        ),
      )
      .returning({ id: customerNotifications.id });
    return rows.length;
  }

  /** See the port. One conditional UPDATE; `false` when the row was already sent or moved. */
  async supersedeUnsent(
    scope: TenantContext,
    kind: CustomerNotificationKind,
    subjectId: string,
    now: Date,
    tx: TransactionScope,
    claim?: { id: string; lease: Date | null },
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(customerNotifications)
      .set({ state: 'SUPERSEDED', resolvedAt: now, nextAttemptAt: null, updatedAt: now })
      .where(
        and(
          eq(customerNotifications.tenantId, tenantId),
          eq(customerNotifications.kind, kind),
          eq(customerNotifications.subjectId, subjectId),
          eq(customerNotifications.state, 'PENDING'),
          claim === undefined
            ? undefined
            : and(
                eq(customerNotifications.id, claim.id),
                claim.lease === null
                  ? isNull(customerNotifications.nextAttemptAt)
                  : and(
                      eq(customerNotifications.nextAttemptAt, claim.lease),
                      gt(customerNotifications.nextAttemptAt, now),
                    ),
              ),
          isNull(customerNotifications.sendStartedAt),
        ),
      )
      .returning({ id: customerNotifications.id });
    return rows.length > 0;
  }
}
