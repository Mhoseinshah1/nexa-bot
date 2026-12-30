import {
  adminIdSchema,
  COMMERCE_ERROR_CODES,
  digitalManualCommandSchema,
  digitalManualListQuerySchema,
  digitalManualStepIdSchema,
  errors,
  type ActorContext,
  type BotInstanceId,
  type DigitalManualCommand,
  type DigitalManualDetail,
  type DigitalManualList,
  type DigitalManualStatus,
  type IdempotencyStore,
  type IdGenerator,
  type SecretCipher,
  type TenantContext,
  type UserId,
} from '@nexa/contracts';
import {
  requireTenantId,
  type TransactionScope,
} from '../../../../infrastructure/persistence/unit-of-work.js';
import type { OutboxWriter } from '../../../platform/eventing/infrastructure/outbox-writer.js';
import { refuseImpersonatedSecretWrite } from '../../../platform/identity/application/impersonation.js';
import type { CustomerNotifier } from '../../messaging/application/customer-notifier.js';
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
import type { SupplierPurchasesService } from './supplier-purchases.service.js';
import type {
  ManualListRow,
  ManualMutation,
  ManualStepFacts,
  ManualFulfillmentRepository,
} from './manual-fulfillment-ports.js';

const MANAGE = 'digital.fulfillment.manage';
const RECONCILE = 'digital.reconcile';
const LEASE_MS = 30 * 60_000;

interface ManualFulfillmentDeps extends AuthorizedMutationDeps {
  readonly repository: ManualFulfillmentRepository;
  readonly scopeActivity: ScopeActivityReader;
  readonly idempotency: IdempotencyStore;
  readonly ids: IdGenerator;
  readonly suppliers?: Pick<SupplierPurchasesService, 'plan'>;
  readonly cipher: SecretCipher;
  readonly outbox: Pick<OutboxWriter, 'write'>;
  readonly notifier: Pick<CustomerNotifier, 'notifyThrough'>;
  /** The code of a mixed order that waited for the hand-made part, now handed over with it. */
  readonly releaseAllocations: (
    scope: TenantContext,
    lineId: string,
    at: Date,
    tx: TransactionScope,
  ) => Promise<void>;
}

export class ManualFulfillmentService {
  constructor(private readonly deps: ManualFulfillmentDeps) {}

  async detail(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalManualDetail> {
    await this.admit(scope, actor);
    const stepId = digitalManualStepIdSchema.parse(input);
    try {
      return await this.deps.uow.run(scope, async (tx) => {
        await assertSessionStillLive(this.deps, scope, actor, tx);
        await this.checkAccess(scope, actor, tx);
        return this.view(scope, actor, stepId, tx);
      });
    } catch (error) {
      await this.auditDenial(scope, actor, error);
      throw error;
    }
  }

  async list(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalManualList> {
    await this.admit(scope, actor);
    const query = digitalManualListQuerySchema.parse(input);
    const { rows, totals } = await this.deps.uow.run(scope, (tx) =>
      this.deps.repository.list(scope, { ...query, limit: query.limit + 1 }, tx),
    );
    const page = rows.slice(0, query.limit);
    return {
      items: page.map((row) => ({ ...statusOf(row.facts, actor.id), ...orderFactsOf(row) })),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.cursor ?? null) : null,
      totals,
    };
  }

  private async view(
    scope: TenantContext,
    actor: ActorContext,
    stepId: string,
    tx: TransactionScope,
  ): Promise<DigitalManualDetail> {
    const found = await this.deps.repository.detail(scope, stepId, tx);
    if (found === null) throw unavailable();
    const operatorId = actor.id;
    const status = statusOf(found.row.facts, operatorId);
    // Recheck the live claim and the paid order under the same locks as command execution.
    const current =
      status.mine && status.state === 'EXECUTING' && found.inputs !== null
        ? await this.deps.repository.lock(scope, stepId, tx)
        : null;
    const execution = current === null ? null : executionFacts(current);
    const readable =
      operatorId !== null &&
      execution !== null &&
      execution.activeIntent !== null &&
      manualExecutionBlock(
        execution,
        {
          action: 'READ_INPUTS',
          operatorId,
          leaseVersion: status.leaseVersion,
          intentId: execution.activeIntent.id,
        },
        this.deps.clock.now(),
      ) === null;
    if (readable) {
      await this.deps.audit.record(
        scope,
        actor,
        {
          action: 'digital_delivery.read_inputs',
          entityType: 'DigitalManualStep',
          entityId: stepId,
          before: null,
          after: { orderId: found.row.orderId },
          result: 'SUCCESS',
        },
        tx,
      );
    }
    return {
      ...status,
      ...orderFactsOf(found.row),
      instructionsFa: found.instructionsFa,
      publicInputs: found.publicInputs,
      hasPrivateInputs: found.inputs !== null,
      privateInputs:
        readable && found.inputs !== null
          ? (JSON.parse(
              this.deps.cipher.decrypt(found.inputs, {
                purpose: 'digital_order.input',
                tenantId: requireTenantId(scope),
                entityId: found.lineId,
              }),
            ) as Record<string, unknown>)
          : null,
      delivered: found.delivered,
      history: found.history,
    };
  }

  async command(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
    body: unknown,
  ): Promise<DigitalManualStatus> {
    await this.admit(scope, actor);
    const stepId = digitalManualStepIdSchema.parse(input);
    const command = digitalManualCommandSchema.parse(body);
    if ('delivery' in command) refuseImpersonatedSecretWrite(actor, 'digital_order.delivery');
    const permission =
      command.action === 'RECONCILE' || command.action === 'RECONCILE_UNSTARTED'
        ? RECONCILE
        : MANAGE;
    const action = `digital_delivery.${command.action.toLowerCase()}`;
    const denial = { action, entityType: 'DigitalManualStep', entityId: stepId };
    const adminId = adminIdSchema.parse(actor.id);
    const key = `digital-delivery:${command.idempotencyKey}`;
    // What was delivered is a secret and is never hashed into a stored row.
    const { idempotencyKey: _key, ...asked } = command;
    const hash = hashRequest({
      stepId,
      adminId,
      command: 'delivery' in asked ? { ...asked, delivery: 'SEALED' } : asked,
    });
    const { idempotency, repository, clock, audit } = this.deps;
    return runAuthorizedMutation(this.deps, scope, actor, permission, denial, async (tx) => {
      if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) throw unavailable();
      const before = repositoryStatus(await repository.lock(scope, stepId, tx));
      const existing = await idempotency.find<DigitalManualStatus>(scope, 'WEB', key, hash, tx);
      if (existing !== null) return existing.result;
      const at = clock.now();
      const mutation = this.decide(scope, before, command, adminId, at);
      await repository.change(scope, before, mutation, tx);
      if (command.action === 'START' && command.supplier !== undefined) {
        if (mutation.kind !== 'START' || this.deps.suppliers === undefined) throw unavailable();
        await this.deps.suppliers.plan(
          scope,
          actor,
          stepId,
          mutation.intentId,
          command.supplier,
          at,
          tx,
        );
      }
      const result = statusOf(await repository.read(scope, stepId, tx), actor.id);
      if (result.state === 'DELIVERED' || result.state === 'REFUND_REQUESTED') {
        await this.conclude(scope, actor, stepId, result.state, at, tx);
      }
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

  /** The order follows its hand-made part, in the same transaction. */
  private async conclude(
    scope: TenantContext,
    actor: ActorContext,
    stepId: string,
    state: 'DELIVERED' | 'REFUND_REQUESTED',
    at: Date,
    tx: TransactionScope,
  ): Promise<void> {
    const order = await this.deps.repository.orderOf(scope, stepId, tx);
    await this.deps.repository.setFulfillment(scope, order.orderId, state, tx);
    if (state === 'DELIVERED') {
      await this.deps.releaseAllocations(scope, order.lineId, at, tx);
      await this.deps.notifier.notifyThrough(
        scope,
        order.customerId as UserId,
        order.botInstanceId as BotInstanceId,
        'DIGITAL_ORDER_DELIVERED',
        order.orderId,
        at,
        tx,
      );
    }
    await this.deps.outbox.write(tx, actor, {
      eventType: 'DigitalOrderFulfillmentChanged',
      aggregateType: 'Order',
      aggregateId: order.orderId,
      payload: { orderId: order.orderId, state },
    });
  }

  private seal(scope: TenantContext, stepId: string, delivery: string, note?: string) {
    return {
      body: this.deps.cipher.encrypt(delivery, {
        purpose: 'digital_order.delivery',
        tenantId: requireTenantId(scope),
        entityId: stepId,
      }),
      note: note ?? null,
    };
  }

  private decide(
    scope: TenantContext,
    step: ManualStepFacts,
    command: DigitalManualCommand,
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
    const execution = executionFacts(step);
    const { activeIntent } = execution;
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
      case 'COMPLETE':
      case 'REPORT_UNCERTAIN': {
        const denied = manualExecutionBlock(
          execution,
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
        if (command.action === 'START') {
          return { ...base, kind: 'START', intentId: this.deps.ids.uuid() };
        }
        return command.action === 'REPORT_UNCERTAIN'
          ? { ...base, kind: 'REPORT_UNCERTAIN' }
          : {
              ...base,
              kind: 'COMPLETE',
              delivery: this.seal(scope, step.id, command.delivery, command.note),
            };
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
            sourceRef: 'OPERATOR_REVIEW',
          },
        });
        if (resolution === 'KEEP_RECONCILING' || resolution === 'NO_ACTION') throw unavailable();
        if ((command.outcome === 'EXECUTED') !== (command.delivery !== undefined)) {
          throw errors.validation(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'Say what was delivered when it was, and nothing when it was not.',
            { reason: 'DELIVERY_TEXT_MISMATCH' },
          );
        }
        return {
          ...base,
          kind: 'RECONCILE',
          outcome: command.outcome,
          reason: command.reason,
          delivery:
            command.delivery === undefined ? null : this.seal(scope, step.id, command.delivery),
        };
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
      case 'REQUEUE': {
        const deadline = new Date(at.getTime() + command.hours * 3_600_000);
        if (!isSettledUndone(step) || deadline <= step.deadline) throw unavailable();
        return { ...base, kind: 'REQUEUE', deadline };
      }
      case 'GIVE_UP':
        if (!isSettledUndone(step)) throw unavailable();
        return { ...base, kind: 'GIVE_UP', reason: command.reason };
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
      { action: 'digital_delivery.access', entityType: 'DigitalManualStep', entityId: null },
      error,
    );
  }
}

/** Nobody holds the work, and nothing done for it outside can still turn out to have happened. */
function isSettledUndone(step: ManualStepFacts): boolean {
  if (step.state === 'QUEUED') return true;
  return (
    step.state === 'RECONCILING' &&
    step.claim?.state !== 'ACTIVE' &&
    (step.intent === null
      ? step.claim?.state === 'CONCLUDED'
      : step.intent.state === 'NOT_EXECUTED')
  );
}

function orderFactsOf(row: ManualListRow) {
  const { orderId, orderCode, productTitle, variantTitle, quantity, paidAt } = row;
  return {
    orderId,
    orderCode,
    productTitle,
    variantTitle,
    quantity,
    paidAt: paidAt.toISOString(),
  };
}

function executionFacts(step: ManualStepFacts) {
  const claim = step.claim?.state === 'ACTIVE' ? step.claim : null;
  return {
    state: step.state,
    deadline: step.deadline,
    verifiedPayment: true,
    fulfillmentEligible: true,
    lease: claim === null ? null : { ...claim, version: step.leaseVersion },
    activeIntent:
      claim !== null && step.intent?.state === 'COMMITTED'
        ? { id: step.intent.id, operatorId: claim.operatorId, leaseVersion: step.leaseVersion }
        : null,
  };
}

function statusOf(candidate: ManualStepFacts | null, readerId: string | null): DigitalManualStatus {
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
    mine: step.claim?.state === 'ACTIVE' && step.claim.operatorId === readerId,
    leaseExpiresAt: step.claim?.state === 'ACTIVE' ? step.claim.expiresAt.toISOString() : null,
    noIntentOutcome,
    intent: step.intent,
  };
}

function repositoryStatus(candidate: ManualStepFacts | null): ManualStepFacts {
  if (candidate === null) throw unavailable();
  return candidate;
}

function unavailable() {
  return errors.conflict(
    COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    'This manual delivery command is unavailable.',
  );
}
