import type {
  ActorContext,
  CorrelationId,
  DigitalRefundStatus,
  IdempotencyNamespace,
  IdempotencyStore,
  PermissionKey,
  ScopeContext,
  TenantContext,
} from '@nexa/contracts';
import { errors, PLATFORM_ERROR_CODES } from '@nexa/contracts';
import { describe, expect, it, vi } from 'vitest';
import { FixedClock } from '../../apps/api/src/infrastructure/clock';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work';
import {
  DigitalRefundAttemptExecution,
  type DigitalRefundAttempt,
  type DigitalRefundAttemptStore,
} from '../../apps/api/src/modules/commerce/payments/application/digital-refund-attempt';
import { DigitalRefundOperatorService } from '../../apps/api/src/modules/commerce/payments/application/digital-refund-operator.service';

const now = new Date('2026-12-20T08:00:00Z');
const orderId = 'c3000000-0000-4000-8000-000000000003';
const refundId = 'c3000000-0000-4000-8000-000000000004';
const scope: TenantContext = {
  tenantId: 'c3000000-0000-4000-8000-000000000001' as never,
  botInstanceId: null,
};
const otherScope: TenantContext = {
  ...scope,
  tenantId: 'c3000000-0000-4000-8000-000000000002' as never,
};
const actor: ActorContext = {
  type: 'WEB_ADMIN',
  id: 'operator',
  label: 'Operator',
  surface: 'WEB',
  correlationId: 'c' as CorrelationId,
};
const planInput = { orderId, idempotencyKey: 'plan-command' };
const dispatchInput = { refundId, attemptNumber: 1, idempotencyKey: 'dispatch-command' };

function fixture() {
  const clock = new FixedClock(now);
  const audit = { record: vi.fn(async () => undefined) };
  const roles = new Set<PermissionKey>(['digital.refunds.manage', 'digital.reconcile']);
  let active = true;
  let attemptNumber = 1;
  let state: DigitalRefundAttempt['state'] = 'PLANNED';
  let claimWriteSucceeds = true;
  let revokeAtExecution = false;
  const attemptKey = 'synthetic-internal-reference';
  let rows = new Map<string, { hash: string; result: unknown }>();
  const byTx = new Map<TransactionScope, typeof rows>();
  const transactionModes: ('READ_COMMITTED' | 'REPEATABLE_READ')[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  function transact<T>(s: ScopeContext, action: (transaction: TransactionScope) => Promise<T>) {
    const current = queue.then(async () => {
      const tx: TransactionScope = { scope: s, tx: {} as TransactionScope['tx'] };
      const staged = new Map(rows);
      byTx.set(tx, staged);
      try {
        const result = await action(tx);
        rows = staged;
        return result;
      } finally {
        byTx.delete(tx);
      }
    });
    queue = current.catch(() => undefined);
    return current;
  }
  const uow = {
    run<T>(s: ScopeContext, action: (transaction: TransactionScope) => Promise<T>) {
      transactionModes.push('READ_COMMITTED');
      return transact(s, action);
    },
    runSnapshot<T>(s: ScopeContext, action: (transaction: TransactionScope) => Promise<T>) {
      transactionModes.push('REPEATABLE_READ');
      return transact(s, action);
    },
    runNested: vi.fn(),
  };
  const idempotency: IdempotencyStore = {
    async find<T>(
      s: ScopeContext,
      namespace: IdempotencyNamespace,
      key: string,
      hash: string,
      tx?: unknown,
    ) {
      const row = byTx.get(tx as TransactionScope)?.get(`${JSON.stringify(s)}|${namespace}|${key}`);
      if (row === undefined) return null;
      if (row.hash !== hash) throw new Error('conflicting idempotency payload');
      return { key, requestHash: hash, result: row.result as T, createdAt: now };
    },
    async remember(s, namespace, key, hash, result, tx) {
      const staged = byTx.get(tx as TransactionScope);
      const identity = `${JSON.stringify(s)}|${namespace}|${key}`;
      if (staged === undefined || staged.has(identity)) return false;
      staged.set(identity, { hash, result });
      return true;
    },
  };
  const repository = {
    plan: vi.fn(async (s: TenantContext, inputOrderId: string) =>
      s.tenantId === scope.tenantId && inputOrderId === orderId
        ? { refundId, created: true }
        : null,
    ),
  };
  const statusReader = {
    read: vi.fn(async (s: TenantContext, id: string): Promise<DigitalRefundStatus | null> =>
      s.tenantId === scope.tenantId && id === refundId
        ? {
            state: 'COMPLETED',
            completedAt: now.toISOString(),
            attempt: {
              number: 2,
              state: 'SUCCEEDED',
              requestSentAt: now.toISOString(),
              nextActionAt: null,
              resolvedAt: now.toISOString(),
              escalatedAt: null,
            },
          }
        : null,
    ),
  };
  const charge = {
    tenantId: scope.tenantId,
    paymentId: 'payment',
    telegramUserId: '1',
    botInstanceId: 'bot',
    chargeId: 'synthetic-provider-reference',
    chargeAt: now,
    amountMinor: 5n,
    currency: 'XTR',
  } as const;
  const store: DigitalRefundAttemptStore = {
    lock: vi.fn(async (s: TenantContext, id: string): Promise<DigitalRefundAttempt | null> =>
      s.tenantId === scope.tenantId && id === refundId
        ? {
            refundId,
            attemptKey,
            n: attemptNumber,
            state,
            requestSentAt: state === 'PLANNED' ? null : now,
            createdAt: now,
            nextActionAt: attemptNumber === 1 ? null : now,
            inquiryCount: 0,
            escalatedAt: null,
            providerAlreadyRefunded: false,
            botActive: true,
            charge,
          }
        : null,
    ),
    claim: vi.fn(async () => {
      if (!claimWriteSucceeds) return false;
      state = 'IN_FLIGHT';
      return true;
    }),
    markUnknown: vi.fn(async () => {
      state = 'UNKNOWN';
    }),
    startInquiry: vi.fn(async () => true),
    escalate: vi.fn(async () => true),
    complete: vi.fn(async () => {
      state = 'SUCCEEDED';
      return true;
    }),
    resolveNotExecuted: vi.fn(async () => false),
  };
  const transport = {
    send: vi.fn(async () => {
      // The command receipt is committed and observable when provider I/O starts.
      expect(
        [...rows.keys()].some((key) => key.endsWith('digital-refunds:dispatch:dispatch-command')),
      ).toBe(true);
      return undefined;
    }),
    read: vi.fn(async () => null),
  };
  const scopeActivity = { scopeIsActive: vi.fn(async () => active) };
  const execution = new DigitalRefundAttemptExecution({
    clock,
    store,
    transport,
    uow,
    scopeActivity,
    authorize: vi.fn(async (_scope, _actor, permission) => {
      if (revokeAtExecution) {
        throw errors.permissionDenied(PLATFORM_ERROR_CODES.PERMISSION_DENIED, 'permission denied', {
          permission,
        });
      }
      return roles.has(permission);
    }),
    onCompleted: vi.fn(),
    onEscalated: vi.fn(),
    onDefinitiveFailure: vi.fn(),
  });
  const sessions = { isLive: vi.fn(async () => true) };
  const service = new DigitalRefundOperatorService({
    clock,
    uow,
    idempotency,
    repository,
    statusReader,
    audit,
    execution,
    scopeActivity,
    guard: {
      permissionsOf: vi.fn(async () => new Set(roles)),
      check: vi.fn(async (_s, _a, permission: PermissionKey) => {
        if (!roles.has(permission)) {
          throw errors.permissionDenied(
            PLATFORM_ERROR_CODES.PERMISSION_DENIED,
            'permission denied',
            {
              permission,
            },
          );
        }
      }),
      denialEvent: vi.fn(() => ({ code: 'access.permission_denied' })),
    } as never,
    opsLog: { record: vi.fn() } as never,
    sessions: sessions as never,
    ids: { uuid: vi.fn(() => 'synthetic-generated-id'), callbackRef: vi.fn() },
  });
  return {
    service,
    repository,
    statusReader,
    sessions,
    transactionModes,
    audit,
    roles,
    store,
    transport,
    clock,
    makeInactive: () => {
      active = false;
    },
    revokeAtExecution: () => {
      revokeAtExecution = true;
    },
    setRetry: () => {
      attemptNumber = 2;
      state = 'PLANNED';
    },
    rejectStamp: () => {
      claimWriteSucceeds = false;
    },
    permitStamp: () => {
      claimWriteSucceeds = true;
    },
  };
}

describe('digital refund operator commands', () => {
  it('uses the ordinary scoped transaction and still checks session liveness under its lock', async () => {
    const f = fixture();
    const withSession = { ...actor, sessionId: 'concurrently-touched-session' };
    await expect(f.service.status(scope, withSession, refundId)).resolves.toMatchObject({
      state: 'COMPLETED',
    });
    expect(f.transactionModes).toEqual(['READ_COMMITTED']);
    expect(f.sessions.isLive).toHaveBeenCalledExactlyOnceWith(
      scope,
      withSession.sessionId,
      now,
      expect.objectContaining({ scope }),
    );
  });

  it.each(['digital.refunds.manage', 'digital.reconcile'] as const)(
    'lets %s see a terminal refund and its latest attempt without auditing a denial',
    async (permission) => {
      const f = fixture();
      f.roles.clear();
      f.roles.add(permission);
      expect(await f.service.status(scope, actor, refundId)).toEqual({
        state: 'COMPLETED',
        completedAt: now.toISOString(),
        attempt: {
          number: 2,
          state: 'SUCCEEDED',
          requestSentAt: now.toISOString(),
          nextActionAt: null,
          resolvedAt: now.toISOString(),
          escalatedAt: null,
        },
      });
      expect(f.statusReader.read).toHaveBeenCalledTimes(1);
      expect(f.audit.record).not.toHaveBeenCalled();
      expect(f.store.lock).not.toHaveBeenCalled();
    },
  );

  it('denies payment-view-only access before parsing and does not probe a refund', async () => {
    const f = fixture();
    f.roles.clear();
    f.roles.add('digital.payments.view');
    await expect(f.service.status(scope, actor, 'not-a-uuid')).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
    });
    expect(f.statusReader.read).not.toHaveBeenCalled();
    expect(f.audit.record).toHaveBeenCalledTimes(1);
  });

  it('validates the target after authorization and masks unavailable or cross-tenant refunds', async () => {
    const f = fixture();
    await expect(f.service.status(scope, actor, 'not-a-uuid')).rejects.toThrow();
    expect(f.statusReader.read).not.toHaveBeenCalled();
    await expect(f.service.status(scope, actor, orderId)).rejects.toMatchObject({
      code: 'commerce.refund_not_found',
    });
    await expect(f.service.status(otherScope, actor, refundId)).rejects.toMatchObject({
      code: 'commerce.refund_not_found',
    });
  });

  it('creates one authorized plan, replays its narrow result and audits no secrets', async () => {
    const f = fixture();
    const planned = { status: 'PLANNED', refundId };
    expect(await f.service.plan(scope, actor, planInput)).toEqual(planned);
    expect(await f.service.plan(scope, actor, planInput)).toEqual(planned);
    expect(f.repository.plan).toHaveBeenCalledTimes(1);
    expect(f.audit.record.mock.calls).toHaveLength(1);
    expect(JSON.stringify(f.audit.record.mock.calls)).not.toContain('synthetic-generated-id');
    await expect(f.service.plan(scope, actor, { ...planInput, orderId: refundId })).rejects.toThrow(
      'conflicting idempotency payload',
    );
  });

  it('applies scope before planning and prevents cross-tenant execution and plan replay', async () => {
    const f = fixture();
    expect(await f.service.plan(scope, actor, planInput)).toEqual({ status: 'PLANNED', refundId });
    expect(await f.service.plan(otherScope, actor, planInput)).toEqual({ status: 'UNAVAILABLE' });
    expect(await f.service.dispatch(otherScope, actor, dispatchInput)).toEqual({
      status: 'UNAVAILABLE',
    });
    f.makeInactive();
    await expect(
      f.service.plan(scope, actor, { ...planInput, idempotencyKey: 'another-command' }),
    ).rejects.toThrow('stopped accepting work');
    expect(f.transport.send).not.toHaveBeenCalled();
  });

  it('uses distinct permissions and refuses before looking up or contacting the provider', async () => {
    const f = fixture();
    f.roles.delete('digital.refunds.manage');
    await expect(f.service.plan(scope, actor, planInput)).rejects.toThrow('permission denied');
    await expect(f.service.dispatch(scope, actor, dispatchInput)).rejects.toThrow(
      'permission denied',
    );
    f.roles.add('digital.refunds.manage');
    f.roles.delete('digital.reconcile');
    await expect(f.service.reconcile(scope, actor, dispatchInput)).rejects.toThrow(
      'permission denied',
    );
    expect(f.store.lock).not.toHaveBeenCalled();
    expect(f.repository.plan).not.toHaveBeenCalled();
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(f.transport.read).not.toHaveBeenCalled();
  });

  it.each([
    ['plan', 'digital.refunds.manage', 'Order'],
    ['dispatch', 'digital.refunds.manage', 'Refund'],
    ['reconcile', 'digital.reconcile', 'Refund'],
  ] as const)(
    'audits a %s denial before validating malformed body fields',
    async (command, permission, entityType) => {
      const f = fixture();
      f.roles.delete(permission);
      await expect(
        f.service[command](scope, actor, { untrusted: 'raw-request-marker' }),
      ).rejects.toMatchObject({
        kind: 'PERMISSION_DENIED',
        code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
      });
      expect(f.audit.record).toHaveBeenCalledExactlyOnceWith(scope, actor, {
        action: `digital_refund.${command}`,
        entityType,
        entityId: null,
        before: null,
        after: { deniedPermission: permission, reason: PLATFORM_ERROR_CODES.PERMISSION_DENIED },
        result: 'DENIED',
      });
      expect(f.repository.plan).not.toHaveBeenCalled();
      expect(f.store.lock).not.toHaveBeenCalled();
    },
  );

  it('fences stale browser submissions, stamps one accepted send and replays its receipt', async () => {
    const f = fixture();
    f.setRetry();
    expect(await f.service.dispatch(scope, actor, dispatchInput)).toEqual({
      status: 'UNAVAILABLE',
    });
    const retry = { ...dispatchInput, attemptNumber: 2 };
    const accepted = { status: 'ACCEPTED' };
    expect(
      await Promise.all([
        f.service.dispatch(scope, actor, retry),
        f.service.dispatch(scope, actor, retry),
      ]),
    ).toEqual([accepted, accepted]);
    expect(f.transport.send).toHaveBeenCalledTimes(1);
    expect(f.store.claim).toHaveBeenCalledTimes(1);
    expect(f.store.markUnknown).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.audit.record.mock.calls)).not.toContain('synthetic-provider-reference');
    await expect(f.service.dispatch(scope, actor, dispatchInput)).rejects.toThrow(
      'conflicting idempotency payload',
    );
  });

  it.each([
    ['dispatch', 'digital.refunds.manage'],
    ['reconcile', 'digital.reconcile'],
  ] as const)(
    'audits a %s denial from the authoritative transaction',
    async (command, permission) => {
      const f = fixture();
      f.revokeAtExecution();
      await expect(f.service[command](scope, actor, dispatchInput)).rejects.toMatchObject({
        kind: 'PERMISSION_DENIED',
        code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
      });
      expect(f.audit.record).toHaveBeenCalledExactlyOnceWith(scope, actor, {
        action: `digital_refund.${command}`,
        entityType: 'Refund',
        entityId: refundId,
        before: null,
        after: { deniedPermission: permission, reason: PLATFORM_ERROR_CODES.PERMISSION_DENIED },
        result: 'DENIED',
      });
      expect(f.store.lock).not.toHaveBeenCalled();
      expect(f.transport.send).not.toHaveBeenCalled();
      expect(f.transport.read).not.toHaveBeenCalled();
    },
  );

  it('rolls back the accepted idempotency receipt if the durable attempt stamp loses', async () => {
    const f = fixture();
    f.rejectStamp();
    await expect(f.service.dispatch(scope, actor, dispatchInput)).rejects.toThrow();
    expect(f.transport.send).not.toHaveBeenCalled();
    f.permitStamp();
    expect(await f.service.dispatch(scope, actor, dispatchInput)).toEqual({ status: 'ACCEPTED' });
    expect(f.transport.send).toHaveBeenCalledTimes(1);
  });

  it('accepts one due read of an unknown charge and replays without another inquiry', async () => {
    const f = fixture();
    await f.service.dispatch(scope, actor, dispatchInput);
    const reconcileInput = { ...dispatchInput, idempotencyKey: 'reconcile-command' };
    expect(await f.service.reconcile(scope, actor, reconcileInput)).toEqual({
      status: 'UNAVAILABLE',
    });
    f.clock.advanceMs(5 * 60_000);
    expect(await f.service.reconcile(scope, actor, reconcileInput)).toEqual({ status: 'ACCEPTED' });
    expect(await f.service.reconcile(scope, actor, reconcileInput)).toEqual({ status: 'ACCEPTED' });
    expect(f.transport.read).toHaveBeenCalledTimes(1);
    expect(f.store.complete).not.toHaveBeenCalled();
  });
});
