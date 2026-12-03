import {
  currencyCodeSchema,
  errors,
  money,
  referralCommissionMinor,
  referralCommissionScopeSchema,
  settingDefinition,
  type ActorContext,
  type AuditWriter,
  type Clock,
  type IdGenerator,
  type IdempotencyStore,
  type OperationalEventRecorder,
  type TenantContext,
  type UnitOfWork,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { runAuthorizedMutation } from '../../../platform/access/application/authorized-mutation.js';
import type { PermissionGuard } from '../../../platform/access/application/permission-guard.js';
import type { SessionRepository } from '../../../platform/identity/application/ports.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import type { ReferralCommissionRepository } from './ports.js';

const PERMISSION = 'settings.edit';
const BATCH_SIZE = 50;

export interface ReconciliationEvidence {
  readonly orderId: string;
  readonly referralId: string;
  readonly referrerId: string;
  readonly refereeId: string;
  readonly currency: string;
  readonly basis: string;
  readonly cutoverRunId: string | null;
  readonly confirmationId: string | null;
  readonly paymentId: string | null;
  readonly deliveryId: string | null;
  readonly existingCommission: boolean;
  readonly existingReferralCommission: boolean;
  readonly earlierPurchase: boolean;
  readonly refund: boolean;
  readonly blocked: boolean;
  readonly historicalPolicy: Record<string, unknown> | null;
}

type EvidenceReader = (
  scope: TenantContext,
  tx: TransactionScope,
) => Promise<readonly ReconciliationEvidence[]>;

export class ReferralReconciliation {
  constructor(
    private readonly deps: {
      readonly evidence: EvidenceReader;
      readonly isOwner: (
        scope: TenantContext,
        actor: ActorContext,
        tx: TransactionScope,
      ) => Promise<boolean>;
      readonly commissions: Pick<ReferralCommissionRepository, 'promise'>;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly scopeActivity: ScopeActivityReader;
      readonly guard: PermissionGuard;
      readonly sessions: SessionRepository;
      readonly audit: AuditWriter;
      readonly opsLog: OperationalEventRecorder;
      readonly clock: Clock;
      readonly ids: IdGenerator;
      readonly idempotency: IdempotencyStore;
    },
  ) {}

  async dryRun(scope: TenantContext, actor: ActorContext) {
    await this.deps.guard.check(scope, actor, PERMISSION);
    return this.deps.uow.run(scope, async (tx) => {
      await this.requireOwner(scope, actor, tx);
      return this.plan(scope, actor, tx);
    });
  }

  async apply(
    scope: TenantContext,
    actor: ActorContext,
    input: {
      readonly digest: string;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly queued: number }> {
    const audit = {
      action: 'referral.reconciliation.apply',
      entityType: 'ReferralCommission',
      entityId: null,
    };
    return runAuthorizedMutation(this.deps, scope, actor, PERMISSION, audit, async (tx) => {
      await this.requireOwner(scope, actor, tx);
      const requestHash = hashRequest({ ...audit, actorId: actor.id, digest: input.digest });
      const replay = await this.deps.idempotency.find<{ queued: number }>(
        scope,
        'WEB',
        input.idempotencyKey,
        requestHash,
        tx,
      );
      if (replay !== null) return replay.result;
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
        throw errors.conflict(
          'referral.reconciliation_inactive',
          'This installation has stopped accepting work.',
        );
      }
      const plan = await this.plan(scope, actor, tx);
      if (plan.digest !== input.digest || plan.entries.length === 0) {
        throw errors.conflict(
          'referral.reconciliation_plan_changed',
          'Review a current, nonempty reconciliation plan before applying.',
        );
      }
      for (const entry of plan.entries) {
        const queued = await this.deps.commissions.promise(
          scope,
          {
            id: this.deps.ids.uuid(),
            orderId: entry.orderId,
            referralId: entry.referralId,
            referrerId: entry.referrerId,
            refereeId: entry.refereeId,
            scope: entry.scope,
            percent: entry.percent,
            basis: money(BigInt(entry.basis), entry.currency),
            amount: money(BigInt(entry.amount), entry.currency),
            now: this.deps.clock.now(),
          },
          tx,
        );
        if (!queued) {
          throw errors.conflict(
            'referral.reconciliation_plan_changed',
            'A commission was created while applying this plan.',
          );
        }
      }
      const result = { queued: plan.entries.length };
      await this.deps.audit.record(
        scope,
        actor,
        {
          ...audit,
          before: null,
          after: { digest: plan.digest, orders: plan.entries.map((entry) => entry.orderId) },
          result: 'SUCCESS',
        },
        tx,
      );
      await rememberOnce(
        this.deps.idempotency,
        scope,
        'WEB',
        input.idempotencyKey,
        requestHash,
        result,
        tx,
      );
      return result;
    });
  }

  private async requireOwner(scope: TenantContext, actor: ActorContext, tx: TransactionScope) {
    if (!(await this.deps.isOwner(scope, actor, tx))) {
      throw errors.permissionDenied(
        'referral.reconciliation_owner_required',
        'The tenant owner must approve reconciliation.',
      );
    }
  }

  private async plan(scope: TenantContext, actor: ActorContext, tx: TransactionScope) {
    const evidence = await this.deps.evidence(scope, tx);
    const entries = [];
    const groups = new Map<
      string,
      {
        referrerId: string;
        currency: string;
        amountMinor: string;
        eligible: number;
        excluded: Record<string, number>;
      }
    >();
    for (const row of evidence) {
      const key = `${row.referrerId}:${row.currency}`;
      const group = groups.get(key) ?? {
        referrerId: row.referrerId,
        currency: row.currency,
        amountMinor: '0',
        eligible: 0,
        excluded: {},
      };
      groups.set(key, group);
      const decision = classify(row);
      if (typeof decision === 'string') {
        group.excluded[decision] = (group.excluded[decision] ?? 0) + 1;
        continue;
      }
      group.eligible += 1;
      group.amountMinor = (BigInt(group.amountMinor) + BigInt(decision.amount)).toString();
      if (entries.length < BATCH_SIZE) entries.push({ ...row, ...decision });
    }
    const digest = hashRequest({ v: 1, tenant: scope.tenantId, owner: actor.id, entries });
    return { digest, entries, totals: [...groups.values()] };
  }
}

function classify(row: ReconciliationEvidence) {
  if (row.existingCommission) return 'commission_already_recorded';
  if (row.cutoverRunId === null || row.confirmationId === null)
    return 'cutover_or_native_order_unproven';
  if (row.refund) return 'refund_recorded';
  if (row.blocked) return 'referrer_blocked';
  if (row.paymentId === null || row.deliveryId === null) return 'settlement_or_delivery_unproven';
  const currency = currencyCodeSchema.safeParse(row.currency);
  const scope = referralCommissionScopeSchema.safeParse(row.historicalPolicy?.scope);
  const minimum = settingDefinition('referral.minimum_order_amount').schema.safeParse(
    row.historicalPolicy?.minimum,
  );
  const percent = settingDefinition('referral.commission_percent').schema.safeParse(
    row.historicalPolicy?.percent,
  );
  const active = row.historicalPolicy?.active;
  if (
    !currency.success ||
    !scope.success ||
    !minimum.success ||
    !percent.success ||
    (active !== true && active !== false)
  )
    return 'historical_policy_unproven';
  if (!active || typeof percent.data !== 'number') return 'historical_program_inactive';
  const floor = minimum.data as { amountMinor: string; currency: string };
  const basis = BigInt(row.basis);
  if (
    basis <= 0n ||
    (BigInt(floor.amountMinor) > 0n &&
      (floor.currency !== row.currency || basis < BigInt(floor.amountMinor)))
  )
    return 'below_historical_minimum';
  if (
    scope.data === 'FIRST_PAID_ORDER' &&
    (row.earlierPurchase || row.existingReferralCommission)
  ) {
    return 'first_order_eligibility_unproven';
  }
  const amount = referralCommissionMinor(basis, percent.data);
  if (amount <= 0n) return 'zero_commission';
  return {
    currency: currency.data,
    scope: scope.data,
    percent: percent.data,
    amount: amount.toString(),
  };
}
