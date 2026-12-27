import {
  AUDIENCE_ERROR_CODES,
  AUDIENCE_SAMPLE_SIZE,
  BULK_DURATION_MAX_DAYS,
  BULK_ERROR_CODES,
  BULK_LARGE_OPERATION,
  BULK_TRAFFIC_MAX_BYTES,
  COMMERCE_ERROR_CODES,
  errors,
  isValidLedgerAmount,
  parseTrafficGb,
  type ActorContext,
  type AuditWriter,
  type BulkCounts,
  type BulkGrant,
  type BulkItemState,
  type BulkOperationKind,
  type BulkPreview,
  type BulkRetryPreview,
  type BulkServiceKind,
  type Clock,
  type CurrencyCode,
  type FrozenAudienceKind,
  type IdGenerator,
  type IdempotencyStore,
  type OperationType,
  type OperationalEventRecorder,
  type PanelId,
  type PermissionKey,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import {
  recordMutationDenial,
  runAuthorizedMutation,
  type MutationDenial,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  AUDIENCE_PURCHASE_FILTER_PERMISSIONS,
  assertAudiencePurchaseAccess,
  freezeAudience,
  mayUseAudiencePurchaseFilter,
  type AudienceService,
  type FrozenAudience,
} from '../../audience/application/audience.service.js';
import type { FrozenAudienceRecord } from '../../audience/application/ports.js';
import type { PanelOperabilityReader } from '../../provisioning/application/ports.js';
import type {
  BulkItemPageRow,
  BulkOperationRecord,
  BulkOperationRepository,
  FrozenItems,
  GrantEligibility,
} from './ports.js';

export const BULK_VIEW: PermissionKey = 'bulk_operations.view';
/** The wallet half: declared since Phase 0, charged at last (`permissions.ts`). */
export const BULK_WALLET: PermissionKey = 'users.wallet.mass';
export const BULK_SERVICE: PermissionKey = 'services.mass.grant';
/** Program §13: a mass suspend or resume. Charged TOGETHER with `services.edit`. */
export const BULK_STATUS: PermissionKey = 'services.mass.status';
export const BULK_STATUS_COMPANION: PermissionKey = 'services.edit';

const NAMESPACE = 'WEB' as const;
const NOT_BEFORE_MAX_LEAD_MS = 60 * 86_400_000;

export function permissionFor(kind: BulkOperationKind): PermissionKey {
  if (kind === 'WALLET_CREDIT') return BULK_WALLET;
  if (kind === 'SERVICE_SUSPEND' || kind === 'SERVICE_RESUME') return BULK_STATUS;
  return BULK_SERVICE;
}

/**
 * Program §13: the one-service permission a mass kind must ALSO hold, so a mass operation
 * is never a way to do to many services what its operator could not do to one. Null where
 * the mass key is the only authority (credits and grants have no one-service equivalent
 * charged by a different key).
 */
export function companionPermissionFor(kind: BulkOperationKind): PermissionKey | null {
  return kind === 'SERVICE_SUSPEND' || kind === 'SERVICE_RESUME' ? BULK_STATUS_COMPANION : null;
}

/** The provisioning operation each service kind plans. */
export const BULK_KIND_OPERATION: Readonly<Record<BulkServiceKind, OperationType>> = {
  SERVICE_TRAFFIC: 'ADD_TRAFFIC',
  SERVICE_TIME: 'ADD_TIME',
  SERVICE_SUSPEND: 'SUSPEND',
  SERVICE_RESUME: 'RESUME',
};

function isServiceKind(kind: BulkOperationKind): kind is BulkServiceKind {
  return kind !== 'WALLET_CREDIT';
}

/** A grant, validated and in the units it is stored in. */
interface CheckedGrant {
  readonly kind: BulkOperationKind;
  readonly amountMinor: bigint | null;
  readonly currency: CurrencyCode | null;
  readonly trafficBytes: bigint | null;
  readonly durationDays: number | null;
}

export interface CreateBulkOperationInput {
  readonly idempotencyKey: string;
  readonly grant: BulkGrant;
  readonly definition: unknown;
  readonly notify: boolean;
  /** The reason ADR-0010 asks a destructive action for. */
  readonly note: string;
  readonly expectedDefinitionHash: string;
  readonly expectedCount: number;
  readonly expectedFingerprint: string;
  /** Wallet credit: amount × count as the operator saw it. */
  readonly expectedTotalMinor: string | null;
  readonly typedCount: number | null;
  /** The earliest an item may be processed; null means at once. */
  readonly notBefore: Date | null;
  /**
   * Round N close (§A): a frozen audience to copy the items from, instead of evaluating
   * `definition` live. Null means live, as before.
   */
  readonly frozenAudienceId?: string | null;
}

export interface BulkOperationServiceDeps {
  readonly repository: BulkOperationRepository;
  /** The shared audience's evaluator: a wallet credit's preview is its summary. */
  readonly audience: Pick<AudienceService, 'evaluate' | 'frozen' | 'freezeServices'>;
  readonly panels: PanelOperabilityReader;
  readonly guard: PermissionGuard;
  readonly uow: UnitOfWork<TransactionScope>;
  readonly audit: AuditWriter;
  readonly opsLog: OperationalEventRecorder;
  readonly sessions: SessionRepository;
  readonly idempotency: IdempotencyStore;
  readonly scopeActivity: ScopeActivityReader;
  readonly outbox: OutboxWriter;
  readonly sellingCurrency: (scope: TenantContext, tx?: TransactionScope) => Promise<CurrencyCode>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

function adminIdOf(actor: ActorContext): string | null {
  return actor.type === 'WEB_ADMIN' || actor.type === 'TELEGRAM_ADMIN' ? actor.id : null;
}

/**
 * Safe mass actions — «عملیات گروهی» (round N, B2) — as an operator runs them: preview
 * (exact count, the set's fingerprint, the total liability for money, a sample), a
 * destructive confirmation bound to that preview, and cancel. The processor does the work.
 *
 * Mirza's `👥 شارژ همگانی` credits in one step with no count, no total and no confirmation
 * (UBR-020..023); this keeps its amount → tier → purchase history → notify dimensions and
 * adds every step ADR-0010 asks for.
 */
export class BulkOperationService {
  constructor(private readonly deps: BulkOperationServiceDeps) {}

  // --- reads ---------------------------------------------------------------------------

  async get(scope: TenantContext, actor: ActorContext, id: string): Promise<BulkOperationRecord> {
    await this.deps.guard.check(scope, actor, BULK_VIEW);
    return this.requireVisibleAudience(scope, actor, id);
  }

  async list(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly limit: number;
      readonly cursor: { readonly createdAt: Date; readonly id: string } | null;
    },
  ): Promise<readonly BulkOperationRecord[]> {
    await this.deps.guard.check(scope, actor, BULK_VIEW);
    const mayUsePurchases = mayUseAudiencePurchaseFilter(
      await this.deps.guard.permissionsOf(scope, actor),
    );
    return this.deps.repository.list(scope, input.limit, input.cursor, !mayUsePurchases);
  }

  /** Per-state item counts and, for a wallet credit, what the ledger actually holds. */
  async progress(
    scope: TenantContext,
    actor: ActorContext,
    ids: readonly string[],
  ): Promise<{
    readonly counts: ReadonlyMap<string, BulkCounts>;
    readonly credited: ReadonlyMap<string, bigint>;
  }> {
    await this.deps.guard.check(scope, actor, BULK_VIEW);
    const hidePurchases = !mayUseAudiencePurchaseFilter(
      await this.deps.guard.permissionsOf(scope, actor),
    );
    const [counts, credited] = await Promise.all([
      this.deps.repository.counts(scope, ids, hidePurchases),
      this.deps.repository.creditedTotals(scope, ids, hidePurchases),
    ]);
    return { counts, credited };
  }

  async items(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      readonly state: BulkItemState | null;
      readonly limit: number;
      readonly after: string | null;
    },
  ): Promise<readonly BulkItemPageRow[]> {
    await this.deps.guard.check(scope, actor, BULK_VIEW);
    await this.requireVisibleAudience(scope, actor, id);
    return this.deps.repository.items(scope, id, input);
  }

  // --- preview -------------------------------------------------------------------------

  /** ADR-0010 steps 1 and 2: the dry run and the counted preview. Writes nothing. */
  async preview(
    scope: TenantContext,
    actor: ActorContext,
    input: { readonly grant: BulkGrant; readonly definition: unknown },
  ): Promise<BulkPreview> {
    await this.deps.guard.check(scope, actor, permissionFor(input.grant.kind));
    const companion = companionPermissionFor(input.grant.kind);
    if (companion !== null) await this.deps.guard.check(scope, actor, companion);
    const grant = await this.checkedGrant(scope, input.grant);
    const audience = freezeAudience(input.definition);
    await assertAudiencePurchaseAccess(this.deps.guard, scope, actor, audience.definition);
    const asOf = this.deps.clock.now();
    const evaluation = {
      tenantId: scope.tenantId as string,
      definition: audience.definition,
      asOf,
    };
    if (grant.kind === 'WALLET_CREDIT') {
      // A wallet credit's items ARE the audience's customers: the audience's own summary.
      const result = await this.deps.audience.evaluate(scope, audience.definition, asOf);
      const sample = await this.deps.repository.sampleCustomers(
        scope,
        evaluation,
        AUDIENCE_SAMPLE_SIZE,
      );
      return this.toPreview(
        grant,
        audience,
        asOf,
        { count: result.customers, customers: result.customers, fingerprint: result.fingerprint },
        sample,
      );
    }
    if (!isServiceKind(grant.kind)) throw new Error('unreachable: a wallet credit returned above');
    const eligibility = await this.eligibility(scope, evaluation, grant.kind);
    const [preview, ineligible] = await Promise.all([
      this.deps.repository.previewServices(scope, evaluation, eligibility, AUDIENCE_SAMPLE_SIZE),
      this.deps.repository.previewIneligible(scope, evaluation, eligibility, AUDIENCE_SAMPLE_SIZE),
    ]);
    return {
      ...this.toPreview(grant, audience, asOf, preview, preview.sample),
      ineligible: { ...ineligible, sample: [...ineligible.sample] },
    };
  }

  // --- the confirmation ----------------------------------------------------------------

  /**
   * ADR-0010 steps 3 to 5. In ONE transaction: the operation row, the items materialised
   * from the frozen definition, and the comparison with what the operator confirmed — the
   * definition's hash, the count, the set's fingerprint and, for money, the total liability.
   * Any difference rolls everything back as `audience.changed`. The count must be typed back
   * for every wallet credit and for any grant from `BULK_LARGE_OPERATION` items, and a reason
   * is mandatory. Nothing is credited or granted here: the processor does that, item by item,
   * from `notBefore` on.
   */
  async create(
    scope: TenantContext,
    actor: ActorContext,
    input: CreateBulkOperationInput,
  ): Promise<BulkOperationRecord> {
    const permission = permissionFor(input.grant.kind);
    const denial = {
      action: 'bulk.create',
      entityType: 'BulkOperation',
      entityId: null,
      relatedPermissions: AUDIENCE_PURCHASE_FILTER_PERMISSIONS,
    };
    await this.authorize(scope, actor, permission, denial);
    const companion = companionPermissionFor(input.grant.kind);
    if (companion !== null) await this.authorize(scope, actor, companion, denial);
    if (
      (input.grant.kind === 'SERVICE_SUSPEND' || input.grant.kind === 'SERVICE_RESUME') &&
      input.notify
    ) {
      throw errors.validation(
        BULK_ERROR_CODES.NOTIFY_UNSUPPORTED,
        'A suspend or resume notifies nobody; there is no notice for it.',
      );
    }
    const createdBy = adminIdOf(actor);
    if (createdBy === null) {
      throw errors.permissionDenied(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'A mass operation is a person’s decision.',
      );
    }
    const grant = await this.checkedGrant(scope, input.grant);
    const audience = freezeAudience(input.definition);
    try {
      await assertAudiencePurchaseAccess(this.deps.guard, scope, actor, audience.definition);
    } catch (error) {
      await recordMutationDenial(this.mutationDeps(), scope, actor, permission, denial, error);
      throw error;
    }
    const note = input.note.trim();
    if (note.length === 0) {
      throw errors.validation(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, 'Give a reason.');
    }
    const typedRequired =
      grant.kind === 'WALLET_CREDIT' || input.expectedCount >= BULK_LARGE_OPERATION;
    if (typedRequired && input.typedCount !== input.expectedCount) {
      throw errors.validation(
        BULK_ERROR_CODES.CONFIRMATION_REQUIRED,
        `Type the number of items (${String(input.expectedCount)}) to confirm.`,
        { count: input.expectedCount },
      );
    }
    if (grant.kind === 'WALLET_CREDIT') {
      const total = (grant.amountMinor ?? 0n) * BigInt(input.expectedCount);
      if (input.expectedTotalMinor === null || BigInt(input.expectedTotalMinor) !== total) {
        throw errors.validation(
          BULK_ERROR_CODES.LIABILITY_MISMATCH,
          'The total confirmed is not the amount times the number of customers.',
          { total: total.toString() },
        );
      }
    }
    const now = this.deps.clock.now();
    if (
      input.notBefore !== null &&
      input.notBefore.getTime() > now.getTime() + NOT_BEFORE_MAX_LEAD_MS
    ) {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'A mass operation is scheduled at most sixty days ahead.',
      );
    }
    const requestHash = hashRequest({
      grant: {
        kind: grant.kind,
        amountMinor: grant.amountMinor?.toString() ?? null,
        currency: grant.currency,
        trafficBytes: grant.trafficBytes?.toString() ?? null,
        durationDays: grant.durationDays,
      },
      audienceHash: audience.hash,
      notify: input.notify,
      note,
      expectedDefinitionHash: input.expectedDefinitionHash,
      expectedCount: input.expectedCount,
      expectedFingerprint: input.expectedFingerprint,
      expectedTotalMinor: input.expectedTotalMinor,
      notBefore: input.notBefore?.toISOString() ?? null,
      frozenAudienceId: input.frozenAudienceId ?? null,
    });
    const replay = await this.deps.idempotency.find<{ operationId: string }>(
      scope,
      NAMESPACE,
      input.idempotencyKey,
      requestHash,
    );
    if (replay !== null) return this.require(scope, replay.result.operationId);

    if (audience.hash !== input.expectedDefinitionHash) {
      throw errors.conflict(AUDIENCE_ERROR_CODES.CHANGED, 'The audience is not the one previewed.');
    }
    const id = this.deps.ids.uuid();
    await runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      permission,
      denial,
      async (tx) => {
        await assertAudiencePurchaseAccess(this.deps.guard, scope, actor, audience.definition, tx);
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }
        if (
          grant.kind === 'WALLET_CREDIT' &&
          (await this.deps.sellingCurrency(scope, tx)) !== grant.currency
        ) {
          throw errors.validation(
            BULK_ERROR_CODES.CURRENCY_UNSUPPORTED,
            'This installation does not sell in that currency.',
          );
        }
        const evaluation = {
          tenantId: scope.tenantId as string,
          definition: audience.definition,
          asOf: now,
        };
        /*
         * Round N close (§A): seeded from a FROZEN audience, the items are a copy of its
         * members and the confirmation must be the frozen header's own. The frozen audience
         * is this tenant's, of the kind the grant needs, still held, and frozen by the very
         * definition the request carries — otherwise the request is confirming one thing
         * and materialising another.
         */
        const source =
          input.frozenAudienceId === null || input.frozenAudienceId === undefined
            ? null
            : await this.frozenSource(scope, input.frozenAudienceId, grant.kind, audience, tx);
        await this.deps.repository.create(
          scope,
          {
            id,
            kind: grant.kind,
            amountMinor: grant.amountMinor,
            currency: grant.currency,
            trafficBytes: grant.trafficBytes,
            durationDays: grant.durationDays,
            notify: input.notify,
            note,
            audienceJson: audience.json,
            audienceHash: audience.hash,
            audienceAsOf: source?.asOf ?? now,
            itemCount: input.expectedCount,
            fingerprint: input.expectedFingerprint,
            notBefore: input.notBefore,
            frozenAudienceId: source?.id ?? null,
            createdByAdminId: createdBy,
            now,
          },
          tx,
        );
        const frozen: FrozenItems =
          source !== null
            ? await this.deps.repository.materialiseFromFrozen(
                scope,
                id,
                source.id,
                grant.kind,
                now,
                tx,
              )
            : !isServiceKind(grant.kind)
              ? await this.deps.repository.materialiseCustomers(scope, id, evaluation, now, tx)
              : await this.deps.repository.materialiseServices(
                  scope,
                  id,
                  evaluation,
                  await this.eligibility(scope, evaluation, grant.kind, tx),
                  now,
                  tx,
                );
        if (
          source !== null &&
          (frozen.count !== source.count || frozen.fingerprint !== source.fingerprint)
        ) {
          // The rows copied are not the rows frozen: a member row is missing (a release
          // raced this) or was added, which nothing does. Never materialise a guess.
          throw errors.conflict(
            AUDIENCE_ERROR_CODES.FROZEN_RELEASED,
            'The frozen audience no longer holds the members it was confirmed with.',
            { frozenAudienceId: source.id },
          );
        }
        if (frozen.count === 0) {
          throw errors.preconditionFailed(
            AUDIENCE_ERROR_CODES.EMPTY,
            'This audience selects nothing.',
          );
        }
        if (
          frozen.count !== input.expectedCount ||
          frozen.fingerprint !== input.expectedFingerprint
        ) {
          // Inside the transaction: the operation and its items roll back with it.
          throw errors.conflict(
            AUDIENCE_ERROR_CODES.CHANGED,
            `The preview showed ${String(input.expectedCount)} and there are ${String(
              frozen.count,
            )} now. Nothing was done; preview again.`,
            { expected: input.expectedCount, current: frozen.count },
          );
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'bulk.create',
            entityType: 'BulkOperation',
            entityId: id,
            before: null,
            after: {
              kind: grant.kind,
              items: frozen.count,
              customers: frozen.customers,
              amountMinor: grant.amountMinor?.toString() ?? null,
              currency: grant.currency,
              totalLiabilityMinor:
                grant.amountMinor === null
                  ? null
                  : (grant.amountMinor * BigInt(frozen.count)).toString(),
              trafficBytes: grant.trafficBytes?.toString() ?? null,
              durationDays: grant.durationDays,
              notify: input.notify,
              notBefore: input.notBefore?.toISOString() ?? null,
              audienceHash: audience.hash,
              fingerprint: frozen.fingerprint,
              frozenAudienceId: source?.id ?? null,
            },
            result: 'SUCCESS',
            reason: note,
          },
          tx,
        );
        await this.deps.outbox.write(tx, actor, {
          eventType: 'BulkOperationStateChanged',
          aggregateType: 'BulkOperation',
          aggregateId: id,
          payload: {
            operationId: id,
            kind: grant.kind,
            from: null,
            to: 'RUNNING',
            items: frozen.count,
          },
        });
        await rememberOnce(
          this.deps.idempotency,
          scope,
          NAMESPACE,
          input.idempotencyKey,
          requestHash,
          { operationId: id },
          tx,
        );
      },
    );
    return this.require(scope, id);
  }

  /**
   * Stops every item not yet processed. A credit already written is never reversed by a
   * cancel, and a grant already planned runs to its own authoritative end. Cancelling before
   * `notBefore` therefore cancels everything. A repeated cancel is answered, not refused.
   * A PAUSED operation is cancelled the same way: its PENDING items become CANCELLED.
   */
  async cancel(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
  ): Promise<BulkOperationRecord> {
    return this.steer(scope, actor, id, 'bulk.cancel', 'CANCELLED', (tx, now) =>
      this.deps.repository.cancel(scope, id, now, tx),
    );
  }

  /**
   * Round N close (§B): RUNNING → PAUSED. The processor claims no new PENDING item of a
   * paused operation (the claim query names RUNNING); an item whose provider write is
   * already PLANNED keeps being settled from the operation's authoritative end, because a
   * reconciliation READ is not new work and holding it back would leave a grant nobody
   * records. A repeated pause is answered, not refused.
   */
  async pause(scope: TenantContext, actor: ActorContext, id: string): Promise<BulkOperationRecord> {
    return this.steer(scope, actor, id, 'bulk.pause', 'PAUSED', (tx, now) =>
      this.deps.repository.transition(scope, id, ['RUNNING'], 'PAUSED', now, tx),
    );
  }

  /**
   * PAUSED → RUNNING, once: the edge is a conditional UPDATE, so a replayed resume finds
   * RUNNING and is answered. Nothing is done twice because the ITEMS decide — each moves
   * out of PENDING exactly once, whatever the operation's state did in between.
   */
  async resume(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
  ): Promise<BulkOperationRecord> {
    return this.steer(scope, actor, id, 'bulk.resume', 'RUNNING', (tx, now) =>
      this.deps.repository.transition(scope, id, ['PAUSED'], 'RUNNING', now, tx),
    );
  }

  /**
   * Round N close (§A): freezes, in the CALLER's transaction, the services a traffic or time
   * grant over `definition` would reach now — the audience's service block, ACTIVE, with a
   * finite allowance in the granted dimension, on a panel where the operation is operable
   * — so a campaign can confirm exactly those services and hand them over later, unchanged.
   * Charges the grant's own permission. Live eligibility is decided again when each item is
   * processed (`planGrant`): a service that ceased to qualify is SKIPPED, never a write.
   */
  async freezeServiceAudience(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly grant: BulkGrant;
      readonly definition: unknown;
      readonly asOf: Date;
    },
    tx: TransactionScope,
  ): Promise<FrozenAudienceRecord> {
    await this.deps.guard.check(scope, actor, permissionFor(input.grant.kind), tx);
    await assertAudiencePurchaseAccess(
      this.deps.guard,
      scope,
      actor,
      freezeAudience(input.definition).definition,
      tx,
    );
    const grant = await this.checkedGrant(scope, input.grant);
    if (grant.kind !== 'SERVICE_TRAFFIC' && grant.kind !== 'SERVICE_TIME') {
      throw errors.validation(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'Only a traffic or time grant freezes its services in advance.',
      );
    }
    const kind = grant.kind;
    return this.deps.audience.freezeServices(
      scope,
      {
        definition: input.definition,
        asOf: input.asOf,
        createdByAdminId: adminIdOf(actor),
        grantKind: kind,
      },
      tx,
      async (frozenAudienceId, evaluation) => {
        const eligibility = await this.eligibility(scope, evaluation, kind, tx);
        await this.deps.repository.freezeServiceMembers(
          scope,
          frozenAudienceId,
          evaluation,
          eligibility,
          tx,
        );
      },
    );
  }

  /** One steering edge: lock, already-there answered, conditional move, audit, event. */
  private async steer(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    action: 'bulk.cancel' | 'bulk.pause' | 'bulk.resume',
    to: 'CANCELLED' | 'PAUSED' | 'RUNNING',
    move: (tx: TransactionScope, now: Date) => Promise<boolean>,
  ): Promise<BulkOperationRecord> {
    const existing = await this.require(scope, id);
    const permission = permissionFor(existing.kind);
    const denial = { action, entityType: 'BulkOperation', entityId: id };
    await this.authorize(scope, actor, permission, denial);
    const companion = companionPermissionFor(existing.kind);
    if (companion !== null) await this.authorize(scope, actor, companion, denial);
    const now = this.deps.clock.now();
    await runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      permission,
      denial,
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }
        const current = await this.deps.repository.lock(scope, id, tx);
        if (current === null) throw this.notFound();
        // Already where it was asked to go: a repeated click is answered, not refused.
        if (current.state === to) return;
        if (!(await move(tx, now))) {
          throw errors.conflict(
            BULK_ERROR_CODES.STATE_CONFLICT,
            'That is not possible for this operation now.',
            { state: current.state },
          );
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action,
            entityType: 'BulkOperation',
            entityId: id,
            before: { state: current.state },
            after: { state: to },
            result: 'SUCCESS',
          },
          tx,
        );
        await this.deps.outbox.write(tx, actor, {
          eventType: 'BulkOperationStateChanged',
          aggregateType: 'BulkOperation',
          aggregateId: id,
          payload: {
            operationId: id,
            kind: current.kind,
            from: current.state,
            to,
            items: current.itemCount,
          },
        });
      },
    );
    return this.require(scope, id);
  }

  /** The frozen audience a create names, checked against the grant and the definition. */
  private async frozenSource(
    scope: TenantContext,
    frozenAudienceId: string,
    kind: BulkOperationKind,
    audience: FrozenAudience,
    tx: TransactionScope,
  ): Promise<FrozenAudienceRecord> {
    const source = await this.deps.audience.frozen(scope, frozenAudienceId, tx);
    if (source === null) {
      throw errors.notFound(AUDIENCE_ERROR_CODES.FROZEN_NOT_FOUND, 'No such frozen audience.');
    }
    if (source.releasedAt !== null) {
      throw errors.conflict(
        AUDIENCE_ERROR_CODES.FROZEN_RELEASED,
        'This frozen audience was released; its members are no longer held.',
      );
    }
    const needed: FrozenAudienceKind = kind === 'WALLET_CREDIT' ? 'CUSTOMERS' : 'SERVICES';
    if (source.kind !== needed) {
      throw errors.validation(
        AUDIENCE_ERROR_CODES.FROZEN_KIND_MISMATCH,
        `This grant needs a ${needed} audience.`,
        { kind: source.kind },
      );
    }
    /*
     * A SERVICES set was selected by ONE grant's eligibility rule — the panels that can
     * ADD_TRAFFIC are not the panels that can ADD_TIME — so a set frozen for a traffic
     * grant seeds no time grant: it would carry services the rule for this grant never
     * admitted, and the processor would find out one item at a time.
     */
    if (needed === 'SERVICES' && source.grantKind !== kind) {
      throw errors.validation(
        AUDIENCE_ERROR_CODES.FROZEN_KIND_MISMATCH,
        `This frozen audience was selected for a ${String(source.grantKind)} grant.`,
        { kind: source.kind, grantKind: source.grantKind },
      );
    }
    if (source.definitionHash !== audience.hash) {
      throw errors.conflict(
        AUDIENCE_ERROR_CODES.CHANGED,
        'The frozen audience was not frozen by the definition this request carries.',
      );
    }
    return source;
  }

  // --- helpers -------------------------------------------------------------------------

  private async eligibility(
    scope: TenantContext,
    evaluation: {
      readonly tenantId: string;
      readonly definition: FrozenAudience['definition'];
      readonly asOf: Date;
    },
    kind: BulkServiceKind,
    tx?: TransactionScope,
  ): Promise<GrantEligibility> {
    const type = BULK_KIND_OPERATION[kind];
    const panels = await this.deps.repository.panelsFor(scope, evaluation, kind, tx);
    const operable: string[] = [];
    for (const panelId of panels) {
      const verdict = await this.deps.panels.operability(scope, panelId as PanelId, type, tx);
      if (verdict.ok) operable.push(panelId);
    }
    return { kind, operablePanelIds: operable };
  }

  private async checkedGrant(scope: TenantContext, grant: BulkGrant): Promise<CheckedGrant> {
    if (grant.kind === 'WALLET_CREDIT') {
      const amount = BigInt(grant.amountMinor);
      if (!isValidLedgerAmount(amount)) {
        throw errors.validation(BULK_ERROR_CODES.AMOUNT_INVALID, 'That amount cannot be credited.');
      }
      if ((await this.deps.sellingCurrency(scope)) !== grant.currency) {
        throw errors.validation(
          BULK_ERROR_CODES.CURRENCY_UNSUPPORTED,
          'This installation does not sell in that currency.',
        );
      }
      return {
        kind: grant.kind,
        amountMinor: amount,
        currency: grant.currency,
        trafficBytes: null,
        durationDays: null,
      };
    }
    if (grant.kind === 'SERVICE_TRAFFIC') {
      const bytes = parseTrafficGb(grant.trafficGb);
      if (bytes === null || bytes <= 0n || bytes > BULK_TRAFFIC_MAX_BYTES) {
        throw errors.validation(BULK_ERROR_CODES.AMOUNT_INVALID, 'That traffic cannot be granted.');
      }
      return {
        kind: grant.kind,
        amountMinor: null,
        currency: null,
        trafficBytes: bytes,
        durationDays: null,
      };
    }
    if (grant.kind === 'SERVICE_SUSPEND' || grant.kind === 'SERVICE_RESUME') {
      return {
        kind: grant.kind,
        amountMinor: null,
        currency: null,
        trafficBytes: null,
        durationDays: null,
      };
    }
    if (grant.durationDays < 1 || grant.durationDays > BULK_DURATION_MAX_DAYS) {
      throw errors.validation(BULK_ERROR_CODES.AMOUNT_INVALID, 'That duration cannot be granted.');
    }
    return {
      kind: grant.kind,
      amountMinor: null,
      currency: null,
      trafficBytes: null,
      durationDays: grant.durationDays,
    };
  }

  private toPreview(
    grant: CheckedGrant,
    audience: FrozenAudience,
    asOf: Date,
    summary: { readonly count: number; readonly customers: number; readonly fingerprint: string },
    sample: BulkPreview['sample'] | readonly BulkPreview['sample'][number][],
  ): BulkPreview {
    return {
      kind: grant.kind,
      asOf: asOf.toISOString(),
      definition: audience.definition,
      definitionHash: audience.hash,
      count: summary.count,
      customers: summary.customers,
      fingerprint: summary.fingerprint,
      totalLiability:
        grant.amountMinor === null || grant.currency === null
          ? null
          : {
              amountMinor: (grant.amountMinor * BigInt(summary.count)).toString(),
              currency: grant.currency,
            },
      trafficBytesPerItem: grant.trafficBytes?.toString() ?? null,
      durationDaysPerItem: grant.durationDays,
      sample: [...sample],
      ineligible: null,
    };
  }

  // --- retry (program §13) ----------------------------------------------------------------

  /** The FAILED service items of an operation, counted: what a retry would copy. A read. */
  async retryPreview(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
  ): Promise<BulkRetryPreview> {
    // The view key BEFORE the row is read (Codex review of #157): otherwise "not found"
    // and "denied" would tell a caller with no access which ids exist.
    await this.deps.guard.check(scope, actor, BULK_VIEW);
    const existing = await this.requireVisibleAudience(scope, actor, id);
    await this.deps.guard.check(scope, actor, permissionFor(existing.kind));
    const companion = companionPermissionFor(existing.kind);
    if (companion !== null) await this.deps.guard.check(scope, actor, companion);
    const failed = await this.deps.repository.failedItems(scope, id);
    return {
      operationId: id,
      kind: existing.kind,
      count: failed.count,
      fingerprint: failed.fingerprint,
    };
  }

  /**
   * Program §13 — a NEW operation over exactly the FAILED service items of `id`.
   *
   * FAILED means the provider refused the write authoritatively (or a reconciliation read
   * decided it was not applied), so asking again cannot apply it twice; an UNKNOWN outcome
   * is still PLANNED and is never copied — its reconciliation read decides it. The new
   * operation carries the original's grant and definition (for the record), `retryOfId`,
   * and its own id — so every provisioning operation it plans is a NEW one, derived from
   * the retry's id, and none collides with the failed attempt it replaces. The items are
   * copied and compared, in one transaction, with the count and fingerprint the operator
   * confirmed; from `BULK_LARGE_OPERATION` items the count must also be typed back.
   * Idempotent under its key: a replayed retry answers with the first retry.
   */
  async retry(
    scope: TenantContext,
    actor: ActorContext,
    id: string,
    input: {
      readonly idempotencyKey: string;
      readonly note: string;
      readonly expectedCount: number;
      readonly expectedFingerprint: string;
      readonly typedCount: number | null;
    },
  ): Promise<BulkOperationRecord> {
    const denial = { action: 'bulk.retry', entityType: 'BulkOperation', entityId: id };
    // The view key BEFORE the row is read, audited when refused, for the reason above.
    await this.authorize(scope, actor, BULK_VIEW, denial);
    const original = await this.require(scope, id);
    const permission = permissionFor(original.kind);
    await this.authorize(scope, actor, permission, denial);
    const companion = companionPermissionFor(original.kind);
    if (companion !== null) await this.authorize(scope, actor, companion, denial);
    const createdBy = adminIdOf(actor);
    if (createdBy === null) {
      throw errors.permissionDenied(
        COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
        'A mass operation is a person’s decision.',
      );
    }
    if (!isServiceKind(original.kind)) {
      throw errors.validation(
        BULK_ERROR_CODES.RETRY_NOTHING,
        'A wallet credit has nothing to retry.',
      );
    }
    const note = input.note.trim();
    if (note.length === 0) {
      throw errors.validation(COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID, 'Give a reason.');
    }
    if (input.expectedCount >= BULK_LARGE_OPERATION && input.typedCount !== input.expectedCount) {
      throw errors.validation(
        BULK_ERROR_CODES.CONFIRMATION_REQUIRED,
        `Type the number of items (${String(input.expectedCount)}) to confirm.`,
        { count: input.expectedCount },
      );
    }
    const requestHash = hashRequest({
      retryOf: id,
      note,
      expectedCount: input.expectedCount,
      expectedFingerprint: input.expectedFingerprint,
    });
    const replay = await this.deps.idempotency.find<{ operationId: string }>(
      scope,
      NAMESPACE,
      input.idempotencyKey,
      requestHash,
    );
    if (replay !== null) return this.require(scope, replay.result.operationId);

    const now = this.deps.clock.now();
    const retryId = this.deps.ids.uuid();
    await runAuthorizedMutation(
      this.mutationDeps(),
      scope,
      actor,
      permission,
      { ...denial, entityId: id },
      async (tx) => {
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }
        // The original, locked: a settle moving an item to FAILED waits for this, or this
        // waits for it — the copy and the confirmation see one set.
        const locked = await this.deps.repository.lock(scope, id, tx);
        if (locked === null) throw this.notFound();
        const audienceJson = JSON.stringify(locked.audienceDefinition);
        await this.deps.repository.create(
          scope,
          {
            id: retryId,
            kind: locked.kind,
            amountMinor: locked.amountMinor,
            currency: locked.currency,
            trafficBytes: locked.trafficBytes,
            durationDays: locked.durationDays,
            notify: locked.notify,
            note,
            audienceJson,
            audienceHash: locked.audienceHash,
            audienceAsOf: now,
            itemCount: input.expectedCount,
            fingerprint: input.expectedFingerprint,
            notBefore: null,
            frozenAudienceId: null,
            createdByAdminId: createdBy,
            now,
            retryOfId: id,
          },
          tx,
        );
        const copied = await this.deps.repository.materialiseRetry(scope, retryId, id, now, tx);
        if (copied.count === 0) {
          throw errors.preconditionFailed(
            BULK_ERROR_CODES.RETRY_NOTHING,
            'This operation has no failed item to retry.',
          );
        }
        if (
          copied.count !== input.expectedCount ||
          copied.fingerprint !== input.expectedFingerprint
        ) {
          throw errors.conflict(
            AUDIENCE_ERROR_CODES.CHANGED,
            `The preview showed ${String(input.expectedCount)} failed items and there are ${String(
              copied.count,
            )} now. Nothing was done; preview again.`,
            { expected: input.expectedCount, current: copied.count },
          );
        }
        await this.deps.audit.record(
          scope,
          actor,
          {
            action: 'bulk.retry',
            entityType: 'BulkOperation',
            entityId: retryId,
            before: { retryOf: id },
            after: {
              kind: locked.kind,
              items: copied.count,
              fingerprint: copied.fingerprint,
              retryOf: id,
            },
            result: 'SUCCESS',
            reason: note,
          },
          tx,
        );
        await this.deps.outbox.write(tx, actor, {
          eventType: 'BulkOperationStateChanged',
          aggregateType: 'BulkOperation',
          aggregateId: retryId,
          payload: {
            operationId: retryId,
            kind: locked.kind,
            from: null,
            to: 'RUNNING',
            items: copied.count,
          },
        });
        await rememberOnce(
          this.deps.idempotency,
          scope,
          NAMESPACE,
          input.idempotencyKey,
          requestHash,
          { operationId: retryId },
          tx,
        );
      },
    );
    return this.require(scope, retryId);
  }

  private async require(scope: TenantContext, id: string): Promise<BulkOperationRecord> {
    const record = await this.deps.repository.find(scope, id);
    if (record === null) throw this.notFound();
    return record;
  }

  private notFound() {
    return errors.notFound(BULK_ERROR_CODES.NOT_FOUND, 'No such mass operation.');
  }

  private async authorize(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    denial: MutationDenial,
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, permission);
      if (denial.entityId !== null) {
        const record = await this.deps.repository.find(scope, denial.entityId);
        if (record !== null) {
          await assertAudiencePurchaseAccess(
            this.deps.guard,
            scope,
            actor,
            record.audienceDefinition,
          );
        }
      }
    } catch (error) {
      await recordMutationDenial(
        this.mutationDeps(),
        scope,
        actor,
        permission,
        { ...denial, relatedPermissions: AUDIENCE_PURCHASE_FILTER_PERMISSIONS },
        error,
      );
      throw error;
    }
  }

  private async requireVisibleAudience(scope: TenantContext, actor: ActorContext, id: string) {
    const operation = await this.require(scope, id);
    await assertAudiencePurchaseAccess(this.deps.guard, scope, actor, operation.audienceDefinition);
    return operation;
  }

  private mutationDeps() {
    return {
      uow: this.deps.uow,
      guard: this.deps.guard,
      audit: this.deps.audit,
      opsLog: this.deps.opsLog,
      sessions: this.deps.sessions,
      clock: this.deps.clock,
    };
  }
}
