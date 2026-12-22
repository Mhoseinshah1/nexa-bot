import {
  adminIdSchema,
  COMMERCE_ERROR_CODES,
  digitalManualStagingCommandSchema,
  digitalManualStepIdSchema,
  errors,
  type ActorContext,
  type DigitalManualStagingCommand,
  type IdempotencyStore,
  type IdGenerator,
  type TenantContext,
} from '@nexa/contracts';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import {
  assertSessionStillLive,
  recordMutationDenial,
  runAuthorizedMutation,
  type AuthorizedMutationDeps,
} from '../../../platform/access/application/authorized-mutation.js';
import { rememberOnce } from '../../../platform/idempotency/application/remember-once.js';
import { hashRequest } from '../../../platform/idempotency/infrastructure/drizzle-idempotency-store.js';
import type { ScopeActivityReader } from '../../../platform/system/application/record-ping.service.js';
import { manualExecutionBlock } from '../domain/manual-execution-access.js';
import { manualResolutionDecision } from '../domain/manual-recovery-decision.js';
import type {
  ManualMutation,
  ManualStagingFacts,
  ManualStagingRepository,
} from './manual-staging-ports.js';

const MANAGE = 'digital.fulfillment.manage';
const RECONCILE = 'digital.reconcile';
const LEASE_MS = 30 * 60_000;

interface ManualStagingDeps extends AuthorizedMutationDeps {
  readonly repository: ManualStagingRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly idempotency: IdempotencyStore;
  readonly ids: IdGenerator;
}

export class ManualStagingService {
  constructor(private readonly deps: ManualStagingDeps) {}

  async status(scope: TenantContext, actor: ActorContext, input: unknown) {
    await this.admit(scope, actor);
    const stepId = digitalManualStepIdSchema.parse(input);
    try {
      return await this.deps.uow.run(scope, async (tx) => {
        await assertSessionStillLive(this.deps, scope, actor, tx);
        await this.checkAccess(scope, actor, tx);
        return statusOf(await this.deps.repository.read(scope, stepId, tx));
      });
    } catch (error) {
      await this.auditDenial(scope, actor, error);
      throw error;
    }
  }

  async command(scope: TenantContext, actor: ActorContext, input: unknown, body: unknown) {
    await this.admit(scope, actor);
    const stepId = digitalManualStepIdSchema.parse(input);
    const command = digitalManualStagingCommandSchema.parse(body);
    const permission =
      command.action === 'RECONCILE' || command.action === 'RECONCILE_UNSTARTED'
        ? RECONCILE
        : MANAGE;
    const action = `digital_manual_staging.${command.action.toLowerCase()}`;
    const denial = { action, entityType: 'DigitalManualStep', entityId: stepId };
    const adminId = adminIdSchema.parse(actor.id);
    const key = `digital-manual-staging:${command.idempotencyKey}`;
    const hash = hashRequest({ stepId, adminId, command });
    const { idempotency, repository, clock, audit } = this.deps;
    return runAuthorizedMutation(this.deps, scope, actor, permission, denial, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw unavailable();
      const before = repositoryStatus(await repository.lock(scope, stepId, tx));
      const existing = await idempotency.find<ReturnType<typeof statusOf>>(
        scope,
        'WEB',
        key,
        hash,
        tx,
      );
      if (existing !== null) return existing.result;
      const at = clock.now();
      const mutation = this.decide(before, command, adminId, at);
      await repository.change(scope, before, mutation, tx);
      const result = statusOf(await repository.read(scope, stepId, tx));
      await audit.record(
        scope,
        actor,
        {
          ...denial,
          before: { state: before.state, version: before.leaseVersion },
          after: {
            state: result.state,
            version: result.leaseVersion,
            action: mutation.kind,
            ...(result.noIntentOutcome === null ? {} : { evidence: 'NO_COMMITTED_INTENT' }),
          },
          result: 'SUCCESS',
        },
        tx,
      );
      await rememberOnce(idempotency, scope, 'WEB', key, hash, result, tx);
      return result;
    });
  }

  private decide(
    step: ManualStagingFacts,
    command: DigitalManualStagingCommand,
    adminId: string,
    at: Date,
  ): ManualMutation {
    const base = { adminId, at };
    const claim = step.claim?.state === 'ACTIVE' ? step.claim : null;
    if (
      claim !== null &&
      at >= claim.expiresAt &&
      (step.state === 'CLAIMED' || step.state === 'EXECUTING')
    ) {
      return {
        ...base,
        kind: step.state === 'CLAIMED' && step.intent === null ? 'LAPSE_NO_INTENT' : 'LAPSE',
      };
    }
    const activeIntent =
      claim !== null && step.intent?.state === 'COMMITTED'
        ? { id: step.intent.id, operatorId: claim.operatorId, leaseVersion: step.leaseVersion }
        : null;
    switch (command.action) {
      case 'CLAIM':
        if (step.state !== 'QUEUED' || claim !== null || at >= step.deadline) throw unavailable();
        return {
          ...base,
          kind: 'CLAIM',
          expiresAt: new Date(Math.min(at.getTime() + LEASE_MS, step.deadline.getTime())),
        };
      case 'RELEASE':
        if (
          step.state !== 'CLAIMED' ||
          at >= step.deadline ||
          claim?.operatorId !== adminId ||
          command.leaseVersion !== step.leaseVersion ||
          activeIntent !== null
        )
          throw unavailable();
        return { ...base, kind: 'RELEASE', reason: command.reason };
      case 'START':
      case 'SIMULATE': {
        const denied = manualExecutionBlock(
          {
            state: step.state,
            deadline: step.deadline,
            verifiedPayment: true,
            fulfillmentEligible: true,
            lease: claim === null ? null : { ...claim, version: step.leaseVersion },
            activeIntent,
          },
          command.action === 'START'
            ? { action: 'START', operatorId: adminId, leaseVersion: command.leaseVersion }
            : {
                action: 'READ_INPUTS',
                operatorId: adminId,
                leaseVersion: command.leaseVersion,
                intentId: command.intentId,
              },
          at,
        );
        if (denied !== null) throw unavailable();
        return command.action === 'START'
          ? { ...base, kind: 'START', intentId: this.deps.ids.uuid() }
          : // Staging receives a deliberately synthetic result. No input or supplier is read.
            { ...base, kind: 'SIMULATE', outcome: command.outcome };
      }
      case 'RECONCILE': {
        if (step.intent?.state !== 'UNCERTAIN' || step.intent.id !== command.intentId)
          throw unavailable();
        const reference = { kind: 'INTENT', id: command.intentId } as const;
        const resolution = manualResolutionDecision({
          state: step.state,
          verifiedPayment: true,
          mayReconcile: true,
          competingAction: false,
          originalReference: reference,
          reason: command.reason,
          decision: command.outcome === 'EXECUTED' ? 'RECORD_EXECUTED' : 'RECORD_NOT_EXECUTED',
          evidence: {
            outcome: command.outcome,
            reference,
            reliable: true,
            sourceRef: 'SYNTHETIC_REVIEW',
          },
        });
        if (resolution === 'KEEP_RECONCILING' || resolution === 'NO_ACTION') throw unavailable();
        return { ...base, kind: 'RECONCILE', outcome: command.outcome, reason: command.reason };
      }
      case 'RECONCILE_UNSTARTED':
        if (
          step.state !== 'RECONCILING' ||
          step.claim?.state !== 'LAPSED' ||
          command.leaseVersion !== step.leaseVersion ||
          step.intent !== null
        )
          throw unavailable();
        return { ...base, kind: 'CLOSE_NO_INTENT' };
    }
  }

  private async admit(scope: TenantContext, actor: ActorContext) {
    try {
      await this.checkAccess(scope, actor);
    } catch (error) {
      await this.auditDenial(scope, actor, error);
      throw error;
    }
  }

  private async checkAccess(scope: TenantContext, actor: ActorContext, tx?: TransactionScope) {
    const { guard } = this.deps;
    const held = await guard.permissionsOf(scope, actor, tx);
    if (held.has(MANAGE) || held.has(RECONCILE)) return;
    await guard.check(scope, actor, MANAGE, tx);
  }

  private auditDenial(scope: TenantContext, actor: ActorContext, error: unknown) {
    return recordMutationDenial(
      this.deps,
      scope,
      actor,
      MANAGE,
      { action: 'digital_manual_staging.access', entityType: 'DigitalManualStep', entityId: null },
      error,
    );
  }
}

function statusOf(candidate: ManualStagingFacts | null) {
  const step = repositoryStatus(candidate);
  let noIntentOutcome: 'LAPSED_NO_INTENT' | 'CLOSED_NO_INTENT' | null = null;
  if (step.intent === null && step.claim?.state === 'LAPSED') noIntentOutcome = 'LAPSED_NO_INTENT';
  if (step.intent === null && step.claim?.state === 'CONCLUDED')
    noIntentOutcome = 'CLOSED_NO_INTENT';
  return {
    id: step.id,
    state: step.state,
    strategy: step.strategy,
    deadline: step.deadline.toISOString(),
    leaseVersion: step.leaseVersion,
    leaseExpiresAt: step.claim?.state === 'ACTIVE' ? step.claim.expiresAt.toISOString() : null,
    noIntentOutcome,
    intent: step.intent,
  };
}

function repositoryStatus(candidate: ManualStagingFacts | null): ManualStagingFacts {
  if (candidate === null) throw unavailable();
  return candidate;
}

function unavailable() {
  return errors.conflict(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'This staged manual fulfillment command is unavailable.',
  );
}
