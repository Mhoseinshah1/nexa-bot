import {
  COMMERCE_ERROR_CODES,
  digitalRefundAttemptRequestSchema,
  digitalRefundPlanRequestSchema,
  digitalRefundStatusIdSchema,
  errors,
  type ActorContext,
  type DigitalRefundAttemptRequest,
  type DigitalRefundCommandResult,
  type DigitalRefundPlanResult,
  type DigitalRefundStatus,
  type IdempotencyStore,
  type IdGenerator,
  type PermissionKey,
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
import type { DigitalRefundAttemptExecution } from './digital-refund-attempt.js';

type OperatorCommand = 'dispatch' | 'reconcile';

interface DigitalRefundOperatorDeps extends AuthorizedMutationDeps {
  readonly scopeActivity: ScopeActivityReader;
  readonly ids: IdGenerator;
  readonly idempotency: IdempotencyStore;
  readonly repository: {
    plan(
      scope: TenantContext,
      orderId: string,
      ids: { refundId: string; attemptKey: string },
      at: Date,
      tx: TransactionScope,
    ): Promise<{ refundId: string; created: boolean } | null>;
  };
  readonly execution: Pick<DigitalRefundAttemptExecution, OperatorCommand>;
  readonly statusReader: {
    read(
      scope: TenantContext,
      refundId: string,
      tx: TransactionScope,
    ): Promise<DigitalRefundStatus | null>;
  };
}

export class DigitalRefundOperatorService {
  constructor(private readonly deps: DigitalRefundOperatorDeps) {}

  async status(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalRefundStatus> {
    const deny = { action: 'digital_refund.status', entityType: 'Refund', entityId: null };
    const permission = 'digital.refunds.manage';
    const { guard, statusReader, uow } = this.deps;
    try {
      // Session liveness locks the row that ordinary authentication updates.
      // READ COMMITTED permits concurrent touches; the status is one SELECT.
      return await uow.run(scope, async (tx) => {
        await assertSessionStillLive(this.deps, scope, actor, tx);
        const held = await guard.permissionsOf(scope, actor, tx);
        // Either operator role needs the attempt fence. Only emit a denial
        // when neither holds, so a valid reconcile-only reader is not audited as denied.
        if (!held.has(permission) && !held.has('digital.reconcile')) {
          await guard.check(scope, actor, permission, tx);
        }
        const refundId = digitalRefundStatusIdSchema.parse(input);
        const status = await statusReader.read(scope, refundId, tx);
        if (status === null) {
          throw errors.notFound(COMMERCE_ERROR_CODES.REFUND_NOT_FOUND, 'Digital refund not found.');
        }
        return status;
      });
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, permission, deny, error);
      throw error;
    }
  }

  async plan(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalRefundPlanResult> {
    const action = 'digital_refund.plan';
    await this.authorizeInput(scope, actor, 'digital.refunds.manage', action, 'Order');
    const { orderId, idempotencyKey } = digitalRefundPlanRequestSchema.parse(input);
    const key = `digital-refunds:plan:${idempotencyKey}`;
    const requestHash = hashRequest({ orderId });
    return runAuthorizedMutation(
      this.deps,
      scope,
      actor,
      'digital.refunds.manage',
      { action, entityType: 'Order', entityId: orderId },
      async (tx) => {
        const { audit, idempotency, repository, clock, ids } = this.deps;
        const replay = await idempotency.find<DigitalRefundPlanResult>(
          scope,
          'WEB',
          key,
          requestHash,
          tx,
        );
        if (replay !== null) return replay.result;
        if (!(await this.deps.scopeActivity.scopeIsActive(scope, tx))) {
          throw errors.conflict(
            COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
            'This installation has stopped accepting work.',
          );
        }

        const recorded = await repository.plan(
          scope,
          orderId,
          { refundId: ids.uuid(), attemptKey: ids.uuid() },
          clock.now(),
          tx,
        );
        const result: DigitalRefundPlanResult =
          recorded === null
            ? { status: 'UNAVAILABLE' }
            : { status: recorded.created ? 'PLANNED' : 'EXISTING', refundId: recorded.refundId };
        if (recorded?.created === true) {
          await audit.record(
            scope,
            actor,
            {
              action,
              entityType: 'Refund',
              entityId: recorded.refundId,
              before: null,
              after: {
                orderId,
                businessDomain: 'DIGITAL',
                attemptNumber: 1,
                attemptState: 'PLANNED',
              },
              result: 'SUCCESS',
            },
            tx,
          );
        }
        await rememberOnce(idempotency, scope, 'WEB', key, requestHash, result, tx);
        return result;
      },
    );
  }

  dispatch(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalRefundCommandResult> {
    return this.run(scope, actor, 'dispatch', input);
  }

  reconcile(
    scope: TenantContext,
    actor: ActorContext,
    input: unknown,
  ): Promise<DigitalRefundCommandResult> {
    return this.run(scope, actor, 'reconcile', input);
  }

  private async run(
    scope: TenantContext,
    actor: ActorContext,
    command: OperatorCommand,
    input: unknown,
  ): Promise<DigitalRefundCommandResult> {
    const permission = command === 'dispatch' ? 'digital.refunds.manage' : 'digital.reconcile';
    const action = `digital_refund.${command}`;
    await this.authorizeInput(scope, actor, permission, action, 'Refund');
    const { refundId, attemptNumber, idempotencyKey }: DigitalRefundAttemptRequest =
      digitalRefundAttemptRequestSchema.parse(input);
    const key = `digital-refunds:${command}:${idempotencyKey}`;
    const requestHash = hashRequest({ refundId, attemptNumber });
    const deny = { action, entityType: 'Refund', entityId: refundId };
    const accepted = { status: 'ACCEPTED' } as const;
    const { audit, idempotency, execution } = this.deps;
    const readAccepted = () =>
      runAuthorizedMutation(this.deps, scope, actor, permission, deny, (tx) =>
        idempotency.find<typeof accepted>(scope, 'WEB', key, requestHash, tx),
      );

    const replay = await readAccepted();
    if (replay !== null) return replay.result;

    // The effect lane authorizes again. It runs this admission inside the same
    // transaction as the locked attempt stamp, before any provider I/O.
    try {
      await execution[command](scope, actor, refundId, {
        expectedAttemptNumber: attemptNumber,
        claim: async (tx) => {
          const existing = await idempotency.find<typeof accepted>(
            scope,
            'WEB',
            key,
            requestHash,
            tx,
          );
          if (existing !== null) return false;
          await rememberOnce(idempotency, scope, 'WEB', key, requestHash, accepted, tx);
          await audit.record(
            scope,
            actor,
            {
              ...deny,
              before: null,
              after: { businessDomain: 'DIGITAL', attemptNumber },
              result: 'SUCCESS',
            },
            tx,
          );
          return true;
        },
      });
    } catch (error) {
      await recordMutationDenial(this.deps, scope, actor, permission, deny, error);
      throw error;
    }

    // The attempt may be finished by the same execution or by a concurrent
    // delivery. Its receipt remains replayable even after the eligibility changes.
    return (await readAccepted())?.result ?? { status: 'UNAVAILABLE' };
  }

  private async authorizeInput(
    scope: TenantContext,
    actor: ActorContext,
    permission: PermissionKey,
    action: string,
    entityType: 'Order' | 'Refund',
  ): Promise<void> {
    try {
      await this.deps.guard.check(scope, actor, permission);
    } catch (error) {
      await recordMutationDenial(
        this.deps,
        scope,
        actor,
        permission,
        { action, entityType, entityId: null },
        error,
      );
      throw error;
    }
  }
}
