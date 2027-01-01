import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import {
  isIdempotentMutation,
  isMutatingOperation,
  OPERATION_MAX_ATTEMPTS,
  OPERATION_STATES,
  OPERATION_TERMINAL_STATES,
  OPERATION_TYPES,
  TARGETED_OPERATION_TYPES,
  COMMERCE_ERROR_CODES,
  errors,
  operationTypeCarriesTarget,
} from '@nexa/contracts';
import type {
  OperationId,
  OperationState,
  OperationType,
  OrderId,
  PanelId,
  ProviderFailureKind,
  TenantContext,
  UserId,
} from '@nexa/contracts';
import type { Database, Executor } from '../../../../infrastructure/persistence/database.js';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import { provisioningOperations, services } from '../../../../infrastructure/persistence/schema.js';
import { redactStoredText } from '../../../../infrastructure/redaction.js';
import type {
  OperationClaim,
  OperationExclusions,
  OperationDraft,
  OperationRecord,
  OperationRepository,
} from '../application/ports.js';
import { BACKOFF_BASE_MS, RECONCILE_ROUNDS } from '../application/provision-executor.js';
import { ScopeBound } from '../../../../infrastructure/persistence/database-scope.js';

/** Local alias so the predicate below reads as the rule rather than as a constant. */
const MAX_ATTEMPTS = OPERATION_MAX_ATTEMPTS;

/**
 * The operation types that change nothing on the provider, DERIVED from the contract.
 *
 * Listed by asking `isMutatingOperation` rather than by writing the two names out,
 * because a hand-written copy is a second definition that the next operation type
 * silently falsifies — and the direction it fails in is the expensive one: a new
 * mutating type omitted from a hardcoded list would be treated as a read, and a read
 * whose answer was lost is resolved by retrying it.
 */
const NON_MUTATING_TYPES: readonly OperationType[] = OPERATION_TYPES.filter(
  (type) => !isMutatingOperation(type),
);
import { AUTO_DELETE_DISPATCH_LOCK_CLASS } from './pg-auto-delete-dispatch-lock.js';
import { automaticDeleteOrigin } from './drizzle-service-auto-delete.repository.js';

/**
 * The mutations a crash may simply be REPEATED, DERIVED from the contract the same way.
 *
 * `IDEMPOTENT_MUTATIONS` is not a judgement about these three operations; it is what
 * `docs/providers/marzban.md` measured against the panel binary — a repeated disable or
 * enable answers 200 with the same record, and a repeated delete answers 404, which
 * means the account is gone. Sending one twice is sending it once.
 */
/*
 * A commercial write (RENEW / ADD_TRAFFIC / ADD_TIME) is idempotent on the wire but is
 * NOT replayed after a crash mid-call (WP15 G2): the write may have landed, and a later
 * attempt that fails safely would refund an allowance the customer holds. It goes UNKNOWN
 * and is verified by a READ instead.
 */
const REPLAYABLE_MUTATION_TYPES: readonly OperationType[] = OPERATION_TYPES.filter(
  (type) =>
    isMutatingOperation(type) &&
    isIdempotentMutation(type) &&
    !(TARGETED_OPERATION_TYPES as readonly OperationType[]).includes(type),
);

const IS_AUTOMATIC_TERMINATE = sql`(${provisioningOperations.type} = 'TERMINATE' AND
      ${automaticDeleteOrigin(sql`${provisioningOperations.tenantId}`, {
        id: sql`${provisioningOperations.id}`,
        serviceId: sql`${provisioningOperations.serviceId}`,
        operationId: sql`${provisioningOperations.operationId}`,
      })})`;

function matchingClaim(expected: OperationClaim | undefined) {
  if (expected === undefined) return undefined;
  const op = provisioningOperations;
  if (expected.claimedBy !== null) {
    return and(
      eq(op.attempts, expected.attempts),
      eq(op.claimedBy, expected.claimedBy),
      sql`${op.leaseUntil} IS NOT DISTINCT FROM ${expected.leaseUntil}::timestamptz`,
    );
  }
  // Verification leases use next_attempt_at in place of a worker and execution lease.
  return and(
    eq(op.verificationAttempts, expected.verificationAttempts),
    sql`${op.nextAttemptAt} IS NOT DISTINCT FROM ${expected.nextAttemptAt}::timestamptz`,
  );
}

type Row = typeof provisioningOperations.$inferSelect;

/** The states `provisioning_operations_open_commercial_key` treats as open. */
const OPEN_COMMERCIAL_STATES = ['PLANNED', 'IN_FLIGHT', 'UNKNOWN'] as const;

function toRecord(row: Row): OperationRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    operationId: row.operationId as OperationId,
    serviceId: row.serviceId,
    orderId: row.orderId as OrderId | null,
    requestedByCustomerId: row.requestedByCustomerId as UserId | null,
    panelId: row.panelId as PanelId,
    type: row.type as OperationType,
    state: row.state as OperationState,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    claimedBy: row.claimedBy,
    leaseUntil: row.leaseUntil,
    callStartedAt: row.callStartedAt,
    pendingDurationDays: row.pendingDurationDays,
    /*
     * The two columns read back as ONE value, or as null when neither is set.
     *
     * `provisioning_operations_target_present_check` makes "neither set" impossible for
     * the three commercial types, and `..._target_check` makes "either set" impossible
     * for the other seven — so this reassembly is total: a commercial operation always
     * has a target and nothing else ever does. Reassembling rather than exposing two
     * nullable fields is the same rule the price pair follows: a caller must not be
     * able to read one half without noticing the other.
     */
    target:
      row.targetExpiresAt === null &&
      row.targetTrafficLimitBytes === null &&
      row.targetDeviceLimit === null &&
      row.targetLocationKey === null
        ? null
        : {
            expiresAt: row.targetExpiresAt,
            trafficLimitBytes: row.targetTrafficLimitBytes,
            deviceLimit: row.targetDeviceLimit,
            // WP-A6: only a `CHANGE_LOCATION` carries one, so every other target reads as before.
            ...(row.targetLocationKey === null ? {} : { locationKey: row.targetLocationKey }),
          },
    providerReference: row.providerReference,
    failureKind: row.failureKind as ProviderFailureKind | null,
    failureMessage: row.failureMessage,
    completedAt: row.completedAt,
    createAcceptedAt: row.createAcceptedAt,
    absenceObservedAt: row.absenceObservedAt,
    verificationAttempts: row.verificationAttempts,
    background: row.background,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Provisioning operations, in PostgreSQL.
 *
 * Three statements here carry the whole concurrency design, and none of them takes a
 * lock: `plan` is an upsert on the derived id, `claimDue` is a conditional UPDATE over
 * one row, and `releaseExpiredLeases` is a conditional UPDATE with the machine's guard
 * written out as a WHERE clause. Two replicas are the normal case on every rolling
 * update, and the correctness does not depend on there being one.
 */
@ScopeBound()
export class DrizzleOperationRepository implements OperationRepository {
  constructor(private readonly db: Database) {}

  private exec(tx?: unknown): Executor {
    return (tx as TransactionScope | undefined)?.tx ?? this.db;
  }

  /**
   * Plans an operation, or returns the one that already carries this derived id.
   *
   * `ON CONFLICT DO NOTHING` on `(tenant_id, operation_id)` and a read-back when it
   * fired. Returning the EXISTING row rather than throwing is what makes a retried
   * command idempotent at the only place it can be: the caller cannot tell whether it
   * or somebody else planned the operation, and does not need to.
   */
  async plan(
    scope: TenantContext,
    draft: OperationDraft,
    now: Date,
    tx: TransactionScope,
  ): Promise<OperationRecord> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .insert(provisioningOperations)
      .values({
        id: draft.id,
        tenantId,
        operationId: draft.operationId,
        serviceId: draft.serviceId,
        orderId: draft.orderId,
        requestedByCustomerId: draft.requestedByCustomerId,
        panelId: draft.panelId,
        type: draft.type,
        state: 'PLANNED',
        // The only later change is an ADD_TIME's date at its first provider call.
        targetExpiresAt: draft.target?.expiresAt ?? null,
        pendingDurationDays: draft.pendingDurationDays ?? null,
        targetTrafficLimitBytes: draft.target?.trafficLimitBytes ?? null,
        targetDeviceLimit: draft.target?.deviceLimit ?? null,
        targetLocationKey: draft.target?.locationKey ?? null,
        /*
         * Due NOW, stamped rather than left null.
         *
         * "Not yet attempted" used to be an ABSENCE, and an absence has no position in
         * an ordering: PostgreSQL's `ASC` is NULLS LAST, so a customer who had just
         * paid sorted behind every backed-off retry that had come due. Writing the time
         * makes the claim a plain FIFO over one comparable column, lets
         * `provisioning_operations_due_idx` serve the ordering exactly, and makes the
         * operations view able to say when a row became due without a special case.
         *
         * The `IS NULL` arm of the due predicate and the explicit `NULLS FIRST` in the
         * ordering both stay. Nothing writes a null here any more, and neither of them
         * costs anything — but an ordering that is only correct because of what happens
         * to be in the column is the kind of claim that rots quietly.
         */
        nextAttemptAt: draft.notBefore ?? now,
        /*
         * Migration P1: housekeeping only when the caller says so. The CHECK refuses it on
         * any other type and on a row a customer asked for, so a mistaken `true` fails
         * loudly instead of demoting somebody's work.
         */
        background: draft.background === true,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    const inserted = rows[0];
    if (inserted !== undefined) return toRecord(inserted);

    const existing =
      (await this.findByOperationId(scope, draft.operationId, tx)) ??
      /*
       * The OTHER unique index this insert can lose on.
       *
       * `provisioning_operations_open_provision_key` admits one open PROVISION per
       * service, so a second retry carrying a different idempotency key conflicts here
       * rather than on the derived id — and the read-back above finds nothing. Returning
       * the operation that won is the same answer for the same reason: the caller cannot
       * tell whether it or somebody else planned the attempt, and does not need to.
       */
      (await this.findOpen(scope, draft.serviceId, draft.type, tx));

    /*
     * The THIRD index this insert can lose on, and the only one whose loss is a
     * refusal rather than an idempotent win.
     *
     * `provisioning_operations_open_commercial_key` admits one open commercial action
     * per service across all three types, so a `RENEW` planned while an `ADD_TRAFFIC`
     * is still open conflicts here — and neither read above finds it, because the
     * derived id is different and `findOpen` is asked for the wrong type.
     *
     * Returning the operation that won would be wrong in a way the other two are not:
     * the caller asked for a renewal and would be handed somebody else's top-up. So
     * this is the NAMED refusal `planCommercialAction` raises from its own read, raised
     * again from the one place that is proof against two replicas settling at once. The
     * application check is the fast path; this is the correct one.
     */
    if (existing === null && operationTypeCarriesTarget(draft.type)) {
      const open = await this.findOpenCommercial(scope, draft.serviceId, tx);
      if (open !== null) {
        throw errors.conflict(
          COMMERCE_ERROR_CODES.SERVICE_ACTION_IN_PROGRESS,
          'This service already has an action waiting to be applied.',
          { operationId: open.operationId },
        );
      }
    }

    if (existing === null) {
      /*
       * The insert conflicted and the row is not there.
       *
       * Unreachable inside one transaction, and refused rather than retried: the only
       * ways to get here are a conflict on a DIFFERENT constraint — which would mean
       * the primary key collided, so a caller reused an id — or a concurrent delete,
       * and `provisioning_operations` has no delete path. Silently planning again
       * would be the one outcome that could produce a second provider call.
       */
      throw new Error(
        `operation ${draft.operationId} conflicted on insert but does not exist; the id was reused`,
      );
    }
    return existing;
  }

  async findById(scope: TenantContext, id: string, tx?: unknown): Promise<OperationRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(provisioningOperations)
      .where(and(eq(provisioningOperations.tenantId, tenantId), eq(provisioningOperations.id, id)))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  /**
   * Terminal operations nobody has answered for, oldest first.
   *
   * The sweep behind `OperationOutcomeAnnouncer.announceDue`. Three predicates,
   * and each is load-bearing:
   *
   * - `state IN ('SUCCEEDED','ABANDONED')` — the terminal pair the announcer
   *   acts on. `FAILED` is deliberately absent: it is not terminal while
   *   attempts remain, and `UNKNOWN` never becomes an answer at all.
   * - `announced_at IS NULL` — nobody has spoken. The stamp is written in the
   *   same transaction as the enqueue, so a row that is NULL here is a row whose
   *   answer did not commit.
   * - `completed_at < before` — the grace. `completed_at` and not `updated_at`,
   *   because any bookkeeping write moves the latter and would keep pushing a
   *   stranded operation out of reach of its own sweep.
   *
   * Ordered by `completed_at` so the customer who has been waiting longest is
   * answered first, and bounded by `limit` because this runs every tick.
   *
   * No claim and no lease, unlike the executor's own discovery: `announce` is
   * idempotent by the stamp and by `customer_notifications_subject_key`, so two
   * replicas sweeping the same rows produce one message rather than a conflict
   * to arbitrate. A lease here would be machinery protecting against something
   * that is already safe.
   */
  /**
   * R3 item 9: whether an operation of this type ever SUCCEEDED on this service — the
   * delivery lane asks it of `ROTATE_SUBSCRIPTION` to tell a changed link from a new
   * service. A read of one indexed row, never a count.
   */
  async hasSucceeded(
    scope: TenantContext,
    serviceId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          eq(provisioningOperations.type, type),
          eq(provisioningOperations.state, 'SUCCEEDED'),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async dueForAnnouncement(
    scope: TenantContext,
    before: Date,
    limit: number,
    tx?: unknown,
  ): Promise<readonly string[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          /*
           * Terminal states: SUCCEEDED, ABANDONED, and a FAILED with no retry scheduled
           * (customer UX completion §H1). Rows that completed FAILED before that rule
           * were stamped by migration 0120, so the sweep announces no history.
           */
          or(
            inArray(provisioningOperations.state, ['SUCCEEDED', 'ABANDONED']),
            and(
              eq(provisioningOperations.state, 'FAILED'),
              isNull(provisioningOperations.nextAttemptAt),
            ),
          ),
          isNull(provisioningOperations.announcedAt),
          lt(provisioningOperations.completedAt, before),
        ),
      )
      .orderBy(asc(provisioningOperations.completedAt))
      .limit(limit);
    return rows.map((row) => row.id);
  }

  /**
   * Records that the customer has been answered about this operation.
   *
   * `announced_at IS NULL` in the predicate, so the FIRST writer wins and a
   * second does nothing — which is what makes two sweeping replicas safe without
   * a lease. It is not a transition and carries no `from` state, because the
   * operation's own state does not move: this records that somebody spoke, and
   * `docs/phase4j-audit.md` is explicit that whether an operation is terminal and
   * whether anybody has answered for it are different facts a crash can separate.
   *
   * `updated_at` is deliberately NOT touched. The row's business content has not
   * changed, and moving it would push the operation out of its own sweep window
   * if that window were ever keyed on it.
   */
  async markAnnounced(
    scope: TenantContext,
    operationId: string,
    now: Date,
    tx?: unknown,
  ): Promise<void> {
    const tenantId = requireTenantId(scope);
    await this.exec(tx)
      .update(provisioningOperations)
      .set({ announcedAt: now })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.id, operationId),
          isNull(provisioningOperations.announcedAt),
        ),
      );
  }

  async findByOperationId(
    scope: TenantContext,
    operationId: OperationId,
    tx?: unknown,
  ): Promise<OperationRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.operationId, operationId),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async findOpen(
    scope: TenantContext,
    serviceId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<OperationRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          eq(provisioningOperations.type, type),
          inArray(provisioningOperations.state, ['PLANNED', 'IN_FLIGHT']),
        ),
      )
      /*
       * Migration P1: somebody's own open operation before a scheduled one. A customer's
       * or an operator's read may sit beside the sweep's (the open-background index admits
       * that), and the request path must find ITS kind first or it would plan a second
       * interactive read beside the first.
       */
      .orderBy(asc(provisioningOperations.background), asc(provisioningOperations.createdAt))
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async countUntriedBackground(scope: TenantContext, tx?: unknown): Promise<number> {
    const tenantId = requireTenantId(scope);
    const [row] = await this.exec(tx)
      .select({ open: sql<number>`count(*)::int` })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.background, true),
          eq(provisioningOperations.state, 'PLANNED'),
          eq(provisioningOperations.attempts, 0),
        ),
      );
    return row?.open ?? 0;
  }

  async promoteBackground(
    scope: TenantContext,
    id: string,
    requestedByCustomerId: UserId | null,
    operationId: OperationId,
    now: Date,
    tx: TransactionScope,
  ): Promise<OperationRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({ background: false, requestedByCustomerId, operationId, updatedAt: now })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.id, id),
          eq(provisioningOperations.background, true),
          eq(provisioningOperations.state, 'PLANNED'),
        ),
      )
      .returning();
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async hasUnsettled(
    scope: TenantContext,
    serviceId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          eq(provisioningOperations.type, type),
          inArray(provisioningOperations.state, ['PLANNED', 'IN_FLIGHT', 'UNKNOWN']),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async lastSucceededCustomerRequest(
    scope: TenantContext,
    serviceId: string,
    customerId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<Date | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ createdAt: provisioningOperations.createdAt })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          eq(provisioningOperations.type, type),
          eq(provisioningOperations.requestedByCustomerId, customerId),
          eq(provisioningOperations.state, 'SUCCEEDED'),
        ),
      )
      .orderBy(desc(provisioningOperations.createdAt))
      .limit(1);
    return rows[0]?.createdAt ?? null;
  }

  async terminationUndecided(
    scope: TenantContext,
    serviceId: string,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          eq(provisioningOperations.type, 'TERMINATE'),
          notInArray(provisioningOperations.state, [...OPERATION_TERMINAL_STATES]),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async findOpenCommercial(
    scope: TenantContext,
    serviceId: string,
    tx?: unknown,
  ): Promise<OperationRecord | null> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          /*
           * The SAME three types and the SAME three states as
           * `provisioning_operations_open_commercial_key`, which is the rule this read
           * reports rather than enforces. `TARGETED_OPERATION_TYPES` is the contract's
           * own list, so the query and the index cannot drift apart silently.
           *
           * `UNKNOWN` is open (WP15 G2): a write whose answer was lost is being verified,
           * and a second purchase priced from the un-updated allowance would target the
           * same absolute value — two payments for one extension.
           */
          inArray(provisioningOperations.type, [...TARGETED_OPERATION_TYPES]),
          inArray(provisioningOperations.state, [...OPEN_COMMERCIAL_STATES]),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  private unresolvedStates() {
    return OPERATION_STATES.filter(
      (state) => !(OPERATION_TERMINAL_STATES as readonly string[]).includes(state),
    );
  }

  async pendingPurchases(scope: TenantContext, expected: ReadonlyMap<OrderId, OperationType>) {
    const tenantId = requireTenantId(scope);
    const ids = new Set<OrderId>();
    if (!expected.size) return ids;
    const op = provisioningOperations;
    const rows = await this.exec()
      .select({ id: op.orderId, type: op.type })
      .from(op)
      .where(
        and(
          eq(op.tenantId, tenantId),
          inArray(op.orderId, [...expected.keys()]),
          inArray(op.state, this.unresolvedStates()),
        ),
      );
    for (const row of rows) {
      if (row.id !== null && expected.get(row.id as OrderId) === row.type)
        ids.add(row.id as OrderId);
    }
    return ids;
  }

  async hasUnresolvedForOrder(
    scope: TenantContext,
    orderId: string,
    type: OperationType,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const unresolved = this.unresolvedStates();
    const rows = await this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.orderId, orderId),
          eq(provisioningOperations.type, type),
          // DERIVED from the contract's terminal list, so a state added later counts as
          // unresolved until somebody decides otherwise — the direction that holds money.
          inArray(provisioningOperations.state, unresolved),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async listForService(
    scope: TenantContext,
    serviceId: string,
    limit: number,
    tx?: unknown,
  ): Promise<readonly OperationRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
        ),
      )
      .orderBy(asc(provisioningOperations.createdAt), asc(provisioningOperations.id))
      .limit(limit);
    return rows.map(toRecord);
  }

  /**
   * The same rows, NEWEST first.
   *
   * A separate statement rather than a direction flag on `listForService`, because
   * that method's ascending order bounds a DECISION — `ProvisionerService` counts
   * provisioning cycles in the first 50 against a ceiling — and flipping it would
   * change which rows that count sees. The operator's history wants the other end.
   */
  async listRecentForService(
    scope: TenantContext,
    serviceId: string,
    limit: number,
    tx?: unknown,
  ): Promise<readonly OperationRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select()
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
        ),
      )
      .orderBy(desc(provisioningOperations.createdAt), desc(provisioningOperations.id))
      .limit(limit);
    return rows.map(toRecord);
  }

  /**
   * Takes one due operation for this worker, or reports there is none.
   *
   * The claim and the attempt increment are ONE statement, and that is not an
   * optimisation. A claim that did not count its attempt is a claim that can be
   * retried for ever — the ceiling would never be reached, and a permanently failing
   * operation would dial somebody's panel until an operator noticed.
   *
   * The row is chosen by a sub-select ordered by the due index and re-checked in the
   * WHERE clause, so two replicas racing the same candidate produce one winner: the
   * loser's `state = 'PLANNED'` predicate no longer holds. No `FOR UPDATE SKIP LOCKED`
   * and no advisory lock, for the reason CLAUDE.md gives about the monitor — nothing
   * about a claim is decided in a process.
   *
   * `attempts < OPERATION_MAX_ATTEMPTS` is in the predicate rather than checked after,
   * so an exhausted operation is not claimed at all. Checking afterwards would consume
   * a claim to discover the claim was not allowed.
   *
   * ## ONE operation in flight per SERVICE
   *
   * The `NOT EXISTS` below is what makes that true, and it is a WHERE clause rather
   * than a check in a process for the same reason everything else here is: two worker
   * replicas are the normal case on every rolling update.
   *
   * It was a no-op until this release, because the types that existed could not
   * coexist — `PROVISION` is legal only from `PENDING_PROVISION`, `RECONCILE` only from
   * `UNRECONCILED`, `SYNC_USAGE` only from `ACTIVE`, and a service is in one state. The
   * management operations broke that: `TERMINATE` is legal from every non-terminal
   * state, so a customer tapping "end my service" while its `PROVISION` is on the wire
   * gave two replicas two claimable operations for one service.
   *
   * What that produced is worth naming, because nothing else in the system would have
   * reported it: the terminate DELETEs an account that does not exist yet (404, which
   * is a success), the service goes `TERMINATED`, and then the create returns 200. The
   * create's own `transition('PENDING_PROVISION' -> 'ACTIVE')` correctly does nothing —
   * so the operation succeeds, no state is wrong, no error is raised, and an account
   * exists on somebody's panel that this installation has no row for. An orphan with a
   * green log on both sides.
   *
   * The clause blocks the SECOND claim rather than resolving the race, and that is the
   * right shape: the blocked operation is still PLANNED and is claimed on the next tick
   * once the first has finished, by which time the state check decides it on real
   * information instead of a guess about ordering.
   */
  async claimDue(
    scope: TenantContext,
    worker: string,
    now: Date,
    leaseUntil: Date,
    tx: TransactionScope,
    exclude?: OperationExclusions,
  ): Promise<OperationRecord | null> {
    const tenantId = requireTenantId(scope);
    const due = this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          exclude?.excludedPanels.length
            ? notInArray(provisioningOperations.panelId, [...exclude.excludedPanels])
            : undefined,
          exclude?.excludedServices.length
            ? notInArray(provisioningOperations.serviceId, [...exclude.excludedServices])
            : undefined,
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'PLANNED'),
          sql`${provisioningOperations.attempts} < ${MAX_ATTEMPTS}`,
          or(
            isNull(provisioningOperations.nextAttemptAt),
            lte(provisioningOperations.nextAttemptAt, now),
          ),
          /*
           * No sibling of this service is already in flight.
           *
           * Correlated on `service_id` and scoped to the tenant like every other
           * predicate here. `in_flight` is this same table under an alias, which is
           * what lets the sub-query see the row it must not collide with.
           */
          sql`NOT EXISTS (
            SELECT 1 FROM ${provisioningOperations} AS in_flight
            WHERE in_flight.tenant_id = ${provisioningOperations.tenantId}
              AND in_flight.service_id = ${provisioningOperations.serviceId}
              AND in_flight.state = 'IN_FLIGHT'
          )`,
        ),
      )
      /*
       * NULLS FIRST, explicitly, because PostgreSQL's ASC default is NULLS LAST.
       *
       * `plan` never sets `next_attempt_at`, so a freshly planned operation — a
       * customer who has just paid and is waiting — carries NULL. Under the default it
       * sorted BEHIND every backed-off retry that had come due, which is the exact
       * inversion the leading column exists to prevent: a backlog of failing operations
       * delayed every new order by a tick per ten of them.
       */
      .orderBy(
        /*
         * Migration P1 (H5): housekeeping LAST, before anything else is compared.
         *
         * Without this key the claim was oldest-first across every type, and `plan`
         * stamps `next_attempt_at` with the time it was planned — so a scheduled usage
         * read planned an hour ago outranked a create a customer paid for a second ago,
         * and a migration-sized backlog of reads put every new order a tick per ten reads
         * behind them. A strict class order, decided in the statement, so every replica
         * sees the same order and there is no process-local queue to disagree.
         *
         * `background` and nothing inferred: an operator's sync has no customer either,
         * and only the sweep's own reads are housekeeping. Within each class the order
         * is what it was — due time, then age — so a retry that has come due keeps its
         * place among its peers and never jumps a class.
         *
         * The reverse starvation is bounded by demand rather than by a quota: a
         * background row waits only while interactive work is DUE, and every interactive
         * row is either finished, backed off (not due) or retired at `MAX_ATTEMPTS`.
         */
        asc(provisioningOperations.background),
        sql`${provisioningOperations.nextAttemptAt} ASC NULLS FIRST`,
        asc(provisioningOperations.createdAt),
      )
      .limit(1);

    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        state: 'IN_FLIGHT',
        claimedBy: worker,
        leaseUntil,
        attempts: sql`${provisioningOperations.attempts} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'PLANNED'),
          sql`${provisioningOperations.id} IN ${due}`,
        ),
      )
      .returning();
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async renewLease(
    scope: TenantContext,
    operation: OperationRecord,
    at: Date,
    until: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const op = provisioningOperations;
    const rows = await this.exec(tx)
      .update(op)
      .set({ leaseUntil: until, updatedAt: at })
      .where(
        and(
          eq(op.tenantId, requireTenantId(scope)),
          eq(op.id, operation.id),
          eq(op.state, 'IN_FLIGHT'),
          matchingClaim(operation),
          sql`${op.leaseUntil} > ${at}`,
        ),
      )
      .returning({ id: op.id });
    return rows.length === 1;
  }

  async recordLateAcceptance(
    scope: TenantContext,
    operation: OperationRecord,
    at: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const op = provisioningOperations;
    await this.exec(tx)
      .update(op)
      // New evidence can overturn a previous "found without provenance" verdict.
      // Reopen one bounded read only once, on the first acceptance stamp.
      .set({
        createAcceptedAt: at,
        verificationAttempts: sql`LEAST(${op.verificationAttempts}, ${RECONCILE_ROUNDS - 1})`,
      })
      .where(
        and(
          eq(op.tenantId, requireTenantId(scope)),
          eq(op.id, operation.id),
          eq(op.type, 'PROVISION'),
          eq(op.attempts, operation.attempts),
          inArray(op.state, ['UNKNOWN', 'IN_FLIGHT']),
          isNull(op.createAcceptedAt),
          sql`${op.callStartedAt} IS NOT NULL`,
        ),
      );
  }

  /**
   * Stamps `call_started_at`, in a transaction of its own.
   *
   * The transaction must be the caller's OWN and must hold nothing else. Committing
   * this alongside the RESULT would mean a crash rolled it back, which is precisely
   * the case it exists to record: this column is the one fact that distinguishes "a
   * worker died before calling the provider" from "a worker died during the call", and
   * therefore the one fact that decides whether a lease expiry may safely hand the row
   * to somebody else.
   *
   * It used to take no transaction at all and write on the pool. That put it outside
   * `DrizzleUnitOfWork.run`, and therefore outside ADR-0028's quiesce gate — so a
   * restore found the provisioner still stamping rows in the database it was replacing.
   *
   * ## Why it is fenced on the LEASE and not just on the id
   *
   * It matched on the id and a null stamp alone, and that is not enough, because the
   * window between the claim and this statement is exactly the window a lease can
   * expire in. A worker that stalled past its lease — a long GC pause, a frozen
   * container, a slow database — is released by another replica's
   * `releaseExpiredLeases` (legal: nothing was stamped yet) and the operation is
   * claimed by a second worker. The stalled worker then wakes and stamps, because the
   * row still has no `call_started_at` and its id has not changed; the second worker's
   * own stamp then finds one and quietly does nothing. BOTH then call the provider.
   *
   * Two concurrent creates for one paid order is the single thing this phase exists to
   * prevent, so the stamp now asserts the whole claim: still `IN_FLIGHT`, still THIS
   * worker's, and the lease still in the future. It RETURNS whether it stamped, and the
   * executor makes no provider call when it did not — a refusal costs a tick, where
   * proceeding costs a customer a duplicate account.
   *
   * An expired-but-unreclaimed lease is refused too, deliberately. The row is about to
   * be released by the next sweep, so aborting hands it back cleanly; calling anyway
   * would race that sweep for the same outcome.
   */
  async markCallStarted(
    scope: TenantContext,
    id: string,
    worker: string,
    at: Date,
    tx: TransactionScope,
    addonExpiresAt?: Date,
    expectedClaim?: OperationClaim,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        callStartedAt: at,
        updatedAt: at,
        ...(addonExpiresAt === undefined
          ? {}
          : {
              targetExpiresAt: addonExpiresAt,
              pendingDurationDays: null,
            }),
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.id, id),
          eq(provisioningOperations.state, 'IN_FLIGHT'),
          eq(provisioningOperations.claimedBy, worker),
          matchingClaim(expectedClaim),
          sql`${provisioningOperations.leaseUntil} > ${at}`,
          isNull(provisioningOperations.callStartedAt),
          addonExpiresAt === undefined
            ? isNull(provisioningOperations.pendingDurationDays)
            : isNotNull(provisioningOperations.pendingDurationDays),
        ),
      )
      .returning({ id: provisioningOperations.id });
    return rows.length > 0;
  }

  async transition(
    scope: TenantContext,
    id: string,
    from: OperationState,
    to: OperationState,
    result: {
      readonly expectedClaim?: OperationClaim;
      readonly onlyBeforeCall?: true;
      readonly providerReference?: string | null;
      readonly failureKind?: ProviderFailureKind | null;
      readonly failureMessage?: string | null;
      readonly nextAttemptAt?: Date | null;
      readonly completedAt?: Date | null;
      readonly createAcceptedAt?: Date;
      readonly absenceObservedAt?: Date;
    },
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const terminal = to === 'SUCCEEDED' || to === 'FAILED' || to === 'ABANDONED';
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        state: to,
        ...(result.onlyBeforeCall === true
          ? { attempts: sql`GREATEST(${provisioningOperations.attempts} - 1, 0)` }
          : {}),
        ...(result.providerReference === undefined
          ? {}
          : { providerReference: result.providerReference }),
        ...(result.failureKind === undefined ? {} : { failureKind: result.failureKind }),
        // Redacted by content (FIX-04 S4): a failure note can carry a panel's
        // own error text, and the Web Admin reads this column back.
        ...(result.failureMessage === undefined
          ? {}
          : { failureMessage: redactStoredText(result.failureMessage) }),
        ...(result.nextAttemptAt === undefined ? {} : { nextAttemptAt: result.nextAttemptAt }),
        ...(result.createAcceptedAt === undefined
          ? {}
          : { createAcceptedAt: result.createAcceptedAt }),
        ...(result.absenceObservedAt === undefined
          ? {}
          : { absenceObservedAt: result.absenceObservedAt }),
        /*
         * `provisioning_operations_completed_check` binds the terminal states to this
         * stamp, so it is written by the same statement rather than left to a caller.
         * A non-terminal state clears it for the same reason: a RELEASE back to
         * PLANNED from a row that somehow carried one would be refused by the check.
         */
        completedAt: terminal ? (result.completedAt ?? now) : null,
        /*
         * A row that is no longer in flight holds no claim, and a row going BACK to
         * `PLANNED` has no call in progress. The first because
         * `provisioning_operations_claim_check` requires it; the third because
         * `call_started_at` is the fact that decides whether a lease expiry may
         * release this row, and a stale one disables that decision for ever.
         *
         * Without this, a first attempt that reached the wire and came back retryable
         * left `call_started_at` set. The row went back to PLANNED, was claimed again,
         * and if THAT process died before calling anything the lease sweep refused to
         * release it — `releaseExpiredLeases` requires `call_started_at IS NULL` — so
         * the operation stayed IN_FLIGHT for ever with no operational event and a
         * service stuck in PENDING_PROVISION. It is the one failure in this module
         * that had no operator signal at all.
         *
         * `markCallStarted` only writes when the column is null, so clearing it here
         * is what lets the next attempt stamp its own.
         */
        ...(to === 'IN_FLIGHT' ? {} : { claimedBy: null, leaseUntil: null }),
        // Cleared on the way back to PLANNED ONLY. A terminal row keeps the fact that a
        // call was made — history an operator reads, and the lease sweep never looks at
        // a terminal row.
        ...(to === 'PLANNED' ? { callStartedAt: null } : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.id, id),
          eq(provisioningOperations.state, from),
          matchingClaim(result.expectedClaim),
          from === 'IN_FLIGHT' && result.expectedClaim !== undefined
            ? sql`${provisioningOperations.leaseUntil} > ${now}`
            : undefined,
          result.onlyBeforeCall === true
            ? and(
                isNull(provisioningOperations.callStartedAt),
                sql`${provisioningOperations.leaseUntil} > ${now}`,
              )
            : undefined,
        ),
      )
      .returning({ id: provisioningOperations.id });
    return rows.length > 0;
  }

  /**
   * Puts a claimed operation back and refunds the attempt the claim counted.
   *
   * `attempts - 1` in SQL rather than from a value the caller read, for the same
   * reason `recordDelivery` advances its counter that way: two workers that both read
   * `3` and both wrote `2` would leave an operation one attempt richer than it earned.
   *
   * `GREATEST(…, 0)` because `provisioning_operations_attempts_check` requires a
   * non-negative count, and a hold-off on a row whose attempts somehow read zero must
   * not be refused by the database — it would abort the transaction that was trying to
   * put the row back, and leave it IN_FLIGHT holding a lease for nothing.
   */
  async holdOff(
    scope: TenantContext,
    id: string,
    retryAt: Date,
    note: string,
    now: Date,
    tx: TransactionScope,
    expectedClaim?: OperationClaim,
    onlyBeforeCall = false,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        state: 'PLANNED',
        attempts: sql`GREATEST(${provisioningOperations.attempts} - 1, 0)`,
        nextAttemptAt: retryAt,
        failureMessage: redactStoredText(note),
        claimedBy: null,
        leaseUntil: null,
        callStartedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.id, id),
          eq(provisioningOperations.state, 'IN_FLIGHT'),
          matchingClaim(expectedClaim),
          onlyBeforeCall ? isNull(provisioningOperations.callStartedAt) : undefined,
        ),
      )
      .returning({ id: provisioningOperations.id });
    return rows.length > 0;
  }

  /**
   * Fails `PLANNED` operations whose attempts are spent, and returns them.
   *
   * A conditional UPDATE with the ceiling written out, which is the only way a row
   * that `claimDue` can no longer select ever reaches a terminal state. Bounded by the
   * caller, and `RETURNING` the rows so the operational event can name the service.
   */
  async retireExhausted(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly OperationRecord[]> {
    const tenantId = requireTenantId(scope);
    const spent = this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'PLANNED'),
          sql`${provisioningOperations.attempts} >= ${MAX_ATTEMPTS}`,
        ),
      )
      .limit(limit);

    const verifyAt = new Date(now.getTime() + BACKOFF_BASE_MS).toISOString();
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        state: sql`CASE WHEN ${IS_AUTOMATIC_TERMINATE} THEN 'UNKNOWN' ELSE 'FAILED' END`,
        completedAt: sql`CASE WHEN ${IS_AUTOMATIC_TERMINATE} THEN NULL ELSE ${now.toISOString()}::timestamptz END`,
        claimedBy: null,
        leaseUntil: null,
        failureMessage: 'the attempts were spent and no worker reported an outcome',
        nextAttemptAt: sql`CASE WHEN ${IS_AUTOMATIC_TERMINATE} THEN ${verifyAt}::timestamptz ELSE NULL END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'PLANNED'),
          sql`${provisioningOperations.id} IN ${spent}`,
        ),
      )
      .returning();
    return rows.map(toRecord);
  }

  /**
   * Returns expired leases to `PLANNED`, but only where no provider call was started.
   *
   * `leaseExpiredAndCallNeverStarted`, the guard `OPERATION_MACHINE` names, written as
   * a WHERE clause — which is the only place it can be enforced, because the decision
   * has to be made against the row rather than against what a process remembers.
   *
   * A row whose `call_started_at` is set is deliberately left `IN_FLIGHT` for ever
   * until a person or the reconciler deals with it. Handing it to another worker would
   * repeat a mutation that may have taken effect; leaving it is what makes the
   * situation visible and recoverable.
   *
   * Tenant-scoped like everything else, and NOT global: a sweep that crossed tenants
   * would be the one query in this file that could return another tenant's row.
   */
  async releaseExpiredLeases(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const expired = this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'IN_FLIGHT'),
          lte(provisioningOperations.leaseUntil, now),
          isNull(provisioningOperations.callStartedAt),
        ),
      )
      .limit(limit);

    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        state: 'PLANNED',
        claimedBy: null,
        leaseUntil: null,
        /*
         * The attempt the claim counted is GIVEN BACK (R5A item 2).
         *
         * `call_started_at` is null, so no provider was dialled: the worker died, was
         * stopped or stalled between the claim and the stamp. An attempt is a call to the
         * panel, and charging this one meant every restart of the provisioner while a paid
         * order sat claimed spent one of its five, so a role that was simply not running
         * retired an order no panel had ever heard about. `holdOff` gives its attempt
         * back for the same reason and the same way.
         */
        attempts: sql`GREATEST(${provisioningOperations.attempts} - 1, 0)`,
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'IN_FLIGHT'),
          isNull(provisioningOperations.callStartedAt),
          sql`${provisioningOperations.id} IN ${expired}`,
        ),
      )
      .returning({ id: provisioningOperations.id });
    return rows.length;
  }

  /**
   * The operations a crash stranded MID-CALL, moved off `IN_FLIGHT` for good.
   *
   * The other half of `releaseExpiredLeases`, and the half that was missing. That sweep
   * deliberately refuses a row whose `call_started_at` is set, because handing it to
   * another worker would repeat a mutation that may have taken effect. Its comment then
   * said such a row is "left `IN_FLIGHT` for ever until a person or the reconciler deals
   * with it" — and neither had a path to it. The reconciler scans `UNKNOWN`;
   * `retireExhausted` scans `PLANNED`; `retryProvisioning` finds the open operation and
   * hands it back unchanged. So a process that died between stamping and answering left
   * a paid order in `PENDING_PROVISION` for ever, with no operator condition anywhere.
   *
   * This is the transition that ends it, and it is `UNKNOWN` rather than `PLANNED`
   * precisely because the call may have landed: `UNKNOWN` is the state whose only exit
   * is a READ, which is what `listUnknown` and `planReconciles` already implement. The
   * stranded row therefore joins the queue that was built for exactly this question.
   *
   * A NON-mutating operation goes to `FAILED` instead, for the reason `failureOutcome`
   * gives: a read that did not answer changed nothing, so there is nothing to reconcile
   * and a fresh one is simply planned. The split is derived from the contract, never
   * restated here.
   *
   * ## And an IDEMPOTENT mutation goes back to `PLANNED`
   *
   * `UNKNOWN` was right for every mutation this module had until this release, and it is
   * a DEAD END for the three it has now. The exit from `UNKNOWN` is a read, and the read
   * is `listUnknown` -> `planReconciles`, which only ever sees an operation whose SERVICE
   * is `UNRECONCILED`. A service is moved there from `PENDING_PROVISION` alone, because
   * "an account may or may not exist" is what a stranded CREATE means. A stranded suspend
   * leaves its service `ACTIVE`, so it matched nothing, and the operation sat `UNKNOWN`
   * for ever: never reconciled, never retired, never claimable, and still the open
   * operation `findOpen` hands back to the customer's next tap. The one thing the
   * customer asked for is the one thing that could no longer happen.
   *
   * A read could not have rescued it anyway. `lookupUser` answers whether an account
   * exists, never whether it is disabled, so for a suspend there is no question a
   * reconcile could ask. What resolves it is the property the real panel proved: sending
   * the mutation again IS sending it once. So the row returns to the retry path, which
   * is the same lane `recordManagementFailure` uses for a retryable failure in band, and
   * `call_started_at` is cleared so the next attempt can stamp its own.
   *
   * Bounded by the same ceiling as everything else: `claimDue` refuses a row at
   * `OPERATION_MAX_ATTEMPTS` and `retireExhausted` fails it with an operator condition,
   * so a worker dying in a loop spends attempts rather than running for ever.
   *
   * Conditional and bounded like every other sweep in this file, so two replicas racing
   * it produce one winner per row and a long backlog does not become one long
   * transaction.
   */
  async reapStrandedCalls(
    scope: TenantContext,
    now: Date,
    limit: number,
    tx: TransactionScope,
  ): Promise<readonly OperationRecord[]> {
    const tenantId = requireTenantId(scope);
    const stranded = this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'IN_FLIGHT'),
          lte(provisioningOperations.leaseUntil, now),
          sql`${provisioningOperations.callStartedAt} IS NOT NULL`,
        ),
      )
      .limit(limit);

    /*
     * One branch, used twice, because the two columns are bound by a CHECK.
     *
     * `provisioning_operations_completed_check` says terminal states carry a completion
     * time and live ones do not. `FAILED` is terminal and `UNKNOWN` is not, so stamping
     * `completed_at` on every reaped row made the whole statement fail — which is the
     * database refusing to store the contradiction rather than the code noticing it.
     */
    const isRead = inArray(provisioningOperations.type, NON_MUTATING_TYPES);
    const isReplayable = sql`(${inArray(provisioningOperations.type, REPLAYABLE_MUTATION_TYPES)}
      AND NOT ${IS_AUTOMATIC_TERMINATE})`;
    const isCommercial = inArray(provisioningOperations.type, [...TARGETED_OPERATION_TYPES]);
    const dispatchIdle = sql`CASE WHEN ${IS_AUTOMATIC_TERMINATE} THEN
      pg_try_advisory_xact_lock(${AUTO_DELETE_DISPATCH_LOCK_CLASS}::int,
        hashtext(${provisioningOperations.tenantId}::text || ':' || ${provisioningOperations.id}::text))
      ELSE true END`;
    const firstRead = new Date(now.getTime() + BACKOFF_BASE_MS).toISOString();
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        state: sql`CASE
          WHEN ${isRead} THEN 'FAILED'
          WHEN ${isReplayable} THEN 'PLANNED'
          ELSE 'UNKNOWN' END`,
        claimedBy: null,
        leaseUntil: null,
        /*
         * Cleared for the row going back to `PLANNED`, and for that row only.
         *
         * `transition` gives the reason at length: `markCallStarted` writes only into a
         * null column, so a stale stamp would stop the next attempt recording its own
         * and would disable the lease sweep's decision for ever. A terminal or `UNKNOWN`
         * row keeps it, because there it is history an operator reads.
         */
        callStartedAt: sql`CASE
          WHEN ${isReplayable} THEN NULL
          ELSE ${provisioningOperations.callStartedAt} END`,
        failureMessage: 'the worker holding this operation died after the provider call began',
        // A stranded commercial write is verified one backoff later (WP15 G2).
        nextAttemptAt: sql`CASE WHEN ${isCommercial} OR ${IS_AUTOMATIC_TERMINATE} THEN ${firstRead}::timestamptz
          ELSE ${provisioningOperations.nextAttemptAt} END`,
        /*
         * Cast explicitly, because a raw `sql` template has no column to borrow a type
         * from. Drizzle types a plain `completedAt: now` from the schema; inside a CASE
         * it is just a parameter, and with `NULL` in the other branch PostgreSQL has
         * nothing to infer from and refuses to plan the statement at all.
         */
        completedAt: sql`CASE WHEN ${isRead} THEN ${now.toISOString()}::timestamptz ELSE NULL END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'IN_FLIGHT'),
          lte(provisioningOperations.leaseUntil, now),
          sql`${provisioningOperations.callStartedAt} IS NOT NULL`,
          sql`${provisioningOperations.id} IN ${stranded}`,
          dispatchIdle,
        ),
      )
      .returning();
    return rows.map(toRecord);
  }

  /**
   * Resolves a service's outstanding `UNKNOWN` operations, once a read has answered.
   *
   * `OPERATION_MACHINE` has carried `UNKNOWN -> SUCCEEDED on RECONCILE_SUCCEEDED` and
   * `UNKNOWN -> FAILED on RECONCILE_FAILED` since the machine was written, both guarded
   * by `providerStateRead`, and until now NOTHING used either edge. That was the defect:
   * `UNKNOWN` had no exit, so a reconcile resolved the SERVICE and left the operation
   * that lost track sitting in the queue for ever.
   *
   * What that costs is not cosmetic. `listUnknown` is ordered oldest-first and filtered
   * on the service being `UNRECONCILED` — which is true again the moment a SECOND create
   * loses track. The sweep then returns the FIRST, already-reconciled operation;
   * `planReconciles` derives its reconcile id from that row, finds the terminal reconcile
   * that already ran, and plans nothing. The service stays `UNRECONCILED` with no open
   * work, for ever, and `SERVICE_PROVISION_CYCLE_LIMIT` is never reached because the
   * cycle stops dead in round two.
   *
   * Every outstanding unknown for the service, not just the one this reconcile was
   * derived from, because the fact a read established is about the SERVICE. On ABSENT
   * that is exact: the panel does not have the account, so no create took effect and
   * each is `FAILED`. On ADOPT the read cannot attribute WHICH create made the account,
   * and `SUCCEEDED` for all of them is the honest reading of "the thing they were each
   * trying to achieve is true" — the alternative, leaving the others `UNKNOWN`, is the
   * bug above.
   */
  async resolveUnknownForService(
    scope: TenantContext,
    serviceId: string,
    to: Extract<OperationState, 'SUCCEEDED' | 'FAILED' | 'ABANDONED'>,
    now: Date,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({ state: to, completedAt: now, updatedAt: now })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          eq(provisioningOperations.state, 'UNKNOWN'),
          // A lost commercial write is answered by its OWN verification (WP15 G2), never
          // by a reconcile of the account's existence.
          notInArray(provisioningOperations.type, [...TARGETED_OPERATION_TYPES, 'TERMINATE']),
        ),
      )
      .returning({ id: provisioningOperations.id });
    return rows.length;
  }

  /**
   * The operations whose outcome is unknown AND whose service is still waiting.
   *
   * Three conditions, and each removes a way this queue would starve or spin:
   *
   * - `state = 'UNKNOWN'` — the operation whose answer was lost;
   * - the service is still `UNRECONCILED` — so a row whose reconcile already ran drops
   *   out on its own, without anything having to rewrite the historical operation;
   * - no open `RECONCILE` for that service — so a tick does not re-plan one that is
   *   already planned or in flight.
   *
   * The last two are in the QUERY rather than checked afterwards. `UNKNOWN` is not a
   * terminal state and nothing clears it, so the pile of resolved ones grows for ever;
   * filtering them in the caller would let them fill the limit window and starve the
   * service that is actually waiting — which is the one failure this queue exists to
   * end.
   */
  async listUnknown(
    scope: TenantContext,
    limit: number,
    tx?: unknown,
  ): Promise<readonly OperationRecord[]> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({ operation: provisioningOperations })
      .from(provisioningOperations)
      .innerJoin(
        services,
        and(
          eq(services.tenantId, provisioningOperations.tenantId),
          eq(services.id, provisioningOperations.serviceId),
        ),
      )
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'UNKNOWN'),
          eq(services.state, 'UNRECONCILED'),
          notInArray(provisioningOperations.type, [...TARGETED_OPERATION_TYPES, 'TERMINATE']),
          // WP15 G4: a lost create whose reconcile rounds are spent waits for an operator.
          // Filtered HERE, not by the caller, so an exhausted row cannot fill the window.
          sql`${provisioningOperations.verificationAttempts} < ${RECONCILE_ROUNDS}`,
          sql`NOT EXISTS (
            SELECT 1 FROM ${provisioningOperations} AS open_reconcile
             WHERE open_reconcile.tenant_id = ${provisioningOperations.tenantId}
               AND open_reconcile.service_id = ${provisioningOperations.serviceId}
               AND open_reconcile.type = 'RECONCILE'
               AND open_reconcile.state IN ('PLANNED', 'IN_FLIGHT'))`,
        ),
      )
      .orderBy(asc(provisioningOperations.createdAt), asc(provisioningOperations.id))
      .limit(limit)
      // Keep the basis for the round key stable until its counter is committed.
      .for('update', { of: provisioningOperations, skipLocked: true });
    return rows.map((row) => toRecord(row.operation));
  }

  async hasCreateProvenance(
    scope: TenantContext,
    serviceId: string,
    tx?: unknown,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .select({
        state: provisioningOperations.state,
        accepted: provisioningOperations.createAcceptedAt,
      })
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          eq(provisioningOperations.type, 'PROVISION'),
        ),
      )
      // Lock even the unproven create. Otherwise an acceptance between this check
      // and exhaustReconcileRounds could have its newly granted read taken away.
      .orderBy(asc(provisioningOperations.id))
      .for('update');
    return rows.some((row) => row.accepted !== null || row.state === 'SUCCEEDED');
  }

  async countReconcileRound(
    scope: TenantContext,
    id: string,
    seen: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({ verificationAttempts: seen + 1, updatedAt: now })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.id, id),
          eq(provisioningOperations.state, 'UNKNOWN'),
          eq(provisioningOperations.verificationAttempts, seen),
        ),
      )
      .returning({ id: provisioningOperations.id });
    return rows.length > 0;
  }

  async exhaustReconcileRounds(
    scope: TenantContext,
    serviceId: string,
    rounds: number,
    now: Date,
    tx: TransactionScope,
  ): Promise<number> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({ verificationAttempts: rounds, updatedAt: now })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.serviceId, serviceId),
          eq(provisioningOperations.state, 'UNKNOWN'),
          notInArray(provisioningOperations.type, [...TARGETED_OPERATION_TYPES, 'TERMINATE']),
          lt(provisioningOperations.verificationAttempts, rounds),
        ),
      )
      .returning({ id: provisioningOperations.id });
    return rows.length;
  }

  async claimDueVerification(
    scope: TenantContext,
    now: Date,
    leaseUntil: Date,
    maxReads: number,
    tx: TransactionScope,
    exclude?: OperationExclusions,
  ): Promise<OperationRecord | null> {
    const tenantId = requireTenantId(scope);
    /*
     * One row, locked and skipped by a concurrent claimer, then bumped: the bump of
     * `next_attempt_at` to the lease is the claim, and the WHERE repeats every predicate
     * so a row another replica claimed first is simply not returned.
     */
    const due = this.exec(tx)
      .select({ id: provisioningOperations.id })
      .from(provisioningOperations)
      .where(
        and(
          exclude?.excludedPanels.length
            ? notInArray(provisioningOperations.panelId, [...exclude.excludedPanels])
            : undefined,
          exclude?.excludedServices.length
            ? notInArray(provisioningOperations.serviceId, [...exclude.excludedServices])
            : undefined,
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'UNKNOWN'),
          or(
            inArray(provisioningOperations.type, [...TARGETED_OPERATION_TYPES]),
            IS_AUTOMATIC_TERMINATE,
          ),
          sql`${provisioningOperations.nextAttemptAt} IS NOT NULL`,
          lte(provisioningOperations.nextAttemptAt, now),
          // NOT filtered on `verification_attempts < maxReads`: a row whose last read was
          // claimed and never finished still has a date, and must come back once so the
          // caller can stop it and tell an operator. A stopped row has no date at all.
          sql`NOT EXISTS (
            SELECT 1 FROM ${provisioningOperations} AS in_flight
            WHERE in_flight.tenant_id = ${provisioningOperations.tenantId}
              AND in_flight.service_id = ${provisioningOperations.serviceId}
              AND in_flight.state = 'IN_FLIGHT'
          )`,
        ),
      )
      .orderBy(asc(provisioningOperations.nextAttemptAt), asc(provisioningOperations.createdAt))
      .limit(1)
      .for('update', { skipLocked: true });
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        nextAttemptAt: leaseUntil,
        // Capped at `maxReads + 1`, the "claimed past its last read" sentinel the caller
        // stops without reading. The cap, not a predicate, is what keeps that sentinel
        // claimable: a recovery that claimed it and died before stopping it leaves the row
        // at the sentinel with a date, and a predicate refusing the sentinel would strand
        // it UNKNOWN for ever, blocking every later purchase on the service.
        verificationAttempts: sql`LEAST(${provisioningOperations.verificationAttempts} + 1, ${maxReads + 1})`,
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.state, 'UNKNOWN'),
          lte(provisioningOperations.nextAttemptAt, now),
          sql`${provisioningOperations.id} IN ${due}`,
        ),
      )
      .returning();
    const row = rows[0];
    return row === undefined ? null : toRecord(row);
  }

  async rescheduleVerification(
    scope: TenantContext,
    id: string,
    nextAttemptAt: Date | null,
    note: string,
    now: Date,
    tx: TransactionScope,
    releaseRead = false,
    expectedClaim?: OperationClaim,
  ): Promise<boolean> {
    const tenantId = requireTenantId(scope);
    const rows = await this.exec(tx)
      .update(provisioningOperations)
      .set({
        nextAttemptAt,
        failureMessage: redactStoredText(note),
        ...(releaseRead
          ? {
              verificationAttempts: sql`GREATEST(${provisioningOperations.verificationAttempts} - 1, 0)`,
            }
          : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(provisioningOperations.tenantId, tenantId),
          eq(provisioningOperations.id, id),
          eq(provisioningOperations.state, 'UNKNOWN'),
          matchingClaim(expectedClaim),
        ),
      )
      .returning({ id: provisioningOperations.id });
    return rows.length > 0;
  }
}
