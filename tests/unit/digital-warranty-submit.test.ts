import { describe, expect, it, vi } from 'vitest';
import {
  COMMERCE_ERROR_CODES,
  MINIAPP_ERROR_CODES,
  PLATFORM_ERROR_CODES,
  errors,
  type ActorContext,
  type AuditEntry,
  type BotInstanceId,
  type CorrelationId,
  type IdempotencyRecord,
  type IdempotencyStore,
  type ScopeContext,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@nexa/contracts';
import type { TransactionScope } from '../../apps/api/src/infrastructure/persistence/unit-of-work.js';
import {
  DigitalWarrantySubmitService,
  type DigitalWarrantySubmissionRepository,
} from '../../apps/api/src/modules/commerce/digital-warranty/application/digital-warranty-submit.service.js';

const scope = {
  tenantId: '01900000-0000-7000-8000-000000000001' as TenantId,
  botInstanceId: '01900000-0000-7000-8000-000000000002' as BotInstanceId,
} satisfies TenantContext;
const customer = '01900000-0000-7000-8000-000000000003' as UserId;
const context = {
  scope,
  botInstanceId: scope.botInstanceId,
  sessionId: 'synthetic-session',
  customer: { id: customer },
};
const actor: ActorContext = {
  type: 'SYSTEM_JOB',
  id: 'miniapp:synthetic-session',
  label: null,
  surface: 'MINI_APP',
  correlationId: 'synthetic-request' as CorrelationId,
};
const lineId = '01900000-0000-7000-8000-00000000a004';
const otherLineId = '01900000-0000-7000-8000-000000000005';
const orderId = '01900000-0000-7000-8000-000000000006';
const claimId = '01900000-0000-7000-8000-000000000007';
const request = { lineId, idempotencyKey: 'synthetic-request-key' };
const submittedAt = new Date('2026-12-21T18:00:00Z');
const deliveredAt = new Date('2026-12-21T15:00:00Z');
type ClaimInsert = Parameters<DigitalWarrantySubmissionRepository['insertIfNoOpenClaim']>[1];
type Deps = ConstructorParameters<typeof DigitalWarrantySubmitService>[0];
type Event = Parameters<Deps['outbox']['write']>[2];

function fixture() {
  const claims: ClaimInsert[] = [];
  const auditRows: AuditEntry[] = [];
  const events: Event[] = [];
  const receipts = new Map<string, IdempotencyRecord>();
  const transaction = { scope } as TransactionScope;
  const guard = vi.fn<Deps['guard']['check']>().mockResolvedValue(undefined);
  const scopeIsActive = vi.fn<Deps['scopeActivity']['scopeIsActive']>().mockResolvedValue(true);
  const now = vi.fn(() => submittedAt);
  const insertIfNoOpenClaim = vi.fn<DigitalWarrantySubmissionRepository['insertIfNoOpenClaim']>(
    async (_scope, claim, tx) => {
      expect(tx).toBe(transaction);
      if (claims.some((existing) => existing.lineId === claim.lineId)) return false;
      claims.push(claim);
      return true;
    },
  );
  const lockOwnedLine = vi.fn<DigitalWarrantySubmissionRepository['lockOwnedLine']>(
    async (lookup, customerId, requestedLineId, tx) => {
      expect(tx).toBe(transaction);
      if (
        lookup.tenantId !== scope.tenantId ||
        lookup.botInstanceId !== scope.botInstanceId ||
        customerId !== customer ||
        ![lineId, otherLineId].includes(requestedLineId)
      )
        return null;
      return {
        orderId,
        businessDomain: 'DIGITAL',
        orderState: 'PAID',
        deliveredAt,
        orderLinePolicy: { termsFa: 'ضمانت کالا', warrantyDays: 2 },
        hasOpenClaimForLine: claims.some((claim) => claim.lineId === requestedLineId),
      };
    },
  );
  const idempotency: IdempotencyStore = {
    async find<T>(
      _scope: ScopeContext,
      namespace: string,
      key: string,
      hash: string,
      tx?: unknown,
    ) {
      expect(tx).toBe(transaction);
      const receipt = receipts.get(`${namespace}:${key}`);
      if (receipt === undefined) return null;
      if (receipt.requestHash !== hash) {
        throw errors.conflict(
          PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH,
          'Key already used.',
        );
      }
      return receipt as IdempotencyRecord<T>;
    },
    async remember(_scope, namespace, key, requestHash, result, tx) {
      expect(tx).toBe(transaction);
      const scopedKey = `${namespace}:${key}`;
      if (receipts.has(scopedKey)) return false;
      receipts.set(scopedKey, { key, requestHash, result, createdAt: submittedAt });
      return true;
    },
  };
  const find = vi.spyOn(idempotency, 'find');
  const remember = vi.spyOn(idempotency, 'remember');
  const dependencies: Deps = {
    uow: {
      async run(_scope, callback) {
        const before = { claims: claims.length, audit: auditRows.length, events: events.length };
        const beforeReceipts = new Map(receipts);
        try {
          return await callback(transaction);
        } catch (error) {
          claims.length = before.claims;
          auditRows.length = before.audit;
          events.length = before.events;
          receipts.clear();
          for (const [key, receipt] of beforeReceipts) receipts.set(key, receipt);
          throw error;
        }
      },
      async runSnapshot() {
        throw new Error('Warranty submission requires a write transaction.');
      },
      async runNested() {
        throw new Error('Warranty submission must commit as one unit.');
      },
    },
    guard: { check: guard, denialEvent: vi.fn() } as unknown as Deps['guard'],
    audit: {
      async record(_scope, _actor, entry, tx) {
        if (entry.result === 'SUCCESS') expect(tx).toBe(transaction);
        else expect(tx).toBeUndefined();
        auditRows.push(entry);
      },
    },
    clock: { now },
    opsLog: { record: vi.fn() } as unknown as Deps['opsLog'],
    sessions: {} as Deps['sessions'],
    repository: { lockOwnedLine, insertIfNoOpenClaim },
    ids: { uuid: () => claimId, callbackRef: vi.fn() },
    idempotency,
    scopeActivity: { scopeIsActive },
    outbox: {
      async write(tx, _actor, event) {
        expect(tx).toBe(transaction);
        events.push(event);
        return { eventId: 'warranty-event', sequence: 1 };
      },
    },
  };
  return {
    service: new DigitalWarrantySubmitService(dependencies),
    claims,
    auditRows,
    events,
    find,
    remember,
    now,
    guard,
    scopeIsActive,
    lockOwnedLine,
    insertIfNoOpenClaim,
  };
}

describe('digital warranty claim submission', () => {
  it('records only the authorized investigation request, with a safe receipt and event', async () => {
    const f = fixture();
    await expect(f.service.submit(context, actor, request)).resolves.toEqual({
      claimId,
      state: 'SUBMITTED',
    });
    expect(f.claims).toEqual([
      { claimId, state: 'SUBMITTED', lineId, customerId: customer, submittedAt },
    ]);
    expect(f.auditRows).toEqual([
      expect.objectContaining({
        entityId: claimId,
        before: null,
        after: { state: 'SUBMITTED', lineId, customerId: customer },
        result: 'SUCCESS',
      }),
    ]);
    expect(f.events).toEqual([
      {
        eventType: 'DigitalWarrantyClaimSubmitted',
        aggregateType: 'Order',
        aggregateId: orderId,
        payload: { claimId },
      },
    ]);
    expect(f.guard).toHaveBeenCalledWith(scope, actor, 'maintenance.run', expect.anything());
  });

  it('replays the original receipt for the still-owned line after the window closes', async () => {
    const f = fixture();
    const first = await f.service.submit(context, actor, request);
    f.now.mockReturnValue(new Date('2026-12-24T00:00:00Z'));
    await expect(
      f.service.submit(context, actor, { ...request, lineId: lineId.toUpperCase() }),
    ).resolves.toEqual(first);
    expect(f.claims).toHaveLength(1);
    expect(f.auditRows).toHaveLength(1);
    expect(f.events).toHaveLength(1);
  });

  it('refuses a different owned line using the same idempotency key and a second open claim', async () => {
    const f = fixture();
    await f.service.submit(context, actor, request);
    await expect(
      f.service.submit(context, actor, { ...request, lineId: otherLineId }),
    ).rejects.toMatchObject({ code: PLATFORM_ERROR_CODES.IDEMPOTENCY_PAYLOAD_MISMATCH });
    await expect(
      f.service.submit(context, actor, { ...request, idempotencyKey: 'second-request' }),
    ).rejects.toMatchObject({ code: COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID });
    expect(f.insertIfNoOpenClaim).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ ...scope, tenantId: '01900000-0000-7000-8000-00000000000a' as TenantId }, customer],
    [
      { ...scope, botInstanceId: '01900000-0000-7000-8000-00000000000b' as BotInstanceId },
      customer,
    ],
    [scope, '01900000-0000-7000-8000-000000000008' as UserId],
  ] as const)(
    'checks purchase ownership before consulting idempotency (%j, %s)',
    async (requestScope, userId) => {
      const f = fixture();
      const requestContext = {
        ...context,
        scope: requestScope,
        botInstanceId: requestScope.botInstanceId,
        customer: { id: userId },
      };
      await expect(f.service.submit(requestContext, actor, request)).rejects.toMatchObject({
        code: MINIAPP_ERROR_CODES.MINIAPP_NOT_FOUND,
      });
      expect(f.find).not.toHaveBeenCalled();
      expect(f.claims).toHaveLength(0);
      expect(f.auditRows).toEqual([expect.objectContaining({ entityId: null, result: 'DENIED' })]);
    },
  );

  it('refuses another Mini App session even if its actor is a system job', async () => {
    const f = fixture();
    await expect(
      f.service.submit(context, { ...actor, id: 'miniapp:another-session' }, request),
    ).rejects.toMatchObject({ code: MINIAPP_ERROR_CODES.MINIAPP_NOT_FOUND });
    expect(f.lockOwnedLine).not.toHaveBeenCalled();
    expect(f.auditRows).toEqual([expect.objectContaining({ entityId: null, result: 'DENIED' })]);
  });

  it('audits a permission denial before parsing an invalid request', async () => {
    const f = fixture();
    f.guard.mockRejectedValue(
      errors.permissionDenied(PLATFORM_ERROR_CODES.PERMISSION_DENIED, 'Denied.', {
        permission: 'maintenance.run',
      }),
    );
    await expect(
      f.service.submit(context, actor, { owner: customer }),
    ).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.PERMISSION_DENIED,
    });
    expect(f.lockOwnedLine).not.toHaveBeenCalled();
    expect(f.auditRows).toEqual([expect.objectContaining({ entityId: null, result: 'DENIED' })]);
  });

  it('rejects customer IDs and evidence supplied in the claim body', async () => {
    const f = fixture();
    await expect(
      f.service.submit(context, actor, { ...request, customerId: customer, evidence: 'input' }),
    ).rejects.toMatchObject({ kind: 'VALIDATION' });
    expect(f.lockOwnedLine).not.toHaveBeenCalled();
    expect(f.claims).toEqual([]);
  });

  it('refuses new work for stopped scopes or expired warranties', async () => {
    const stopped = fixture();
    stopped.scopeIsActive.mockResolvedValue(false);
    const expired = fixture();
    expired.now.mockReturnValue(new Date('2026-12-23T15:00:00Z'));
    for (const f of [stopped, expired]) {
      await expect(f.service.submit(context, actor, request)).rejects.toMatchObject({
        code: COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
      });
      expect(f.insertIfNoOpenClaim).not.toHaveBeenCalled();
      expect(f.remember).not.toHaveBeenCalled();
    }
    expect(stopped.lockOwnedLine).not.toHaveBeenCalled();
  });

  it('does not acknowledge or publish when the repository loses the open-claim fence', async () => {
    const f = fixture();
    f.insertIfNoOpenClaim.mockResolvedValue(false);
    await expect(f.service.submit(context, actor, request)).rejects.toMatchObject({
      code: COMMERCE_ERROR_CODES.COMMERCE_REQUEST_INVALID,
    });
    expect(f.auditRows).toEqual([]);
    expect(f.events).toEqual([]);
    expect(f.remember).not.toHaveBeenCalled();
  });

  it('rolls back the claim, audit and event when idempotency completion loses a race', async () => {
    const f = fixture();
    f.remember.mockResolvedValueOnce(false);
    await expect(f.service.submit(context, actor, request)).rejects.toMatchObject({
      code: PLATFORM_ERROR_CODES.IDEMPOTENCY_IN_FLIGHT,
    });
    expect(f.claims).toEqual([]);
    expect(f.auditRows).toEqual([]);
    expect(f.events).toEqual([]);
  });
});
